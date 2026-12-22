/**
 * Editor de archivos sobre los paneles. CodeMirror se carga la primera vez que
 * se abre un archivo, así la terminal arranca igual de rápido.
 */
import type { EditorState } from "@codemirror/state";
import { t } from "./i18n";
import type { EditorView } from "@codemirror/view";
import { baseName, tools } from "./tools";
import { dev } from "./devtools";

type CM = typeof import("./editor-cm");

interface OpenFile {
  path: string;
  state: EditorState;
  saved: string;
  confirmClose: boolean;
}

export interface EditorHost {
  /** Avisa que cambió la lista de archivos abiertos o el que se ve. */
  onChange(): void;
  /** El editor se ocultó: devolver el foco a la terminal. */
  onHide(): void;
  /** Formatear con el formateador del proyecto (Prettier, Biome, Ruff…) al guardar. */
  formatOnSave?(): boolean;
  /** Correr el archivo (▶): null si no se sabe cómo. */
  runCommand?(path: string): string | null;
  runFile?(path: string): void;
  /** ¿Se puede depurar el archivo? */
  canDebug?(path: string): boolean;
  debugFile?(path: string): void;
}

export class Editor {
  readonly el = document.createElement("section");
  private bar = document.createElement("div");
  private host_ = document.createElement("div");
  private msg = document.createElement("span");
  private files: OpenFile[] = [];
  private current: OpenFile | null = null;
  private view: EditorView | null = null;
  private cm: CM | null = null;
  /** Línea donde está detenido el programa que se depura. */
  private stop: { path: string; line: number } | null = null;

  constructor(parent: HTMLElement, private host: EditorHost) {
    this.el.id = "editor";
    this.el.hidden = true;
    this.el.setAttribute("aria-label", t("Editor"));
    this.bar.className = "ed-bar";
    this.host_.className = "ed-body";
    this.msg.className = "ed-msg";
    this.el.append(this.bar, this.host_);
    parent.append(this.el);
  }

  get openFiles(): readonly { path: string; dirty: boolean }[] {
    return this.files.map((f) => ({ path: f.path, dirty: this.isDirty(f) }));
  }

  isVisible(): boolean {
    return !this.el.hidden;
  }

  /** Vuelve a dibujar la barra (por ejemplo, al cambiar de idioma). */
  refresh(): void {
    if (this.files.length) this.renderBar();
  }

  hasFocus(): boolean {
    return this.isVisible() && this.el.contains(document.activeElement);
  }

  /** Abre un archivo; con `line` (y `col`) pone el cursor ahí, p. ej. desde un error de la terminal. */
  async open(path: string, line?: number, col?: number): Promise<void> {
    let f = this.files.find((x) => x.path === path);
    if (!f) {
      let text: string;
      try {
        text = await tools.readFile(path);
      } catch (e) {
        this.show();
        this.flash(t("No se pudo abrir {name}: {e}", { name: baseName(path), e: String(e) }), true);
        return;
      }
      const cm = await this.loadCm();
      f = { path, state: await cm.createState(text, path, () => this.renderBar()), saved: text, confirmClose: false };
      this.files.push(f);
    }
    this.select(f);
    this.show();
    if (line && this.view) this.cm!.gotoLine(this.view, line, col);
  }

  /** Agrega un panel debajo del texto (el depurador). */
  addPanel(el: HTMLElement): void {
    this.el.append(el);
  }

  /** Abre el archivo donde se detuvo el programa y marca la línea. */
  async showStop(path: string, line: number): Promise<void> {
    const focus = document.activeElement;
    this.stop = { path, line };
    await this.open(path, line);
    // El paso pudo pedirse desde el panel: no se le quita el foco.
    if (focus instanceof HTMLElement && focus.closest("#debug") && focus.isConnected) focus.focus();
  }

  clearStop(): void {
    this.stop = null;
    if (this.view) this.cm!.markStopped(this.view, null);
  }

  /** ▶ Depurar: guarda y arranca el archivo visible. */
  async debugCurrent(): Promise<void> {
    const f = this.current;
    if (!f || !this.host.canDebug?.(f.path)) return;
    if (this.isDirty(f)) await this.save();
    this.host.debugFile?.(f.path);
  }

  show(): void {
    this.el.hidden = false;
    this.renderBar();
    this.view?.focus();
  }

  hide(): void {
    if (this.el.hidden) return;
    this.stash();
    this.el.hidden = true;
    this.host.onHide();
  }

  async save(): Promise<void> {
    const f = this.current;
    if (!f || !this.view) return;
    let text = this.view.state.doc.toString();
    let note = t("Guardado");
    let fmtError = "";
    if (this.host.formatOnSave?.()) {
      try {
        const out = await dev.formatText(f.path, text);
        // Si se escribió mientras se formateaba, no se pisa lo nuevo.
        if (out !== null && this.current === f && this.view.state.doc.toString() === text) {
          if (out !== text) {
            this.replaceAll(out);
            note = t("Formateado y guardado");
          }
          text = out;
        }
      } catch (e) {
        fmtError = t("Guardado sin formatear: {e}", { e: String(e) });
      }
    }
    try {
      await tools.writeFile(f.path, text);
      f.saved = text;
      this.flash(fmtError || note, !!fmtError);
    } catch (e) {
      this.flash(String(e), true);
    }
    this.renderBar();
  }

  /** Cambia todo el texto conservando la posición del cursor (más o menos). */
  private replaceAll(text: string): void {
    const v = this.view!;
    const head = v.state.selection.main.head;
    const line = v.state.doc.lineAt(head);
    const col = head - line.from;
    v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text } });
    const doc = v.state.doc;
    const l = doc.line(Math.min(line.number, doc.lines));
    v.dispatch({ selection: { anchor: Math.min(l.from + col, l.to) } });
  }

  /** Cierra el archivo visible; si tiene cambios, pide confirmar con un segundo intento. */
  closeCurrent(): void {
    if (this.current) this.close(this.current);
  }

  private close(f: OpenFile): void {
    if (f === this.current) this.stash();
    if (this.isDirty(f) && !f.confirmClose) {
      f.confirmClose = true;
      this.flash(t("{name} tiene cambios sin guardar. Ciérralo otra vez para descartarlos.", { name: baseName(f.path) }), true);
      this.renderBar();
      return;
    }
    const i = this.files.indexOf(f);
    this.files.splice(i, 1);
    if (f === this.current) {
      this.current = null;
      const next = this.files[Math.min(i, this.files.length - 1)];
      if (next) this.select(next);
      else {
        this.view?.destroy();
        this.view = null;
        this.hide();
      }
    }
    this.renderBar();
  }

  private isDirty(f: OpenFile): boolean {
    const doc = f === this.current && this.view ? this.view.state.doc : f.state.doc;
    return doc.length !== f.saved.length || doc.toString() !== f.saved;
  }

  private stash(): void {
    if (this.current && this.view) this.current.state = this.view.state;
  }

  private select(f: OpenFile): void {
    this.stash();
    this.current = f;
    if (!this.view) {
      this.view = this.cm!.createView(f.state, this.host_);
    } else {
      this.view.setState(f.state);
    }
    this.cm!.markStopped(this.view, this.stop?.path === f.path ? this.stop.line : null);
    this.renderBar();
  }

  private async loadCm(): Promise<CM> {
    this.cm ??= await import("./editor-cm");
    return this.cm;
  }

  private flashTimer = 0;
  private flash(text: string, error = false): void {
    this.msg.textContent = text;
    this.msg.classList.toggle("error", error);
    clearTimeout(this.flashTimer);
    this.flashTimer = window.setTimeout(() => (this.msg.textContent = ""), error ? 6000 : 1800);
  }

  private renderBar(): void {
    const tabs = this.files.map((f) => {
      const b = document.createElement("button");
      b.className = "ed-tab" + (f === this.current ? " active" : "");
      b.title = f.path;
      const name = document.createElement("span");
      name.textContent = baseName(f.path);
      const x = document.createElement("span");
      x.className = "ed-x";
      x.setAttribute("role", "button");
      const dirty = this.isDirty(f);
      if (!dirty) f.confirmClose = false;
      x.textContent = f.confirmClose ? t("¿descartar?") : dirty ? "●" : "×";
      x.setAttribute("aria-label", t("Cerrar {name}", { name: baseName(f.path) }));
      x.addEventListener("click", (e) => {
        e.stopPropagation();
        this.close(f);
      });
      b.append(name, x);
      b.addEventListener("click", () => {
        this.select(f);
        this.view?.focus();
      });
      return b;
    });
    const save = document.createElement("button");
    save.className = "ed-btn";
    save.textContent = t("Guardar");
    save.title = t("Guardar (⌘S)");
    save.disabled = !this.current || !this.isDirty(this.current);
    save.addEventListener("click", () => void this.save());
    const runCmd = this.current ? this.host.runCommand?.(this.current.path) : null;
    let run: HTMLButtonElement | null = null;
    if (runCmd && this.current) {
      const path = this.current.path;
      run = document.createElement("button");
      run.className = "ed-btn";
      run.textContent = "▶ " + t("Correr");
      run.title = t("Guardar y correr en una pestaña nueva: {cmd}", { cmd: runCmd });
      run.addEventListener("click", async () => {
        if (this.current && this.isDirty(this.current)) await this.save();
        this.host.runFile?.(path);
      });
    }
    let debug: HTMLButtonElement | null = null;
    if (this.current && this.host.canDebug?.(this.current.path)) {
      debug = document.createElement("button");
      debug.className = "ed-btn";
      debug.textContent = "◉ " + t("Depurar");
      debug.title = t("Guardar y correr paso a paso (F5). Clic a la izquierda de un número de línea (o F9) pone un punto de pausa.");
      debug.addEventListener("click", () => void this.debugCurrent());
    }
    const back = document.createElement("button");
    back.className = "ed-btn";
    back.textContent = t("Volver a la terminal");
    back.title = "Esc";
    back.addEventListener("click", () => this.hide());
    const spacer = document.createElement("div");
    spacer.className = "spacer";
    this.bar.replaceChildren(...tabs, spacer, this.msg, ...(run ? [run] : []), ...(debug ? [debug] : []), save, back);
    this.host.onChange();
  }
}
