/**
 * Depurador: habla con el programa detenido, sin saber nada de la interfaz.
 * Python usa nuestro `morph_dbg.py`; Node (JS y TS), el inspector que ya trae
 * (protocolo de Chrome DevTools).
 */
import { generatedPositionFor, LEAST_UPPER_BOUND, originalPositionFor, TraceMap } from "@jridgewell/trace-mapping";
import { nodeExec, pyRun, quoteArg, relPath, type ProjectInfo } from "./devtools";

export type DebugKind = "python" | "node";

export interface Frame {
  id: number;
  name: string;
  /** Ruta real del archivo (sin enlaces simbólicos). */
  file: string;
  /** Desde 1. */
  line: number;
}

export interface Value {
  name: string;
  value: string;
  type: string;
  /** Se puede abrir para ver lo que tiene dentro. */
  ref?: string | number;
}

export interface Scope { kind: "local" | "closure" | "global"; vars: Value[] }

export interface Pause {
  reason: "breakpoint" | "step" | "pause" | "exception";
  /** El error, si se detuvo por uno. */
  text: string;
  frames: Frame[];
}

export type Step = "continue" | "over" | "in" | "out";

export interface AdapterEvents {
  paused(p: Pause): void;
  resumed(): void;
  /** El programa terminó: ya se puede soltar la conexión. */
  ended(): void;
  /** Para leer mapas de código fuente que están en su propio archivo. */
  readFile(path: string): Promise<string>;
}

export interface Adapter {
  /** Arranca el programa; con `entry`, se detiene en su primera línea. */
  start(breaks: Map<string, number[]>, entry: string | null): Promise<void>;
  setBreaks(file: string, lines: number[]): Promise<void>;
  step(how: Step): void;
  pause(): void;
  scopes(frame: number): Promise<Scope[]>;
  children(ref: string | number): Promise<Value[]>;
  /** `quiet`: solo mirar, sin efectos (globo al pasar el ratón). */
  evaluate(frame: number, text: string, quiet?: boolean): Promise<Value>;
  receive(msg: string): void;
}

const isWin = typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent);

/** Para comparar rutas: "C:\A\b.ts" y "c:/A/b.ts" son la misma. */
export const pathKey = (p: string): string => (/^[A-Za-z]:[\\/]/.test(p) || p.startsWith("\\\\") ? p.replace(/\\/g, "/").toLowerCase() : p);

// ---------- Comando ----------

export function debugKind(path: string, p: Pick<ProjectInfo, "node_pm"> | null): DebugKind | null {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "py") return "python";
  // Bun y Deno no son Node: no cargan nuestro archivo de arranque.
  if (["js", "mjs", "cjs", "ts", "mts", "cts", "tsx", "jsx"].includes(ext) && !/\.d\.[cm]?ts$/.test(path)) return p?.node_pm === "bun" || p?.node_pm === "deno" ? null : "node";
  return null;
}

/** Como ▶ Correr, pero cargando el depurador. Las variables MORPH_DBG_* ya están en la terminal. */
export function debugCommand(path: string, p: Pick<ProjectInfo, "root" | "node_pm" | "python_pm"> | null, windows = isWin): string | null {
  const kind = debugKind(path, p);
  const file = quoteArg(p ? relPath(path, p.root) : path, windows);
  if (kind === "python") return pyRun(p?.python_pm ?? null, windows ? `python $env:MORPH_DBG_PY ${file}` : `python3 "$MORPH_DBG_PY" ${file}`);
  if (kind !== "node") return null;
  const run = /\.[cm]?js$/i.test(path) ? `node ${file}` : `${nodeExec(p?.node_pm ?? null)} tsx ${file}`;
  // Se respeta lo que ya tenga NODE_OPTIONS.
  return windows ? `$env:NODE_OPTIONS="$env:NODE_OPTIONS $env:MORPH_DBG_NODE"; ${run}` : `NODE_OPTIONS="$NODE_OPTIONS $MORPH_DBG_NODE" ${run}`;
}

// ---------- Peticiones con respuesta ----------

class Calls {
  private next = 0;
  private waiting = new Map<number, { ok(v: any): void; fail(e: Error): void }>();

  constructor(private send: (msg: string) => void) {}

  ask(msg: object): Promise<any> {
    const id = ++this.next;
    return new Promise((ok, fail) => {
      this.waiting.set(id, { ok, fail });
      this.send(JSON.stringify({ id, ...msg }));
    });
  }

  tell(msg: object): void {
    this.send(JSON.stringify(msg));
  }

  answer(id: number, value: unknown, error?: string): void {
    const w = this.waiting.get(id);
    this.waiting.delete(id);
    if (error !== undefined) w?.fail(new Error(error));
    else w?.ok(value);
  }
}

// ---------- Python ----------

export class PythonAdapter implements Adapter {
  private calls: Calls;

  constructor(send: (msg: string) => void, private on: AdapterEvents) {
    this.calls = new Calls(send);
  }

  receive(text: string): void {
    const m = JSON.parse(text);
    if (m.ev === "paused") this.on.paused({ reason: m.reason, text: m.text, frames: m.frames.map((f: Frame) => ({ ...f, name: f.name === "<module>" ? "" : f.name })) });
    else if (m.ev === "resumed") this.on.resumed();
    else if (typeof m.id === "number") this.calls.answer(m.id, m.ok, m.error);
  }

  async start(breaks: Map<string, number[]>, entry: string | null): Promise<void> {
    for (const [file, lines] of breaks) await this.setBreaks(file, lines);
    this.calls.tell({ cmd: "start", entry: entry !== null });
  }

  async setBreaks(file: string, lines: number[]): Promise<void> {
    await this.calls.ask({ cmd: "breaks", file, lines });
  }

  step(how: Step): void {
    this.calls.tell({ cmd: how });
  }

  pause(): void {
    this.calls.tell({ cmd: "pause" });
  }

  scopes(frame: number): Promise<Scope[]> {
    return this.calls.ask({ cmd: "scopes", frame });
  }

  children(ref: string | number): Promise<Value[]> {
    return this.calls.ask({ cmd: "children", ref });
  }

  evaluate(frame: number, text: string, quiet = false): Promise<Value> {
    return this.calls.ask({ cmd: "eval", frame, text, quiet });
  }
}

// ---------- Node ----------

/** "file:///C:/a%20b.js?x" → "C:\a b.js"; null si no es un archivo. */
export function urlToPath(url: string): string | null {
  if (/^([A-Za-z]:[\\/]|\/)/.test(url)) return url;
  const m = /^file:\/\/([^/]*)(\/[^?#]*)/.exec(url);
  if (!m) return null;
  let p: string;
  try {
    p = decodeURIComponent(m[2]);
  } catch {
    p = m[2];
  }
  if (/^\/[A-Za-z]:/.test(p)) return p.slice(1).replace(/\//g, "\\");
  return m[1] ? `\\\\${m[1]}${p.replace(/\//g, "\\")}` : p;
}

function fileUrl(path: string): string {
  const slashes = path.replace(/\\/g, "/");
  return (slashes.startsWith("//") ? "file:" : slashes.startsWith("/") ? "file://" : "file:///") + encodeURI(slashes).replace(/[?#]/g, encodeURIComponent);
}

/** Expresión para encontrar un archivo por su dirección, esté o no ya cargado. */
export function urlRegex(path: string): string {
  const win = /^([A-Za-z]:|\\)/.test(path);
  const url = fileUrl(path);
  const esc = (s: string) => {
    const e = s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return win ? e.replace(/[a-z]/gi, (c) => `[${c.toLowerCase()}${c.toUpperCase()}]`) : e;
  };
  return `^(${esc(url)}|${esc(path)})([?#].*)?$`;
}

interface Script { path: string | null; map: Promise<TraceMap | null> | null; loaded: TraceMap | null; shift: number }

const CJS_NAMES = new Set(["exports", "require", "module", "__filename", "__dirname"]);

/** Un objeto del inspector como texto corto. */
export function describe(o: any): string {
  if (!o) return "";
  if (o.type === "string") return JSON.stringify(o.value ?? o.description ?? "");
  if (o.type === "undefined") return "undefined";
  if (o.subtype === "null") return "null";
  if (o.type === "function") return /^class\b/.test(o.description ?? "") ? (o.description.split("{")[0].trim() as string) : `ƒ ${/^(?:async\s+)?(?:function\s*\*?\s*)?([\w$]*)/.exec(o.description ?? "")?.[1] ?? ""}()`;
  if (o.type !== "object") return String(o.unserializableValue ?? o.description ?? o.value);
  if (o.subtype === "error") return String(o.description ?? "").split("\n")[0];
  const p = o.preview;
  if (!p || ["date", "regexp", "promise", "proxy"].includes(o.subtype)) return String(o.description ?? "");
  const item = (x: any): string => (x.type === "string" ? JSON.stringify(x.value) : x.type === "function" ? "ƒ" : x.value || x.type);
  const more = p.overflow ? ", …" : "";
  if (p.entries) return `${o.description} {${p.entries.map((e: any) => (e.key ? `${describePreview(e.key)} => ` : "") + describePreview(e.value)).join(", ")}${more}}`;
  if (o.subtype === "array" || o.subtype === "typedarray") return `${/^Array\(/.test(o.description ?? "") ? "" : o.description + " "}[${p.properties.map(item).join(", ")}${more}]`;
  return `${o.description === "Object" ? "" : (o.description ?? "") + " "}{${p.properties.map((x: any) => `${x.name}: ${item(x)}`).join(", ")}${more}}`;
}

const describePreview = (p: any): string => (p.type === "string" ? JSON.stringify(p.description) : String(p.description ?? p.type));

export class NodeAdapter implements Adapter {
  private calls: Calls;
  private scripts = new Map<string, Script>();
  private breaks = new Map<string, { file: string; lines: number[]; ids: string[]; byUrl: boolean }>();
  private frames: any[] = [];
  private context: number | null = null;
  /** Archivo en cuya primera línea hay que detenerse (null: ya pasó, o no hace falta). */
  private entry: string | null = null;
  /** Pasos dados desde que empezó el archivo de entrada hasta llegar a la primera línea del usuario. */
  private entrySteps = -1;
  /** Texto agregado al principio del archivo de entrada: corre las columnas de su primera línea. */
  private prefix: { key: string; length: number } | null = null;
  private pauseAsked = false;
  private running = true;

  constructor(send: (msg: string) => void, private on: AdapterEvents) {
    this.calls = new Calls(send);
  }

  private cdp(method: string, params: object = {}): Promise<any> {
    return this.calls.ask({ method, params });
  }

  receive(text: string): void {
    const m = JSON.parse(text);
    if (typeof m.id === "number") return this.calls.answer(m.id, m.result, m.error?.message);
    const p = m.params;
    if (m.method === "Debugger.scriptParsed") this.addScript(p);
    else if (m.method === "Debugger.paused") void this.onPaused(p);
    else if (m.method === "Runtime.executionContextCreated") this.context ??= p.context.id;
    else if (m.method === "NodeRuntime.waitingForDisconnect" || (m.method === "Runtime.executionContextDestroyed" && p.executionContextId === this.context)) this.on.ended();
  }

  async start(breaks: Map<string, number[]>, entry: string | null): Promise<void> {
    this.entry = entry;
    await Promise.all([
      this.cdp("Runtime.enable"),
      this.cdp("NodeRuntime.enable").catch(() => {}),
      this.cdp("Debugger.enable"),
      this.cdp("Debugger.setPauseOnExceptions", { state: "uncaught" }),
      // No meterse en el código de Node ni en los paquetes instalados.
      this.cdp("Debugger.setBlackboxPatterns", { patterns: ["^node:", "[/\\\\]node_modules[/\\\\]"] }),
      // Detenerse antes de correr cada archivo que viene de TS (o el de entrada),
      // para poner ahí sus puntos de pausa a tiempo.
      this.cdp("Debugger.setInstrumentationBreakpoint", { instrumentation: entry ? "beforeScriptExecution" : "beforeScriptWithSourceMapExecution" }),
    ]);
    await this.cdp("NodeRuntime.notifyWhenWaitingForDisconnect", { enabled: true }).catch(() => {});
    for (const [file, lines] of breaks) await this.setBreaks(file, lines);
    await this.cdp("Runtime.runIfWaitingForDebugger");
  }

  // ---- archivos y sus mapas ----

  private addScript(p: any): void {
    const path = urlToPath(p.url);
    const script: Script = { path, map: null, loaded: null, shift: path && this.prefix?.key === pathKey(path) ? this.prefix.length : 0 };
    if (p.sourceMapURL && path && !/[\\/]node_modules[\\/]/.test(path)) {
      script.map = this.loadMap(p.sourceMapURL, p.url).then((m) => (script.loaded = m)).catch(() => null);
    }
    this.scripts.set(p.scriptId, script);
  }

  private async loadMap(ref: string, scriptUrl: string): Promise<TraceMap | null> {
    const base = /^file:/.test(scriptUrl) ? scriptUrl.replace(/[?#].*$/, "") : fileUrl(scriptUrl);
    const inline = /^data:[^,]*?(;base64)?,/.exec(ref);
    let url = base;
    let text: string;
    if (inline) {
      const body = ref.slice(inline[0].length);
      text = inline[1] ? new TextDecoder().decode(Uint8Array.from(atob(body), (c) => c.charCodeAt(0))) : decodeURIComponent(body);
    } else {
      url = new URL(ref, base).href;
      const path = urlToPath(url);
      if (!path) return null;
      text = await this.on.readFile(path);
    }
    const json = JSON.parse(text);
    // Un .ts convertido al vuelo es su propio original, aunque tsx le cambie el nombre (.mts → .ts).
    if (/\.([cm]?ts|[tj]sx)$/i.test(base) && json.sources?.length === 1) Object.assign(json, { sources: [base], sourceRoot: "" });
    return new TraceMap(json, url);
  }

  /** Posición en el archivo que escribió el usuario (líneas desde 1). */
  private original(loc: any): { file: string; line: number } | null {
    const s = this.scripts.get(loc.scriptId);
    if (!s?.path) return null;
    if (s.loaded) {
      const o = originalPositionFor(s.loaded, { line: loc.lineNumber + 1, column: Math.max(0, (loc.columnNumber ?? 0) - (loc.lineNumber ? 0 : s.shift)) });
      const file = o.source && urlToPath(o.source);
      if (file && o.line !== null) return { file, line: o.line };
    }
    return { file: s.path, line: loc.lineNumber + 1 };
  }

  /**
   * Un `return` se detiene en su último carácter; si el JS generado no tiene
   * punto y coma, ese es el "}" de la función, que viene de otra línea.
   */
  private async beforeReturn(loc: any): Promise<any> {
    if (!this.scripts.get(loc.scriptId)?.loaded || !loc.columnNumber) return loc;
    const r = await this.cdp("Debugger.getPossibleBreakpoints", { start: loc, end: { ...loc, columnNumber: loc.columnNumber + 1 } }).catch(() => null);
    return r?.locations?.[0]?.type === "return" ? { ...loc, columnNumber: loc.columnNumber - 1 } : loc;
  }

  // ---- puntos de pausa ----

  async setBreaks(file: string, lines: number[]): Promise<void> {
    const key = pathKey(file);
    const old = this.breaks.get(key);
    const mapped = [...this.scripts].filter(([, s]) => s.loaded && this.sourceIn(s.loaded, key) !== null);
    const entry = { file, lines, ids: [] as string[], byUrl: !mapped.length };
    this.breaks.set(key, entry);
    await Promise.all((old?.ids ?? []).map((breakpointId) => this.cdp("Debugger.removeBreakpoint", { breakpointId }).catch(() => {})));
    if (entry.byUrl) {
      const regex = urlRegex(file);
      for (const n of lines) {
        const r = await this.cdp("Debugger.setBreakpointByUrl", { urlRegex: regex, lineNumber: n - 1 }).catch(() => null);
        if (r) entry.ids.push(r.breakpointId);
      }
    } else for (const [scriptId, s] of mapped) await this.placeMapped({ scriptId }, s.loaded!, key, s.shift);
  }

  private sourceIn(map: TraceMap, key: string): string | null {
    return map.resolvedSources.find((s) => s && pathKey(urlToPath(s) ?? "") === key) ?? null;
  }

  /** Pone los puntos de todos los archivos de los que salió este JS. */
  private async placeAll(js: { scriptId: string } | { urlRegex: string }, map: TraceMap, shift = 0): Promise<void> {
    for (const s of map.resolvedSources) if (s) await this.placeMapped(js, map, pathKey(urlToPath(s) ?? ""), shift);
  }

  /** Pone los puntos de un archivo de TS en el JS que salió de él (ya cargado o por cargar). */
  private async placeMapped(js: { scriptId: string } | { urlRegex: string }, map: TraceMap, key: string, shift: number): Promise<void> {
    const b = this.breaks.get(key);
    const source = this.sourceIn(map, key);
    if (!b || !source) return;
    if (b.byUrl) {
      // Se habían puesto por número de línea, que en el JS generado es otra.
      b.byUrl = false;
      await Promise.all(b.ids.splice(0).map((breakpointId) => this.cdp("Debugger.removeBreakpoint", { breakpointId }).catch(() => {})));
    }
    for (const n of b.lines) {
      // Una línea sin código (comentario, tipo) pasa a la siguiente que sí tenga.
      for (let line = n; line < n + 60; line++) {
        const g = generatedPositionFor(map, { source, line, column: 0, bias: LEAST_UPPER_BOUND });
        if (g.line === null) continue;
        const at = { lineNumber: g.line - 1, columnNumber: g.column + (g.line === 1 ? shift : 0) };
        const r = await ("scriptId" in js ? this.cdp("Debugger.setBreakpoint", { location: { ...js, ...at } }) : this.cdp("Debugger.setBreakpointByUrl", { ...js, ...at })).catch(() => null);
        if (r) b.ids.push(r.breakpointId);
        break;
      }
    }
  }

  // ---- pausas ----

  private async onPaused(p: any): Promise<void> {
    const top = p.callFrames[0];
    // Avisos de que un archivo está por correr: de Node (módulos ES) o de
    // morph_dbg.cjs (CommonJS). Es el momento de poner sus puntos de pausa.
    if (p.reason === "instrumentation") {
      const scriptId: string = p.data?.scriptId ?? top.location.scriptId;
      const s = this.scripts.get(scriptId);
      const map = (await s?.map) ?? null;
      if (map) await this.placeAll({ scriptId }, map);
      if (s?.path && this.isEntry(s.path)) {
        this.entry = null;
        this.entrySteps = 0;
        await this.cdp("Debugger.setBreakpoint", { location: top.location }).catch(() => {});
      }
      return this.go("Debugger.resume");
    }
    if (top?.functionName === "__morph_compile") {
      const get = async (expression: string) => (await this.cdp("Debugger.evaluateOnCallFrame", { callFrameId: top.callFrameId, expression, returnByValue: true })).result.value as string;
      const [file, ref] = [await get("file"), await get("sourceMap")];
      if (this.isEntry(file)) {
        this.entry = null;
        this.entrySteps = 0;
        // Sin perder el modo estricto, que solo vale si es lo primero.
        const strict = /^(?:#!.*)?(?:\s|\/\/.*|\/\*[^]*?\*\/)*(['"])use strict\1/.test(await get("code"));
        const text = (strict ? '"use strict";' : "") + "debugger;";
        this.prefix = { key: pathKey(file), length: text.length };
        await get(`void (code = ${JSON.stringify(text)} + code.replace(/^#!/, "//"))`);
      }
      const map = ref ? await this.loadMap(ref, fileUrl(file)).catch(() => null) : null;
      if (map) await this.placeAll({ urlRegex: urlRegex(file) }, map, this.prefix?.key === pathKey(file) ? this.prefix.length : 0);
      return this.go("Debugger.resume");
    }
    await Promise.all(p.callFrames.map((f: any) => this.scripts.get(f.location.scriptId)?.map));
    const first = this.entrySteps >= 0;
    if (first) {
      // Se salta lo que agregamos nosotros y lo que agrega el compilador.
      const loc = top.location;
      const s = this.scripts.get(loc.scriptId);
      const ours = !loc.lineNumber && loc.columnNumber < (s?.shift ?? 0);
      const added = !!s?.loaded && !this.fromUser(loc);
      if ((ours || added) && this.entrySteps++ < 300) return this.go("Debugger.stepInto");
      this.entrySteps = -1;
    }

    const frames: Frame[] = [];
    for (const [id, f] of p.callFrames.entries()) {
      // Ni nuestro archivo de arranque ni las funciones que agrega tsx.
      if (/[\\/]morph_dbg\.cjs$/.test(this.scripts.get(f.location.scriptId)?.path ?? "") || (id && this.scripts.get(f.location.scriptId)?.loaded && !this.fromUser(f.location))) continue;
      const o = this.original(id ? f.location : await this.beforeReturn(f.location));
      if (o && !/[\\/]node_modules[\\/]/.test(o.file)) frames.push({ id, name: f.functionName, file: o.file, line: o.line });
    }
    if (!frames.length) return this.go("Debugger.resume");
    this.frames = p.callFrames;
    this.running = false;
    const error = p.reason === "exception" || p.reason === "promiseRejection";
    const reason = error ? "exception" : p.hitBreakpoints?.length && !first ? "breakpoint" : this.pauseAsked ? "pause" : "step";
    this.pauseAsked = false;
    this.on.paused({ reason, text: error ? describe(p.data) : "", frames });
  }

  private isEntry(path: string): boolean {
    return this.entry !== null && pathKey(path) === pathKey(this.entry);
  }

  /** ¿Este punto del JS generado viene de alguna línea del usuario? */
  private fromUser(loc: any): boolean {
    const s = this.scripts.get(loc.scriptId)!;
    return originalPositionFor(s.loaded!, { line: loc.lineNumber + 1, column: Math.max(0, loc.columnNumber - (loc.lineNumber ? 0 : s.shift)) }).line !== null;
  }

  private go(method: string): void {
    void this.cdp(method).catch(() => {});
  }

  step(how: Step): void {
    if (this.running) return;
    this.running = true;
    this.frames = [];
    void this.cdp("Runtime.releaseObjectGroup", { objectGroup: "morph" }).catch(() => {});
    this.go({ continue: "Debugger.resume", over: "Debugger.stepOver", in: "Debugger.stepInto", out: "Debugger.stepOut" }[how]);
    this.on.resumed();
  }

  pause(): void {
    this.pauseAsked = true;
    this.go("Debugger.pause");
  }

  // ---- valores ----

  private value(name: string, o: any): Value {
    const leaf = !o?.objectId || o.type === "function" || ["null", "regexp", "date"].includes(o.subtype);
    return { name, value: describe(o).slice(0, 1000), type: o?.className ?? o?.type ?? "", ...(leaf ? {} : { ref: o.objectId }) };
  }

  async scopes(frame: number): Promise<Scope[]> {
    const f = this.frames[frame];
    if (!f) return [];
    const out: Scope[] = [];
    for (const s of f.scopeChain) {
      if (s.type === "global") continue;
      const kind = s.type === "local" || s.type === "block" || s.type === "catch" ? "local" : s.type === "closure" ? "closure" : "global";
      let vars = await this.children(s.object.objectId);
      // Lo que Node y tsx agregan a cada archivo no es del usuario.
      if (s.type === "closure" || (vars.some((v) => v.name === "__filename") && vars.some((v) => v.name === "require"))) vars = vars.filter((v) => !CJS_NAMES.has(v.name));
      if (this.scripts.get(f.location.scriptId)?.loaded) vars = vars.filter((v) => !/^__[a-z]\w*$/i.test(v.name) && !/^import_\w+$/.test(v.name));
      const same = out.find((x) => x.kind === kind);
      // De adentro hacia afuera: un nombre repetido es el de más adentro.
      if (same) same.vars.push(...vars.filter((v) => !same.vars.some((x) => x.name === v.name)));
      else out.push({ kind, vars });
    }
    const self = f.this;
    if (self?.objectId && f.functionName && !["global", "Object"].includes(self.className)) {
      const local = out.find((s) => s.kind === "local");
      const v = await this.evaluate(frame, "this").catch(() => this.value("this", self));
      if (local) local.vars.unshift(v);
      else out.unshift({ kind: "local", vars: [v] });
    }
    return out.filter((s) => s.vars.length || s.kind === "local");
  }

  async children(ref: string | number): Promise<Value[]> {
    const r = await this.cdp("Runtime.getProperties", { objectId: ref, ownProperties: true, generatePreview: true });
    const vars: Value[] = r.result
      .filter((p: any) => p.name !== "__proto__" && (p.enumerable || p.value === undefined || p.name === "message" || p.name === "stack"))
      .map((p: any) => (p.value ? this.value(p.name, p.value) : { name: p.name, value: p.get ? "(get)" : "undefined", type: "" }));
    for (const p of r.internalProperties ?? []) if (p.value && ["[[Entries]]", "[[PromiseState]]", "[[PromiseResult]]"].includes(p.name)) vars.push(this.value(p.name, p.value));
    return vars.length > 200 ? [...vars.slice(0, 200), { name: "…", value: `+${vars.length - 200}`, type: "" }] : vars;
  }

  async evaluate(frame: number, text: string, quiet = false): Promise<Value> {
    const f = this.frames[frame];
    if (!f) throw new Error("running");
    const r = await this.cdp("Debugger.evaluateOnCallFrame", { callFrameId: f.callFrameId, expression: text, objectGroup: "morph", generatePreview: true, silent: true, throwOnSideEffect: quiet });
    if (r.exceptionDetails) throw new Error(describe(r.exceptionDetails.exception) || r.exceptionDetails.text);
    return this.value(text, r.result);
  }
}
