import { backend, isTauri } from "./backend";
import { leaf, leaves, MAX_PANES, neighbor, removePane, splitBlocked, splitPane, type Direction, type LayoutNode, type SplitDir } from "./layout";
import { Pane } from "./pane";
import { DEFAULT_SETTINGS, FONT_SIZE, SettingsStore } from "./settings";
import { SettingsPanel } from "./settings-panel";
import { agentCommand, ai, newId, pendingCount, store as aiStore, type AgentSession } from "./agents";
import { AiPanel, type NewSessionDraft } from "./ai-panel";
import { detectStatus, expandContext, isInside, sessionPorts, type ContextToken, type SessionStatus } from "./session-state";
import { Editor } from "./editor";
import { Review } from "./review";
import { LogViewer, LineSplitter } from "./logview";
import { Palette, fillSnippet, snippetParams, type PaletteItem } from "./palette";
import { HistoryStore, formatDuration, recordMarkdown } from "./history";
import { snippetStore, type Snippet } from "./snippets";
import { THEMES } from "./themes";
import { compareVersions, GITHUB_RELEASES, parseManifest, recentErrors, scrubText, shouldSave } from "./desktop";
import { installerName, updates } from "./updates";
import { deserialize, namedWorkspaces, serialize, workspaceStore, type NamedWorkspace, type SavedTab } from "./workspace";
import { ArchiveStore } from "./archive";
import { setLang, t } from "./i18n";
import { Sidebar } from "./sidebar";
import { DebugPanel } from "./debug-panel";
import { dev, envBadge, parseTestResults, resultExt, runFileCommand, testCommand, type ProjectInfo } from "./devtools";
import { baseName, formatMetrics, localUrl, shellQuote, tools, type Listener, type Metrics } from "./tools";
import { applyUiTheme, resolveTheme } from "./themes";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { Settings } from "./settings";

interface Tab {
  id: number;
  root: LayoutNode<Pane>;
  focused: Pane;
  el: HTMLDivElement;
  /** Si la pestaña es una sesión de IA. */
  sessionId?: string;
  /** Nombre que le puso el usuario (si no, se usa el título del shell). */
  name?: string;
  /** Oculta: fuera de la barra de pestañas, pero sus procesos siguen corriendo. */
  stashed?: boolean;
  /** Shell propio de la pestaña (p. ej. cmd); sin valor = el de Ajustes. */
  shell?: string;
}

const isMac = /Mac|iPhone|iPad/.test(navigator.platform) || navigator.userAgent.includes("Mac OS");

/** Una corrida de pruebas en una pestaña: el proyecto y el archivo del resultado. */
interface TestRun { root: string; project: ProjectInfo; out: string; marker: string; since: number }

export class App {
  private tabs: Tab[] = [];
  private active = -1;
  private nextTabId = 1;
  private tabbar = document.getElementById("tabs")!;
  private panesHost = document.getElementById("panes")!;
  private status = document.getElementById("status")!;
  private settingsPanel: SettingsPanel;
  private sidebar: Sidebar;
  private editor: Editor;
  private debugPanel: DebugPanel;
  private review: Review;
  private logs: LogViewer;
  private palette = new Palette();
  private history = new HistoryStore();
  private aiPanel: AiPanel;
  private sessions: AgentSession[] = aiStore.sessions();
  private metricsTicks = 0;
  /** PID del shell de cada panel (para saber qué puertos y procesos son de cada sesión). */
  private shellPids = new WeakMap<Pane, number>();
  /** Archivos cambiados por sesión. */
  private changeCounts = new Map<string, number>();
  /** Último estado de cada sesión (para avisar cuando pide permiso). */
  private lastStatus = new Map<string, SessionStatus>();
  /** Sesiones que pidieron permiso mientras no se veían. */
  private attention = new Set<string>();
  private metricsText = "";

  constructor(private store: SettingsStore) {
    this.settingsPanel = new SettingsPanel(store);
    this.editor = new Editor(this.panesHost, {
      onChange: () => this.sidebar?.refreshEditor(),
      onHide: () => this.tab?.focused.focus(),
      formatOnSave: () => this.store.get().formatOnSave,
      suggestions: () => this.store.get().suggestions,
      runCommand: (path) => {
        const p = this.sidebar?.currentProject();
        return runFileCommand(path, p && isInside(path, p.root) ? p : null);
      },
      runFile: (path) => void this.runFile(path),
      canDebug: (path) => {
        const p = this.sidebar?.currentProject();
        return DebugPanel.supports(path, p && isInside(path, p.root) ? p : null);
      },
      debugFile: (path) => void this.debugPanel.start(path),
    });
    this.debugPanel = new DebugPanel({
      settings: () => this.store.get(),
      showStop: async (path, line) => {
        this.review?.hide();
        this.logs?.hide();
        await this.editor.showStop(path, line);
      },
      clearStop: () => this.editor.clearStop(),
      openFile: (path, line, col) => void this.editor.open(path, line, col),
    });
    this.editor.addPanel(this.debugPanel.el);
    this.sidebar = new Sidebar({
      openTab: (cwd, input) => this.newTab(cwd, input),
      type: (text) => {
        this.editor.hide();
        this.tab?.focused.input(text);
      },
      openFile: (path) => void this.editor.open(path),
      openSsh: (host, auto) => this.openSsh(host, auto),
      editorFiles: () => this.editor?.openFiles ?? [],
      archived: () => this.archive.list(),
      stashed: () => this.tabs.flatMap((tab, index) => (tab.stashed ? [{ index, name: this.tabName(tab), cwd: tab.focused.cwd, busy: leaves(tab.root).some((p) => Date.now() - p.lastOutput < 3000) }] : [])),
      showStashed: (index) => this.activate(index),
      reopenArchived: (id) => this.reopenArchived(id),
      deleteArchived: (id) => {
        this.archive.remove(id);
        this.sidebar.render();
      },
      openDockerLogs: (name) => this.openDockerLogsFor(name),
      runTests: (p, only) => void this.runTests(p, only),
      openFileAt: (path, line) => void this.editor.open(path, line),
    });
    this.logs = new LogViewer(this.panesHost, () => this.tab?.focused.focus());
    this.review = new Review(this.panesHost, {
      openFile: (path) => {
        this.review.hide();
        void this.editor.open(path);
      },
      onHide: () => this.tab?.focused.focus(),
      onChange: () => this.refreshChangeCounts(),
    });
    this.aiPanel = new AiPanel(
      {
        sessions: () => this.sessions.map((session) => ({ session, status: this.sessionStatus(session), active: this.tab?.sessionId === session.id })),
        startSession: (d) => this.startSession(d),
        openSession: (id) => this.openSession(id),
        reviewSession: (id) => {
          const s = this.sessions.find((x) => x.id === id);
          if (s) {
            this.editor.hide();
            void this.review.open(s);
          }
        },
        closeSession: (id, rm) => this.closeSession(id, rm),
        sendText: async (text) => {
          this.editor.hide();
          this.review.hide();
          const p = this.tab?.focused;
          if (!p) return;
          const full = await this.withContext(text, this.currentSession()?.cwd ?? p.cwd ?? this.sidebar.currentCwd);
          p.term.paste(full);
          p.focus();
        },
        contextDir: () => {
          const s = this.currentSession();
          return s?.worktree?.root ?? s?.cwd ?? this.sidebar.currentCwd;
        },
        forceKill: (pids) => this.forceKill(pids),
        folders: () => this.sidebar.folders(),
        pickFolder: () => this.sidebar.pickFolder(),
      },
      () => this.sidebar.render(),
    );
    this.sidebar.setAiPanel(this.aiPanel);
    document.getElementById("toggle-sidebar")!.addEventListener("click", () => this.sidebar.toggle());
    this.startMetrics();
    window.setTimeout(() => void this.portTick(), 800);
    void tools.homeDir().then((h) => (this.home = h)).catch(() => {});
    window.setTimeout(() => void this.checkUpdates(false, true), 3000);
    window.setInterval(() => void this.checkUpdates(), 24 * 3600 * 1000);
    window.addEventListener("morph:diagnostics", () => void this.exportDiagnostics());
    window.addEventListener("morph:check-updates", () => void this.checkUpdates(true));
    window.addEventListener("morph:install-update", () => void this.installUpdate());
    // Punto en el engranaje y aviso en la barra inferior cuando hay versión nueva.
    updates.subscribe((u) => {
      const gear = document.getElementById("open-settings");
      gear?.classList.toggle("has-update", !!u.info);
      if (gear) gear.title = u.info ? t("Ajustes · versión {v} disponible", { v: u.info.version }) : t("Ajustes (⌘,)");
      this.renderStatus();
    });
    this.applyLook(store.get());
    setLang(store.get().language);
    this.applyStaticTexts();
    let lang = store.get().language;
    let suggestions = store.get().suggestions;
    store.subscribe((s) => {
      if (s.suggestions !== suggestions) {
        suggestions = s.suggestions;
        this.editor.refresh();
      }
      if (s.language !== lang) {
        lang = s.language;
        setLang(lang);
        this.applyStaticTexts();
        this.sidebar.render();
        this.renderTabs();
        this.editor.refresh();
        this.debugPanel.refresh();
        if (this.review.isVisible() && this.review.current) void this.review.open(this.review.current);
      }
      this.applyLook(s);
      this.allPanes().forEach((p) => p.applySettings(s));
      this.debugPanel.applySettings(s);
      this.eco = !shouldSave(s.perfMode, this.onBattery, this.cpuHistory); // fuerza a recalcular
      this.updateEco();
      if (this.lastMetrics) this.showMetrics(this.lastMetrics);
      this.renderStatus();
    });

    // Al volver a la ventana, el proyecto pudo cambiar desde otro programa.
    window.addEventListener("focus", () => this.editor.recheck());

    const plus = document.getElementById("new-tab")!;
    plus.addEventListener("click", () => this.newTab());
    // Clic derecho en "+": elegir con qué shell abrir la pestaña (cmd, PowerShell, WSL…).
    plus.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      this.chooseShellTab();
    });
    void tools.detectShells().then((l) => (this.shellList = l)).catch(() => {});
    // Doble clic en una pestaña: renombrarla. (Se detecta a mano porque el
    // primer clic vuelve a dibujar las pestañas y el navegador pierde el dblclick.)
    let last = { id: -1, at: 0 };
    this.tabbar.addEventListener("mousedown", (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLElement>(".tab");
      if (!btn || e.button !== 0 || (e.target as HTMLElement).closest(".tab-close, .tab-archive, .tab-stash, .tab-rename")) return;
      const tab = this.tabs[Number(btn.dataset.index)];
      if (!tab) return;
      const now = Date.now();
      if (last.id === tab.id && now - last.at < 450) {
        last = { id: -1, at: 0 };
        e.preventDefault();
        setTimeout(() => {
          const label = this.tabbar.querySelector<HTMLElement>(`.tab[data-index="${this.tabs.indexOf(tab)}"] .tab-label`);
          if (label) this.renameTab(tab, label);
        }, 0);
      } else last = { id: tab.id, at: now };
    });
    this.tabbar.addEventListener("pointerdown", (e) => this.dragTab(e));
    document.getElementById("open-settings")!.addEventListener("click", () => this.settingsPanel.open(updates.get().info ? "updates" : undefined));
    window.addEventListener("keydown", (e) => this.onKey(e), { capture: true });
    backend.onExit((id) => {
      const pane = this.allPanes().find((p) => p.ptyId === id);
      if (pane) this.closePane(pane);
    });
    document.body.classList.toggle("mac", isMac);
  }

  /** Textos fijos de index.html (botones de la barra de título). */
  private applyStaticTexts(): void {
    const set = (id: string, label: string, title: string) => {
      const el = document.getElementById(id);
      el?.setAttribute("aria-label", label);
      el?.setAttribute("title", title);
    };
    set("toggle-sidebar", t("Mostrar u ocultar el panel lateral"), t("Panel lateral (⌘B)"));
    set("new-tab", t("Nueva pestaña"), t("Nueva pestaña (⌘T) · clic derecho: elegir shell (cmd, PowerShell…)"));
    set("open-settings", t("Ajustes"), t("Ajustes (⌘,)"));
    document.getElementById("tabs")?.setAttribute("aria-label", t("Pestañas"));
    document.getElementById("sidebar")?.setAttribute("aria-label", t("Panel lateral"));
  }

  async start(): Promise<void> {
    // Ventana abierta al arrastrar una pestaña fuera: trae esa pestaña y no
    // toca las pestañas guardadas (esas son de la ventana principal).
    if (isTauri() && getCurrentWindow().label !== "main") {
      this.persist = false;
      const raw = await invoke<string | null>("take_handoff").catch(() => null);
      const h = raw ? (JSON.parse(raw) as { tab: SavedTab; ptys: (number | null)[]; transcripts: string[] }) : null;
      if (h?.tab) {
        this.restoreTab(h.tab, h.transcripts, h.ptys);
        this.activate(0);
      } else this.newTab();
      return;
    }
    const saved = workspaceStore.load();
    if (saved) {
      this.restoring = true;
      saved.tabs.forEach((t) => this.restoreTab(t));
      this.restoring = false;
      if (this.tabs[saved.active]?.stashed) this.activateVisibleNear(saved.active);
      else this.activate(saved.active);
    } else this.newTab();
    // Al salir de la app los shells se cierran: eso no debe borrar las pestañas guardadas.
    window.addEventListener("beforeunload", () => {
      this.saveNow();
      this.quitting = true;
    });
    // Ojo: no usar onCloseRequested de Tauri. Ese escucha detiene el cierre
    // y luego necesita permiso para destruir la ventana; sin él, en Windows
    // la cruz no cerraba la app. Las pestañas se guardan en cada cambio y en
    // beforeunload, que basta.
  }

  // ---------- Pestañas guardadas ----------

  private restoring = false;
  /** Solo la ventana principal guarda sus pestañas. */
  private persist = true;
  private quitting = false;
  private saveTimer = 0;

  /** Guarda las pestañas (con un pequeño retraso para juntar cambios seguidos). */
  saveWorkspace(): void {
    if (this.restoring || this.quitting) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => this.saveNow(), 300);
  }

  private saveNow(): void {
    if (this.restoring || this.quitting || !this.persist || !this.tabs.length) return;
    clearTimeout(this.saveTimer);
    workspaceStore.save({
      active: Math.max(0, this.active),
      tabs: this.tabs.map((t) => this.savedTab(t)),
    });
  }

  private restoreTab(saved: SavedTab, transcripts: string[] = [], ptys: (number | null)[] = []): void {
    const session = saved.sessionId ? this.sessions.find((x) => x.id === saved.sessionId) : undefined;
    const starts: { pane: Pane; cwd: string | null; input?: string }[] = [];
    const root = deserialize(saved.root, (cwd, i) => {
      const pane = this.createPane(saved.shell);
      // Una sesión de IA retoma su conversación en el primer panel.
      const input = session && i === 0 ? agentCommand(session, "", session.agent !== "otro") + "\r" : undefined;
      starts.push({ pane, cwd: session && i === 0 ? session.cwd : cwd, input });
      return pane;
    });
    const panes = leaves(root);
    const el = document.createElement("div");
    el.className = "tab-content hidden";
    this.panesHost.appendChild(el);
    const tab: Tab = { id: this.nextTabId++, root, focused: panes[Math.min(saved.focus, panes.length - 1)] ?? panes[0], el, sessionId: session?.id, name: saved.name, stashed: saved.stashed, shell: saved.shell };
    this.tabs.push(tab);
    this.renderLayout(tab);
    // Las pestañas restauradas empiezan ocultas: sin WebGL hasta que se muestren.
    starts.forEach((s, i) => {
      s.pane.suspendGpu();
      void s.pane.start(s.cwd ?? undefined, s.input, transcripts[i], ptys[i] ?? undefined);
    });
  }

  private allPanes(): Pane[] {
    return this.tabs.flatMap((t) => leaves(t.root));
  }

  private get tab(): Tab | undefined {
    return this.tabs[this.active];
  }

  private createPane(shell?: string): Pane {
    const pane = new Pane(this.store.get(), {
      onFocus: (p) => this.setFocus(p),
      onCwd: (p) => {
        if (p === this.tab?.focused) this.sidebar.setCwd(p.cwd);
        this.saveWorkspace();
      },
      onTitle: () => this.renderTabs(),
      openFile: (path, line, col) => void this.editor.open(path, line, col),
      onEnv: (p) => {
        this.renderTabs();
        if (p === this.tab?.focused) this.sidebar.setShellEnv(p.env);
      },
      onExit: (p) => this.closePane(p),
      onRecord: (p, r) => {
        this.history.add(r);
        const run = this.testRuns.get(p);
        if (run && r.command.includes(run.marker)) void this.finishTests(p, run);
      },
      commands: () => this.history.list().map((r) => r.command),
    });
    pane.shell = shell ?? "";
    return pane;
  }

  /** Shells instalados (para "Nueva pestaña con…"). */
  private shellList: { name: string; path: string }[] = [];

  /** Lista de shells instalados para abrir una pestaña con uno de ellos. */
  chooseShellTab(): void {
    const cwd = this.tab?.focused.cwd ?? undefined;
    this.palette.open(() => this.shellList.map((sh) => ({ id: "sh:" + sh.path, category: t("Nueva pestaña con…"), title: sh.name, subtitle: sh.path, run: () => void this.newTab(cwd, undefined, sh.path) })));
  }

  newTab(cwd?: string, input?: string, shell?: string): Pane {
    const pane = this.createPane(shell);
    const el = document.createElement("div");
    el.className = "tab-content";
    this.panesHost.appendChild(el);
    const tab: Tab = { id: this.nextTabId++, root: leaf(pane), focused: pane, el, shell: shell || undefined };
    this.tabs.push(tab);
    this.activate(this.tabs.length - 1);
    void pane.start(cwd, input).then(() => pane.focus());
    this.saveWorkspace();
    return pane;
  }

  activate(i: number): void {
    if (i < 0 || i >= this.tabs.length) return;
    if (this.tabs[i].stashed) {
      // Volver a mostrar una pestaña oculta.
      this.tabs[i].stashed = false;
      this.sidebar?.render();
    }
    this.editor?.hide();
    this.active = i;
    this.review?.hide();
    this.logs?.hide();
    this.tabs.forEach((t, j) => {
      t.el.classList.toggle("hidden", j !== i);
      // Solo la pestaña visible usa WebGL; las demás sueltan su contexto (el texto se conserva).
      leaves(t.root).forEach((p) => (j === i ? p.resumeGpu() : p.suspendGpu()));
    });
    this.renderLayout(this.tabs[i]);
    this.renderTabs();
    this.tabs[i].focused.focus();
    this.saveWorkspace();
    this.sidebar?.setCwd(this.tabs[i].focused.cwd);
    this.sidebar?.setShellEnv(this.tabs[i].focused.env);
    if (this.sidebar?.isIaMode) {
      this.sidebar.render();
      this.refreshChangeCounts();
    }
  }

  // ---------- Pruebas y correr archivos ----------

  /** Pestañas donde corren pruebas: el proyecto y el archivo del resultado. */
  private testRuns = new Map<Pane, TestRun>();

  private async runTests(p: ProjectInfo, onlyFailed: boolean): Promise<void> {
    const prev = this.testState.get(p.root);
    const failed = onlyFailed ? (prev?.results ?? null) : null;
    const ext = resultExt(p.test_kind);
    const name = `pruebas-${p.root.replace(/[^A-Za-z0-9]+/g, "-").slice(-40)}.${ext}`;
    let out: string;
    try {
      out = await dev.tempResultPath(name);
    } catch (e) {
      this.setTestState(p.root, { running: false, results: prev?.results ?? null, error: String(e), finishedAt: null });
      return;
    }
    const cmd = testCommand(p, out, failed);
    if (!cmd) return;
    this.setTestState(p.root, { running: true, results: prev?.results ?? null, error: null, finishedAt: null });
    // Se reusa la pestaña de pruebas del proyecto si sigue abierta y libre.
    let pane = [...this.testRuns.entries()].find(([pn, r]) => r.root === p.root && this.allPanes().includes(pn) && !pn.running)?.[0];
    // Maven y Gradle guardan el resultado en el proyecto: se reconocen por el comando.
    const marker = cmd.includes(baseName(out)) ? baseName(out) : cmd;
    const since = Date.now();
    if (pane) {
      this.testRuns.set(pane, { root: p.root, project: p, out, marker, since });
      const i = this.tabs.findIndex((tb) => leaves(tb.root).includes(pane!));
      if (i >= 0) this.activate(i);
      pane.input(cmd + "\r");
    } else {
      pane = this.newTab(p.root, cmd + "\r");
      this.testRuns.set(pane, { root: p.root, project: p, out, marker, since });
      const tab = this.tabs.find((tb) => tb.focused === pane);
      if (tab) {
        tab.name = t("Pruebas · {name}", { name: p.name });
        this.renderTabs();
      }
    }
  }

  private testState = new Map<string, import("./sidebar").TestState>();

  private setTestState(root: string, st: import("./sidebar").TestState): void {
    this.testState.set(root, st);
    this.sidebar.setTests(root, st);
  }

  /** Terminó la corrida: leer el resultado y mostrarlo en el panel lateral. */
  private async finishTests(_p: Pane, run: TestRun): Promise<void> {
    const prev = this.testState.get(run.root);
    let results = null;
    let error: string | null = null;
    try {
      const text = await dev.readResult(run.out, run.project, run.since);
      results = parseTestResults(text, run.project);
      if (!results) error = t("No se pudo leer el resultado de las pruebas.");
    } catch {
      error = t("Las pruebas no dejaron resultado (¿falló el comando?). Mira la pestaña de pruebas.");
    }
    this.setTestState(run.root, { running: false, results: results ?? prev?.results ?? null, error, finishedAt: Date.now() });
    if (results) this.flashStatus(results.failed ? t("Pruebas: {n} fallaron", { n: results.failed }) : t("Pruebas: todas pasaron ({n})", { n: results.passed }));
  }

  /** ▶ del editor: corre el archivo en una pestaña nueva desde la carpeta de su proyecto. */
  private async runFile(path: string): Promise<void> {
    const dir = path.replace(/[\\/][^\\/]*$/, "") || "/";
    const p = await dev.projectScan(dir);
    const cmd = runFileCommand(path, p ?? { root: dir, node_pm: null, python_pm: null });
    if (!cmd) return;
    this.editor.hide();
    this.newTab(p?.root ?? dir, cmd + "\r");
  }

  // ---------- Sesiones de IA ----------

  private saveSessions(): void {
    aiStore.saveSessions(this.sessions);
  }

  private sessionStatus(s: AgentSession): SessionStatus {
    const tab = this.tabs.find((t) => t.sessionId === s.id);
    if (!tab) return "cerrada";
    const panes = leaves(tab.root);
    const last = Math.max(...panes.map((p) => p.lastOutput));
    // El primer panel es el del agente.
    const agent = panes[0];
    return detectStatus({
      open: true,
      busy: Date.now() - last < 2500,
      tail: agent.screenTail(),
      lastExit: agent.lastExit,
      changes: this.changeCounts.get(s.id),
    });
  }

  private currentSession(): AgentSession | undefined {
    const id = this.tab?.sessionId;
    return id ? this.sessions.find((x) => x.id === id) : undefined;
  }

  /** Cambia @git-diff, @git-status, @tree y @last-error por su contenido. */
  private withContext(text: string, dir: string | null | undefined): Promise<string> {
    return expandContext(text, async (k: ContextToken) => {
      if (k === "last-error") {
        const panes = [this.tab?.focused, ...this.allPanes()].filter((p): p is Pane => !!p);
        const fails = panes.map((p) => p.lastFailed()).filter((r) => !!r).sort((a, b) => b!.startedAt - a!.startedAt);
        const r = fails[0];
        if (!r) return t("(no hay comandos fallidos recientes)");
        return `$ ${r.command}\n# ${r.cwd ?? ""} · exit ${r.exitCode}\n${r.output}`;
      }
      if (!dir) throw new Error(t("sin carpeta"));
      return tools.contextSnippet(dir, k);
    });
  }

  /** Procesos escuchando en puertos que pertenecen a una pestaña. */
  private tabPorts(tab: Tab): Listener[] {
    const s = tab.sessionId ? this.sessions.find((x) => x.id === tab.sessionId) : undefined;
    const pids = leaves(tab.root).map((p) => this.shellPids.get(p)).filter((x): x is number => x !== undefined);
    return sessionPorts(this.sidebar.listeners, pids, s?.worktree?.path);
  }

  /** PIDs de los shells de una pestaña (se piden a Rust la primera vez). */
  private async tabPids(tab: Tab): Promise<number[]> {
    await this.loadPids(leaves(tab.root));
    return leaves(tab.root).map((p) => this.shellPids.get(p)).filter((x): x is number => x !== undefined);
  }

  private async loadPids(panes: Pane[]): Promise<void> {
    const missing = panes.filter((p) => p.ptyId !== null && !this.shellPids.has(p));
    if (!missing.length) return;
    const map = await tools.ptyPids(missing.map((p) => p.ptyId!)).catch(() => ({}) as Record<number, number>);
    for (const p of missing) {
      const pid = map[p.ptyId!];
      if (pid) this.shellPids.set(p, pid);
    }
  }

  private async forceKill(pids: number[]): Promise<void> {
    for (const pid of pids) await tools.portKill(pid).catch(() => {});
    await this.portTick(true);
    this.aiPanel.setNotice(null);
    this.sidebar.render();
  }

  private portsBusy = false;
  /** Puertos cada 3 s, solo si hay sesiones de IA abiertas o se ve la lista de puertos. */
  private async portTick(force = false): Promise<void> {
    const sessionTabs = this.tabs.filter((t) => t.sessionId);
    if (this.portsBusy || (!force && !sessionTabs.length && !this.sidebar.wantsPorts) || document.hidden) return;
    this.portsBusy = true;
    try {
      await this.loadPids(sessionTabs.flatMap((t) => leaves(t.root)));
      await this.sidebar.refreshPorts();
      this.updateTabBadges();
    } finally {
      this.portsBusy = false;
    }
  }

  /** Estado, puertos y cambios de las pestañas de IA, sin redibujar la barra. */
  private updateTabBadges(): void {
    for (const el of this.tabbar.querySelectorAll<HTMLElement>(".tab")) {
      const tab = this.tabs[Number(el.dataset.index)];
      if (tab) this.fillBadges(el, tab);
    }
  }

  private fillBadges(el: HTMLElement, tab: Tab): void {
    const box = el.querySelector<HTMLElement>(".tab-badges");
    if (!box) return;
    const s = tab.sessionId ? this.sessions.find((x) => x.id === tab.sessionId) : undefined;
    const parts: HTMLElement[] = [];
    if (s) {
      const status = this.sessionStatus(s);
      const prev = this.lastStatus.get(s.id);
      this.lastStatus.set(s.id, status);
      const isActive = this.tab === tab;
      if (status === "esperando aprobación" && prev !== undefined && prev !== status && !isActive) this.attention.add(s.id);
      if (isActive || status !== "esperando aprobación") this.attention.delete(s.id);
      el.classList.toggle("attention", this.attention.has(s.id));
      const dot = el.querySelector(".tab-state");
      dot?.setAttribute("data-status", status);
      dot?.setAttribute("title", t(status));
      const n = this.changeCounts.get(s.id) ?? 0;
      if (n > 0 && status !== "trabajando") {
        const b = document.createElement("span");
        b.className = "tab-badge review";
        b.setAttribute("role", "button");
        b.textContent = t("Revisar {n}", { n });
        b.title = t("Revisar los {n} archivos que cambió la sesión", { n });
        b.addEventListener("click", (e) => {
          e.stopPropagation();
          this.editor.hide();
          void this.review.open(s);
        });
        parts.push(b);
      }
    }
    const env = envBadge(tab.focused.env);
    if (env) {
      const b = document.createElement("span");
      b.className = "tab-badge env";
      b.textContent = env;
      const e = tab.focused.env!;
      b.title = [e.venv ? t("Python {v} del entorno {venv}", { v: e.python ?? "", venv: e.venv }) : e.python ? `Python ${e.python}` : "", e.node ? `Node ${e.node}` : ""].filter(Boolean).join("\n");
      parts.push(b);
    }
    const ports = this.tabPorts(tab);
    for (const l of ports.slice(0, 2)) {
      const b = document.createElement("span");
      b.className = "tab-badge port";
      b.setAttribute("role", "button");
      b.title = `${localUrl(l.port)} · ${l.name} · PID ${l.pid}\n${t("Clic: abrir en el navegador")}`;
      b.textContent = `:${l.port}`;
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        void tools.openLocal(localUrl(l.port)).catch(() => {});
      });
      const x = document.createElement("span");
      x.className = "tab-badge-x";
      x.textContent = "×";
      x.title = t("Detener el proceso de :{port}", { port: l.port });
      x.addEventListener("click", (e) => {
        e.stopPropagation();
        void tools.portKill(l.pid).catch(() => {}).then(() => this.portTick(true));
      });
      b.append(x);
      parts.push(b);
    }
    if (ports.length > 2) {
      const more = document.createElement("span");
      more.className = "tab-badge port";
      more.textContent = `+${ports.length - 2}`;
      more.title = ports.slice(2).map((l) => `:${l.port} ${l.name}`).join("\n");
      parts.push(more);
    }
    box.replaceChildren(...parts);
  }

  private async startSession(d: NewSessionDraft): Promise<void> {
    let worktree;
    if (d.worktree) {
      try {
        worktree = await ai.createWorktree(d.dir, d.name);
      } catch (e) {
        const msg = String(e);
        throw new Error(/not a git repository|no es un repositorio/i.test(msg)
          ? t("Esa carpeta no es un repo de git. Quita la copia aislada o elige un repo.")
          : t("No se pudo crear la copia aislada: {e}", { e: msg }));
      }
    }
    const s: AgentSession = {
      id: newId(),
      name: d.name,
      agent: d.agent,
      command: d.agent === "otro" ? d.command?.trim() : undefined,
      cwd: worktree?.path ?? d.dir,
      perm: d.perm,
      worktree,
      created: Date.now(),
    };
    this.sessions.push(s);
    this.saveSessions();
    const prompt = await this.withContext(d.prompt, s.cwd);
    this.openSessionTab(s, prompt, false);
  }

  private openSessionTab(s: AgentSession, prompt: string, resume: boolean): void {
    this.newTab(s.cwd, agentCommand(s, prompt, resume) + "\r");
    const tab = this.tab!;
    tab.sessionId = s.id;
    this.renderTabs();
    this.sidebar.render();
  }

  private openSession(id: string): void {
    const i = this.tabs.findIndex((t) => t.sessionId === id);
    if (i >= 0) return this.activate(i);
    const s = this.sessions.find((x) => x.id === id);
    if (s) this.openSessionTab(s, "", s.agent !== "otro"); // retoma la conversación anterior
  }

  private async closeSession(id: string, removeWorktree: boolean): Promise<void> {
    const s = this.sessions.find((x) => x.id === id);
    if (!s) return;
    // 1. Terminar todos sus procesos (servidores, watchers…), de los hijos hacia arriba.
    const pids = (await Promise.all(this.tabs.filter((x) => x.sessionId === id).map((x) => this.tabPids(x)))).flat();
    await tools.killSessionProcs(pids, s.worktree?.path).catch(() => 0);
    // 2. Cerrar las pestañas (y sus PTY).
    for (let i = this.tabs.length - 1; i >= 0; i--) if (this.tabs[i].sessionId === id) this.closeTab(i, true);
    // 3. Borrar la copia aislada y su rama.
    if (removeWorktree && s.worktree) {
      await new Promise((r) => setTimeout(r, 300));
      await ai.removeWorktree(s.worktree);
    }
    this.changeCounts.delete(id);
    this.lastStatus.delete(id);
    // 4. Si algo siguió escuchando en un puerto desde esa carpeta, avisar.
    const dir = s.worktree?.path;
    if (dir) {
      window.setTimeout(async () => {
        await this.portTick(true);
        const left = this.sidebar.listeners.filter((l) => l.cwd && isInside(l.cwd, dir));
        if (left.length) {
          this.aiPanel.setNotice({
            text: t("Siguen procesos de «{name}»: {list}", { name: s.name, list: left.map((l) => `${l.name} :${l.port}`).join(", ") }),
            pids: left.map((l) => l.pid),
          });
          this.sidebar.render();
        }
      }, 2000);
    }
    if (this.review.current?.id === id) this.review.hide();
    this.sessions = this.sessions.filter((x) => x !== s);
    this.saveSessions();
    this.sidebar.render();
  }

  private countsBusy = false;
  /** Cuántos archivos cambió la sesión activa (para el botón «Revisar cambios»). */
  private refreshChangeCounts(): void {
    if (this.countsBusy) return;
    // Sesiones con pestaña abierta que no están imprimiendo (mientras trabajan, los archivos cambian a cada rato).
    const list = this.sessions.filter((s) => {
      const tab = this.tabs.find((x) => x.sessionId === s.id);
      return tab && Date.now() - Math.max(...leaves(tab.root).map((p) => p.lastOutput)) > 2500;
    });
    if (!list.length) return;
    this.countsBusy = true;
    void (async () => {
      for (const s of list) {
        const c = await ai.changes(s.cwd, s.worktree?.base).catch(() => null);
        if (c) this.changeCounts.set(s.id, pendingCount(c));
      }
    })()
      .then(() => {
        this.sidebar.liveUpdate(this.changeCounts);
        this.updateTabBadges();
      })
      .finally(() => (this.countsBusy = false));
  }

  split(dir: SplitDir): void {
    const tab = this.tab;
    if (!tab) return;
    const r = tab.focused.el.getBoundingClientRect();
    const blocked = splitBlocked(leaves(tab.root).length, { width: r.width, height: r.height }, dir);
    if (blocked) {
      this.flashStatus(blocked === "max" ? t("Máximo {n} paneles por pestaña", { n: MAX_PANES }) : t("No cabe otro panel aquí: agranda la ventana o abre otra pestaña"));
      return;
    }
    const pane = this.createPane(tab.shell); // mismo shell que la pestaña
    const cwd = tab.focused.cwd ?? undefined; // el panel nuevo abre en la misma carpeta
    tab.root = splitPane(tab.root, tab.focused, pane, dir);
    tab.focused = pane;
    this.renderLayout(tab);
    void pane.start(cwd).then(() => pane.focus());
  }

  closePane(pane: Pane): void {
    const ti = this.tabs.findIndex((t) => leaves(t.root).includes(pane));
    if (ti < 0) return;
    const tab = this.tabs[ti];
    const siblings = leaves(tab.root);
    const idx = siblings.indexOf(pane);
    const root = removePane(tab.root, pane);
    pane.dispose();
    if (!root) {
      this.closeTab(ti);
      return;
    }
    tab.root = root;
    if (tab.focused === pane) {
      const rest = leaves(root);
      tab.focused = rest[Math.min(idx, rest.length - 1)] ?? rest[0];
    }
    this.renderLayout(tab);
    if (ti === this.active) tab.focused.focus();
    this.renderTabs();
  }

  closeTab(i: number, procsDone = false): void {
    const [tab] = this.tabs.splice(i, 1);
    // Una sesión de IA no deja servidores ni watchers huérfanos al cerrar su pestaña.
    if (tab.sessionId && !procsDone) {
      const pids = leaves(tab.root).map((p) => this.shellPids.get(p)).filter((x): x is number => x !== undefined);
      if (pids.length) void tools.killSessionProcs(pids).catch(() => 0);
    }
    leaves(tab.root).forEach((p) => p.dispose());
    tab.el.remove();
    this.saveWorkspace();
    if (this.tabs.length === 0) {
      this.active = -1;
      if (!this.persist) return void getCurrentWindow().close(); // ventana extra sin pestañas: se cierra
      this.newTab();
      return;
    }
    const next = i < this.active ? this.active - 1 : i === this.active ? Math.min(i, this.tabs.length - 1) : this.active;
    if (this.tabs[next]?.stashed) this.activateVisibleNear(next);
    else this.activate(next);
  }

  /** Activa la pestaña visible más cercana a `i`; si todas están ocultas, abre una nueva. */
  private activateVisibleNear(i: number): void {
    for (let d = 0; d < this.tabs.length; d++) {
      for (const j of [i - d, i + d]) {
        if (j >= 0 && j < this.tabs.length && !this.tabs[j].stashed) return this.activate(j);
      }
    }
    this.active = -1;
    this.newTab();
  }

  /** Oculta la pestaña sin cerrarla: sus procesos siguen corriendo. */
  stashTab(i: number): void {
    const tab = this.tabs[i];
    if (!tab) return;
    tab.stashed = true;
    tab.el.classList.add("hidden");
    if (i === this.active) this.activateVisibleNear(i);
    else this.renderTabs();
    this.sidebar.render();
    this.saveWorkspace();
  }

  private tabName(tab: Tab): string {
    const session = tab.sessionId ? this.sessions.find((x) => x.id === tab.sessionId) : undefined;
    return tab.name ?? (session ? `✦ ${session.name}` : tab.focused.title);
  }

  private setFocus(p: Pane): void {
    const tab = this.tabs.find((t) => leaves(t.root).includes(p));
    if (!tab || tab.focused === p) return;
    tab.focused = p;
    leaves(tab.root).forEach((x) => x.el.classList.toggle("focused", x === p));
    this.renderTabs();
    if (tab === this.tab) {
      this.sidebar.setCwd(p.cwd);
      this.sidebar.setShellEnv(p.env);
    }
    this.saveWorkspace();
  }

  private moveFocus(dir: Direction): void {
    const tab = this.tab;
    if (!tab) return;
    const others = leaves(tab.root).filter((p) => p !== tab.focused).map((pane) => ({ pane, rect: pane.el.getBoundingClientRect() }));
    const next = neighbor(tab.focused.el.getBoundingClientRect(), others, dir);
    if (next) next.focus();
  }

  // ---------- Dibujo ----------

  private renderLayout(tab: Tab): void {
    const build = (node: LayoutNode<Pane>): HTMLElement => {
      if (node.kind === "leaf") return node.pane.el;
      const box = document.createElement("div");
      box.className = `split ${node.dir}`;
      const a = document.createElement("div");
      const b = document.createElement("div");
      a.className = b.className = "split-child";
      const setRatio = () => {
        a.style.flex = `${node.ratio} 1 0`;
        b.style.flex = `${1 - node.ratio} 1 0`;
      };
      setRatio();
      a.appendChild(build(node.a));
      b.appendChild(build(node.b));
      const divider = document.createElement("div");
      divider.className = "divider";
      divider.setAttribute("role", "separator");
      divider.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        divider.setPointerCapture(e.pointerId);
        document.body.classList.add(node.dir === "row" ? "resizing-col" : "resizing-row");
        const rect = box.getBoundingClientRect();
        const move = (ev: PointerEvent) => {
          const r = node.dir === "row" ? (ev.clientX - rect.left) / rect.width : (ev.clientY - rect.top) / rect.height;
          node.ratio = Math.min(0.9, Math.max(0.1, r));
          setRatio();
        };
        const up = () => {
          divider.removeEventListener("pointermove", move);
          divider.removeEventListener("pointerup", up);
          document.body.classList.remove("resizing-col", "resizing-row");
          this.saveWorkspace();
        };
        divider.addEventListener("pointermove", move);
        divider.addEventListener("pointerup", up);
      });
      divider.addEventListener("dblclick", () => {
        node.ratio = 0.5;
        setRatio();
      });
      box.append(a, divider, b);
      return box;
    };
    const panes = leaves(tab.root);
    tab.el.replaceChildren(build(tab.root));
    tab.el.classList.toggle("multi", panes.length > 1);
    panes.forEach((p) => {
      p.el.classList.toggle("focused", p === tab.focused);
      p.scheduleFit();
    });
    this.saveWorkspace();
  }

  /** Cambia el nombre de una pestaña en su lugar; vacío = volver al título del shell. */
  private renameTab(tab: Tab, label: HTMLElement): void {
    const input = document.createElement("input");
    input.className = "tab-rename";
    input.value = tab.name ?? label.textContent?.replace(/ · \d+$/, "") ?? "";
    input.maxLength = 60;
    input.setAttribute("aria-label", t("Nombre de la pestaña"));
    let done = false;
    this.renaming = true;
    const finish = (save: boolean) => {
      if (done) return;
      done = true;
      this.renaming = false;
      if (save) tab.name = input.value.trim() || undefined;
      this.renderTabs();
      this.saveWorkspace();
      tab.focused.focus();
    };
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") finish(true);
      else if (e.key === "Escape") finish(false);
    });
    // La pestaña es un botón: que Espacio escriba un espacio en vez de "pulsarlo".
    input.addEventListener("keyup", (e) => {
      e.stopPropagation();
      if (e.key === " ") e.preventDefault();
    });
    input.addEventListener("blur", () => finish(true));
    input.addEventListener("click", (e) => e.stopPropagation());
    label.replaceWith(input);
    input.focus();
    input.select();
  }

  private renaming = false;
  private archive = new ArchiveStore();

  private savedTab(tab: Tab): SavedTab {
    return {
      root: serialize(tab.root, (p) => p.cwd),
      focus: Math.max(0, leaves(tab.root).indexOf(tab.focused)),
      sessionId: tab.sessionId,
      name: tab.name,
      stashed: tab.stashed || undefined,
      shell: tab.shell || undefined,
    };
  }

  /** Guarda la pestaña (con lo que muestra) en "Archivadas" y la cierra. */
  archiveTab(i: number): void {
    const tab = this.tabs[i];
    if (!tab) return;
    const session = tab.sessionId ? this.sessions.find((x) => x.id === tab.sessionId) : undefined;
    const name = tab.name ?? (session ? `✦ ${session.name}` : tab.focused.title);
    this.archive.add({
      id: newId(),
      name,
      archivedAt: Date.now(),
      tab: this.savedTab(tab),
      transcripts: leaves(tab.root).map((p) => p.snapshot()),
    });
    this.closeTab(i);
    this.sidebar.render();
  }

  /** Vuelve a abrir una pestaña archivada, con su texto anterior atenuado. */
  private reopenArchived(id: string): void {
    const item = this.archive.take(id);
    if (!item) return;
    this.restoreTab({ ...item.tab, name: item.tab.name ?? item.name }, item.transcripts);
    this.activate(this.tabs.length - 1);
    this.sidebar.render();
    this.saveWorkspace();
  }

  private renderTabs(): void {
    if (this.renaming) return; // no borrar el cuadro de texto mientras se escribe el nombre
    const frag = document.createDocumentFragment();
    this.tabs.forEach((tab, i) => {
      if (tab.stashed) return;
      const t_ = tab;
      const btn = document.createElement("button");
      btn.className = "tab" + (i === this.active ? " active" : "") + (tab === this.dragged ? " dragging" : "") + (tab === this.dragged && this.tearing ? " tearing" : "");
      const label = document.createElement("span");
      label.className = "tab-label";
      const n = leaves(t_.root).length;
      const session = t_.sessionId ? this.sessions.find((x) => x.id === t_.sessionId) : undefined;
      label.textContent = (t_.name ?? (session ? `✦ ${session.name}` : t_.focused.title)) + (n > 1 ? ` · ${n}` : "");
      btn.title = t_.name ? `${t_.name} — ${t_.focused.title}\n${t("Doble clic para renombrar")}` : `${t_.focused.title}\n${t("Doble clic para renombrar")}`;
      btn.dataset.index = String(i);
      if (session) {
        btn.classList.add("ai");
        const dot = document.createElement("span");
        dot.className = "tab-state";
        dot.setAttribute("aria-hidden", "true");
        btn.append(dot);
      }
      const close = document.createElement("span");
      close.className = "tab-close";
      close.setAttribute("aria-label", t("Cerrar pestaña"));
      close.textContent = "×";
      close.addEventListener("click", (e) => {
        e.stopPropagation();
        this.closeTab(i);
      });
      const arch = document.createElement("span");
      arch.className = "tab-archive";
      arch.setAttribute("role", "button");
      arch.setAttribute("aria-label", t("Archivar pestaña"));
      arch.title = t("Archivar pestaña (la puedes reabrir desde el panel lateral)");
      arch.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9M10 13h4"/></svg>';
      arch.addEventListener("click", (e) => {
        e.stopPropagation();
        this.archiveTab(i);
      });
      const stash = document.createElement("span");
      stash.className = "tab-archive tab-stash";
      stash.setAttribute("role", "button");
      stash.setAttribute("aria-label", t("Ocultar pestaña"));
      stash.title = t("Ocultar pestaña (sigue corriendo; la recuperas desde el panel lateral)");
      stash.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/></svg>';
      stash.addEventListener("click", (e) => {
        e.stopPropagation();
        this.stashTab(i);
      });
      const badges = document.createElement("span");
      badges.className = "tab-badges";
      btn.append(label, badges, stash, arch, close);
      this.fillBadges(btn, t_);
      btn.addEventListener("click", () => this.activate(i));
      btn.addEventListener("auxclick", (e) => e.button === 1 && this.closeTab(i));
      frag.appendChild(btn);
    });
    this.tabbar.replaceChildren(frag);
    this.renderStatus();
  }

  // ---------- Arrastrar pestañas ----------

  private dragged?: Tab;
  private tearing = false;

  /** Arrastrar una pestaña la reordena; soltarla fuera de la ventana (o lejos de la barra) la pasa a una ventana nueva. */
  private dragTab(e: PointerEvent): void {
    const target = e.target as HTMLElement;
    const btn = target.closest<HTMLElement>(".tab");
    if (!btn || e.button !== 0 || this.renaming || target.closest(".tab-close, .tab-archive, .tab-rename")) return;
    const tab = this.tabs[Number(btn.dataset.index)];
    if (!tab) return;
    const x0 = e.clientX;
    const y0 = e.clientY;
    const canTear = isTauri() && !tab.sessionId && this.tabs.filter((x) => !x.stashed).length > 1;
    const away = (ev: PointerEvent) => {
      if (!canTear) return false;
      const bar = this.tabbar.getBoundingClientRect();
      const outside = ev.clientX < 0 || ev.clientY < 0 || ev.clientX > window.innerWidth || ev.clientY > window.innerHeight;
      return outside || ev.clientY > bar.bottom + 80;
    };
    const move = (ev: PointerEvent) => {
      if (!this.dragged) {
        if (Math.abs(ev.clientX - x0) < 6 && Math.abs(ev.clientY - y0) < 6) return;
        this.dragged = tab;
        this.tabbar.setPointerCapture(ev.pointerId);
        document.body.classList.add("dragging-tab");
      }
      // Cruzar la mitad de la pestaña vecina las intercambia.
      const over = [...this.tabbar.querySelectorAll<HTMLElement>(".tab")].find((el) => {
        const r = el.getBoundingClientRect();
        return ev.clientX >= r.left && ev.clientX < r.right;
      });
      const other = over ? this.tabs[Number(over.dataset.index)] : undefined;
      if (other && other !== tab) {
        const from = this.tabs.indexOf(tab);
        const to = this.tabs.indexOf(other);
        const r = over!.getBoundingClientRect();
        const mid = r.left + r.width / 2;
        if ((from < to && ev.clientX > mid) || (from > to && ev.clientX < mid)) {
          const current = this.tab;
          this.tabs.splice(from, 1);
          this.tabs.splice(to, 0, tab);
          if (current) this.active = this.tabs.indexOf(current);
        }
      }
      this.tearing = away(ev);
      this.renderTabs();
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      if (!this.dragged) return;
      document.body.classList.remove("dragging-tab");
      const tear = ev.type === "pointerup" && away(ev);
      this.dragged = undefined;
      this.tearing = false;
      this.renderTabs();
      this.saveWorkspace();
      if (tear) void this.tearOff(tab, ev.screenX, ev.screenY);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  }

  /** Pasa la pestaña (con sus shells corriendo) a una ventana nueva en (x, y). */
  private async tearOff(tab: Tab, x: number, y: number): Promise<void> {
    const panes = leaves(tab.root);
    const payload = JSON.stringify({ tab: this.savedTab(tab), ptys: panes.map((p) => p.ptyId), transcripts: panes.map((p) => p.snapshot()) });
    try {
      await invoke("open_window", { payload, x: Math.max(0, x - 120), y: Math.max(0, y - 20) });
    } catch (e) {
      console.error(e);
      return;
    }
    const i = this.tabs.indexOf(tab);
    if (i < 0) return;
    panes.forEach((p) => p.detach()); // los shells siguen vivos en la otra ventana
    this.closeTab(i, true);
  }

  private renderStatus(): void {
    const s = this.store.get();
    const m = isMac ? "⌘" : "Ctrl+Shift+";
    const left = document.createElement("span");
    const ws = namedWorkspaces.current();
    const palette = isMac ? "⌘K" : "Ctrl+Shift+P";
    left.textContent = `${ws ? `▣ ${ws} · ` : ""}${t(resolveTheme(s.theme, s.customThemes).name)} · ${s.fontFamily} ${s.fontSize}px   ·   ${t("{p} comandos", { p: palette })}  ${t("{m}T pestaña  {m}D dividir  {m}B panel  {m}, ajustes", { m })}`;
    const right = document.createElement("span");
    right.className = "metrics";
    right.textContent = this.metricsText;
    const extra: HTMLElement[] = [];
    if (this.flashText) {
      const f = document.createElement("span");
      f.className = "status-flash";
      f.textContent = this.flashText;
      extra.push(f);
    }
    const upd = updates.get().info;
    if (upd) {
      const u = document.createElement("button");
      u.className = "status-update";
      u.textContent = t("↑ Versión {v} disponible", { v: upd.version });
      u.title = t("Abre Ajustes › Actualizaciones");
      u.addEventListener("click", () => this.settingsPanel.open("updates"));
      extra.push(u);
    }
    if (this.eco) {
      const e = document.createElement("span");
      e.className = "status-eco";
      e.textContent = t("Ahorro");
      e.title = this.onBattery ? t("Usando la batería: menos lecturas y sin animaciones") : t("Perfil de ahorro: menos lecturas y sin animaciones");
      extra.push(e);
    }
    this.status.replaceChildren(left, ...extra, right);
  }

  // ---------- Atajos ----------

  private onKey(e: KeyboardEvent): void {
    if (this.settingsPanel.isOpen() || this.palette.isOpen()) return;
    if (this.logs.isVisible() && e.key === "Escape") {
      this.logs.hide();
      e.preventDefault();
      return;
    }
    if (this.review.isVisible() && e.key === "Escape") {
      this.review.hide();
      e.preventDefault();
      return;
    }
    if (this.editor.isVisible() && this.onEditorKey(e)) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    // Ctrl+Tab / Ctrl+Shift+Tab: siguiente / anterior pestaña.
    if (e.ctrlKey && !e.metaKey && e.key === "Tab") {
      this.cycleTab(e.shiftKey ? -1 : 1);
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    const mod = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && e.shiftKey;
    if (!mod) return;
    // Se mira la tecla y también su posición física (e.code), para que los
    // atajos funcionen con Shift y con teclados en español.
    const k = e.key.toLowerCase();
    const is = (letter: string) => k === letter || e.code === `Key${letter.toUpperCase()}`;
    const digit = /^Digit([0-9])$/.exec(e.code)?.[1] ?? (/^[0-9]$/.test(k) ? k : null);
    const tab = this.tab;
    let handled = true;
    if (e.altKey && k.startsWith("arrow")) {
      this.moveFocus(({ arrowleft: "left", arrowright: "right", arrowup: "up", arrowdown: "down" } as const)[k as "arrowleft"]);
    } else if (is("t")) this.newTab(tab?.focused.cwd ?? undefined);
    else if (is("b")) this.sidebar.toggle();
    else if (is("i")) this.sidebar.showMode(this.sidebar.isIaMode ? "terminal" : "ia");
    else if (is("a") && e.shiftKey) this.archiveTab(this.active);
    else if (is("h") && e.shiftKey) this.stashTab(this.active);
    else if (is("l") && e.shiftKey) this.openPaneLogs();
    else if (e.key === "Enter" && e.shiftKey) this.toggleZen();
    else if (is("w")) tab && this.closePane(tab.focused);
    else if (is("d")) this.split(e.shiftKey && isMac ? "column" : "row");
    else if (is("e") && !isMac) this.split("column");
    else if (e.code === "BracketLeft" && e.shiftKey) this.cycleTab(-1);
    else if (e.code === "BracketRight" && e.shiftKey && isMac) this.cycleTab(1);
    else if (digit === "0") this.store.update({ fontSize: DEFAULT_SETTINGS.fontSize });
    else if (digit) {
      const visible = this.visibleTabs();
      const target = visible[digit === "9" ? visible.length - 1 : Number(digit) - 1];
      if (target !== undefined) this.activate(target);
    }
    else if (k === "," || e.code === "Comma") this.settingsPanel.open();
    else if (k === "=" || k === "+" || e.code === "Equal" || e.code === "NumpadAdd") this.bumpFont(1);
    else if (k === "-" || e.code === "Minus" || e.code === "NumpadSubtract") this.bumpFont(-1);
    // ⌘K paleta (en Mac); limpiar pasa a ⌘⇧K. En Windows: Ctrl+Shift+P paleta, Ctrl+Shift+K limpiar.
    else if (is("k") && isMac && !e.shiftKey) this.openPalette();
    else if (is("k")) tab?.focused.clear();
    else if (is("p")) this.openPalette();
    else if (is("f") && e.shiftKey) this.openPalette(["history"]);
    else if (is("c") && tab?.focused.term.hasSelection()) void navigator.clipboard.writeText(tab.focused.term.getSelection());
    else handled = false; // ⌘V y demás siguen su camino normal
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  /** Atajos mientras se ve el editor: ⌘S guarda, ⌘W cierra el archivo, Esc vuelve a la terminal. */
  private onEditorKey(e: KeyboardEvent): boolean {
    const mod = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey;
    const k = e.key.toLowerCase();
    // F5 siempre es nuestra: en Windows recargaría la ventana.
    if (e.key === "F5" && !mod && !e.altKey) {
      if (e.shiftKey) this.debugPanel.stop();
      else if (this.debugPanel.active) this.debugPanel.togglePause();
      else void this.editor.debugCurrent();
      return true;
    }
    if (this.debugPanel.paused && !mod && !e.altKey && (e.key === "F10" || e.key === "F11")) {
      this.debugPanel.step(e.key === "F10" ? "over" : e.shiftKey ? "out" : "in");
      return true;
    }
    // En la terminal y los campos del depurador, Esc es suya.
    if (e.key === "Escape" && this.debugPanel.hasFocus()) return false;
    if (mod && (k === "s" || e.code === "KeyS")) void this.editor.save();
    else if (mod && (k === "w" || e.code === "KeyW")) this.editor.closeCurrent();
    else if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector(".cm-panel, .cm-tooltip-autocomplete")) this.editor.hide();
    else return false;
    return true;
  }

  /** Visor de logs sobre la salida del panel activo (lo que ya hay y lo que vaya saliendo). */
  private openPaneLogs(): void {
    const pane = this.tab?.focused;
    const tab = this.tab;
    if (!pane || !tab) return;
    if (this.logs.isVisible()) return this.logs.hide();
    this.editor.hide();
    this.review.hide();
    void this.logs.open({
      title: this.tabName(tab),
      subtitle: t("Salida de la terminal, en vivo") + (pane.cwd ? ` · ${pane.cwd}` : ""),
      start: (onLine) => {
        pane.snapshot().split("\n").forEach(onLine);
        const split = new LineSplitter();
        return pane.tapOutput((text) => split.push(text).forEach(onLine));
      },
    });
  }

  private openDockerLogsFor(name: string): void {
    this.editor.hide();
    this.review.hide();
    void this.logs.open({
      title: name,
      subtitle: t("docker logs -f · últimas 1000 líneas"),
      start: (onLine) => tools.dockerLogs(name, onLine),
      openInTerminal: () => this.newTab(undefined, `docker logs -f --tail 200 ${shellQuote(name)}\r`),
    });
  }

  private openSsh(host: string, auto: boolean): void {
    const pane = this.newTab(undefined, `ssh ${host}\r`);
    if (auto) pane.watchSshPassword(host);
  }

  // ---------- Paleta de comandos ----------

  openPalette(active: string[] = []): void {
    this.palette.open(() => this.paletteItems(), {
      chips: [
        { id: "history", label: t("Historial"), tag: "history" },
        { id: "errors", label: t("Solo errores"), tag: "error" },
        { id: "here", label: t("Esta carpeta"), tag: "here" },
        { id: "snippets", label: t("Snippets"), tag: "snippet" },
      ],
      active,
    });
  }

  /** Escribe un comando en el panel activo (con Enter si `run`). */
  private typeCommand(cmd: string, run: boolean): void {
    this.editor.hide();
    this.review.hide();
    this.logs.hide();
    const p = this.tab?.focused;
    if (!p) return;
    p.input(p.clearLine() + cmd + (run ? "\r" : ""));
    p.focus();
  }

  private paletteItems(): PaletteItem[] {
    const m = isMac ? "⌘" : "Ctrl+Shift+";
    const items: PaletteItem[] = [];
    const act = (id: string, title: string, run: () => void, shortcut?: string, keywords?: string) =>
      items.push({ id: "a:" + id, category: t("Acción"), title, shortcut, keywords, boost: 1, run });
    act("new-tab", t("Nueva pestaña"), () => void this.newTab(this.tab?.focused.cwd ?? undefined), `${m}T`, "new tab");
    for (const sh of this.shellList) {
      items.push({ id: "sh:" + sh.path, category: t("Acción"), title: t("Nueva pestaña con {name}", { name: sh.name }), subtitle: sh.path, keywords: "new tab shell cmd powershell bash wsl", run: () => void this.newTab(this.tab?.focused.cwd ?? undefined, undefined, sh.path) });
    }
    act("split", t("Dividir el panel"), () => this.split("row"), `${m}D`, "split");
    act("stash", t("Ocultar esta pestaña"), () => this.stashTab(this.active), `${m}⇧H`.replace("Shift+⇧", "Shift+"), "hide");
    act("archive", t("Archivar esta pestaña"), () => this.archiveTab(this.active), `${m}⇧A`.replace("Shift+⇧", "Shift+"), "archive");
    act("clear", t("Limpiar la pantalla"), () => this.tab?.focused.clear(), isMac ? "⌘⇧K" : "Ctrl+Shift+K", "clear");
    act("logs", t("Ver la salida como log"), () => this.openPaneLogs(), `${m}⇧L`.replace("Shift+⇧", "Shift+"), "log");
    act("sidebar", t("Mostrar u ocultar el panel lateral"), () => this.sidebar.toggle(), `${m}B`, "sidebar");
    act("ia", t("Modo IA del panel"), () => this.sidebar.showMode("ia"), `${m}I`, "ai");
    act("settings", t("Ajustes"), () => this.settingsPanel.open(), `${m},`, "settings");
    act("snippet-new", t("Nuevo snippet…"), () => this.snippetForm(), undefined, "snippet");
    act("repl-py", t("Consola de Python"), () => void this.newTab(this.tab?.focused.cwd ?? undefined, (isMac || !/Windows/i.test(navigator.userAgent) ? "python3" : "python") + "\r"), undefined, "python repl console");
    act("repl-node", t("Consola de Node"), () => void this.newTab(this.tab?.focused.cwd ?? undefined, "node\r"), undefined, "node javascript repl console");
    const langs = this.sidebar.currentProject()?.langs ?? [];
    if (langs.includes("php")) act("repl-php", t("Consola de PHP"), () => void this.newTab(this.tab?.focused.cwd ?? undefined, "php -a\r"), undefined, "php repl console");
    if (langs.includes("ruby")) act("repl-ruby", t("Consola de Ruby"), () => void this.newTab(this.tab?.focused.cwd ?? undefined, "irb\r"), undefined, "ruby irb repl console");
    if (langs.includes("java")) act("repl-java", t("Consola de Java"), () => void this.newTab(this.tab?.focused.cwd ?? undefined, "jshell\r"), undefined, "java jshell repl console");
    const proj = this.sidebar.currentProject();
    if (proj?.test_kind) act("tests", t("Correr las pruebas ({tool})", { tool: proj.test_kind }), () => void this.runTests(proj, false), undefined, "test tests pruebas vitest jest pytest go cargo phpunit pest rspec minitest");
    act("ws-save", t("Guardar espacio de trabajo…"), () => this.workspaceForm(), undefined, "workspace");
    act("history-clear", t("Borrar el historial de comandos"), () => this.history.clear(), undefined, "history");
    act("zen", t("Modo zen (solo la terminal)"), () => this.toggleZen(), isMac ? "⌘⇧↵" : "Ctrl+Shift+Enter", "focus zen");
    act("diag", t("Exportar diagnóstico"), () => void this.exportDiagnostics(), undefined, "diagnostic debug report");
    act("updates", t("Buscar actualizaciones"), () => void this.checkUpdates(true), undefined, "update version");
    act("eco", t("Perfil de rendimiento: {mode}", { mode: t({ auto: "automático", normal: "normal", ahorro: "ahorro" }[this.store.get().perfMode]) }), () => {
      const order = ["auto", "normal", "ahorro"] as const;
      const next = order[(order.indexOf(this.store.get().perfMode) + 1) % order.length];
      this.store.update({ perfMode: next });
    }, undefined, "battery performance eco");

    // Pestañas: visibles, ocultas y archivadas.
    this.tabs.forEach((tab, i) => {
      if (i === this.active) return;
      items.push({
        id: "t:" + tab.id,
        category: tab.stashed ? t("Oculta") : t("Pestaña"),
        title: this.tabName(tab),
        subtitle: tab.focused.cwd ?? undefined,
        boost: tab.stashed ? 3 : 4,
        run: () => this.activate(i),
      });
    });
    for (const a of this.archive.list()) {
      items.push({ id: "ar:" + a.id, category: t("Archivada"), title: a.name, subtitle: t("Reabrir con su historial"), run: () => this.reopenArchived(a.id) });
    }
    // Sesiones de IA cerradas.
    for (const s of this.sessions) {
      if (this.tabs.some((x) => x.sessionId === s.id)) continue;
      items.push({ id: "s:" + s.id, category: t("Sesión IA"), title: s.name, subtitle: s.cwd, run: () => this.openSession(s.id) });
    }
    for (const p of this.sidebar.projectList) {
      items.push({ id: "p:" + p.path, category: t("Proyecto"), title: p.name, subtitle: p.path, boost: 2, run: () => void this.newTab(p.path) });
    }
    for (const host of this.sidebar.sshHosts) {
      items.push({ id: "ssh:" + host, category: "SSH", title: `ssh ${host}`, run: () => this.openSsh(host, this.sidebar.hasSavedPassword(host)) });
    }
    for (const c of this.sidebar.dockerContainers) {
      const running = c.state === "running";
      items.push({ id: "dl:" + c.id, category: "Docker", title: t("Logs de {name}", { name: c.name }), subtitle: c.image, keywords: "docker logs", run: () => this.openDockerLogsFor(c.name) });
      if (running) items.push({ id: "dx:" + c.id, category: "Docker", title: t("Terminal en {name}", { name: c.name }), subtitle: c.image, keywords: "docker exec shell", run: () => void this.newTab(undefined, `docker exec -it ${shellQuote(c.name)} sh -c 'command -v bash >/dev/null && exec bash || exec sh'\r`) });
      items.push({ id: "ds:" + c.id, category: "Docker", title: running ? t("Detener {name}", { name: c.name }) : t("Arrancar {name}", { name: c.name }), subtitle: c.status, keywords: "docker start stop", run: () => this.sidebar.dockerRun(c.id, running ? "stop" : "start") });
    }
    const st = this.store.get();
    for (const th of [...Object.values(THEMES), ...st.customThemes]) {
      const current = st.theme === th.id;
      items.push({ id: "th:" + th.id, category: t("Tema"), title: t("Tema: {name}", { name: t(th.name) }) + (current ? " ✓" : ""), keywords: "theme color", run: () => this.store.update({ theme: th.id }) });
    }
    for (const w of namedWorkspaces.list()) {
      const current = namedWorkspaces.current() === w.name;
      items.push({
        id: "w:" + w.name,
        category: t("Espacio"),
        title: t("Espacio de trabajo: {name}", { name: w.name }) + (current ? " ✓" : ""),
        subtitle: t("{n} pestañas", { n: w.tabs.length }),
        keywords: "workspace",
        boost: 2,
        run: () => this.switchWorkspace(w),
        remove: () => namedWorkspaces.remove(w.name),
      });
    }
    // Snippets.
    const snippets = snippetStore.list();
    for (const sn of snippets) {
      items.push({
        id: "sn:" + sn.id,
        category: t("Snippet"),
        title: sn.name,
        subtitle: sn.command,
        tags: ["snippet"],
        params: snippetParams(sn.command),
        boost: 1,
        run: (values, how) => this.typeCommand(fillSnippet(sn.command, values), !how.alt),
        edit: () => this.snippetForm(sn),
        remove: () => snippetStore.save(snippets.filter((x) => x.id !== sn.id)),
      });
    }
    // Historial: lo más reciente primero, sin repetir el mismo comando en la misma carpeta.
    const here = this.tab?.focused.cwd ?? null;
    const seen = new Set<string>();
    const hist = this.history.list();
    let rank = 0;
    for (let i = hist.length - 1; i >= 0; i--) {
      const r = hist[i];
      const key = r.command + "\0" + r.cwd;
      if (seen.has(key)) continue;
      seen.add(key);
      const failed = r.exitCode !== null && r.exitCode !== 0;
      const ago = this.timeAgo(r.startedAt);
      items.push({
        id: "h:" + i,
        category: failed ? t("Falló · {n}", { n: r.exitCode! }) : t("Historial"),
        title: r.command,
        subtitle: [r.cwd ? baseName(r.cwd) : "", ago, formatDuration(r.durationMs)].filter(Boolean).join(" · "),
        keywords: r.output.slice(-2000),
        tags: ["history", ...(failed ? ["error"] : []), ...(here && r.cwd === here ? ["here"] : [])],
        boost: -0.01 * rank++,
        run: (_v, how) => {
          if (how.shift) void navigator.clipboard?.writeText(recordMarkdown(r, this.home));
          else this.typeCommand(r.command, !how.alt);
        },
      });
    }
    return items;
  }

  private home: string | null = null;

  private timeAgo(at: number): string {
    const s = Math.round((Date.now() - at) / 1000);
    if (s < 60) return t("hace {n} s", { n: s });
    if (s < 3600) return t("hace {n} min", { n: Math.round(s / 60) });
    if (s < 86400) return t("hace {n} h", { n: Math.round(s / 3600) });
    return t("hace {n} d", { n: Math.round(s / 86400) });
  }

  private snippetForm(sn?: Snippet): void {
    const all = snippetStore.list();
    this.palette.form({
      title: sn ? t("Editar snippet") : t("Nuevo snippet"),
      fields: [
        { name: "name", label: t("Nombre"), value: sn?.name ?? "", placeholder: t("Ej. Logs de producción") },
        { name: "command", label: t("Comando"), value: sn?.command ?? "", placeholder: "kubectl logs -f deploy/{{servicio}} -n {{entorno:staging}}", multiline: true },
      ],
      hint: t("Usa {{campo}} para lo que cambia cada vez, o {{campo:valor}} con un valor por omisión. ⌘↵ guarda."),
      submit: t("Guardar"),
      extra: sn ? { label: t("Borrar"), danger: true, run: () => { snippetStore.save(all.filter((x) => x.id !== sn.id)); this.openPalette(["snippets"]); } } : undefined,
      onSubmit: (v) => {
        const name = v.name.trim(), command = v.command.trim();
        if (!name || !command) return;
        const item = { id: sn?.id ?? newId(), name, command };
        snippetStore.save(sn ? all.map((x) => (x.id === sn.id ? item : x)) : [...all, item]);
        this.openPalette(["snippets"]);
      },
    });
  }

  // ---------- Espacios de trabajo con nombre ----------

  private snapshot(name: string): NamedWorkspace {
    return {
      name,
      updatedAt: Date.now(),
      active: Math.max(0, this.active),
      tabs: this.tabs.map((x) => this.savedTab(x)),
      editorFiles: this.editor.openFiles.map((f) => f.path),
      sidebar: { open: this.sidebar.isVisible(), mode: this.sidebar.isIaMode ? "ia" : "terminal" },
    };
  }

  private workspaceForm(): void {
    this.palette.form({
      title: t("Guardar espacio de trabajo"),
      fields: [{ name: "name", label: t("Nombre"), value: namedWorkspaces.current() ?? "", placeholder: t("Ej. Backend API") }],
      hint: t("Guarda las pestañas (también las ocultas), sus divisiones y carpetas, los archivos abiertos en el editor y el panel lateral. Luego cambias entre espacios desde ⌘K."),
      submit: t("Guardar"),
      onSubmit: (v) => {
        const name = v.name.trim().slice(0, 60);
        if (!name) return;
        namedWorkspaces.save(this.snapshot(name));
        namedWorkspaces.setCurrent(name);
        this.palette.close();
        this.renderStatus();
      },
    });
  }

  /** Cambia a otro espacio: guarda el actual (si tiene nombre) y abre las pestañas del otro. */
  private switchWorkspace(w: NamedWorkspace, keepRunning?: boolean): void {
    const busy = this.tabs.filter((x) => leaves(x.root).some((p) => p.running) || !!x.sessionId);
    if (keepRunning === undefined && busy.length) {
      this.palette.form({
        title: t("Cambiar a «{name}»", { name: w.name }),
        fields: [],
        hint: t("{n} pestañas tienen procesos corriendo o una sesión de IA: {list}", { n: busy.length, list: busy.map((x) => this.tabName(x)).join(", ") }),
        submit: t("Cerrarlas y cambiar"),
        extra: { label: t("Dejarlas ocultas y cambiar"), run: () => { this.palette.close(); this.switchWorkspace(w, true); } },
        onSubmit: () => {
          this.palette.close();
          this.switchWorkspace(w, false);
        },
      });
      return;
    }
    const current = namedWorkspaces.current();
    if (current && current !== w.name) namedWorkspaces.save(this.snapshot(current));
    const keep = new Set(keepRunning ? busy : []);
    for (const tab of [...this.tabs]) {
      if (keep.has(tab)) {
        tab.stashed = true;
        continue;
      }
      if (tab.sessionId) {
        const pids = leaves(tab.root).map((p) => this.shellPids.get(p)).filter((x): x is number => x !== undefined);
        if (pids.length) void tools.killSessionProcs(pids).catch(() => 0);
      }
      leaves(tab.root).forEach((p) => p.dispose());
      tab.el.remove();
    }
    this.tabs = this.tabs.filter((x) => keep.has(x));
    const offset = this.tabs.length;
    this.restoring = true;
    w.tabs.forEach((x) => this.restoreTab(x));
    this.restoring = false;
    namedWorkspaces.setCurrent(w.name);
    if (!w.tabs.length) {
      this.active = -1;
      this.newTab();
    } else if (this.tabs[offset + w.active]?.stashed) this.activateVisibleNear(offset + w.active);
    else this.activate(offset + w.active);
    for (const f of w.editorFiles) void this.editor.open(f).catch(() => {});
    if (w.editorFiles.length) this.editor.hide();
    this.sidebar.setVisible(w.sidebar.open);
    if (w.sidebar.open) this.sidebar.showMode(w.sidebar.mode);
    this.saveWorkspace();
    this.renderStatus();
  }

  private cycleTab(delta: number): void {
    const visible = this.visibleTabs();
    if (!visible.length) return;
    const pos = Math.max(0, visible.indexOf(this.active));
    this.activate(visible[(pos + delta + visible.length) % visible.length]);
  }

  /** Índices de las pestañas que se ven en la barra. */
  private visibleTabs(): number[] {
    return this.tabs.flatMap((t, i) => (t.stashed ? [] : [i]));
  }

  private lastMetrics: Metrics | null = null;
  private blurOn: boolean | null = null;

  /** Colores de la interfaz, transparencia y desenfoque (macOS). */
  private applyLook(s: Settings): void {
    const opacity = isMac ? s.opacity : 1;
    applyUiTheme(resolveTheme(s.theme, s.customThemes), opacity);
    const blur = isMac && opacity < 1 && s.blur;
    if (isTauri() && isMac && blur !== this.blurOn) {
      this.blurOn = blur;
      void invoke("set_blur", { on: blur }).catch(() => {});
    }
  }

  private showMetrics(m: Metrics): void {
    this.lastMetrics = m;
    this.metricsText = formatMetrics(m, this.store.get().metrics);
    const el = this.status.querySelector(".metrics");
    if (el) el.textContent = this.metricsText;
  }

  /** CPU, GPU, RAM y red en la barra inferior, cada 2 segundos. */
  private startMetrics(): void {
    const tick = async () => {
      if (!document.hidden) {
        this.sidebar.liveUpdate();
        this.updateTabBadges();
        ++this.metricsTicks;
        if (this.metricsTicks % 3 === 0) this.refreshChangeCounts();
        if (this.metricsTicks % 2 === 0) void this.portTick();
        const show = this.store.get().metrics;
        if (show.cpu || show.gpu || show.ram || show.net || this.store.get().perfMode === "auto") {
          const m = await tools.metrics().catch(() => null);
          if (m) {
            this.cpuHistory.push(m.cpu);
            if (this.cpuHistory.length > 5) this.cpuHistory.shift();
            this.showMetrics(m);
            this.updateEco();
          }
        }
      }
      // Cada 2 s con la ventana al frente; más espaciado en segundo plano o ahorrando.
      const slow = this.eco || !document.hasFocus();
      window.setTimeout(() => void tick(), slow ? 6000 : 2000);
    };
    void tick();
    // Batería: se revisa cada minuto (solo en el perfil automático).
    const battery = async () => {
      if (this.store.get().perfMode === "auto") {
        this.onBattery = await tools.onBattery();
        this.updateEco();
      }
    };
    void battery();
    window.setInterval(() => void battery(), 60_000);
  }

  // ---------- Rendimiento, modo zen, diagnóstico y actualizaciones ----------

  private eco = false;
  private onBattery = false;
  private cpuHistory: number[] = [];

  /** Perfil de ahorro: menos lecturas, sin parpadeo del cursor ni animaciones. */
  private updateEco(): void {
    const s = this.store.get();
    const eco = shouldSave(s.perfMode, this.onBattery, this.cpuHistory);
    if (eco === this.eco) return;
    this.eco = eco;
    document.body.classList.toggle("eco", eco);
    this.allPanes().forEach((p) => (p.term.options.cursorBlink = s.cursorBlink && !eco));
    this.renderStatus();
  }

  toggleZen(): void {
    const on = !document.body.classList.contains("zen");
    document.body.classList.toggle("zen", on);
    window.dispatchEvent(new Event("resize"));
    this.tab?.focused.focus();
  }

  /** Paquete de diagnóstico: versión, sistema, shells, ajustes y errores recientes, sin rutas personales. */
  async exportDiagnostics(): Promise<void> {
    const d = await tools.diagnostics().catch((e) => ({ error: String(e) }));
    const s = this.store.get();
    const settings = { ...s, customThemes: s.customThemes.length, updateUrl: s.updateUrl ? "(configurado)" : "" };
    const failed = this.history.list().filter((r) => r.exitCode !== null && r.exitCode !== 0).slice(-10)
      .map((r) => `${new Date(r.startedAt).toISOString()} exit ${r.exitCode} · ${r.command.split(/\s+/)[0]}`);
    const report = [
      "# Terminal Morph · diagnóstico",
      `Fecha: ${new Date().toISOString()}`,
      "",
      "## Sistema",
      "```json",
      JSON.stringify(d, null, 2),
      "```",
      "",
      "## Estado",
      `Pestañas: ${this.tabs.length} (ocultas: ${this.tabs.filter((x) => x.stashed).length}) · paneles: ${this.allPanes().length} · con WebGL: ${this.allPanes().filter((p) => p.usesGpu).length}`,
      `Sesiones de IA: ${this.sessions.length} · perfil: ${s.perfMode}${this.eco ? " (ahorrando)" : ""} · batería: ${this.onBattery ? "sí" : "no"}`,
      `Navegador: ${navigator.userAgent}`,
      "",
      "## Ajustes",
      "```json",
      JSON.stringify(settings, null, 2),
      "```",
      "",
      "## Errores recientes de la interfaz",
      ...(recentErrors().length ? recentErrors() : ["(ninguno)"]),
      "",
      "## Últimos comandos fallidos (solo el programa, sin argumentos ni salida)",
      ...(failed.length ? failed : ["(ninguno)"]),
    ].join("\n");
    const clean = scrubText(report, this.home);
    await navigator.clipboard?.writeText(clean).catch(() => {});
    let saved = "";
    if (isTauri()) {
      try {
        const { save } = await import("@tauri-apps/plugin-dialog");
        const path = await save({ title: t("Guardar diagnóstico"), defaultPath: `terminal-morph-diagnostico-${new Date().toISOString().slice(0, 10)}.md` });
        if (path) {
          await tools.writeFile(path, clean);
          saved = path;
        }
      } catch {
        /* sin diálogo: queda en el portapapeles */
      }
    }
    this.flashStatus(saved ? t("Diagnóstico guardado y copiado") : t("Diagnóstico copiado al portapapeles"));
  }

  private flashTimer = 0;
  private flashText = "";
  private flashStatus(text: string): void {
    this.flashText = text;
    this.renderStatus();
    clearTimeout(this.flashTimer);
    this.flashTimer = window.setTimeout(() => {
      this.flashText = "";
      this.renderStatus();
    }, 4000);
  }

  /** Busca una versión nueva (al abrir, cada 24 h y desde Ajustes): en los Releases de GitHub o en el canal propio. */
  async checkUpdates(manual = false, atLaunch = false): Promise<void> {
    if (updates.get().checking) return;
    const url = this.store.get().updateUrl || GITHUB_RELEASES;
    updates.set({ checking: true, error: "" });
    try {
      const { getVersion } = await import("@tauri-apps/api/app");
      const current = isTauri() ? await getVersion() : "0.0.0";
      if (await tools.isStoreApp()) {
        updates.set({ current, store: true, info: null, checking: false });
        if (manual) this.flashStatus(t("Microsoft Store instala sola las versiones nuevas"));
        return;
      }
      const info = parseManifest(await tools.fetchUpdateManifest(url), isMac ? "macos" : /Windows/.test(navigator.userAgent) ? "windows" : "linux");
      const fresh = info && compareVersions(info.version, current) > 0 ? info : null;
      const prev = updates.get().info;
      updates.set({ current, info: fresh, checkedAt: Date.now(), checking: false, ...(prev?.version !== fresh?.version ? { downloaded: "" } : {}) });
      if (manual) this.flashStatus(fresh ? t("Hay una versión nueva: {v}", { v: fresh.version }) : t("Ya tienes la última versión ({v})", { v: current }));
      if (fresh && atLaunch && this.store.get().autoUpdate) await this.autoInstall();
    } catch (e) {
      updates.set({ checking: false, error: String(e) });
      if (manual) this.flashStatus(t("No se pudo revisar: {e}", { e: String(e) }));
    }
  }

  /**
   * Al abrir la app: instala sola la versión nueva y la vuelve a abrir (las
   * pestañas se restauran). No lo hace si algo está corriendo en una pestaña;
   * si no se puede (sin permiso, otro sistema), queda el botón de Ajustes.
   */
  private async autoInstall(): Promise<void> {
    const u = updates.get();
    if (!u.info || u.downloading || !installerName(u.info.url)) return;
    if (this.allPanes().some((p) => p.running)) return;
    updates.set({ downloading: true, error: "" });
    this.flashStatus(t("Instalando la versión {v}… Terminal Morph se reiniciará sola", { v: u.info.version }));
    try {
      await tools.applyUpdate(u.info.url);
    } catch (e) {
      updates.set({ downloading: false, error: String(e) });
    }
  }

  /** Baja el instalador de la versión nueva a Descargas y lo abre. */
  async installUpdate(): Promise<void> {
    const u = updates.get();
    if (!u.info || u.downloading) return;
    if (!installerName(u.info.url)) {
      // Sin instalador para este sistema: se abre la página del release.
      void tools.openExternal(u.info.page ?? u.info.url).catch(() => {});
      return;
    }
    updates.set({ downloading: true, error: "" });
    try {
      const path = await tools.downloadUpdate(u.info.url);
      updates.set({ downloading: false, downloaded: path });
    } catch (e) {
      updates.set({ downloading: false, error: String(e) });
    }
  }

  private bumpFont(delta: number): void {
    const size = Math.min(FONT_SIZE.max, Math.max(FONT_SIZE.min, this.store.get().fontSize + delta));
    this.store.update({ fontSize: size });
  }
}
