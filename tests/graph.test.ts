import { describe, expect, it } from "vitest";
import { layoutGraph } from "../src/graph";

describe("layoutGraph", () => {
  it("historia lineal en un solo carril", () => {
    const rows = layoutGraph([
      { hash: "c", parents: ["b"] },
      { hash: "b", parents: ["a"] },
      { hash: "a", parents: [] },
    ]);
    expect(rows.map((r) => r.col)).toEqual([0, 0, 0]);
    expect(rows[0].top).toEqual([]); // la punta no tiene línea arriba
    expect(rows[2].bottom).toEqual([]);
  });

  it("una rama y su merge usan dos carriles", () => {
    // m = merge de x (main) e y (rama); ambos salen de a.
    const rows = layoutGraph([
      { hash: "m", parents: ["x", "y"] },
      { hash: "y", parents: ["a"] },
      { hash: "x", parents: ["a"] },
      { hash: "a", parents: [] },
    ]);
    expect(rows[0].col).toBe(0);
    expect(rows[0].bottom).toContainEqual([0, 1]);
    expect(rows[1].col).toBe(1);
    expect(rows[2].col).toBe(0);
    // x se une al carril donde ya esperaba a.
    expect(rows[2].bottom).toContainEqual([0, 1]);
    expect(rows[3].col).toBe(1);
    expect(rows[3].bottom).toEqual([]);
    expect(Math.max(...rows.map((r) => r.width))).toBe(2);
  });
});
