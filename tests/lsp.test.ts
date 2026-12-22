import { describe, expect, it } from "vitest";
import { editRange, insertedText, languageOf, pathToUri, severityOf, shortMessage, uriToPath, workRoot } from "../src/lsp";

describe("servidores de lenguaje", () => {
  it("reconoce el lenguaje por la extensión", () => {
    expect(languageOf("/a/b.tsx")).toMatchObject({ kind: "typescript", id: "typescriptreact" });
    expect(languageOf("C:\\a\\B.PY")).toMatchObject({ kind: "python", id: "python" });
    expect(languageOf("/a/c.mjs")?.id).toBe("javascript");
    for (const p of ["/a/README.md", "/a/py", "/a/x.constructor", "/a.ts/Makefile"]) expect(languageOf(p)).toBeNull();
  });

  it("convierte rutas a file:// y de regreso", () => {
    for (const p of ["/Users/ana/mi app/año#1.ts", "C:\\Users\\Ana\\mi app\\a.ts", "\\\\wsl$\\Ubuntu\\home\\a.py"]) expect(uriToPath(pathToUri(p))).toBe(p);
    expect(pathToUri("/a b/c#d.ts")).toBe("file:///a%20b/c%23d.ts");
    expect(pathToUri("C:\\a\\b.ts")).toBe("file:///C:/a/b.ts");
    // VS Code y otros escriben la unidad así.
    expect(uriToPath("file:///c%3A/a/b.ts")).toBe("C:\\a\\b.ts");
    expect(uriToPath("vendored://stdlib/os.pyi")).toBeNull();
  });

  it("no trabaja sobre carpetas demasiado amplias", () => {
    const home = "/Users/ana";
    expect(workRoot("/Users/ana/x/src", "/Users/ana/x", home)).toBe("/Users/ana/x");
    expect(workRoot("/Users/ana/scripts", null, home)).toBe("/Users/ana/scripts");
    for (const d of ["/", "/Users", "/Users/ana", "/Users/ana/Downloads"]) expect(workRoot(d, null, home)).toBeNull();
    for (const d of ["C:\\", "C:\\Users\\Ana", "C:\\Users\\Ana\\Desktop"]) expect(workRoot(d, null, "C:\\Users\\Ana")).toBeNull();
  });

  it("lee texto y rango de una sugerencia", () => {
    const r = { start: { line: 0, character: 1 }, end: { line: 0, character: 3 } };
    expect(insertedText({ label: "a()", insertText: "a" })).toBe("a");
    expect(insertedText({ label: "a", textEdit: { newText: "?.a", range: r } })).toBe("?.a");
    expect(editRange({ label: "a", textEdit: { newText: "a", range: r } }, { items: [] })).toBe(r);
    expect(editRange({ label: "a" }, { items: [], itemDefaults: { editRange: { insert: r, replace: r } } })).toBe(r);
    expect(editRange({ label: "a" }, { items: [] })).toBeNull();
  });

  it("gravedad y mensaje de los errores", () => {
    const range = { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } };
    expect(severityOf({ range, message: "", severity: 1 })).toBe("error");
    expect(severityOf({ range, message: "", severity: 1, code: "unresolved-import" })).toBe("warning");
    expect(severityOf({ range, message: "", severity: 4 })).toBe("hint");
    expect(shortMessage("No existe `x`\n\ninfo: se buscó en…")).toBe("No existe `x`");
  });
});
