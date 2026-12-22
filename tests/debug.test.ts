/** Depura programas de verdad con python3, node y tsx. */
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe as group, expect, it } from "vitest";
import { type Adapter, debugCommand, debugKind, NodeAdapter, type Pause, pathKey, PythonAdapter, urlRegex, urlToPath } from "../src/debug";

let dir = "";
let child: ChildProcess | null = null;
let closeAll: (() => void)[] = [];

beforeEach(() => {
  // Con espacio y ñ, como puede ser cualquier carpeta.
  dir = realpathSync(mkdtempSync(join(tmpdir(), "morph año ")));
});
afterEach(() => {
  child?.kill("SIGKILL");
  for (const f of closeAll) f();
  closeAll = [];
  rmSync(dir, { recursive: true, force: true });
});

class Run {
  adapter!: Adapter;
  output = "";
  exit!: Promise<number | null>;
  private pauses: Pause[] = [];
  private wake: (() => void) | null = null;
  readonly on = {
    paused: (p: Pause) => {
      this.pauses.push(p);
      this.wake?.();
    },
    resumed: () => {},
    ended: () => this.close(),
    readFile: async (p: string) => readFileSync(p, "utf8"),
  };
  close = () => {};

  async paused(): Promise<Pause & { at: string }> {
    while (!this.pauses.length) await new Promise<void>((r) => (this.wake = r));
    const p = this.pauses.shift()!;
    return { ...p, at: `${p.frames[0].file.split(/[\\/]/).pop()}:${p.frames[0].line}` };
  }
  async step(how: "continue" | "over" | "in" | "out") {
    this.adapter.step(how);
    return this.paused();
  }
  /** Los valores que se ven: { nombre: texto }. */
  async vars(frame = 0): Promise<Record<string, string>> {
    const scopes = await this.adapter.scopes(frame);
    return Object.fromEntries(scopes.flatMap((s) => s.vars.map((v) => [v.name, v.value])).reverse());
  }
}

function track(run: Run, cmd: string, args: string[], env: Record<string, string>): void {
  const c = spawn(cmd, args, { cwd: dir, env: { ...process.env, ...env } });
  child = c;
  c.stdout!.on("data", (d) => (run.output += d));
  c.stderr!.on("data", (d) => (run.output += d));
  run.exit = new Promise((r) => c.on("close", (code) => r(code)));
}

function write(files: Record<string, string>): void {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name, ".."), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
}

/** Arranca `main` con puntos de pausa por archivo; sin ninguno, se detiene en la primera línea. */
async function debug(main: string, breaks: Record<string, number[]> = {}): Promise<Run> {
  const run = new Run();
  const file = join(dir, main);
  const lines = new Map(Object.entries(breaks).map(([f, l]) => [join(dir, f), l]));
  if (main.endsWith(".py")) {
    await new Promise<void>((ready) => {
      const server = createServer((s) => {
        run.adapter = new PythonAdapter((m) => s.write(m + "\n"), run.on);
        run.close = () => s.destroy();
        let buf = "";
        s.setEncoding("utf8").on("error", () => {}).on("data", (d) => {
          buf += d;
          const parts = buf.split("\n");
          buf = parts.pop()!;
          parts.forEach((p) => run.adapter.receive(p));
        });
        ready();
      }).listen(0, "127.0.0.1", () => {
        const { port } = server.address() as { port: number };
        track(run, "python3", [resolve("src-tauri/debug/morph_dbg.py"), file], { MORPH_DBG: `${port}:clave` });
      });
      closeAll.push(() => server.close());
    });
  } else {
    const out = join(dir, "url");
    const args = main.endsWith("js") ? [file] : [resolve("node_modules/tsx/dist/cli.mjs"), file];
    track(run, process.execPath, args, { NODE_OPTIONS: `--inspect-publish-uid=http --require "${resolve("src-tauri/debug/morph_dbg.cjs")}"`, MORPH_DBG_FILE: out, MORPH_DBG_TARGET: file });
    while (!existsSync(out) || !readFileSync(out, "utf8").endsWith("\n")) await new Promise((r) => setTimeout(r, 20));
    const ws = new WebSocket(readFileSync(out, "utf8").trim());
    await new Promise((r) => (ws.onopen = r));
    run.adapter = new NodeAdapter((m) => ws.readyState === 1 && ws.send(m), run.on);
    run.close = () => ws.close();
    ws.onmessage = (e) => run.adapter.receive(String(e.data));
  }
  closeAll.push(() => run.close());
  await run.adapter.start(lines, lines.size ? null : file);
  return run;
}

const hasPython = spawnSync("python3", ["--version"]).status === 0;

group.skipIf(!hasPython)("Python", { timeout: 20_000 }, () => {
  it("se detiene, muestra valores y avanza paso a paso", async () => {
    write({
      "main.py": [
        "import tienda", //                    1
        "", //                                 2
        "carrito = {'pan': 2, 'leche': 1}", // 3
        "total = tienda.suma(carrito)", //     4
        "print('total', total)", //            5
      ].join("\n"),
      "tienda.py": [
        "PRECIOS = {'pan': 10, 'leche': 25}", // 1
        "", //                                   2
        "def suma(carrito):", //                 3
        "    # comentario", //                   4
        "    t = 0", //                          5
        "    for k, n in carrito.items():", //   6
        "        t += precio(k) * n", //         7
        "    return t", //                       8
        "", //                                   9
        "def precio(k):", //                     10
        "    return PRECIOS[k]", //              11
      ].join("\n"),
    });
    // En un comentario: pasa a la siguiente línea con código.
    const run = await debug("main.py", { "tienda.py": [4] });
    let p = await run.paused();
    expect([p.at, p.reason]).toEqual(["tienda.py:5", "breakpoint"]);
    expect(p.frames.map((f) => f.name)).toEqual(["suma", ""]);
    expect(p.frames[1].line).toBe(4);
    expect(await run.vars()).toMatchObject({ carrito: "{'pan': 2, 'leche': 1}", PRECIOS: "{'pan': 10, 'leche': 25}" });
    expect((await run.step("over")).at).toBe("tienda.py:6");
    expect((await run.step("over")).at).toBe("tienda.py:7");
    p = await run.step("in");
    expect([p.at, p.reason]).toEqual(["tienda.py:11", "step"]);
    expect((await run.vars()).k).toBe("'pan'");
    expect((await run.step("out")).at).toBe("tienda.py:6");
    expect((await run.vars()).t).toBe("20");
    // Cambiar un valor desde la consola afecta al programa.
    await run.adapter.evaluate(0, "t = 1000");
    expect((await run.adapter.evaluate(0, "[t + x for x in (1, 2)]")).value).toBe("[1001, 1002]");
    await expect(run.adapter.evaluate(0, "nada")).rejects.toThrow("NameError");
    expect((await run.step("out")).at).toBe("main.py:5");
    run.adapter.step("continue");
    expect(await run.exit).toBe(0);
    expect(run.output).toBe("total 1025\n");
  });

  it("sin puntos de pausa se detiene en la primera línea, y se ven los objetos por dentro", async () => {
    write({ "a.py": "class P:\n    __slots__ = ('x', 'y')\n    def __init__(self):\n        self.x = [1, 2]\n        self.y = 'ñ'\n    def __repr__(self):\n        raise ValueError\nclass Q:\n    def __init__(self):\n        self.p = [1]\n        self.yo = self\np = P()\nq = Q()\nr = 1\n" });
    const run = await debug("a.py");
    expect((await run.paused()).at).toBe("a.py:1");
    await run.adapter.setBreaks(join(dir, "a.py"), [14]);
    expect((await run.step("continue")).at).toBe("a.py:14");
    // Sin __repr__ propio se ven sus atributos, aunque se contenga a sí mismo.
    expect((await run.vars()).q).toBe("Q(p=[1], yo=Q(p=[1], yo=Q(p=[...], yo=Q(...))))");
    const v = (await run.adapter.scopes(0))[0].vars.find((x) => x.name === "p")!;
    expect(v.value).toContain("P instance");
    const inside = await run.adapter.children(v.ref!);
    expect(inside.map((x) => [x.name, x.value])).toEqual([["x", "[1, 2]"], ["y", "'ñ'"]]);
    expect((await run.adapter.children(inside[0].ref!)).map((x) => x.value)).toEqual(["1", "2"]);
  });

  it("se detiene donde falla el programa", async () => {
    write({ "a.py": "def f(d):\n    return d['x']\n\nf({'y': 1})\n" });
    const run = await debug("a.py", { "otro.py": [1] });
    const p = await run.paused();
    expect([p.at, p.reason, p.text]).toEqual(["a.py:2", "exception", "KeyError: 'x'"]);
    expect((await run.vars()).d).toBe("{'y': 1}");
    run.adapter.step("continue");
    expect(await run.exit).toBe(1);
    expect(run.output).toContain('a.py", line 2, in f');
    expect(run.output).not.toContain("morph_dbg");
  });

  it("si la app se cierra en plena pausa, el programa no sigue", async () => {
    write({ "a.py": "x = 1\nprint('siguio')\n" });
    const run = await debug("a.py");
    await run.paused();
    run.close();
    expect(await run.exit).toBe(1);
    expect(run.output).toBe("");
  });

  it("pausa un ciclo que ya estaba corriendo, y acepta puntos nuevos", async () => {
    write({ "a.py": "def gira():\n    n = 0\n    while n >= 0:\n        n += 1\n\ngira()\n" });
    const run = await debug("a.py", { "otro.py": [1] });
    await new Promise((r) => setTimeout(r, 300));
    run.adapter.pause();
    const p = await run.paused();
    expect(p.reason).toBe("pause");
    expect(p.frames[0].name).toBe("gira");
    run.adapter.step("continue");
    await new Promise((r) => setTimeout(r, 100));
    await run.adapter.setBreaks(join(dir, "a.py"), [4]);
    expect((await run.paused()).at).toBe("a.py:4");
    await run.adapter.evaluate(0, "n = -10");
    await run.adapter.setBreaks(join(dir, "a.py"), []);
    run.adapter.step("continue");
    expect(await run.exit).toBe(0);
  });

  it("async, generadores e hilos", async () => {
    write({
      "a.py": [
        "import asyncio, threading", //      1
        "async def dos():", //               2
        "    await asyncio.sleep(0.01)", //  3
        "    return 2", //                   4
        "async def main():", //              5
        "    x = await dos()", //            6
        "    y = x + 1", //                  7
        "    return y", //                   8
        "asyncio.run(main())", //            9
        "def hilo():", //                    10
        "    z = 5", //                      11
        "threading.Thread(target=hilo).start()", // 12
        "def gen():", //                     13
        "    yield 1", //                    14
        "    yield 2", //                    15
        "for g in gen():", //                16
        "    print(g)", //                   17
      ].join("\n"),
    });
    const run = await debug("a.py", { "a.py": [6, 11, 14] });
    expect((await run.paused()).at).toBe("a.py:6");
    expect((await run.step("over")).at).toBe("a.py:7");
    expect((await run.vars()).x).toBe("2");
    let at = (await run.step("continue")).at;
    if (at === "a.py:11") at = (await run.step("continue")).at;
    expect(at).toBe("a.py:14");
    expect((await run.step("over")).at).toBe("a.py:15");
    run.adapter.step("continue");
    expect(await run.exit).toBe(0);
    expect(run.output).toBe("1\n2\n");
  });
});

group("Node", { timeout: 20_000 }, () => {
  it("JS: se detiene, muestra valores y avanza paso a paso", async () => {
    write({
      "main.js": "const { suma } = require('./tienda');\nconst carrito = { pan: 2, leche: 1 };\nconst total = suma(carrito);\nconsole.log('total', total);\n",
      "tienda.js": [
        "const PRECIOS = new Map([['pan', 10], ['leche', 25]]);", // 1
        "class Caja { constructor() { this.t = 0; } mas(n) {", //    2
        "    this.t += n;", //                                       3
        "  } }", //                                                  4
        "exports.suma = (carrito) => {", //                          5
        "  // comentario", //                                        6
        "  const caja = new Caja();", //                             7
        "  for (const [k, n] of Object.entries(carrito)) {", //      8
        "    caja.mas(PRECIOS.get(k) * n);", //                      9
        "  }", //                                                    10
        "  return caja.t;", //                                       11
        "};", //                                                     12
      ].join("\n"),
    });
    const run = await debug("main.js", { "tienda.js": [6, 9] });
    let p = await run.paused();
    expect([p.at, p.reason]).toEqual(["tienda.js:7", "breakpoint"]);
    expect(p.frames[1]).toMatchObject({ line: 3, file: join(dir, "main.js") });
    expect((await run.vars()).carrito).toBe("{pan: 2, leche: 1}");
    expect(await run.vars(p.frames[1].id)).toMatchObject({ carrito: "{pan: 2, leche: 1}" });
    expect(Object.keys(await run.vars(p.frames[1].id))).not.toContain("require");
    p = await run.step("continue");
    expect(p.at).toBe("tienda.js:9");
    expect(await run.vars()).toMatchObject({ k: '"pan"', n: "2", caja: "Caja {t: 0}", PRECIOS: 'Map(2) {"pan" => 10, "leche" => 25}' });
    expect((await run.step("in")).at).toBe("tienda.js:3");
    expect(await run.vars()).toMatchObject({ n: "20", this: "Caja {t: 0}" });
    await run.adapter.evaluate(0, "n = 1000");
    await expect(run.adapter.evaluate(0, "this.t = 5", true)).rejects.toThrow();
    await expect(run.adapter.evaluate(0, "nada")).rejects.toThrow("ReferenceError");
    p = await run.step("out");
    expect(p.at).toBe("tienda.js:8");
    await run.adapter.setBreaks(join(dir, "tienda.js"), []);
    run.adapter.step("continue");
    expect(await run.exit).toBe(0);
    expect(run.output).toContain("total 1025\n");
  });

  it.each(["a.js", "a.mjs", "a.ts", "a.mts"])("%s: sin puntos de pausa se detiene en la primera línea", async (name) => {
    write({ [name]: "function f() {\n  return 1;\n}\n\nconst x = f();\nconst y = x + 1;\nconsole.log(y);\n" });
    const run = await debug(name);
    const p = await run.paused();
    expect(p.reason).toBe("step");
    if (/ts$/.test(name)) {
      // tsx agrega código que sale de la línea de la función.
      expect(p.at).toBe(`${name}:1`);
      expect((await run.step("over")).at).toBe(`${name}:5`);
    } else expect(p.at).toBe(`${name}:5`);
    expect((await run.step("over")).at).toBe(`${name}:6`);
    expect((await run.vars()).x).toBe("1");
    run.adapter.step("continue");
    expect(await run.exit).toBe(0);
    expect(run.output).toContain("2\n");
  });

  it.each(["module", "commonjs"])("TS con tsx (%s): usa las líneas del archivo original", async (type) => {
    write({
      "package.json": JSON.stringify({ type }),
      "src/main.ts": "import { doble } from './doble';\n\ninterface A { n: number }\n\nconst a: A = { n: 4 };\nconst b = doble(a.n);\nconsole.log(b);\n",
      "src/doble.ts": "type N = number;\n\n// comentario\nexport function doble(n: N): N {\n  const r = n * 2;\n  return r;\n}\n",
    });
    const run = await debug("src/main.ts", { "src/doble.ts": [6], "src/main.ts": [3] });
    let p = await run.paused();
    expect([p.at, p.reason]).toEqual(["main.ts:5", "breakpoint"]);
    p = await run.step("continue");
    expect(p.at).toBe("doble.ts:6");
    expect(p.frames.map((f) => f.line)).toEqual([6, 6]);
    expect(await run.vars()).toMatchObject({ n: "4", r: "8" });
    expect((await run.step("out")).at).toMatch(/main\.ts:[67]/);
    // Puntos nuevos con el archivo ya cargado.
    await run.adapter.setBreaks(join(dir, "src/main.ts"), [7]);
    run.adapter.step("continue");
    expect(await run.exit).toBe(0);
    expect(run.output).toContain("8\n");
  });

  it("JS compilado a dist/ con su .map aparte: usa el TS original", async () => {
    write({ "src/a.ts": "interface A { n: number }\n\nconst a: A = { n: 3 };\nconst b = a.n + 1;\nconsole.log(b);\n" });
    const r = spawnSync(process.execPath, [resolve("node_modules/typescript/bin/tsc"), "--outDir", "dist", "--sourceMap", "--module", "nodenext", "src/a.ts"], { cwd: dir });
    expect(r.status, String(r.stdout)).toBe(0);
    const run = await debug("dist/a.js", { "src/a.ts": [4] });
    expect((await run.paused()).at).toBe("a.ts:4");
    expect((await run.step("over")).at).toBe("a.ts:5");
    expect((await run.vars()).b).toBe("4");
    run.adapter.step("continue");
    expect(await run.exit).toBe(0);
  });

  it("respeta #! y el modo estricto en la primera línea", async () => {
    write({ "a.js": "#!/usr/bin/env node\n// hola\n'use strict';\nconst estricto = (function () { return this === undefined; })();\nconsole.log('estricto', estricto);\n" });
    const run = await debug("a.js");
    expect((await run.paused()).at).toBe("a.js:4");
    run.adapter.step("continue");
    expect(await run.exit).toBe(0);
    expect(run.output).toContain("estricto true\n");
  });

  it("se detiene donde falla el programa", async () => {
    write({ "a.js": "function f(o) {\n  return o.x.y;\n}\ntry { f({}); } catch {}\nf({ z: 1 });\n" });
    const run = await debug("a.js", { "otro.js": [1] });
    const p = await run.paused();
    expect([p.at, p.reason]).toEqual(["a.js:2", "exception"]);
    expect(p.text).toContain("TypeError: Cannot read properties of undefined");
    expect((await run.vars()).o).toBe("{z: 1}");
    run.adapter.step("continue");
    expect(await run.exit).toBe(1);
  });

  it("pausa un ciclo que ya estaba corriendo", async () => {
    write({ "a.mjs": "let n = 0;\nwhile (!globalThis.basta) {\n  n++;\n}\n" });
    const run = await debug("a.mjs", { "otro.js": [1] });
    await new Promise((r) => setTimeout(r, 300));
    run.adapter.pause();
    expect((await run.paused()).reason).toBe("pause");
    await run.adapter.evaluate(0, "globalThis.basta = true");
    run.adapter.step("continue");
    expect(await run.exit).toBe(0);
  });
});

group("comandos y rutas", () => {
  const p = (node_pm: string | null, python_pm: string | null = null) => ({ root: "/p", node_pm, python_pm });

  it("arma el comando de cada lenguaje", () => {
    expect(debugCommand("/p/a b.py", p(null, "uv"), false)).toBe(`uv run python3 "$MORPH_DBG_PY" 'a b.py'`);
    expect(debugCommand("/p/a.py", p(null), true)).toBe("python $env:MORPH_DBG_PY a.py");
    expect(debugCommand("/p/src/a.ts", p("pnpm"), false)).toBe('NODE_OPTIONS="$NODE_OPTIONS $MORPH_DBG_NODE" pnpm exec tsx src/a.ts');
    expect(debugCommand("/p/a.mjs", p("npm"), true)).toBe('$env:NODE_OPTIONS="$env:NODE_OPTIONS $env:MORPH_DBG_NODE"; node a.mjs');
    expect(debugCommand("/p/a.ts", p("bun"), false)).toBeNull();
    expect(debugKind("/p/a.go", null)).toBeNull();
    expect(debugKind("/p/a.d.ts", null)).toBeNull();
  });

  it("entiende rutas de Windows", () => {
    expect(urlToPath("file:///C:/a%20b/x.ts?tsx=1")).toBe("C:\\a b\\x.ts");
    expect(urlToPath("node:fs")).toBeNull();
    expect(pathKey("C:\\A\\b.ts")).toBe(pathKey("c:/a/B.ts"));
    expect(new RegExp(urlRegex("C:\\a b\\x.js")).test("file:///c:/A%20b/x.js")).toBe(true);
    expect(new RegExp(urlRegex("/a/x.js")).test("file:///a/xxjs")).toBe(false);
  });
});
