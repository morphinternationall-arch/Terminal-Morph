/** Revisión de los cambios de una sesión de IA: diff, aprobar o rechazar por archivo. */
import { ai, parseDiff, type AgentSession, type Change } from "./agents";

function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, string> = {}, ...children: (Node | string | null | false)[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) el.setAttribute(k, v);
  for (const c of children) if (c) el.append(c);
  return el;
}

export interface ReviewHost {
  openFile(path: string): void;
  onHide(): void;
  /** Avisa que cambió el estado (para el panel lateral). */
  onChange(): void;
}

export class Review {
  readonly el = h("section", { id: "review", "aria-label": "Revisar cambios" });
  private session: AgentSession | null = null;
  private changes: Change[] = [];
  private selected: string | null = null;
  private diffText = "";
  private confirmReject: string | null = null;
  private msg = "";
  private msgError = false;
  private busy = false;

  constructor(parent: HTMLElement, private host: ReviewHost) {
    this.el.hidden = true;
    parent.append(this.el);
    this.el.addEventListener("keydown", (e) => {
      if (e.key === "Escape") this.hide();
    });
  }

  isVisible(): boolean {
    return !this.el.hidden;
  }

  get current(): AgentSession | null {
    return this.session;
  }

  async open(s: AgentSession): Promise<void> {
    if (this.session?.id !== s.id) {
      this.selected = null;
      this.diffText = "";
      this.msg = "";
    }
    this.session = s;
    this.el.hidden = false;
    await this.reload();
    (this.el.querySelector(".rv-file.active, .rv-file") as HTMLElement | null)?.focus();
  }

  hide(): void {
    if (this.el.hidden) return;
    this.el.hidden = true;
    this.host.onHide();
  }

  private get base(): string | undefined {
    return this.session?.worktree?.base;
  }

  async reload(): Promise<void> {
    const s = this.session;
    if (!s) return;
    try {
      this.changes = await ai.changes(s.cwd, this.base);
    } catch (e) {
      this.changes = [];
      this.say(String(e), true);
    }
    if (!this.selected || !this.changes.some((c) => c.path === this.selected)) this.selected = this.changes[0]?.path ?? null;
    await this.loadDiff();
  }

  private async loadDiff(): Promise<void> {
    const s = this.session;
    this.diffText = "";
    if (s && this.selected) {
      try {
        this.diffText = await ai.diff(s.cwd, this.base, this.selected);
      } catch (e) {
        this.diffText = "";
        this.say(String(e), true);
      }
    }
    this.render();
    this.host.onChange();
  }

  private say(text: string, error = false): void {
    this.msg = text;
    this.msgError = error;
  }

  private async run(action: () => Promise<unknown>, ok?: string): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await action();
      if (ok) this.say(ok);
    } catch (e) {
      this.say(String(e), true);
    } finally {
      this.busy = false;
    }
    await this.reload();
  }

  private approve(path: string) {
    const s = this.session!;
    void this.run(() => ai.approve(s.cwd, path));
  }

  private reject(path: string) {
    if (this.confirmReject !== path) {
      this.confirmReject = path;
      this.render();
      return;
    }
    this.confirmReject = null;
    const s = this.session!;
    void this.run(() => ai.reject(s.cwd, this.base, path), `Se descartaron los cambios de ${path}.`);
  }

  private render(): void {
    const s = this.session;
    if (!s) return;
    const approved = this.changes.filter((c) => c.approved).length;
    const pending = this.changes.length - approved;

    // Barra superior
    const title = h("div", { class: "rv-title" },
      h("strong", {}, `Cambios · ${s.name}`),
      h("span", { class: "rv-sub" }, s.worktree ? `copia aislada en ${s.worktree.branch} · sale de ${s.worktree.base}` : s.cwd),
    );
    const refresh = this.button("Actualizar", () => void this.reload());
    const all = this.button(`Aprobar todo (${pending})`, () => {
      const list = this.changes.filter((c) => !c.approved).map((c) => c.path);
      void this.run(async () => {
        for (const p of list) await ai.approve(s.cwd, p);
      });
    });
    all.disabled = pending === 0;
    const close = this.button("Volver a la terminal", () => this.hide());
    const bar = h("div", { class: "rv-bar" }, title, h("div", { class: "spacer" }), refresh, all, close);

    // Lista de archivos
    const list = h("div", { class: "rv-list", role: "listbox", "aria-label": "Archivos cambiados" });
    if (!this.changes.length) list.append(h("p", { class: "rv-empty" }, "Sin cambios por revisar."));
    for (const c of this.changes) {
      const b = h("button", { class: "rv-file" + (c.path === this.selected ? " active" : "") + (c.approved ? " ok" : ""), role: "option", "aria-selected": String(c.path === this.selected), title: c.path },
        h("span", { class: `rv-st st-${c.status}` }, c.approved ? "✓" : c.status),
        h("span", { class: "rv-path" }, c.path),
        h("span", { class: "rv-num" }, h("span", { class: "add" }, `+${c.added}`), " ", h("span", { class: "del" }, `−${c.removed}`)),
      );
      b.addEventListener("click", () => {
        this.selected = c.path;
        this.confirmReject = null;
        void this.loadDiff();
      });
      list.append(b);
    }

    // Guardar y integrar
    const foot = h("div", { class: "rv-foot" });
    const input = h("input", { placeholder: "Mensaje del commit", "aria-label": "Mensaje del commit" });
    const commit = this.button(`Guardar lo aprobado (${approved})`, () => {
      const m = input.value;
      void this.run(async () => {
        const hash = await ai.commit(s.cwd, m);
        this.say(`Commit ${hash} guardado${s.worktree ? ` en ${s.worktree.branch}` : ""}.`);
      });
    }, "primary");
    commit.disabled = approved === 0;
    foot.append(input, commit);
    if (s.worktree) {
      const w = s.worktree;
      const merge = this.button(`Integrar en ${w.base}`, () => void this.run(() => ai.merge(w), `Listo: ${w.branch} quedó integrada en ${w.base}.`));
      merge.title = `Hace merge de ${w.branch} en ${w.base} dentro de ${w.root}`;
      foot.append(merge);
    }
    const msg = h("p", { class: "rv-msg" + (this.msgError ? " error" : ""), role: "status" }, this.msg);
    foot.append(msg);
    const side = h("div", { class: "rv-side" }, list, foot);

    // Diff
    const diff = h("div", { class: "rv-diff" });
    const sel = this.changes.find((c) => c.path === this.selected);
    if (sel) {
      const approve = this.button(sel.approved ? "Aprobado" : "Aprobar", () => this.approve(sel.path), "primary");
      approve.disabled = sel.approved;
      const reject = this.button(this.confirmReject === sel.path ? "¿Seguro? Se pierde este cambio" : "Rechazar", () => this.reject(sel.path), "danger");
      const edit = this.button("Abrir en el editor", () => this.host.openFile(`${s.cwd.replace(/[\\/]+$/, "")}/${sel.path}`));
      diff.append(h("div", { class: "rv-diff-bar" }, h("span", { class: "rv-path mono" }, sel.path), h("div", { class: "spacer" }), edit, reject, approve));
      const body = h("div", { class: "rv-lines mono" });
      const rows = parseDiff(this.diffText);
      if (!rows.some((r) => r.kind !== "meta")) body.append(h("p", { class: "rv-empty" }, sel.status === "D" ? "Archivo borrado." : "Sin diferencias de texto (archivo binario o solo permisos)."));
      for (const r of rows) {
        if (r.kind === "meta") continue;
        if (r.kind === "hunk") {
          body.append(h("div", { class: "rv-line hunk" }, r.text));
          continue;
        }
        body.append(h("div", { class: `rv-line ${r.kind}` },
          h("span", { class: "no" }, r.oldNo !== undefined ? String(r.oldNo) : ""),
          h("span", { class: "no" }, r.newNo !== undefined ? String(r.newNo) : ""),
          h("span", { class: "sign" }, r.kind === "add" ? "+" : r.kind === "del" ? "−" : ""),
          h("span", { class: "txt" }, r.text),
        ));
      }
      diff.append(body);
    }
    this.el.replaceChildren(bar, h("div", { class: "rv-main" }, side, diff));
  }

  private button(label: string, onClick: () => void, kind = ""): HTMLButtonElement {
    const b = h("button", { class: "rv-btn " + kind }, label);
    b.addEventListener("click", onClick);
    return b;
  }
}
