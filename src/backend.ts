/**
 * Puente con los shells reales (Rust, vía Tauri). Si la interfaz se abre en
 * un navegador normal (por ejemplo con `npm run dev`), se usa un shell de
 * demostración para poder ver y probar el diseño sin la app nativa.
 */
import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export interface PtyBackend {
  spawn(cols: number, rows: number, onData: (data: Uint8Array | string) => void, opts?: { cwd?: string; highlight?: boolean }): Promise<number>;
  write(id: number, data: string): void;
  resize(id: number, cols: number, rows: number): void;
  kill(id: number): void;
  onExit(cb: (id: number) => void): void;
}

export const isTauri = (): boolean => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

class TauriBackend implements PtyBackend {
  async spawn(cols: number, rows: number, onData: (d: Uint8Array | string) => void, opts: { cwd?: string; highlight?: boolean } = {}) {
    const ch = new Channel<ArrayBuffer | number[]>();
    ch.onmessage = (msg) => onData(msg instanceof ArrayBuffer ? new Uint8Array(msg) : Uint8Array.from(msg));
    return invoke<number>("pty_spawn", { onData: ch, cols, rows, cwd: opts.cwd ?? null, highlight: opts.highlight ?? true });
  }
  write(id: number, data: string) {
    void invoke("pty_write", { id, data }).catch(() => {});
  }
  resize(id: number, cols: number, rows: number) {
    void invoke("pty_resize", { id, cols, rows }).catch(() => {});
  }
  kill(id: number) {
    void invoke("pty_kill", { id }).catch(() => {});
  }
  onExit(cb: (id: number) => void) {
    void listen<{ id: number }>("pty-exit", (e) => cb(e.payload.id));
  }
}

/** Shell falso: repite lo que escribes y entiende un par de comandos. */
class DemoBackend implements PtyBackend {
  private next = 0;
  private sessions = new Map<number, { out: (d: string) => void; line: string }>();
  private exitCb: (id: number) => void = () => {};
  private prompt = "\x1b]7;file://demo/demo\x07\x1b[32m~/demo\x1b[0m \x1b[35m❯\x1b[0m ";

  async spawn(_c: number, _r: number, onData: (d: string) => void) {
    const id = ++this.next;
    this.sessions.set(id, { out: onData, line: "" });
    onData(`Terminal Morph · modo demostración (sin shell real)\r\nEscribe \x1b[1mhelp\x1b[0m o \x1b[1mcolors\x1b[0m.\r\n\r\n${this.prompt}`);
    return id;
  }
  write(id: number, data: string) {
    const s = this.sessions.get(id);
    if (!s) return;
    for (const ch of data) {
      if (ch === "\r") {
        s.out("\r\n" + this.run(id, s.line.trim()));
        s.line = "";
        if (this.sessions.has(id)) s.out(this.prompt);
      } else if (ch === "\x7f") {
        if (s.line) {
          s.line = s.line.slice(0, -1);
          s.out("\b \b");
        }
      } else if (ch >= " ") {
        s.line += ch;
        s.out(`\x1b[35m${ch}\x1b[0m`);
      }
    }
  }
  private run(id: number, cmd: string): string {
    if (cmd === "") return "";
    if (cmd === "exit") {
      this.kill(id);
      return "";
    }
    if (cmd === "help") return "Comandos: help, colors, exit\r\n";
    if (cmd === "colors") {
      let o = "";
      for (let i = 0; i < 8; i++) o += `\x1b[4${i}m   \x1b[0m`;
      o += "\r\n";
      for (let i = 0; i < 8; i++) o += `\x1b[10${i}m   \x1b[0m`;
      return o + "\r\n";
    }
    return `demo: ${cmd}: comando no disponible en el modo demostración\r\n`;
  }
  resize() {}
  kill(id: number) {
    if (this.sessions.delete(id)) setTimeout(() => this.exitCb(id), 0);
  }
  onExit(cb: (id: number) => void) {
    this.exitCb = cb;
  }
}

export const backend: PtyBackend = isTauri() ? new TauriBackend() : new DemoBackend();
