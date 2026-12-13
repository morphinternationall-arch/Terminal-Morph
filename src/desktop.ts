/** Pulido de escritorio: actualizaciones, perfil de rendimiento y diagnóstico. */

export interface UpdateInfo {
  version: string;
  notes: string;
  /** Descarga del instalador para este sistema (o la página del release si no hay). */
  url: string;
  /** Página del release (para leer las notas completas). */
  page?: string;
  /** Nombre del instalador, si `url` apunta a uno. */
  asset?: string;
}

/** Último release publicado del repo (los instaladores los sube CI al crear la etiqueta). */
export const GITHUB_RELEASES = "https://api.github.com/repos/morphinternationall-arch/Terminal-Morph/releases/latest";

/** Instalador del release que le toca a cada sistema. */
function pickAsset(names: string[], platform: "macos" | "windows" | "linux"): string | undefined {
  const by = (re: RegExp) => names.find((n) => re.test(n));
  if (platform === "macos") return by(/universal\.dmg$/i) ?? by(/\.dmg$/i);
  if (platform === "windows") return by(/-setup\.exe$/i) ?? by(/\.exe$/i) ?? by(/\.msi$/i);
  return by(/\.AppImage$/i) ?? by(/\.deb$/i);
}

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
    // Respuesta de la API de Releases de GitHub.
    if (m && typeof m.tag_name === "string") {
      if (m.draft || m.prerelease) return null;
      const assets: { name: string; url: string }[] = Array.isArray(m.assets)
        ? m.assets.filter((a: unknown): a is { name: string; browser_download_url: string } => !!a && typeof (a as { name?: unknown }).name === "string" && typeof (a as { browser_download_url?: unknown }).browser_download_url === "string")
            .map((a: { name: string; browser_download_url: string }) => ({ name: a.name, url: a.browser_download_url }))
        : [];
      const page = typeof m.html_url === "string" && m.html_url.startsWith("https://") ? m.html_url : undefined;
      const name = pickAsset(assets.map((a) => a.name), platform);
      const asset = assets.find((a) => a.name === name && a.url.startsWith("https://"));
      const url = asset?.url ?? page;
      if (!url) return null;
      return { version: m.tag_name.replace(/^v/i, ""), notes: typeof m.body === "string" ? m.body.slice(0, 2000) : "", url, page, asset: asset?.name };
    }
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
