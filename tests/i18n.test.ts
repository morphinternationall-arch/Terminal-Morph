import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { EN, setLang, t } from "../src/i18n";

describe("i18n", () => {
  it("traduce y reemplaza variables", () => {
    setLang("en");
    expect(t("Cambios · {name}", { name: "X" })).toBe("Changes · X");
    expect(t("texto sin traducción")).toBe("texto sin traducción");
    setLang("es");
    expect(t("Cambios · {name}", { name: "X" })).toBe("Cambios · X");
  });

  it("cada t(\"…\") del código tiene traducción al inglés", () => {
    const missing: string[] = [];
    for (const f of readdirSync("src").filter((f) => f.endsWith(".ts"))) {
      const src = readFileSync(`src/${f}`, "utf8");
      for (const m of src.matchAll(/\bt\("((?:[^"\\]|\\.)*)"/g)) {
        const key = JSON.parse(`"${m[1]}"`) as string;
        if (!(key in EN)) missing.push(`${f}: ${key}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
