"""Depurador de Python de Terminal Morph.

Corre un programa y avisa por un socket local cuando se detiene en un punto de
pausa. Solo usa la biblioteca estándar (Python 3.8 o más nuevo), para no tener
que instalar nada en el proyecto.

    python3 morph_dbg.py programa.py [argumentos]

La app deja en MORPH_DBG "puerto:clave"; este archivo se conecta y habla en
JSON, un mensaje por línea.
"""
import dis
import itertools
import json
import os
import queue
import reprlib
import socket
import sys
import sysconfig
import threading
import traceback
import types

GENERATOR = 0x20 | 0x80 | 0x200  # generador, corrutina o generador asíncrono
MAX_ITEMS = 200
ME = __file__

_paths = {}


def canon(path):
    """Ruta real, para comparar (en Windows sin importar mayúsculas)."""
    p = _paths.get(path)
    if p is None:
        p = path if path.startswith("<") else os.path.normcase(os.path.realpath(path))
        _paths[path] = p
    return p


LIBS = tuple(
    {canon(p) + os.sep for p in (sysconfig.get_paths().get("stdlib"), sysconfig.get_paths().get("platstdlib")) if p}
)
_mine = {}


def is_mine(filename):
    """¿Es código del usuario? (ni la biblioteca estándar ni paquetes instalados)"""
    r = _mine.get(filename)
    if r is None:
        p = canon(filename)
        parts = p.replace("\\", "/").split("/")
        r = not (
            p.startswith("<") or p == canon(ME) or p.startswith(LIBS)
            or "site-packages" in parts or "dist-packages" in parts
        )
        _mine[filename] = r
    return r


class Short(reprlib.Repr):
    def __init__(self):
        super().__init__()
        self.maxstring = self.maxother = 300
        self.maxlong = 80
        self.maxlist = self.maxtuple = self.maxset = self.maxfrozenset = self.maxdeque = self.maxarray = 20
        self.maxdict = 12
        self.maxlevel = 3

    def repr_dict(self, x, level):
        """En su orden, no alfabético como lo hace reprlib."""
        if not x:
            return "{}"
        if level <= 0:
            return "{...}"
        pairs = ["%s: %s" % (self.repr1(k, level - 1), self.repr1(v, level - 1)) for k, v in itertools.islice(x.items(), self.maxdict)]
        return "{%s}" % ", ".join(pairs + ["..."] * (len(x) > self.maxdict))

    def repr_instance(self, x, level):
        """Sin un __repr__ propio, Python solo dice la dirección en memoria: mejor sus atributos."""
        if type(x).__repr__ is not object.__repr__:
            return super().repr_instance(x, level)
        name = type(x).__name__
        if level <= 0:
            return name + "(...)"
        inside = members(x)
        pairs = ["%s=%s" % (k, self.repr1(v, level - 1)) for k, v in itertools.islice(inside.items(), self.maxdict)]
        return "%s(%s)" % (name, ", ".join(pairs + ["..."] * (len(inside) > self.maxdict)))


SHORT = Short()


def show(value):
    try:
        return SHORT.repr(value)[:1000]
    except BaseException as e:  # un __repr__ del usuario puede fallar
        return "<%s: repr() -> %s>" % (type(value).__name__, type(e).__name__)


def is_dunder(name):
    return name.startswith("__") and name.endswith("__")


def has_children(v):
    if isinstance(v, (dict, list, tuple, set, frozenset)):
        return len(v) > 0
    if v is None or isinstance(v, (str, bytes, int, float, complex, type, types.ModuleType, types.FunctionType, types.BuiltinFunctionType, types.MethodType)):
        return False
    return bool(members(v))


def members(v):
    """Atributos guardados en un objeto, sin ejecutar propiedades."""
    out = {}
    try:
        d = object.__getattribute__(v, "__dict__")
        if isinstance(d, dict):
            out.update(d)
    except Exception:
        pass
    for cls in type(v).__mro__:
        slots = cls.__dict__.get("__slots__", ())
        for name in (slots,) if isinstance(slots, str) else slots:
            if name in ("__dict__", "__weakref__"):
                continue
            real = "_%s%s" % (cls.__name__.lstrip("_"), name) if name.startswith("__") and not name.endswith("__") else name
            try:
                out[name] = object.__getattribute__(v, real)
            except Exception:
                pass
    return out


class Debugger:
    def __init__(self, sock):
        self.sock = sock
        self.send_lock = threading.Lock()
        self.pause_lock = threading.RLock()
        self.breaks = {}  # archivo -> líneas
        self.commands = queue.Queue()
        self.paused = False
        self.ready = threading.Event()
        self.main = threading.get_ident()
        self.pause_asked = False
        # Avance paso a paso: "in", "over", "out" o None, y en qué hilo.
        self.step = None
        self.step_thread = None
        self.targets = set()
        self.frame = None
        self.frames = []
        self.refs = []
        self.alive = True

    # ---- mensajes ----

    def send(self, msg):
        data = (json.dumps(msg) + "\n").encode("ascii")
        with self.send_lock:
            try:
                self.sock.sendall(data)
            except OSError:
                self.lost()

    def lost(self):
        """La app se cerró. Si el programa estaba detenido, no debe seguir por su cuenta."""
        if self.paused:
            os._exit(1)
        self.alive = False
        self.breaks = {}
        self.step = None
        self.commands.put({"cmd": "continue"})
        self.ready.set()

    def reader(self, stream):
        try:
            for line in stream:
                msg = json.loads(line)
                cmd = msg.get("cmd")
                if cmd == "breaks":
                    self.send({"id": msg.get("id"), "ok": self.set_breaks(msg["file"], msg["lines"])})
                elif cmd == "start":
                    if msg.get("entry"):
                        self.step, self.step_thread = "in", self.main
                    self.ready.set()
                elif cmd == "pause":
                    if not self.paused:
                        self.pause_asked = True
                        self.arm()
                elif self.paused:
                    self.commands.put(msg)
                elif "id" in msg:
                    self.send({"id": msg["id"], "error": "running"})
        except (OSError, ValueError):
            pass
        self.lost()

    # ---- puntos de pausa ----

    def set_breaks(self, file, lines):
        """Cada punto pasa a la siguiente línea que tenga código."""
        real = code_lines(file)
        placed = []
        for n in lines:
            after = [x for x in real if x >= n]
            if after:
                placed.append(min(after))
        breaks = dict(self.breaks)
        breaks.pop(canon(file), None)
        if placed:
            breaks[canon(file)] = set(placed)
        self.breaks = breaks
        if self.ready.is_set():
            self.arm()
        return placed

    def arm(self):
        """Vigila también las funciones que ya estaban corriendo."""
        me = threading.get_ident()
        for ident, frame in list(sys._current_frames().items()):
            if ident != me:
                self.watch(frame)

    def watch(self, frame):
        while frame is not None:
            if is_mine(frame.f_code.co_filename):
                frame.f_trace = self.trace
            frame = frame.f_back

    # ---- seguimiento ----

    def trace(self, frame, event, arg):
        if not self.alive:
            return None
        stepping = self.step is not None and self.step_thread == threading.get_ident()
        name = frame.f_code.co_filename
        if event == "call":
            if self.pause_asked or (stepping and self.step == "in"):
                return self.trace if is_mine(name) or canon(name) in self.breaks else None
            return self.trace if canon(name) in self.breaks else None
        if event == "line":
            lines = self.breaks.get(canon(name))
            if lines and frame.f_lineno in lines:
                self.stop(frame, "breakpoint")
            elif self.pause_asked and is_mine(name):
                self.stop(frame, "pause")
            elif stepping and is_mine(name) and (self.step == "in" or frame in self.targets):
                self.stop(frame, "step")
        elif event == "return" and stepping and (frame in self.targets or frame is self.frame) and not suspended(frame):
            # Terminó la función: se sigue en quien la llamó.
            if self.step in ("over", "out"):
                self.targets = set(ancestors(frame.f_back))
            self.watch(frame.f_back)
        return self.trace

    def stop(self, frame, reason, text="", stack=None):
        with self.pause_lock:
            if not self.alive:
                return
            self.step, self.targets, self.frame, self.pause_asked = None, set(), None, False
            if stack is None:
                stack = [(f, f.f_lineno) for f in ancestors(frame)]
            self.frames = [f for f, _ in stack]
            self.refs = []
            self.commands = queue.Queue()
            self.paused = True
            self.send({
                "ev": "paused", "reason": reason, "text": text,
                "frames": [
                    {"id": i, "name": f.f_code.co_name, "file": os.path.realpath(f.f_code.co_filename), "line": n}
                    for i, (f, n) in enumerate(stack)
                ],
            })
            while True:
                msg = self.commands.get()
                cmd = msg.get("cmd")
                if cmd in ("continue", "over", "in", "out"):
                    break
                try:
                    self.send({"id": msg.get("id"), "ok": getattr(self, "do_" + cmd)(msg)})
                except BaseException as e:
                    self.send({"id": msg.get("id"), "error": "%s: %s" % (type(e).__name__, e)})
            self.paused = False
            self.frames, self.refs = [], []
            if cmd != "continue":
                self.step, self.step_thread, self.frame = cmd, threading.get_ident(), frame
                self.targets = {frame} if cmd == "over" else set()
                self.watch(frame)
            self.send({"ev": "resumed"})

    # ---- lo que pide la app en pausa ----

    def var(self, name, value):
        out = {"name": name, "value": show(value), "type": type(value).__name__}
        try:
            more = has_children(value)
        except Exception:
            more = False
        if more:
            self.refs.append(value)
            out["ref"] = len(self.refs) - 1
        return out

    def do_scopes(self, msg):
        f = self.frames[msg["frame"]]
        top = f.f_locals is f.f_globals or f.f_code.co_name == "<module>"
        scopes = []
        if not top:
            scopes.append({"kind": "local", "vars": [self.var(k, v) for k, v in list(f.f_locals.items()) if not k.startswith(".") and not is_dunder(k)]})
        skip = (types.ModuleType, types.FunctionType, types.BuiltinFunctionType, type)
        scopes.append({"kind": "global", "vars": [
            self.var(k, v) for k, v in list(f.f_globals.items())
            if not is_dunder(k) and not isinstance(v, skip)
        ][:MAX_ITEMS]})
        return scopes

    def do_children(self, msg):
        v = self.refs[msg["ref"]]
        if isinstance(v, dict):
            pairs = [(show(k), x) for k, x in list(v.items())[:MAX_ITEMS]]
        elif isinstance(v, (list, tuple)):
            names = getattr(v, "_fields", None)
            pairs = [(names[i] if names else str(i), x) for i, x in enumerate(v[:MAX_ITEMS])]
        elif isinstance(v, (set, frozenset)):
            pairs = [(str(i), x) for i, x in enumerate(list(v)[:MAX_ITEMS])]
        else:
            pairs = list(members(v).items())[:MAX_ITEMS]
        out = [self.var(str(k), x) for k, x in pairs]
        total = len(v) if isinstance(v, (dict, list, tuple, set, frozenset)) else len(out)
        if total > len(out):
            out.append({"name": "…", "value": "+%d" % (total - len(out)), "type": ""})
        return out

    def do_eval(self, msg):
        f = self.frames[msg["frame"]]
        text = msg["text"].strip()
        local = f.f_locals
        try:
            code = compile(text, "<morph>", "eval")
        except SyntaxError:
            if msg.get("quiet"):
                raise
            exec(compile(text, "<morph>", "exec"), f.f_globals, local)
            if sys.version_info < (3, 13) and local is not f.f_globals:
                import ctypes
                ctypes.pythonapi.PyFrame_LocalsToFast(ctypes.py_object(f), ctypes.c_int(0))
            return {"name": text, "value": "", "type": ""}
        # Juntos, para que las comprensiones también vean las variables locales.
        scope = f.f_globals if local is f.f_globals else dict(f.f_globals, **local)
        return self.var(text, eval(code, scope))


def ancestors(frame):
    out = []
    while frame is not None:
        if is_mine(frame.f_code.co_filename):
            out.append(frame)
        frame = frame.f_back
    return out


def suspended(frame):
    """Un generador que hace yield o await no ha terminado: volverá."""
    if not frame.f_code.co_flags & GENERATOR or frame.f_lasti < 0:
        return False
    op = dis.opname[frame.f_code.co_code[frame.f_lasti]]
    return not op.startswith("RETURN_") or op == "RETURN_GENERATOR"


def code_lines(file):
    try:
        with open(file, "rb") as f:
            todo = [compile(f.read(), file, "exec", dont_inherit=True)]
    except (OSError, SyntaxError, ValueError):
        return set()
    lines = set()
    while todo:
        code = todo.pop()
        first = code.co_firstlineno
        # Desde 3.8 la línea del "def" también se cuenta en su propio código, pero no se detiene ahí.
        lines.update(n for _, n in dis.findlinestarts(code) if n and (n != first or code.co_name == "<module>" or code.co_name == "<lambda>"))
        todo.extend(c for c in code.co_consts if isinstance(c, types.CodeType))
    return lines


def main():
    args = sys.argv[1:]
    if not args:
        sys.exit("uso: morph_dbg.py programa.py")
    port, key = os.environ.pop("MORPH_DBG").split(":")
    sock = socket.create_connection(("127.0.0.1", int(port)))
    dbg = Debugger(sock)
    dbg.send({"key": key})
    script = os.path.abspath(args[0])
    threading.Thread(target=dbg.reader, args=(sock.makefile("r", encoding="utf-8"),), daemon=True).start()
    dbg.ready.wait()

    sys.argv = [args[0]] + args[1:]
    sys.path[0] = os.path.dirname(script)
    mod = types.ModuleType("__main__")
    mod.__file__ = script
    mod.__builtins__ = __builtins__
    sys.modules["__main__"] = mod
    if hasattr(os, "register_at_fork"):
        # Un proceso hijo no debe usar la misma conexión.
        os.register_at_fork(after_in_child=lambda: (setattr(dbg, "alive", False), sys.settrace(None), threading.settrace(None)))

    try:
        with open(script, "rb") as f:
            code = compile(f.read(), script, "exec", dont_inherit=True)
        threading.settrace(dbg.trace)
        sys.settrace(dbg.trace)
        try:
            exec(code, mod.__dict__)
        finally:
            sys.settrace(None)
    except SystemExit:
        raise
    except BaseException as e:
        tb = e.__traceback__
        while tb is not None and canon(tb.tb_frame.f_code.co_filename) == canon(ME):
            tb = tb.tb_next
        e.__traceback__ = tb
        stack = [(f, n) for f, n in traceback.walk_tb(tb) if is_mine(f.f_code.co_filename)][::-1]
        if stack and not isinstance(e, KeyboardInterrupt):
            dbg.stop(None, "exception", "%s: %s" % (type(e).__name__, show(e) if not str(e) else str(e)[:500]), stack)
        sys.excepthook(type(e), e, tb)
        sys.exit(1)


if __name__ == "__main__":
    main()
