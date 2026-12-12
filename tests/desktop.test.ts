import { describe, expect, it } from "vitest";
import { compareVersions, parseManifest, scrubText, shouldSave } from "../src/desktop";
import { sanitize } from "../src/settings";

describe("actualizaciones", () => {
  it("compara versiones", () => {
    expect(compareVersions("0.3.1", "0.3.0")).toBe(1);
    expect(compareVersions("v0.3.0", "0.3.0")).toBe(0);
    expect(compareVersions("0.10.0", "0.9.9")).toBe(1);
    expect(compareVersions("1.0.0-beta", "1.0.1")).toBe(-1);
  });
  it("lee el manifiesto y elige la descarga del sistema", () => {
    const m = JSON.stringify({ version: "0.3.1", notes: "n", url: "https://x/all", platforms: { windows: { url: "https://x/win.exe" } } });
    expect(parseManifest(m, "windows")?.url).toBe("https://x/win.exe");
    expect(parseManifest(m, "macos")?.url).toBe("https://x/all");
    expect(parseManifest(JSON.stringify({ version: "1", url: "http://inseguro" }), "macos")).toBeNull();
    expect(parseManifest("no json", "macos")).toBeNull();
  });
  it("solo guarda canales https", () => {
    expect(sanitize({ updateUrl: "https://a.b/latest.json" }).updateUrl).toBe("https://a.b/latest.json");
    expect(sanitize({ updateUrl: "http://a.b" }).updateUrl).toBe("");
    expect(sanitize({ perfMode: "turbo" }).perfMode).toBe("auto");
  });
});

describe("rendimiento y diagnóstico", () => {
  it("ahorra con batería o CPU alta sostenida", () => {
    expect(shouldSave("auto", true, [])).toBe(true);
    expect(shouldSave("auto", false, [90, 95, 99])).toBe(true);
    expect(shouldSave("auto", false, [90, 20, 99])).toBe(false);
    expect(shouldSave("normal", true, [99, 99, 99])).toBe(false);
    expect(shouldSave("ahorro", false, [])).toBe(true);
  });
  it("quita la carpeta de inicio y el usuario", () => {
    expect(scrubText("/Users/ana/proyecto de ana y anabel", "/Users/ana")).toBe("~/proyecto de <usuario> y anabel");
    expect(scrubText("C:\\Users\\ana\\x", "C:\\Users\\ana")).toBe("~\\x");
  });
});
