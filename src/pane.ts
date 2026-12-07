import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { backend } from "./backend";
import { fontStack, type Settings } from "./settings";
import { THEMES } from "./themes";
import { parseOsc7 } from "./tools";

export interface PaneEvents {
  onFocus(p: Pane): void;
  onCwd(p: Pane): void;
  onTitle(p: Pane): void;
  onExit(p: Pane): void;
}

/** Un panel: una terminal xterm.js conectada a un shell propio. */
export class Pane {
  readonly el = document.createElement("div");
  readonly term: Terminal;
  title = "shell";
  /** Carpeta actual, según avisa el shell (OSC 7) en cada prompt. */
  cwd: string | null = null;
  ptyId: number | null = null;
  private fitAddon = new FitAddon();
  private opened = false;
  private resizeObs = new ResizeObserver(() => this.scheduleFit());
  private fitQueued = false;
  private disposed = false;
  private highlight: boolean;

  constructor(settings: Settings, private events: PaneEvents) {
    this.el.className = "pane";
    this.highlight = settings.highlightInput;
    this.term = new Terminal({
      allowProposedApi: true,
      macOptionIsMeta: settings.optionAsMeta,
      macOptionClickForcesSelection: true,
      scrollback: settings.scrollback,
      fontFamily: fontStack(settings.fontFamily),
      fontSize: settings.fontSize,
      lineHeight: settings.lineHeight,
      cursorStyle: settings.cursorStyle,
      cursorBlink: settings.cursorBlink,
      theme: THEMES[settings.theme].terminal,
      drawBoldTextInBrightColors: true,
    });
    this.term.loadAddon(this.fitAddon);
    this.term.loadAddon(new WebLinksAddon());
    this.term.onTitleChange((t) => {
      this.title = t || "shell";
      this.events.onTitle(this);
    });
    this.term.parser.registerOscHandler(7, (data) => {
      const cwd = parseOsc7(data);
      if (cwd) {
        this.cwd = cwd;
        this.events.onCwd(this);
      }
      return true;
    });
    this.term.onData((d) => this.ptyId !== null && backend.write(this.ptyId, d));
    this.term.onBinary((d) => this.ptyId !== null && backend.write(this.ptyId, d));
    this.term.onResize(({ cols, rows }) => this.ptyId !== null && backend.resize(this.ptyId, cols, rows));
    this.el.addEventListener("focusin", () => this.events.onFocus(this));
    this.el.addEventListener("mousedown", () => this.events.onFocus(this));
  }

  /** Abre la terminal y arranca el shell. El panel ya debe estar en la página. */
  async start(cwd?: string, initialInput?: string): Promise<void> {
    if (this.opened) return;
    this.opened = true;
    this.term.open(this.el);
    try {
      const webgl = new WebglAddon();
      webgl.onContextLoss(() => webgl.dispose());
      this.term.loadAddon(webgl);
    } catch {
      /* sin WebGL: xterm usa su renderizador DOM */
    }
    this.resizeObs.observe(this.el);
    this.fit();
    try {
      this.ptyId = await backend.spawn(this.term.cols, this.term.rows, (d) => this.term.write(d), { cwd: cwd ?? undefined, highlight: this.highlight });
      if (this.disposed) backend.kill(this.ptyId);
      else if (initialInput) backend.write(this.ptyId, initialInput);
    } catch (e) {
      this.term.write(`\x1b[31mNo se pudo iniciar el shell: ${String(e)}\x1b[0m\r\n`);
    }
  }

  applySettings(s: Settings): void {
    const o = this.term.options;
    o.fontFamily = fontStack(s.fontFamily);
    o.fontSize = s.fontSize;
    o.lineHeight = s.lineHeight;
    o.cursorStyle = s.cursorStyle;
    o.cursorBlink = s.cursorBlink;
    o.macOptionIsMeta = s.optionAsMeta;
    o.scrollback = s.scrollback;
    o.theme = THEMES[s.theme].terminal;
    this.scheduleFit();
  }

  /** Escribe en el shell como si lo tecleara el usuario. */
  input(data: string): void {
    if (this.ptyId !== null) backend.write(this.ptyId, data);
    this.focus();
  }

  focus(): void {
    this.term.focus();
  }

  fit(): void {
    if (!this.opened || this.disposed || this.el.clientWidth === 0 || this.el.clientHeight === 0) return;
    try {
      this.fitAddon.fit();
    } catch {
      /* el panel aún no tiene tamaño */
    }
  }

  scheduleFit(): void {
    if (this.fitQueued) return;
    this.fitQueued = true;
    requestAnimationFrame(() => {
      this.fitQueued = false;
      this.fit();
    });
  }

  /** Cierra el shell (si sigue vivo) y libera la terminal. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.resizeObs.disconnect();
    if (this.ptyId !== null) backend.kill(this.ptyId);
    this.term.dispose();
    this.el.remove();
  }
}
