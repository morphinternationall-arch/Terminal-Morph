/** Visor de logs: filtra por nivel y texto, pausa el auto-scroll al subir y marca líneas. */
import { t } from "./i18n";
import { h } from "./sidebar";

export type Level = "error" | "warn" | "info";

/** Nivel de una línea de log, por las palabras que usa. */
export function levelOf(line: string): Level {
  if (/\b(error|err|fatal|panic|exception|critical|crit|failed|failure)\b|\bE\d{4}\b|^E\s|\[E\]/i.test(line)) return "error";
  if (/\b(warn|warning|wrn|deprecated)\b|^W\s|\[W\]/i.test(line)) return "warn";
  return "info";
}

/** Quita colores y demás secuencias de la terminal. */
export const stripAnsi = (s: string) =>
  s.replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, "").replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/\x1b[@-Z\\-_]/g, "").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");

/** Junta trozos de salida en líneas completas (respeta \r de las barras de progreso). */
export class LineSplitter {
  private rest = "";
  push(chunk: string): string[] {
    const text = this.rest + chunk.replace(/\r\n/g, "\n");
    const parts = text.split("\n");
    this.rest = parts.pop() ?? "";
    return parts.map((p) => stripAnsi(p.slice(p.lastIndexOf("\r") + 1)));
  }
}

export interface LogSource {
  title: string;
  subtitle: string;
  /** Empieza a mandar líneas; devuelve con qué parar. */
  start(onLine: (line: string) => void): Promise<() => void> | (() => void);
  /** Abrir lo mismo en una terminal normal (opcional). */
  openInTerminal?: () => void;
}

interface Row { text: string; level: Level; marked: boolean }

const MAX_LINES = 5000;

export class LogViewer {
  readonly el = h("section", { id: "logview", "aria-label": t("Visor de logs") });
  private rows: Row[] = [];
  private filter: "all" | Level | "marked" = "all";
  private query = "";
  private follow = true;
  private stop: (() => void) | null = null;
  private list = h("div", { class: "lv-list mono", role: "log", tabindex: "0" });
  private bar = h("div", { class: "rv-bar" });
  private pending: Row[] = [];
  private flushQueued = false;
  private source: LogSource | null = null;
  private followBtn = h("button", { class: "rv-btn" });

  constructor(parent: HTMLElement, private onHide: () => void) {
    this.el.hidden = true;
    parent.append(this.el);
    this.el.append(this.bar, this.list);
    this.followBtn.addEventListener("click", () => {
      this.follow = true;
      this.list.scrollTop = this.list.scrollHeight;
      this.updateFollow();
    });
    this.el.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        this.hide();
      }
    });
    this.list.addEventListener("scroll", () => {
      const atBottom = this.list.scrollHeight - this.list.scrollTop - this.list.clientHeight < 24;
      if (atBottom !== this.follow) {
        this.follow = atBottom;
        this.updateFollow();
      }
    });
  }

  isVisible(): boolean {
    return !this.el.hidden;
  }

  async open(src: LogSource): Promise<void> {
    this.close();
    this.source = src;
    this.rows = [];
    this.pending = [];
    this.follow = true;
    this.filter = "all";
    this.query = "";
    this.el.hidden = false;
    this.renderBar();
    this.renderList();
    this.list.focus();
    try {
      const stop = await src.start((line) => this.add(line));
      if (this.source === src) this.stop = stop;
      else stop();
    } catch (e) {
      this.add(`ERROR ${String(e)}`);
    }
  }

  hide(): void {
    if (this.el.hidden) return;
    this.close();
    this.el.hidden = true;
    this.onHide();
  }

  private close(): void {
    this.stop?.();
    this.stop = null;
    this.source = null;
  }

  private add(line: string): void {
    const text = stripAnsi(line);
    this.pending.push({ text, level: levelOf(text), marked: false });
    if (!this.flushQueued) {
      this.flushQueued = true;
      requestAnimationFrame(() => this.flush());
    }
  }

  private flush(): void {
    this.flushQueued = false;
    if (!this.pending.length) return;
    const fresh = this.pending;
    this.pending = [];
    this.rows.push(...fresh);
    if (this.rows.length > MAX_LINES) {
      // Las marcadas se quedan aunque sean viejas.
      const drop = this.rows.length - MAX_LINES;
      let dropped = 0;
      this.rows = this.rows.filter((r) => (dropped < drop && !r.marked ? (dropped++, false) : true));
      this.renderList();
    } else {
      const frag = document.createDocumentFragment();
      for (const r of fresh) if (this.visible(r)) frag.append(this.rowEl(r));
      if (frag.childNodes.length) this.list.querySelector(".lv-empty")?.remove();
      this.list.append(frag);
      if (this.follow) this.list.scrollTop = this.list.scrollHeight;
    }
    this.renderCounts();
  }

  private visible(r: Row): boolean {
    if (this.filter === "marked" && !r.marked) return false;
    if (this.filter === "error" && r.level !== "error") return false;
    if (this.filter === "warn" && r.level === "info") return false;
    return !this.query || r.text.toLowerCase().includes(this.query);
  }

  private rowEl(r: Row): HTMLElement {
    const el = h("div", { class: `lv-line ${r.level}${r.marked ? " marked" : ""}`, title: t("Clic: marcar o desmarcar") }, r.text || " ");
    el.addEventListener("click", () => {
      if (window.getSelection()?.toString()) return;
      r.marked = !r.marked;
      el.classList.toggle("marked", r.marked);
      this.renderCounts();
    });
    return el;
  }

  private renderList(): void {
    const frag = document.createDocumentFragment();
    for (const r of this.rows) if (this.visible(r)) frag.append(this.rowEl(r));
    this.list.replaceChildren(frag);
    if (!this.list.childElementCount) this.list.append(h("p", { class: "lv-empty" }, this.rows.length ? t("Ninguna línea coincide.") : t("Esperando líneas…")));
    if (this.follow) this.list.scrollTop = this.list.scrollHeight;
  }

  private counts(): Record<"all" | Level | "marked", number> {
    const c = { all: this.rows.length, error: 0, warn: 0, info: 0, marked: 0 };
    for (const r of this.rows) {
      c[r.level]++;
      if (r.marked) c.marked++;
    }
    c.warn += c.error; // "Avisos" incluye también los errores
    return c;
  }

  private renderCounts(): void {
    const c = this.counts();
    this.bar.querySelectorAll<HTMLElement>("[data-filter]").forEach((b) => {
      const n = b.querySelector(".lv-n");
      if (n) n.textContent = String(c[b.dataset.filter as keyof typeof c]);
    });
  }

  private updateFollow(): void {
    const b = this.followBtn;
    b.classList.toggle("primary", !this.follow);
    b.title = this.follow ? t("Sube para pausar el auto-scroll") : t("Volver al final y seguir");
    b.textContent = this.follow ? t("Siguiendo") : t("⏸ Pausado · ir al final");
  }

  private renderBar(): void {
    const src = this.source;
    const filterBtn = (f: typeof this.filter, label: string) => {
      const b = h("button", { class: "rv-btn lv-filter", "data-filter": f, "aria-pressed": String(this.filter === f) }, label, " ", h("span", { class: "lv-n" }, "0"));
      b.addEventListener("click", () => {
        this.filter = f;
        this.renderBar();
        this.renderList();
      });
      return b;
    };
    const search = h("input", { type: "search", class: "lv-search", placeholder: t("Filtrar texto…"), "aria-label": t("Filtrar texto"), value: this.query });
    search.addEventListener("input", () => {
      this.query = search.value.trim().toLowerCase();
      this.renderList();
    });
    const follow = this.followBtn;
    this.updateFollow();
    const clear = h("button", { class: "rv-btn", title: t("Vaciar el visor (no borra el log original)") }, t("Vaciar"));
    clear.addEventListener("click", () => {
      this.rows = this.rows.filter((r) => r.marked);
      this.renderList();
      this.renderCounts();
    });
    const term = src?.openInTerminal ? h("button", { class: "rv-btn", title: t("Abrir en una pestaña de terminal") }, t("En terminal")) : null;
    term?.addEventListener("click", () => {
      const fn = src?.openInTerminal;
      this.hide();
      fn?.();
    });
    const close = h("button", { class: "rv-btn", title: "Esc" }, t("Cerrar"));
    close.addEventListener("click", () => this.hide());
    this.bar.replaceChildren(
      h("div", { class: "rv-title" }, h("strong", {}, src?.title ?? t("Logs")), h("span", { class: "rv-sub" }, src?.subtitle ?? "")),
      h("div", { class: "lv-filters", role: "group", "aria-label": t("Nivel") },
        filterBtn("all", t("Todo")), filterBtn("error", t("Errores")), filterBtn("warn", t("Avisos")), filterBtn("marked", t("★ Marcadas"))),
      search,
      h("span", { class: "spacer" }),
      ...[follow, clear, term, close].filter((x): x is HTMLButtonElement => !!x),
    );
    this.renderCounts();
    if (document.activeElement === document.body) this.list.focus();
  }
}
