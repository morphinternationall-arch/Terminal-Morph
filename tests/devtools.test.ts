import { describe, expect, it } from "vitest";
import { envBadge, findFileRefs, parseEnvReport, resolveRef } from "../src/devtools";

const refs = (s: string) => findFileRefs(s).map((r) => [s.slice(r.start, r.end), r.path, r.line, r.col]);

describe("rutas en la salida", () => {
  it("reconoce los formatos de tsc, ESLint, Node, Rust, Go, pytest y Python", () => {
    expect(refs("src/app.ts:42:7 - error TS2322: Type 'x'")).toEqual([["src/app.ts:42:7", "src/app.ts", 42, 7]]);
    expect(refs("src/app.ts(42,7): error TS2322")).toEqual([["src/app.ts(42,7)", "src/app.ts", 42, 7]]);
    expect(refs("    at main (/home/ana/x/index.js:10:5)")).toEqual([["/home/ana/x/index.js:10:5", "/home/ana/x/index.js", 10, 5]]);
    expect(refs("   --> src/main.rs:12:9")).toEqual([["src/main.rs:12:9", "src/main.rs", 12, 9]]);
    expect(refs("./main.go:8:2: undefined: foo")).toEqual([["./main.go:8:2", "./main.go", 8, 2]]);
    expect(refs("tests/test_api.py:31: AssertionError")).toEqual([["tests/test_api.py:31", "tests/test_api.py", 31, undefined]]);
    expect(refs('  File "/srv/app/main.py", line 7, in <module>')).toEqual([["/srv/app/main.py", "/srv/app/main.py", 7, undefined]]);
    expect(refs(" ❯ tests/x.test.ts:12:5")).toEqual([["tests/x.test.ts:12:5", "tests/x.test.ts", 12, 5]]);
    expect(refs("C:\\Users\\ana\\app\\index.ts:3:1")).toEqual([["C:\\Users\\ana\\app\\index.ts:3:1", "C:\\Users\\ana\\app\\index.ts", 3, 1]]);
    expect(refs("Lee package.json y README.md")).toEqual([["package.json", "package.json", undefined, undefined], ["README.md", "README.md", undefined, undefined]]);
  });

  it("no confunde direcciones web, horas ni dominios", () => {
    expect(refs("GET https://cdn.example.com/lib/app.js 200")).toEqual([]);
    expect(refs("10:00:01 servidor en example.com:443")).toEqual([]);
    expect(refs("archivo.tsbuildinfo")).toEqual([]);
  });

  it("arma la ruta completa desde la carpeta del panel", () => {
    expect(resolveRef("src/app.ts", "/home/ana/tienda", null)).toBe("/home/ana/tienda/src/app.ts");
    expect(resolveRef("../lib/x.py", "/home/ana/tienda/api", null)).toBe("/home/ana/tienda/lib/x.py");
    expect(resolveRef("./main.go", "C:/code/app", null)).toBe("C:/code/app/main.go");
    expect(resolveRef("~/x.ts", null, "/home/ana")).toBe("/home/ana/x.ts");
    expect(resolveRef("/abs/x.ts", null, null)).toBe("/abs/x.ts");
    expect(resolveRef("src/x.ts", null, null)).toBeNull();
  });
});

describe("entorno activo", () => {
  it("lee el aviso del shell y lo resume para la pestaña", () => {
    const e = parseEnvReport("py=3.12.1;venv=.venv;node=v22.11.0");
    expect(e).toEqual({ python: "3.12.1", venv: ".venv", node: "22.11.0" });
    expect(envBadge(e)).toBe("py 3.12 · node 22");
    expect(envBadge(parseEnvReport("py=;venv=;node="))).toBe("");
    expect(envBadge(parseEnvReport("py=;venv=C:\\x\\.venv;node="))).toBe("py");
    expect(envBadge(null)).toBe("");
  });
});
