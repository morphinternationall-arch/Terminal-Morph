/** Datos del panel lateral, desde Rust (o de ejemplo en el modo demostración). */
import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "./backend";

export interface Entry { name: string; path: string; is_dir: boolean }
export interface GitFile { status: string; path: string }
export interface GitStatus { branch: string; ahead: number; behind: number; files: GitFile[] }
export interface Metrics { cpu: number; mem_used: number; mem_total: number }

const demoTree: Record<string, Entry[]> = {
  "/demo": [
    { name: "src", path: "/demo/src", is_dir: true },
    { name: "package.json", path: "/demo/package.json", is_dir: false },
    { name: "README.md", path: "/demo/README.md", is_dir: false },
  ],
  "/demo/src": [
    { name: "main.ts", path: "/demo/src/main.ts", is_dir: false },
    { name: "retry.ts", path: "/demo/src/retry.ts", is_dir: false },
  ],
};

export const tools = {
  listDir: (path: string): Promise<Entry[]> =>
    isTauri() ? invoke("list_dir", { path }) : Promise.resolve(demoTree[path] ?? []),
  gitStatus: (path: string): Promise<GitStatus | null> =>
    isTauri()
      ? invoke("git_status", { path })
      : Promise.resolve({ branch: "main", ahead: 2, behind: 0, files: [{ status: "M", path: "src/retry.ts" }, { status: "??", path: "notas.md" }] }),
  sshHosts: (): Promise<string[]> => (isTauri() ? invoke("ssh_hosts") : Promise.resolve(["prod-01", "staging"])),
  homeDir: (): Promise<string | null> => (isTauri() ? invoke("home_dir") : Promise.resolve("/demo")),
  metrics: (): Promise<Metrics | null> =>
    isTauri() ? invoke("system_metrics") : Promise.resolve({ cpu: 18 + Math.random() * 10, mem_used: 8.2e9, mem_total: 16e9 }),
  async pickFolder(): Promise<string | null> {
    if (!isTauri()) return "/demo";
    const { open } = await import("@tauri-apps/plugin-dialog");
    const r = await open({ directory: true, multiple: false, title: "Elige la carpeta del proyecto" });
    return typeof r === "string" ? r : null;
  },
};

/** Convierte el contenido de un OSC 7 (file://host/ruta) en una ruta local. */
export function parseOsc7(data: string): string | null {
  const m = /^file:\/\/[^/]*(\/.*)$/.exec(data);
  if (!m) return null;
  let path = m[1];
  try {
    path = decodeURIComponent(path);
  } catch {
    /* ruta con % sin codificar: se usa tal cual */
  }
  // Windows: /C:/Users/... → C:/Users/...
  if (/^\/[A-Za-z]:\//.test(path)) path = path.slice(1);
  return path;
}

/** Nombre corto de una ruta (última carpeta). */
export const baseName = (p: string) => p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || p;

/** Comillas seguras para pegar una ruta en el shell. */
export const shellQuote = (p: string) => (/^[\w@%+=:,./-]+$/.test(p) ? p : `'${p.replace(/'/g, `'\\''`)}'`);
