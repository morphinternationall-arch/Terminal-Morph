import { describe, expect, it } from "vitest";
import { baseName, isCmdShell, parseOsc7, shellQuote, isPasswordPrompt } from "../src/tools";

describe("utilidades del panel lateral", () => {
  it("lee la carpeta actual que manda el shell", () => {
    expect(parseOsc7("file://mac.local/Users/ana/mi%20proyecto")).toBe("/Users/ana/mi proyecto");
    expect(parseOsc7("file://mac/Users/ana/100%")).toBe("/Users/ana/100%");
    // cmd manda la carpeta con barras invertidas.
    expect(parseOsc7("file://localhost/C:\\Users\\ana")).toBe("C:/Users/ana");
    expect(parseOsc7("file://localhost/C:\\")).toBe("C:/");
    expect(parseOsc7("file://localhost/C:/Users/ana")).toBe("C:/Users/ana");
    expect(parseOsc7("basura")).toBeNull();
  });

  it("arma nombres y comillas", () => {
    expect(baseName("/Users/ana/api-server/")).toBe("api-server");
    expect(shellQuote("/tmp/a.txt")).toBe("/tmp/a.txt");
    expect(shellQuote("/tmp/mi archivo's")).toBe(`'/tmp/mi archivo'\\''s'`);
  });
});

describe("isPasswordPrompt", () => {
  it("reconoce las preguntas de ssh", () => {
    expect(isPasswordPrompt("ana@prod-01's password: ")).toBe(true);
    expect(isPasswordPrompt("Enter passphrase for key '/Users/a/.ssh/id_ed25519': ")).toBe(true);
    expect(isPasswordPrompt("Last login: hoy\r\n$ ")).toBe(false);
  });
});

describe("isCmdShell", () => {
  it("reconoce cmd por nombre o ruta", () => {
    expect(isCmdShell("C:\\Windows\\System32\\cmd.exe")).toBe(true);
    expect(isCmdShell("cmd")).toBe(true);
    expect(isCmdShell("powershell.exe")).toBe(false);
    expect(isCmdShell("C:\\tools\\mycmd.exe")).toBe(false);
    expect(isCmdShell("")).toBe(false);
  });
});
