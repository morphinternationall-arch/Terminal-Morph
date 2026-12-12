/** Pulido de escritorio: actualizaciones, perfil de rendimiento y diagnóstico. */

export interface UpdateInfo { version: string; notes: string; url: string }

/** Compara versiones x.y.z (ignora una "v" inicial y sufijos -beta). */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => v.trim().replace(/^v/i, "").split("-")[0].split(".").map((n) => Number(n) || 0);
  const x = parse(a), y = parse(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return Math.sign(d);
  }
  return 0;
}

/**
 * Lee el manifiesto del canal de actualizaciones. Formato:
 * { "version": "0.3.1", "notes": "…", "url": "https://…" } y, opcional,
 * "platforms": { "macos": { "url": "…" }, "windows": { "url": "…" } }.
 */
export function parseManifest(text: string, platform: "macos" | "windows" | "linux"): UpdateInfo | null {
  try {
    const m = JSON.parse(text);
    if (!m || typeof m.version !== "string") return null;
    const url = m.platforms?.[platform]?.url ?? m.url;
    if (typeof url !== "string" || !url.startsWith("https://")) return null;
    return { version: m.version, notes: typeof m.notes === "string" ? m.notes.slice(0, 500) : "", url };
  } catch {
    return null;
  }
}

/** ¿Conviene ahorrar? (perfil automático: batería o CPU alta sostenida) */
export function shouldSave(mode: "auto" | "normal" | "ahorro", onBattery: boolean, recentCpu: number[]): boolean {
  if (mode === "ahorro") return true;
  if (mode === "normal") return false;
  const busy = recentCpu.length >= 3 && recentCpu.slice(-3).every((c) => c > 85);
  return onBattery || busy;
}

/** Quita la carpeta de inicio y el usuario de un texto. */
export function scrubText(text: string, home: string | null): string {
  if (!home || home.length < 4) return text;
  const user = home.split(/[\\/]/).filter(Boolean).pop() ?? "";
  let s = text.split(home).join("~").split(home.replace(/\\/g, "/")).join("~");
  if (user.length > 2) s = s.replace(new RegExp(`\\b${user.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "g"), "<usuario>");
  return s;
}

/** Errores recientes de la interfaz (para el diagnóstico). */
const recent: string[] = [];
export function captureErrors(): void {
  const add = (msg: string) => {
    recent.push(`${new Date().toISOString()} ${msg}`.slice(0, 600));
    if (recent.length > 50) recent.shift();
  };
  window.addEventListener("error", (e) => add(`error: ${e.message} (${e.filename?.split("/").pop()}:${e.lineno})`));
  window.addEventListener("unhandledrejection", (e) => add(`promesa: ${String(e.reason)}`));
  const orig = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    add("console: " + args.map((a) => (a instanceof Error ? a.message : String(a))).join(" "));
    orig(...args);
  };
}
export const recentErrors = (): readonly string[] => recent;
