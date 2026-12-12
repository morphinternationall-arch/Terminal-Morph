import { describe, expect, it } from "vitest";
import { LineSplitter, levelOf, stripAnsi } from "../src/logview";
import { envLoadCommand, maskValue } from "../src/tools";

describe("visor de logs", () => {
  it("reconoce el nivel de cada línea", () => {
    expect(levelOf("2026-12-12 ERROR no se pudo conectar")).toBe("error");
    expect(levelOf("panic: runtime error")).toBe("error");
    expect(levelOf("[WARN] caché vacía")).toBe("warn");
    expect(levelOf("GET /api 200 12ms")).toBe("info");
    expect(levelOf("terrorific")).toBe("info");
  });

  it("junta trozos en líneas y quita colores", () => {
    const s = new LineSplitter();
    expect(s.push("hola \x1b[31mmun")).toEqual([]);
    expect(s.push("do\x1b[0m\r\n10%\r50%\r100%\nresto")).toEqual(["hola mundo", "100%"]);
    expect(stripAnsi("\x1b]7;file://x/y\x07ok")).toBe("ok");
  });
});

describe(".env", () => {
  it("oculta los valores", () => {
    expect(maskValue("")).toBe("");
    expect(maskValue("abc")).toBe("••••");
    expect(maskValue("sk-123456")).toBe("sk•••••••");
  });

  it("arma el comando para cargar el archivo", () => {
    expect(envLoadCommand(".env.staging", false)).toBe("set -a; . ./.env.staging; set +a");
    expect(envLoadCommand("mi .env", false)).toBe("set -a; . ./'mi .env'; set +a");
    expect(envLoadCommand(".env", true)).toContain("Get-Content '.env'");
    expect(envLoadCommand(".env", true)).toContain("Set-Item \"env:$($matches[1])\"");
  });
});
