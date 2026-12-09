import { backend } from "./backend";
import { leaf, leaves, neighbor, removePane, splitPane, type Direction, type LayoutNode, type SplitDir } from "./layout";
import { Pane } from "./pane";
import { DEFAULT_SETTINGS, FONT_SIZE, SettingsStore } from "./settings";
import { SettingsPanel } from "./settings-panel";
import { agentCommand, ai, newId, store as aiStore, type AgentSession } from "./agents";
import { AiPanel, type NewSessionDraft, type SessionStatus } from "./ai-panel";
import { Editor } from "./editor";
import { Review } from "./review";
import { setLang, t } from "./i18n";
import { Sidebar } from "./sidebar";
import { tools } from "./tools";
import { applyUiTheme, THEMES } from "./themes";

interface Tab {
  id: number;
  root: LayoutNode<Pane>;
  focused: Pane;
  el: HTMLDivElement;
  /** Si la pestaña es una sesión de IA. */
  sessionId?: string;
}

const isMac = /Mac|iPhone|iPad/.test(navigator.platform) || navigator.userAgent.includes("Mac OS");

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
  private review: Review;
  private aiPanel: AiPanel;
  private sessions: AgentSession[] = aiStore.sessions();
  private metricsTicks = 0;
  private metricsText = "";

  constructor(private store: SettingsStore) {
    this.settingsPanel = new SettingsPanel(store);
    this.editor = new Editor(this.panesHost, {
      onChange: () => this.sidebar?.refreshEditor(),
      onHide: () => this.tab?.focused.focus(),
    });
    this.sidebar = new Sidebar({
      openTab: (cwd, input) => this.newTab(cwd, input),
      type: (text) => {
        this.editor.hide();
        this.tab?.focused.input(text);
      },
      openFile: (path) => void this.editor.open(path),
      openSsh: (host, auto) => {
        const pane = this.newTab(undefined, `ssh ${host}\r`);
        if (auto) pane.watchSshPassword(host);
      },
      editorFiles: () => this.editor?.openFiles ?? [],
    });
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
        sendText: (text) => {
          this.editor.hide();
          this.review.hide();
          const p = this.tab?.focused;
          if (p) {
            p.term.paste(text);
            p.focus();
          }
        },
        folders: () => this.sidebar.folders(),
        pickFolder: () => this.sidebar.pickFolder(),
      },
      () => this.sidebar.render(),
    );
    this.sidebar.setAiPanel(this.aiPanel);
    document.getElementById("toggle-sidebar")!.addEventListener("click", () => this.sidebar.toggle());
    this.startMetrics();
    applyUiTheme(THEMES[store.get().theme]);
    setLang(store.get().language);
    this.applyStaticTexts();
    let lang = store.get().language;
    store.subscribe((s) => {
      if (s.language !== lang) {
        lang = s.language;
        setLang(lang);
        this.applyStaticTexts();
        this.sidebar.render();
        this.renderTabs();
        this.editor.refresh();
        if (this.review.isVisible() && this.review.current) void this.review.open(this.review.current);
      }
      applyUiTheme(THEMES[s.theme]);
      this.allPanes().forEach((p) => p.applySettings(s));
      this.renderStatus();
    });

    document.getElementById("new-tab")!.addEventListener("click", () => this.newTab());
    document.getElementById("open-settings")!.addEventListener("click", () => this.settingsPanel.open());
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
    set("new-tab", t("Nueva pestaña"), t("Nueva pestaña (⌘T)"));
    set("open-settings", t("Ajustes"), t("Ajustes (⌘,)"));
    document.getElementById("tabs")?.setAttribute("aria-label", t("Pestañas"));
    document.getElementById("sidebar")?.setAttribute("aria-label", t("Panel lateral"));
  }

  start(): void {
    this.newTab();
  }

  private allPanes(): Pane[] {
    return this.tabs.flatMap((t) => leaves(t.root));
  }

  private get tab(): Tab | undefined {
    return this.tabs[this.active];
  }

  private createPane(): Pane {
    return new Pane(this.store.get(), {
      onFocus: (p) => this.setFocus(p),
      onCwd: (p) => p === this.tab?.focused && this.sidebar.setCwd(p.cwd),
      onTitle: () => this.renderTabs(),
      onExit: (p) => this.closePane(p),
    });
  }

  newTab(cwd?: string, input?: string): Pane {
    const pane = this.createPane();
    const el = document.createElement("div");
    el.className = "tab-content";
    this.panesHost.appendChild(el);
    const tab: Tab = { id: this.nextTabId++, root: leaf(pane), focused: pane, el };
    this.tabs.push(tab);
    this.activate(this.tabs.length - 1);
    void pane.start(cwd, input).then(() => pane.focus());
    return pane;
  }

  activate(i: number): void {
    if (i < 0 || i >= this.tabs.length) return;
    this.editor?.hide();
    this.active = i;
    this.review?.hide();
    this.tabs.forEach((t, j) => t.el.classList.toggle("hidden", j !== i));
    this.renderLayout(this.tabs[i]);
    this.renderTabs();
    this.tabs[i].focused.focus();
    this.sidebar?.setCwd(this.tabs[i].focused.cwd);
    if (this.sidebar?.isIaMode) {
      this.sidebar.render();
      this.refreshChangeCounts();
    }
  }

  // ---------- Sesiones de IA ----------

  private saveSessions(): void {
    aiStore.saveSessions(this.sessions);
  }

  private sessionStatus(s: AgentSession): SessionStatus {
    const tab = this.tabs.find((t) => t.sessionId === s.id);
    if (!tab) return "cerrada";
    const last = Math.max(...leaves(tab.root).map((p) => p.lastOutput));
    return Date.now() - last < 2500 ? "trabajando" : "en espera";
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
    this.openSessionTab(s, d.prompt, false);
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
    if (removeWorktree && s.worktree) await ai.removeWorktree(s.worktree);
    for (let i = this.tabs.length - 1; i >= 0; i--) if (this.tabs[i].sessionId === id) this.closeTab(i);
    if (this.review.current?.id === id) this.review.hide();
    this.sessions = this.sessions.filter((x) => x !== s);
    this.saveSessions();
    this.sidebar.render();
  }

  private countsBusy = false;
  /** Cuántos archivos cambió la sesión activa (para el botón «Revisar cambios»). */
  private refreshChangeCounts(): void {
    const id = this.tab?.sessionId;
    const s = id && this.sessions.find((x) => x.id === id);
    if (!s || this.countsBusy || !this.sidebar.isIaMode) return;
    this.countsBusy = true;
    void ai.changes(s.cwd, s.worktree?.base)
      .then((c) => this.sidebar.liveUpdate(new Map([[s.id, c.length]])))
      .catch(() => {})
      .finally(() => (this.countsBusy = false));
  }

  split(dir: SplitDir): void {
    const tab = this.tab;
    if (!tab) return;
    const pane = this.createPane();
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

  closeTab(i: number): void {
    const [tab] = this.tabs.splice(i, 1);
    leaves(tab.root).forEach((p) => p.dispose());
    tab.el.remove();
    if (this.tabs.length === 0) {
      this.active = -1;
      this.newTab();
      return;
    }
    const next = i < this.active ? this.active - 1 : i === this.active ? Math.min(i, this.tabs.length - 1) : this.active;
    this.activate(next);
  }

  private setFocus(p: Pane): void {
    const tab = this.tabs.find((t) => leaves(t.root).includes(p));
    if (!tab || tab.focused === p) return;
    tab.focused = p;
    leaves(tab.root).forEach((x) => x.el.classList.toggle("focused", x === p));
    this.renderTabs();
    if (tab === this.tab) this.sidebar.setCwd(p.cwd);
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
  }

  private renderTabs(): void {
    const frag = document.createDocumentFragment();
    this.tabs.forEach((tab, i) => {
      const t_ = tab;
      const btn = document.createElement("button");
      btn.className = "tab" + (i === this.active ? " active" : "");
      btn.title = t_.focused.title;
      const label = document.createElement("span");
      label.className = "tab-label";
      const n = leaves(t_.root).length;
      const session = t_.sessionId ? this.sessions.find((x) => x.id === t_.sessionId) : undefined;
      label.textContent = (session ? `✦ ${session.name}` : t_.focused.title) + (n > 1 ? ` · ${n}` : "");
      if (session) btn.classList.add("ai");
      const close = document.createElement("span");
      close.className = "tab-close";
      close.setAttribute("aria-label", t("Cerrar pestaña"));
      close.textContent = "×";
      close.addEventListener("click", (e) => {
        e.stopPropagation();
        this.closeTab(i);
      });
      btn.append(label, close);
      btn.addEventListener("click", () => this.activate(i));
      btn.addEventListener("auxclick", (e) => e.button === 1 && this.closeTab(i));
      frag.appendChild(btn);
    });
    this.tabbar.replaceChildren(frag);
    this.renderStatus();
  }

  private renderStatus(): void {
    const s = this.store.get();
    const m = isMac ? "⌘" : "Ctrl+Shift+";
    const left = document.createElement("span");
    left.textContent = `${t(THEMES[s.theme].name)} · ${s.fontFamily} ${s.fontSize}px   ·   ${t("{m}T pestaña  {m}D dividir  {m}B panel  {m}, ajustes", { m })}`;
    const right = document.createElement("span");
    right.className = "metrics";
    right.textContent = this.metricsText;
    this.status.replaceChildren(left, right);
  }

  // ---------- Atajos ----------

  private onKey(e: KeyboardEvent): void {
    if (this.settingsPanel.isOpen()) return;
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
    else if (is("w")) tab && this.closePane(tab.focused);
    else if (is("d")) this.split(e.shiftKey && isMac ? "column" : "row");
    else if (is("e") && !isMac) this.split("column");
    else if (e.code === "BracketLeft" && e.shiftKey) this.cycleTab(-1);
    else if (e.code === "BracketRight" && e.shiftKey && isMac) this.cycleTab(1);
    else if (digit === "0") this.store.update({ fontSize: DEFAULT_SETTINGS.fontSize });
    else if (digit) this.activate(digit === "9" ? this.tabs.length - 1 : Number(digit) - 1);
    else if (k === "," || e.code === "Comma") this.settingsPanel.open();
    else if (k === "=" || k === "+" || e.code === "Equal" || e.code === "NumpadAdd") this.bumpFont(1);
    else if (k === "-" || e.code === "Minus" || e.code === "NumpadSubtract") this.bumpFont(-1);
    else if (is("k")) tab?.focused.term.clear();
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
    if (mod && (k === "s" || e.code === "KeyS")) void this.editor.save();
    else if (mod && (k === "w" || e.code === "KeyW")) this.editor.closeCurrent();
    else if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector(".cm-panel")) this.editor.hide();
    else return false;
    return true;
  }

  private cycleTab(delta: number): void {
    if (this.tabs.length) this.activate((this.active + delta + this.tabs.length) % this.tabs.length);
  }

  /** CPU y RAM en la barra inferior, cada 2 segundos. */
  private startMetrics(): void {
    const gb = (b: number) => (b / 1024 ** 3).toFixed(1);
    const tick = async () => {
      this.sidebar.liveUpdate();
      if (++this.metricsTicks % 3 === 0) this.refreshChangeCounts();
      const m = await tools.metrics().catch(() => null);
      if (!m) return;
      this.metricsText = `CPU ${Math.round(m.cpu)}%   RAM ${gb(m.mem_used)} / ${gb(m.mem_total)} GB`;
      const el = this.status.querySelector(".metrics");
      if (el) el.textContent = this.metricsText;
    };
    void tick();
    window.setInterval(() => void tick(), 2000);
  }

  private bumpFont(delta: number): void {
    const size = Math.min(FONT_SIZE.max, Math.max(FONT_SIZE.min, this.store.get().fontSize + delta));
    this.store.update({ fontSize: size });
  }
}
