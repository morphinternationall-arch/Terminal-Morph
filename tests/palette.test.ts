import { describe, expect, it } from "vitest";
import { fillSnippet, score, snippetParams } from "../src/palette";
import { formatDuration, parseHistory, recordMarkdown } from "../src/history";
import { parseSnippets } from "../src/snippets";
import { parseNamed } from "../src/workspace";

describe("paleta", () => {
  it("lee los campos de un snippet y los rellena", () => {
    const cmd = "kubectl logs -f deploy/{{servicio}} -n {{entorno:staging}} # {{servicio}}";
    expect(snippetParams(cmd)).toEqual([{ name: "servicio", value: "" }, { name: "entorno", value: "staging" }]);
    expect(fillSnippet(cmd, { servicio: "api" })).toBe("kubectl logs -f deploy/api -n staging # api");
    expect(fillSnippet(cmd, { servicio: "api", entorno: "prod" })).toBe("kubectl logs -f deploy/api -n prod # api");
  });

  it("busca con prefijos, palabras y letras en orden", () => {
    const it_ = (title: string, extra = {}) => ({ title, category: "x", ...extra });
    expect(score("git", it_("git checkout"))).toBeGreaterThan(score("git", it_("logs de digitales")));
    expect(score("gco", it_("git checkout"))).toBeGreaterThan(0);
    expect(score("zzz", it_("git checkout"))).toBe(-1);
    expect(score("prod", it_("Tema", { subtitle: "producción" }))).toBeGreaterThan(0);
    expect(score("tinta", it_("Tema: Tinta"))).toBeGreaterThan(score("tinta", it_("Algo", { keywords: "tinta" })));
    expect(score("accion", it_("Acción rápida"))).toBeGreaterThan(0); // sin acentos
  });
});

describe("historial", () => {
  it("formatea comando y salida en Markdown", () => {
    const md = recordMarkdown({ command: "npm test", cwd: "/Users/yo/proyecto", exitCode: 1, durationMs: 420, output: "FAIL x\n" }, "/Users/yo");
    expect(md).toBe("```bash\n# cwd: ~/proyecto (exit 1 · 420 ms)\n$ npm test\nFAIL x\n```");
    expect(recordMarkdown({ command: "cat a.md", cwd: null, exitCode: 0, durationMs: 1500, output: "```js\nx\n```" })).toMatch(/^````bash/);
    expect(formatDuration(65_000)).toBe("1 min");
  });

  it("descarta entradas rotas", () => {
    expect(parseHistory("{")).toEqual([]);
    const ok = parseHistory(JSON.stringify([{ command: "ls", startedAt: 1, cwd: "/a", exitCode: 0, durationMs: 2, output: "x" }, { command: "", startedAt: 2 }, null]));
    expect(ok).toHaveLength(1);
  });
});

describe("snippets y espacios", () => {
  it("valida lo guardado", () => {
    expect(parseSnippets("nope")).toBeNull();
    expect(parseSnippets(JSON.stringify([{ name: "a", command: "ls" }, { name: "", command: "x" }]))).toHaveLength(1);
    const ws = parseNamed(JSON.stringify([
      { name: "API", tabs: [{ root: { kind: "leaf", cwd: "/a" }, focus: 0, stashed: true }], active: 0, editorFiles: ["/a/x.ts", 3], sidebar: { open: false, mode: "ia" } },
      { name: "", tabs: [] },
    ]));
    expect(ws).toHaveLength(1);
    expect(ws[0].editorFiles).toEqual(["/a/x.ts"]);
    expect(ws[0].tabs[0].stashed).toBe(true);
    expect(ws[0].sidebar).toEqual({ open: false, mode: "ia" });
  });
});
