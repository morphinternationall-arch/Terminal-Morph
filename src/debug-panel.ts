/** Panel del depurador: botones, valores, pila de llamadas y la terminal donde corre el programa. */
import { Channel, invoke } from "@tauri-apps/api/core";
import { backend, isTauri } from "./backend";
import { breakpoints, inspector } from "./breakpoints";
import { type Adapter, type DebugKind, debugCommand, debugKind, type Frame, NodeAdapter, type Pause, pathKey, PythonAdapter, type Scope, type Step, type Value } from "./debug";
import { dev, type ProjectInfo } from "./devtools";
import { t } from "./i18n";
import { Pane } from "./pane";
import { isInside } from "./session-state";
import type { Settings } from "./settings";
import { baseName, tools } from "./tools";

const HEIGHT_KEY = "morph.debug.height";
const WATCH_KEY = "morph.debug.watch";
const isWin = /Windows/i.test(navigator.userAgent);

type State = "starting" | "running" | "paused" | "ended";

export interface DebugHost {
  settings(): Settings;
  /** Abre el archivo en el editor y marca la línea detenida. */
  showStop(path: string, line: number): Promise<void>;
  clearStop(): void;
  openFile(path: string, line?: number, col?: number): void;
}

/** Una corrida del programa. Lo que llegue de una corrida anterior se ignora. */
interface Run {
  path: string;
  kind: DebugKind;
  id: number;
  adapter: Adapter;
  pane: Pane;
  /** Ruta real → la que usa el editor (cambian si hay enlaces simbólicos). */
  names: Map<string, string>;
  real: Map<string, string>;
  root: string;
  realRoot: string;
  /** Ya se supo cómo terminó el comando (después, la terminal queda libre). */
  done: boolean;
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
};

export class DebugPanel {
  readonly el = el("section", "dbg");
  private state: State = "ended";
  private run: Run | null = null;
  private pause: Pause | null = null;
  private frame: Frame | null = null;
  private note = "";
  private failed = false;
  private starting = false;

  private bar = el("div", "dbg-bar");
  private values = el("div", "dbg-list");
  private stack = el("div", "dbg-list");
  private watchList = el("div", "dbg-list");
  private term = el("div", "dbg-term");
  private watch: string[] = [];
  /** Nodos abiertos y valores anteriores, por su nombre completo ("local/carrito/pan"). */
  private open = new Set<string>();
  private before = new Map<string, string>();
  private now = new Map<string, string>();
  private drawing = 0;

  constructor(private host: DebugHost) {
    this.el.id = "debug";
    this.el.hidden = true;
    this.el.setAttribute("aria-label", t("Depurador"));
    try {
      const w: unknown = JSON.parse(localStorage.getItem(WATCH_KEY) ?? "[]");
      if (Array.isArray(w)) this.watch = w.filter((x): x is string => typeof x === "string");
    } catch {
      /* se empieza vacío */
    }
    breakpoints.subscribe((path, lines) => {
      const r = this.run;
      if (!r || (this.state !== "running" && this.state !== "paused") || debugKind(path, null) !== r.kind) return;
      void this.realPath(r, path).then((p) => r.adapter.setBreaks(p, lines)).catch(() => {});
    });
    inspector.peek = async (path, expr) => {
      const f = this.frame;
      if (this.state !== "paused" || !f || pathKey(this.editorPath(f.file)) !== pathKey(path)) return null;
      return this.run!.adapter.evaluate(f.id, expr, true).catch(() => null);
    };
    this.draw();
  }

  /** ¿Se puede depurar este archivo? */
  static supports(path: string, p: ProjectInfo | null): boolean {
    return isTauri() && debugKind(path, p) !== null;
  }

  get active(): boolean {
    return this.state !== "ended";
  }

  get paused(): boolean {
    return this.state === "paused";
  }

  // ---- arrancar y detener ----

  async start(path: string): Promise<void> {
    if (this.starting) return;
    this.starting = true;
    try {
      await this.launch(path);
    } catch (e) {
      this.setState("ended", t("No se pudo depurar: {e}", { e: String(e) }), true);
    } finally {
      this.starting = false;
    }
  }

  private async launch(path: string): Promise<void> {
    this.release();
    this.el.hidden = false;
    this.pause = this.frame = null;
    this.before.clear();
    this.now.clear();
    this.setState("starting", t("Arrancando {name}…", { name: baseName(path) }));

    const dir = path.replace(/[\\/][^\\/]*$/, "") || "/";
    const p = await dev.projectScan(dir);
    const root = p?.root ?? dir;
    const kind = debugKind(path, p);
    const cmd = debugCommand(path, p ?? { root: dir, node_pm: null, python_pm: null });
    if (!kind || !cmd) throw new Error(t("este tipo de archivo todavía no se puede depurar"));

    const files = breakpoints.all().filter((f) => debugKind(f.path, null) === kind && isInside(f.path, root));
    const asked = [path, root, ...files.map((f) => f.path)];
    const real = await invoke<string[]>("real_paths", { paths: asked });

    let run: Run | null = null;
    let early: string[] = [];
    const channel = new Channel<string>();
    channel.onmessage = (m) => {
      if (run) this.receive(run, m);
      else early.push(m);
    };
    const s = await invoke<{ id: number; env: Record<string, string> }>("debug_start", { kind, target: real[0], onMsg: channel });

    const on = {
      paused: (x: Pause) => this.run === run && void this.onPaused(x),
      resumed: () => this.run === run && this.onResumed(),
      ended: () => void invoke("debug_stop", { id: s.id }),
      readFile: (f: string) => tools.readFile(f),
    };
    const send = (msg: string) => void invoke("debug_send", { id: s.id, msg }).catch(() => {});
    const pane = new Pane(this.host.settings(), {
      onFocus: () => {},
      onCwd: () => {},
      onTitle: () => {},
      onExit: () => {},
      openFile: (f, line, col) => this.host.openFile(f, line, col),
      onRecord: (_p, r) => this.run === run && this.onCommandEnd(r.exitCode),
    });
    // Los comandos se escriben para PowerShell; cmd, Git Bash y WSL no los entienden.
    if (isWin && !/(powershell|pwsh)(\.exe)?$/i.test(this.host.settings().shell)) pane.shell = "powershell.exe";
    pane.extraEnv = s.env;
    pane.suspendGpu(); // es chica: no hace falta gastar un contexto WebGL
    run = {
      path, kind, id: s.id, pane, root, realRoot: real[1], done: false,
      adapter: kind === "python" ? new PythonAdapter(send, on) : new NodeAdapter(send, on),
      names: new Map(real.map((r, i) => [pathKey(r), asked[i]])),
      real: new Map(real.map((r, i) => [pathKey(asked[i]), r])),
    };
    this.run = run;
    early.forEach((m) => this.receive(run!, m));
    early = [];
    this.term.replaceChildren(pane.el);
    await pane.start(root, cmd + "\r");
  }

  private receive(run: Run, msg: string): void {
    if (this.run !== run) return;
    if (msg === '{"morph":"connected"}') {
      const files = breakpoints.all().filter((f) => run.real.has(pathKey(f.path)) && debugKind(f.path, null) === run.kind);
      const breaks = new Map(files.map((f) => [run.real.get(pathKey(f.path))!, f.lines]));
      this.setState("running");
      run.adapter.start(breaks, breaks.size ? null : run.real.get(pathKey(run.path))!).catch((e) => this.setState("ended", String(e), true));
    } else if (msg === '{"morph":"closed"}') {
      if (this.state !== "ended") this.setState("ended", t("El programa terminó"));
    } else run.adapter.receive(msg);
  }

  /** Terminó el comando en la terminal (lo avisa el shell). */
  private onCommandEnd(code: number | null): void {
    if (this.run!.done) return;
    this.run!.done = true;
    if (this.state === "starting") this.setState("ended", t("El programa no arrancó; revisa su salida"), true);
    else if (code) this.setState("ended", t("El programa terminó con error (código {n})", { n: code }), true);
    else this.setState("ended", t("El programa terminó"));
  }

  stop(): void {
    if (!this.run || !this.active) return;
    this.disconnect();
    this.setState("ended", t("Detenido"));
  }

  private disconnect(): void {
    const r = this.run;
    if (!r) return;
    const id = r.pane.ptyId;
    r.done = true;
    r.pane.detach(); // la salida se queda a la vista
    // Primero se termina el programa: si se soltara antes la conexión, seguiría corriendo desde donde estaba.
    const kill = id === null ? Promise.resolve(0) : tools.ptyPids([id]).then((pids) => tools.killSessionProcs(Object.values(pids))).catch(() => 0);
    void kill.then(() => {
      if (id !== null) backend.kill(id);
      setTimeout(() => void invoke("debug_stop", { id: r.id }).catch(() => {}), id === null ? 0 : 2000);
    });
  }

  private release(): void {
    this.disconnect();
    this.run?.pane.dispose();
    this.run = null;
  }

  close(): void {
    this.release();
    this.pause = this.frame = null;
    this.setState("ended");
    this.el.hidden = true;
  }

  restart(): void {
    if (this.run) void this.start(this.run.path);
  }

  step(how: Step): void {
    if (this.state === "paused") this.run!.adapter.step(how);
  }

  togglePause(): void {
    if (this.state === "paused") this.step("continue");
    else if (this.state === "running") {
      this.run!.adapter.pause();
      this.setState("running", t("Se detendrá en cuanto corra código tuyo…"));
    }
  }

  applySettings(s: Settings): void {
    this.run?.pane.applySettings(s);
  }

  hasFocus(): boolean {
    return this.el.contains(document.activeElement);
  }

  // ---- rutas ----

  private editorPath(real: string): string {
    const r = this.run;
    if (!r) return real;
    const known = r.names.get(pathKey(real));
    if (known) return known;
    return isInside(real, r.realRoot) ? r.root + real.slice(r.realRoot.length) : real;
  }

  private async realPath(r: Run, path: string): Promise<string> {
    const known = r.real.get(pathKey(path));
    if (known) return known;
    const [real] = await invoke<string[]>("real_paths", { paths: [path] });
    r.real.set(pathKey(path), real);
    r.names.set(pathKey(real), path);
    return real;
  }

  // ---- pausas ----

  private async onPaused(p: Pause): Promise<void> {
    this.pause = p;
    this.before = this.now;
    this.now = new Map();
    this.setState("paused", p.reason === "exception" ? p.text : "", p.reason === "exception");
    await this.select(p.frames[0]);
  }

  private onResumed(): void {
    this.pause = this.frame = null;
    this.host.clearStop();
    this.setState("running");
  }

  private async select(f: Frame | undefined): Promise<void> {
    if (!f) return;
    this.frame = f;
    this.drawStack();
    void this.drawValues();
    void this.drawWatch();
    await this.host.showStop(this.editorPath(f.file), f.line);
  }

  private setState(s: State, note = "", failed = false): void {
    this.state = s;
    this.note = note;
    this.failed = failed;
    if (s === "ended") {
      this.pause = this.frame = null;
      this.host.clearStop();
    }
    this.draw();
  }

  // ---- dibujo ----

  /** Vuelve a dibujar todo (también al cambiar de idioma). */
  draw(): void {
    this.drawBar();
    if (!this.el.childElementCount) this.build();
    this.el.dataset.state = this.state;
    if (this.state !== "paused") {
      // Al avanzar un paso los valores se quedan a la vista, atenuados, para que no parpadeen.
      if (this.state === "ended") this.values.replaceChildren(el("div", "dbg-empty", t("Aquí se ven los valores cuando el programa se detiene")));
      this.stack.replaceChildren();
    }
    if (this.state === "ended" || !this.watchList.childElementCount) void this.drawWatch();
  }

  private build(): void {
    const grip = el("div", "dbg-grip");
    const saved = Number(localStorage.getItem(HEIGHT_KEY));
    if (saved) this.el.style.height = `${saved}px`;
    grip.addEventListener("pointerdown", (e) => {
      const from = e.clientY;
      const height = this.el.offsetHeight;
      const max = this.el.parentElement!.clientHeight - 140;
      grip.setPointerCapture(e.pointerId);
      const move = (m: PointerEvent) => (this.el.style.height = `${Math.max(120, Math.min(max, height + from - m.clientY))}px`);
      grip.addEventListener("pointermove", move);
      grip.addEventListener("pointerup", () => {
        grip.removeEventListener("pointermove", move);
        localStorage.setItem(HEIGHT_KEY, String(this.el.offsetHeight));
      }, { once: true });
    });
    const col = (cls: string, ...parts: [string, HTMLElement][]) => {
      const c = el("div", `dbg-col ${cls}`);
      for (const [title, body] of parts) c.append(el("h4", "", title), body);
      return c;
    };
    const add = el("input", "dbg-input");
    add.placeholder = t("Vigilar una expresión, p. ej. total * 2");
    add.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.isComposing || !add.value.trim()) return;
      this.saveWatch([...this.watch, add.value.trim()]);
      add.value = "";
    });
    const body = el("div", "dbg-body");
    const mid = col("dbg-mid", [t("Llamadas"), this.stack], [t("Vigilar"), this.watchList]);
    mid.append(add);
    body.append(col("dbg-vals", [t("Valores"), this.values]), mid, col("dbg-out", [t("Programa"), this.term]));
    this.el.replaceChildren(grip, this.bar, body);
  }

  /** Textos en el idioma nuevo. */
  refresh(): void {
    this.build();
    this.draw();
    if (this.pause && this.frame) void this.select(this.frame);
  }

  private drawBar(): void {
    const btn = (icon: string, label: string, keys: string, on: boolean, run: () => void, cls = "") => {
      const b = el("button", `ed-btn dbg-btn ${cls}`);
      b.append(el("span", "dbg-icon", icon), el("span", "dbg-label", label));
      b.title = keys ? `${label} (${keys})` : label;
      b.setAttribute("aria-label", label);
      b.disabled = !on;
      b.addEventListener("click", run);
      return b;
    };
    const paused = this.state === "paused";
    const top = this.frame ?? this.pause?.frames[0];
    const text = this.note || { starting: "", running: t("Corriendo…"), paused: top ? t("En pausa en {name}, línea {n}", { name: baseName(top.file), n: top.line }) : t("En pausa"), ended: "" }[this.state];
    const status = el("span", "dbg-status" + (this.failed ? " error" : ""), text);
    status.title = text;
    const x = btn("×", t("Cerrar el depurador"), "", true, () => this.close(), "dbg-x");
    this.bar.replaceChildren(
      this.state === "running" ? btn("⏸", t("Pausar"), "F5", true, () => this.togglePause()) : btn("▶", t("Continuar"), "F5", paused, () => this.step("continue"), paused ? "primary" : ""),
      btn("↷", t("Siguiente línea"), "F10", paused, () => this.step("over")),
      btn("↓", t("Entrar"), "F11", paused, () => this.step("in")),
      btn("↑", t("Salir"), "⇧F11", paused, () => this.step("out")),
      btn("↻", t("Reiniciar"), "", !!this.run && !this.starting, () => this.restart()),
      btn("■", t("Detener"), "⇧F5", this.active, () => this.stop()),
      status,
      x,
    );
  }

  private drawStack(): void {
    const frames = this.pause?.frames ?? [];
    this.stack.replaceChildren(...frames.map((f) => {
      const b = el("button", "dbg-frame" + (f === this.frame ? " active" : ""));
      b.append(el("span", "dbg-name", f.name || t("(archivo)")), el("span", "dbg-type", `${baseName(f.file)}:${f.line}`));
      b.title = this.editorPath(f.file);
      b.addEventListener("click", () => void this.select(f));
      return b;
    }));
    this.drawBar();
  }

  private async drawValues(): Promise<void> {
    const turn = ++this.drawing;
    const f = this.frame!;
    const run = this.run!;
    const scopes = await run.adapter.scopes(f.id).catch((): Scope[] => []);
    const titles = { local: t("Aquí"), closure: t("De las funciones de afuera"), global: t("Del archivo") };
    const parts: Node[] = [];
    for (const s of scopes) {
      if (scopes.length > 1) parts.push(el("div", "dbg-scope", titles[s.kind]));
      if (!s.vars.length) parts.push(el("div", "dbg-empty", t("Sin variables todavía")));
      // Solo donde el nombre a secas se refiere a esa misma variable.
      const editable = s.kind === "local" || scopes.length === 1;
      for (const v of s.vars) parts.push(await this.node(v, `${f.name}/${s.kind}/${v.name}`, 0, editable && v.name !== "this"));
    }
    if (turn !== this.drawing || this.frame !== f) return;
    const scroll = this.values.scrollTop;
    this.values.replaceChildren(...parts);
    this.values.scrollTop = scroll;
  }

  /** Renglón de un valor; si se había abierto en la pausa anterior, sigue abierto. */
  private async node(v: Value, key: string, depth: number, editable = false): Promise<HTMLElement> {
    const box = el("div");
    const row = el("div", "dbg-row");
    row.style.paddingLeft = `${6 + depth * 14}px`;
    const twist = el("span", "dbg-twist", v.ref === undefined ? "" : "▸");
    const value = el("span", "dbg-value", v.value);
    const old = this.before.get(key);
    this.now.set(key, v.value);
    if (old !== undefined && old !== v.value) value.classList.add("changed");
    value.title = v.type ? `${v.value}\n${v.type}` : v.value;
    row.append(twist, el("span", "dbg-name", v.name), value);
    box.append(row);
    if (editable) {
      value.title += "\n" + t("Doble clic para cambiarlo");
      value.addEventListener("dblclick", () => this.edit(v, value));
    }
    if (v.ref === undefined) return box;
    row.classList.add("more");
    const kids = el("div");
    box.append(kids);
    const show = async () => {
      const list = await this.run!.adapter.children(v.ref!).catch((): Value[] => []);
      twist.textContent = "▾";
      kids.replaceChildren(...(await Promise.all(list.map((c) => this.node(c, `${key}/${c.name}`, depth + 1)))));
    };
    row.addEventListener("click", (e) => {
      if (e.detail > 1 || (e.target as HTMLElement).tagName === "INPUT") return;
      if (this.open.delete(key)) {
        twist.textContent = "▸";
        kids.replaceChildren();
      } else {
        this.open.add(key);
        void show();
      }
    });
    if (this.open.has(key) && depth < 12) await show();
    return box;
  }

  private edit(v: Value, at: HTMLElement): void {
    const f = this.frame;
    if (!f || this.state !== "paused") return;
    const input = el("input", "dbg-input");
    input.value = v.value;
    at.replaceWith(input);
    input.select();
    let done = false;
    const finish = async (save: boolean) => {
      if (done) return;
      done = true;
      if (save && input.value.trim() && input.value !== v.value) {
        try {
          await this.run!.adapter.evaluate(f.id, `${v.name} = ${input.value}`);
        } catch (e) {
          this.note = String((e as Error).message);
          this.failed = true;
          this.drawBar();
        }
      }
      if (this.frame === f) {
        void this.drawValues();
        void this.drawWatch();
      }
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.isComposing) void finish(true);
      else if (e.key === "Escape") void finish(false);
    });
    input.addEventListener("blur", () => void finish(false));
  }

  private saveWatch(list: string[]): void {
    this.watch = [...new Set(list)];
    localStorage.setItem(WATCH_KEY, JSON.stringify(this.watch));
    void this.drawWatch();
  }

  private async drawWatch(): Promise<void> {
    const f = this.frame;
    const rows = await Promise.all(this.watch.map(async (text) => {
      let v: Value = { name: text, value: "", type: "" };
      let error = false;
      if (f && this.run) {
        // En Python "quiet" solo acepta expresiones; en Node no deja llamar a casi nada.
        v = await this.run.adapter.evaluate(f.id, text, this.run.kind === "python").catch((e: Error) => {
          error = true;
          return { name: text, value: e.message, type: "" };
        });
      }
      const box = await this.node({ ...v, name: text }, `watch/${text}`, 0);
      if (error) box.querySelector(".dbg-value")!.classList.add("error");
      const x = el("button", "dbg-del", "×");
      x.setAttribute("aria-label", t("Dejar de vigilar {name}", { name: text }));
      x.addEventListener("click", (e) => {
        e.stopPropagation();
        this.saveWatch(this.watch.filter((w) => w !== text));
      });
      box.firstElementChild!.append(x);
      return box;
    }));
    if (this.frame === f) this.watchList.replaceChildren(...rows);
  }
}
