import { describe, expect, it } from "vitest";
import { leaf, leaves, MAX_PANES, neighbor, removePane, splitBlocked, splitPane, type LayoutNode } from "../src/layout";

describe("árbol de paneles", () => {
  it("divide un panel y conserva el orden", () => {
    let root: LayoutNode<string> = leaf("a");
    root = splitPane(root, "a", "b", "row");
    root = splitPane(root, "a", "c", "column");
    expect(leaves(root)).toEqual(["a", "c", "b"]);
  });

  it("al cerrar un panel su hermano ocupa el lugar", () => {
    let root: LayoutNode<string> = splitPane(leaf("a"), "a", "b", "row");
    root = splitPane(root, "b", "c", "column");
    const after = removePane(root, "b")!;
    expect(leaves(after)).toEqual(["a", "c"]);
    expect(after.kind === "split" && after.b).toEqual({ kind: "leaf", pane: "c" });
  });

  it("cerrar el último panel deja la pestaña vacía", () => {
    expect(removePane(leaf("a"), "a")).toBeNull();
  });

  it("encuentra el vecino en cada dirección", () => {
    const left = { left: 0, top: 0, right: 100, bottom: 100 };
    const tr = { pane: "tr", rect: { left: 101, top: 0, right: 200, bottom: 50 } };
    const br = { pane: "br", rect: { left: 101, top: 51, right: 200, bottom: 100 } };
    expect(neighbor(left, [tr, br], "right")).toBe("tr");
    expect(neighbor(left, [tr, br], "left")).toBeNull();
    expect(neighbor(tr.rect, [br], "down")).toBe("br");
    expect(neighbor(br.rect, [tr], "up")).toBe("tr");
  });
});

describe("límite de divisiones", () => {
  it("no deja pasar del máximo ni hacer paneles diminutos", () => {
    expect(splitBlocked(1, { width: 1200, height: 800 }, "row")).toBeNull();
    expect(splitBlocked(MAX_PANES, { width: 1200, height: 800 }, "row")).toBe("max");
    expect(splitBlocked(2, { width: 400, height: 800 }, "row")).toBe("small");
    expect(splitBlocked(2, { width: 400, height: 800 }, "column")).toBeNull();
    expect(splitBlocked(2, { width: 900, height: 200 }, "column")).toBe("small");
  });
});
