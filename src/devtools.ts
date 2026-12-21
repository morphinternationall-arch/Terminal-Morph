/** Herramientas para programar: scripts del proyecto, entorno de Python/Node y rutas de errores clicables. */
import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "./backend";

export interface Script { source: string; name: string; command: string; detail: string }
export interface Runtime { kind: "node" | "python" | string; version: string; file: string }
export interface ProjectInfo {
  root: string;
  name: string;
  node_pm: string | null;
  python_pm: string | null;
  venv: string | null;
  venv_python: string | null;
  scripts: Script[];
  runtimes: Runtime[];
  /** Con qué se corren las pruebas: vitest, jest o pytest. */
  test_kind: string | null;
}

const demoProject: ProjectInfo = {
  root: "/demo",
  name: "tienda",
  node_pm: "pnpm",
  python_pm: null,
  venv: null,
  venv_python: null,
  scripts: [
    { source: "pnpm", name: "dev", command: "pnpm run dev", detail: "vite" },
    { source: "pnpm", name: "build", command: "pnpm run build", detail: "tsc && vite build" },
    { source: "pnpm", name: "test", command: "pnpm run test", detail: "vitest run" },
    { source: "pnpm", name: "lint", command: "pnpm run lint", detail: "eslint ." },
  ],
  runtimes: [{ kind: "node", version: "22", file: ".nvmrc" }],
  test_kind: "vitest",
};

const demoResults = JSON.stringify({
  numPassedTests: 41, numFailedTests: 2, numPendingTests: 1, startTime: 1, success: false,
  testResults: [
    { name: "/demo/src/retry.test.ts", status: "failed", message: "", endTime: 3201, assertionResults: [
      { fullName: "reintentos espera entre intentos", status: "failed", failureMessages: ["AssertionError: expected 3 to be 2\n    at /demo/src/retry.test.ts:18:17"] },
      { fullName: "reintentos se rinde al tercer error", status: "failed", failureMessages: ["Error: timeout\n    at /demo/src/retry.test.ts:31:5"] },
      { fullName: "reintentos funciona", status: "passed", failureMessages: [] },
    ] },
  ],
});

export const dev = {
  projectScan: (dir: string): Promise<ProjectInfo | null> =>
    isTauri() ? invoke<ProjectInfo | null>("project_scan", { dir }).catch(() => null) : Promise.resolve(dir.startsWith("/demo") ? demoProject : null),
  /** Ruta temporal para el resultado de las pruebas (borra el anterior). */
  tempResultPath: (name: string): Promise<string> =>
    isTauri() ? invoke<string>("temp_result_path", { name }) : Promise.resolve(`/demo/.tmp/${name}`),
  /** Texto formateado con el formateador del proyecto; null si no tiene. */
  formatText: (path: string, text: string): Promise<string | null> =>
    isTauri() ? invoke<string | null>("format_text", { path, text }) : Promise.resolve(null),
  /** Resultado de pruebas guardado por el corredor (en el modo demostración, uno de ejemplo). */
  readResult: (path: string): Promise<string> =>
    isTauri() ? invoke<string>("read_text_file", { path }) : Promise.resolve(demoResults),
  filesExist: (paths: string[]): Promise<boolean[]> =>
    isTauri() ? invoke<boolean[]>("files_exist", { paths }).catch(() => paths.map(() => false)) : Promise.resolve(paths.map((p) => p.startsWith("/demo/"))),
};

// ---------- Entorno activo (lo avisa el shell con OSC 1717;env;…) ----------

/** Lo que el shell tiene activo en la carpeta: Python del venv y versión de Node. */
export interface EnvReport { python?: string; venv?: string; node?: string }

/** "py=3.12.1;venv=.venv;node=v22.11.0" → { python: "3.12.1", venv: ".venv", node: "22.11.0" }. */
export function parseEnvReport(data: string): EnvReport {
  const out: EnvReport = {};
  for (const part of data.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim().replace(/[\x00-\x1f\x7f]/g, "").slice(0, 60);
    if (!v) continue;
    if (k === "py") out.python = v.replace(/^Python\s+/i, "");
    else if (k === "venv") out.venv = v.split(/[\\/]/).pop() || v;
    else if (k === "node") out.node = v.replace(/^v/, "");
  }
  return out;
}

/** Versión corta: 3.12.1 → 3.12; 22.11.0 → 22. */
export const shortVersion = (v: string, parts: number) => v.split(".").slice(0, parts).join(".");

/** Texto corto para la pestaña: "py 3.12 · node 22". */
export function envBadge(e: EnvReport | null | undefined): string {
  if (!e) return "";
  const parts: string[] = [];
  if (e.python) parts.push(`py ${shortVersion(e.python, 2)}`);
  else if (e.venv) parts.push("py");
  if (e.node) parts.push(`node ${shortVersion(e.node, 1)}`);
  return parts.join(" · ");
}

// ---------- Rutas en la salida (errores de tsc, ESLint, pytest, Node…) ----------

export interface FileRef {
  /** Posición en el texto de la línea (fin exclusivo). */
  start: number;
  end: number;
  path: string;
  line?: number;
  col?: number;
}

const EXT = "(?:[cm]?[jt]sx?|py|pyi|ipynb|rs|go|rb|php|java|kts?|swift|c|cc|cpp|h|hpp|cs|vue|svelte|astro|json5?|jsonc|ya?ml|toml|md|mdx|css|scss|sass|less|html?|sh|zsh|bash|ps1|sql|prisma|graphql|gql|lua|exs?|dart|txt|env|lock|cfg|ini)";
// ruta (absoluta, ~/, ./, ../ o relativa con carpetas) + :línea:col o (línea,col)
const PATH_RE = new RegExp(
  `(?:file://)?((?:[A-Za-z]:[\\\\/]|~[\\\\/]|\\.{1,2}[\\\\/]|[\\\\/])?(?:[\\w@.+\\-]+[\\\\/])*[\\w@+\\-][\\w@.+\\-]*\\.${EXT})(?::(\\d+)(?::(\\d+))?|\\((\\d+),\\s?(\\d+)\\))?(?![\\w\\\\/])`,
  "g",
);
const PY_RE = /File "([^"]+)", line (\d+)/g;

/** Busca rutas de archivos con línea opcional en una línea de la terminal. */
export function findFileRefs(text: string): FileRef[] {
  const out: FileRef[] = [];
  for (const m of text.matchAll(PY_RE)) {
    const start = m.index! + 6;
    out.push({ start, end: start + m[1].length, path: m[1], line: Number(m[2]) });
  }
  for (const m of text.matchAll(PATH_RE)) {
    const start = m.index!;
    const end = start + m[0].length;
    const before = start > 0 ? text[start - 1] : " ";
    if (/[\w.\\/@-]/.test(before)) continue; // pedazo de otra palabra
    // Dentro de una dirección web (https://…/app.js) se encarga el addon de enlaces.
    const tokenStart = Math.max(text.lastIndexOf(" ", start), text.lastIndexOf("(", start), text.lastIndexOf("\t", start)) + 1;
    const token = text.slice(tokenStart, end);
    if (/[a-z][a-z0-9+.-]*:\/\//i.test(token) && !/file:\/\//i.test(token)) continue;
    if (out.some((r) => start < r.end && end > r.start)) continue;
    const line = Number(m[2] ?? m[4]) || undefined;
    const col = Number(m[3] ?? m[5]) || undefined;
    out.push({ start, end, path: m[1], line, col });
  }
  return out.sort((a, b) => a.start - b.start);
}

/** Ruta absoluta a partir de la carpeta del panel. null si no se puede saber. */
export function resolveRef(path: string, cwd: string | null, home: string | null): string | null {
  if (/^[A-Za-z]:[\\/]/.test(path) || path.startsWith("/") || path.startsWith("\\")) return path;
  if (path.startsWith("~")) return home ? home.replace(/[\\/]+$/, "") + path.slice(1) : null;
  if (!cwd) return null;
  const parts = cwd.replace(/\\/g, "/").replace(/\/+$/, "").split("/");
  for (const seg of path.replace(/\\/g, "/").split("/")) {
    if (seg === "..") parts.length > 1 && parts.pop();
    else if (seg && seg !== ".") parts.push(seg);
  }
  return parts.join("/") || "/";
}

// ---------- Comandos: pruebas, correr un archivo, dependencias ----------

const isWin = typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent);

/** Comillas para el shell (PowerShell en Windows, sh en lo demás). */
export function quoteArg(s: string, windows = isWin): string {
  if (/^[\w@%+=:,./\\-]+$/.test(s)) return s;
  return windows ? `'${s.replace(/'/g, "''")}'` : `'${s.replace(/'/g, `'\\''`)}'`;
}

/** Cómo correr un binario de node_modules con el gestor del proyecto. */
export function nodeExec(pm: string | null): string {
  return { pnpm: "pnpm exec", yarn: "yarn", bun: "bunx" }[pm ?? ""] ?? "npx";
}

/** Cómo correr algo de Python con el gestor del proyecto (uv run…). */
export function pyRun(pm: string | null, cmd: string): string {
  return pm && ["uv", "poetry", "pdm", "pipenv"].includes(pm) ? `${pm} run ${cmd}` : cmd;
}

/** Ruta relativa a la carpeta del proyecto (con / aunque sea Windows). */
export function relPath(path: string, root: string): string {
  const p = path.replace(/\\/g, "/");
  const r = root.replace(/\\/g, "/").replace(/\/+$/, "");
  return p.toLowerCase().startsWith(r.toLowerCase() + "/") ? p.slice(r.length + 1) : p;
}

/**
 * Comando para correr las pruebas guardando el resultado en `out` (JSON de
 * Vitest/Jest o JUnit de pytest). `files`: solo esos archivos (los que
 * fallaron); en pytest se usa --lf (los que fallaron la última vez).
 */
export function testCommand(p: Pick<ProjectInfo, "test_kind" | "node_pm" | "python_pm" | "root">, out: string, failedFiles: string[] = [], windows = isWin): string | null {
  const q = (s: string) => quoteArg(s, windows);
  const files = failedFiles.map((f) => q(relPath(f, p.root))).join(" ");
  const only = files ? ` ${files}` : "";
  switch (p.test_kind) {
    case "vitest":
      return `${nodeExec(p.node_pm)} vitest run${only} --reporter=default --reporter=json --outputFile.json ${q(out)}`;
    case "jest":
      return `${nodeExec(p.node_pm)} jest${only} --json --outputFile ${q(out)}`;
    case "pytest":
      return `${pyRun(p.python_pm, "pytest")}${failedFiles.length ? " --lf" : ""} -o junit_family=xunit1 --junitxml ${q(out)}`;
    default:
      return null;
  }
}

export interface TestFailure { name: string; file: string; line?: number; message: string }
export interface TestResults {
  passed: number;
  failed: number;
  skipped: number;
  durationMs: number | null;
  failures: TestFailure[];
  /** Archivos con pruebas que fallaron (para repetir solo esos). */
  failedFiles: string[];
}

/** Primera línea útil de un mensaje de error, sin colores. */
const firstLine = (m: string) => (m.replace(/\x1b\[[0-9;]*m/g, "").split("\n").map((l) => l.trim()).find(Boolean) ?? "").slice(0, 300);

/** Línea del archivo de la prueba dentro de un stack ("…/retry.test.ts:18:17"). */
function lineIn(message: string, file: string): number | undefined {
  const base = file.replace(/\\/g, "/").split("/").pop()!;
  for (const r of findFileRefs(message.replace(/\x1b\[[0-9;]*m/g, ""))) {
    if (r.line && r.path.replace(/\\/g, "/").endsWith(base)) return r.line;
  }
  return undefined;
}

/** Resultado de Vitest (--reporter=json) o Jest (--json): el mismo formato. */
export function parseJestJson(text: string): TestResults | null {
  let v: any;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (!v || !Array.isArray(v.testResults)) return null;
  const failures: TestFailure[] = [];
  const failedFiles = new Set<string>();
  let end = 0;
  for (const f of v.testResults) {
    const file = String(f.name ?? "");
    end = Math.max(end, Number(f.endTime) || 0);
    const asserts: any[] = Array.isArray(f.assertionResults) ? f.assertionResults : [];
    let failedHere = false;
    for (const a of asserts) {
      if (a.status !== "failed") continue;
      failedHere = true;
      const msg = (a.failureMessages ?? []).join("\n");
      failures.push({ name: String(a.fullName ?? a.title ?? ""), file, line: a.location?.line ?? lineIn(msg, file), message: firstLine(msg) });
    }
    if (f.status === "failed" && !failedHere) {
      // El archivo no llegó a correr (error de sintaxis, import que falta…).
      failures.push({ name: file.replace(/\\/g, "/").split("/").pop()!, file, line: lineIn(String(f.message ?? ""), file), message: firstLine(String(f.message ?? "")) });
      failedHere = true;
    }
    if (failedHere) failedFiles.add(file);
  }
  const start = Number(v.startTime) || 0;
  return {
    passed: Number(v.numPassedTests) || 0,
    failed: Number(v.numFailedTests) || failures.length,
    skipped: (Number(v.numPendingTests) || 0) + (Number(v.numTodoTests) || 0),
    durationMs: start && end > start ? end - start : null,
    failures,
    failedFiles: [...failedFiles],
  };
}

const unxml = (s: string) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#10;/g, "\n").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&amp;/g, "&");
const attrs = (s: string) => Object.fromEntries([...s.matchAll(/([\w:-]+)="([^"]*)"/g)].map((m) => [m[1], unxml(m[2])]));

/** Resultado de pytest (--junitxml con junit_family=xunit1, que trae archivo y línea). */
export function parseJunitXml(text: string, root: string): TestResults | null {
  if (!/<testsuite/.test(text)) return null;
  let passed = 0;
  let skipped = 0;
  let time = 0;
  const failures: TestFailure[] = [];
  const failedFiles = new Set<string>();
  for (const s of text.matchAll(/<testsuite\b([^>]*)>/g)) time += Number(attrs(s[1]).time) || 0;
  for (const m of text.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const a = attrs(m[1]);
    const body = m[2] ?? "";
    const bad = /<(failure|error)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/.exec(body);
    if (bad) {
      const b = attrs(bad[2]);
      const rel = a.file ?? (a.classname ?? "").replace(/\./g, "/") + ".py";
      const file = /^([A-Za-z]:)?[\\/]/.test(rel) ? rel : root.replace(/[\\/]+$/, "") + "/" + rel;
      const line = a.line !== undefined && a.line !== "" ? Number(a.line) + 1 : undefined; // pytest cuenta desde 0
      failures.push({ name: a.name ?? "", file, line, message: firstLine(b.message || unxml(bad[3] ?? "")) });
      failedFiles.add(file);
    } else if (/<skipped\b/.test(body)) skipped++;
    else passed++;
  }
  return { passed, failed: failures.length, skipped, durationMs: time ? Math.round(time * 1000) : null, failures, failedFiles: [...failedFiles] };
}

/** Comando para correr un archivo, desde la carpeta del proyecto. null = no se sabe correr. */
export function runFileCommand(path: string, p: Pick<ProjectInfo, "root" | "node_pm" | "python_pm"> | null, windows = isWin): string | null {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  const rel = quoteArg(p ? relPath(path, p.root) : path, windows);
  const pm = p?.node_pm ?? null;
  if (ext === "py") return pyRun(p?.python_pm ?? null, `${windows ? "python" : "python3"} ${rel}`);
  if (["js", "mjs", "cjs"].includes(ext)) return pm === "bun" ? `bun ${rel}` : pm === "deno" ? `deno run ${rel}` : `node ${rel}`;
  if (["ts", "mts", "cts", "tsx", "jsx"].includes(ext)) return pm === "bun" ? `bun ${rel}` : pm === "deno" ? `deno run ${rel}` : `${nodeExec(pm)} tsx ${rel}`;
  if (ext === "sh" || ext === "bash") return `bash ${rel}`;
  if (ext === "zsh") return `zsh ${rel}`;
  if (ext === "ps1") return `pwsh -File ${rel}`;
  if (ext === "go") return `go run ${rel}`;
  if (ext === "rb") return `ruby ${rel}`;
  if (ext === "php") return `php ${rel}`;
  return null;
}

/** Revisar dependencias desactualizadas y vulnerables con el gestor del proyecto. */
export function depCommands(p: Pick<ProjectInfo, "node_pm" | "python_pm" | "venv" | "test_kind"> & { hasPython?: boolean }): { kind: "outdated" | "audit"; lang: "js" | "py"; command: string }[] {
  const out: { kind: "outdated" | "audit"; lang: "js" | "py"; command: string }[] = [];
  const pm = p.node_pm;
  if (pm && pm !== "deno") {
    out.push({ kind: "outdated", lang: "js", command: `${pm} outdated` });
    out.push({ kind: "audit", lang: "js", command: `${pm} audit` });
  }
  if (p.python_pm || p.venv || p.hasPython) {
    const py = p.python_pm;
    out.push({ kind: "outdated", lang: "py", command: py === "uv" ? "uv pip list --outdated" : py === "poetry" ? "poetry show --outdated" : py === "pdm" ? "pdm outdated" : py === "pipenv" ? "pipenv update --outdated" : "pip list --outdated" });
    out.push({ kind: "audit", lang: "py", command: py === "uv" ? "uvx pip-audit" : "pip-audit" });
  }
  return out;
}
