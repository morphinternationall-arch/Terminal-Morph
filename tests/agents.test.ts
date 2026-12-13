import { describe, expect, it } from "vitest";
import { agentCommand, parseDiff, pendingCount } from "../src/agents";

describe("agentCommand", () => {
  it("Claude Code con permisos y prompt", () => {
    expect(agentCommand({ agent: "claude", perm: "ask" })).toBe("claude --permission-mode default");
    expect(agentCommand({ agent: "claude", perm: "auto" }, "arregla el test de Ana's")).toBe(
      "claude --permission-mode acceptEdits 'arregla el test de Ana'\\''s'",
    );
    expect(agentCommand({ agent: "claude", perm: "ask" }, "", true)).toBe("claude --permission-mode default --continue");
  });
  it("Codex", () => {
    expect(agentCommand({ agent: "codex", perm: "ask" }, "hola")).toBe("codex -a on-request -s workspace-write hola");
    expect(agentCommand({ agent: "codex", perm: "auto" }, "", true)).toBe("codex resume --last -a never -s workspace-write");
  });
  it("comando propio", () => {
    expect(agentCommand({ agent: "otro", perm: "ask", command: " aider --yes " })).toBe("aider --yes");
  });
});

describe("parseDiff", () => {
  it("numera las líneas", () => {
    const rows = parseDiff("diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -3,2 +3,2 @@\n uno\n-dos\n+tres\n");
    expect(rows.filter((r) => r.kind === "meta")).toHaveLength(3);
    expect(rows.find((r) => r.kind === "del")).toMatchObject({ text: "dos", oldNo: 4 });
    expect(rows.find((r) => r.kind === "add")).toMatchObject({ text: "tres", newNo: 4 });
  });
});

describe("insignia de revisión", () => {
  it("no cuenta lo que ya está en un commit de la rama", () => {
    expect(pendingCount([
      { path: "a", status: "M", added: 1, removed: 0, approved: true, saved: true },
      { path: "b", status: "M", added: 1, removed: 0, approved: true },
      { path: "c", status: "A", added: 1, removed: 0, approved: false },
    ])).toBe(2);
  });
});
