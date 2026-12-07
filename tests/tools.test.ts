import { describe, expect, it } from "vitest";
import { baseName, parseOsc7, shellQuote } from "../src/tools";

describe("utilidades del panel lateral", () => {
  it("lee la carpeta actual que manda el shell", () => {
    expect(parseOsc7("file://mac.local/Users/ana/mi%20proyecto")).toBe("/Users/ana/mi proyecto");
    expect(parseOsc7("file://mac/Users/ana/100%")).toBe("/Users/ana/100%");
    expect(parseOsc7("file://localhost/C:/Users/ana")).toBe("C:/Users/ana");
    expect(parseOsc7("basura")).toBeNull();
  });

  it("arma nombres y comillas", () => {
    expect(baseName("/Users/ana/api-server/")).toBe("api-server");
    expect(shellQuote("/tmp/a.txt")).toBe("/tmp/a.txt");
    expect(shellQuote("/tmp/mi archivo's")).toBe(`'/tmp/mi archivo'\\''s'`);
  });
});
