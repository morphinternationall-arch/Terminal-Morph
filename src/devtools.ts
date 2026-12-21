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
};

export const dev = {
  projectScan: (dir: string): Promise<ProjectInfo | null> =>
    isTauri() ? invoke<ProjectInfo | null>("project_scan", { dir }).catch(() => null) : Promise.resolve(dir.startsWith("/demo") ? demoProject : null),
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
