import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, SettingsStore, fontStack, sanitize } from "../src/settings";

describe("ajustes", () => {
  it("ignora valores rotos y limita rangos", () => {
    expect(sanitize(null)).toEqual(DEFAULT_SETTINGS);
    const s = sanitize({ theme: "inexistente", fontSize: 99, lineHeight: 0.3, cursorStyle: "x", scrollback: 5 });
    expect(s.theme).toBe("noche");
    expect(s.fontSize).toBe(32);
    expect(s.lineHeight).toBe(1);
    expect(s.cursorStyle).toBe("bar");
    expect(s.scrollback).toBe(1000);
  });

  it("idioma: respeta el guardado y deja en español los ajustes viejos", () => {
    expect(sanitize({ language: "en" }).language).toBe("en");
    expect(sanitize({ theme: "bosque" }).language).toBe("es");
  });

  it("guarda y vuelve a cargar", () => {
    const mem = new Map<string, string>();
    const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    const a = new SettingsStore(storage);
    let seen = 0;
    a.subscribe((s) => (seen = s.fontSize));
    a.update({ theme: "tinta", fontSize: 16 });
    expect(seen).toBe(16);
    expect(new SettingsStore(storage).get()).toMatchObject({ theme: "tinta", fontSize: 16 });
  });

  it("arma la lista de fuentes con respaldo", () => {
    expect(fontStack("JetBrains Mono")).toMatch(/^"JetBrains Mono", "SF Mono", Menlo/);
  });
});
