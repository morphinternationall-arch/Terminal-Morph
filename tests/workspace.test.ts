import { describe, expect, it } from "vitest";
import { leaf, leaves, splitPane } from "../src/layout";
import { deserialize, parseWorkspace, serialize } from "../src/workspace";

describe("workspace", () => {
  it("guarda y reconstruye divisiones con sus carpetas", () => {
    let root = leaf("a");
    root = splitPane(root, "a", "b", "row");
    root = splitPane(root, "b", "c", "column");
    const cwd: Record<string, string> = { a: "/x", b: "/y", c: "/z" };
    const saved = serialize(root, (p) => cwd[p]);
    const back = deserialize(saved, (c, i) => `${i}:${c}`);
    expect(leaves(back)).toEqual(["0:/x", "1:/y", "2:/z"]);
    expect(back.kind === "split" && back.b.kind === "split" && back.b.dir).toBe("column");
  });

  it("descarta datos rotos", () => {
    expect(parseWorkspace(null)).toBeNull();
    expect(parseWorkspace("{")).toBeNull();
    expect(parseWorkspace(JSON.stringify({ tabs: [{ root: { kind: "split", dir: "x" } }] }))).toBeNull();
    const ok = parseWorkspace(JSON.stringify({ tabs: [{ root: { kind: "leaf", cwd: "/a" }, focus: 0 }], active: 9 }));
    expect(ok?.active).toBe(0);
  });
});

describe("nombres de pestañas", () => {
  it("guarda el nombre y descarta los inválidos", () => {
    const leaf = { kind: "leaf", cwd: "/tmp" };
    const w = parseWorkspace(JSON.stringify({ active: 0, tabs: [{ root: leaf, focus: 0, name: "  Servidor  " }, { root: leaf, focus: 0, name: 42 }] }));
    expect(w?.tabs[0].name).toBe("Servidor");
    expect(w?.tabs[1]).not.toHaveProperty("name");
  });
});

describe("pestañas ocultas", () => {
  it("recuerda el shell propio de la pestaña", () => {
    const leaf = { kind: "leaf", cwd: null };
    const w = parseWorkspace(JSON.stringify({ active: 0, tabs: [{ root: leaf, focus: 0, shell: " C:\\Windows\\System32\\cmd.exe " }, { root: leaf, focus: 0, shell: 5 }] }));
    expect(w?.tabs[0].shell).toBe("C:\\Windows\\System32\\cmd.exe");
    expect(w?.tabs[1].shell).toBeUndefined();
  });

  it("recuerda solo stashed === true", () => {
    const leaf = { kind: "leaf", cwd: null };
    const w = parseWorkspace(JSON.stringify({ active: 0, tabs: [{ root: leaf, focus: 0, stashed: true }, { root: leaf, focus: 0, stashed: "sí" }] }));
    expect(w?.tabs[0].stashed).toBe(true);
    expect(w?.tabs[1]).not.toHaveProperty("stashed");
  });
});
