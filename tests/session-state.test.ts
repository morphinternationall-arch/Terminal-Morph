import { describe, expect, it } from "vitest";
import { contextTokens, detectStatus, expandContext, isAwaitingApproval, isInside, sessionPorts } from "../src/session-state";
import type { Listener } from "../src/tools";

const base = { open: true, busy: false, tail: "", lastExit: null };

describe("estado de la sesión", () => {
  it("distingue trabajando, permiso, error, cambios y espera", () => {
    expect(detectStatus({ ...base, open: false })).toBe("cerrada");
    expect(detectStatus({ ...base, busy: true, tail: "Do you want to proceed?" })).toBe("trabajando");
    expect(detectStatus({ ...base, tail: "Do you want to make this edit to retry.ts?\n❯ 1. Yes\n  2. No" })).toBe("esperando aprobación");
    expect(detectStatus({ ...base, tail: "Allow command `npm test`? [y/N]" })).toBe("esperando aprobación");
    expect(detectStatus({ ...base, lastExit: 1 })).toBe("con error");
    expect(detectStatus({ ...base, lastExit: 130 })).toBe("en espera"); // Ctrl+C no es error
    expect(detectStatus({ ...base, tail: "⎿ API Error: 529 overloaded_error" })).toBe("con error");
    expect(detectStatus({ ...base, changes: 3 })).toBe("cambios listos");
    expect(detectStatus({ ...base, changes: 0 })).toBe("en espera");
  });

  it("no confunde texto normal con una pregunta", () => {
    expect(isAwaitingApproval("Edited src/retry.ts\n> ")).toBe(false);
    expect(isAwaitingApproval("¿Quieres que siga con los tests?")).toBe(true);
  });
});

describe("puertos de la sesión", () => {
  const l = (port: number, pid: number, ancestors: number[], cwd: string | null = null): Listener => ({ port, addr: "*", pid, name: "node", cwd, cmd: "", ancestors });
  it("toma los que salen de sus shells o corren en su copia", () => {
    const all = [l(3000, 50, [40, 10]), l(3001, 51, [99]), l(5173, 60, [1], "/r/.morph-worktrees/a/web"), l(5174, 61, [1], "/r/.morph-worktrees/ab")];
    expect(sessionPorts(all, [10], "/r/.morph-worktrees/a").map((x) => x.port)).toEqual([3000, 5173]);
    expect(sessionPorts(all, [], undefined)).toEqual([]);
  });
  it("compara carpetas por componentes", () => {
    expect(isInside("C:\\r\\x", "C:/r")).toBe(true);
    expect(isInside("/r/ab", "/r/a")).toBe(false);
    expect(isInside("/r/a/", "/r/a")).toBe(true);
  });
});

describe("contexto de las instrucciones", () => {
  it("encuentra y reemplaza los @tokens", async () => {
    expect(contextTokens("mira @git-diff y @tree, no email@tree.com ni @otro")).toEqual(["git-diff", "tree"]);
    const out = await expandContext("Revisa @git-diff por favor", async (k) => (k === "git-diff" ? "-a\n+b" : ""));
    expect(out).toContain("<git-diff>\n```diff\n-a\n+b\n```\n</git-diff>");
    expect(out.startsWith("Revisa ")).toBe(true);
    expect(await expandContext("sin nada", async () => "x")).toBe("sin nada");
  });
  it("si algo falla, lo dice en vez de romperse", async () => {
    const out = await expandContext("@last-error", async () => {
      throw new Error("sin carpeta");
    });
    expect(out).toContain("sin carpeta");
  });
});
