import "@xterm/xterm/css/xterm.css";
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/700.css";
import "./styles.css";
import { App } from "./app";
import { setLang } from "./i18n";
import { SettingsStore } from "./settings";
import { captureErrors } from "./desktop";

captureErrors();

async function boot() {
  const store = new SettingsStore();
  setLang(store.get().language);
  // xterm mide la fuente al abrirse: hay que cargarla antes del primer panel.
  try {
    await Promise.all([
      document.fonts.load(`14px "JetBrains Mono"`),
      document.fonts.load(`bold 14px "JetBrains Mono"`),
    ]);
  } catch {
    /* si falla, xterm usa la fuente de respaldo */
  }
  await new App(store).start();
}

void boot();
