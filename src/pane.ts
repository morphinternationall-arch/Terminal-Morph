import { Terminal, type IMarker } from "@xterm/xterm";
import { t } from "./i18n";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { dev, findFileRefs, parseEnvReport, resolveRef, type EnvReport } from "./devtools";
import { backend } from "./backend";
import { ChatLog } from "./chat";
import { Composer } from "./composer";
import { fontStack, type Settings } from "./settings";
import { inputTextStyle, resolveTheme, terminalTheme } from "./themes";
import { clearLineKeys, isCmdShell, isPasswordPrompt, parseOsc7, stripClearLine, tools } from "./tools";

/** Un comando que corrió en el panel (según las marcas del shell). */
export interface CommandRecord {
  command: string;
  cwd: string | null;
  startedAt: number;
  durationMs: number;
  exitCode: number | null;
  /** Salida en texto plano (recortada). */
  output: string;
}

const MAX_RECORDS = 200;
const MAX_OUTPUT = 20_000;

export interface PaneEvents {
  onFocus(p: Pane): void;
  onCwd(p: Pane): void;
  onTitle(p: Pane): void;
  onExit(p: Pane): void;
  /** Terminó un comando (para el historial global). */
  onRecord?(p: Pane, r: CommandRecord): void;
  /** Comandos anteriores de todas las pestañas (del más viejo al más nuevo), para ↑ y ↓. */
  commands?(): readonly string[];
  /** Clic en una ruta de la salida (p. ej. src/app.ts:42:7): abrirla en el editor. */
  openFile?(path: string, line?: number, col?: number): void;
  /** Cambió el entorno activo del shell (venv de Python, versión de Node). */
  onEnv?(p: Pane): void;
}

let homePromise: Promise<string | null> | null = null;

let audio: AudioContext | null = null;

/** Un "ding" corto, sin archivos de sonido. */
function playBell(): void {
  try {
    audio ??= new AudioContext();
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.08, audio.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + 0.18);
    osc.connect(gain).connect(audio.destination);
    osc.start();
    osc.stop(audio.currentTime + 0.2);
  } catch {
    /* sin audio */
  }
}

/** Un panel: una terminal xterm.js conectada a un shell propio. */
export class Pane {
  readonly el = document.createElement("div");
  /** Contenedor de xterm (la zona de escritura en la vista de chat). */
  private host = document.createElement("div");
  readonly term: Terminal;
  private chat: ChatLog;
  /** Vista de chat permitida (no en las sesiones de IA, que tienen su propia interfaz). */
  chatAllowed = true;
  /** El shell emite las marcas de inicio y fin de comando (zsh y bash). */
  private marks = false;
  private settings: Settings;
  title = "shell";
  /** Variables de entorno extra para el shell (el depurador). */
  extraEnv?: Record<string, string>;
  /** Shell propio de esta pestaña (p. ej. cmd); vacío = el de Ajustes. */
  shell = "";
  /** Comando enviado a cmd, esperando el salto de línea para marcar su inicio. */
  private synthCmd: string | null = null;

  private synthTimer = 0;

  /** Marca el inicio del comando enviado a cmd (texto + OSC 133;C). */
  private flushSynth(): void {
    clearTimeout(this.synthTimer);
    if (this.synthCmd === null) return;
    const cmd = this.synthCmd.replace(/[\x00-\x1f\x7f]/g, " ");
    this.synthCmd = null;
    this.term.write(`\x1b]1717;cmd;${cmd}\x07\x1b]133;C\x07`);
  }

  /** El shell no avisa el inicio de cada comando (cmd): lo marca la app. */
  private get noPreexec(): boolean {
    return isCmdShell(this.activeShell);
  }

  /** Shell con el que arrancó el panel (cambiar el de Ajustes no afecta a los abiertos). */
  private startedShell: string | null = null;

  private get activeShell(): string {
    return this.startedShell ?? (this.shell || this.settings.shell);
  }

  /** Teclas que borran lo que haya escrito en la línea, según lo que esté leyendo el teclado. */
  clearLine(): string {
    // Con un programa abierto (claude, un REPL…) el que lee ya no es el shell: Ctrl+U, como siempre.
    return this.running ? "\x15" : clearLineKeys(this.activeShell);
  }
  /** Carpeta actual, según avisa el shell (OSC 7) en cada prompt. */
  cwd: string | null = null;
  ptyId: number | null = null;
  private fitAddon = new FitAddon();
  private opened = false;
  private resizeObs = new ResizeObserver(() => this.scheduleFit());
  private fitQueued = false;
  private disposed = false;

  /** Host cuya contraseña del Llavero se escribirá cuando ssh la pida. */
  private sshHost: string | null = null;
  private sshUntil = 0;
  private outTail = "";
  /** Última vez que el shell imprimió algo (para saber si un agente está trabajando). */
  lastOutput = 0;
  private decoder = new TextDecoder();
  private taps = new Set<(text: string) => void>();
  private webgl: WebglAddon | null = null;
  /** Solo las pestañas visibles usan WebGL (el navegador limita cuántos contextos hay). */
  private gpuWanted = true;
  /** Comandos que corrieron aquí, del más viejo al más nuevo. */
  readonly history: CommandRecord[] = [];
  /** Código del último comando terminado (null mientras corre uno o si no se sabe). */
  lastExit: number | null = null;
  private pendingCmd = "";
  private cmdMarker: IMarker | undefined;
  private cmdStarted = 0;
  private tapDecoder = new TextDecoder();
  /** Campo de texto de la vista de chat (la terminal queda detrás). */
  private composer: Composer;
  /** Escribiendo directo en la terminal (Tab, Ctrl+R o un programa interactivo). */
  private raw = false;
  private liveQueued = false;
  private waitTimer = 0;

  constructor(settings: Settings, private events: PaneEvents) {
    this.el.className = "pane";
    this.host.className = "term-host";
    this.settings = settings;
    this.term = new Terminal({
      allowProposedApi: true,
      allowTransparency: true,
      macOptionClickForcesSelection: true,
      ...Pane.termOptions(settings),
    });
    this.chat = new ChatLog(this.term, (cmd) => this.rerun(cmd), (running) => this.el.classList.toggle("running", running), () => this.cwd);
    this.composer = new Composer(
      {
        write: (d) => {
          if (this.ptyId === null) return;
          // cmd no avisa cuándo empieza un comando: lo marcamos nosotros con
          // el salto de línea que sigue al Enter (ver onOutput).
          if (this.noPreexec && !this.running && d.endsWith("\r") && stripClearLine(d).trim()) {
            this.synthCmd = stripClearLine(d.slice(0, -1));
            // Si la consola redibuja sin salto de línea, se marca igual al poco rato.
            clearTimeout(this.synthTimer);
            this.synthTimer = window.setTimeout(() => this.flushSynth(), 300);
          }
          backend.write(this.ptyId, d);
          // Si el shell no empieza el comando ni vuelve al prompt (p. ej. falta cerrar un "for"
          // o unas comillas), se muestra la terminal para que se vea lo que está esperando.
          if (!this.running && d.endsWith("\r")) {
            clearTimeout(this.waitTimer);
            this.waitTimer = window.setTimeout(() => {
              if (!this.running && this.composing) {
                this.setRaw(true);
                this.term.focus();
              }
            }, 700);
          }
        },
        clearLine: () => this.clearLine(),
        running: () => this.running,
        handoff: (text, key) => {
          this.setRaw(true);
          if (this.ptyId !== null) backend.write(this.ptyId, this.clearLine() + text + key);
          this.term.focus();
        },
        cwdLabel: () => this.cwdLabel(),
      },
      () => [...(this.events.commands?.() ?? []), ...this.history.map((r) => r.command)],
    );
    this.el.append(this.chat.el, this.host, this.composer.el);
    // Un clic en el chat (sin seleccionar texto) vuelve a la zona de escritura.
    this.chat.el.addEventListener("mouseup", (e) => {
      if (!(e.target as HTMLElement).closest("button") && !window.getSelection()?.toString()) this.focus();
    });
    homePromise ??= tools.homeDir().catch(() => null);
    void homePromise.then((h) => {
      this.chat.home = h;
      this.chatHome = h;
      this.composer.refresh();
    });
    this.applyLayoutVars(settings);
    this.term.loadAddon(this.fitAddon);
    this.term.loadAddon(new WebLinksAddon());
    this.registerFileLinks();
    this.term.onTitleChange((t) => {
      this.title = t || "shell";
      this.events.onTitle(this);
    });
    this.term.parser.registerOscHandler(7, (data) => {
      const cwd = parseOsc7(data);
      if (cwd) {
        this.cwd = cwd;
        this.events.onCwd(this);
        this.composer.refresh();
      }
      return true;
    });
    // Marcas de inicio/fin de comando para la vista de chat.
    this.term.parser.registerOscHandler(133, (data) => {
      const [kind, arg] = data.split(";");
      if (kind === "A") {
        this.marks = true;
        clearTimeout(this.waitTimer);
        const hadFocus = this.el.contains(document.activeElement);
        this.el.classList.toggle("chat", this.chatActive());
        this.chat.prompt(this.chatActive(), this.composing);
        this.setRaw(false);
        this.composer.setSecret(false);
        this.composer.refresh();
        if (hadFocus) this.focus();
      } else if (kind === "C") {
        this.beginRecord();
        clearTimeout(this.waitTimer);
        this.chat.begin(this.chatActive());
        this.composer.refresh();
      } else if (kind === "D") {
        const code = arg === undefined || arg === "" ? null : Number(arg) || 0;
        this.endRecord(code);
        this.chat.finish(code);
        this.composer.setSecret(false);
        this.composer.refresh();
      }
      return true;
    });
    this.term.parser.registerOscHandler(1717, (data) => {
      if (data.startsWith("env;")) {
        this.env = parseEnvReport(data.slice(4));
        this.events.onEnv?.(this);
      } else if (data.startsWith("cmd;")) {
        this.pendingCmd = data.slice(4).trim();
        this.chat.setCommand(data.slice(4));
      }
      return true;
    });
    // Un programa que esconde el cursor (menús con flechas, barras de progreso, fzf…)
    // necesita la terminal de verdad: se muestra en lugar del campo hasta el próximo prompt.
    this.term.parser.registerCsiHandler({ prefix: "?", final: "l" }, (params) => {
      if (this.running && params.includes(25) && this.composing) {
        this.setRaw(true);
        this.term.focus();
      }
      return false;
    });
    this.term.onWriteParsed(() => this.scheduleLive());
    this.term.buffer.onBufferChange((b) => {
      const hadFocus = this.el.contains(document.activeElement);
      this.el.classList.toggle("alt", b.type === "alternate");
      if (hadFocus) this.focus();
      this.scheduleFit();
    });
    this.term.onBell(() => this.bell());
    this.term.onSelectionChange(() => {
      if (this.settings.copyOnSelect && this.term.hasSelection()) void navigator.clipboard?.writeText(this.term.getSelection()).catch(() => {});
    });
    this.term.onData((d) => this.ptyId !== null && backend.write(this.ptyId, d));
    this.term.onBinary((d) => this.ptyId !== null && backend.write(this.ptyId, d));
    this.term.onResize(({ cols, rows }) => this.ptyId !== null && backend.resize(this.ptyId, cols, rows));
    this.el.addEventListener("focusin", () => this.events.onFocus(this));
    this.el.addEventListener("mousedown", () => this.events.onFocus(this));
  }

  /** Entorno activo que avisa el shell (venv de Python, versión de Node). */
  env: EnvReport | null = null;

  /**
   * Las rutas de archivos en la salida (errores de tsc, ESLint, pytest, Node,
   * Rust…) se vuelven enlaces: clic abre el archivo en el editor en esa línea.
   * Solo se marcan las que existen, relativas a la carpeta del panel.
   */
  private registerFileLinks(): void {
    this.term.registerLinkProvider({
      provideLinks: (y, callback) => {
        const line = this.term.buffer.active.getLine(y - 1);
        if (!line || !this.events.openFile) return callback(undefined);
        // Texto de la línea y, para cada carácter, su columna (los caracteres anchos ocupan dos).
        let text = "";
        const cols: number[] = [];
        for (let x = 0; x < line.length; x++) {
          const cell = line.getCell(x);
          if (!cell || cell.getWidth() === 0) continue;
          const ch = cell.getChars() || " ";
          for (let k = 0; k < ch.length; k++) cols.push(x + 1);
          text += ch;
        }
        const refs = findFileRefs(text);
        if (!refs.length) return callback(undefined);
        const full = refs.map((r) => resolveRef(r.path, this.cwd, this.chatHome));
        const asked = full.filter((p): p is string => !!p);
        void dev.filesExist(asked).then((ok) => {
          const exists = new Map(asked.map((p, i) => [p, ok[i]]));
          const links = refs.flatMap((r, i) => {
            const path = full[i];
            if (!path || !exists.get(path)) return [];
            return [{
              range: { start: { x: cols[r.start], y }, end: { x: cols[r.end - 1], y } },
              text: text.slice(r.start, r.end),
              decorations: { pointerCursor: true, underline: true },
              activate: (e: MouseEvent) => {
                e.preventDefault();
                this.events.openFile?.(path, r.line, r.col);
              },
            }];
          });
          callback(links.length ? links : undefined);
        });
      },
    });
  }

  /** Abre la terminal y arranca el shell. El panel ya debe estar en la página. */
  async start(cwd?: string, initialInput?: string, history?: string, adopt?: number): Promise<void> {
    if (this.opened) return;
    this.opened = true;
    if (initialInput) this.chatAllowed = false; // sesión de IA u otro programa que arranca solo
    this.term.open(this.host);
    if (this.gpuWanted) this.resumeGpu();
    this.resizeObs.observe(this.host);
    this.fit();
    if (adopt !== undefined) {
      // Pestaña traída de otra ventana: su texto y el mismo shell, que sigue corriendo.
      if (history) this.term.write(history.replace(/[\x00-\x09\x0b-\x1f\x7f\x9b]/g, "").replace(/\n/g, "\r\n"));
      this.cwd = cwd ?? null;
      this.ptyId = adopt;
      await backend.attach(adopt, this.term.cols, this.term.rows, (d) => this.onOutput(d)).catch(() => {});
      return;
    }
    if (history) {
      // Lo que había en la pestaña archivada, atenuado, antes del shell nuevo.
      this.term.write(`\x1b[2m${history.replace(/[\x00-\x09\x0b-\x1f\x7f\x9b]/g, "").replace(/\n/g, "\r\n")}\x1b[0m\r\n\x1b[2m── ${t("reabierta")} ──\x1b[0m\r\n`);
    }
    this.startedShell = this.shell || this.settings.shell;
    try {
      this.ptyId = await backend.spawn(this.term.cols, this.term.rows, (d) => this.onOutput(d), {
        cwd: cwd ?? undefined,
        highlight: this.settings.highlightInput,
        underline: this.settings.underlineInput,
        inputColor: this.settings.inputColor,
        shell: this.startedShell || undefined,
        autoEnv: this.settings.autoEnv,
        env: this.extraEnv,
      });
      if (this.disposed) backend.kill(this.ptyId);
      else if (initialInput) backend.write(this.ptyId, initialInput);
    } catch (e) {
      this.term.write(`\x1b[31m${t("No se pudo iniciar el shell: {e}", { e: String(e) })}\x1b[0m\r\n`);
    }
  }

  private beginRecord(): void {
    this.cmdMarker?.dispose();
    this.cmdMarker = this.term.registerMarker(0);
    this.cmdStarted = Date.now();
    this.lastExit = null;
  }

  private endRecord(code: number | null): void {
    if (!this.cmdStarted) return;
    const buf = this.term.buffer.normal;
    const start = this.cmdMarker && !this.cmdMarker.isDisposed ? this.cmdMarker.line : buf.baseY + buf.cursorY;
    const end = buf.baseY + buf.cursorY;
    const lines: string[] = [];
    for (let y = start; y <= end && y < buf.length; y++) {
      const line = buf.getLine(y);
      if (!line) continue;
      const text = line.translateToString(true);
      if (line.isWrapped && lines.length) lines[lines.length - 1] += text;
      else lines.push(text);
    }
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    let output = lines.join("\n");
    if (output.length > MAX_OUTPUT) output = "…\n" + output.slice(-MAX_OUTPUT);
    this.cmdMarker?.dispose();
    this.cmdMarker = undefined;
    if (this.pendingCmd) {
      this.history.push({ command: this.pendingCmd, cwd: this.cwd, startedAt: this.cmdStarted, durationMs: Date.now() - this.cmdStarted, exitCode: code, output });
      if (this.history.length > MAX_RECORDS) this.history.shift();
      this.events.onRecord?.(this, this.history[this.history.length - 1]);
    }
    this.lastExit = code;
    this.pendingCmd = "";
    this.cmdStarted = 0;
  }

  /** ¿Se escribe en el campo de texto (vista de chat) y no en la terminal? */
  get composing(): boolean {
    return this.chatActive() && !this.raw && !this.el.classList.contains("alt");
  }

  private setRaw(on: boolean): void {
    if (this.raw === on) return;
    this.raw = on;
    this.el.classList.toggle("raw", on);
    this.scheduleFit();
    if (!on && this.el.contains(document.activeElement)) this.composer.focus();
  }

  private cwdLabel(): string {
    const home = this.chatHome;
    let cwd = this.cwd ?? "";
    if (home && (cwd === home || cwd.startsWith(home + "/"))) cwd = "~" + cwd.slice(home.length);
    return cwd ? cwd + " ❯" : "❯";
  }

  private chatHome: string | null = null;

  private scheduleLive(): void {
    if (this.liveQueued || !this.running || !this.composing) return;
    this.liveQueued = true;
    setTimeout(() => {
      this.liveQueued = false;
      if (!this.running || !this.composing) return;
      this.chat.live();
      this.composer.setSecret(isPasswordPrompt(this.chat.tail()));
    }, 120);
  }

  /** ¿Hay un comando corriendo ahora? (según las marcas del shell) */
  get running(): boolean {
    return this.cmdStarted > 0;
  }

  /** El último comando que falló (para @last-error). */
  lastFailed(): CommandRecord | null {
    for (let i = this.history.length - 1; i >= 0; i--) {
      const r = this.history[i];
      if (r.exitCode !== null && r.exitCode !== 0) return r;
    }
    return null;
  }

  /** Últimas líneas visibles de la pantalla (para ver si un agente pide permiso). */
  screenTail(n = 14): string {
    const buf = this.term.buffer.active;
    const end = buf.baseY + this.term.rows;
    const out: string[] = [];
    for (let y = Math.max(0, end - n); y < end; y++) out.push(buf.getLine(y)?.translateToString(true) ?? "");
    while (out.length && !out[out.length - 1].trim()) out.pop();
    return out.join("\n");
  }

  /** Suelta el contexto WebGL (pestaña oculta o en segundo plano). El texto se queda en memoria. */
  suspendGpu(): void {
    this.gpuWanted = false;
    if (!this.webgl) return;
    const w = this.webgl;
    this.webgl = null;
    try {
      w.dispose();
    } catch {
      /* ya se había perdido */
    }
  }

  /** Vuelve a dibujar con WebGL al mostrar la pestaña. */
  resumeGpu(): void {
    this.gpuWanted = true;
    if (this.webgl || !this.opened || this.disposed) return;
    try {
      const webgl = new WebglAddon();
      webgl.onContextLoss(() => {
        if (this.webgl === webgl) this.webgl = null;
        webgl.dispose();
      });
      this.term.loadAddon(webgl);
      this.webgl = webgl;
    } catch {
      /* sin WebGL: xterm usa su renderizador DOM */
    }
  }

  get usesGpu(): boolean {
    return !!this.webgl;
  }

  /** Recibe la salida cruda del shell (para el visor de logs). Devuelve con qué dejar de recibirla. */
  tapOutput(fn: (text: string) => void): () => void {
    this.taps.add(fn);
    return () => this.taps.delete(fn);
  }

  /** Al conectar por ssh, escribe la contraseña guardada la primera vez que se pida (máx. 60 s). */
  watchSshPassword(host: string): void {
    this.sshHost = host;
    this.sshUntil = Date.now() + 60_000;
    this.outTail = "";
  }

  private onOutput(d: Uint8Array | string): void {
    if (this.synthCmd !== null) {
      const i = typeof d === "string" ? d.indexOf("\n") : d.indexOf(10);
      if (i >= 0) {
        // Lo de antes del salto es el eco de la línea; lo de después, la salida.
        this.term.write(d.slice(0, i + 1) as typeof d);
        this.flushSynth();
        d = d.slice(i + 1) as typeof d;
      }
    }
    this.term.write(d);
    this.lastOutput = Date.now();
    if (this.taps.size) {
      const text = typeof d === "string" ? d : this.tapDecoder.decode(d, { stream: true });
      for (const fn of this.taps) fn(text);
    }
    if (!this.sshHost) return;
    if (Date.now() > this.sshUntil) {
      this.sshHost = null;
      return;
    }
    const text = typeof d === "string" ? d : this.decoder.decode(d, { stream: true });
    this.outTail = (this.outTail + text).slice(-300);
    if (isPasswordPrompt(this.outTail) && this.ptyId !== null) {
      const host = this.sshHost;
      this.sshHost = null; // una sola vez: si falla, el usuario escribe la suya
      void tools.sshFill(this.ptyId, host).catch((e) => this.term.write(`\r\n\x1b[33m${String(e)}\x1b[0m\r\n`));
    }
  }

  /** Opciones de xterm que salen de los ajustes. */
  static termOptions(s: Settings) {
    return {
      macOptionIsMeta: s.optionAsMeta,
      scrollback: s.scrollback,
      fontFamily: fontStack(s.fontFamily),
      fontSize: s.fontSize,
      fontWeight: s.fontWeight,
      fontWeightBold: s.fontWeightBold,
      letterSpacing: s.letterSpacing,
      lineHeight: s.lineHeight,
      cursorStyle: s.cursorStyle,
      cursorBlink: s.cursorBlink,
      drawBoldTextInBrightColors: s.boldIsBright,
      minimumContrastRatio: s.minimumContrast,
      theme: terminalTheme(resolveTheme(s.theme, s.customThemes), s.opacity),
    } as const;
  }

  applySettings(s: Settings): void {
    this.settings = s;
    Object.assign(this.term.options, Pane.termOptions(s));
    this.applyLayoutVars(s);
    if (this.marks) {
      const hadFocus = this.el.contains(document.activeElement);
      this.el.classList.toggle("chat", this.chatActive());
      if (hadFocus) this.focus();
    }
    this.scheduleFit();
  }

  private applyLayoutVars(s: Settings): void {
    this.el.style.setProperty("--pad-x", `${s.paddingX}px`);
    this.el.style.setProperty("--pad-y", `${s.paddingY}px`);
    this.el.style.setProperty("--composer-min", `${Math.round(s.fontSize * s.lineHeight * 3 + 30)}px`);
    this.el.style.setProperty("--composer-font", `${s.fontSize}px/${s.lineHeight} ${fontStack(s.fontFamily)}`);
    // Las burbujas del chat usan la letra de Ajustes (un poco más chica que la terminal).
    this.el.style.setProperty("--chat-font", `${Math.max(9, s.fontSize - 1)}px/${Math.max(1.35, s.lineHeight)} ${fontStack(s.fontFamily)}`);
    this.el.style.setProperty("--chat-weight", s.fontWeight);
    this.el.style.setProperty("--chat-spacing", `${s.letterSpacing}px`);
    const input = inputTextStyle(resolveTheme(s.theme, s.customThemes), { highlight: s.highlightInput, underline: s.underlineInput, color: s.inputColor });
    this.el.style.setProperty("--input-color", input.color);
    this.el.style.setProperty("--input-deco", input.decoration);
  }

  private chatActive(): boolean {
    return this.settings.chatView && this.chatAllowed && this.marks;
  }

  /** Vuelve a escribir un comando del chat en el prompt (sin ejecutarlo). */
  private rerun(cmd: string): void {
    this.input(this.clearLine() + cmd);
  }

  /** Texto del panel (burbujas del chat y pantalla) para archivarlo. */
  snapshot(): string {
    const buf = this.term.buffer.normal;
    const lines: string[] = [];
    for (let y = 0; y < buf.length; y++) {
      const line = buf.getLine(y);
      if (!line) continue;
      const text = line.translateToString(true);
      if (line.isWrapped && lines.length) lines[lines.length - 1] += text;
      else lines.push(text);
    }
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    while (lines.length && !lines[0].trim()) lines.shift();
    return [this.chat.text(), lines.join("\n")].filter(Boolean).join("\n");
  }

  /** Borra la pantalla y, en la vista de chat, también las burbujas. */
  clear(): void {
    this.term.clear();
    this.chat.clear();
  }

  private bell(): void {
    if (this.settings.bell === "visual") {
      this.el.classList.remove("bell");
      void this.el.offsetWidth; // reinicia la animación
      this.el.classList.add("bell");
    } else if (this.settings.bell === "sound") playBell();
  }

  /** Escribe en el shell como si lo tecleara el usuario. */
  input(data: string): void {
    // En el campo de texto, lo que no se ejecuta solo se escribe en el campo.
    if (this.composing && !this.running && !/[\r\n]/.test(data)) {
      this.composer.set(stripClearLine(data));
      return;
    }
    if (this.ptyId !== null) backend.write(this.ptyId, data);
    this.focus();
  }

  focus(): void {
    if (this.composing) this.composer.focus();
    else this.term.focus();
  }

  fit(): void {
    if (!this.opened || this.disposed || this.host.clientWidth === 0 || this.host.clientHeight === 0) return;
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

  /** Suelta el shell sin cerrarlo (se va a otra ventana). */
  detach(): void {
    this.ptyId = null;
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
