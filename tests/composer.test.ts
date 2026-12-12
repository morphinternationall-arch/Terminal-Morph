import { describe, expect, it } from "vitest";
import { HistoryNav, controlSequence, uniqueRecent } from "../src/composer";

describe("uniqueRecent", () => {
  it("ordena del más nuevo al más viejo sin repetidos", () => {
    expect(uniqueRecent(["ls", "git status", "ls", " ", "caffeinate -d"])).toEqual(["caffeinate -d", "ls", "git status"]);
  });
});

describe("HistoryNav", () => {
  it("sube y baja como el shell y recupera lo que se escribía", () => {
    const nav = new HistoryNav(() => ["ls", "pwd", "caffeinate -d"]);
    expect(nav.up("git")).toBe("caffeinate -d");
    expect(nav.up("")).toBe("pwd");
    expect(nav.up("")).toBe("ls");
    expect(nav.up("")).toBeNull();
    expect(nav.down()).toBe("pwd");
    expect(nav.down()).toBe("caffeinate -d");
    expect(nav.down()).toBe("git");
    expect(nav.down()).toBeNull();
  });

  it("vuelve a empezar después de reset", () => {
    const list = ["a"];
    const nav = new HistoryNav(() => list);
    expect(nav.up("")).toBe("a");
    nav.reset();
    list.push("b");
    expect(nav.up("")).toBe("b");
  });

  it("sin historial no cambia nada", () => {
    const nav = new HistoryNav(() => []);
    expect(nav.up("x")).toBeNull();
    expect(nav.down()).toBeNull();
  });
});

describe("controlSequence", () => {
  it("traduce Ctrl+C, Ctrl+D y Ctrl+Z", () => {
    expect(controlSequence("c")).toBe("\x03");
    expect(controlSequence("D")).toBe("\x04");
    expect(controlSequence("z")).toBe("\x1a");
    expect(controlSequence("a")).toBeNull();
  });
});
