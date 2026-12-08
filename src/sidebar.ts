import type { AiPanel } from "./ai-panel";
import { layoutGraph, type GraphRow } from "./graph";
import { baseName, shellQuote, tools, type Commit, type Entry, type GitStatus } from "./tools";

export interface SidebarHost {
  /** Abre una pestaña nueva, opcionalmente en una carpeta y con un comando. */
  openTab(cwd?: string, input?: string): void;
  /** Escribe texto en el panel activo (sin Enter). */
  type(text: string): void;
  /** Abre un archivo en el editor. */
  openFile(path: string): void;
  /** Conecta por ssh en una pestaña nueva; si hay contraseña guardada se escribe sola. */
  openSsh(host: string, autoPassword: boolean): void;
  /** Archivos abiertos en el editor. */
  editorFiles(): readonly { path: string; dirty: boolean }[];
}

interface Project { name: string; path: string }

const PROJECTS_KEY = "terminal-morph.projects.v1";
const VISIBLE_KEY = "terminal-morph.sidebar.v1";
const WIDTH_KEY = "terminal-morph.sidebar-width.v1";
const LANE_COLORS = ["var(--accent)", "#7cc4ff", "#6fe3a2", "#f5c26b", "#ff9ecd", "#ff7a85"];

/** Crea un elemento. Los textos van siempre como texto, nunca como HTML. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<Record<string, string>> = {},
  ...children: (Node | string | null | false)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) if (v !== undefined) el.setAttribute(k, v);
  for (const c of children) if (c) el.append(c);
  return el;
}

const STATUS_LABEL: Record<string, string> = { M: "modificado", A: "agregado", D: "borrado", R: "renombrado", "??": "nuevo", U: "en conflicto" };

/** Panel lateral: proyectos, archivos, Git y SSH (modo Terminal) o IA. */
export class Sidebar {
  private el = document.getElementById("sidebar")!;
  private mode: "terminal" | "ia" = "terminal";
  private cwd: string | null = null;
  private projects: Project[];
  private expanded = new Set<string>();
  private dirs = new Map<string, Entry[]>();
  private git: GitStatus | null = null;
  private hosts: string[] = [];
  private savedHosts = new Set<string>();
  private editingHost: string | null = null;
  private log: Commit[] = [];
  private graph: GraphRow[] = [];
  private refreshTimer = 0;
  private ai: AiPanel | null = null;

  constructor(private host: SidebarHost) {
    try {
      this.projects = JSON.parse(localStorage.getItem(PROJECTS_KEY) ?? "[]");
      if (!Array.isArray(this.projects)) this.projects = [];
    } catch {
      this.projects = [];
    }
    this.setVisible(localStorage.getItem(VISIBLE_KEY) !== "0");
    void tools.sshHosts().then(async (h) => {
      this.hosts = h;
      this.savedHosts = new Set(await tools.sshSaved(h).catch(() => []));
      this.render();
    });
    this.setupResize();
    void tools.homeDir().then((home) => {
      if (!this.cwd && home) this.setCwd(home);
    });
    this.render();
  }

  isVisible(): boolean {
    return !document.body.classList.contains("sidebar-hidden");
  }

  setVisible(v: boolean): void {
    document.body.classList.toggle("sidebar-hidden", !v);
    localStorage.setItem(VISIBLE_KEY, v ? "1" : "0");
  }

  toggle(): void {
    this.setVisible(!this.isVisible());
  }

  /** La carpeta del panel activo cambió (o el shell volvió al prompt). */
  setCwd(cwd: string | null): void {
    if (!cwd) return;
    if (cwd !== this.cwd) {
      this.cwd = cwd;
      this.expanded.clear();
      this.dirs.clear();
      this.git = null;
      this.log = [];
      this.graph = [];
      this.renderTerminal();
    }
    clearTimeout(this.refreshTimer);
    this.refreshTimer = window.setTimeout(() => void this.refresh(), 250);
  }

  private async refresh(): Promise<void> {
    const cwd = this.cwd;
    if (!cwd) return;
    const paths = [cwd, ...this.expanded];
    const [git, log, ...lists] = await Promise.all([
      tools.gitStatus(cwd).catch(() => null),
      tools.gitLog(cwd).catch(() => [] as Commit[]),
      ...paths.map((p) => tools.listDir(p).catch(() => [] as Entry[])),
    ]);
    if (cwd !== this.cwd) return;
    this.git = git as GitStatus | null;
    this.log = git ? (log as Commit[]) : [];
    this.graph = layoutGraph(this.log);
    paths.forEach((p, i) => this.dirs.set(p, lists[i] as Entry[]));
    this.renderTerminal();
  }

  private saveProjects(): void {
    localStorage.setItem(PROJECTS_KEY, JSON.stringify(this.projects));
  }

  private async addProject(): Promise<void> {
    const path = await tools.pickFolder();
    if (!path || this.projects.some((p) => p.path === path)) return;
    this.projects.push({ name: baseName(path), path });
    this.saveProjects();
    this.render();
  }

  private async toggleDir(path: string): Promise<void> {
    if (this.expanded.has(path)) {
      this.expanded.delete(path);
    } else {
      this.expanded.add(path);
      if (!this.dirs.has(path)) this.dirs.set(path, await tools.listDir(path).catch(() => []));
    }
    this.render();
  }

  /** Arrastrar el borde derecho cambia el ancho; doble clic vuelve al normal. */
  private setupResize(): void {
    const apply = (w: number) => document.documentElement.style.setProperty("--sidebar-w", `${Math.round(w)}px`);
    const saved = Number(localStorage.getItem(WIDTH_KEY));
    if (saved >= 200 && saved <= 600) apply(saved);
    const grip = document.createElement("div");
    grip.className = "sb-grip";
    grip.setAttribute("role", "separator");
    grip.title = "Arrastra para cambiar el ancho";
    this.el.after(grip);
    grip.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      grip.setPointerCapture(e.pointerId);
      document.body.classList.add("resizing-col");
      const left = this.el.getBoundingClientRect().left;
      const move = (ev: PointerEvent) => {
        const w = Math.min(600, Math.max(200, ev.clientX - left));
        apply(w);
        localStorage.setItem(WIDTH_KEY, String(Math.round(w)));
      };
      const up = () => {
        grip.removeEventListener("pointermove", move);
        grip.removeEventListener("pointerup", up);
        document.body.classList.remove("resizing-col");
        window.dispatchEvent(new Event("resize"));
      };
      grip.addEventListener("pointermove", move);
      grip.addEventListener("pointerup", up);
    });
    grip.addEventListener("dblclick", () => {
      document.documentElement.style.removeProperty("--sidebar-w");
      localStorage.removeItem(WIDTH_KEY);
    });
  }

  setAiPanel(panel: AiPanel): void {
    this.ai = panel;
    this.render();
  }

  get currentCwd(): string | null {
    return this.cwd;
  }

  /** La carpeta actual y los proyectos, para elegir dónde trabaja una sesión de IA. */
  folders(): { label: string; path: string }[] {
    const out: { label: string; path: string }[] = [];
    if (this.cwd) out.push({ label: `${baseName(this.cwd)} (carpeta actual)`, path: this.cwd });
    for (const p of this.projects) if (p.path !== this.cwd) out.push({ label: p.name, path: p.path });
    return out;
  }

  showMode(m: "terminal" | "ia"): void {
    if (this.mode !== m) {
      this.mode = m;
      this.render();
    }
    this.setVisible(true);
  }

  get isIaMode(): boolean {
    return this.mode === "ia" && this.isVisible();
  }

  /** Estados de las sesiones de IA, sin redibujar el panel. */
  liveUpdate(counts?: Map<string, number>): void {
    if (this.mode === "ia") this.ai?.updateLive(this.el, counts);
  }

  pickFolder(): Promise<string | null> {
    return tools.pickFolder();
  }

  /** Cambió la lista de archivos abiertos en el editor. */
  refreshEditor(): void {
    this.renderTerminal();
  }

  /** Redibuja solo si se ve el modo Terminal (en IA no se tocan los formularios). */
  private renderTerminal(): void {
    if (this.mode === "terminal") this.render();
  }

  // ---------- Dibujo ----------

  render(): void {
    const scroll = this.el.querySelector(".sb-scroll")?.scrollTop ?? 0;
    const sw = (m: "terminal" | "ia", label: string) => {
      const b = h("button", { class: "sb-switch-btn", "aria-pressed": String(this.mode === m) }, label);
      b.addEventListener("click", () => {
        this.mode = m;
        this.render();
      });
      return b;
    };
    const body = h("div", { class: "sb-scroll" });
    if (this.mode === "terminal") {
      const open = this.openFilesSection();
      if (open) body.append(open);
      body.append(this.projectsSection(), this.filesSection());
      const git = this.gitSection();
      if (git) body.append(git);
      const hist = this.historySection();
      if (hist) body.append(hist);
      if (this.hosts.length) body.append(this.sshSection());
    } else {
      if (this.ai) body.append(...this.ai.render());
    }
    this.el.replaceChildren(h("div", { class: "sb-switch", role: "group", "aria-label": "Modo del panel" }, sw("terminal", "Terminal"), sw("ia", "IA")), body);
    body.scrollTop = scroll;
  }

  private section(title: string, ...children: (Node | null)[]): HTMLElement {
    return h("section", { class: "sb-section" }, h("h3", {}, title), ...children);
  }

  private projectsSection(): HTMLElement {
    const list = h("div", { class: "sb-list" });
    for (const p of this.projects) {
      const active = !!this.cwd && (this.cwd === p.path || this.cwd.startsWith(p.path + "/"));
      const row = h("button", { class: "sb-row" + (active ? " active" : ""), title: `${p.path}\nClic: abrir en una pestaña nueva` },
        h("span", { class: "sb-name" }, p.name));
      const del = h("span", { class: "sb-del", role: "button", "aria-label": `Quitar ${p.name}`, title: "Quitar de la lista" }, "×");
      del.addEventListener("click", (e) => {
        e.stopPropagation();
        this.projects = this.projects.filter((x) => x !== p);
        this.saveProjects();
        this.render();
      });
      row.append(del);
      row.addEventListener("click", () => this.host.openTab(p.path));
      list.append(row);
    }
    const add = h("button", { class: "sb-add" }, "+ Agregar proyecto");
    add.addEventListener("click", () => void this.addProject());
    list.append(add);
    return this.section("Proyectos", list);
  }

  private filesSection(): HTMLElement {
    const title = this.cwd ? `Archivos · ${baseName(this.cwd)}` : "Archivos";
    if (!this.cwd) return this.section(title, h("p", { class: "sb-muted" }, "Abre una terminal para ver sus archivos."));
    const tree = h("div", { class: "sb-tree mono", role: "tree" });
    const walk = (dir: string, depth: number) => {
      const entries = this.dirs.get(dir);
      if (!entries) return;
      for (const e of entries) {
        const open = this.expanded.has(e.path);
        const row = h("button", {
          class: "sb-file" + (e.is_dir ? " dir" : ""),
          style: `padding-left:${8 + depth * 14}px`,
          title: e.is_dir ? "Clic: abrir o cerrar · Doble clic: ir a la carpeta (cd)" : "Clic: abrir en el editor · ⌥ clic: pegar la ruta en la terminal",
          ...(e.is_dir ? { "aria-expanded": String(open) } : {}),
        }, h("span", { class: "sb-caret", "aria-hidden": "true" }, e.is_dir ? (open ? "▾" : "▸") : ""), e.name);
        if (e.is_dir) {
          row.addEventListener("click", () => void this.toggleDir(e.path));
          row.addEventListener("dblclick", () => this.host.type(`cd ${shellQuote(e.path)}\r`));
        } else {
          row.addEventListener("click", (ev) => (ev.altKey ? this.host.type(shellQuote(e.path) + " ") : this.host.openFile(e.path)));
        }
        tree.append(row);
        if (e.is_dir && open) walk(e.path, depth + 1);
      }
    };
    walk(this.cwd, 0);
    if (!tree.childElementCount) tree.append(h("p", { class: "sb-muted" }, this.dirs.has(this.cwd) ? "Carpeta vacía." : "Cargando…"));
    return this.section(title, tree);
  }

  private gitSection(): HTMLElement | null {
    const g = this.git;
    if (!g) return null;
    const sync = [g.ahead ? `↑${g.ahead}` : "", g.behind ? `↓${g.behind}` : ""].filter(Boolean).join(" ");
    const list = h("div", { class: "sb-git mono" });
    if (!g.files.length) list.append(h("p", { class: "sb-muted" }, "Sin cambios."));
    for (const f of g.files.slice(0, 40)) {
      const kind = f.status === "??" ? "new" : f.status.includes("D") ? "del" : f.status.includes("U") ? "conf" : "mod";
      const row = h("button", { class: `sb-gitfile ${kind}`, title: `${STATUS_LABEL[f.status] ?? f.status} · Clic: abrir en el editor · ⌥ clic: pegar la ruta` },
        h("span", { class: "sb-gitst" }, f.status), f.path);
      const rel = (f.path.split(" -> ").pop() ?? f.path).replace(/^"|"$/g, "");
      const full = `${(g.root || this.cwd || "").replace(/[\\/]+$/, "")}/${rel}`;
      row.addEventListener("click", (ev) =>
        ev.altKey || kind === "del" || f.path.endsWith("/") ? this.host.type(shellQuote(f.path) + " ") : this.host.openFile(full));
      list.append(row);
    }
    if (g.files.length > 40) list.append(h("p", { class: "sb-muted" }, `y ${g.files.length - 40} más…`));
    return this.section(`Git · ${g.branch || "sin rama"}${sync ? " · " + sync : ""}`, list);
  }

  private openFilesSection(): HTMLElement | null {
    const files = this.host.editorFiles();
    if (!files.length) return null;
    const list = h("div", { class: "sb-list" });
    for (const f of files) {
      const row = h("button", { class: "sb-row mono", title: f.path }, h("span", { class: "sb-name" }, baseName(f.path)), f.dirty ? h("span", { class: "sb-dot", "aria-label": "sin guardar" }, "●") : null);
      row.addEventListener("click", () => this.host.openFile(f.path));
      list.append(row);
    }
    return this.section("Abiertos en el editor", list);
  }

  private historySection(): HTMLElement | null {
    if (!this.log.length) return null;
    const LANE = 10, ROW = 26, R = 3.5;
    const maxW = Math.min(8, Math.max(1, ...this.graph.map((g) => g.width)));
    const x = (i: number) => LANE / 2 + 2 + Math.min(i, maxW - 1) * LANE;
    const list = h("div", { class: "sb-log" });
    const NS = "http://www.w3.org/2000/svg";
    this.log.forEach((c, i) => {
      const g = this.graph[i];
      const svg = document.createElementNS(NS, "svg");
      svg.setAttribute("width", String(maxW * LANE + 4));
      svg.setAttribute("height", String(ROW));
      svg.setAttribute("aria-hidden", "true");
      const line = (a: number, ya: number, b: number, yb: number, color: string) => {
        const p = document.createElementNS(NS, "path");
        const mid = (ya + yb) / 2;
        p.setAttribute("d", a === b ? `M${x(a)} ${ya}V${yb}` : `M${x(a)} ${ya}C${x(a)} ${mid} ${x(b)} ${mid} ${x(b)} ${yb}`);
        p.setAttribute("stroke", color);
        p.setAttribute("fill", "none");
        p.setAttribute("stroke-width", "1.5");
        svg.append(p);
      };
      const color = (lane: number) => LANE_COLORS[lane % LANE_COLORS.length];
      g.top.forEach(([a, b]) => line(a, 0, b, ROW / 2, color(a === b ? a : a)));
      g.bottom.forEach(([a, b]) => line(a, ROW / 2, b, ROW, color(b)));
      const dot = document.createElementNS(NS, "circle");
      dot.setAttribute("cx", String(x(g.col)));
      dot.setAttribute("cy", String(ROW / 2));
      dot.setAttribute("r", String(c.parents.length > 1 ? R - 1 : R));
      dot.setAttribute("fill", c.parents.length > 1 ? "var(--chrome)" : color(g.col));
      dot.setAttribute("stroke", color(g.col));
      dot.setAttribute("stroke-width", "1.5");
      svg.append(dot);
      const refs = c.refs.filter((r) => r !== "grafted").map((r) => h("span", { class: "sb-ref" + (r.startsWith("HEAD") ? " head" : r.includes("/") ? " remote" : r.startsWith("tag:") ? " tag" : "") }, r.replace(/^HEAD -> /, "")));
      const row = h("button", { class: "sb-commit", title: `${c.hash.slice(0, 8)} · ${c.author} · ${c.date}\n${c.subject}\nClic: pegar el hash en la terminal` },
        svg as unknown as Node, h("span", { class: "sb-subj" }, ...refs, c.subject));
      row.addEventListener("click", () => this.host.type(c.hash.slice(0, 8) + " "));
      list.append(row);
    });
    return this.section("Historial", list);
  }

  private sshSection(): HTMLElement {
    const list = h("div", { class: "sb-list" });
    for (const host of this.hosts) {
      const saved = this.savedHosts.has(host);
      const row = h("button", { class: "sb-row mono", title: `Abrir una pestaña con ssh ${host}${saved ? "\nLa contraseña del Llavero se escribe sola" : ""}` }, h("span", { class: "sb-name" }, host));
      const key = h("span", { class: "sb-key" + (saved ? " saved" : ""), role: "button", "aria-label": `Contraseña de ${host}`, title: saved ? "Contraseña guardada en el Llavero (clic para cambiarla)" : "Guardar contraseña en el Llavero" }, saved ? "🔒" : "🔑");
      key.addEventListener("click", (e) => {
        e.stopPropagation();
        this.editingHost = this.editingHost === host ? null : host;
        this.render();
        this.el.querySelector<HTMLInputElement>(".sb-pass input")?.focus();
      });
      row.append(key);
      row.addEventListener("click", () => this.host.openSsh(host, saved));
      list.append(row);
      if (this.editingHost === host) list.append(this.passwordForm(host, saved));
    }
    return this.section("SSH", list);
  }

  private passwordForm(host: string, saved: boolean): HTMLElement {
    const input = h("input", { type: "password", placeholder: saved ? "Nueva contraseña" : "Contraseña", autocomplete: "off", "aria-label": `Contraseña de ${host}` });
    const save = h("button", { class: "sb-btn primary", type: "submit" }, "Guardar");
    const del = saved ? h("button", { class: "sb-btn", type: "button" }, "Borrar") : null;
    const note = h("p", { class: "sb-muted" }, "Se guarda en el Llavero de tu Mac. Terminal Morph la escribe cuando ssh la pide.");
    const form = h("form", { class: "sb-pass" }, input, h("div", { class: "sb-pass-btns" }, save, del), note);
    const done = async (p: Promise<void>) => {
      try {
        await p;
        this.savedHosts = new Set(await tools.sshSaved(this.hosts).catch(() => [...this.savedHosts]));
        this.editingHost = null;
      } catch (e) {
        note.textContent = String(e);
        note.classList.add("error");
        return;
      }
      this.render();
    };
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const v = input.value;
      input.value = "";
      if (v) void done(tools.sshSetPassword(host, v));
    });
    del?.addEventListener("click", () => void done(tools.sshDeletePassword(host)));
    input.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        this.editingHost = null;
        this.render();
      }
    });
    return form;
  }
}
