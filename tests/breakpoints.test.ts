import { expect, it } from "vitest";
import { Breakpoints } from "../src/breakpoints";
import { expressionAt } from "../src/debug-cm";

const memory = (text: string | null = null) => ({ text, getItem: () => text, setItem(_k: string, v: string) { this.text = text = v; } });

it("guarda los puntos de pausa y avisa solo si cambian", () => {
  const m = memory();
  const b = new Breakpoints(m);
  const seen: number[][] = [];
  b.subscribe((_p, lines) => seen.push(lines));
  b.set("C:\\a\\x.ts", [5, 2, 5]);
  b.set("c:/a/x.ts", [2, 5]);
  expect(seen).toEqual([[2, 5]]);
  expect(new Breakpoints(m).lines("c:/A/x.ts")).toEqual([2, 5]);
  b.set("C:\\a\\x.ts", []);
  expect(new Breakpoints(m).all()).toEqual([]);
});

it("un guardado dañado no estorba", () => {
  expect(new Breakpoints(memory("{no")).all()).toEqual([]);
  expect(new Breakpoints(memory('{"/a":[1,"x",-2],"/b":3}')).all()).toEqual([{ path: "/a", lines: [1] }]);
});

it("encuentra la expresión bajo el ratón", () => {
  const at = (line: string, word: string) => expressionAt(line, line.indexOf(word))?.text ?? null;
  expect(at("x = caja.total.año + 1", "total")).toBe("caja.total");
  expect(at("x = caja.total.año + 1", "año")).toBe("caja.total.año");
  expect(at("f().total", "total")).toBeNull();
  expect(at("x = 12", "12")).toBeNull();
  expect(at("a + b", "+")).toBeNull();
});
