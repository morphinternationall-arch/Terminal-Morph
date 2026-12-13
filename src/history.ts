/** Historial de comandos de todas las pestañas (se guarda entre sesiones). */
import type { CommandRecord } from "./pane";

const KEY = "terminal-morph.history.v1";
const MAX = 500;
/** La salida guardada se recorta para no llenar el almacenamiento. */
const MAX_SAVED_OUTPUT = 4000;

export function trimOutput(s: string, max = MAX_SAVED_OUTPUT): string {
  return s.length > max ? "…\n" + s.slice(-max) : s;
}

export function parseHistory(raw: string | null): CommandRecord[] {
  try {
    const v = JSON.parse(raw ?? "[]");
    if (!Array.isArray(v)) return [];
    return v
      .filter((r) => r && typeof r.command === "string" && r.command.trim() && typeof r.startedAt === "number")
      .slice(-MAX)
      .map((r) => ({
        command: String(r.command),
        cwd: typeof r.cwd === "string" ? r.cwd : null,
        startedAt: r.startedAt,
        durationMs: Number(r.durationMs) || 0,
        exitCode: typeof r.exitCode === "number" ? r.exitCode : null,
        output: typeof r.output === "string" ? trimOutput(r.output) : "",
      }));
  } catch {
    return [];
  }
}

export class HistoryStore {
  private items: CommandRecord[] = parseHistory(localStorage.getItem(KEY));
  private timer = 0;

  list(): readonly CommandRecord[] {
    return this.items;
  }

  add(r: CommandRecord): void {
    this.items.push({ ...r, output: trimOutput(r.output) });
    if (this.items.length > MAX) this.items.splice(0, this.items.length - MAX);
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      try {
        localStorage.setItem(KEY, JSON.stringify(this.items));
      } catch {
        // Sin espacio: se guardan solo los más nuevos.
        this.items = this.items.slice(-100);
        localStorage.setItem(KEY, JSON.stringify(this.items));
      }
    }, 500);
  }

  clear(): void {
    this.items = [];
    localStorage.removeItem(KEY);
  }
}

/** Duración legible: 420 ms, 3.2 s, 2 min. */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.round(ms / 60_000)} min`;
}

/** Comando y salida listos para pegar en un chat de IA o en un issue. */
export function recordMarkdown(r: Pick<CommandRecord, "command" | "cwd" | "exitCode" | "durationMs" | "output">, home?: string | null): string {
  // En Windows el shell da C:/Users/x y el sistema C:\Users\x: se comparan iguales.
  const n = (p: string) => p.replace(/\\/g, "/");
  const cwd = r.cwd && home && (n(r.cwd) === n(home) || n(r.cwd).startsWith(n(home) + "/")) ? "~" + n(r.cwd).slice(home.length) : r.cwd;
  const meta = [r.exitCode === null ? null : `exit ${r.exitCode}`, formatDuration(r.durationMs)].filter(Boolean).join(" · ");
  const fence = r.output.includes("```") ? "````" : "```";
  const head = `${fence}bash\n# ${cwd ? `cwd: ${cwd} ` : ""}(${meta})\n$ ${r.command}\n`;
  return head + (r.output.trim() ? r.output.replace(/\s+$/, "") + "\n" : "") + fence;
}
