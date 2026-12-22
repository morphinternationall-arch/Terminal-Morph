import { describe, expect, it } from "vitest";
import { baseName, clearLineKeys, isCmdShell, stripClearLine, parseOsc7, shellQuote, isPasswordPrompt } from "../src/tools";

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

describe("borrar la línea antes de un comando", () => {
  const CTRL_U = "\x15";
  const CTRL_HOME = "\x1b[1;5H";

  it("usa Ctrl+Inicio en cmd y PowerShell de Windows", () => {
    for (const sh of ["", "cmd.exe", "C:\\Windows\\System32\\cmd.exe", "powershell.exe", "PowerShell", "C:\\Program Files\\PowerShell\\7\\pwsh.exe"]) {
      expect(clearLineKeys(sh, true), sh).toBe(CTRL_HOME);
    }
  });

  it("usa Ctrl+U en los demás shells, también en Windows", () => {
    for (const sh of ["wsl.exe", "C:\\Program Files\\Git\\bin\\bash.exe", "nu.exe", "C:\\cmd\\bash.exe"]) {
      expect(clearLineKeys(sh, true), sh).toBe(CTRL_U);
    }
    for (const sh of ["", "/bin/zsh", "/bin/bash", "/opt/homebrew/bin/fish", "/usr/local/bin/pwsh"]) {
      expect(clearLineKeys(sh, false), sh).toBe(CTRL_U);
    }
  });

  it("quita cualquiera de los dos prefijos, solo al principio", () => {
    expect(stripClearLine(CTRL_U + "git status")).toBe("git status");
    expect(stripClearLine(CTRL_HOME + "git status")).toBe("git status");
    expect(stripClearLine("git status")).toBe("git status");
    expect(stripClearLine("a" + CTRL_U)).toBe("a" + CTRL_U);
    expect(stripClearLine(CTRL_HOME)).toBe("");
  });
});
