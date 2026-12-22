import {
  FONT_SIZE, FONT_WEIGHTS, INPUT_COLORS,
  type BellStyle, type CursorStyle, type FontWeight, type InputColor, type MetricsShown, type PerfMode, type Settings, type SettingsStore,
} from "./settings";
import { LANGS, t, type Lang } from "./i18n";
import { tools } from "./tools";
import { updates, type UpdateState } from "./updates";

/** Shells instalados (para sugerirlos en Ajustes). */
let shellOptions: { name: string; path: string }[] = [];
void tools.detectShells().then((l) => (shellOptions = l)).catch(() => {});
import { customFrom, resolveTheme, THEME_IDS, type CustomTheme, type Theme } from "./themes";

const FONTS = ["JetBrains Mono", "SF Mono", "Menlo", "Monaco", "Fira Code", "Cascadia Code"];
const isMac = /Mac|iPhone|iPad/.test(navigator.platform) || navigator.userAgent.includes("Mac OS");

export type Section = "look" | "text" | "input" | "terminal" | "updates";
const SECTIONS: { id: Section; label: string }[] = [
  { id: "look", label: "Apariencia" },
  { id: "text", label: "Texto" },
  { id: "input", label: "Escritura y chat" },
  { id: "terminal", label: "Terminal" },
  { id: "updates", label: "Actualizaciones" },
];

const COLOR_LABEL: Record<InputColor, string> = {
  magenta: "Magenta", cyan: "Cian", green: "Verde", yellow: "Amarillo", blue: "Azul", red: "Rojo", white: "Blanco",
};
const WEIGHT_LABEL: Record<FontWeight, string> = { "300": "Ligera", normal: "Normal", "500": "Media", "600": "Seminegrita", bold: "Negrita" };
const ANSI_LABEL = ["Negro", "Rojo", "Verde", "Amarillo", "Azul", "Magenta", "Cian", "Blanco"];

const attr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/** Ventana de ajustes (⌘,). Cada cambio se aplica al momento y se guarda. */
export class SettingsPanel {
  private dialog = document.getElementById("settings") as HTMLDialogElement;
  private section: Section = "look";

  constructor(private store: SettingsStore) {
    this.dialog.addEventListener("close", () => {
      const pane = document.querySelector(".pane.focused");
      const composer = pane?.classList.contains("chat") && !pane.classList.contains("raw") && !pane.classList.contains("alt");
      pane?.querySelector<HTMLElement>(composer ? ".composer-input" : ".xterm-helper-textarea")?.focus();
    });
    this.dialog.addEventListener("click", (e) => e.target === this.dialog && this.dialog.close());
    store.subscribe(() => this.isOpen() && this.syncThemes());
    updates.subscribe(() => {
      if (this.isOpen() && this.section === "updates") this.render();
      this.dialog.querySelector('[data-section="updates"]')?.classList.toggle("has-update", !!updates.get().info);
    });
  }

  isOpen(): boolean {
    return this.dialog.open;
  }

  open(section?: Section): void {
    if (section) this.section = section;
    this.render();
    this.dialog.showModal();
  }

  private syncThemes(): void {
    const cur = this.store.get().theme;
    this.dialog.querySelectorAll<HTMLButtonElement>(".theme-card").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.theme === cur)));
  }

  private themeCard(th: Theme, current: string, custom: boolean): string {
    const term = th.terminal;
    const dots = (["red", "green", "yellow", "blue", "magenta", "cyan"] as const).map((k) => `<i style="background:${term[k]}"></i>`).join("");
    return `<button type="button" class="theme-card" data-theme="${attr(th.id)}" aria-pressed="${th.id === current}">
      <span class="theme-preview" style="background:${term.background};color:${term.foreground}"><span><span style="color:${th.ui.accent}">❯</span> git status</span><span class="dots">${dots}</span></span>
      <span class="theme-name">${custom ? attr(th.name) : t(th.name)}${custom ? ` <em>${t("propio")}</em>` : ""}</span></button>`;
  }

  private lookHtml(s: Settings): string {
    const cards = THEME_IDS.map((id) => this.themeCard(resolveTheme(id), s.theme, false))
      .concat(s.customThemes.map((c) => this.themeCard(resolveTheme(c.id, s.customThemes), s.theme, true))).join("");
    const custom = s.customThemes.find((c) => c.id === s.theme);
    const color = (key: string, label: string, value: string) =>
      `<label class="swatch">${t(label)}<input type="color" data-color="${key}" value="${value}"></label>`;
    const editor = custom
      ? `<div class="theme-editor">
          <div class="grid2">
            <label>${t("Nombre del tema")} <input name="themeName" value="${attr(custom.name)}" maxlength="40"></label>
            <label>${t("Tipo")}
              <select name="themeDark"><option value="1" ${custom.dark ? "selected" : ""}>${t("Oscuro")}</option><option value="0" ${custom.dark ? "" : "selected"}>${t("Claro")}</option></select>
            </label>
          </div>
          <div class="swatches">
            ${color("background", "Fondo", custom.background)}${color("foreground", "Texto", custom.foreground)}
            ${color("cursor", "Cursor", custom.cursor)}${color("selection", "Selección", custom.selection)}${color("accent", "Acento", custom.accent)}
          </div>
          <h4>${t("Colores ANSI (normales y brillantes)")}</h4>
          <div class="ansi-grid">${custom.ansi.map((v, i) => `<input type="color" data-ansi="${i}" value="${v}" title="${t(ANSI_LABEL[i % 8])}${i >= 8 ? ` · ${t("brillante")}` : ""}" aria-label="${t(ANSI_LABEL[i % 8])}${i >= 8 ? ` ${t("brillante")}` : ""}">`).join("")}</div>
          <div class="row-btns"><button type="button" class="rv-btn danger" data-act="delete-theme">${t("Eliminar este tema")}</button></div>
        </div>`
      : "";
    const opacityCtl = isMac
      ? `<label>${t("Opacidad del fondo")} <span class="range"><input name="opacity" type="range" min="0.5" max="1" step="0.05" value="${s.opacity}"><output>${Math.round(s.opacity * 100)}%</output></span></label>
         <label class="check"><input name="blur" type="checkbox" ${s.blur ? "checked" : ""}> ${t("Desenfocar lo que hay detrás de la ventana")}</label>`
      : `<p class="hint">${t("La transparencia de la ventana solo está disponible en macOS.")}</p>`;
    return `
      <section><h3>${t("Tema")}</h3><div class="theme-grid">${cards}</div>
        <div class="row-btns"><button type="button" class="rv-btn" data-act="customize">${custom ? t("Duplicar este tema") : t("Personalizar este tema")}</button></div>
        ${editor}
      </section>
      <section class="grid2">
        ${opacityCtl}
        <label>${t("Margen horizontal")} <span class="range"><input name="padX" type="range" min="0" max="40" step="1" value="${s.paddingX}"><output>${s.paddingX}px</output></span></label>
        <label>${t("Margen vertical")} <span class="range"><input name="padY" type="range" min="0" max="40" step="1" value="${s.paddingY}"><output>${s.paddingY}px</output></span></label>
      </section>`;
  }

  private textHtml(s: Settings): string {
    const customFont = !FONTS.includes(s.fontFamily);
    const weights = (name: string, cur: FontWeight) =>
      `<select name="${name}">${FONT_WEIGHTS.map((w) => `<option value="${w}" ${w === cur ? "selected" : ""}>${t(WEIGHT_LABEL[w])}</option>`).join("")}</select>`;
    return `
      <section class="grid2">
        <label>${t("Fuente")}
          <select name="font">${FONTS.map((f) => `<option ${f === s.fontFamily ? "selected" : ""}>${f}</option>`).join("")}<option value="__custom" ${customFont ? "selected" : ""}>${t("Otra…")}</option></select>
        </label>
        <label class="custom-font" ${customFont ? "" : "hidden"}>${t("Nombre de la fuente")}
          <input name="customFont" value="${customFont ? attr(s.fontFamily) : ""}" placeholder="${t("Ej. Berkeley Mono")}">
        </label>
        <label>${t("Tamaño")} <input name="size" type="number" min="${FONT_SIZE.min}" max="${FONT_SIZE.max}" value="${s.fontSize}"></label>
        <label>${t("Grosor")} ${weights("weight", s.fontWeight)}</label>
        <label>${t("Grosor de la negrita")} ${weights("weightBold", s.fontWeightBold)}</label>
        <label>${t("Interlineado")} <span class="range"><input name="lh" type="range" min="1" max="1.6" step="0.05" value="${s.lineHeight}"><output>${s.lineHeight.toFixed(2)}</output></span></label>
        <label>${t("Espacio entre letras")} <span class="range"><input name="ls" type="range" min="-2" max="5" step="0.5" value="${s.letterSpacing}"><output>${s.letterSpacing}px</output></span></label>
        <label>${t("Contraste mínimo")} <span class="range"><input name="contrast" type="range" min="1" max="7" step="0.5" value="${s.minimumContrast}"><output>${s.minimumContrast === 1 ? t("Sin ajustar") : s.minimumContrast}</output></span></label>
        <label>${t("Cursor")}
          <select name="cursor">${(["bar", "block", "underline"] as CursorStyle[]).map((c) => `<option value="${c}" ${c === s.cursorStyle ? "selected" : ""}>${t({ bar: "Barra", block: "Bloque", underline: "Subrayado" }[c])}</option>`).join("")}</select>
        </label>
      </section>
      <section class="checks">
        <label class="check"><input name="blink" type="checkbox" ${s.cursorBlink ? "checked" : ""}> ${t("Cursor parpadeante")}</label>
        <label class="check"><input name="bright" type="checkbox" ${s.boldIsBright ? "checked" : ""}> ${t("Mostrar la negrita con colores brillantes")}</label>
      </section>`;
  }

  private inputHtml(s: Settings): string {
    return `
      <section class="checks">
        <label class="check"><input name="hl" type="checkbox" ${s.highlightInput ? "checked" : ""}> ${t("Resaltar lo que escribes con otro color")}</label>
        <label class="check"><input name="ul" type="checkbox" ${s.underlineInput ? "checked" : ""}> ${t("Subrayar lo que escribes")}</label>
      </section>
      <section class="grid2">
        <label>${t("Color de lo que escribes")}
          <select name="inputColor">${INPUT_COLORS.map((c) => `<option value="${c}" ${c === s.inputColor ? "selected" : ""}>${t(COLOR_LABEL[c])}</option>`).join("")}</select>
        </label>
      </section>
      <p class="hint">${t("El color y el subrayado se aplican a los paneles nuevos.")}</p>
      <section class="checks">
        <h3>${t("Vista de chat")}</h3>
        <label class="check"><input name="chat" type="checkbox" ${s.chatView ? "checked" : ""}> ${t("Mostrar la terminal como un chat: tus comandos a la derecha y las respuestas a la izquierda")}</label>
        <p class="hint">${t("Funciona con zsh y bash. Los programas de pantalla completa (vim, htop) y las sesiones de IA se ven como siempre. Haz clic en un comando para volver a escribirlo.")}</p>
      </section>
      <section class="checks">
        <h3>${t("Proyectos de Python y Node")}</h3>
        <label class="check"><input name="autoEnv" type="checkbox" ${s.autoEnv ? "checked" : ""}> ${t("Activar solo el entorno del proyecto al entrar a su carpeta (.venv de Python y versión de Node de .nvmrc)")}</label>
        <p class="hint">${t("Funciona con zsh, bash y PowerShell. Para Node usa fnm o nvm si los tienes. Se aplica a los paneles nuevos.")}</p>
        <label class="check"><input name="suggestions" type="checkbox" ${s.suggestions ? "checked" : ""}> ${t("Sugerencias y errores mientras escribes en el editor (Python, JavaScript y TypeScript)")}</label>
        <label class="check"><input name="formatOnSave" type="checkbox" ${s.formatOnSave ? "checked" : ""}> ${t("Formatear al guardar en el editor (gofmt, rustfmt y, si el proyecto los usa, Prettier, Biome, Ruff, Black, Pint, PHP CS Fixer, RuboCop, google-java-format, ktlint, CSharpier, clang-format, SwiftFormat o swift-format)")}</label>
      </section>`;
  }

  private terminalHtml(s: Settings): string {
    const metric = (k: keyof MetricsShown, label: string) => `<label class="check"><input data-metric="${k}" type="checkbox" ${s.metrics[k] ? "checked" : ""}> ${label}</label>`;
    return `
      <section class="grid2">
        <label>${t("Idioma")}
          <select name="lang">${LANGS.map((l) => `<option value="${l.id}" ${l.id === s.language ? "selected" : ""}>${l.name}</option>`).join("")}</select>
        </label>
        <label>${t("Shell")} <input name="shell" list="shell-list" value="${attr(s.shell)}" placeholder="${t("El del sistema (p. ej. /bin/zsh)")}">
          <datalist id="shell-list">${shellOptions.map((x) => `<option value="${attr(x.path)}">${attr(x.name)}</option>`).join("")}</datalist>
        </label>
        <label>${t("Historial (líneas)")} <input name="scrollback" type="number" min="1000" max="100000" step="1000" value="${s.scrollback}"></label>
        <label>${t("Campana")}
          <select name="bell">${(["visual", "sound", "none"] as BellStyle[]).map((b) => `<option value="${b}" ${b === s.bell ? "selected" : ""}>${t({ visual: "Destello", sound: "Sonido", none: "Ninguna" }[b])}</option>`).join("")}</select>
        </label>
      </section>
      <section class="checks">
        <label class="check"><input name="meta" type="checkbox" ${s.optionAsMeta ? "checked" : ""}> ${t("Usar Option como Meta (para atajos de shell como Option+B)")}</label>
        <label class="check"><input name="copySel" type="checkbox" ${s.copyOnSelect ? "checked" : ""}> ${t("Copiar al seleccionar")}</label>
      </section>
      <section><h3>${t("Barra inferior")}</h3><div class="checks inline">
        ${metric("cpu", "CPU")}${metric("gpu", "GPU")}${metric("ram", "RAM")}${metric("net", t("Red"))}
      </div></section>
      <section class="grid2">
        <label>${t("Rendimiento")}
          <select name="perf">${(["auto", "normal", "ahorro"] as PerfMode[]).map((m) => `<option value="${m}" ${m === s.perfMode ? "selected" : ""}>${t({ auto: "Automático (ahorra con batería o carga alta)", normal: "Normal", ahorro: "Ahorro siempre" }[m])}</option>`).join("")}</select>
        </label>
      </section>
      <section class="checks inline">
        <button type="button" class="rv-btn" data-act="diagnostics">${t("Exportar diagnóstico")}</button>
      </section>
      <p class="hint">${t("Atajos: ⌘T nueva pestaña · ⌘D dividir a la derecha · ⌘⇧D dividir abajo · ⌘W cerrar panel · ⌘⌥ flechas para moverte entre paneles · ⌘+ y ⌘− tamaño de letra")}</p>`;
  }

  private updatesHtml(s: Settings): string {
    const u: UpdateState = updates.get();
    if (u.store) {
      return `
      <section>
        <p class="upd-status">${t("Versión instalada: {v}", { v: attr(u.current || "—") })}</p>
        <p class="hint">${t("Instalaste Terminal Morph desde Microsoft Store: la tienda instala sola las versiones nuevas. Para buscarlas a mano, abre Microsoft Store › Descargas.")}</p>
      </section>`;
    }
    const when = u.checkedAt ? new Date(u.checkedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "";
    let status: string;
    if (u.checking) status = `<p class="upd-status">${t("Buscando…")}</p>`;
    else if (u.info) {
      const i = u.info;
      const action = u.downloaded
        ? `<p class="upd-ok">${t("Descargado en {path}. Se abrió el instalador: en Mac arrastra la app a Aplicaciones y reemplaza la anterior; en Windows sigue el asistente. Luego vuelve a abrir Terminal Morph.", { path: attr(u.downloaded) })}</p>`
        : `<button type="button" class="rv-btn primary" data-act="install" ${u.downloading ? "disabled" : ""}>${u.downloading ? t("Descargando…") : i.asset ? t("Descargar e instalar {v}", { v: attr(i.version) }) : t("Abrir la descarga de {v}", { v: attr(i.version) })}</button>`;
      status = `<div class="upd-card">
          <strong>${t("Hay una versión nueva: {v}", { v: attr(i.version) })}</strong>
          ${i.notes ? `<pre class="upd-notes">${attr(i.notes)}</pre>` : ""}
          <div class="checks inline">${action}${i.page ? `<button type="button" class="rv-btn" data-act="release-page">${t("Ver en GitHub")}</button>` : ""}</div>
        </div>`;
    } else if (u.checkedAt) status = `<p class="upd-status">${t("Ya tienes la última versión ({v})", { v: attr(u.current) })}</p>`;
    else status = "";
    return `
      <section>
        <p class="upd-status">${t("Versión instalada: {v}", { v: attr(u.current || "—") })}${when ? ` · ${t("revisado {when}", { when: attr(when) })}` : ""}</p>
        ${status}
        ${u.error ? `<p class="upd-err">${attr(u.error)}</p>` : ""}
        <div class="checks inline"><button type="button" class="rv-btn" data-act="updates" ${u.checking ? "disabled" : ""}>${t("Buscar actualizaciones")}</button></div>
        <label class="check"><input name="autoUpdate" type="checkbox" ${s.autoUpdate ? "checked" : ""}> ${t("Instalar sola la versión nueva al abrir la app")}</label>
        <p class="hint">${t("Se revisa sola al abrir la app y una vez al día, en los Releases de GitHub del proyecto.")}</p>
      </section>
      <section class="grid2">
        <label>${t("Canal propio (opcional)")} <input name="updateUrl" value="${attr(s.updateUrl)}" placeholder="https://…/latest.json"></label>
      </section>`;
  }

  private render(): void {
    const s = this.store.get();
    const body = { look: this.lookHtml, text: this.textHtml, input: this.inputHtml, terminal: this.terminalHtml, updates: this.updatesHtml }[this.section].call(this, s);
    this.dialog.innerHTML = `
      <form method="dialog" class="settings-body">
        <header><h2>${t("Ajustes")}</h2><button class="icon-btn" value="close" aria-label="${t("Cerrar ajustes")}">×</button></header>
        <nav class="set-tabs" role="tablist">${SECTIONS.map((x) => `<button type="button" role="tab" data-section="${x.id}" aria-selected="${x.id === this.section}"${x.id === "updates" && updates.get().info ? ' class="has-update"' : ""}>${t(x.label)}</button>`).join("")}</nav>
        ${body}
      </form>`;
    this.bind(this.dialog.querySelector("form")!);
  }

  private bind(f: HTMLFormElement): void {
    const s = this.store.get();
    const on = <T extends HTMLInputElement | HTMLSelectElement>(name: string, ev: string, fn: (el: T) => void) => {
      const el = f.querySelector<T>(`[name="${name}"]`);
      el?.addEventListener(ev, () => fn(el));
    };
    const range = (name: string, fmt: (v: number) => string, apply: (v: number) => void) =>
      on<HTMLInputElement>(name, "input", (el) => {
        const v = Number(el.value);
        el.parentElement!.querySelector("output")!.textContent = fmt(v);
        apply(v);
      });

    f.querySelectorAll<HTMLButtonElement>("[data-section]").forEach((b) => b.addEventListener("click", () => {
      this.section = b.dataset.section as Section;
      this.render();
    }));

    // Apariencia
    f.querySelectorAll<HTMLButtonElement>(".theme-card").forEach((b) => b.addEventListener("click", () => {
      this.store.update({ theme: b.dataset.theme! });
      this.render();
    }));
    f.querySelector('[data-act="customize"]')?.addEventListener("click", () => {
      const base = resolveTheme(s.theme, s.customThemes);
      const id = `custom-${Date.now().toString(36)}`;
      const name = t("{name} (mío)", { name: s.customThemes.some((c) => c.id === base.id) ? base.name : t(base.name) });
      this.store.update({ customThemes: [...s.customThemes, customFrom(base, id, name)], theme: id });
      this.render();
    });
    const editCustom = (patch: Partial<CustomTheme> | ((c: CustomTheme) => Partial<CustomTheme>)) => {
      const cur = this.store.get();
      this.store.update({
        customThemes: cur.customThemes.map((c) => (c.id === cur.theme ? { ...c, ...(typeof patch === "function" ? patch(c) : patch) } : c)),
      });
    };
    f.querySelectorAll<HTMLInputElement>("[data-color]").forEach((el) => el.addEventListener("input", () => editCustom({ [el.dataset.color!]: el.value })));
    f.querySelectorAll<HTMLInputElement>("[data-ansi]").forEach((el) => el.addEventListener("input", () => editCustom((c) => {
      const ansi = [...c.ansi];
      ansi[Number(el.dataset.ansi)] = el.value;
      return { ansi };
    })));
    on<HTMLInputElement>("themeName", "change", (el) => {
      editCustom({ name: el.value.trim() || t("Mi tema") });
      this.render();
    });
    on<HTMLSelectElement>("themeDark", "change", (el) => editCustom({ dark: el.value === "1" }));
    f.querySelector('[data-act="delete-theme"]')?.addEventListener("click", () => {
      const cur = this.store.get();
      this.store.update({ customThemes: cur.customThemes.filter((c) => c.id !== cur.theme), theme: "noche" });
      this.render();
    });
    range("opacity", (v) => `${Math.round(v * 100)}%`, (v) => this.store.update({ opacity: v }));
    on<HTMLInputElement>("blur", "change", (el) => this.store.update({ blur: el.checked }));
    range("padX", (v) => `${v}px`, (v) => this.store.update({ paddingX: v }));
    range("padY", (v) => `${v}px`, (v) => this.store.update({ paddingY: v }));

    // Texto
    on<HTMLSelectElement>("font", "change", (el) => {
      const box = f.querySelector<HTMLElement>(".custom-font")!;
      box.hidden = el.value !== "__custom";
      if (el.value === "__custom") f.querySelector<HTMLInputElement>('[name="customFont"]')!.focus();
      else this.store.update({ fontFamily: el.value });
    });
    on<HTMLInputElement>("customFont", "change", (el) => el.value.trim() && this.store.update({ fontFamily: el.value.trim() }));
    on<HTMLInputElement>("size", "change", (el) => this.store.update({ fontSize: Number(el.value) }));
    on<HTMLSelectElement>("weight", "change", (el) => this.store.update({ fontWeight: el.value as FontWeight }));
    on<HTMLSelectElement>("weightBold", "change", (el) => this.store.update({ fontWeightBold: el.value as FontWeight }));
    range("lh", (v) => v.toFixed(2), (v) => this.store.update({ lineHeight: v }));
    range("ls", (v) => `${v}px`, (v) => this.store.update({ letterSpacing: v }));
    range("contrast", (v) => (v === 1 ? t("Sin ajustar") : String(v)), (v) => this.store.update({ minimumContrast: v }));
    on<HTMLSelectElement>("cursor", "change", (el) => this.store.update({ cursorStyle: el.value as CursorStyle }));
    on<HTMLInputElement>("blink", "change", (el) => this.store.update({ cursorBlink: el.checked }));
    on<HTMLInputElement>("bright", "change", (el) => this.store.update({ boldIsBright: el.checked }));

    // Escritura y chat
    on<HTMLInputElement>("hl", "change", (el) => this.store.update({ highlightInput: el.checked }));
    on<HTMLInputElement>("ul", "change", (el) => this.store.update({ underlineInput: el.checked }));
    on<HTMLSelectElement>("inputColor", "change", (el) => this.store.update({ inputColor: el.value as InputColor }));
    on<HTMLInputElement>("chat", "change", (el) => this.store.update({ chatView: el.checked }));
    on<HTMLInputElement>("autoEnv", "change", (el) => this.store.update({ autoEnv: el.checked }));
    on<HTMLInputElement>("suggestions", "change", (el) => this.store.update({ suggestions: el.checked }));
    on<HTMLInputElement>("formatOnSave", "change", (el) => this.store.update({ formatOnSave: el.checked }));

    // Terminal
    on<HTMLSelectElement>("lang", "change", (el) => {
      this.store.update({ language: el.value as Lang });
      this.render(); // los textos de esta ventana cambian de idioma al momento
    });
    on<HTMLInputElement>("shell", "change", (el) => this.store.update({ shell: el.value.trim() }));
    on<HTMLSelectElement>("perf", "change", (el) => this.store.update({ perfMode: el.value as PerfMode }));
    on<HTMLInputElement>("updateUrl", "change", (el) => {
      const v = el.value.trim();
      if (v === "" || /^https:\/\/\S+$/.test(v)) this.store.update({ updateUrl: v });
      else el.setCustomValidity(t("Debe empezar con https://"));
      el.reportValidity();
    });
    on<HTMLInputElement>("autoUpdate", "change", (el) => this.store.update({ autoUpdate: el.checked }));
    f.querySelector('[data-act="updates"]')?.addEventListener("click", () => window.dispatchEvent(new Event("morph:check-updates")));
    f.querySelector('[data-act="install"]')?.addEventListener("click", () => window.dispatchEvent(new Event("morph:install-update")));
    f.querySelector('[data-act="release-page"]')?.addEventListener("click", () => {
      const page = updates.get().info?.page;
      if (page) void tools.openExternal(page).catch(() => {});
    });
    f.querySelector('[data-act="diagnostics"]')?.addEventListener("click", () => window.dispatchEvent(new Event("morph:diagnostics")));
    on<HTMLInputElement>("scrollback", "change", (el) => this.store.update({ scrollback: Number(el.value) }));
    on<HTMLSelectElement>("bell", "change", (el) => this.store.update({ bell: el.value as BellStyle }));
    on<HTMLInputElement>("meta", "change", (el) => this.store.update({ optionAsMeta: el.checked }));
    on<HTMLInputElement>("copySel", "change", (el) => this.store.update({ copyOnSelect: el.checked }));
    f.querySelectorAll<HTMLInputElement>("[data-metric]").forEach((el) => el.addEventListener("change", () => {
      this.store.update({ metrics: { ...this.store.get().metrics, [el.dataset.metric!]: el.checked } });
    }));
  }
}

