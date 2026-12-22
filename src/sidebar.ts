import type { AiPanel } from "./ai-panel";
import { getLang, t } from "./i18n";
import { layoutGraph, type GraphRow } from "./graph";
import type { ArchivedTab } from "./archive";
import { baseName, envLoadCommand, localUrl, maskValue, shellQuote, userQuote, tools, type Commit, type Container, type DockerInfo, type Entry, type EnvInfo, type GitStatus, type Listener } from "./tools";
import { isInside } from "./session-state";
import { depCommands, dev, LANG_NAMES, shortVersion, type EnvReport, type ProjectInfo, type TestResults } from "./devtools";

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
  /** Pestañas archivadas, de la más reciente a la más vieja. */
  archived(): readonly ArchivedTab[];
  reopenArchived(id: string): void;
  /** Pestañas ocultas (siguen corriendo). */
  stashed(): { index: number; name: string; cwd: string | null; busy: boolean }[];
  showStashed(index: number): void;
  deleteArchived(id: string): void;
  /** Abre el visor de logs de un contenedor. */
  openDockerLogs(container: string): void;
  /** Corre las pruebas del proyecto (todas o solo los archivos que fallaron). */
  runTests(p: ProjectInfo, onlyFailed: boolean): void;
  /** Abre un archivo en el editor en una línea. */
  openFileAt(path: string, line?: number): void;
}

/** Estado de las pruebas de un proyecto. */
export interface TestState {
  running: boolean;
  results: TestResults | null;
  error: string | null;
  finishedAt: number | null;
}

const isWindows = typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent);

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
  private docker: DockerInfo | null = null;
  private dockerKey = "";
  private dockerBusy = new Set<string>();
  private dockerError = "";
  private ports: Listener[] = [];
  private portsKey = "";
  private portsError = "";
  private confirmKill: number | null = null;
  private env: EnvInfo | null = null;
  private envOpen = new Set<string>();
  private envReveal = new Set<string>();
  private project: ProjectInfo | null = null;
  private shellEnv: EnvReport | null = null;
  private allScripts = false;
  private tests = new Map<string, TestState>();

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
    void this.refreshDocker();
    window.setInterval(() => {
      if (this.mode === "terminal" && this.isVisible() && !document.hidden) void this.refreshDocker();
    }, 5000);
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
      this.env = null;
      this.envOpen.clear();
      this.envReveal.clear();
      if (this.project && !isInside(cwd, this.project.root)) this.project = null;
      this.renderTerminal();
    }
    clearTimeout(this.refreshTimer);
    this.refreshTimer = window.setTimeout(() => void this.refresh(), 250);
  }

  private async refresh(): Promise<void> {
    const cwd = this.cwd;
    if (!cwd) return;
    const paths = [cwd, ...this.expanded];
    const [git, log, env, project, ...lists] = await Promise.all([
      tools.gitStatus(cwd).catch(() => null),
      tools.gitLog(cwd).catch(() => [] as Commit[]),
      tools.envScan(cwd),
      dev.projectScan(cwd),
      ...paths.map((p) => tools.listDir(p).catch(() => [] as Entry[])),
    ]);
    if (cwd !== this.cwd) return;
    this.git = git as GitStatus | null;
    this.log = git ? (log as Commit[]) : [];
    this.graph = layoutGraph(this.log);
    this.env = env as EnvInfo | null;
    const p = project as ProjectInfo | null;
    if (p?.root !== this.project?.root) this.allScripts = false;
    this.project = p;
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

  private async refreshDocker(): Promise<void> {
    const info = await tools.dockerPs().catch(() => null);
    const key = JSON.stringify(info);
    if (key === this.dockerKey) return;
    this.dockerKey = key;
    this.docker = info;
    // No redibujar mientras se escribe en un campo del panel.
    if (!this.el.contains(document.activeElement) || !(document.activeElement instanceof HTMLInputElement)) this.renderTerminal();
  }

  /** ¿Se ve la lista de puertos? (si no, solo se revisan cuando hay sesiones de IA) */
  get wantsPorts(): boolean {
    return this.mode === "terminal" && this.isVisible();
  }

  async refreshPorts(): Promise<void> {
    let list: Listener[] = [];
    try {
      list = await tools.ports();
      this.portsError = "";
    } catch (e) {
      this.portsError = String(e);
    }
    // Las direcciones y comandos no cambian el dibujo si el puerto y el PID son los mismos.
    const key = JSON.stringify(list.map((l) => [l.port, l.pid, l.cwd])) + this.portsError;
    this.ports = list;
    if (key === this.portsKey) return;
    this.portsKey = key;
    if (this.confirmKill !== null && !list.some((l) => l.pid === this.confirmKill)) this.confirmKill = null;
    if (!this.el.contains(document.activeElement) || !(document.activeElement instanceof HTMLInputElement)) this.renderTerminal();
  }

  /** Para la paleta de comandos. */
  get projectList(): readonly Project[] {
    return this.projects;
  }
  get sshHosts(): readonly string[] {
    return this.hosts;
  }
  hasSavedPassword(host: string): boolean {
    return this.savedHosts.has(host);
  }
  get dockerContainers(): readonly Container[] {
    return this.docker?.containers ?? [];
  }
  dockerRun(id: string, action: "start" | "stop" | "restart"): void {
    void this.dockerDo(id, action);
  }

  /** Procesos escuchando en puertos (para el panel y las sesiones de IA). */
  get listeners(): readonly Listener[] {
    return this.ports;
  }

  private async killPort(pid: number): Promise<void> {
    this.confirmKill = null;
    try {
      await tools.portKill(pid);
    } catch (e) {
      this.portsError = String(e);
    }
    this.portsKey = "";
    await new Promise((r) => setTimeout(r, 400));
    await this.refreshPorts();
  }

  private async dockerDo(id: string, action: "start" | "stop" | "restart"): Promise<void> {
    this.dockerBusy.add(id);
    this.dockerError = "";
    this.renderTerminal();
    try {
      await tools.dockerAction(id, action);
    } catch (e) {
      this.dockerError = String(e);
    }
    this.dockerBusy.delete(id);
    this.dockerKey = "";
    await this.refreshDocker();
  }

  /** Arrastrar el borde derecho cambia el ancho; doble clic vuelve al normal. */
  private setupResize(): void {
    const apply = (w: number) => document.documentElement.style.setProperty("--sidebar-w", `${Math.round(w)}px`);
    const saved = Number(localStorage.getItem(WIDTH_KEY));
    if (saved >= 200 && saved <= 600) apply(saved);
    const grip = document.createElement("div");
    grip.className = "sb-grip";
    grip.setAttribute("role", "separator");
    grip.title = t("Arrastra para cambiar el ancho");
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
    if (this.cwd) out.push({ label: t("{name} (carpeta actual)", { name: baseName(this.cwd) }), path: this.cwd });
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
    // Cada sección tiene su propio scroll: se conserva al volver a dibujar.
    const inner = new Map([...this.el.querySelectorAll<HTMLElement>(".sb-body")].map((b) => [b.dataset.key, b.scrollTop]));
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
      body.append(this.projectsSection());
      const proj = this.projectSection();
      if (proj) body.append(proj);
      const stashed = this.stashedSection();
      if (stashed) body.append(stashed);
      const arch = this.archivedSection();
      if (arch) body.append(arch);
      body.append(this.filesSection());
      const git = this.gitSection();
      if (git) body.append(git);
      const hist = this.historySection();
      if (hist) body.append(hist);
      const env = this.envSection();
      if (env) body.append(env);
      const ports = this.portsSection();
      if (ports) body.append(ports);
      if (this.hosts.length) body.append(this.sshSection());
      const docker = this.dockerSection();
      if (docker) body.append(docker);
    } else {
      if (this.ai) body.append(...this.ai.render());
    }
    this.el.replaceChildren(h("div", { class: "sb-switch", role: "group", "aria-label": t("Modo del panel") }, sw("terminal", t("Terminal")), sw("ia", t("IA"))), body);
    body.scrollTop = scroll;
    body.querySelectorAll<HTMLElement>(".sb-body").forEach((b) => (b.scrollTop = inner.get(b.dataset.key) ?? 0));
  }

  private section(title: string, ...children: (Node | null)[]): HTMLElement {
    // La clave no lleva contadores ni rama ("Puertos · 3" → "Puertos").
    const key = title.split(" · ")[0];
    return h("section", { class: "sb-section" }, h("h3", {}, title), h("div", { class: "sb-body", "data-key": key }, ...children));
  }

  private stashedSection(): HTMLElement | null {
    const items = this.host.stashed();
    if (!items.length) return null;
    const list = h("div", { class: "sb-list" });
    for (const s of items) {
      const row = h("button", { class: "sb-row dk-row sb-stashed", title: t("Clic: volver a mostrarla") + (s.cwd ? `\n${s.cwd}` : "") },
        h("span", { class: "ai-dot", "data-status": s.busy ? "trabajando" : "cerrada", "aria-hidden": "true" }),
        h("span", { class: "ai-text" },
          h("span", { class: "sb-name" }, s.name),
          h("span", { class: "ai-sub" }, s.busy ? t("Corriendo") : (s.cwd ? baseName(s.cwd) : t("En espera")))));
      row.addEventListener("click", () => this.host.showStashed(s.index));
      list.append(row);
    }
    return this.section(t("Ocultas · {n}", { n: items.length }), list);
  }

  private archivedSection(): HTMLElement | null {
    const items = this.host.archived();
    if (!items.length) return null;
    const list = h("div", { class: "sb-list" });
    const fmt = new Intl.DateTimeFormat(getLang() === "en" ? "en-US" : "es-MX", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    for (const a of items) {
      const panes = a.transcripts.length;
      const preview = (a.transcripts[0] ?? "").split("\n").filter((l) => l.trim()).slice(-6).join("\n");
      const row = h("button", { class: "sb-row sb-archived", title: t("Clic: reabrir con su historial") + (preview ? `\n\n${preview}` : "") },
        h("span", { class: "ai-text" },
          h("span", { class: "sb-name" }, a.name),
          h("span", { class: "ai-sub" }, fmt.format(a.archivedAt) + (panes > 1 ? " · " + t("{n} paneles", { n: panes }) : ""))));
      const del = h("span", { class: "sb-del", role: "button", "aria-label": t("Borrar {name}", { name: a.name }), title: t("Borrar del archivo") }, "×");
      del.addEventListener("click", (e) => {
        e.stopPropagation();
        this.host.deleteArchived(a.id);
      });
      row.append(del);
      row.addEventListener("click", () => this.host.reopenArchived(a.id));
      list.append(row);
    }
    return this.section(t("Archivadas · {n}", { n: items.length }), list);
  }

  private projectsSection(): HTMLElement {
    const list = h("div", { class: "sb-list" });
    for (const p of this.projects) {
      const active = !!this.cwd && isInside(this.cwd, p.path); // Windows: C:\ vs C:/
      const row = h("button", { class: "sb-row" + (active ? " active" : ""), title: t("{path}\nClic: abrir en una pestaña nueva", { path: p.path }) },
        h("span", { class: "sb-name" }, p.name));
      const del = h("span", { class: "sb-del", role: "button", "aria-label": t("Quitar {name}", { name: p.name }), title: t("Quitar de la lista") }, "×");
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
    const add = h("button", { class: "sb-add" }, t("+ Agregar proyecto"));
    add.addEventListener("click", () => void this.addProject());
    list.append(add);
    return this.section(t("Proyectos"), list);
  }

  private filesSection(): HTMLElement {
    const title = this.cwd ? t("Archivos · {name}", { name: baseName(this.cwd) }) : t("Archivos");
    if (!this.cwd) return this.section(title, h("p", { class: "sb-muted" }, t("Abre una terminal para ver sus archivos.")));
    const tree = h("div", { class: "sb-tree mono", role: "tree" });
    const walk = (dir: string, depth: number) => {
      const entries = this.dirs.get(dir);
      if (!entries) return;
      for (const e of entries) {
        const open = this.expanded.has(e.path);
        const row = h("button", {
          class: "sb-file" + (e.is_dir ? " dir" : ""),
          style: `padding-left:${8 + depth * 14}px`,
          title: e.is_dir ? t("Clic: abrir o cerrar · Doble clic: ir a la carpeta (cd)") : t("Clic: abrir en el editor · ⌥ clic: pegar la ruta en la terminal"),
          ...(e.is_dir ? { "aria-expanded": String(open) } : {}),
        }, h("span", { class: "sb-caret", "aria-hidden": "true" }, e.is_dir ? (open ? "▾" : "▸") : ""), e.name);
        if (e.is_dir) {
          row.addEventListener("click", () => void this.toggleDir(e.path));
          row.addEventListener("dblclick", () => this.host.type(`cd ${userQuote(e.path)}\r`));
        } else {
          row.addEventListener("click", (ev) => (ev.altKey ? this.host.type(userQuote(e.path) + " ") : this.host.openFile(e.path)));
        }
        tree.append(row);
        if (e.is_dir && open) walk(e.path, depth + 1);
      }
    };
    walk(this.cwd, 0);
    if (!tree.childElementCount) tree.append(h("p", { class: "sb-muted" }, this.dirs.has(this.cwd) ? t("Carpeta vacía.") : t("Cargando…")));
    return this.section(title, tree);
  }

  private gitSection(): HTMLElement | null {
    const g = this.git;
    if (!g) return null;
    const sync = [g.ahead ? `↑${g.ahead}` : "", g.behind ? `↓${g.behind}` : ""].filter(Boolean).join(" ");
    const list = h("div", { class: "sb-git mono" });
    if (!g.files.length) list.append(h("p", { class: "sb-muted" }, t("Sin cambios.")));
    for (const f of g.files.slice(0, 40)) {
      const kind = f.status === "??" ? "new" : f.status.includes("D") ? "del" : f.status.includes("U") ? "conf" : "mod";
      const row = h("button", { class: `sb-gitfile ${kind}`, title: t("{status} · Clic: abrir en el editor · ⌥ clic: pegar la ruta", { status: STATUS_LABEL[f.status] ? t(STATUS_LABEL[f.status]) : f.status }) },
        h("span", { class: "sb-gitst" }, f.status), f.path);
      const rel = (f.path.split(" -> ").pop() ?? f.path).replace(/^"|"$/g, "");
      const full = `${(g.root || this.cwd || "").replace(/[\\/]+$/, "")}/${rel}`;
      row.addEventListener("click", (ev) =>
        ev.altKey || kind === "del" || f.path.endsWith("/") ? this.host.type(userQuote(f.path) + " ") : this.host.openFile(full));
      list.append(row);
    }
    if (g.files.length > 40) list.append(h("p", { class: "sb-muted" }, t("y {n} más…", { n: g.files.length - 40 })));
    return this.section(t("Git · {branch}", { branch: g.branch || t("sin rama") }) + (sync ? " · " + sync : ""), list);
  }

  private openFilesSection(): HTMLElement | null {
    const files = this.host.editorFiles();
    if (!files.length) return null;
    const list = h("div", { class: "sb-list" });
    for (const f of files) {
      const row = h("button", { class: "sb-row mono", title: f.path }, h("span", { class: "sb-name" }, baseName(f.path)), f.dirty ? h("span", { class: "sb-dot", "aria-label": t("sin guardar") }, "●") : null);
      row.addEventListener("click", () => this.host.openFile(f.path));
      list.append(row);
    }
    return this.section(t("Abiertos en el editor"), list);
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
      const row = h("button", { class: "sb-commit", title: `${c.hash.slice(0, 8)} · ${c.author} · ${c.date}\n${c.subject}\n${t("Clic: pegar el hash en la terminal")}` },
        svg as unknown as Node, h("span", { class: "sb-subj" }, ...refs, c.subject));
      row.addEventListener("click", () => this.host.type(c.hash.slice(0, 8) + " "));
      list.append(row);
    });
    return this.section(t("Historial"), list);
  }

  private dockerSection(): HTMLElement | null {
    const d = this.docker;
    if (!d?.installed) return null;
    const list = h("div", { class: "sb-list" });
    if (d.error) list.append(h("p", { class: "sb-muted" }, d.error));
    else if (!d.containers.length) list.append(h("p", { class: "sb-muted" }, t("No hay contenedores.")));
    let project: string | null = null;
    for (const c of d.containers.slice(0, 60)) {
      if (c.project && c.project !== project) list.append(h("div", { class: "dk-project" }, c.project));
      project = c.project;
      const running = c.state === "running";
      const busy = this.dockerBusy.has(c.id);
      const act = (label: string, title: string, fn: () => void) => {
        const b = h("span", { class: "dk-act", role: "button", title, "aria-label": `${title} ${c.name}` }, label);
        b.addEventListener("click", (e) => {
          e.stopPropagation();
          fn();
        });
        return b;
      };
      const actions = h("span", { class: "dk-actions" },
        running
          ? act("■", t("Detener"), () => void this.dockerDo(c.id, "stop"))
          : act("▶", t("Arrancar"), () => void this.dockerDo(c.id, "start")),
        running ? act("↻", t("Reiniciar"), () => void this.dockerDo(c.id, "restart")) : null,
        act("≡", t("Ver logs"), () => this.host.openDockerLogs(c.name)),
        running ? act(">_", t("Abrir una terminal dentro"), () => this.host.openTab(undefined, `docker exec -it ${shellQuote(c.name)} sh -c 'command -v bash >/dev/null && exec bash || exec sh'\r`)) : null,
      );
      const row = h("div", { class: "sb-row dk-row", title: `${c.image}\n${c.status}${c.ports ? "\n" + c.ports : ""}` },
        h("span", { class: "ai-dot", "data-status": busy ? "en espera" : running ? "trabajando" : c.state === "paused" ? "en espera" : "cerrada", "aria-hidden": "true" }),
        h("span", { class: "ai-text" }, h("span", { class: "sb-name mono" }, c.name), h("span", { class: "ai-sub" }, busy ? "…" : `${c.image} · ${c.status}`)),
        actions,
      );
      list.append(row);
    }
    if (this.dockerError) list.append(h("p", { class: "sb-muted error" }, this.dockerError));
    const running = d.containers.filter((c) => c.state === "running").length;
    return this.section(d.error ? t("Docker") : t("Docker · {running}/{total} activos", { running, total: d.containers.length }), list);
  }

  private portsSection(): HTMLElement | null {
    if (!this.ports.length && !this.portsError) return null;
    const list = h("div", { class: "sb-list" });
    for (const l of this.ports.slice(0, 50)) {
      const act = (label: string, title: string, fn: () => void, cls = "") => {
        const b = h("span", { class: "dk-act" + cls, role: "button", title, "aria-label": `${title} :${l.port}` }, label);
        b.addEventListener("click", (e) => {
          e.stopPropagation();
          fn();
        });
        return b;
      };
      const confirming = this.confirmKill === l.pid;
      const where = l.cwd ? baseName(l.cwd) : "";
      const actions = h("span", { class: "dk-actions" + (confirming ? " show" : "") },
        act("↗", t("Abrir en el navegador"), () => void tools.openLocal(localUrl(l.port)).catch((e) => { this.portsError = String(e); this.render(); })),
        confirming
          ? act(t("¿Terminar?"), t("Clic otra vez para terminar el proceso {pid}", { pid: l.pid }), () => void this.killPort(l.pid), " danger")
          : act("✕", t("Terminar el proceso"), () => { this.confirmKill = l.pid; this.render(); }),
      );
      const row = h("div", { class: "sb-row dk-row sb-port", title: [`${l.addr}:${l.port} · PID ${l.pid}`, l.cmd, l.cwd ? `${l.cwd}\n${t("Clic: abrir una terminal en esa carpeta")}` : ""].filter(Boolean).join("\n") },
        h("span", { class: "sb-portnum mono" }, `:${l.port}`),
        h("span", { class: "ai-text" }, h("span", { class: "sb-name mono" }, l.name || "?"), h("span", { class: "ai-sub" }, where ? `${where} · PID ${l.pid}` : `PID ${l.pid}`)),
        actions,
      );
      if (l.cwd) row.addEventListener("click", () => this.host.openTab(l.cwd!));
      list.append(row);
    }
    if (this.portsError) list.append(h("p", { class: "sb-muted error" }, this.portsError));
    return this.section(t("Puertos · {n}", { n: this.ports.length }), list);
  }

  private envSection(): HTMLElement | null {
    const env = this.env;
    if (!env?.files.length) return null;
    const list = h("div", { class: "sb-list" });
    if (env.missing.length) {
      const tmpl = env.files.find((f) => f.example)?.name ?? ".env.example";
      list.append(h("p", { class: "sb-warn", title: env.missing.join("\n") },
        t(env.missing.length === 1 ? "⚠ Falta {keys} de {file}" : "⚠ Faltan {n} claves de {file}: {keys}", { n: env.missing.length, file: tmpl, keys: env.missing.slice(0, 4).join(", ") + (env.missing.length > 4 ? "…" : "") })));
    }
    for (const f of env.files) {
      const open = this.envOpen.has(f.name);
      const reveal = this.envReveal.has(f.name);
      const row = h("button", { class: "sb-row", "aria-expanded": String(open), title: f.example ? t("Plantilla: sin secretos reales") : t("Clic: ver las variables (los valores van ocultos)") },
        h("span", { class: "sb-caret", "aria-hidden": "true" }, open ? "▾" : "▸"),
        h("span", { class: "sb-name mono" }, f.name),
        h("span", { class: "sb-count" }, f.example ? t("plantilla") : String(f.vars.length)));
      if (!f.example) {
        const load = h("span", { class: "dk-act", role: "button", title: t("Cargar estas variables en la terminal activa (no se imprimen sus valores)") }, t("Cargar"));
        load.addEventListener("click", (e) => {
          e.stopPropagation();
          this.host.type(envLoadCommand(f.name, isWindows) + "\r");
        });
        row.append(load);
      }
      row.addEventListener("click", () => {
        if (open) this.envOpen.delete(f.name);
        else this.envOpen.add(f.name);
        this.render();
      });
      list.append(row);
      if (open) {
        const vars = h("div", { class: "sb-env mono" });
        for (const v of f.vars.slice(0, 80)) {
          const missing = f.example && env.missing.includes(v.key);
          vars.append(h("div", { class: "sb-envvar" + (missing ? " missing" : "") }, h("span", { class: "sb-envkey" }, v.key), h("span", { class: "sb-envval" }, f.example || reveal ? v.value : maskValue(v.value))));
        }
        if (!f.vars.length) vars.append(h("p", { class: "sb-muted" }, t("Sin variables.")));
        if (!f.example && f.vars.length) {
          const eye = h("button", { class: "sb-add" }, reveal ? t("Ocultar valores") : t("Mostrar valores"));
          eye.addEventListener("click", () => {
            if (reveal) this.envReveal.delete(f.name);
            else this.envReveal.add(f.name);
            this.render();
          });
          vars.append(eye);
        }
        list.append(vars);
      }
    }
    return this.section(t("Entorno · {dir}", { dir: baseName(env.dir) }), list);
  }

  /** Lo que avisa el shell del panel activo (venv de Python, versión de Node). */
  setShellEnv(env: EnvReport | null): void {
    if (JSON.stringify(env) === JSON.stringify(this.shellEnv)) return;
    this.shellEnv = env;
    if (this.project) this.renderTerminal();
  }

  /** El proyecto de la carpeta actual (lo que muestra la sección "Proyecto"). */
  currentProject(): ProjectInfo | null {
    return this.project;
  }

  /** Cambió el estado de las pruebas de un proyecto. */
  setTests(root: string, state: TestState): void {
    this.tests.set(root, state);
    this.renderTerminal();
  }

  /** Pruebas: correrlas, resumen y las que fallaron (clic abre el archivo en la línea). */
  private testsBlock(p: ProjectInfo): HTMLElement[] {
    if (!p.test_kind) return [];
    const st = this.tests.get(p.root);
    const out: HTMLElement[] = [];
    const head = h("div", { class: "sb-tests-head" });
    const r = st?.results;
    const summary = st?.running
      ? h("span", { class: "sb-tests-sum running" }, t("Corriendo {tool}…", { tool: p.test_kind }))
      : r
        ? h("span", { class: "sb-tests-sum" + (r.failed ? " bad" : " ok") }, `${r.failed ? "✗ " + r.failed : "✓"} · ${t("{n} pasaron", { n: r.passed })}` + (r.skipped ? ` · ${t("{n} omitidas", { n: r.skipped })}` : "") + (r.durationMs !== null ? ` · ${(r.durationMs / 1000).toFixed(1)} s` : ""))
        : h("span", { class: "sb-tests-sum" }, t("Pruebas · {tool}", { tool: p.test_kind }));
    head.append(summary);
    const btn = (label: string, title: string, only: boolean) => {
      const b = h("button", { class: "sb-chip action", title }, label);
      if (st?.running) b.setAttribute("disabled", "");
      b.addEventListener("click", () => this.host.runTests(p, only));
      return b;
    };
    if (r?.failed && r.failures.length) head.append(btn(t("Repetir fallidas"), t("Correr solo las pruebas que fallaron"), true));
    head.append(btn(r ? t("Correr todas") : t("Correr"), t("Correr las pruebas en una pestaña; aquí se ve el resultado"), false));
    out.push(head);
    if (st?.error) out.push(h("p", { class: "sb-warn" }, st.error));
    for (const f of (r?.failures ?? []).slice(0, 30)) {
      const where = !f.file ? "" : f.file.replace(/\\/g, "/").split("/").pop() + (f.line ? `:${f.line}` : "");
      const row = h("button", { class: "sb-row sb-fail", title: `${f.name}\n${f.message}\n${f.file}${f.file && f.line ? ":" + f.line : ""}` },
        h("span", { class: "sb-fail-x", "aria-hidden": "true" }, "✗"),
        h("span", { class: "sb-fail-body" }, h("span", { class: "sb-name" }, f.name), h("span", { class: "sb-detail" }, f.message || where)),
        h("span", { class: "sb-count mono" }, where));
      // Sin archivo (p. ej. no compiló), los detalles están en la pestaña de pruebas.
      if (f.file) row.addEventListener("click", () => this.host.openFileAt(f.file, f.line));
      else row.setAttribute("disabled", "");
      out.push(row);
    }
    return out;
  }

  /** Scripts del proyecto (un clic los corre) y las versiones de Node/Python que pide. */
  private projectSection(): HTMLElement | null {
    const p = this.project;
    if (!p) return null;
    const list = h("div", { class: "sb-list" });
    const chips = h("div", { class: "sb-chips" });
    const live = this.shellEnv;
    if (p.node_pm) chips.append(h("span", { class: "sb-chip" }, p.node_pm));
    if (p.python_pm) chips.append(h("span", { class: "sb-chip" }, p.python_pm));
    for (const l of p.langs) if (!p.runtimes.some((r) => r.kind === l)) chips.append(h("span", { class: "sb-chip" }, LANG_NAMES[l] ?? l));
    for (const r of p.runtimes) {
      const label = LANG_NAMES[r.kind] ?? r.kind;
      const now = r.kind === "node" ? live?.node : r.kind === "python" ? live?.python : undefined;
      // Solo se compara una versión exacta o mayor ("22", "3.12"), no rangos (">=20").
      const off = !!now && /^v?\d+(\.\d+)*$/.test(r.version) && !(now + ".").startsWith(r.version.replace(/^v/, "") + ".");
      const chip = h("span", { class: "sb-chip" + (off ? " warn" : ""), title: off ? t("{file} pide {name} {want}; esta terminal usa {now}", { file: r.file, name: label, want: r.version, now: now! }) : t("Lo pide {file}", { file: r.file }) },
        `${label} ${r.version}` + (off ? ` ≠ ${shortVersion(now!, 2)}` : ""));
      chips.append(chip);
    }
    if (p.venv) {
      const active = !!live?.venv;
      const chip = h("span", { class: "sb-chip" + (active ? " ok" : ""), title: active ? t("Entorno virtual activo en esta terminal") : t("Entorno virtual de Python del proyecto") },
        `${p.venv}${p.venv_python ? " · " + shortVersion(p.venv_python, 2) : ""}${active ? " ✓" : ""}`);
      chips.append(chip);
      if (!active) {
        const sep = isWindows ? "\\" : "/";
        const base = p.root.replace(/[\\/]+$/, "") + sep + p.venv;
        const cmd = isWindows ? `& ${userQuote(base + "\\Scripts\\Activate.ps1")}` : `source ${shellQuote(base + "/bin/activate")}`;
        const act = h("button", { class: "sb-chip action", title: cmd }, t("Activar"));
        act.addEventListener("click", () => this.host.type(cmd + "\r"));
        chips.append(act);
      }
    }
    if (chips.childElementCount) list.append(chips);
    const shown = this.allScripts ? p.scripts : p.scripts.slice(0, 8);
    for (const sc of shown) {
      const row = h("button", { class: "sb-row sb-script", title: `${sc.command}${sc.detail && sc.detail !== sc.command ? "\n" + sc.detail : ""}\n${t("Clic: correrlo en una pestaña nueva")}` },
        h("span", { class: "sb-run", "aria-hidden": "true" }, "▶"),
        h("span", { class: "sb-name mono" }, sc.name),
        h("span", { class: "sb-detail" }, sc.detail || sc.source));
      const here = h("span", { class: "dk-act", role: "button", title: t("Escribirlo en la terminal activa (sin Enter)") }, "⌨");
      here.addEventListener("click", (e) => {
        e.stopPropagation();
        this.host.type(sc.command);
      });
      row.append(here);
      row.addEventListener("click", () => this.host.openTab(p.root, sc.command + "\r"));
      list.append(row);
    }
    if (p.scripts.length > 8) {
      const more = h("button", { class: "sb-add" }, this.allScripts ? t("Ver menos") : t("Ver todos ({n})", { n: p.scripts.length }));
      more.addEventListener("click", () => {
        this.allScripts = !this.allScripts;
        this.render();
      });
      list.append(more);
    }
    const tests = this.testsBlock(p);
    if (tests.length) list.append(h("div", { class: "sb-sub" }, t("Pruebas")), ...tests);
    const hasPython = !!p.python_pm || !!p.venv || p.test_kind === "pytest" || p.runtimes.some((r) => r.kind === "python") || p.scripts.some((x) => ["python", "django", "poe", "pdm", "hatch"].includes(x.source));
    const deps = depCommands({ ...p, hasPython });
    if (deps.length) {
      list.append(h("div", { class: "sb-sub" }, t("Dependencias")));
      const row = h("div", { class: "sb-chips" });
      for (const d of deps) {
        const lang = deps.some((x) => x.lang !== d.lang) ? ` (${LANG_NAMES[d.lang] ?? d.lang})` : "";
        const b = h("button", { class: "sb-chip action soft", title: `${d.command}\n${t("Clic: correrlo en una pestaña nueva")}` }, (d.kind === "outdated" ? t("Desactualizadas") : t("Vulnerabilidades")) + lang);
        b.addEventListener("click", () => this.host.openTab(p.root, d.command + "\r"));
        row.append(b);
      }
      list.append(row);
    }
    if (!p.scripts.length && !chips.childElementCount && !tests.length) return null;
    return this.section(t("Proyecto · {name}", { name: p.name }), list);
  }

  private sshSection(): HTMLElement {
    const list = h("div", { class: "sb-list" });
    for (const host of this.hosts) {
      const saved = this.savedHosts.has(host);
      const row = h("button", { class: "sb-row mono", title: t("Abrir una pestaña con ssh {host}", { host }) + (saved ? "\n" + t("La contraseña del Llavero se escribe sola") : "") }, h("span", { class: "sb-name" }, host));
      const key = h("span", { class: "sb-key" + (saved ? " saved" : ""), role: "button", "aria-label": t("Contraseña de {host}", { host }), title: saved ? t("Contraseña guardada en el Llavero (clic para cambiarla)") : t("Guardar contraseña en el Llavero") }, saved ? "🔒" : "🔑");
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
    const input = h("input", { type: "password", placeholder: saved ? t("Nueva contraseña") : t("Contraseña"), autocomplete: "off", "aria-label": t("Contraseña de {host}", { host }) });
    const save = h("button", { class: "sb-btn primary", type: "submit" }, t("Guardar"));
    const del = saved ? h("button", { class: "sb-btn", type: "button" }, t("Borrar")) : null;
    const note = h("p", { class: "sb-muted" }, t("Se guarda en el Llavero de tu Mac. Terminal Morph la escribe cuando ssh la pide."));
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
