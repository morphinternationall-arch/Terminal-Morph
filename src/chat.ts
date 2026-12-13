/**
 * Vista de chat: lo que escribes y envías aparece a la derecha y la
 * respuesta de la terminal a la izquierda, en burbujas.
 *
 * Se apoya en las marcas que emite la integración con el shell:
 *   OSC 133;A        empieza el prompt
 *   OSC 1717;cmd;X   el comando que se va a ejecutar
 *   OSC 133;C        empieza la salida del comando
 *   OSC 133;D;N      terminó el comando, con código de salida N
 */
import type { IBuffer, IBufferCell, IBufferLine, IMarker, Terminal } from "@xterm/xterm";
import { t } from "./i18n";
import { recordMarkdown } from "./history";

const MAX_LINES = 5000;
const MAX_BUBBLES = 400;
/** Desde cuántas líneas una salida cuenta como "larga". */
const LONG_OUTPUT = 30;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Color de la paleta de 256 colores de xterm (16–255) en #rrggbb. */
export function xterm256(i: number): string {
  if (i < 232) {
    const n = i - 16;
    const v = (c: number) => (c === 0 ? 0 : 55 + c * 40);
    const h = (c: number) => v(c).toString(16).padStart(2, "0");
    return `#${h(Math.floor(n / 36))}${h(Math.floor(n / 6) % 6)}${h(n % 6)}`;
  }
  const g = (8 + (i - 232) * 10).toString(16).padStart(2, "0");
  return `#${g}${g}${g}`;
}

function color(mode: "fg" | "bg", cell: IBufferCell): string | null {
  const isPalette = mode === "fg" ? cell.isFgPalette() : cell.isBgPalette();
  const isRgb = mode === "fg" ? cell.isFgRGB() : cell.isBgRGB();
  const c = mode === "fg" ? cell.getFgColor() : cell.getBgColor();
  if (isPalette) return c < 16 ? `var(--ansi-${c})` : xterm256(c);
  if (isRgb) return `#${c.toString(16).padStart(6, "0")}`;
  return null;
}

function styleOf(cell: IBufferCell): string {
  let fg = color("fg", cell);
  let bg = color("bg", cell);
  if (cell.isInverse()) {
    [fg, bg] = [bg ?? "var(--bg)", fg ?? "var(--fg)"];
  }
  const css: string[] = [];
  if (fg) css.push(`color:${fg}`);
  if (bg) css.push(`background:${bg}`);
  if (cell.isBold()) css.push("font-weight:bold");
  if (cell.isItalic()) css.push("font-style:italic");
  if (cell.isDim()) css.push("opacity:.6");
  const deco = [cell.isUnderline() && "underline", cell.isStrikethrough() && "line-through"].filter(Boolean);
  if (deco.length) css.push(`text-decoration:${deco.join(" ")}`);
  return css.join(";");
}

/** Una línea de la terminal en HTML, con sus colores. */
function lineHtml(line: IBufferLine, cell: IBufferCell, trimPromptMark = false): string {
  const parts: { style: string; text: string; inv: boolean }[] = [];
  for (let x = 0; x < line.length; x++) {
    line.getCell(x, cell);
    if (cell.getWidth() === 0) continue; // segunda mitad de un carácter ancho
    const style = styleOf(cell);
    const ch = cell.getChars() || " ";
    const last = parts[parts.length - 1];
    if (last && last.style === style) last.text += ch;
    else parts.push({ style, text: ch, inv: !!cell.isInverse() });
  }
  // Quita los espacios del final que no tienen fondo de color.
  while (parts.length) {
    const p = parts[parts.length - 1];
    if (p.style.includes("background")) break;
    p.text = p.text.replace(/\s+$/, "");
    if (p.text) break;
    parts.pop();
  }
  // zsh marca con un "%" (o "#") invertido la salida que no termina en salto de línea.
  const tail = parts[parts.length - 1];
  if (trimPromptMark && tail?.inv && /^[%#]$/.test(tail.text)) parts.pop();
  return parts.map((p) => (p.style ? `<span style="${p.style}">${esc(p.text)}</span>` : esc(p.text))).join("");
}

/** Texto (como HTML) de las líneas [start, end) del búfer; une las líneas partidas. */
export function bufferHtml(buf: IBuffer, start: number, end: number): { html: string; lines: number } {
  const cell = buf.getNullCell();
  let from = Math.max(0, start);
  let skipped = 0;
  if (end - from > MAX_LINES) {
    skipped = end - from - MAX_LINES;
    from = end - MAX_LINES;
  }
  const out: string[] = [];
  for (let y = from; y < end; y++) {
    const line = buf.getLine(y);
    if (!line) continue;
    const html = lineHtml(line, cell, y >= end - 2);
    if (line.isWrapped && out.length) out[out.length - 1] += html;
    else out.push(html);
  }
  while (out.length && out[out.length - 1] === "") out.pop();
  while (out.length && out[0] === "") out.shift();
  let html = out.join("\n");
  if (skipped) html = `<span class="chat-skip">${esc(t("… {n} líneas anteriores omitidas", { n: skipped }))}</span>\n` + html;
  return { html, lines: out.length };
}

export type ChatFilter = "all" | "errors" | "long";

export class ChatLog {
  readonly el = document.createElement("div");
  private bar = document.createElement("div");
  private filter: ChatFilter = "all";
  private block: HTMLElement | null = null;
  private cmdCwd: string | null = null;
  /** Para copiar en Markdown: carpeta de inicio (para escribir ~). */
  home: string | null = null;
  private command = "";
  private started = 0;
  private outStart: IMarker | undefined;
  private running = false;
  private seenPrompt = false;
  /** Desde el último prompt ya corrió un comando (marca C): su salida ya tiene burbuja. */
  private ranSincePrompt = false;
  /** Burbuja con la salida en vivo mientras corre el comando (con el campo de texto). */
  private liveRow: HTMLElement | null = null;

  constructor(private term: Terminal, private onRerun: (cmd: string) => void, private onRunning: (running: boolean) => void, private cwdOf: () => string | null = () => null) {
    this.el.className = "chat-log";
    this.el.setAttribute("role", "log");
    this.el.setAttribute("aria-live", "polite");
    this.bar.className = "chat-filter";
    this.bar.hidden = true;
    this.renderBar();
    this.el.append(this.bar);
  }

  private renderBar(): void {
    const opts: [ChatFilter, string][] = [["all", t("Todos")], ["errors", t("Solo errores")], ["long", t("Salida larga")]];
    this.bar.replaceChildren(...opts.map(([f, label]) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      b.setAttribute("aria-pressed", String(this.filter === f));
      b.addEventListener("click", () => this.setFilter(f));
      return b;
    }));
  }

  setFilter(f: ChatFilter): void {
    this.filter = f;
    this.el.classList.toggle("f-errors", f === "errors");
    this.el.classList.toggle("f-long", f === "long");
    this.renderBar();
  }

  /** Marca A: hay un prompt nuevo. Si `active`, limpia la zona de escritura. */
  prompt(active: boolean, orphans = false): void {
    const wasRunning = this.running;
    if (this.running) this.finish(null); // el shell no avisó el final (p. ej. Ctrl+C)
    if (active) {
      const buf = this.term.buffer.normal;
      const cursorLine = buf.baseY + buf.cursorY;
      // Lo que el shell imprimió al arrancar (p. ej. "Last login…") también va al chat.
      if (!this.seenPrompt && cursorLine > 0) {
        const { html } = bufferHtml(buf, 0, cursorLine);
        if (html) this.add("out", html);
      } else if (orphans && !wasRunning && !this.ranSincePrompt && cursorLine > 0) {
        // Un comando que el shell no llegó a correr (p. ej. error de sintaxis): su mensaje no se pierde.
        const { html, lines } = bufferHtml(buf, 0, cursorLine);
        if (html && lines >= 2) this.add("out", html, "", true);
      }
      this.term.clear();
    }
    this.seenPrompt = true;
    this.ranSincePrompt = false;
  }

  /** Texto del comando que se va a ejecutar (OSC 1717). */
  setCommand(cmd: string): void {
    this.command = cmd.trim();
  }

  /** Marca C: empieza la salida. */
  begin(active: boolean): void {
    this.outStart?.dispose();
    this.outStart = undefined;
    this.running = false;
    this.ranSincePrompt = true;
    if (!active) return;
    this.running = true;
    this.started = performance.now();
    this.outStart = this.term.registerMarker(0);
    this.cmdCwd = this.cwdOf();
    if (/^\s*(clear|reset)\b/.test(this.command)) this.clear();
    else if (this.command) {
      this.block = this.newBlock();
      this.addCommand(this.command);
    }
    this.onRunning(true);
  }

  /** Muestra la salida que va saliendo (cuando la terminal está oculta detrás del campo). */
  live(): void {
    if (!this.running) return;
    const buf = this.term.buffer.normal;
    const start = this.outStart && !this.outStart.isDisposed ? this.outStart.line : 0;
    const end = buf.baseY + buf.cursorY + 1;
    const { html } = bufferHtml(buf, start, end);
    if (!html) return;
    if (!this.liveRow) this.liveRow = this.add("out", html);
    else {
      const pre = this.liveRow.querySelector(".chat-bubble");
      if (pre) pre.innerHTML = html;
      const atBottom = this.el.scrollHeight - this.el.scrollTop - this.el.clientHeight < 80;
      if (atBottom) this.el.scrollTop = this.el.scrollHeight;
    }
    this.liveRow.classList.add("live");
  }

  /** Últimas líneas de la salida en curso (para detectar si pide contraseña). */
  tail(): string {
    const buf = this.term.buffer.normal;
    const y = buf.baseY + buf.cursorY;
    return buf.getLine(y)?.translateToString(true) ?? "";
  }

  /** Marca D: terminó el comando. */
  finish(code: number | null): void {
    if (!this.running) return;
    this.liveRow?.remove();
    this.liveRow = null;
    this.running = false;
    this.onRunning(false);
    const buf = this.term.buffer.normal;
    const start = this.outStart && !this.outStart.isDisposed ? this.outStart.line : 0;
    this.outStart?.dispose();
    this.outStart = undefined;
    const end = buf.baseY + buf.cursorY + (buf.cursorX > 0 ? 1 : 0);
    const { html, lines } = bufferHtml(buf, start, end);
    const ms = performance.now() - this.started;
    const secs = ms / 1000;
    const meta: string[] = [];
    if (code !== null && code !== 0) meta.push(`<span class="chat-exit">${esc(t("código {n}", { n: code }))}</span>`);
    if (secs >= 1) meta.push(`<span>${secs < 60 ? secs.toFixed(1) + " s" : Math.round(secs / 60) + " min"}</span>`);
    const failed = code !== null && code !== 0;
    const block = this.block;
    if (block) {
      block.classList.toggle("failed", failed);
      block.classList.toggle("long", lines >= LONG_OUTPUT);
    }
    if (html || meta.length) {
      const row = this.add("out", html, meta.join(""), failed);
      if (this.command) {
        const cmd = this.command, cwd = this.cmdCwd;
        const copy = document.createElement("button");
        copy.type = "button";
        copy.className = "chat-copy";
        copy.textContent = t("Copiar como Markdown");
        copy.title = t("Comando, carpeta, código y salida, listos para pegar en un chat de IA o un issue");
        copy.addEventListener("click", () => {
          const output = row.querySelector(".chat-bubble")?.textContent ?? "";
          void navigator.clipboard?.writeText(recordMarkdown({ command: cmd, cwd, exitCode: code, durationMs: ms, output }, this.home)).then(() => {
            copy.textContent = t("Copiado ✓");
            setTimeout(() => (copy.textContent = t("Copiar como Markdown")), 1500);
          });
        });
        let metaEl = row.querySelector(".chat-meta");
        if (!metaEl) {
          metaEl = document.createElement("div");
          metaEl.className = "chat-meta";
          row.append(metaEl);
        }
        metaEl.append(copy);
      }
    }
    this.block = null;
    this.command = "";
  }

  clear(): void {
    this.liveRow = null;
    this.el.replaceChildren(this.bar);
    this.bar.hidden = true;
    this.block = null;
  }

  private newBlock(): HTMLElement {
    const b = document.createElement("div");
    b.className = "chat-block";
    this.append(b, this.el);
    this.bar.hidden = false;
    return b;
  }

  /** Las burbujas como texto plano (para archivar la pestaña). */
  text(): string {
    return [...this.el.querySelectorAll<HTMLElement>(".chat-msg")]
      .map((m) => (m.classList.contains("me") ? `❯ ${m.textContent ?? ""}` : (m.querySelector(".chat-bubble")?.textContent ?? "")))
      .filter(Boolean)
      .join("\n");
  }

  private addCommand(cmd: string): void {
    const row = document.createElement("div");
    row.className = "chat-msg me";
    const b = document.createElement("button");
    b.type = "button";
    b.className = "chat-bubble";
    b.textContent = cmd;
    b.title = t("Clic: volver a escribir este comando");
    b.addEventListener("click", () => this.onRerun(cmd));
    row.appendChild(b);
    this.append(row, this.block ?? this.el);
  }

  private add(kind: "out", html: string, meta = "", failed = false): HTMLElement {
    const row = document.createElement("div");
    row.className = `chat-msg ${kind}${failed ? " failed" : ""}`;
    row.innerHTML = (html ? `<pre class="chat-bubble">${html}</pre>` : "") + (meta ? `<div class="chat-meta">${meta}</div>` : "");
    this.append(row, this.block ?? this.newBlock());
    return row;
  }

  private append(row: HTMLElement, parent: HTMLElement): void {
    const atBottom = this.el.scrollHeight - this.el.scrollTop - this.el.clientHeight < 40;
    parent.appendChild(row);
    // La barra de filtros es el primer hijo: no se borra.
    while (this.el.childElementCount > MAX_BUBBLES + 1) this.el.children[1]?.remove();
    if (atBottom) this.el.scrollTop = this.el.scrollHeight;
  }
}
