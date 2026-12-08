/** Modo IA del panel lateral: sesiones, configuración, instrucciones guardadas y agentes. */
import { AGENT_NAMES, ai, newId, store, type AgentId, type AgentSession, type PermMode, type SavedPrompt } from "./agents";
import { h } from "./sidebar";
import { baseName } from "./tools";

export type SessionStatus = "trabajando" | "en espera" | "cerrada";

export interface NewSessionDraft {
  name: string;
  agent: AgentId;
  command?: string;
  dir: string;
  worktree: boolean;
  perm: PermMode;
  prompt: string;
}

export interface AiHost {
  sessions(): { session: AgentSession; status: SessionStatus; active: boolean }[];
  startSession(d: NewSessionDraft): Promise<void>;
  openSession(id: string): void;
  reviewSession(id: string): void;
  closeSession(id: string, removeWorktree: boolean): Promise<void>;
  /** Escribe texto en la sesión (o terminal) activa, sin Enter. */
  sendText(text: string): void;
  /** Carpetas sugeridas: la actual y los proyectos. */
  folders(): { label: string; path: string }[];
  pickFolder(): Promise<string | null>;
}

export class AiPanel {
  private agents: { id: string; path: string | null }[] = [];
  private creating = false;
  private draft: NewSessionDraft = { name: "", agent: "claude", dir: "", worktree: true, perm: "ask", prompt: "" };
  private prompts: SavedPrompt[] = store.prompts();
  private editingPrompt: string | null = null;
  private confirmClose: string | null = null;
  private error = "";
  private changeCounts = new Map<string, number>();

  constructor(private host: AiHost, private rerender: () => void) {
    void ai.detect().then((a) => {
      this.agents = a;
      if (!this.installed("claude") && this.installed("codex")) this.draft.agent = "codex";
      this.rerender();
    }).catch(() => {});
  }

  private installed(id: string): boolean {
    return !!this.agents.find((a) => a.id === id)?.path;
  }

  /** Actualiza estados y contadores sin redibujar (para no perder lo que se escribe). */
  updateLive(root: HTMLElement, counts?: Map<string, number>): void {
    if (counts) this.changeCounts = counts;
    for (const { session, status, active } of this.host.sessions()) {
      const row = root.querySelector<HTMLElement>(`[data-session="${session.id}"]`);
      if (!row) continue;
      row.classList.toggle("active", active);
      const dot = row.querySelector(".ai-dot");
      dot?.setAttribute("data-status", status);
      const sub = row.querySelector(".ai-sub");
      if (sub) sub.textContent = `${AGENT_NAMES[session.agent]} · ${status}`;
    }
    root.querySelectorAll<HTMLElement>("[data-changes]").forEach((b) => {
      const n = this.changeCounts.get(b.dataset.changes!);
      b.textContent = n === undefined ? "Revisar cambios" : n === 0 ? "Revisar cambios (ninguno)" : `Revisar cambios (${n})`;
    });
  }

  render(): HTMLElement[] {
    const list = this.host.sessions();
    const out: HTMLElement[] = [this.sessionsSection(list)];
    const active = list.find((x) => x.active);
    if (active) out.push(this.configSection(active.session));
    out.push(this.promptsSection(), this.agentsSection());
    return out;
  }

  private section(title: string, ...children: (Node | null)[]): HTMLElement {
    return h("section", { class: "sb-section" }, h("h3", {}, title), ...children);
  }

  private sessionsSection(list: ReturnType<AiHost["sessions"]>): HTMLElement {
    const box = h("div", { class: "sb-list" });
    for (const { session: s, status, active } of list) {
      const row = h("button", { class: "sb-row ai-session" + (active ? " active" : ""), "data-session": s.id, title: `${s.cwd}${s.worktree ? `\nRama ${s.worktree.branch}` : ""}` },
        h("span", { class: "ai-dot", "data-status": status, "aria-hidden": "true" }),
        h("span", { class: "ai-text" }, h("span", { class: "sb-name" }, s.name), h("span", { class: "ai-sub" }, `${AGENT_NAMES[s.agent]} · ${status}`)),
      );
      row.addEventListener("click", () => this.host.openSession(s.id));
      box.append(row);
    }
    if (!list.length && !this.creating) box.append(h("p", { class: "sb-muted" }, "Cada sesión es una pestaña con su agente. Con copia aislada, varias sesiones trabajan el mismo repo sin pisarse."));
    if (this.creating) box.append(this.newSessionForm());
    else {
      const add = h("button", { class: "sb-add" }, "+ Nueva sesión");
      add.addEventListener("click", () => {
        this.creating = true;
        this.error = "";
        const folders = this.host.folders();
        if (!this.draft.dir && folders[0]) this.draft.dir = folders[0].path;
        this.rerender();
        (document.querySelector(".ai-form input") as HTMLInputElement | null)?.focus();
      });
      box.append(add);
    }
    return this.section("Sesiones", box);
  }

  private newSessionForm(): HTMLElement {
    const d = this.draft;
    const name = h("input", { placeholder: "Ej. Refactor de reintentos", "aria-label": "Nombre de la sesión" });
    name.value = d.name;
    name.addEventListener("input", () => (d.name = name.value));

    const agent = h("select", { "aria-label": "Agente" });
    for (const id of ["claude", "codex", "otro"] as AgentId[]) {
      const label = id === "otro" ? AGENT_NAMES[id] : `${AGENT_NAMES[id]}${this.agents.length && !this.installed(id) ? " (no encontrado)" : ""}`;
      const o = h("option", { value: id }, label);
      if (id === d.agent) o.selected = true;
      agent.append(o);
    }
    agent.addEventListener("change", () => {
      d.agent = agent.value as AgentId;
      this.rerender();
    });
    const command = d.agent === "otro" ? h("input", { placeholder: "Ej. aider --model sonnet", "aria-label": "Comando" }) : null;
    if (command) {
      command.value = d.command ?? "";
      command.addEventListener("input", () => (d.command = command.value));
    }

    const folder = h("select", { "aria-label": "Carpeta" });
    const folders = this.host.folders();
    if (d.dir && !folders.some((f) => f.path === d.dir)) folders.unshift({ label: baseName(d.dir), path: d.dir });
    for (const f of folders) {
      const o = h("option", { value: f.path, title: f.path }, f.label);
      if (f.path === d.dir) o.selected = true;
      folder.append(o);
    }
    folder.append(h("option", { value: "__pick" }, "Elegir otra carpeta…"));
    folder.addEventListener("change", async () => {
      if (folder.value === "__pick") {
        const p = await this.host.pickFolder();
        if (p) d.dir = p;
        this.rerender();
      } else d.dir = folder.value;
    });

    const wt = h("input", { type: "checkbox" });
    wt.checked = d.worktree;
    wt.addEventListener("change", () => (d.worktree = wt.checked));

    const perm = h("div", { class: "ai-seg", role: "radiogroup", "aria-label": "Permisos" });
    for (const [v, label, tip] of [
      ["ask", "Preguntar", "El agente te pide permiso antes de editar archivos o correr comandos."],
      ["auto", "Automático", "Edita archivos de la carpeta sin preguntar. Tú revisas el diff al final."],
    ] as const) {
      const b = h("button", { type: "button", role: "radio", "aria-checked": String(d.perm === v), title: tip }, label);
      b.addEventListener("click", () => {
        d.perm = v;
        this.rerender();
      });
      perm.append(b);
    }

    const prompt = h("textarea", { rows: "3", placeholder: "Qué quieres que haga (opcional)", "aria-label": "Instrucción inicial" });
    prompt.value = d.prompt;
    prompt.addEventListener("input", () => (d.prompt = prompt.value));

    const create = h("button", { class: "sb-btn primary", type: "submit" }, "Crear sesión");
    const cancel = h("button", { class: "sb-btn", type: "button" }, "Cancelar");
    cancel.addEventListener("click", () => {
      this.creating = false;
      this.rerender();
    });
    const field = (label: string, ...el: (Node | null)[]) => h("label", { class: "ai-field" }, h("span", {}, label), ...el);
    const form = h("form", { class: "ai-form" },
      field("Nombre", name),
      field("Agente", agent),
      command ? field("Comando", command) : null,
      field("Carpeta", folder),
      h("label", { class: "ai-check" }, wt, h("span", {}, "Copia aislada (worktree)", h("small", {}, "Trabaja en una rama aparte para no pisar otras sesiones. La carpeta debe ser un repo de git."))),
      field("Permisos", perm),
      field("Instrucción inicial", prompt),
      this.error ? h("p", { class: "sb-muted error" }, this.error) : null,
      h("div", { class: "sb-pass-btns" }, create, cancel),
    );
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!d.dir) {
        this.error = "Elige una carpeta.";
        this.rerender();
        return;
      }
      if (d.agent === "otro" && !d.command?.trim()) {
        this.error = "Escribe el comando del agente.";
        this.rerender();
        return;
      }
      create.disabled = true;
      create.textContent = "Creando…";
      try {
        await this.host.startSession({ ...d, name: d.name.trim() || `Sesión ${this.host.sessions().length + 1}` });
        this.creating = false;
        this.error = "";
        this.draft = { ...d, name: "", prompt: "" };
      } catch (err) {
        this.error = String(err);
      }
      this.rerender();
    });
    return form;
  }

  private configSection(s: AgentSession): HTMLElement {
    const row = (k: string, v: string, title = v) => h("div", { class: "ai-kv" }, h("span", {}, k), h("span", { class: "mono", title }, v));
    const review = h("button", { class: "sb-btn primary ai-wide", "data-changes": s.id }, "Revisar cambios");
    review.addEventListener("click", () => this.host.reviewSession(s.id));
    const confirming = this.confirmClose === s.id;
    const close = h("button", { class: "sb-btn ai-wide" + (confirming ? " danger" : "") }, confirming ? (s.worktree ? "¿Cerrar y borrar la copia?" : "¿Cerrar la sesión?") : "Cerrar sesión");
    close.title = s.worktree ? "Cierra la pestaña y borra la copia aislada y su rama. Integra antes lo que quieras conservar." : "Cierra la pestaña y quita la sesión de la lista. Tus archivos no se tocan.";
    close.addEventListener("click", async () => {
      if (!confirming) {
        this.confirmClose = s.id;
        this.rerender();
        return;
      }
      this.confirmClose = null;
      try {
        await this.host.closeSession(s.id, !!s.worktree);
      } catch (e) {
        this.error = String(e);
      }
      this.rerender();
    });
    const box = h("div", { class: "ai-card" },
      row("Agente", AGENT_NAMES[s.agent] + (s.agent === "otro" && s.command ? ` (${s.command})` : "")),
      row("Carpeta", baseName(s.worktree?.root ?? s.cwd), s.worktree?.root ?? s.cwd),
      s.worktree ? row("Copia", s.worktree.branch, `${s.worktree.path}\nSale de ${s.worktree.base}`) : row("Copia", "no, trabaja directo"),
      row("Permisos", s.perm === "auto" ? "Automático" : "Preguntar antes"),
      review,
      close,
      this.error && !this.creating ? h("p", { class: "sb-muted error" }, this.error) : null,
    );
    return this.section("Esta sesión", box);
  }

  private promptsSection(): HTMLElement {
    const box = h("div", { class: "sb-list" });
    for (const p of this.prompts) {
      if (this.editingPrompt === p.id) {
        box.append(this.promptForm(p));
        continue;
      }
      const row = h("button", { class: "sb-row", title: `${p.text}\n\nClic: escribirla en la sesión activa` }, h("span", { class: "sb-name" }, p.title));
      const edit = h("span", { class: "sb-del", role: "button", "aria-label": `Editar ${p.title}`, title: "Editar" }, "✎");
      edit.addEventListener("click", (e) => {
        e.stopPropagation();
        this.editingPrompt = p.id;
        this.rerender();
      });
      row.append(edit);
      row.addEventListener("click", () => this.host.sendText(p.text));
      box.append(row);
    }
    if (this.editingPrompt === "new") box.append(this.promptForm({ id: newId(), title: "", text: "" }, true));
    else {
      const add = h("button", { class: "sb-add" }, "+ Nueva instrucción");
      add.addEventListener("click", () => {
        this.editingPrompt = "new";
        this.rerender();
        (document.querySelector(".ai-prompt-form input") as HTMLInputElement | null)?.focus();
      });
      box.append(add);
    }
    return this.section("Instrucciones guardadas", box);
  }

  private promptForm(p: SavedPrompt, isNew = false): HTMLElement {
    const title = h("input", { placeholder: "Título", "aria-label": "Título" });
    title.value = p.title;
    const text = h("textarea", { rows: "4", placeholder: "Texto que se escribe en la sesión", "aria-label": "Texto" });
    text.value = p.text;
    const save = h("button", { class: "sb-btn primary", type: "submit" }, "Guardar");
    const cancel = h("button", { class: "sb-btn", type: "button" }, "Cancelar");
    const del = isNew ? null : h("button", { class: "sb-btn", type: "button" }, "Borrar");
    const done = () => {
      store.savePrompts(this.prompts);
      this.editingPrompt = null;
      this.rerender();
    };
    cancel.addEventListener("click", () => {
      this.editingPrompt = null;
      this.rerender();
    });
    del?.addEventListener("click", () => {
      this.prompts = this.prompts.filter((x) => x.id !== p.id);
      done();
    });
    const form = h("form", { class: "ai-form ai-prompt-form" }, title, text, h("div", { class: "sb-pass-btns" }, save, cancel, del));
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (!title.value.trim() || !text.value.trim()) return;
      const item = { id: p.id, title: title.value.trim(), text: text.value };
      this.prompts = isNew ? [...this.prompts, item] : this.prompts.map((x) => (x.id === p.id ? item : x));
      done();
    });
    return form;
  }

  private agentsSection(): HTMLElement {
    const box = h("div", { class: "sb-list" });
    const hints: Record<string, string> = {
      claude: "Instálalo con: curl -fsSL https://claude.ai/install.sh | bash",
      codex: "Instálalo con: npm i -g @openai/codex",
    };
    for (const id of ["claude", "codex"]) {
      const ok = this.installed(id);
      box.append(h("div", { class: "ai-agent", title: ok ? this.agents.find((a) => a.id === id)!.path! : hints[id] },
        h("span", { class: "ai-dot", "data-status": ok ? "trabajando" : "cerrada" }),
        h("span", { class: "sb-name" }, AGENT_NAMES[id as AgentId]),
        h("span", { class: "ai-sub" }, this.agents.length ? (ok ? "instalado" : "no encontrado") : "buscando…"),
      ));
    }
    return this.section("Agentes", box);
  }
}
