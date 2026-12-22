/**
 * Puente con los shells reales (Rust, vía Tauri). Si la interfaz se abre en
 * un navegador normal (por ejemplo con `npm run dev`), se usa un shell de
 * demostración para poder ver y probar el diseño sin la app nativa.
 */
import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { stripClearLine } from "./tools";

export interface SpawnOptions {
  cwd?: string;
  highlight?: boolean;
  underline?: boolean;
  inputColor?: string;
  shell?: string;
  /** Activar solo el venv / la versión de Node del proyecto (MORPH_AUTOENV). */
  autoEnv?: boolean;
  /** Variables de entorno extra. */
  env?: Record<string, string>;
}

export interface PtyBackend {
  spawn(cols: number, rows: number, onData: (data: Uint8Array | string) => void, opts?: SpawnOptions): Promise<number>;
  write(id: number, data: string): void;
  resize(id: number, cols: number, rows: number): void;
  kill(id: number): void;
  /** Recibe la salida de un shell que ya corre (pestaña traída de otra ventana). */
  attach(id: number, cols: number, rows: number, onData: (data: Uint8Array | string) => void): Promise<void>;
  onExit(cb: (id: number) => void): void;
}

export const isTauri = (): boolean => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

class TauriBackend implements PtyBackend {
  async spawn(cols: number, rows: number, onData: (d: Uint8Array | string) => void, opts: SpawnOptions = {}) {
    const ch = new Channel<ArrayBuffer | number[]>();
    ch.onmessage = (msg) => onData(msg instanceof ArrayBuffer ? new Uint8Array(msg) : Uint8Array.from(msg));
    return invoke<number>("pty_spawn", {
      onData: ch,
      cols,
      rows,
      cwd: opts.cwd ?? null,
      highlight: opts.highlight ?? true,
      underline: opts.underline ?? null,
      inputColor: opts.inputColor ?? null,
      shell: opts.shell || null,
      autoEnv: opts.autoEnv ?? true,
      env: opts.env ?? null,
    });
  }
  async attach(id: number, cols: number, rows: number, onData: (d: Uint8Array | string) => void) {
    const ch = new Channel<ArrayBuffer | number[]>();
    ch.onmessage = (msg) => onData(msg instanceof ArrayBuffer ? new Uint8Array(msg) : Uint8Array.from(msg));
    await invoke("pty_attach", { onData: ch, id, cols, rows });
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
  private sessions = new Map<number, { out: (d: string) => void; line: string; sgr: string }>();
  private exitCb: (id: number) => void = () => {};
  private prompt = "\x1b]7;file://demo/demo\x07\x1b]133;A\x07\x1b[32m~/demo\x1b[0m \x1b[35m❯\x1b[0m ";

  async spawn(_c: number, _r: number, onData: (d: string) => void, opts: SpawnOptions = {}) {
    const id = ++this.next;
    const codes = { red: 31, green: 32, yellow: 33, blue: 34, magenta: 35, cyan: 36, white: 37 } as Record<string, number>;
    const sgr = [opts.highlight !== false ? String(codes[opts.inputColor ?? "magenta"] ?? 35) : "", opts.underline !== false ? "4" : ""].filter(Boolean).join(";");
    this.sessions.set(id, { out: onData, line: "", sgr });
    onData(`Terminal Morph · modo demostración (sin shell real)\r\nEscribe \x1b[1mhelp\x1b[0m o \x1b[1mcolors\x1b[0m.\r\n\r\n${this.prompt}`);
    return id;
  }
  write(id: number, data: string) {
    const s = this.sessions.get(id);
    if (!s) return;
    const text = stripClearLine(data);
    if (text !== data) {
      s.out("\b \b".repeat(s.line.length));
      s.line = "";
    }
    for (const ch of text) {
      if (ch === "\r") {
        const cmd = s.line.trim();
        if (!cmd) s.out("\r\n");
        else {
          const out = this.run(id, cmd);
          const code = out.startsWith("demo:") ? 127 : 0;
          s.out(`\r\n\x1b]1717;cmd;${cmd}\x07\x1b]133;C\x07${out}\x1b]133;D;${code}\x07`);
        }
        s.line = "";
        if (this.sessions.has(id)) s.out(this.prompt);
      } else if (ch === "\x7f") {
        if (s.line) {
          s.line = s.line.slice(0, -1);
          s.out("\b \b");
        }
      } else if (ch >= " ") {
        s.line += ch;
        s.out(s.sgr ? `\x1b[${s.sgr}m${ch}\x1b[0m` : ch);
      }
    }
  }
  private run(id: number, cmd: string): string {
    if (cmd === "") return "";
    if (cmd === "exit") {
      this.kill(id);
      return "";
    }
    if (cmd === "help") return "Comandos: help, colors, ls, exit\r\n";
    if (cmd === "ls") return "\x1b[1;34msrc\x1b[0m  package.json  README.md\r\n";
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
  async attach() {
    throw new Error("demo");
  }
  kill(id: number) {
    if (this.sessions.delete(id)) setTimeout(() => this.exitCb(id), 0);
  }
  onExit(cb: (id: number) => void) {
    this.exitCb = cb;
  }
}

export const backend: PtyBackend = isTauri() ? new TauriBackend() : new DemoBackend();
