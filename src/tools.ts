/** Datos del panel lateral, desde Rust (o de ejemplo en el modo demostración). */
import { Channel, invoke } from "@tauri-apps/api/core";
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

export interface Listener { port: number; addr: string; pid: number; name: string; cwd: string | null; cmd: string; ancestors: number[] }
export interface EnvVar { key: string; value: string }
export interface EnvFile { name: string; example: boolean; vars: EnvVar[] }
export interface EnvInfo { dir: string; files: EnvFile[]; missing: string[] }
let demoListeners: Listener[] = [
  { port: 3000, addr: "*", pid: 4242, name: "node", cwd: "/demo", cmd: "node server.js", ancestors: [] },
  { port: 5173, addr: "127.0.0.1", pid: 4300, name: "node", cwd: "/demo/.morph-worktrees/reintentos", cmd: "vite", ancestors: [] },
  { port: 5432, addr: "*", pid: 88, name: "postgres", cwd: null, cmd: "postgres -D /usr/local/var/postgres", ancestors: [] },
];
const demoEnv: EnvInfo = {
  dir: "/demo",
  files: [
    { name: ".env", example: false, vars: [{ key: "DATABASE_URL", value: "postgres://demo:secreto@localhost/tienda" }, { key: "API_KEY", value: "sk-demo-123456" }] },
    { name: ".env.staging", example: false, vars: [{ key: "DATABASE_URL", value: "postgres://staging/tienda" }] },
    { name: ".env.example", example: true, vars: [{ key: "DATABASE_URL", value: "" }, { key: "API_KEY", value: "" }, { key: "SENTRY_DSN", value: "" }] },
  ],
  missing: ["SENTRY_DSN"],
};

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
  ports: (): Promise<Listener[]> => (isTauri() ? invoke("ports_list") : Promise.resolve(demoListeners.map((l) => ({ ...l })))),
  portKill: (pid: number): Promise<void> => {
    if (isTauri()) return invoke("ports_kill", { pid });
    demoListeners = demoListeners.filter((l) => l.pid !== pid);
    return Promise.resolve();
  },
  /** Abre http://localhost:… en el navegador (Rust solo acepta direcciones locales). */
  openLocal: (url: string): Promise<void> => (isTauri() ? invoke("open_local_url", { url }) : Promise.resolve(void window.open(url, "_blank"))),
  envScan: (dir: string): Promise<EnvInfo | null> =>
    isTauri() ? invoke<EnvInfo>("env_scan", { dir }).catch(() => null) : Promise.resolve(dir === "/demo" ? demoEnv : null),
  /** Sigue `docker logs -f`; devuelve con qué detenerlo. */
  async dockerLogs(container: string, onLine: (line: string) => void): Promise<() => void> {
    if (!isTauri()) {
      const lines = ["2026-12-12 10:00:01 INFO  servidor escuchando en :3000", "2026-12-12 10:00:02 WARN  caché vacía, se reconstruye", "2026-12-12 10:00:03 ERROR no se pudo conectar a redis:6379", "2026-12-12 10:00:04 INFO  GET /api/productos 200 12ms"];
      lines.forEach(onLine);
      let n = 0;
      const timer = window.setInterval(() => onLine(`2026-12-12 10:01:${String(n++ % 60).padStart(2, "0")} ${n % 7 === 0 ? "ERROR timeout en /api/pagos" : n % 5 === 0 ? "WARN  respuesta lenta 1200ms" : "INFO  GET /api/productos 200 9ms"}`), 700);
      return () => clearInterval(timer);
    }
    const ch = new Channel<string>();
    ch.onmessage = onLine;
    const id = await invoke<number>("logs_docker", { container, tail: 1000, onLine: ch });
    return () => void invoke("logs_stop", { id }).catch(() => {});
  },
  /** PID del shell de cada panel. */
  ptyPids: (ids: number[]): Promise<Record<number, number>> =>
    isTauri() ? invoke("pty_pids", { ids }) : Promise.resolve(Object.fromEntries(ids.map((id) => [id, 4000 + id]))),
  /** Termina los procesos de una sesión (y los que queden dentro de su copia aislada). */
  killSessionProcs: (pids: number[], dir?: string): Promise<number> =>
    isTauri() ? invoke("kill_session_procs", { pids, dir: dir ?? null }) : Promise.resolve(0),
  /** Texto para @git-diff, @git-status o @tree. */
  contextSnippet: (dir: string, kind: "git-diff" | "git-status" | "tree"): Promise<string> =>
    isTauri()
      ? invoke("context_snippet", { dir, kind })
      : Promise.resolve(kind === "tree" ? "README.md\nsrc/main.ts\nsrc/retry.ts" : kind === "git-status" ? "## main\n M src/retry.ts" : "diff --git a/src/retry.ts b/src/retry.ts\n-const RETRIES = 10;\n+export const MAX_RETRIES = 5;"),
  detectShells: (): Promise<{ name: string; path: string }[]> =>
    isTauri() ? invoke("detect_shells") : Promise.resolve([{ name: "zsh (/bin/zsh)", path: "/bin/zsh" }, { name: "bash (/bin/bash)", path: "/bin/bash" }]),
  onBattery: (): Promise<boolean> => (isTauri() ? invoke<boolean>("on_battery").catch(() => false) : Promise.resolve(false)),
  diagnostics: (): Promise<Record<string, unknown>> =>
    isTauri() ? invoke("diagnostics") : Promise.resolve({ app_version: "demo", os: navigator.userAgent, arch: "?", default_shell: "/bin/zsh", shells: [], tools: [], cpus: 0, memory_gb: 0 }),
  /** ¿Instalada desde Microsoft Store? (ahí las versiones nuevas las pone la tienda). */
  isStoreApp: (): Promise<boolean> => (isTauri() ? invoke<boolean>("is_store_app").catch(() => false) : Promise.resolve(false)),
  fetchUpdateManifest: (url: string): Promise<string> =>
    isTauri() ? invoke("fetch_update_manifest", { url }) : Promise.resolve(JSON.stringify({ tag_name: "v9.9.9", body: "Versión de ejemplo", html_url: "https://github.com/morphinternationall-arch/Terminal-Morph/releases/tag/v9.9.9", assets: [{ name: "Terminal.Morph_9.9.9_universal.dmg", browser_download_url: "https://github.com/morphinternationall-arch/Terminal-Morph/releases/download/v9.9.9/Terminal.Morph_9.9.9_universal.dmg" }] })),
  /** Descarga el instalador a Descargas y lo abre; devuelve dónde quedó. */
  downloadUpdate: (url: string): Promise<string> =>
    isTauri() ? invoke("download_update", { url }) : new Promise((r) => setTimeout(() => r("~/Downloads/" + (url.split("/").pop() ?? "instalador")), 800)),
  /** Baja e instala la versión nueva; la app se cierra y vuelve a abrir sola. */
  applyUpdate: (url: string): Promise<void> => (isTauri() ? invoke("apply_update", { url }) : Promise.reject(new Error("solo en la app"))),
  openExternal: (url: string): Promise<void> => (isTauri() ? invoke("open_external", { url }) : Promise.resolve(void window.open(url, "_blank"))),
  async pickFolder(): Promise<string | null> {
    if (!isTauri()) return "/demo";
    const { open } = await import("@tauri-apps/plugin-dialog");
    const r = await open({ directory: true, multiple: false, title: t("Elige la carpeta del proyecto") });
    return typeof r === "string" ? r : null;
  },
};

/** Convierte el contenido de un OSC 7 (file://host/ruta) en una ruta local. */
/** ¿Es cmd.exe? (no tiene ganchos antes de cada comando). */
export function isCmdShell(shell: string): boolean {
  return /(^|[\\/])cmd(\.exe)?$/i.test(shell.trim());
}

/** Ctrl+U: borra la línea en bash, zsh, fish, nu y en PowerShell de Mac y Linux. */
const CTRL_U = "\x15";
/** Ctrl+Inicio: lo mismo en cmd y PowerShell de Windows, donde Ctrl+U no borra y se escribe como un carácter más. */
const CTRL_HOME = "\x1b[1;5H";

/**
 * Teclas que borran lo que hubiera en la línea antes de escribir un comando.
 * Dependen del shell del panel y no solo del sistema: WSL y Git Bash corren en
 * Windows pero usan bash. `shell` vacío = el del sistema (PowerShell en Windows).
 */
export function clearLineKeys(shell: string, windows = isWindows): string {
  if (!windows) return CTRL_U;
  const s = shell.trim();
  return !s || isCmdShell(s) || /(^|[\\/])(powershell|pwsh)(\.exe)?$/i.test(s) ? CTRL_HOME : CTRL_U;
}

/** Quita del principio las teclas de `clearLineKeys`, sean del shell que sean. */
export function stripClearLine(data: string): string {
  for (const k of [CTRL_U, CTRL_HOME]) if (data.startsWith(k)) return data.slice(k.length);
  return data;
}

export function parseOsc7(data: string): string | null {
  const m = /^file:\/\/[^/]*(\/.*)$/.exec(data);
  if (!m) return null;
  let path = m[1];
  try {
    path = decodeURIComponent(path);
  } catch {
    /* ruta con % sin codificar: se usa tal cual */
  }
  // Windows: /C:/Users/... → C:/Users/... (cmd manda C:\Users\...)
  if (/^\/[A-Za-z]:([\\/]|$)/.test(path)) path = path.slice(1).replace(/\\/g, "/");
  // Carpeta de red (UNC) desde PowerShell: ///srv/share → //srv/share
  else if (path.startsWith("///")) path = path.slice(1);
  return path;
}

/** Nombre corto de una ruta (última carpeta). */
export const baseName = (p: string) => p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || p;

/** Comillas seguras para pegar una ruta en el shell. */
export const shellQuote = (p: string) => (/^[\w@%+=:,./-]+$/.test(p) ? p : `'${p.replace(/'/g, `'\\''`)}'`);

const isWindows = typeof navigator !== "undefined" && /Win/.test(navigator.platform);
/** Comillas para escribir en el shell del usuario: PowerShell en Windows, POSIX en lo demás. */
export const userQuote = (s: string) => (isWindows ? `'${s.replace(/'/g, "''")}'` : shellQuote(s));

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

/** Dirección para abrir un puerto local en el navegador. */
export const localUrl = (port: number) => `http://localhost:${port}`;

/** Oculta un valor secreto dejando ver solo el principio. */
export function maskValue(v: string): string {
  if (!v) return "";
  if (v.length <= 4) return "••••";
  return v.slice(0, 2) + "•".repeat(Math.min(12, v.length - 2));
}

/** Comando que carga un archivo .env en el shell sin imprimir sus valores. */
export function envLoadCommand(file: string, windows: boolean): string {
  if (windows) {
    const f = `'${file.replace(/'/g, "''")}'`;
    return `Get-Content ${f} | ForEach-Object { if ($_ -match '^\\s*(?:export\\s+)?([A-Za-z_][A-Za-z0-9_]*)\\s*=\\s*(.*)$') { Set-Item "env:$($matches[1])" ($matches[2].Trim().Trim('"').Trim("'")) } }`;
  }
  return `set -a; . ./${shellQuote(file)}; set +a`;
}
