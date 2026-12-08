import { FONT_SIZE, type CursorStyle, type SettingsStore } from "./settings";
import { LANGS, t, type Lang } from "./i18n";
import { THEME_IDS, THEMES } from "./themes";

const FONTS = ["JetBrains Mono", "SF Mono", "Menlo", "Monaco", "Fira Code", "Cascadia Code"];

/** Ventana de ajustes (⌘,). Cada cambio se aplica al momento y se guarda. */
export class SettingsPanel {
  private dialog = document.getElementById("settings") as HTMLDialogElement;

  constructor(private store: SettingsStore) {
    this.dialog.addEventListener("close", () => document.querySelector<HTMLElement>(".pane.focused .xterm-helper-textarea")?.focus());
    this.dialog.addEventListener("click", (e) => e.target === this.dialog && this.dialog.close());
    store.subscribe(() => this.isOpen() && this.syncThemes());
  }

  isOpen(): boolean {
    return this.dialog.open;
  }

  open(): void {
    this.render();
    this.dialog.showModal();
  }

  private syncThemes(): void {
    const cur = this.store.get().theme;
    this.dialog.querySelectorAll<HTMLButtonElement>(".theme-card").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.theme === cur)));
  }

  private render(): void {
    const s = this.store.get();
    const custom = !FONTS.includes(s.fontFamily);
    const themeCards = THEME_IDS.map((id) => {
      const th = THEMES[id];
      const dots = (["red", "green", "yellow", "blue", "magenta", "cyan"] as const).map((k) => `<i style="background:${th.terminal[k]}"></i>`).join("");
      return `<button type="button" class="theme-card" data-theme="${id}" aria-pressed="${id === s.theme}">
        <span class="theme-preview" style="background:${th.terminal.background};color:${th.terminal.foreground}"><span><span style="color:${th.ui.accent}">❯</span> git status</span><span class="dots">${dots}</span></span>
        <span class="theme-name">${t(th.name)}</span></button>`;
    }).join("");

    this.dialog.innerHTML = `
      <form method="dialog" class="settings-body">
        <header><h2>${t("Ajustes")}</h2><button class="icon-btn" value="close" aria-label="${t("Cerrar ajustes")}">×</button></header>
        <section><h3>${t("Tema")}</h3><div class="theme-grid">${themeCards}</div></section>
        <section class="grid2">
          <label>${t("Idioma")}
            <select name="lang">${LANGS.map((l) => `<option value="${l.id}" ${l.id === s.language ? "selected" : ""}>${l.name}</option>`).join("")}</select>
          </label>
          <label>${t("Fuente")}
            <select name="font">${FONTS.map((f) => `<option ${f === s.fontFamily ? "selected" : ""}>${f}</option>`).join("")}<option value="__custom" ${custom ? "selected" : ""}>${t("Otra…")}</option></select>
          </label>
          <label class="custom-font" ${custom ? "" : "hidden"}>${t("Nombre de la fuente")}
            <input name="customFont" value="${custom ? s.fontFamily.replace(/"/g, "&quot;") : ""}" placeholder="${t("Ej. Berkeley Mono")}">
          </label>
          <label>${t("Tamaño")} <input name="size" type="number" min="${FONT_SIZE.min}" max="${FONT_SIZE.max}" value="${s.fontSize}"></label>
          <label>${t("Interlineado")} <span class="range"><input name="lh" type="range" min="1" max="1.6" step="0.05" value="${s.lineHeight}"><output>${s.lineHeight.toFixed(2)}</output></span></label>
          <label>${t("Cursor")}
            <select name="cursor">${(["bar", "block", "underline"] as CursorStyle[]).map((c) => `<option value="${c}" ${c === s.cursorStyle ? "selected" : ""}>${t({ bar: "Barra", block: "Bloque", underline: "Subrayado" }[c])}</option>`).join("")}</select>
          </label>
          <label>${t("Historial (líneas)")} <input name="scrollback" type="number" min="1000" max="100000" step="1000" value="${s.scrollback}"></label>
        </section>
        <section class="checks">
          <label class="check"><input name="blink" type="checkbox" ${s.cursorBlink ? "checked" : ""}> ${t("Cursor parpadeante")}</label>
          <label class="check"><input name="hl" type="checkbox" ${s.highlightInput ? "checked" : ""}> ${t("Resaltar en otro color lo que escribes (aplica a paneles nuevos)")}</label>
          <label class="check"><input name="meta" type="checkbox" ${s.optionAsMeta ? "checked" : ""}> ${t("Usar Option como Meta (para atajos de shell como Option+B)")}</label>
        </section>
        <p class="hint">${t("Atajos: ⌘T nueva pestaña · ⌘D dividir a la derecha · ⌘⇧D dividir abajo · ⌘W cerrar panel · ⌘⌥ flechas para moverte entre paneles · ⌘+ y ⌘− tamaño de letra")}</p>
      </form>`;

    const f = this.dialog.querySelector("form")!;
    const q = <T extends HTMLElement>(n: string) => f.querySelector<T>(`[name="${n}"]`)!;
    f.querySelectorAll<HTMLButtonElement>(".theme-card").forEach((b) => b.addEventListener("click", () => this.store.update({ theme: b.dataset.theme as never })));
    q<HTMLSelectElement>("font").addEventListener("change", (e) => {
      const v = (e.target as HTMLSelectElement).value;
      const box = f.querySelector<HTMLElement>(".custom-font")!;
      box.hidden = v !== "__custom";
      if (v === "__custom") q<HTMLInputElement>("customFont").focus();
      else this.store.update({ fontFamily: v });
    });
    q<HTMLInputElement>("customFont").addEventListener("change", (e) => {
      const v = (e.target as HTMLInputElement).value.trim();
      if (v) this.store.update({ fontFamily: v });
    });
    q<HTMLInputElement>("size").addEventListener("change", (e) => this.store.update({ fontSize: Number((e.target as HTMLInputElement).value) }));
    q<HTMLInputElement>("lh").addEventListener("input", (e) => {
      const v = Number((e.target as HTMLInputElement).value);
      f.querySelector("output")!.textContent = v.toFixed(2);
      this.store.update({ lineHeight: v });
    });
    q<HTMLSelectElement>("lang").addEventListener("change", (e) => {
      this.store.update({ language: (e.target as HTMLSelectElement).value as Lang });
      this.render(); // los textos de esta ventana cambian de idioma al momento
    });
    q<HTMLSelectElement>("cursor").addEventListener("change", (e) => this.store.update({ cursorStyle: (e.target as HTMLSelectElement).value as CursorStyle }));
    q<HTMLInputElement>("scrollback").addEventListener("change", (e) => this.store.update({ scrollback: Number((e.target as HTMLInputElement).value) }));
    q<HTMLInputElement>("blink").addEventListener("change", (e) => this.store.update({ cursorBlink: (e.target as HTMLInputElement).checked }));
    q<HTMLInputElement>("hl").addEventListener("change", (e) => this.store.update({ highlightInput: (e.target as HTMLInputElement).checked }));
    q<HTMLInputElement>("meta").addEventListener("change", (e) => this.store.update({ optionAsMeta: (e.target as HTMLInputElement).checked }));
  }
}
