import { baseName, shellQuote, tools, type Entry, type GitStatus } from "./tools";

export interface SidebarHost {
  /** Abre una pestaña nueva, opcionalmente en una carpeta y con un comando. */
  openTab(cwd?: string, input?: string): void;
  /** Escribe texto en el panel activo (sin Enter). */
  type(text: string): void;
}

interface Project { name: string; path: string }

const PROJECTS_KEY = "terminal-morph.projects.v1";
const VISIBLE_KEY = "terminal-morph.sidebar.v1";

/** Crea un elemento. Los textos van siempre como texto, nunca como HTML. */
function h<K extends keyof HTMLElementTagNameMap>(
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
  private refreshTimer = 0;

  constructor(private host: SidebarHost) {
    try {
      this.projects = JSON.parse(localStorage.getItem(PROJECTS_KEY) ?? "[]");
      if (!Array.isArray(this.projects)) this.projects = [];
    } catch {
      this.projects = [];
    }
    this.setVisible(localStorage.getItem(VISIBLE_KEY) !== "0");
    void tools.sshHosts().then((h) => {
      this.hosts = h;
      this.render();
    });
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
      this.render();
    }
    clearTimeout(this.refreshTimer);
    this.refreshTimer = window.setTimeout(() => void this.refresh(), 250);
  }

  private async refresh(): Promise<void> {
    const cwd = this.cwd;
    if (!cwd) return;
    const paths = [cwd, ...this.expanded];
    const [git, ...lists] = await Promise.all([
      tools.gitStatus(cwd).catch(() => null),
      ...paths.map((p) => tools.listDir(p).catch(() => [] as Entry[])),
    ]);
    if (cwd !== this.cwd) return;
    this.git = git;
    paths.forEach((p, i) => this.dirs.set(p, lists[i]));
    this.render();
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

  // ---------- Dibujo ----------

  private render(): void {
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
      body.append(this.projectsSection(), this.filesSection());
      const git = this.gitSection();
      if (git) body.append(git);
      if (this.hosts.length) body.append(this.sshSection());
    } else {
      body.append(
        h("div", { class: "sb-ia" },
          h("strong", {}, "Espacio de IA"),
          h("p", {}, "Aquí vivirán tus sesiones con Claude Code y Codex: una pestaña por sesión, cambios para aprobar o rechazar, instrucciones guardadas y la configuración de cada agente."),
          h("p", { class: "sb-muted" }, "Llega en el paso 4."),
        ),
      );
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
          title: e.is_dir ? "Clic: abrir o cerrar · Doble clic: ir a la carpeta (cd)" : "Clic: pegar la ruta en la terminal",
          ...(e.is_dir ? { "aria-expanded": String(open) } : {}),
        }, h("span", { class: "sb-caret", "aria-hidden": "true" }, e.is_dir ? (open ? "▾" : "▸") : ""), e.name);
        if (e.is_dir) {
          row.addEventListener("click", () => void this.toggleDir(e.path));
          row.addEventListener("dblclick", () => this.host.type(`cd ${shellQuote(e.path)}\r`));
        } else {
          row.addEventListener("click", () => this.host.type(shellQuote(e.path) + " "));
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
      const row = h("button", { class: `sb-gitfile ${kind}`, title: `${STATUS_LABEL[f.status] ?? f.status} · clic para pegar la ruta` },
        h("span", { class: "sb-gitst" }, f.status), f.path);
      row.addEventListener("click", () => this.host.type(shellQuote(f.path) + " "));
      list.append(row);
    }
    if (g.files.length > 40) list.append(h("p", { class: "sb-muted" }, `y ${g.files.length - 40} más…`));
    return this.section(`Git · ${g.branch || "sin rama"}${sync ? " · " + sync : ""}`, list);
  }

  private sshSection(): HTMLElement {
    const list = h("div", { class: "sb-list" });
    for (const host of this.hosts) {
      const row = h("button", { class: "sb-row mono", title: `Abrir una pestaña con ssh ${host}` }, h("span", { class: "sb-name" }, host));
      row.addEventListener("click", () => this.host.openTab(undefined, `ssh ${host}\r`));
      list.append(row);
    }
    return this.section("SSH", list);
  }
}
