/**
 * Sugerencias y errores del editor: qué servidor de lenguaje usa cada archivo
 * y el puente con Rust, que lo descarga y lo corre (src-tauri/src/lsp.rs).
 * La parte que depende de CodeMirror está en lsp-cm.ts.
 */
import { Channel, invoke } from "@tauri-apps/api/core";
import { isTauri } from "./backend";

export type ServerKind = "typescript" | "python";

export interface Language {
  kind: ServerKind;
  /** Identificador del lenguaje según el protocolo (LSP). */
  id: string;
  /** Nombre para mostrar. */
  name: string;
}

const LANGUAGES: Record<string, Language> = {
  ts: { kind: "typescript", id: "typescript", name: "TypeScript" },
  tsx: { kind: "typescript", id: "typescriptreact", name: "TypeScript" },
  js: { kind: "typescript", id: "javascript", name: "JavaScript" },
  jsx: { kind: "typescript", id: "javascriptreact", name: "JavaScript" },
  py: { kind: "python", id: "python", name: "Python" },
};
Object.assign(LANGUAGES, { mts: LANGUAGES.ts, cts: LANGUAGES.ts, mjs: LANGUAGES.js, cjs: LANGUAGES.js, pyi: LANGUAGES.py });

/** Lenguaje con sugerencias de un archivo, o null si no tiene. */
export function languageOf(path: string): Language | null {
  const ext = /\.([a-z]+)$/i.exec(path)?.[1]?.toLowerCase() ?? "";
  return Object.hasOwn(LANGUAGES, ext) ? LANGUAGES[ext] : null;
}

/** Ruta → file://. Sirve para rutas de Mac, de Windows (C:\…) y de red (\\servidor\…). */
export function pathToUri(path: string): string {
  let p = path;
  let host = "";
  if (/^[a-z]:[\\/]/i.test(p)) p = "/" + p.replace(/\\/g, "/");
  else if (p.startsWith("\\\\")) {
    const parts = p.slice(2).split("\\");
    host = parts.shift() ?? "";
    p = "/" + parts.join("/");
  }
  return `file://${host}${p.split("/").map((s) => (/^[a-z]:$/i.test(s) ? s : encodeURIComponent(s))).join("/")}`;
}

/** file:// → ruta, o null si no es un archivo del disco. */
export function uriToPath(uri: string): string | null {
  const m = /^file:\/\/([^/]*)(\/.*)$/.exec(uri);
  if (!m) return null;
  let p: string;
  try {
    p = decodeURIComponent(m[2]);
  } catch {
    return null;
  }
  if (/^\/[a-z]:/i.test(p)) return p[1].toUpperCase() + p.slice(2).replace(/\//g, "\\");
  return m[1] ? `\\\\${m[1]}${p.replace(/\//g, "\\")}` : p;
}

const clean = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

/**
 * Carpeta con la que trabaja el servidor. Sin proyecto se usa la del archivo,
 * salvo que sea demasiado amplia (la personal, Descargas, la raíz del disco…):
 * recorrerla sería lento y en macOS dispararía permisos. Ahí devuelve null.
 */
export function workRoot(dir: string, projectRoot: string | null, home: string | null): string | null {
  if (projectRoot) return projectRoot;
  const d = clean(dir);
  const h = home ? clean(home) : "";
  if (!d || /^[a-z]:$/.test(d) || d === "/tmp") return null;
  if (h && (h === d || h.startsWith(d + "/"))) return null;
  if (h && ["desktop", "documents", "downloads", "library", "onedrive"].some((n) => d === `${h}/${n}`)) return null;
  return dir;
}

export interface ServerInfo { installed: boolean; size_mb: number }

export const lsp = {
  info: (kind: ServerKind): Promise<ServerInfo | null> => (isTauri() ? invoke<ServerInfo | null>("lsp_info", { kind }).catch(() => null) : Promise.resolve(null)),
  install: (kind: ServerKind): Promise<void> => invoke("lsp_install", { kind }),
  /** Arranca un servidor. `onMessage` recibe cada mensaje, y "" cuando termina. */
  start: async (kind: ServerKind, root: string | null, onMessage: (msg: string) => void): Promise<{ id: number; root: string }> => {
    const ch = new Channel<string>();
    ch.onmessage = onMessage;
    const [id, dir] = await invoke<[number, string]>("lsp_start", { kind, root, onMessage: ch });
    return { id, root: dir };
  },
  send: (id: number, message: string): void => void invoke("lsp_send", { id, message }).catch(() => {}),
  stop: (id: number): void => void invoke("lsp_stop", { id }).catch(() => {}),
};

// ---------- Conversión de lo que responde el servidor ----------

export interface Position { line: number; character: number }
export interface Range { start: Position; end: Position }
export interface TextEdit { range: Range; newText: string }
export interface CompletionItem {
  label: string;
  labelDetails?: { detail?: string; description?: string };
  kind?: number;
  detail?: string;
  documentation?: string | { kind: "markdown" | "plaintext"; value: string };
  sortText?: string;
  insertText?: string;
  textEditText?: string;
  textEdit?: { newText: string; range?: Range; insert?: Range };
  additionalTextEdits?: TextEdit[];
  data?: unknown;
}
export interface CompletionList {
  isIncomplete?: boolean;
  itemDefaults?: { editRange?: Range | { insert: Range; replace: Range } };
  items: CompletionItem[];
}
export interface LspDiagnostic { range: Range; severity?: number; message: string; source?: string; code?: number | string; tags?: number[] }

/** Texto que inserta una sugerencia. */
export const insertedText = (i: CompletionItem): string => i.textEdit?.newText ?? i.textEditText ?? i.insertText ?? i.label;

/** Rango que reemplaza una sugerencia, si el servidor lo dice. */
export function editRange(i: CompletionItem, list: CompletionList): Range | null {
  if (i.textEdit) return i.textEdit.range ?? i.textEdit.insert ?? null;
  const d = list.itemDefaults?.editRange;
  return d ? ("insert" in d ? d.insert : d) : null;
}

/** Gravedad para CodeMirror. Un import que no se encuentra en Python suele ser un paquete sin instalar: aviso, no error. */
export function severityOf(d: LspDiagnostic): "error" | "warning" | "info" | "hint" {
  if (d.code === "unresolved-import") return "warning";
  return (["error", "warning", "info", "hint"] as const)[(d.severity ?? 1) - 1] ?? "info";
}

/** Solo la explicación: ty agrega abajo detalles de su búsqueda ("info: …"). */
export const shortMessage = (msg: string): string => msg.split(/\n\s*\n/)[0].trim() || msg;
