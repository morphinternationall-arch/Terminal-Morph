import { describe, expect, it } from "vitest";
import { customFrom, fromCustom, inputTextStyle, mix, resolveTheme, sanitizeCustom, terminalTheme, THEME_IDS, THEMES, withAlpha } from "../src/themes";
import { sanitize } from "../src/settings";
import { formatMetrics, formatRate } from "../src/tools";
import { xterm256 } from "../src/chat";

describe("temas", () => {
  it("hay 10 temas incluidos, todos con los 16 colores", () => {
    expect(THEME_IDS.length).toBe(10);
    for (const id of THEME_IDS) expect(THEMES[id as keyof typeof THEMES].terminal.brightWhite).toMatch(/^#/);
  });

  it("un tema propio se crea, se valida y se resuelve", () => {
    const c = customFrom(THEMES.bosque, "custom-x", "Mío");
    expect(c.ansi).toHaveLength(16);
    expect(sanitizeCustom({ ...c, background: "rojo", ansi: ["#000000"] })).toMatchObject({ background: "#15161d", foreground: c.foreground, ansi: expect.arrayContaining(["#000000"]) });
    expect(sanitizeCustom({ id: "otro" })).toBeNull();
    const th = resolveTheme("custom-x", [{ ...c, accent: "#ff0000" }]);
    expect(th.ui.accent).toBe("#ff0000");
    expect(resolveTheme("no-existe").id).toBe("noche");
    expect(fromCustom(c).terminal.red).toBe(c.ansi[1]);
  });

  it("colores: mezcla y transparencia", () => {
    expect(mix("#000000", "#ffffff", 0.5)).toBe("#808080");
    expect(withAlpha("#ff0000", 0.5)).toBe("rgba(255, 0, 0, 0.50)");
    expect(withAlpha("#ff0000", 1)).toBe("#ff0000");
    expect(terminalTheme(THEMES.noche, 0.8).background).toMatch(/^rgba/);
  });

  it("ajustes: un tema propio guardado se conserva; valores fuera de rango se limitan", () => {
    const c = customFrom(THEMES.noche, "custom-a", "A");
    const s = sanitize({ theme: "custom-a", customThemes: [c, c], opacity: 0.1, paddingX: 99, bell: "x", inputColor: "cyan", metrics: { gpu: false } });
    expect(s.theme).toBe("custom-a");
    expect(s.customThemes).toHaveLength(1);
    expect(s.opacity).toBe(0.5);
    expect(s.paddingX).toBe(40);
    expect(s.bell).toBe("visual");
    expect(s.inputColor).toBe("cyan");
    expect(s.metrics).toEqual({ cpu: true, gpu: false, ram: true, net: true });
    expect(sanitize({ theme: "custom-borrado" }).theme).toBe("noche");
  });
});

describe("métricas y colores de la vista de chat", () => {
  it("formatea la barra inferior según lo elegido", () => {
    expect(formatRate(500)).toBe("500 B/s");
    expect(formatRate(20480)).toBe("20 KB/s");
    expect(formatRate(3.5 * 1024 ** 2)).toBe("3.5 MB/s");
    const m = { cpu: 12.4, gpu: 30, mem_used: 8 * 1024 ** 3, mem_total: 16 * 1024 ** 3, net_rx: 2048, net_tx: 100 };
    expect(formatMetrics(m, { cpu: true, gpu: true, ram: true, net: true })).toBe("CPU 12%   GPU 30%   RAM 8.0/16.0 GB   ↓ 2 KB/s  ↑ 100 B/s");
    expect(formatMetrics({ ...m, gpu: null }, { cpu: false, gpu: true, ram: false, net: false })).toBe("");
  });

  it("paleta de 256 colores", () => {
    expect(xterm256(16)).toBe("#000000");
    expect(xterm256(196)).toBe("#ff0000");
    expect(xterm256(232)).toBe("#080808");
  });

  it("el color de lo que escribes sale de la paleta del tema", () => {
    const th = THEMES.tinta;
    expect(inputTextStyle(th, { highlight: true, underline: true, color: "red" })).toEqual({ color: th.terminal.red, decoration: "underline" });
    expect(inputTextStyle(th, { highlight: false, underline: false, color: "red" })).toEqual({ color: th.terminal.foreground, decoration: "none" });
  });
});
