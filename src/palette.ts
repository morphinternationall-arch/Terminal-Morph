/**
 * Paleta de comandos (⌘K): busca pestañas, proyectos, SSH, Docker, temas,
 * snippets, espacios de trabajo y el historial de comandos.
 */
import { t } from "./i18n";
import { h } from "./sidebar";

export interface PaletteItem {
  id: string;
  /** Grupo que se muestra a la derecha (Pestaña, Proyecto, SSH…). */
  category: string;
  title: string;
  subtitle?: string;
  /** Texto extra para buscar (no se muestra). */
  keywords?: string;
  /** Etiquetas para los filtros (history, error, here, snippet…). */
  tags?: string[];
  /** Campos que se piden antes de ejecutar ({{campo}} o {{campo:valor}}). */
  params?: { name: string; value: string }[];
  /** Más arriba cuanto más alto (contexto actual, uso reciente…). */
  boost?: number;
  /** Atajo que se muestra. */
  shortcut?: string;
  run(values: Record<string, string>, how: { alt: boolean; shift: boolean }): void | Promise<void>;
  /** Botón ✎ (editar) y × (borrar) en la fila. */
  edit?(): void;
  remove?(): void;
}

export interface PaletteChip {
  id: string;
  label: string;
  /** Etiqueta que deben tener los resultados cuando el chip está activo. */
  tag: string;
}

export interface PaletteForm {
  title: string;
  fields: { name: string; label: string; value?: string; placeholder?: string; multiline?: boolean }[];
  submit: string;
  onSubmit(values: Record<string, string>): void | Promise<void>;
  extra?: { label: string; danger?: boolean; run(): void };
  hint?: string;
}

/** Campos {{nombre}} o {{nombre:valor}} de un snippet, sin repetir. */
export function snippetParams(cmd: string): { name: string; value: string }[] {
  const out: { name: string; value: string }[] = [];
  for (const m of cmd.matchAll(/\{\{\s*([\w\- .áéíóúñÁÉÍÓÚÑ]+?)\s*(?::([^}]*))?\}\}/g)) {
    const name = m[1].trim();
    if (!out.some((p) => p.name === name)) out.push({ name, value: (m[2] ?? "").trim() });
  }
  return out;
}

/** Cambia cada {{campo}} por su valor. */
export function fillSnippet(cmd: string, values: Record<string, string>): string {
  return cmd.replace(/\{\{\s*([\w\- .áéíóúñÁÉÍÓÚÑ]+?)\s*(?::([^}]*))?\}\}/g, (_m, name: string, def?: string) => values[name.trim()] ?? (def ?? "").trim());
}

const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

/**
 * Puntaje de búsqueda: cada palabra debe aparecer (o sus letras en orden).
 * Un texto que empieza con la palabra o la contiene seguida vale más.
 * Devuelve -1 si no coincide.
 */
export function score(query: string, item: Pick<PaletteItem, "title" | "subtitle" | "keywords" | "category" | "boost">): number {
  const words = norm(query).split(/\s+/).filter(Boolean);
  const title = norm(item.title);
  const hay = `${title} ${norm(item.subtitle ?? "")} ${norm(item.keywords ?? "")} ${norm(item.category)}`;
  let total = item.boost ?? 0;
  for (const w of words) {
    const iTitle = title.indexOf(w);
    const iHay = hay.indexOf(w);
    if (iTitle === 0) total += 12;
    else if (iTitle > 0) total += /[\s/._-]/.test(title[iTitle - 1]) ? 9 : 7;
    else if (iHay >= 0) total += 4;
    else {
      // letras en orden (p. ej. "gco" → "git checkout")
      let k = 0;
      for (const ch of title) if (ch === w[k]) k++;
      if (k < w.length) return -1;
      total += 1;
    }
  }
  return total;
}

const MAX_RESULTS = 60;

export class Palette {
  readonly el = h("div", { id: "palette", role: "dialog", "aria-modal": "true", "aria-label": t("Paleta de comandos") });
  private box = h("div", { class: "pl-box" });
  private input = h("input", { class: "pl-input", placeholder: t("Busca pestañas, proyectos, comandos, snippets…"), "aria-label": t("Buscar"), autocomplete: "off", spellcheck: "false" });
  private chipsEl = h("div", { class: "pl-chips" });
  private list = h("div", { class: "pl-list", role: "listbox" });
  private foot = h("div", { class: "pl-foot" });
  private items: PaletteItem[] = [];
  private shown: PaletteItem[] = [];
  private sel = 0;
  private chips: PaletteChip[] = [];
  private activeChips = new Set<string>();
  private provider: () => PaletteItem[] = () => [];
  private lastFocus: HTMLElement | null = null;

  constructor() {
    this.el.hidden = true;
    this.box.append(this.input, this.chipsEl, this.list, this.foot);
    this.el.append(this.box);
    document.body.append(this.el);
    this.el.addEventListener("mousedown", (e) => {
      if (e.target === this.el) this.close();
    });
    this.input.addEventListener("input", () => {
      this.sel = 0;
      this.renderList();
    });
    this.el.addEventListener("keydown", (e) => this.onKey(e), true);
  }

  isOpen(): boolean {
    return !this.el.hidden;
  }

  open(provider: () => PaletteItem[], opts: { chips?: PaletteChip[]; active?: string[]; query?: string } = {}): void {
    this.provider = provider;
    this.items = provider();
    this.chips = opts.chips ?? [];
    this.activeChips = new Set(opts.active ?? []);
    this.sel = 0;
    if (!this.isOpen()) this.lastFocus = document.activeElement as HTMLElement | null;
    this.el.hidden = false;
    this.showSearch(opts.query ?? "");
  }

  close(): void {
    if (this.el.hidden) return;
    this.el.hidden = true;
    this.lastFocus?.focus();
  }

  /** Vuelve a pedir la lista (después de borrar o guardar algo). */
  refresh(): void {
    this.items = this.provider();
    this.renderList();
  }

  /** Muestra un formulario dentro de la paleta. */
  form(f: PaletteForm): void {
    this.el.hidden = false;
    const inputs: (HTMLInputElement | HTMLTextAreaElement)[] = [];
    const form = h("form", { class: "pl-form" }, h("div", { class: "pl-form-title" }, f.title));
    for (const fl of f.fields) {
      const el = fl.multiline
        ? h("textarea", { rows: "3", placeholder: fl.placeholder ?? "", "aria-label": fl.label, spellcheck: "false" })
        : h("input", { placeholder: fl.placeholder ?? "", "aria-label": fl.label, autocomplete: "off", spellcheck: "false" });
      el.value = fl.value ?? "";
      el.name = fl.name;
      inputs.push(el);
      form.append(h("label", { class: "pl-field" }, h("span", {}, fl.label), el));
    }
    if (f.hint) form.append(h("p", { class: "pl-hint" }, f.hint));
    const submit = h("button", { class: "rv-btn primary", type: "submit" }, f.submit);
    const back = h("button", { class: "rv-btn", type: "button" }, t("Volver"));
    back.addEventListener("click", () => this.showSearch(this.input.value));
    const btns = h("div", { class: "pl-form-btns" }, submit, back);
    if (f.extra) {
      const x = h("button", { class: "rv-btn" + (f.extra.danger ? " danger" : ""), type: "button" }, f.extra.label);
      x.addEventListener("click", () => f.extra!.run());
      btns.prepend(x);
    }
    form.append(btns);
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const values = Object.fromEntries(inputs.map((i) => [i.name, i.value]));
      await f.onSubmit(values);
    });
    // Enter en un campo de una línea envía; ⌘Enter también desde un área de texto.
    form.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        form.requestSubmit();
      }
    });
    this.box.replaceChildren(form);
    inputs[0]?.focus();
    inputs[0]?.select?.();
  }

  private showSearch(query: string): void {
    this.box.replaceChildren(this.input, this.chipsEl, this.list, this.foot);
    this.input.value = query;
    this.renderChips();
    this.renderList();
    this.input.focus();
    this.input.select();
  }

  private renderChips(): void {
    this.chipsEl.replaceChildren(...this.chips.map((c) => {
      const b = h("button", { class: "pl-chip", type: "button", "aria-pressed": String(this.activeChips.has(c.id)) }, c.label);
      b.addEventListener("click", () => {
        if (this.activeChips.has(c.id)) this.activeChips.delete(c.id);
        else this.activeChips.add(c.id);
        this.sel = 0;
        this.renderChips();
        this.renderList();
        this.input.focus();
      });
      return b;
    }));
    this.chipsEl.hidden = !this.chips.length;
  }

  private filtered(): PaletteItem[] {
    const q = this.input.value.trim();
    const needed = this.chips.filter((c) => this.activeChips.has(c.id)).map((c) => c.tag);
    const pool = this.items.filter((i) => needed.every((tag) => i.tags?.includes(tag)));
    if (!q) return pool.slice().sort((a, b) => (b.boost ?? 0) - (a.boost ?? 0)).slice(0, MAX_RESULTS);
    return pool
      .map((i) => ({ i, s: score(q, i) }))
      .filter((x) => x.s >= 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, MAX_RESULTS)
      .map((x) => x.i);
  }

  private renderList(): void {
    this.shown = this.filtered();
    this.sel = Math.min(this.sel, Math.max(0, this.shown.length - 1));
    const frag = document.createDocumentFragment();
    this.shown.forEach((it, i) => {
      const row = h("div", { class: "pl-item" + (i === this.sel ? " sel" : ""), role: "option", "aria-selected": String(i === this.sel) },
        h("span", { class: "pl-text" }, h("span", { class: "pl-title" }, it.title), it.subtitle ? h("span", { class: "pl-sub" }, it.subtitle) : null),
        it.shortcut ? h("kbd", { class: "pl-kbd" }, it.shortcut) : null,
        h("span", { class: "pl-cat" }, it.category));
      if (it.edit) {
        const e = h("span", { class: "pl-act", role: "button", title: t("Editar") }, "✎");
        e.addEventListener("click", (ev) => {
          ev.stopPropagation();
          it.edit!();
        });
        row.append(e);
      }
      if (it.remove) {
        const x = h("span", { class: "pl-act", role: "button", title: t("Borrar") }, "×");
        x.addEventListener("click", (ev) => {
          ev.stopPropagation();
          it.remove!();
          this.refresh();
        });
        row.append(x);
      }
      row.addEventListener("mousemove", () => {
        if (this.sel !== i) {
          this.sel = i;
          this.highlight();
        }
      });
      row.addEventListener("click", (ev) => void this.choose(it, { alt: ev.altKey, shift: ev.shiftKey }));
      frag.append(row);
    });
    this.list.replaceChildren(frag);
    if (!this.shown.length) this.list.append(h("p", { class: "pl-empty" }, t("Nada coincide.")));
    this.renderFoot();
  }

  private renderFoot(): void {
    const it = this.shown[this.sel];
    const hist = it?.tags?.includes("history");
    this.foot.textContent = hist
      ? t("↵ volver a correr · ⌥↵ escribir sin correr · ⇧↵ copiar comando y salida en Markdown")
      : t("↑↓ elegir · ↵ abrir · Esc cerrar");
  }

  private highlight(): void {
    this.list.querySelectorAll(".pl-item").forEach((el, i) => {
      el.classList.toggle("sel", i === this.sel);
      el.setAttribute("aria-selected", String(i === this.sel));
    });
    (this.list.children[this.sel] as HTMLElement | undefined)?.scrollIntoView({ block: "nearest" });
    this.renderFoot();
  }

  private async choose(it: PaletteItem, how: { alt: boolean; shift: boolean }): Promise<void> {
    if (it.params?.length) {
      this.form({
        title: it.title,
        fields: it.params.map((p) => ({ name: p.name, label: p.name, value: p.value })),
        submit: t("Ejecutar"),
        hint: it.subtitle,
        onSubmit: async (values) => {
          this.close();
          await it.run(values, how);
        },
      });
      return;
    }
    this.close();
    await it.run({}, how);
  }

  private onKey(e: KeyboardEvent): void {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (this.box.contains(this.input)) this.close();
      else this.showSearch(this.input.value);
      return;
    }
    if (!this.box.contains(this.input) || document.activeElement !== this.input) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const n = this.shown.length;
      if (n) this.sel = (this.sel + (e.key === "ArrowDown" ? 1 : -1) + n) % n;
      this.highlight();
    } else if (e.key === "Enter") {
      e.preventDefault();
      const it = this.shown[this.sel];
      if (it) void this.choose(it, { alt: e.altKey, shift: e.shiftKey });
    }
    e.stopPropagation();
  }
}
