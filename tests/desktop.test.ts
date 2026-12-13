import { describe, expect, it } from "vitest";
import { compareVersions, parseManifest, scrubText, shouldSave } from "../src/desktop";
import { sanitize } from "../src/settings";
import { installerName } from "../src/updates";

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
  it("lee el último release de GitHub y elige el instalador de cada sistema", () => {
    const dl = "https://github.com/morphinternationall-arch/Terminal-Morph/releases/download/v0.4.0/";
    const rel = JSON.stringify({
      tag_name: "v0.4.0", body: "Notas", html_url: "https://github.com/morphinternationall-arch/Terminal-Morph/releases/tag/v0.4.0",
      assets: [{ name: "Terminal.Morph_0.4.0_universal.dmg", browser_download_url: dl + "Terminal.Morph_0.4.0_universal.dmg" }, { name: "Terminal.Morph_0.4.0_x64-setup.exe", browser_download_url: dl + "Terminal.Morph_0.4.0_x64-setup.exe" }],
    });
    expect(parseManifest(rel, "macos")).toMatchObject({ version: "0.4.0", notes: "Notas", asset: "Terminal.Morph_0.4.0_universal.dmg" });
    expect(parseManifest(rel, "windows")?.url).toBe(dl + "Terminal.Morph_0.4.0_x64-setup.exe");
    // Sin instalador para el sistema: la página del release.
    expect(parseManifest(rel, "linux")).toMatchObject({ url: expect.stringContaining("/releases/tag/v0.4.0"), asset: undefined });
    expect(parseManifest(JSON.stringify({ tag_name: "v1.0.0", prerelease: true, assets: [] }), "macos")).toBeNull();
    expect(installerName(dl + "Terminal.Morph_0.4.0_universal.dmg")).toBe("Terminal.Morph_0.4.0_universal.dmg");
    expect(installerName("https://example.com/x.dmg")).toBeNull();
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
