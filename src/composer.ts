import { t } from "./i18n";

/** Recorre comandos anteriores con ↑ y ↓, como el historial del shell. */
export class HistoryNav {
  private pos = -1;
  private draft = "";
  private list: string[] = [];

  constructor(private source: () => readonly string[]) {}

  /** Vuelve al final (después de enviar o al editar). */
  reset(): void {
    this.pos = -1;
    this.draft = "";
  }

  /** Comando anterior, o null si ya no hay. */
  up(current: string): string | null {
    if (this.pos === -1) {
      this.list = uniqueRecent(this.source());
      this.draft = current;
    }
    if (this.pos + 1 >= this.list.length) return null;
    this.pos++;
    return this.list[this.pos];
  }

  /** Comando siguiente; al pasar el más nuevo devuelve lo que se estaba escribiendo. */
  down(): string | null {
    if (this.pos === -1) return null;
    this.pos--;
    return this.pos === -1 ? this.draft : this.list[this.pos];
  }
}

/** Del más nuevo al más viejo, sin repetidos ni vacíos. */
export function uniqueRecent(cmds: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (let i = cmds.length - 1; i >= 0; i--) {
    const c = cmds[i].trim();
    if (!c || seen.has(c)) continue;
    seen.add(c);
    out.push(c);
  }
  return out;
}

/** Lo que manda al shell una tecla con Ctrl (o null si el campo la maneja). */
export function controlSequence(key: string): string | null {
  switch (key.toLowerCase()) {
    case "c":
      return "\x03";
    case "d":
      return "\x04";
    case "z":
      return "\x1a";
    case "\\":
      return "\x1c";
    default:
      return null;
  }
}

export interface ComposerHost {
  /** Escribe en el shell. */
  write(data: string): void;
  /** Teclas que borran la línea del shell de este panel. */
  clearLine(): string;
  /** ¿Hay un comando corriendo? */
  running(): boolean;
  /** Pasa a escribir directo en la terminal (Tab, Ctrl+R). */
  handoff(text: string, key: string): void;
  /** Carpeta actual para mostrarla junto al campo. */
  cwdLabel(): string;
}

const isMac = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform);

/**
 * Campo de texto de la vista de chat. Envía cada línea al shell con Enter,
 * ↑ y ↓ recorren los comandos anteriores y las flechas nunca llegan a la terminal
 * como letras.
 */
export class Composer {
  readonly el = document.createElement("div");
  readonly input = document.createElement("textarea");
  private label = document.createElement("span");
  private hint = document.createElement("span");
  private nav: HistoryNav;

  constructor(private host: ComposerHost, history: () => readonly string[]) {
    this.nav = new HistoryNav(history);
    this.el.className = "composer";
    const top = document.createElement("div");
    top.className = "composer-top";
    this.label.className = "composer-cwd";
    this.hint.className = "composer-hint";
    top.append(this.label, this.hint);
    this.input.className = "composer-input";
    this.input.rows = 1;
    this.input.spellcheck = false;
    this.input.autocomplete = "off";
    this.input.setAttribute("autocapitalize", "off");
    this.input.setAttribute("autocorrect", "off");
    this.el.append(top, this.input);
    this.input.addEventListener("keydown", (e) => this.onKey(e));
    this.input.addEventListener("input", () => this.nav.reset());
    this.el.addEventListener("mousedown", (e) => {
      if (e.target !== this.input) {
        e.preventDefault();
        this.focus();
      }
    });
    this.refresh();
  }

  focus(): void {
    this.input.focus();
  }

  /** Pone texto en el campo (sin enviarlo). */
  set(text: string): void {
    this.input.value = text;
    this.nav.reset();
    this.focus();
    this.input.setSelectionRange(text.length, text.length);
  }

  /** Oculta lo escrito (cuando el programa pide una contraseña). */
  setSecret(on: boolean): void {
    this.input.classList.toggle("secret", on);
    if (on) this.hint.textContent = t("Contraseña: no se muestra");
    else this.refresh();
  }

  /** Actualiza la carpeta y el texto de ayuda. */
  refresh(): void {
    const running = this.host.running();
    this.label.textContent = this.host.cwdLabel();
    if (this.input.classList.contains("secret")) return;
    const send = isMac ? "↵" : "Enter";
    this.hint.textContent = running
      ? t("{enter} envía al proceso · Ctrl+C lo detiene", { enter: send })
      : t("{enter} ejecuta · ⇧{enter} nueva línea · ↑↓ historial · Tab completa", { enter: send });
    this.input.placeholder = running ? t("Escribe para responder al proceso…") : t("Escribe un comando…");
  }

  private onKey(e: KeyboardEvent): void {
    if (e.isComposing) return;
    const ta = this.input;
    const running = this.host.running();
    if (e.ctrlKey && !e.metaKey && !e.altKey) {
      // En Windows, Ctrl+C con texto seleccionado copia.
      if (e.key.toLowerCase() === "c" && !isMac && ta.selectionStart !== ta.selectionEnd) return;
      if (e.key.toLowerCase() === "u") {
        e.preventDefault();
        this.clearField();
        return;
      }
      if (e.key.toLowerCase() === "r" && !running) {
        e.preventDefault();
        this.handoff("\x12");
        return;
      }
      const seq = controlSequence(e.key);
      if (seq === "\x1a" && !running) return; // Ctrl+Z sin nada corriendo: deshacer en el campo (Windows)
      if (seq) {
        e.preventDefault();
        if (running) this.host.write(seq);
        else if (seq === "\x03") this.clearField();
        else if (seq === "\x04" && !ta.value) this.host.write(seq);
        return;
      }
    }
    if (e.metaKey || e.altKey) return;
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      this.submit();
    } else if (e.key === "Tab" && !e.shiftKey) {
      e.preventDefault();
      if (!running) this.handoff("\t");
    } else if (e.key === "ArrowUp") {
      if (ta.value.slice(0, ta.selectionStart).includes("\n")) return;
      e.preventDefault();
      const prev = this.nav.up(ta.value);
      if (prev !== null) this.show(prev);
    } else if (e.key === "ArrowDown") {
      if (ta.value.slice(ta.selectionEnd).includes("\n")) return;
      e.preventDefault();
      const next = this.nav.down();
      if (next !== null) this.show(next);
    }
  }

  private show(text: string): void {
    this.input.value = text;
    this.input.setSelectionRange(text.length, text.length);
  }

  private clearField(): void {
    this.input.value = "";
    this.nav.reset();
  }

  private handoff(key: string): void {
    const text = this.input.value.replace(/\n/g, " ");
    this.clearField();
    this.host.handoff(text, key);
  }

  private submit(): void {
    const text = this.input.value;
    const running = this.host.running();
    const secret = this.input.classList.contains("secret");
    this.clearField();
    if (secret) this.setSecret(false);
    if (running) {
      this.host.write(text.replace(/\n/g, "\r") + "\r");
      return;
    }
    if (!text.trim()) return;
    // Primero se borra lo que hubiera en la línea del shell.
    this.host.write(this.host.clearLine() + text.replace(/\n/g, "\r") + "\r");
  }
}
