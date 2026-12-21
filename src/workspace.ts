/**
 * Guarda las pestañas abiertas (con sus divisiones y carpetas) para volver a
 * abrirlas al iniciar la app. Cerrar una pestaña la quita; salir de la app no.
 */
import type { LayoutNode, SplitDir } from "./layout";

export type SavedNode =
  | { kind: "leaf"; cwd: string | null }
  | { kind: "split"; dir: SplitDir; ratio: number; a: SavedNode; b: SavedNode };

export interface SavedTab { root: SavedNode; focus: number; sessionId?: string; name?: string; stashed?: boolean; shell?: string }
export interface SavedWorkspace { tabs: SavedTab[]; active: number }

const KEY = "terminal-morph.workspace.v1";

export function serialize<P>(node: LayoutNode<P>, cwdOf: (p: P) => string | null): SavedNode {
  return node.kind === "leaf"
    ? { kind: "leaf", cwd: cwdOf(node.pane) }
    : { kind: "split", dir: node.dir, ratio: Math.round(node.ratio * 1000) / 1000, a: serialize(node.a, cwdOf), b: serialize(node.b, cwdOf) };
}

/** Reconstruye el árbol creando un panel por hoja (en orden de lectura). */
export function deserialize<P>(node: SavedNode, make: (cwd: string | null, index: number) => P, counter = { n: 0 }): LayoutNode<P> {
  if (node.kind === "leaf") return { kind: "leaf", pane: make(node.cwd, counter.n++) };
  return { kind: "split", dir: node.dir, ratio: node.ratio, a: deserialize(node.a, make, counter), b: deserialize(node.b, make, counter) };
}

function valid(n: unknown, depth = 0): n is SavedNode {
  if (!n || typeof n !== "object" || depth > 12) return false;
  const o = n as Record<string, unknown>;
  if (o.kind === "leaf") return o.cwd === null || typeof o.cwd === "string";
  return (
    o.kind === "split" && (o.dir === "row" || o.dir === "column") && typeof o.ratio === "number" &&
    o.ratio > 0 && o.ratio < 1 && valid(o.a, depth + 1) && valid(o.b, depth + 1)
  );
}

export function parseWorkspace(raw: string | null): SavedWorkspace | null {
  try {
    const w = JSON.parse(raw ?? "null") as SavedWorkspace;
    if (!w || !Array.isArray(w.tabs)) return null;
    const tabs = w.tabs.filter((t) => t && valid(t.root)).slice(0, 30).map((t) => {
      const name = typeof t.name === "string" ? t.name.trim().slice(0, 60) : "";
      const shell = typeof t.shell === "string" ? t.shell.trim().slice(0, 200) : "";
      const { name: _drop, stashed: _s, shell: _sh, ...rest } = t;
      return { ...rest, ...(name ? { name } : {}), ...(t.stashed === true ? { stashed: true } : {}), ...(shell ? { shell } : {}) };
    });
    if (!tabs.length) return null;
    return { tabs, active: Math.min(Math.max(0, Number(w.active) || 0), tabs.length - 1) };
  } catch {
    return null;
  }
}

export const workspaceStore = {
  load: (): SavedWorkspace | null => parseWorkspace(localStorage.getItem(KEY)),
  save: (w: SavedWorkspace) => localStorage.setItem(KEY, JSON.stringify(w)),
};

// ---------- Espacios de trabajo con nombre ----------

/** Un espacio de trabajo con nombre: pestañas (visibles y ocultas), panel lateral y archivos abiertos. */
export interface NamedWorkspace extends SavedWorkspace {
  name: string;
  updatedAt: number;
  editorFiles: string[];
  sidebar: { open: boolean; mode: "terminal" | "ia" };
}

const NAMED_KEY = "terminal-morph.workspaces.v1";
const CURRENT_KEY = "terminal-morph.workspace-current.v1";

export function parseNamed(raw: string | null): NamedWorkspace[] {
  try {
    const v = JSON.parse(raw ?? "[]");
    if (!Array.isArray(v)) return [];
    return v.flatMap((w) => {
      const name = typeof w?.name === "string" ? w.name.trim().slice(0, 60) : "";
      const base = parseWorkspace(JSON.stringify(w));
      if (!name || !base) return [];
      return [{
        ...base,
        name,
        updatedAt: Number(w.updatedAt) || 0,
        editorFiles: Array.isArray(w.editorFiles) ? w.editorFiles.filter((f: unknown) => typeof f === "string").slice(0, 30) : [],
        sidebar: { open: w.sidebar?.open !== false, mode: w.sidebar?.mode === "ia" ? "ia" : "terminal" },
      } satisfies NamedWorkspace];
    }).slice(0, 30);
  } catch {
    return [];
  }
}

export const namedWorkspaces = {
  list: (): NamedWorkspace[] => parseNamed(localStorage.getItem(NAMED_KEY)),
  save(w: NamedWorkspace): void {
    const all = this.list().filter((x) => x.name.toLowerCase() !== w.name.toLowerCase());
    all.push(w);
    localStorage.setItem(NAMED_KEY, JSON.stringify(all));
  },
  remove(name: string): void {
    localStorage.setItem(NAMED_KEY, JSON.stringify(this.list().filter((x) => x.name !== name)));
    if (this.current() === name) this.setCurrent(null);
  },
  current: (): string | null => localStorage.getItem(CURRENT_KEY),
  setCurrent: (name: string | null) => (name ? localStorage.setItem(CURRENT_KEY, name) : localStorage.removeItem(CURRENT_KEY)),
};
