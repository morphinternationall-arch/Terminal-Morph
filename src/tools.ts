/** Datos del panel lateral, desde Rust (o de ejemplo en el modo demostración). */
import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "./backend";
import { t } from "./i18n";

export interface Entry { name: string; path: string; is_dir: boolean }
export interface GitFile { status: string; path: string }
export interface GitStatus { root: string; branch: string; ahead: number; behind: number; files: GitFile[] }
export interface Metrics { cpu: number; mem_used: number; mem_total: number; gpu: number | null; net_rx: number; net_tx: number }
export interface Commit { hash: string; parents: string[]; subject: string; author: string; date: string; refs: string[] }

const demoFiles: Record<string, string> = {
  "/demo/README.md": "# Demo\n\nArchivo de ejemplo para probar el editor.\n",
  "/demo/src/main.ts": "export function hola(nombre: string) {\n  return `Hola, ${nombre}`;\n}\n",
};
const demoLog: Commit[] = [
  { hash: "e5", parents: ["d4", "c3"], subject: "Une la rama de reintentos", author: "Tú", date: "hace 1 hora", refs: ["HEAD -> main"] },
  { hash: "c3", parents: ["b2"], subject: "Reintenta las descargas", author: "Tú", date: "hace 3 horas", refs: ["reintentos"] },
  { hash: "d4", parents: ["b2"], subject: "Corrige el README", author: "Tú", date: "ayer", refs: [] },
  { hash: "b2", parents: ["a1"], subject: "Agrega la CLI", author: "Tú", date: "hace 2 días", refs: ["origin/main"] },
  { hash: "a1", parents: [], subject: "Primer commit", author: "Tú", date: "hace 3 días", refs: [] },
];
const demoSaved = new Set<string>();

export interface Container { id: string; name: string; image: string; state: string; status: string; ports: string; project: string }
export interface DockerInfo { installed: boolean; error: string | null; containers: Container[] }
const demoContainers: Container[] = [
  { id: "c1", name: "tienda-db-1", image: "postgres:16", state: "running", status: "Up 3 hours", ports: "0.0.0.0:5432->5432/tcp", project: "tienda" },
  { id: "c2", name: "tienda-web-1", image: "node:22", state: "running", status: "Up 3 hours", ports: "0.0.0.0:3000->3000/tcp", project: "tienda" },
  { id: "c3", name: "redis", image: "redis:7", state: "exited", status: "Exited (0) 2 days ago", ports: "", project: "" },
];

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
      : Promise.resolve({ root: "/demo", branch: "main", ahead: 2, behind: 0, files: [{ status: "M", path: "src/retry.ts" }, { status: "??", path: "notas.md" }] }),
  sshHosts: (): Promise<string[]> => (isTauri() ? invoke("ssh_hosts") : Promise.resolve(["prod-01", "staging"])),
  homeDir: (): Promise<string | null> => (isTauri() ? invoke("home_dir") : Promise.resolve("/demo")),
  metrics: (): Promise<Metrics | null> =>
    isTauri() ? invoke("system_metrics") : Promise.resolve({ cpu: 18 + Math.random() * 10, mem_used: 8.2e9, mem_total: 16e9, gpu: 7 + Math.random() * 6, net_rx: 120_000 + Math.random() * 90_000, net_tx: 18_000 + Math.random() * 9_000 }),
  gitLog: (path: string): Promise<Commit[]> => (isTauri() ? invoke("git_log", { path, limit: 80 }) : Promise.resolve(demoLog)),
  readFile: (path: string): Promise<string> =>
    isTauri() ? invoke("read_text_file", { path }) : demoFiles[path] !== undefined ? Promise.resolve(demoFiles[path]) : Promise.reject("archivo de ejemplo inexistente"),
  writeFile: (path: string, content: string): Promise<void> =>
    isTauri() ? invoke("write_text_file", { path, content }) : Promise.resolve(void (demoFiles[path] = content)),
  /** Hosts con contraseña en el Llavero. */
  sshSaved: (hosts: string[]): Promise<string[]> =>
    isTauri() ? invoke("ssh_password_hosts", { hosts }) : Promise.resolve(hosts.filter((h) => demoSaved.has(h))),
  sshSetPassword: (host: string, password: string): Promise<void> =>
    isTauri() ? invoke("ssh_password_set", { host, password }) : Promise.resolve(void demoSaved.add(host)),
  sshDeletePassword: (host: string): Promise<void> =>
    isTauri() ? invoke("ssh_password_delete", { host }) : Promise.resolve(void demoSaved.delete(host)),
  /** Rust escribe la contraseña directo en el shell; nunca pasa por la interfaz. */
  sshFill: (id: number, host: string): Promise<void> => (isTauri() ? invoke("ssh_password_fill", { id, host }) : Promise.resolve()),
  dockerPs: (): Promise<DockerInfo> =>
    isTauri() ? invoke("docker_ps") : Promise.resolve({ installed: true, error: null, containers: demoContainers.map((c) => ({ ...c })) }),
  dockerAction: (id: string, action: "start" | "stop" | "restart"): Promise<void> => {
    if (isTauri()) return invoke("docker_action", { id, action });
    const c = demoContainers.find((x) => x.id === id);
    if (c) c.state = action === "stop" ? "exited" : "running";
    return Promise.resolve();
  },
  async pickFolder(): Promise<string | null> {
    if (!isTauri()) return "/demo";
    const { open } = await import("@tauri-apps/plugin-dialog");
    const r = await open({ directory: true, multiple: false, title: t("Elige la carpeta del proyecto") });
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

/** ¿El final de la salida es una pregunta de contraseña de ssh? */
export const isPasswordPrompt = (tail: string) =>
  /(password|contraseña|passphrase)[^\n]*:\s*$/i.test(tail.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ""));

/** Velocidad de red legible: 820 B/s, 12 KB/s, 3.4 MB/s. */
export function formatRate(bytesPerSec: number): string {
  if (bytesPerSec < 1024) return `${Math.round(bytesPerSec)} B/s`;
  if (bytesPerSec < 1024 ** 2) return `${Math.round(bytesPerSec / 1024)} KB/s`;
  return `${(bytesPerSec / 1024 ** 2).toFixed(1)} MB/s`;
}

/** Texto de la barra inferior con las métricas elegidas. */
export function formatMetrics(m: Metrics, show: { cpu: boolean; gpu: boolean; ram: boolean; net: boolean }): string {
  const gb = (b: number) => (b / 1024 ** 3).toFixed(1);
  const parts: string[] = [];
  if (show.cpu) parts.push(`CPU ${Math.round(m.cpu)}%`);
  if (show.gpu && m.gpu !== null && m.gpu !== undefined) parts.push(`GPU ${Math.round(m.gpu)}%`);
  if (show.ram) parts.push(`RAM ${gb(m.mem_used)}/${gb(m.mem_total)} GB`);
  if (show.net) parts.push(`↓ ${formatRate(m.net_rx)}  ↑ ${formatRate(m.net_tx)}`);
  return parts.join("   ");
}
