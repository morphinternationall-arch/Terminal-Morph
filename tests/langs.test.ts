import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { depCommands, findFileRefs, parseCargoTest, parseGoTest, parseRspecJson, parseTestResults, resultExt, runFileCommand, testCommand, type TestResults } from "../src/devtools";

// Salidas reales de cada herramienta (de proyectos pequeños en /srv).
const salida = (f: string) => readFileSync(new URL(`./salidas/${f}`, import.meta.url), "utf8");
const proyecto = (test_kind: string, dir: string, extra = {}) => ({ test_kind, root: `/srv/${dir}`, node_pm: null, python_pm: null, go_module: null, cargo_root: null, ...extra });
const resumen = (r: TestResults) => [r.passed, r.failed, r.skipped];
const fallas = (r: TestResults) => r.failures.map((f) => [f.name, f.file, f.line, f.message]);

describe("pruebas de otros lenguajes", () => {
  it("Go: subpruebas, pánicos y paquetes que no compilan", () => {
    const p = proyecto("go", "go", { go_module: "example.com/ana/tienda" });
    const r = parseTestResults(salida("go.txt"), p)!;
    expect(resumen(r)).toEqual([3, 4, 1]);
    expect(fallas(r)).toEqual([
      ["TestSuma/uno", "/srv/go/calc/calc_test.go", 9, "quería 3, dio 2"],
      ["TestPar", "/srv/go/calc/calc_test.go", 15, "mal"],
      ["TestP", "/srv/go/pan/p_test.go", 7, "panic: assignment to entry in nil map"],
      ["example.com/ana/tienda/roto", "/srv/go/roto/r.go", 3, "undefined: y"],
    ]);
    // Si algo no compiló se repiten sus paquetes completos.
    expect(testCommand(p, "/tmp/r.txt", r, false)).toBe("go test -v ./calc ./pan ./roto 2>&1 | tee /tmp/r.txt");
    const solo = { failures: r.failures.slice(0, 2), failedFiles: ["/srv/go/calc/calc_test.go"] };
    expect(testCommand(p, "/tmp/r.txt", solo, false)).toBe("go test -v -run '^(TestSuma|TestPar)$' ./calc 2>&1 | tee /tmp/r.txt");
    expect(testCommand(p, "C:\\r.txt", null, true)).toBe("go test -v ./... | tee C:\\r.txt");
    expect(parseGoTest("go: no go.mod", "/x", null)).toBeNull();
  });

  it("Go: lee el mensaje de testify", () => {
    const r = parseGoTest("=== RUN   TestA\n    a_test.go:8: \n        \tError Trace:\t/x/a_test.go:8\n        \tError:      \tNot equal: \n        \t            \texpected: 1\n--- FAIL: TestA (0.00s)\nFAIL\nFAIL\tx\t0.1s\n", "/x", "x")!;
    expect(fallas(r)).toEqual([["TestA", "/x/a_test.go", 8, "Not equal:"]]);
  });

  it("Rust: unidad, integración y documentación, con rutas del workspace", () => {
    const p = proyecto("cargo", "ws/uno", { cargo_root: "/srv/ws" });
    const r = parseTestResults(salida("cargo.txt"), p)!;
    expect(resumen(r)).toEqual([1, 4, 1]);
    expect(fallas(r)).toEqual([
      ["tests::res", "", undefined, 'Error: "no"'],
      ["tests::mal", "/srv/ws/uno/src/lib.rs", 10, "assertion `left == right` failed (left: 2, right: 3)"],
      ["integra", "/srv/ws/uno/tests/it.rs", 2, "fuera"],
      ["uno/src/lib.rs - suma (line 1)", "/srv/ws/uno/src/lib.rs", 1, "assertion `left == right` failed (left: 2, right: 3)"],
    ]);
    expect(testCommand(p, "/tmp/r.txt", { ...r, failures: r.failures.slice(1, 3) }, false)).toBe("cargo test --no-fail-fast -- --exact tests::mal integra | tee /tmp/r.txt");
    expect(testCommand(p, "/tmp/r.txt", { ...r, failures: r.failures.slice(2) }, false)).toBe("cargo test --no-fail-fast -- integra suma | tee /tmp/r.txt");
    // Un programa de pruebas que se corta no puede contar como "todo pasó".
    expect(parseCargoTest("running 2 tests\ntest a ... ok\n", "/x")!.failed).toBe(1);
    expect(parseCargoTest("", "/x")).toBeNull();
  });

  it("PHPUnit y Pest", () => {
    const p = proyecto("phpunit", "php");
    const r = parseTestResults(salida("phpunit.xml"), p)!;
    expect(resumen(r)).toEqual([2, 3, 1]);
    expect(r.durationMs).toBe(9);
    const f = "/srv/php/tests/SumaTest.php";
    expect(fallas(r)).toEqual([
      ["testMal", f, 7, "Failed asserting that 2 is identical to 3."],
      ["testError", f, 9, "RuntimeException: boom"],
      ["testDatos with data set #1", f, 13, "Failed asserting that 2 is identical to 1."],
    ]);
    expect(testCommand(p, "/tmp/r.xml", r, false)).toBe("php vendor/bin/phpunit --filter 'testMal( |$)|testError( |$)|testDatos( |$)' --log-junit /tmp/r.xml");
    const pest = parseTestResults(salida("pest.xml"), proyecto("pest", "pest"))!;
    expect(fallas(pest)).toEqual([
      ["it suma mal", "/srv/pest/tests/AlgoTest.php", 4, "Failed asserting that 2 is identical to 3."],
      ["`grupo` → otra", "/srv/pest/tests/AlgoTest.php", 6, "Failed asserting that 1 is identical to 2."],
    ]);
  });

  it("RSpec, Minitest y Rails", () => {
    const r = parseTestResults(salida("rspec.json"), proyecto("rspec", "rb"))!;
    expect(resumen(r)).toEqual([1, 1, 1]);
    expect(fallas(r)).toEqual([["suma mal", "/srv/rb/spec/suma_spec.rb", 4, "expected: 3"]]);
    expect(testCommand(proyecto("rspec", "rb"), "/tmp/r.json", r, false)).toBe("bundle exec rspec spec/suma_spec.rb --format progress --format json --out /tmp/r.json");
    const roto = parseRspecJson(JSON.stringify({ examples: [], summary: { errors_outside_of_examples_count: 1 }, messages: ["\nAn error occurred while loading ./spec/a_spec.rb.\nFailure/Error: x\n# ./spec/a_spec.rb:3:in `<top (required)>'\n", "No examples found."] }), "/p")!;
    expect(fallas(roto)).toEqual([["a_spec.rb", "/p/spec/a_spec.rb", 3, "An error occurred while loading ./spec/a_spec.rb."]]);

    const p = proyecto("minitest", "rb");
    const m = parseTestResults(salida("minitest.txt"), p)!;
    expect(resumen(m)).toEqual([1, 2, 1]);
    expect(fallas(m)).toEqual([
      ["SumaTest#test_mal", "/srv/rb/test/suma_test.rb", 5, "Expected: 3"],
      ["SumaTest#test_error", "/srv/rb/test/suma_test.rb", 7, "RuntimeError: boom"],
    ]);
    expect(testCommand(p, "/tmp/r.txt", m, false)).toBe("bundle exec rake test TEST=test/suma_test.rb | tee /tmp/r.txt");
    const rails = parseTestResults("F\n\nFailure:\nATest#test_x [test/a_test.rb:4]:\nExpected false to be truthy.\n\nbin/rails test test/a_test.rb:3\n\nFinished in 0.2s, 1 runs/s\n2 runs, 2 assertions, 1 failures, 0 errors, 0 skips\n", proyecto("rails", "r"))!;
    expect(fallas(rails)).toEqual([["ATest#test_x", "/srv/r/test/a_test.rb", 4, "Expected false to be truthy."]]);
    expect(testCommand(proyecto("rails", "r"), "r.txt", rails, true)).toBe("ruby bin/rails test test/a_test.rb | tee r.txt");
  });

  it("guarda cada resultado con su extensión", () => {
    expect(["vitest", "pytest", "pest", "cargo", "rspec"].map(resultExt)).toEqual(["json", "xml", "xml", "txt", "json"]);
  });
});

describe("correr archivos y dependencias de otros lenguajes", () => {
  const base = { root: "/p", node_pm: null, python_pm: null };
  it("corre el programa al que pertenece el archivo", () => {
    const go = { ...base, langs: ["go"] };
    expect(runFileCommand("/p/main.go", go, false)).toBe("go run .");
    expect(runFileCommand("/p/cmd/srv/main.go", go, false)).toBe("go run ./cmd/srv");
    expect(runFileCommand("/p/calc/a_test.go", go, false)).toBe("go test ./calc");
    expect(runFileCommand("/x/solo.go", null, false)).toBe("go run /x/solo.go");
    const rust = { ...base, langs: ["rust"], scripts: [{ source: "cargo", name: "run", command: "cargo run", detail: "" }] };
    expect(runFileCommand("/p/src/main.rs", rust, false)).toBe("cargo run");
    expect(runFileCommand("/p/src/bin/otro.rs", rust, false)).toBe("cargo run --bin otro");
    expect(runFileCommand("/p/examples/demo/main.rs", rust, false)).toBe("cargo run --example demo");
    expect(runFileCommand("/p/tests/it.rs", rust, false)).toBe("cargo test --test it");
    expect(runFileCommand("/p/src/lib.rs", { ...rust, scripts: [] }, false)).toBeNull();
    expect(runFileCommand("/p/spec/a_spec.rb", { ...base, test_kind: "rspec" }, false)).toBe("bundle exec rspec spec/a_spec.rb");
    expect(runFileCommand("/p/tests/ATest.php", { ...base, test_kind: "phpunit" }, false)).toBe("php vendor/bin/phpunit tests/ATest.php");
    expect(runFileCommand("/p/index.php", { ...base, test_kind: "phpunit" }, false)).toBe("php index.php");
  });

  it("revisa dependencias de cada lenguaje", () => {
    const c = depCommands({ node_pm: "npm", python_pm: null, venv: null, test_kind: null, langs: ["php"] });
    expect(c.map((d) => d.command)).toEqual(["npm outdated", "npm audit", "composer outdated --direct", "composer audit"]);
  });

  it("reconoce las rutas de los errores de PHP y Ruby", () => {
    const refs = (s: string) => findFileRefs(s).map((r) => [r.path, r.line]);
    expect(refs("PHP Fatal error:  Uncaught Error in /srv/a/index.php on line 12")).toEqual([["/srv/a/index.php", 12]]);
    expect(refs("#0 /srv/a/index.php(30): saluda()")).toEqual([["/srv/a/index.php", 30]]);
    expect(refs("app/a.rb:7:in 'x': boom (RuntimeError)")).toEqual([["app/a.rb", 7]]);
  });
});
