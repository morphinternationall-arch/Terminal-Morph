import { describe, expect, it } from "vitest";
import { envBadge, findFileRefs, parseEnvReport, resolveRef } from "../src/devtools";

const refs = (s: string) => findFileRefs(s).map((r) => [s.slice(r.start, r.end), r.path, r.line, r.col]);

describe("rutas en la salida", () => {
  it("reconoce los formatos de tsc, ESLint, Node, Rust, Go, pytest y Python", () => {
    expect(refs("src/app.ts:42:7 - error TS2322: Type 'x'")).toEqual([["src/app.ts:42:7", "src/app.ts", 42, 7]]);
    expect(refs("src/app.ts(42,7): error TS2322")).toEqual([["src/app.ts(42,7)", "src/app.ts", 42, 7]]);
    expect(refs("    at main (/home/ana/x/index.js:10:5)")).toEqual([["/home/ana/x/index.js:10:5", "/home/ana/x/index.js", 10, 5]]);
    expect(refs("   --> src/main.rs:12:9")).toEqual([["src/main.rs:12:9", "src/main.rs", 12, 9]]);
    expect(refs("./main.go:8:2: undefined: foo")).toEqual([["./main.go:8:2", "./main.go", 8, 2]]);
    expect(refs("tests/test_api.py:31: AssertionError")).toEqual([["tests/test_api.py:31", "tests/test_api.py", 31, undefined]]);
    expect(refs('  File "/srv/app/main.py", line 7, in <module>')).toEqual([["/srv/app/main.py", "/srv/app/main.py", 7, undefined]]);
    expect(refs(" ❯ tests/x.test.ts:12:5")).toEqual([["tests/x.test.ts:12:5", "tests/x.test.ts", 12, 5]]);
    expect(refs("C:\\Users\\ana\\app\\index.ts:3:1")).toEqual([["C:\\Users\\ana\\app\\index.ts:3:1", "C:\\Users\\ana\\app\\index.ts", 3, 1]]);
    expect(refs("Lee package.json y README.md")).toEqual([["package.json", "package.json", undefined, undefined], ["README.md", "README.md", undefined, undefined]]);
  });

  it("no confunde direcciones web, horas ni dominios", () => {
    expect(refs("GET https://cdn.example.com/lib/app.js 200")).toEqual([]);
    expect(refs("10:00:01 servidor en example.com:443")).toEqual([]);
    expect(refs("archivo.tsbuildinfo")).toEqual([]);
  });

  it("arma la ruta completa desde la carpeta del panel", () => {
    expect(resolveRef("src/app.ts", "/home/ana/tienda", null)).toBe("/home/ana/tienda/src/app.ts");
    expect(resolveRef("../lib/x.py", "/home/ana/tienda/api", null)).toBe("/home/ana/tienda/lib/x.py");
    expect(resolveRef("./main.go", "C:/code/app", null)).toBe("C:/code/app/main.go");
    expect(resolveRef("~/x.ts", null, "/home/ana")).toBe("/home/ana/x.ts");
    expect(resolveRef("/abs/x.ts", null, null)).toBe("/abs/x.ts");
    expect(resolveRef("src/x.ts", null, null)).toBeNull();
  });
});

describe("entorno activo", () => {
  it("lee el aviso del shell y lo resume para la pestaña", () => {
    const e = parseEnvReport("py=3.12.1;venv=.venv;node=v22.11.0");
    expect(e).toEqual({ python: "3.12.1", venv: ".venv", node: "22.11.0" });
    expect(envBadge(e)).toBe("py 3.12 · node 22");
    expect(envBadge(parseEnvReport("py=;venv=;node="))).toBe("");
    expect(envBadge(parseEnvReport("py=;venv=C:\\x\\.venv;node="))).toBe("py");
    expect(envBadge(null)).toBe("");
  });
});

import { depCommands, parseJestJson, parseJunitXml, runFileCommand, testCommand } from "../src/devtools";

describe("pruebas", () => {
  const p = { root: "/home/ana/tienda", node_pm: "pnpm", python_pm: null, test_kind: "vitest" };

  it("arma el comando con el resultado en un archivo", () => {
    expect(testCommand(p, "/tmp/terminal-morph/r.json", null, false)).toBe("pnpm exec vitest run --reporter=default --reporter=json --outputFile.json /tmp/terminal-morph/r.json");
    expect(testCommand(p, "/tmp/r.json", { failedFiles: ["/home/ana/tienda/src/a.test.ts"], failures: [] }, false)).toBe("pnpm exec vitest run src/a.test.ts --reporter=default --reporter=json --outputFile.json /tmp/r.json");
    expect(testCommand({ ...p, node_pm: "npm", test_kind: "jest" }, "/tmp/mi carpeta/r.json", null, false)).toBe("npx jest --json --outputFile '/tmp/mi carpeta/r.json'");
    expect(testCommand({ ...p, python_pm: "uv", test_kind: "pytest" }, "C:\\Users\\Ana Pérez\\r.xml", { failedFiles: ["x"], failures: [] }, true)).toBe("uv run pytest --lf -o junit_family=xunit1 --junitxml 'C:\\Users\\Ana Pérez\\r.xml'");
    expect(testCommand({ ...p, test_kind: null }, "/tmp/r", null, false)).toBeNull();
  });

  it("lee el JSON de Vitest/Jest", () => {
    const r = parseJestJson(JSON.stringify({
      numPassedTests: 5, numFailedTests: 1, numPendingTests: 1, startTime: 1000,
      testResults: [
        { name: "/p/src/a.test.ts", status: "failed", endTime: 2500, assertionResults: [
          { fullName: "suma", status: "failed", failureMessages: ["\x1b[31mAssertionError: expected 3 to be 2\x1b[0m\n    at /p/src/a.test.ts:12:9"] },
          { fullName: "resta", status: "passed", failureMessages: [] },
        ] },
        { name: "/p/src/b.test.ts", status: "failed", message: "Error: Cannot find module './x'\n at /p/src/b.test.ts:1:1", assertionResults: [] },
        { name: "/p/src/c.test.ts", status: "passed", assertionResults: [{ fullName: "ok", status: "passed" }] },
      ],
    }))!;
    expect(r.passed).toBe(5);
    expect(r.failed).toBe(1);
    expect(r.skipped).toBe(1);
    expect(r.durationMs).toBe(1500);
    expect(r.failures[0]).toEqual({ name: "suma", file: "/p/src/a.test.ts", line: 12, message: "AssertionError: expected 3 to be 2" });
    expect(r.failures[1]).toMatchObject({ name: "b.test.ts", line: 1, message: "Error: Cannot find module './x'" });
    expect(r.failedFiles).toEqual(["/p/src/a.test.ts", "/p/src/b.test.ts"]);
    expect(parseJestJson("no es json")).toBeNull();
  });

  it("lee el JUnit de pytest", () => {
    const xml = `<?xml version="1.0"?><testsuites><testsuite name="pytest" errors="0" failures="1" skipped="1" tests="3" time="0.42">
      <testcase classname="tests.test_api" name="test_ok" file="tests/test_api.py" line="3" time="0.01" />
      <testcase classname="tests.test_api" name="test_suma" file="tests/test_api.py" line="10" time="0.02"><failure message="assert 3 == 2&#10; +  where 3 = suma(1, 2)">def test_suma(): ...</failure></testcase>
      <testcase classname="tests.test_api" name="test_luego" file="tests/test_api.py" line="20"><skipped type="pytest.skip" message="luego" /></testcase>
    </testsuite></testsuites>`;
    const r = parseJunitXml(xml, "/srv/api")!;
    expect(r).toMatchObject({ passed: 1, failed: 1, skipped: 1, durationMs: 420, failedFiles: ["/srv/api/tests/test_api.py"] });
    expect(r.failures[0]).toEqual({ name: "test_suma", file: "/srv/api/tests/test_api.py", line: 11, message: "assert 3 == 2" });
  });
});

describe("correr archivos y dependencias", () => {
  it("elige el comando según el tipo de archivo y el proyecto", () => {
    const p = { root: "/p", node_pm: "npm", python_pm: null };
    expect(runFileCommand("/p/src/main.py", p, false)).toBe("python3 src/main.py");
    expect(runFileCommand("/p/src/main.py", { ...p, python_pm: "uv" }, true)).toBe("uv run python src/main.py");
    expect(runFileCommand("/p/index.js", p, false)).toBe("node index.js");
    expect(runFileCommand("/p/index.ts", p, false)).toBe("npx tsx index.ts");
    expect(runFileCommand("/p/index.ts", { ...p, node_pm: "bun" }, false)).toBe("bun index.ts");
    expect(runFileCommand("/p/mi script.sh", p, false)).toBe("bash 'mi script.sh'");
    expect(runFileCommand("/p/README.md", p, false)).toBeNull();
  });

  it("revisa dependencias con el gestor del proyecto", () => {
    expect(depCommands({ node_pm: "pnpm", python_pm: "uv", venv: ".venv", test_kind: null }).map((d) => d.command)).toEqual(["pnpm outdated", "pnpm audit", "uv pip list --outdated", "uvx pip-audit"]);
    expect(depCommands({ node_pm: null, python_pm: null, venv: null, test_kind: null })).toEqual([]);
  });
});
