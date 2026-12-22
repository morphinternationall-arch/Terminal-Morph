/** Herramientas para programar: scripts del proyecto, entorno de Python/Node y rutas de errores clicables. */
import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "./backend";

export interface Script { source: string; name: string; command: string; detail: string }
export interface Runtime { kind: "node" | "python" | string; version: string; file: string }
export interface ProjectInfo {
  root: string;
  name: string;
  node_pm: string | null;
  python_pm: string | null;
  venv: string | null;
  venv_python: string | null;
  scripts: Script[];
  runtimes: Runtime[];
  /** Con qué se corren las pruebas: vitest, jest, pytest, go, cargo, phpunit, pest, rspec, rails, minitest, maven, gradle, dotnet, ctest o swift. */
  test_kind: string | null;
  /** Otros lenguajes del proyecto: go, rust, php, ruby, java, kotlin, csharp, fsharp, cpp (C y C++), swift. */
  langs: string[];
  /** Ruta del módulo de Go, para ubicar los archivos de cada paquete. */
  go_module: string | null;
  /** Workspace de Cargo: ahí empiezan las rutas de sus errores. */
  cargo_root: string | null;
  /** Cómo se llama a Maven o Gradle en el proyecto (./gradlew, mvn…). */
  build: string | null;
  /** Carpeta donde compila CMake. */
  cmake_dir: string | null;
}

/** Nombre de cada lenguaje para mostrar. */
export const LANG_NAMES: Record<string, string> = { js: "JS", py: "Python", node: "Node", python: "Python", go: "Go", rust: "Rust", php: "PHP", ruby: "Ruby", java: "Java", kotlin: "Kotlin", csharp: "C#", fsharp: "F#", dotnet: ".NET", cpp: "C/C++", swift: "Swift" };

const demoProject: ProjectInfo = {
  root: "/demo",
  name: "tienda",
  node_pm: "pnpm",
  python_pm: null,
  venv: null,
  venv_python: null,
  scripts: [
    { source: "pnpm", name: "dev", command: "pnpm run dev", detail: "vite" },
    { source: "pnpm", name: "build", command: "pnpm run build", detail: "tsc && vite build" },
    { source: "pnpm", name: "test", command: "pnpm run test", detail: "vitest run" },
    { source: "pnpm", name: "lint", command: "pnpm run lint", detail: "eslint ." },
  ],
  runtimes: [{ kind: "node", version: "22", file: ".nvmrc" }],
  test_kind: "vitest",
  langs: [],
  go_module: null,
  cargo_root: null,
  build: null,
  cmake_dir: null,
};

const demoResults = JSON.stringify({
  numPassedTests: 41, numFailedTests: 2, numPendingTests: 1, startTime: 1, success: false,
  testResults: [
    { name: "/demo/src/retry.test.ts", status: "failed", message: "", endTime: 3201, assertionResults: [
      { fullName: "reintentos espera entre intentos", status: "failed", failureMessages: ["AssertionError: expected 3 to be 2\n    at /demo/src/retry.test.ts:18:17"] },
      { fullName: "reintentos se rinde al tercer error", status: "failed", failureMessages: ["Error: timeout\n    at /demo/src/retry.test.ts:31:5"] },
      { fullName: "reintentos funciona", status: "passed", failureMessages: [] },
    ] },
  ],
});

export const dev = {
  projectScan: (dir: string): Promise<ProjectInfo | null> =>
    isTauri() ? invoke<ProjectInfo | null>("project_scan", { dir }).catch(() => null) : Promise.resolve(dir.startsWith("/demo") ? demoProject : null),
  /** Ruta temporal para el resultado de las pruebas (borra el anterior). */
  tempResultPath: (name: string): Promise<string> =>
    isTauri() ? invoke<string>("temp_result_path", { name }) : Promise.resolve(`/demo/.tmp/${name}`),
  /** Texto formateado con el formateador del proyecto; null si no tiene. */
  formatText: (path: string, text: string): Promise<string | null> =>
    isTauri() ? invoke<string | null>("format_text", { path, text }) : Promise.resolve(null),
  /** Resultado de pruebas guardado por el corredor (en el modo demostración, uno de ejemplo). */
  readResult: (path: string, p: Pick<ProjectInfo, "root" | "test_kind">, since: number): Promise<string> =>
    isTauri() ? (manyReports(p.test_kind) ? invoke<string>("read_test_reports", { root: p.root, kind: p.test_kind, out: path, since }) : invoke<string>("read_test_result", { path })) : Promise.resolve(demoResults),
  filesExist: (paths: string[]): Promise<boolean[]> =>
    isTauri() ? invoke<boolean[]>("files_exist", { paths }).catch(() => paths.map(() => false)) : Promise.resolve(paths.map((p) => p.startsWith("/demo/"))),
};

// ---------- Entorno activo (lo avisa el shell con OSC 1717;env;…) ----------

/** Lo que el shell tiene activo en la carpeta: Python del venv y versión de Node. */
export interface EnvReport { python?: string; venv?: string; node?: string }

/** "py=3.12.1;venv=.venv;node=v22.11.0" → { python: "3.12.1", venv: ".venv", node: "22.11.0" }. */
export function parseEnvReport(data: string): EnvReport {
  const out: EnvReport = {};
  for (const part of data.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim().replace(/[\x00-\x1f\x7f]/g, "").slice(0, 60);
    if (!v) continue;
    if (k === "py") out.python = v.replace(/^Python\s+/i, "");
    else if (k === "venv") out.venv = v.split(/[\\/]/).pop() || v;
    else if (k === "node") out.node = v.replace(/^v/, "");
  }
  return out;
}

/** Versión corta: 3.12.1 → 3.12; 22.11.0 → 22. */
export const shortVersion = (v: string, parts: number) => v.split(".").slice(0, parts).join(".");

/** Texto corto para la pestaña: "py 3.12 · node 22". */
export function envBadge(e: EnvReport | null | undefined): string {
  if (!e) return "";
  const parts: string[] = [];
  if (e.python) parts.push(`py ${shortVersion(e.python, 2)}`);
  else if (e.venv) parts.push("py");
  if (e.node) parts.push(`node ${shortVersion(e.node, 1)}`);
  return parts.join(" · ");
}

// ---------- Rutas en la salida (errores de tsc, ESLint, pytest, Node…) ----------

export interface FileRef {
  /** Posición en el texto de la línea (fin exclusivo). */
  start: number;
  end: number;
  path: string;
  line?: number;
  col?: number;
}

const EXT = "(?:[cm]?[jt]sx?|py|pyi|ipynb|rs|go|rb|php|java|kts?|gradle|groovy|swift|c|cc|cpp|cxx|h|hh|hpp|mm?|cs|fs|csproj|vue|svelte|astro|json5?|jsonc|ya?ml|toml|md|mdx|css|scss|sass|less|html?|sh|zsh|bash|ps1|sql|prisma|graphql|gql|lua|exs?|dart|txt|env|lock|cfg|ini)";
// ruta (absoluta, ~/, ./, ../ o relativa con carpetas) + :línea:col o (línea,col); PHP: (línea) y "on line N"; Maven: :[línea,col]; .NET: ":line N"
const PATH_RE = new RegExp(
  `(?:file://)?((?:[A-Za-z]:[\\\\/]|~[\\\\/]|\\.{1,2}[\\\\/]|[\\\\/])?(?:[\\w@.+\\-]+[\\\\/])*[\\w@+\\-][\\w@.+\\-]*\\.${EXT})(?::(\\d+)(?::(\\d+))?|:?[(\\[](\\d+)(?:,\\s?(\\d+))?[)\\]]|(?: on |:)line (\\d+))?(?![\\w\\\\/])`,
  "g",
);
const PY_RE = /File "([^"]+)", line (\d+)/g;

/** Busca rutas de archivos con línea opcional en una línea de la terminal. */
export function findFileRefs(text: string): FileRef[] {
  const out: FileRef[] = [];
  for (const m of text.matchAll(PY_RE)) {
    const start = m.index! + 6;
    out.push({ start, end: start + m[1].length, path: m[1], line: Number(m[2]) });
  }
  for (const m of text.matchAll(PATH_RE)) {
    const start = m.index!;
    const end = start + m[0].length;
    const before = start > 0 ? text[start - 1] : " ";
    if (/[\w.\\/@-]/.test(before)) continue; // pedazo de otra palabra
    // Dentro de una dirección web (https://…/app.js) se encarga el addon de enlaces.
    const tokenStart = Math.max(text.lastIndexOf(" ", start), text.lastIndexOf("(", start), text.lastIndexOf("\t", start)) + 1;
    const token = text.slice(tokenStart, end);
    if (/[a-z][a-z0-9+.-]*:\/\//i.test(token) && !/file:\/\//i.test(token)) continue;
    if (out.some((r) => start < r.end && end > r.start)) continue;
    const line = Number(m[2] ?? m[4] ?? m[6]) || undefined;
    const col = Number(m[3] ?? m[5]) || undefined;
    out.push({ start, end, path: m[1], line, col });
  }
  return out.sort((a, b) => a.start - b.start);
}

/** Ruta absoluta a partir de la carpeta del panel. null si no se puede saber. */
export function resolveRef(path: string, cwd: string | null, home: string | null): string | null {
  if (/^[A-Za-z]:[\\/]/.test(path) || path.startsWith("/") || path.startsWith("\\")) return path;
  if (path.startsWith("~")) return home ? home.replace(/[\\/]+$/, "") + path.slice(1) : null;
  if (!cwd) return null;
  const parts = cwd.replace(/\\/g, "/").replace(/\/+$/, "").split("/");
  for (const seg of path.replace(/\\/g, "/").split("/")) {
    if (seg === "..") parts.length > 1 && parts.pop();
    else if (seg && seg !== ".") parts.push(seg);
  }
  return parts.join("/") || "/";
}

// ---------- Comandos: pruebas, correr un archivo, dependencias ----------

const isWin = typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent);

/** Comillas para el shell (PowerShell en Windows, sh en lo demás). */
export function quoteArg(s: string, windows = isWin): string {
  if (/^[\w@%+=:,./\\-]+$/.test(s)) return s;
  return windows ? `'${s.replace(/'/g, "''")}'` : `'${s.replace(/'/g, `'\\''`)}'`;
}

/** Cómo correr un binario de node_modules con el gestor del proyecto. */
export function nodeExec(pm: string | null): string {
  return { pnpm: "pnpm exec", yarn: "yarn", bun: "bunx" }[pm ?? ""] ?? "npx";
}

/** Cómo correr algo de Python con el gestor del proyecto (uv run…). */
export function pyRun(pm: string | null, cmd: string): string {
  return pm && ["uv", "poetry", "pdm", "pipenv"].includes(pm) ? `${pm} run ${cmd}` : cmd;
}

/** Ruta relativa a la carpeta del proyecto (con / aunque sea Windows). */
export function relPath(path: string, root: string): string {
  const p = path.replace(/\\/g, "/");
  const r = root.replace(/\\/g, "/").replace(/\/+$/, "");
  return p.toLowerCase().startsWith(r.toLowerCase() + "/") ? p.slice(r.length + 1) : p;
}

/** En Windows los programas de bin/ de un proyecto de Ruby se corren con ruby. */
const railsBin = (windows: boolean) => (windows ? "ruby bin/rails" : "bin/rails");

/** Extensión del archivo de resultados de cada herramienta. */
export function resultExt(kind: string | null): string {
  if (kind === "dotnet") return "trx"; // una carpeta con un archivo por proyecto
  if (["pytest", "phpunit", "pest", "ctest"].includes(kind ?? "")) return "xml";
  return ["go", "cargo", "rails", "minitest", "swift"].includes(kind ?? "") ? "txt" : "json";
}

/** Dejan varios archivos de resultados, o necesitan la lista del código para ubicar los errores. */
const manyReports = (kind: string | null) => ["maven", "gradle", "dotnet", "ctest", "swift"].includes(kind ?? "");

const unique = <T,>(v: T[]) => [...new Set(v)];
const reEscape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/**
 * Comando para correr las pruebas guardando el resultado en `out`: JSON
 * (Vitest, Jest, RSpec), JUnit (pytest, PHPUnit, Pest) o, si la herramienta no
 * tiene un formato propio, una copia de lo que imprime. `failed`: la corrida
 * anterior, para repetir solo lo que falló.
 */
export function testCommand(
  p: Pick<ProjectInfo, "test_kind" | "node_pm" | "python_pm" | "root"> & Partial<Pick<ProjectInfo, "build" | "cmake_dir">>,
  out: string,
  failed: Pick<TestResults, "failedFiles" | "failures"> | null = null,
  windows = isWin,
): string | null {
  const q = (s: string) => quoteArg(s, windows);
  const failedFiles = failed?.failedFiles ?? [];
  const names = unique((failed?.failures ?? []).map((f) => f.name));
  const rel = failedFiles.map((f) => relPath(f, p.root));
  const only = rel.length ? ` ${rel.map(q).join(" ")}` : "";
  const tee = ` | tee ${q(out)}`;
  switch (p.test_kind) {
    case "vitest":
      return `${nodeExec(p.node_pm)} vitest run${only} --reporter=default --reporter=json --outputFile.json ${q(out)}`;
    case "jest":
      return `${nodeExec(p.node_pm)} jest${only} --json --outputFile ${q(out)}`;
    case "pytest":
      return `${pyRun(p.python_pm, "pytest")}${failedFiles.length ? " --lf" : ""} -o junit_family=xunit1 --junitxml ${q(out)}`;
    case "go": {
      // PowerShell 5 ensucia stderr al juntarlo; ahí los errores de compilación solo se ven en la pestaña.
      const both = windows ? "" : " 2>&1";
      const dirs = unique(rel.map((f) => (f.includes("/") ? "./" + f.replace(/\/[^/]*$/, "") : ".")));
      const tests = unique(names.map((n) => n.split("/")[0]));
      const isTest = tests.length > 0 && tests.every((n) => /^(Test|Example|Fuzz)/.test(n));
      const run = isTest ? ` -run ${q(`^(${tests.map(reEscape).join("|")})$`)}` : "";
      return `go test -v${run} ${dirs.length ? dirs.map(q).join(" ") : "./..."}${both}${tee}`;
    }
    case "cargo": {
      // Las pruebas de la documentación se llaman "src/lib.rs - suma (line 3)" y cargo
      // parte sus argumentos en los espacios: se filtran por el nombre de la función.
      const docs = names.some((n) => n.includes(" - "));
      const filters = unique(names.map((n) => (n.includes(" - ") ? (n.split(" - ")[1].split(" ")[0].replace(/^\(.*/, "") || n.split(" - ")[0]) : n))).filter((n) => n !== CARGO_ABORT);
      return `cargo test --no-fail-fast${filters.length ? ` --${docs ? "" : " --exact"} ${filters.map(q).join(" ")}` : ""}${tee}`;
    }
    case "phpunit":
    case "pest": {
      // El nombre puede traer el conjunto de datos: "testX with data set #1".
      const tests = unique(names.map((n) => n.replace(/ with (data set|\().*$/, "")));
      const filter = tests.length ? ` --filter ${q(tests.map((n) => `${reEscape(n)}( |$)`).join("|"))}` : "";
      return `php vendor/bin/${p.test_kind}${filter} --log-junit ${q(out)}`;
    }
    case "rspec":
      return `bundle exec rspec${only} --format progress --format json --out ${q(out)}`;
    case "rails":
      return `${railsBin(windows)} test${only}${tee}`;
    case "minitest":
      return `bundle exec rake test${rel.length ? " " + q(`TEST=${rel.length > 1 ? `{${rel.join(",")}}` : rel[0]}`) : ""}${tee}`;
    case "maven": {
      const only = mavenFilter(failed?.failures ?? []);
      // Las comillas hacen falta en PowerShell, que parte "-Da.b=c" en el punto.
      return `${p.build ?? "mvn"} test --fail-at-end${only ? ` '-Dtest=${only}' '-Dsurefire.failIfNoSpecifiedTests=false'` : ""}`;
    }
    case "gradle": {
      const mods = gradleFilter(failed?.failures ?? [], p.root);
      // cleanTest: sin él Gradle se salta las pruebas que no cambiaron.
      const tasks = mods ? [...mods].map(([m, ids]) => `${m}cleanTest ${m}test ${ids.map((id) => `--tests ${q(id)}`).join(" ")}`).join(" ") : "cleanTest test";
      return `${p.build ?? "gradle"} ${tasks} --continue`;
    }
    case "ctest": {
      const dir = q(p.cmake_dir ?? "build");
      // En Windows Visual Studio compila varias configuraciones, y hay que decir cuál.
      const run = `ctest --test-dir ${dir}${windows ? " -C Debug" : ""}${failed ? " --rerun-failed" : ""} --output-on-failure --output-junit ${q(out)}`;
      return chain([`cmake -B ${dir}`, `cmake --build ${dir}`, run], windows);
    }
    case "swift": {
      const ids = unique((failed?.failures ?? []).map((f) => f.id ?? ""));
      return `swift test${ids.length && ids.every(Boolean) ? ` --filter ${q(ids.join("|"))}` : ""}${windows ? "" : " 2>&1"}${tee}`;
    }
    case "dotnet": {
      const ids = unique((failed?.failures ?? []).map((f) => f.id ?? ""));
      const only = ids.length && ids.every(Boolean) ? ` --filter ${q(ids.map((id) => `FullyQualifiedName~${id.replace("#", ".")}`).join("|"))}` : "";
      return `dotnet test --logger trx --results-directory ${q(out)}${only}`;
    }
    default:
      return null;
  }
}

/** Un comando tras otro, si el anterior salió bien (PowerShell 5 no tiene &&). */
const chain = (cmds: string[], windows: boolean) => (windows ? cmds.reduceRight((rest, c) => `${c}; if ($?) { ${rest} }`) : cmds.join(" && "));

/** Nombre que se puede escribir como método en un filtro (los de Kotlin pueden traer espacios). */
const isIdent = (s: string) => /^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(s);

/** "com.A#x+y,com.B" para -Dtest. "" = correr todas. */
function mavenFilter(failures: TestFailure[]): string {
  const byClass = new Map<string, Set<string>>();
  for (const f of failures) {
    if (!f.id) return "";
    const [cls, method] = f.id.split("#");
    const set = byClass.get(cls) ?? new Set();
    byClass.set(cls, set.add(method && isIdent(method) ? method : ""));
  }
  return [...byClass].map(([c, m]) => (m.has("") ? c : `${c}#${[...m].join("+")}`)).join(",");
}

/** Pruebas que fallaron por módulo (":app:"), con la forma de --tests. null = correr todas. */
function gradleFilter(failures: TestFailure[], root: string): Map<string, string[]> | null {
  const out = new Map<string, string[]>();
  for (const f of failures) {
    const m = /^(?:(.*?)\/)?src\//.exec(relPath(f.file, root));
    if (!f.id || !m) return null;
    const mod = m[1] ? `:${m[1].split("/").join(":")}:` : ":";
    out.set(mod, unique([...(out.get(mod) ?? []), f.id.replace("#", ".")]));
  }
  return out.size ? out : null;
}

/** Lee el resultado de las pruebas según la herramienta. null = no se entiende. */
export function parseTestResults(text: string, p: Pick<ProjectInfo, "test_kind" | "root" | "go_module" | "cargo_root">): TestResults | null {
  switch (p.test_kind) {
    case "pytest":
    case "phpunit":
    case "pest":
      return parseJunitXml(text, p.root, p.test_kind);
    case "go":
      return parseGoTest(text, p.root, p.go_module);
    case "cargo":
      return parseCargoTest(text, p.cargo_root ?? p.root);
    case "rspec":
      return parseRspecJson(text, p.root);
    case "rails":
    case "minitest":
      return parseMinitest(text, p.root);
    case "maven":
    case "gradle":
      return parseJvmReports(text);
    case "dotnet":
      return parseTrxReports(text);
    case "ctest":
      return parseCtest(text, p.root);
    case "swift":
      return parseSwiftTest(text, p.root);
    default:
      return parseJestJson(text);
  }
}

/** `file` vacío: no se sabe dónde está. */
export interface TestFailure { name: string; file: string; line?: number; message: string; /** "paquete.Clase#método", para repetirla (Java, Kotlin y .NET). */ id?: string }
export interface TestResults {
  passed: number;
  failed: number;
  skipped: number;
  durationMs: number | null;
  failures: TestFailure[];
  /** Archivos con pruebas que fallaron (para repetir solo esos). */
  failedFiles: string[];
}

/** Primera línea útil de un mensaje de error, sin colores. */
const firstLine = (m: string) => (m.replace(/\x1b\[[0-9;]*m/g, "").split("\n").map((l) => l.trim()).find(Boolean) ?? "").slice(0, 300);

/** Línea del archivo de la prueba dentro de un stack ("…/retry.test.ts:18:17"). */
function lineIn(message: string, file: string): number | undefined {
  const base = file.replace(/\\/g, "/").split("/").pop()!;
  for (const r of findFileRefs(message.replace(/\x1b\[[0-9;]*m/g, ""))) {
    if (r.line && r.path.replace(/\\/g, "/").endsWith(base)) return r.line;
  }
  return undefined;
}

/** Resultado de Vitest (--reporter=json) o Jest (--json): el mismo formato. */
export function parseJestJson(text: string): TestResults | null {
  let v: any;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (!v || !Array.isArray(v.testResults)) return null;
  const failures: TestFailure[] = [];
  const failedFiles = new Set<string>();
  let end = 0;
  for (const f of v.testResults) {
    const file = String(f.name ?? "");
    end = Math.max(end, Number(f.endTime) || 0);
    const asserts: any[] = Array.isArray(f.assertionResults) ? f.assertionResults : [];
    let failedHere = false;
    for (const a of asserts) {
      if (a.status !== "failed") continue;
      failedHere = true;
      const msg = (a.failureMessages ?? []).join("\n");
      failures.push({ name: String(a.fullName ?? a.title ?? ""), file, line: a.location?.line ?? lineIn(msg, file), message: firstLine(msg) });
    }
    if (f.status === "failed" && !failedHere) {
      // El archivo no llegó a correr (error de sintaxis, import que falta…).
      failures.push({ name: file.replace(/\\/g, "/").split("/").pop()!, file, line: lineIn(String(f.message ?? ""), file), message: firstLine(String(f.message ?? "")) });
      failedHere = true;
    }
    if (failedHere) failedFiles.add(file);
  }
  const start = Number(v.startTime) || 0;
  return {
    passed: Number(v.numPassedTests) || 0,
    failed: Number(v.numFailedTests) || failures.length,
    skipped: (Number(v.numPendingTests) || 0) + (Number(v.numTodoTests) || 0),
    durationMs: start && end > start ? end - start : null,
    failures,
    failedFiles: [...failedFiles],
  };
}

const unxml = (s: string) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#10;/g, "\n").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&amp;/g, "&");
const attrs = (s: string) => Object.fromEntries([...s.matchAll(/([\w:-]+)="([^"]*)"/g)].map((m) => [m[1], unxml(m[2])]));

const absIn = (root: string, path: string) =>
  /^([A-Za-z]:)?[\\/]/.test(path) ? path : root.replace(/[\\/]+$/, "") + "/" + path.replace(/^\.[\\/]/, "");

/**
 * Resultado en JUnit: pytest (con junit_family=xunit1, que trae archivo y
 * línea), PHPUnit y Pest.
 */
export function parseJunitXml(text: string, root: string, kind = "pytest"): TestResults | null {
  if (!/<testsuite/.test(text)) return null;
  let passed = 0;
  let skipped = 0;
  let time = 0;
  const failures: TestFailure[] = [];
  const failedFiles = new Set<string>();
  const php = kind !== "pytest";
  // PHPUnit anida las suites, y el tiempo de cada una incluye las de adentro.
  for (const s of text.matchAll(php ? /<testcase\b([^>]*?)\/?>/g : /<testsuite\b([^>]*)>/g)) time += Number(attrs(s[1]).time) || 0;
  for (const m of text.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const a = attrs(m[1]);
    const body = m[2] ?? "";
    const bad = /<(failure|error)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/.exec(body);
    if (bad) {
      const b = attrs(bad[2]);
      const rel = a.file ?? (a.classname ?? "").replace(/\./g, "/") + ".py";
      // Pest: "tests/SumaTest.php::it suma".
      const file = absIn(root, php ? rel.split("::")[0] : rel);
      if (php) {
        // El cuerpo empieza con "Clase::prueba" (o, en Pest, el nombre pegado al
        // mensaje) y termina con las rutas del error.
        const text = unxml(bad[3] ?? "");
        const head = `${a.class ?? ""}::${a.name ?? ""}`;
        const message = firstLine([head, a.name ?? ""].reduce((s, h) => (h && s.startsWith(h) ? s.slice(h.length) : s), text)) || (b.type ?? "");
        failures.push({ name: a.name ?? "", file, line: lineIn(text, file) ?? (Number(a.line) || undefined), message });
        failedFiles.add(file);
        continue;
      }
      const line = a.line !== undefined && a.line !== "" ? Number(a.line) + 1 : undefined; // pytest cuenta desde 0
      failures.push({ name: a.name ?? "", file, line, message: firstLine(b.message || unxml(bad[3] ?? "")) });
      failedFiles.add(file);
    } else if (/<skipped\b/.test(body)) skipped++;
    else passed++;
  }
  return { passed, failed: failures.length, skipped, durationMs: time ? Math.round(time * 1000) : null, failures, failedFiles: [...failedFiles] };
}

const noAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").replace(/\r/g, "");

function results(passed: number, skipped: number, seconds: number, failures: TestFailure[]): TestResults {
  return { passed, failed: failures.length, skipped, durationMs: seconds ? Math.round(seconds * 1000) : null, failures, failedFiles: unique(failures.map((f) => f.file).filter(Boolean)) };
}

/** Salida de `go test -v`: las pruebas de cada paquete y, al final, su línea "ok" o "FAIL". */
export function parseGoTest(text: string, root: string, module: string | null): TestResults | null {
  interface Case { status: string; logs: { file: string; line: number; text: string }[]; panic?: string; at?: { file: string; line: number } }
  let tests = new Map<string, Case>();
  let cur: Case | null = null;
  let panic = "";
  let passed = 0;
  let skipped = 0;
  let seconds = 0;
  let seen = false;
  const failures: TestFailure[] = [];
  const builds = new Map<string, string[]>();
  let build: string[] | null = null;
  const get = (name: string) => {
    let c = tests.get(name);
    if (!c) tests.set(name, (c = { status: "", logs: [] }));
    return c;
  };
  const dirOf = (pkg: string) => absIn(root, module && pkg.startsWith(module + "/") ? pkg.slice(module.length + 1) : "").replace(/\/$/, "");

  for (const line of noAnsi(text).split("\n")) {
    let m: RegExpExecArray | null;
    if ((m = /^=== (RUN|CONT|NAME|PAUSE)\s+(.*)$/.exec(line))) {
      cur = m[1] === "PAUSE" || !m[2] ? null : get(m[2]);
      build = null;
    } else if ((m = /--- (PASS|FAIL|SKIP): (\S+) \([\d.]+s\)/.exec(line))) {
      cur = get(m[2]);
      cur.status = m[1];
    } else if ((m = /^(ok  |FAIL|\?   )\t(\S+)(.*)$/.exec(line)) || (m = /^(FAIL)\t?(\S+) (\[(?:build|setup) failed\])/.exec(line))) {
      seen = true;
      const [, status, pkg, rest] = m;
      seconds += Number(/([\d.]+)s\b/.exec(rest)?.[1]) || 0;
      const dir = dirOf(pkg);
      const names = [...tests.keys()];
      const before = failures.length;
      for (const [name, c] of tests) {
        const kids = names.filter((n) => n.startsWith(name + "/"));
        // Una prueba con subpruebas se cuenta por ellas, salvo que falle por su cuenta.
        if (c.status === "PASS") passed += kids.length ? 0 : 1;
        else if (c.status === "SKIP") skipped++;
        else if (!kids.some((k) => tests.get(k)!.status === "FAIL") && (c.status === "FAIL" || c.panic)) {
          const log = c.logs[c.logs.length - 1];
          const at = c.at ?? (log && { file: `${dir}/${log.file}`, line: log.line });
          // testify: "Error:  Not equal: …" va debajo de "Error Trace:".
          const message = c.panic ? `panic: ${c.panic}` : log ? firstLine(/^\s*Error:\s+(.*)$/m.exec(log.text)?.[1] ?? log.text) : "";
          failures.push({ name, file: at?.file ?? "", line: at?.line, message });
        }
      }
      if (status === "FAIL" && failures.length === before) {
        const errs = builds.get(pkg) ?? [];
        const ref = errs.map((l) => ({ l, r: findFileRefs(l).find((x) => x.line) })).find((x) => x.r);
        failures.push({ name: pkg, file: ref ? absIn(root, ref.r!.path) : "", line: ref?.r?.line, message: firstLine(ref ? ref.l.slice(ref.r!.end).replace(/^:\s*/, "") : panic ? `panic: ${panic}` : rest.trim()) });
      }
      tests = new Map();
      cur = null;
      build = null;
      panic = "";
    } else if ((m = /^# \[?([^\s\]]+)/.exec(line))) {
      build = builds.get(m[1]) ?? [];
      builds.set(m[1], build);
    } else if (build) {
      build.push(line);
    } else if ((m = /^panic: (.*)$/.exec(line))) {
      panic ||= m[1].replace(/ \[recovered.*$/, "");
      if (cur) cur.panic ??= panic;
    } else if (cur?.panic && !cur.at && (m = /^\t(.+_test\.go):(\d+)/.exec(line))) {
      cur.at = { file: m[1], line: Number(m[2]) };
    } else if (cur && (m = /^\s+([^\s/\\:]+\.go):(\d+): ?(.*)$/.exec(line))) {
      cur.logs.push({ file: m[1], line: Number(m[2]), text: m[3] });
    } else if (cur?.logs.length && /^\s{5,}\S/.test(line)) {
      cur.logs[cur.logs.length - 1].text += "\n" + line;
    }
  }
  return seen ? results(passed, skipped, seconds, failures) : null;
}

/** Nombre para un programa de pruebas que se cortó (abort, desborde de pila…) sin dar resultado. */
const CARGO_ABORT = "cargo test: abort";

/** Salida de `cargo test`. Las rutas empiezan en la carpeta del workspace. */
export function parseCargoTest(text: string, root: string): TestResults | null {
  const lines = noAnsi(text).split("\n");
  let passed = 0;
  let skipped = 0;
  let seconds = 0;
  let open = 0; // programas que empezaron y no terminaron
  let seen = false;
  const failed: string[] = [];
  const outputs = new Map<string, string[]>();
  let block: string[] | null = null;
  const failures: TestFailure[] = [];
  const flush = () => {
    for (const name of failed.splice(0)) {
      const body = outputs.get(name) ?? [];
      const i = body.findIndex((l) => /panicked at .+:\d+:\d+:$/.test(l));
      const at = i >= 0 ? /panicked at (.+):(\d+):\d+:$/.exec(body[i]) : null;
      const doc = /^(\S+\.rs) - .*\(line (\d+)\)/.exec(name);
      const side = (k: string) => body.find((l) => new RegExp(`^\\s*${k}: `).test(l))?.trim();
      const [left, right] = [side("left"), side("right")];
      const message = firstLine(at ? (body[i + 1] ?? "") : body.join("\n")) + (left && right ? ` (${left}, ${right})` : "");
      const file = doc?.[1] ?? at?.[1];
      failures.push({ name, file: file ? absIn(root, file) : "", line: Number(doc?.[2] ?? at?.[2]) || undefined, message });
    }
    outputs.clear();
  };
  for (const l of lines) {
    let m: RegExpExecArray | null;
    if (/^running \d+ tests?$/.test(l)) {
      seen = true;
      open++;
      block = null;
    } else if ((m = /^test result: \w+\. (\d+) passed; \d+ failed; (\d+) ignored;.*?(?:finished in ([\d.]+)s)?$/.exec(l))) {
      passed += Number(m[1]);
      skipped += Number(m[2]);
      seconds += Number(m[3]) || 0;
      open--;
      block = null;
      flush();
    } else if ((m = /^---- (.+) stdout ----$/.exec(l))) outputs.set(m[1], (block = []));
    else if (l === "failures:") block = null;
    else if (block) block.push(l);
    else if ((m = /^test (.+?)(?: - should panic)? \.\.\. FAILED/.exec(l))) failed.push(m[1]);
  }
  if (!seen) return null;
  flush();
  for (; open > 0; open--) failures.push({ name: CARGO_ABORT, file: "", message: "" });
  return results(passed, skipped, seconds, failures);
}

/** Resultado de RSpec (--format json). */
export function parseRspecJson(text: string, root: string): TestResults | null {
  let v: any;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (!v || !Array.isArray(v.examples)) return null;
  const failures: TestFailure[] = [];
  let passed = 0;
  let skipped = 0;
  for (const e of v.examples) {
    if (e.status === "passed") passed++;
    else if (e.status === "pending") skipped++;
    else {
      const file = absIn(root, String(e.file_path ?? ""));
      const line = lineIn((e.exception?.backtrace ?? []).join("\n"), file) ?? e.line_number;
      failures.push({ name: String(e.full_description ?? e.description ?? ""), file, line, message: firstLine(String(e.exception?.message ?? "")) });
    }
  }
  // Archivos que no cargaron (error de sintaxis, require que falta…).
  if (Number(v.summary?.errors_outside_of_examples_count) > 0) {
    for (const m of (v.messages ?? []).map((x: unknown) => noAnsi(String(x))).filter((x: string) => / occurred/i.test(x))) {
      const ref = findFileRefs(m).find((r) => /_spec\.rb$/.test(r.path));
      failures.push({ name: ref ? ref.path.split(/[\\/]/).pop()! : "RSpec", file: ref ? absIn(root, ref.path) : "", line: ref ? lineIn(m, ref.path) : undefined, message: firstLine(m) });
    }
  }
  return results(passed, skipped, Number(v.summary?.duration) || 0, failures);
}

/** Salida de Minitest (y de `rails test`, que imprime cada falla sin número). */
export function parseMinitest(text: string, root: string): TestResults | null {
  const clean = noAnsi(text);
  let runs = 0;
  let bad = 0;
  let skipped = 0;
  let seen = false;
  for (const m of clean.matchAll(/^(\d+) (?:runs|tests), \d+ assertions, (\d+) failures, (\d+) errors, (\d+) skips/gm)) {
    seen = true;
    runs += Number(m[1]);
    bad += Number(m[2]) + Number(m[3]);
    skipped += Number(m[4]);
  }
  if (!seen) return null;
  const failures: TestFailure[] = [];
  for (const m of clean.matchAll(/^(?:\s*\d+\) )?(?:Failure|Error):\n(\S+#.+?)(?: \[(.+?):(\d+)\])?:\n([\s\S]*?)(?=\n\s*\n|\s*$(?![\s\S]))/gm)) {
    const ref = m[2] ? null : findFileRefs(m[4]).find((r) => r.line && /(_test|test_[^\\/]*)\.rb$/.test(r.path));
    const path = m[2] ?? ref?.path;
    failures.push({ name: m[1], file: path ? absIn(root, path) : "", line: Number(m[3]) || ref?.line, message: firstLine(m[4]) });
  }
  const seconds = [...clean.matchAll(/^Finished in ([\d.]+)s/gm)].reduce((n, m) => n + Number(m[1]), 0);
  return { ...results(Math.max(0, runs - bad - skipped), skipped, seconds, failures), failed: Math.max(bad, failures.length) };
}

interface Reports { reports: string[]; sources: string[] }
function readReports(text: string): Reports | null {
  try {
    const v = JSON.parse(text);
    return Array.isArray(v?.reports) && v.reports.length ? { reports: v.reports, sources: (v.sources ?? []).map((s: string) => s.replace(/\\/g, "/")) } : null;
  } catch {
    return null;
  }
}

/** Atributos de una etiqueta: pueden traer ">" entre comillas. */
const ATTRS = `((?:[^>"]|"[^"]*")*?)`;
const CASE_RE = new RegExp(`<testcase\\b${ATTRS}(?:/>|>([\\s\\S]*?)</testcase>)`, "g");
const BAD_RE = new RegExp(`<(failure|error)\\b${ATTRS}(?:/>|>([\\s\\S]*?)</\\1>)`);
const cdata = (s: string) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>|([^<]+)/g, (_, raw, esc) => raw ?? unxml(esc ?? ""));

/** JUnit de Maven (Surefire) y Gradle: un archivo por clase, sin la ruta del código. */
export function parseJvmReports(text: string): TestResults | null {
  const data = readReports(text);
  if (!data) return null;
  let passed = 0;
  let skipped = 0;
  let seconds = 0;
  const failures: TestFailure[] = [];
  for (const xml of data.reports) {
    for (const m of xml.replace(/<system-(out|err)>[\s\S]*?<\/system-\1>/g, "").matchAll(CASE_RE)) {
      const a = attrs(m[1]);
      seconds += Number((a.time ?? "").replace(/,/g, "")) || 0;
      const bad = BAD_RE.exec(m[2] ?? "");
      if (!bad) {
        if (/<skipped\b/.test(m[2] ?? "")) skipped++;
        else passed++;
        continue;
      }
      const cls = a.classname ?? "";
      const b = attrs(bad[2]);
      const stack = cdata(bad[3] ?? "");
      // "at app//com.ana.AppTest.mal(AppTest.java:11)": la primera da la línea; la última, el método.
      const frames = [...stack.matchAll(new RegExp(`^\\s*at (?:\\S*/)?${reEscape(cls)}[.$]([^(\\n]+)\\(([^:()\\n]+):(\\d+)\\)`, "gm"))];
      const top = cls.split("$")[0].split(".");
      const simple = top.pop()!;
      const names = frames[0] ? [frames[0][2]] : ["java", "kt", "groovy"].map((e) => `${simple}.${e}`);
      const dir = top.length ? `/${top.join("/")}/` : "/";
      const file = names.flatMap((n) => [data.sources.find((s) => s.endsWith(dir + n)) ?? data.sources.find((s) => s.endsWith("/" + n)) ?? []].flat())[0] ?? "";
      const shown = (a.name ?? "").replace(/\(\)$/, "");
      const bare = shown.replace(/\(.*$/, "").replace(/\[.*$/, "").trim();
      const method = frames[frames.length - 1]?.[1].split("$")[0] ?? bare;
      const type = (b.type ?? "").split(".").pop()!;
      let message = firstLine(b.message ?? "") || firstLine(stack);
      if (b.type && message.startsWith(b.type)) message = message.slice(b.type.length).replace(/^:\s*/, "");
      if (type && !/Assert|ComparisonFailure/.test(type)) message = message ? `${type}: ${message}` : type;
      // Gradle solo pone "[2] 2" en las pruebas con parámetros.
      const label = shown.startsWith("[") && method ? `${method} ${shown}` : shown;
      failures.push({ name: `${cls.split(".").pop()!.replace(/\$/g, ".")}.${label}`, file, line: Number(frames[0]?.[3]) || undefined, message, id: method ? `${cls}#${method}` : cls });
    }
  }
  return results(passed, skipped, seconds, failures);
}

/** Ruta completa de un archivo del que solo se sabe el nombre o el final de la ruta. */
const locate = (path: string, sources: string[], root: string) => (/[\\/]/.test(path) ? absIn(root, path) : (sources.find((s) => s.endsWith("/" + path)) ?? ""));

/** JUnit de CTest: el error está en lo que imprimió cada prueba (assert, GoogleTest, Catch2…). */
export function parseCtest(text: string, root: string): TestResults | null {
  const data = readReports(text);
  if (!data || !/<testsuite/.test(data.reports[0])) return null;
  let passed = 0;
  let skipped = 0;
  let seconds = 0;
  const failures: TestFailure[] = [];
  for (const m of data.reports[0].matchAll(CASE_RE)) {
    const a = attrs(m[1]);
    const body = m[2] ?? "";
    seconds += Number(a.time) || 0;
    if (a.status === "run") passed++;
    else if (a.status !== "fail") skipped++;
    else {
      const lines = noAnsi(cdata(/<system-out>([\s\S]*?)<\/system-out>/.exec(body)?.[1] ?? "")).split("\n");
      const why = attrs(BAD_RE.exec(body)?.[2] ?? "").message ?? "";
      let at: { path: string; line?: number } | undefined;
      let message = "";
      for (const [i, l] of lines.entries()) {
        // assert en macOS: "Assertion failed: (x), function main, file a.cpp, line 3."
        const mac = /^(.*), file (\S+), line (\d+)/.exec(l);
        const ref = mac ? null : findFileRefs(l).find((r) => r.line);
        if (!mac && !ref) continue;
        at = mac ? { path: mac[2], line: Number(mac[3]) } : ref!;
        const rest = mac ? mac[1] : l.slice(ref!.end).replace(/^[:\s]+/, "");
        // GoogleTest y Catch2 ponen el detalle en la línea siguiente.
        message = /^(Failure|FAILED:?|error:?)?$/i.test(rest) ? firstLine(lines.slice(i + 1).join("\n")) : firstLine(rest);
        break;
      }
      failures.push({ name: a.name ?? "", file: at ? locate(at.path, data.sources, root) : "", line: at?.line, message: message || firstLine(lines.join("\n")) || why });
    }
  }
  return results(passed, skipped, seconds, failures);
}

/** Salida de `swift test`: XCTest y Swift Testing, que pueden ir en la misma corrida. */
export function parseSwiftTest(text: string, root: string): TestResults | null {
  const data = readReports(text);
  if (!data) return null;
  const lines = noAnsi(data.reports[0]).split("\n");
  let passed = 0;
  let skipped = 0;
  let seconds = 0;
  let seen = false;
  const issues = new Map<string, { file: string; line?: number; message: string }>();
  const failures: TestFailure[] = [];
  // En macOS "-[CalcTests.SumaTests testMal]"; en Linux "SumaTests.testMal".
  const xc = (s: string) => s.replace(/^-\[(?:[^\s\]]*\.)?([^\s.\]]+) ([^\]]+)\]$/, "$1.$2");
  const note = (name: string, path: string, line: string, message: string) => {
    if (!issues.has(name)) issues.set(name, { file: path.startsWith("<") ? "" : locate(path, data.sources, root), line: Number(line) || undefined, message });
  };
  for (const [i, l] of lines.entries()) {
    let m: RegExpExecArray | null;
    if ((m = /^(.+?):(\d+): error: (-\[.+?\]|\S+) : (.*)$/.exec(l))) note(xc(m[3]), m[1], m[2], firstLine(m[4]).replace(/ -$/, ""));
    else if ((m = /^Test Case '(.+)' (passed|failed|skipped) \(([\d.]+) seconds\)/.exec(l))) {
      seen = true;
      seconds += Number(m[3]);
      if (m[2] === "passed") passed++;
      else if (m[2] === "skipped") skipped++;
      else {
        const name = xc(m[1]);
        failures.push({ name, ...(issues.get(name) ?? { file: "", message: "" }), id: name.split(".").map(reEscape).join("[./]") });
      }
    } else if ((m = /^\S+\s+Test run with .* after ([\d.]+) seconds/.exec(l))) {
      seen = true;
      seconds += Number(m[1]);
    } else if ((m = /^\S+\s+Test (.+?) recorded an issue(?: with .+?)? at ([^\s:]+):(\d+):\d+: (.*)$/.exec(l))) {
      const more = /^\S?\s*↳ (.*)$/.exec(lines[i + 1] ?? "")?.[1];
      note("@" + m[1], m[2], m[3], (m[4] === "Issue recorded" && more) || m[4].replace(/^Expectation failed: /, ""));
    } else if ((m = /^\S+\s+Test (.+?)(?: with \d+ test cases?)? (passed|failed) after [\d.]+ seconds/.exec(l))) {
      if (m[2] === "passed") passed++;
      else {
        // Las que tienen nombre propio ("con nombre") no se pueden filtrar por él.
        const fn = /^([^\s"(]+)\(/.exec(m[1])?.[1];
        failures.push({ name: m[1].replace(/^"(.*)"$/, "$1"), ...(issues.get("@" + m[1]) ?? { file: "", message: "" }), id: fn ? `[./]${reEscape(fn)}\\(` : undefined });
      }
    } else if (/^\S+\s+Test .+ skipped(:|\.|$)/.test(l)) skipped++;
  }
  return seen ? results(passed, skipped, seconds, failures) : null;
}

/** Resultados de `dotnet test --logger trx`: un archivo por proyecto de pruebas. */
export function parseTrxReports(text: string): TestResults | null {
  const data = readReports(text);
  if (!data) return null;
  let passed = 0;
  let skipped = 0;
  let seconds = 0;
  const failures: TestFailure[] = [];
  for (const xml of data.reports) {
    const defs = new Map<string, { cls: string; name: string }>();
    for (const m of xml.matchAll(/<UnitTest\b[^>]*?\bid="([^"]+)"[\s\S]*?<TestMethod\b([^>]*)>/g)) {
      const a = attrs(m[2]);
      defs.set(m[1], { cls: a.className ?? "", name: a.name ?? "" });
    }
    for (const m of xml.matchAll(new RegExp(`<UnitTestResult\\b${ATTRS}(?:/>|>([\\s\\S]*?)</UnitTestResult>)`, "g"))) {
      const a = attrs(m[1]);
      const [h, min, s] = (a.duration ?? "").split(":").map(Number);
      seconds += h * 3600 + min * 60 + s || 0;
      if (a.outcome === "Passed") passed++;
      else if (["NotExecuted", "Inconclusive", "Pending"].includes(a.outcome)) skipped++;
      else {
        const def = defs.get(a.testId);
        const stack = unxml(/<StackTrace>([\s\S]*?)<\/StackTrace>/.exec(m[2] ?? "")?.[1] ?? "");
        const msg = unxml(/<Message>([\s\S]*?)<\/Message>/.exec(m[2] ?? "")?.[1] ?? "");
        const at = / in (.+?):line (\d+)/.exec(stack);
        const lines = msg.split("\n").map((l) => l.trim());
        const both = ["Expected:", "Actual:"].map((k) => lines.find((l) => l.startsWith(k))?.replace(/\s+/g, " "));
        const ns = def?.cls.includes(".") ? def.cls.replace(/\.[^.]*$/, ".") : "";
        const name = (a.testName ?? "").startsWith(ns) ? a.testName.slice(ns.length) : a.testName;
        failures.push({ name, file: at?.[1] ?? "", line: Number(at?.[2]) || undefined, message: firstLine(msg) + (both[0] && both[1] && !firstLine(msg).startsWith("Expected") ? ` (${both.join(", ")})` : ""), id: def ? `${def.cls}#${def.name.replace(/\(.*$/, "")}` : undefined });
      }
    }
  }
  return results(passed, skipped, seconds, failures);
}

/** Comando para correr un archivo, desde la carpeta del proyecto. null = no se sabe correr. */
export function runFileCommand(path: string, p: (Pick<ProjectInfo, "root" | "node_pm" | "python_pm"> & Partial<Pick<ProjectInfo, "langs" | "test_kind" | "scripts" | "build">>) | null, windows = isWin): string | null {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  const q = (s: string) => quoteArg(s, windows);
  const raw = p ? relPath(path, p.root) : path;
  const rel = q(raw);
  const pm = p?.node_pm ?? null;
  if (ext === "py") return pyRun(p?.python_pm ?? null, `${windows ? "python" : "python3"} ${rel}`);
  if (["js", "mjs", "cjs"].includes(ext)) return pm === "bun" ? `bun ${rel}` : pm === "deno" ? `deno run ${rel}` : `node ${rel}`;
  if (["ts", "mts", "cts", "tsx", "jsx"].includes(ext)) return pm === "bun" ? `bun ${rel}` : pm === "deno" ? `deno run ${rel}` : `${nodeExec(pm)} tsx ${rel}`;
  if (ext === "sh" || ext === "bash") return `bash ${rel}`;
  if (ext === "zsh") return `zsh ${rel}`;
  if (ext === "ps1") return `pwsh -File ${rel}`;
  if (ext === "go") {
    // Un programa de Go es toda la carpeta, no un solo archivo.
    if (!p?.langs?.includes("go") || raw === path) return `go run ${rel}`;
    const dir = raw.includes("/") ? q("./" + raw.replace(/\/[^/]*$/, "")) : ".";
    return raw.endsWith("_test.go") ? `go test ${dir}` : `go run ${dir}`;
  }
  if (ext === "rs") {
    if (!p?.langs?.includes("rust")) return null;
    const m = /^(src\/bin|examples|tests)\/([^/]+?)(?:\.rs|\/main\.rs)$/.exec(raw);
    if (m) return m[1] === "tests" ? `cargo test --test ${q(m[2])}` : `cargo run --${m[1] === "examples" ? "example" : "bin"} ${q(m[2])}`;
    // El resto del código corre con el programa del paquete; una librería no se corre.
    return p.scripts?.find((s) => s.source === "cargo" && s.command.startsWith("cargo run"))?.command ?? null;
  }
  if (ext === "rb") {
    if (p?.test_kind === "rspec" && raw.endsWith("_spec.rb")) return `bundle exec rspec ${rel}`;
    if (p?.test_kind === "rails" && raw.endsWith("_test.rb")) return `${railsBin(windows)} test ${rel}`;
    return `ruby ${rel}`;
  }
  if (ext === "php") {
    const tests = p?.test_kind === "phpunit" || p?.test_kind === "pest";
    return tests && /Test\.php$/.test(raw) ? `php vendor/bin/${p!.test_kind} ${rel}` : `php ${rel}`;
  }
  if (ext === "java" || ext === "kt") return runJvmFile(raw, ext, p, q);
  if (ext === "cs") return runCsFile(raw, p, q);
  if (["c", "cc", "cpp", "cxx"].includes(ext)) return runCFile(raw, ext, p, windows);
  if (ext === "swift") {
    if (!p?.langs?.includes("swift")) return `swift ${rel}`;
    const runs = (p.scripts ?? []).filter((s) => s.command.startsWith("swift run"));
    const own = runs.find((s) => raw.startsWith(`Sources/${s.command.split(" ")[2]}/`));
    return (own ?? (runs.length === 1 && !raw.startsWith("Tests/") ? runs[0] : undefined))?.command ?? null;
  }
  return null;
}

type RunProject = Partial<Pick<ProjectInfo, "langs" | "test_kind" | "scripts" | "build">> | null;

/** Java y Kotlin: las pruebas, por su clase; lo demás, con el programa del proyecto. */
function runJvmFile(raw: string, ext: string, p: RunProject, q: (s: string) => string): string | null {
  if (!p?.build) return ext === "java" ? `java ${q(raw)}` : null;
  const m = /^(?:(.*?)\/)?src\/([^/]+)\/[^/]+\/(.+)\.\w+$/.exec(raw);
  const cls = m?.[3].replace(/\//g, ".") ?? "";
  const mod = m?.[1] ?? "";
  const gradle = p.build.includes("gradle");
  if (m && /test/i.test(m[2])) {
    if (gradle) return `${p.build} ${mod ? `:${mod.replace(/\//g, ":")}` : ""}:test --tests ${q(cls)}`;
    return `${p.build} test${mod ? ` -pl ${q(mod)} -am` : ""} '-Dtest=${cls}' '-Dsurefire.failIfNoSpecifiedTests=false'`;
  }
  const run = p.scripts?.find((s) => ["run", "bootRun", "dev", "installDebug"].includes(s.name) && ["gradle", "maven"].includes(s.source));
  if (run) return run.command;
  // Maven puede correr una clase sin configurar nada; solo si parece la principal.
  return !gradle && ext === "java" && /(^|\.)\w*(App|Application|Main)$/.test(cls) ? `${p.build} -q compile exec:java${mod ? ` -pl ${q(mod)}` : ""} '-Dexec.mainClass=${cls}'` : null;
}

/** C y C++: el programa de CMake que usa el archivo o, si es uno suelto, se compila y se corre. */
function runCFile(raw: string, ext: string, p: RunProject, windows: boolean): string | null {
  const name = raw.split("/").pop()!;
  if (p?.langs?.includes("cpp")) {
    const runs = (p.scripts ?? []).filter((s) => s.source === "cmake" && s.command.includes(" --target "));
    const own = runs.find((s) => s.detail.split(" ").some((w) => w.split("/").pop() === name));
    return (own ?? (runs.length === 1 && !/test/i.test(raw) ? runs[0] : undefined))?.command ?? null;
  }
  // Con un Makefile u otro proyecto no se sabe con qué se compila.
  if (p?.scripts?.length || windows) return null;
  const out = quoteArg(`/tmp/${name.replace(/\.\w+$/, "")}.morph`, false);
  return `${ext === "c" ? "cc" : "c++ -std=c++20"} ${quoteArg(raw, false)} -o ${out} && ${out}`;
}

/** C#: las pruebas, por su clase; lo demás, con el proyecto que contiene al archivo. */
function runCsFile(raw: string, p: RunProject, q: (s: string) => string): string | null {
  if (!p?.langs?.includes("csharp")) return `dotnet run ${q(raw)}`; // un archivo suelto, desde .NET 10
  const cls = raw.split("/").pop()!.replace(/\.cs$/, "");
  if (p.test_kind === "dotnet" && /Tests?$/.test(cls)) return `dotnet test --filter ${q(`FullyQualifiedName~${cls}`)}`;
  const runs = (p.scripts ?? []).filter((s) => s.command.startsWith("dotnet run"));
  const own = runs.find((s) => raw.startsWith(`${/--project (.+)$/.exec(s.command)?.[1]}/`));
  return (own ?? (runs.length === 1 ? runs[0] : undefined))?.command ?? null;
}

export interface DepCommand { kind: "outdated" | "audit"; lang: string; command: string }

/** Dependencias desactualizadas y vulnerables de cada lenguaje. */
const LANG_DEPS: Record<string, [string, string]> = {
  go: ["go list -u -m -f '{{if and .Update (not .Indirect)}}{{.}}{{end}}' all", "go run golang.org/x/vuln/cmd/govulncheck@latest ./..."],
  rust: ["cargo update --dry-run --verbose", "cargo audit"],
  php: ["composer outdated --direct", "composer audit"],
  ruby: ["bundle outdated", "bundle exec bundle-audit check --update"],
  csharp: ["dotnet list package --outdated", "dotnet list package --vulnerable --include-transitive"],
  fsharp: ["dotnet list package --outdated", "dotnet list package --vulnerable --include-transitive"],
};

/** Revisar dependencias desactualizadas y vulnerables con el gestor del proyecto. */
export function depCommands(p: Pick<ProjectInfo, "node_pm" | "python_pm" | "venv" | "test_kind"> & { hasPython?: boolean; langs?: string[]; build?: string | null }): DepCommand[] {
  const out: DepCommand[] = [];
  const pm = p.node_pm;
  if (pm && pm !== "deno") {
    out.push({ kind: "outdated", lang: "js", command: `${pm} outdated` });
    out.push({ kind: "audit", lang: "js", command: `${pm} audit` });
  }
  if (p.python_pm || p.venv || p.hasPython) {
    const py = p.python_pm;
    out.push({ kind: "outdated", lang: "py", command: py === "uv" ? "uv pip list --outdated" : py === "poetry" ? "poetry show --outdated" : py === "pdm" ? "pdm outdated" : py === "pipenv" ? "pipenv update --outdated" : "pip list --outdated" });
    out.push({ kind: "audit", lang: "py", command: py === "uv" ? "uvx pip-audit" : "pip-audit" });
  }
  for (const lang of p.langs ?? []) {
    const c = LANG_DEPS[lang];
    if (c) out.push({ kind: "outdated", lang, command: c[0] }, { kind: "audit", lang, command: c[1] });
  }
  // Gradle no trae cómo revisarlas; Maven, solo las desactualizadas.
  if (p.build?.includes("mvn")) out.push({ kind: "outdated", lang: "java", command: `${p.build} versions:display-dependency-updates` });
  return out;
}
