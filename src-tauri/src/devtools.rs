//! Herramientas para programar: los scripts del proyecto (npm, pnpm, yarn,
//! bun, deno, make, just y Python) y las versiones de Node y Python que pide,
//! leídos de sus archivos sin ejecutar nada. Go, Rust, PHP y Ruby están en `langs`;
//! Java, Kotlin y C#, en `jvm_dotnet`; C, C++ y Swift, en `native`.

use serde::Serialize;
use std::path::{Path, PathBuf};

/// Un comando del proyecto que se puede correr con un clic.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Script {
    /// De dónde sale: npm, pnpm, yarn, bun, deno, make, just, python…
    pub source: String,
    pub name: String,
    /// Lo que se escribe en la terminal (desde la carpeta del proyecto).
    pub command: String,
    /// Lo que hace (p. ej. el contenido del script de package.json).
    pub detail: String,
}

/// Una versión que el proyecto pide (Node 22 en .nvmrc, Python ≥3.11…).
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Runtime {
    /// "node", "python", "go", "rust", "php", "ruby", "java", "dotnet" o "swift".
    pub kind: String,
    pub version: String,
    /// Archivo donde lo dice.
    pub file: String,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct ProjectInfo {
    /// Carpeta del proyecto (donde está package.json, pyproject.toml…).
    pub root: String,
    pub name: String,
    /// Gestor de paquetes de JavaScript: npm, pnpm, yarn, bun o deno.
    pub node_pm: Option<String>,
    /// Gestor de Python: uv, poetry, pdm o pipenv.
    pub python_pm: Option<String>,
    /// Entorno virtual de Python (.venv o venv) y su versión.
    pub venv: Option<String>,
    pub venv_python: Option<String>,
    pub scripts: Vec<Script>,
    pub runtimes: Vec<Runtime>,
    /// Con qué se corren las pruebas: vitest, jest, pytest, go, cargo, phpunit,
    /// pest, rspec, rails, minitest, maven, gradle,
    /// dotnet, ctest o swift.
    pub test_kind: Option<String>,
    /// Otros lenguajes del proyecto: go, rust, php, ruby, java, kotlin, csharp,
    /// fsharp, cpp (C y C++), swift.
    pub langs: Vec<String>,
    pub go_module: Option<String>,
    pub cargo_root: Option<String>,
    /// Cómo se llama a Maven o Gradle en el proyecto.
    pub build: Option<String>,
    pub cmake_dir: Option<String>,
}

const MARKERS: [&str; 17] = [
    "package.json",
    "deno.json",
    "deno.jsonc",
    "pyproject.toml",
    "requirements.txt",
    "setup.py",
    "Pipfile",
    "manage.py",
    "Makefile",
    "makefile",
    "GNUmakefile",
    "justfile",
    "Justfile",
    ".justfile",
    ".nvmrc",
    ".node-version",
    ".python-version",
];

pub fn home() -> Option<PathBuf> {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from)
}

/// Sube desde `dir` hasta encontrar la carpeta del proyecto. No pasa de la
/// raíz del repositorio de Git ni toma como proyecto la carpeta personal.
pub fn find_root(dir: &Path, home: Option<&Path>) -> Option<PathBuf> {
    let mut d = Some(dir);
    for _ in 0..8 {
        let cur = d?;
        if Some(cur) == home || cur.parent().is_none() {
            return None;
        }
        if MARKERS.iter().chain(&crate::langs::MARKERS).chain(&crate::jvm_dotnet::MARKERS).chain(&crate::native::MARKERS).any(|m| cur.join(m).is_file()) || crate::jvm_dotnet::is_dotnet(cur) {
            return Some(crate::native::lift(crate::jvm_dotnet::lift(cur.to_path_buf(), home), home));
        }
        if cur.join(".git").exists() {
            return None;
        }
        d = cur.parent();
    }
    None
}

pub fn read(p: &Path) -> Option<String> {
    let meta = std::fs::metadata(p).ok()?;
    if !meta.is_file() || meta.len() > 512 * 1024 {
        return None;
    }
    std::fs::read_to_string(p).ok()
}

/// Los scripts más usados van primero; el resto en el orden del archivo.
fn rank(name: &str) -> usize {
    ["dev", "start", "serve", "run", "build", "test", "lint", "typecheck", "format", "fmt", "check"]
        .iter()
        .position(|n| *n == name)
        .unwrap_or(99)
}

fn sort_scripts(v: &mut [Script]) {
    // sort_by_key es estable: los empates quedan como venían.
    v.sort_by_key(|s| rank(&s.name));
}

/// npm, pnpm, yarn o bun según `packageManager` o el archivo de bloqueo
/// (que en un monorepo puede estar en una carpeta de arriba).
pub fn node_manager(root: &Path, package_manager: Option<&str>) -> String {
    if let Some(pm) = package_manager {
        let name = pm.split('@').next().unwrap_or_default();
        if ["npm", "pnpm", "yarn", "bun"].contains(&name) {
            return name.to_string();
        }
    }
    let mut d = Some(root);
    for _ in 0..4 {
        let Some(cur) = d else { break };
        for (file, pm) in [("bun.lockb", "bun"), ("bun.lock", "bun"), ("pnpm-lock.yaml", "pnpm"), ("yarn.lock", "yarn"), ("package-lock.json", "npm")] {
            if cur.join(file).is_file() {
                return pm.to_string();
            }
        }
        if cur.join(".git").exists() {
            break;
        }
        d = cur.parent();
    }
    "npm".to_string()
}

fn run_cmd(pm: &str, script: &str) -> String {
    match pm {
        "yarn" => format!("yarn {script}"),
        _ => format!("{pm} run {script}"),
    }
}

/// Scripts de package.json, versión de Node que pide (engines / volta) y nombre.
pub fn parse_package_json(text: &str, pm: &str) -> (Option<String>, Vec<Script>, Vec<Runtime>) {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(text) else { return (None, vec![], vec![]) };
    let mut scripts = vec![];
    if let Some(map) = v.get("scripts").and_then(|s| s.as_object()) {
        for (name, body) in map {
            let Some(body) = body.as_str() else { continue };
            // pre/post se corren solos con el script principal.
            if (name.starts_with("pre") || name.starts_with("post")) && map.contains_key(name.trim_start_matches("pre").trim_start_matches("post")) {
                continue;
            }
            scripts.push(Script { source: pm.to_string(), name: name.clone(), command: run_cmd(pm, name), detail: body.to_string() });
        }
    }
    let mut runtimes = vec![];
    if let Some(n) = v.pointer("/volta/node").and_then(|x| x.as_str()) {
        runtimes.push(Runtime { kind: "node".into(), version: n.into(), file: "package.json (volta)".into() });
    } else if let Some(n) = v.pointer("/engines/node").and_then(|x| x.as_str()) {
        runtimes.push(Runtime { kind: "node".into(), version: n.into(), file: "package.json (engines)".into() });
    }
    let name = v.get("name").and_then(|x| x.as_str()).map(String::from);
    (name, scripts, runtimes)
}

/// vitest o jest, si el proyecto los tiene como dependencia.
pub fn js_test_kind(package_json: &str) -> Option<String> {
    let v: serde_json::Value = serde_json::from_str(package_json).ok()?;
    let has = |dep: &str| ["devDependencies", "dependencies"].iter().any(|k| v.get(k).and_then(|d| d.get(dep)).is_some());
    if has("vitest") {
        Some("vitest".into())
    } else if has("jest") {
        Some("jest".into())
    } else {
        None
    }
}

/// Tareas de deno.json (sin comentarios: deno.jsonc solo si no los tiene).
pub fn parse_deno(text: &str) -> Vec<Script> {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(text) else { return vec![] };
    let Some(map) = v.get("tasks").and_then(|s| s.as_object()) else { return vec![] };
    map.iter()
        .map(|(name, body)| {
            let detail = body.as_str().map(String::from).or_else(|| body.get("command").and_then(|c| c.as_str()).map(String::from)).unwrap_or_default();
            Script { source: "deno".into(), name: name.clone(), command: format!("deno task {name}"), detail }
        })
        .collect()
}

/// Objetivos de un Makefile (sin los especiales, los de patrón ni variables).
pub fn parse_makefile(text: &str) -> Vec<Script> {
    let mut out: Vec<Script> = vec![];
    for line in text.lines() {
        if line.starts_with(['\t', ' ', '#', '.']) {
            continue;
        }
        let Some((left, right)) = line.split_once(':') else { continue };
        // "x := 1", "x ::= 1" y "x = a:b" son variables, no objetivos.
        if right.starts_with('=') || right.starts_with(":=") || left.contains('=') {
            continue;
        }
        for name in left.split_whitespace() {
            let ok = !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || "_-./".contains(c)) && !name.contains('/') && !name.ends_with(".o");
            if ok && !out.iter().any(|s| s.name == name) {
                let detail = right.split_once('#').map(|(_, c)| c.trim_start_matches('#').trim().to_string()).unwrap_or_default();
                out.push(Script { source: "make".into(), name: name.into(), command: format!("make {name}"), detail });
            }
        }
        if out.len() >= 40 {
            break;
        }
    }
    out
}

/// Recetas de un justfile (las privadas, con _, no se muestran).
pub fn parse_justfile(text: &str) -> Vec<Script> {
    let mut out = vec![];
    let mut doc = String::new();
    for line in text.lines() {
        if let Some(c) = line.strip_prefix('#') {
            doc = c.trim().to_string();
            continue;
        }
        if line.is_empty() || line.starts_with([' ', '\t', '[']) {
            if !line.starts_with('[') {
                doc.clear();
            }
            continue;
        }
        let first = line.split_whitespace().next().unwrap_or_default();
        if ["set", "alias", "export", "import", "mod"].contains(&first) || line.contains(":=") {
            doc.clear();
            continue;
        }
        let Some((head, _)) = line.split_once(':') else { continue };
        let mut words = head.trim_start_matches('@').split_whitespace();
        let Some(name) = words.next() else { continue };
        let params: Vec<&str> = words.collect();
        if name.starts_with('_') || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
            continue;
        }
        let detail = if params.is_empty() { std::mem::take(&mut doc) } else { format!("{} ({})", std::mem::take(&mut doc), params.join(" ")).trim().to_string() };
        out.push(Script { source: "just".into(), name: name.into(), command: format!("just {name}"), detail });
    }
    out
}

/// Pares clave = valor de una sección de un TOML sencillo (sin tablas en línea anidadas).
pub fn toml_section<'a>(text: &'a str, section: &str) -> Vec<(String, &'a str)> {
    let mut out = vec![];
    let mut inside = false;
    for line in text.lines() {
        let l = line.trim();
        if l.starts_with('[') {
            inside = l.trim_start_matches('[').trim_end_matches(']').trim() == section;
            continue;
        }
        if !inside || l.starts_with('#') {
            continue;
        }
        if let Some((k, v)) = l.split_once('=') {
            let k = k.trim().trim_matches('"').trim_matches('\'');
            if !k.is_empty() && !k.contains('.') {
                out.push((k.to_string(), v.trim()));
            }
        }
    }
    out
}

pub fn toml_str(v: &str) -> String {
    let v = v.trim();
    let v = v.split(" #").next().unwrap_or(v).trim();
    if let Some(inner) = v.strip_prefix('"').and_then(|x| x.split('"').next()) {
        return inner.to_string();
    }
    if let Some(inner) = v.strip_prefix('\'').and_then(|x| x.split('\'').next()) {
        return inner.to_string();
    }
    // { cmd = "…" } o { shell = "…" }: se muestra el comando.
    if v.starts_with('{') {
        for key in ["cmd", "shell", "call", "script"] {
            if let Some(rest) = v.split(&format!("{key} =")).nth(1).or_else(|| v.split(&format!("{key}=")).nth(1)) {
                return toml_str(rest.trim_end_matches('}'));
            }
        }
    }
    v.to_string()
}

/// Cómo correr un programa de Python del proyecto con su gestor.
fn py_run(pm: Option<&str>, cmd: &str) -> String {
    match pm {
        Some(pm @ ("uv" | "poetry" | "pdm" | "pipenv")) => format!("{pm} run {cmd}"),
        _ => cmd.to_string(),
    }
}

/// Lo que se puede correr en un proyecto de Python, a partir de pyproject.toml.
pub fn parse_pyproject(text: &str, pm: Option<&str>) -> (Option<String>, Vec<Script>, Vec<Runtime>) {
    let mut scripts = vec![];
    for section in ["project.scripts", "tool.poetry.scripts"] {
        for (k, v) in toml_section(text, section) {
            if !scripts.iter().any(|s: &Script| s.name == k) {
                scripts.push(Script { source: "python".into(), command: py_run(pm, &k), detail: toml_str(v), name: k });
            }
        }
    }
    for (k, v) in toml_section(text, "tool.pdm.scripts") {
        if !k.starts_with('_') {
            scripts.push(Script { source: "pdm".into(), command: format!("pdm run {k}"), detail: toml_str(v), name: k });
        }
    }
    for (k, v) in toml_section(text, "tool.poe.tasks") {
        if !k.starts_with('_') {
            scripts.push(Script { source: "poe".into(), command: py_run(pm, &format!("poe {k}")), detail: toml_str(v), name: k });
        }
    }
    for (k, v) in toml_section(text, "tool.hatch.envs.default.scripts") {
        scripts.push(Script { source: "hatch".into(), command: format!("hatch run {k}"), detail: toml_str(v), name: k });
    }
    let mut runtimes = vec![];
    if let Some((_, v)) = toml_section(text, "project").into_iter().find(|(k, _)| k == "requires-python") {
        runtimes.push(Runtime { kind: "python".into(), version: toml_str(v), file: "pyproject.toml".into() });
    }
    let name = toml_section(text, "project")
        .into_iter()
        .chain(toml_section(text, "tool.poetry"))
        .find(|(k, _)| k == "name")
        .map(|(_, v)| toml_str(v));
    (name, scripts, runtimes)
}

/// Versión de Python de un entorno virtual (pyvenv.cfg: "version = 3.12.1"
/// o, con uv, "version_info = 3.12.1").
pub fn venv_version(cfg: &str) -> Option<String> {
    cfg.lines().find_map(|l| {
        let (k, v) = l.split_once('=')?;
        let k = k.trim();
        if k == "version" || k == "version_info" {
            let v = v.trim();
            let parts: Vec<&str> = v.split('.').take(3).collect();
            Some(parts.join("."))
        } else {
            None
        }
    })
}

/// Versiones en .tool-versions (asdf / mise).
fn parse_tool_versions(text: &str) -> Vec<Runtime> {
    text.lines()
        .filter_map(|l| {
            let mut w = l.split_whitespace();
            let tool = w.next()?;
            let ver = w.next()?;
            let kind = match tool {
                "nodejs" | "node" => "node",
                "python" => "python",
                "golang" | "go" => "go",
                "rust" => "rust",
                "php" => "php",
                "ruby" => "ruby",
                "java" => "java",
                "dotnet" | "dotnet-core" => "dotnet",
                _ => return None,
            };
            Some(Runtime { kind: kind.into(), version: ver.into(), file: ".tool-versions".into() })
        })
        .collect()
}

pub fn scan(dir: &Path, home: Option<&Path>) -> Option<ProjectInfo> {
    let root = find_root(dir, home)?;
    let file = |n: &str| read(&root.join(n));
    let mut scripts = vec![];
    let mut runtimes = vec![];
    let mut name = None;
    let mut node_pm = None;
    let mut test_kind: Option<String> = None;

    // Versiones pedidas en archivos sueltos (tienen prioridad sobre package.json).
    for (f, kind) in [(".nvmrc", "node"), (".node-version", "node"), (".python-version", "python")] {
        if let Some(v) = file(f).and_then(|t| t.lines().map(str::trim).find(|l| !l.is_empty() && !l.starts_with('#')).map(String::from)) {
            if !runtimes.iter().any(|r: &Runtime| r.kind == kind) {
                runtimes.push(Runtime { kind: kind.into(), version: v, file: f.into() });
            }
        }
    }
    if let Some(t) = file(".tool-versions") {
        for r in parse_tool_versions(&t) {
            if !runtimes.iter().any(|x| x.kind == r.kind) {
                runtimes.push(r);
            }
        }
    }

    if let Some(t) = file("package.json") {
        let pm_field = serde_json::from_str::<serde_json::Value>(&t).ok().and_then(|v| v.get("packageManager").and_then(|x| x.as_str()).map(String::from));
        let pm = node_manager(&root, pm_field.as_deref());
        let (n, mut s, r) = parse_package_json(&t, &pm);
        sort_scripts(&mut s);
        scripts.extend(s);
        for x in r {
            if !runtimes.iter().any(|y| y.kind == x.kind) {
                runtimes.push(x);
            }
        }
        name = n;
        node_pm = Some(pm);
        test_kind = js_test_kind(&t);
    }
    if let Some(t) = file("deno.json").or_else(|| file("deno.jsonc")) {
        let mut s = parse_deno(&t);
        sort_scripts(&mut s);
        scripts.extend(s);
        node_pm.get_or_insert_with(|| "deno".into());
    }

    let python_pm = if root.join("uv.lock").is_file() {
        Some("uv")
    } else if root.join("poetry.lock").is_file() {
        Some("poetry")
    } else if root.join("pdm.lock").is_file() {
        Some("pdm")
    } else if root.join("Pipfile").is_file() {
        Some("pipenv")
    } else {
        None
    };
    let mut python_pm = python_pm.map(String::from);
    let mut py_project = false;
    if let Some(t) = file("pyproject.toml") {
        py_project = true;
        if python_pm.is_none() && t.contains("[tool.poetry]") {
            python_pm = Some("poetry".into());
        }
        if python_pm.is_none() && t.contains("[tool.uv]") {
            python_pm = Some("uv".into());
        }
        let (n, s, r) = parse_pyproject(&t, python_pm.as_deref());
        scripts.extend(s);
        for x in r {
            if !runtimes.iter().any(|y| y.kind == x.kind) {
                runtimes.push(x);
            }
        }
        if name.is_none() {
            name = n;
        }
    }
    let pm = python_pm.as_deref();
    if root.join("manage.py").is_file() {
        py_project = true;
        for (n, a) in [("runserver", "runserver"), ("migrate", "migrate"), ("shell", "shell")] {
            scripts.push(Script { source: "django".into(), name: n.into(), command: py_run(pm, &format!("python manage.py {a}")), detail: format!("manage.py {a}") });
        }
    }
    py_project |= ["requirements.txt", "setup.py", "Pipfile"].iter().any(|f| root.join(f).is_file());
    if py_project {
        let pytest = ["pytest.ini", "conftest.py"].iter().any(|f| root.join(f).is_file())
            || root.join("tests").is_dir()
            || file("pyproject.toml").is_some_and(|t| t.contains("[tool.pytest"));
        if pytest && !scripts.iter().any(|s| s.name == "test" || s.name == "pytest") {
            scripts.push(Script { source: "python".into(), name: "pytest".into(), command: py_run(pm, "pytest"), detail: "pytest".into() });
        }
        let has_pytest = pytest || ["requirements.txt", "requirements-dev.txt", "pyproject.toml"].iter().any(|f| file(f).is_some_and(|t| t.contains("pytest")));
        if test_kind.is_none() && has_pytest {
            test_kind = Some("pytest".into());
        }
    }

    let more = crate::langs::scan(&root);
    scripts.extend(more.scripts);
    for x in more.runtimes {
        if !runtimes.iter().any(|y| y.kind == x.kind) {
            runtimes.push(x);
        }
    }
    let name = name.or(more.name);
    let test_kind = test_kind.or(more.test_kind);

    for f in ["justfile", "Justfile", ".justfile"] {
        if let Some(t) = file(f) {
            scripts.extend(parse_justfile(&t));
            break;
        }
    }
    for f in ["Makefile", "makefile", "GNUmakefile"] {
        if let Some(t) = file(f) {
            scripts.extend(parse_makefile(&t));
            break;
        }
    }
    scripts.truncate(80);

    let (mut venv, mut venv_python) = (None, None);
    for v in [".venv", "venv", "env"] {
        if let Some(cfg) = read(&root.join(v).join("pyvenv.cfg")) {
            venv = Some(v.to_string());
            venv_python = venv_version(&cfg);
            break;
        }
    }

    let name = name.unwrap_or_else(|| root.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default());
    Some(ProjectInfo { root: root.to_string_lossy().into_owned(), name, node_pm, python_pm, venv, venv_python, scripts, runtimes, test_kind, langs: more.langs, go_module: more.go_module, cargo_root: more.cargo_root, build: more.build, cmake_dir: more.cmake_dir })
}

/// Lo que hay para programar en la carpeta (o en la del proyecto que la contiene).
#[tauri::command(async)]
pub fn project_scan(dir: String) -> Option<ProjectInfo> {
    scan(Path::new(&dir), home().as_deref())
}

/// Cuáles de estas rutas existen y son archivos (para los enlaces de errores).
#[tauri::command(async)]
pub fn files_exist(paths: Vec<String>) -> Vec<bool> {
    paths.iter().take(200).map(|p| Path::new(p).is_file()).collect()
}

/// Ruta para el resultado de una corrida de pruebas (en la carpeta temporal);
/// se borra el resultado anterior.
#[tauri::command(async)]
pub fn temp_result_path(name: String) -> Result<String, String> {
    let safe: String = name.chars().filter(|c| c.is_ascii_alphanumeric() || "-_.".contains(*c)).take(60).collect();
    let dir = std::env::temp_dir().join("terminal-morph");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let p = dir.join(if safe.is_empty() { "resultado".into() } else { safe });
    // dotnet deja una carpeta con un archivo por proyecto.
    let _ = if p.is_dir() { std::fs::remove_dir_all(&p) } else { std::fs::remove_file(&p) };
    Ok(p.to_string_lossy().into_owned())
}

/// Texto que dejó una corrida de pruebas. PowerShell 5 guarda con `tee` en
/// UTF-16, así que se convierte; lo que no sea UTF-8 válido no estorba.
pub fn decode_result(bytes: &[u8]) -> String {
    let utf16 = |f: fn([u8; 2]) -> u16| String::from_utf16_lossy(&bytes[2..].chunks_exact(2).map(|c| f([c[0], c[1]])).collect::<Vec<_>>());
    match bytes {
        [0xff, 0xfe, ..] => utf16(u16::from_le_bytes),
        [0xfe, 0xff, ..] => utf16(u16::from_be_bytes),
        _ => String::from_utf8_lossy(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes)).into_owned(),
    }
}

/// Lee el resultado de las pruebas (solo de la carpeta temporal de la app).
#[tauri::command(async)]
pub fn read_test_result(path: String) -> Result<String, String> {
    let p = Path::new(&path);
    if p.parent() != Some(std::env::temp_dir().join("terminal-morph").as_path()) {
        return Err("no es un resultado de pruebas".into());
    }
    let len = std::fs::metadata(p).map_err(|e| e.to_string())?.len();
    if len > 32 * 1024 * 1024 {
        return Err("el resultado pesa más de 32 MB".into());
    }
    Ok(decode_result(&std::fs::read(p).map_err(|e| e.to_string())?))
}

// ---------- Formatear al guardar ----------

/// Cómo formatear un archivo.
#[derive(Debug)]
pub struct Formatter {
    pub prog: PathBuf,
    /// `{file}` se cambia por la copia temporal cuando `in_place`.
    pub args: Vec<String>,
    /// El programa cambia el archivo en el disco en vez de usar stdin/stdout
    /// (se le da una copia, para no tocar el tuyo).
    pub in_place: bool,
    /// Códigos de salida que cuentan como éxito.
    pub ok: Vec<i32>,
}

impl Formatter {
    pub fn stdin(prog: PathBuf, args: Vec<String>) -> Self {
        Formatter { prog, args, in_place: false, ok: vec![0] }
    }
    pub fn in_place(prog: PathBuf, args: Vec<String>) -> Self {
        Formatter { in_place: true, ..Self::stdin(prog, args) }
    }
}

/// PATH de tu shell de login (las apps abiertas desde el Finder no lo heredan:
/// sin esto no se encuentran node, ruff ni black). Se calcula una vez.
pub fn user_path() -> Option<std::ffi::OsString> {
    static CACHE: std::sync::OnceLock<Option<std::ffi::OsString>> = std::sync::OnceLock::new();
    CACHE
        .get_or_init(|| {
            if cfg!(windows) {
                return std::env::var_os("PATH");
            }
            let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
            let mut child = crate::proc::quiet(&shell)
                .args(["-ilc", "printf '__MORPH_PATH__%s__MORPH_PATH__' \"$PATH\""])
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::null())
                .spawn()
                .ok()?;
            let start = std::time::Instant::now();
            loop {
                match child.try_wait() {
                    Ok(Some(_)) => break,
                    Ok(None) if start.elapsed() < std::time::Duration::from_secs(4) => std::thread::sleep(std::time::Duration::from_millis(30)),
                    _ => {
                        let _ = child.kill();
                        return std::env::var_os("PATH");
                    }
                }
            }
            let out = child.wait_with_output().ok()?;
            let text = String::from_utf8_lossy(&out.stdout);
            let p = text.split("__MORPH_PATH__").nth(1).filter(|p| !p.is_empty());
            p.map(std::ffi::OsString::from).or_else(|| std::env::var_os("PATH"))
        })
        .clone()
}

/// Busca un programa en una lista de carpetas (con .exe/.cmd/.bat en Windows).
pub fn find_in(dirs: &[PathBuf], exe: &str) -> Option<PathBuf> {
    let names: Vec<String> = if cfg!(windows) { vec![format!("{exe}.exe"), format!("{exe}.cmd"), format!("{exe}.bat"), exe.into()] } else { vec![exe.into()] };
    dirs.iter().flat_map(|d| names.iter().map(move |n| d.join(n))).find(|p| p.is_file())
}

/// node_modules/.bin del proyecto (o de una carpeta de arriba, en monorepos).
fn node_bins(root: &Path) -> Vec<PathBuf> {
    root.ancestors().take(4).map(|d| d.join("node_modules").join(".bin")).filter(|d| d.is_dir()).collect()
}

fn venv_bins(root: &Path) -> Vec<PathBuf> {
    [".venv", "venv"]
        .iter()
        .flat_map(|v| [root.join(v).join("bin"), root.join(v).join("Scripts")])
        .filter(|d| d.is_dir())
        .collect()
}

/// Qué formateador usar para un archivo. Solo si el
/// proyecto lo tiene configurado e instalado; si no, se guarda tal cual.
pub fn pick_formatter(file: &Path, root: &Path, path_dirs: &[PathBuf]) -> Option<Formatter> {
    let ext = file.extension()?.to_str()?.to_ascii_lowercase();
    let f = file.to_string_lossy().into_owned();
    let web = ["js", "jsx", "ts", "tsx", "mjs", "cjs", "mts", "cts", "json", "jsonc", "css", "scss", "less", "html", "vue", "svelte", "astro", "md", "mdx", "yaml", "yml", "graphql"];
    if web.contains(&ext.as_str()) {
        let bins = node_bins(root);
        let biome_cfg = root.ancestors().take(4).any(|d| d.join("biome.json").is_file() || d.join("biome.jsonc").is_file());
        if biome_cfg {
            if let Some(b) = find_in(&bins, "biome") {
                return Some(Formatter::stdin(b, vec!["format".into(), format!("--stdin-file-path={f}")]));
            }
        }
        if let Some(p) = find_in(&bins, "prettier") {
            return Some(Formatter::stdin(p, vec!["--stdin-filepath".into(), f]));
        }
        return None;
    }
    if ext == "py" || ext == "pyi" {
        let pyproject = read(&root.join("pyproject.toml")).unwrap_or_default();
        let mut dirs = venv_bins(root);
        dirs.extend_from_slice(path_dirs);
        let ruff_cfg = pyproject.contains("[tool.ruff") || root.join("ruff.toml").is_file() || root.join(".ruff.toml").is_file();
        if ruff_cfg {
            if let Some(r) = find_in(&dirs, "ruff") {
                return Some(Formatter::stdin(r, vec!["format".into(), "--stdin-filename".into(), f, "-".into()]));
            }
        }
        if pyproject.contains("[tool.black") {
            if let Some(b) = find_in(&dirs, "black") {
                return Some(Formatter::stdin(b, vec!["-q".into(), "--stdin-filename".into(), f, "-".into()]));
            }
        }
        return None;
    }
    crate::langs::pick_formatter(file, &ext, root, path_dirs)
}

/// Copia temporal de un archivo; se borra al terminar.
struct TempCopy {
    dir: PathBuf,
    file: PathBuf,
}

impl TempCopy {
    fn new(original: &Path, text: &str) -> Result<Self, String> {
        static N: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let dir = std::env::temp_dir().join("terminal-morph").join(format!("fmt-{}-{n}", std::process::id()));
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let copy = TempCopy { file: dir.join(original.file_name().ok_or("ruta sin archivo")?), dir };
        std::fs::write(&copy.file, text).map_err(|e| e.to_string())?;
        Ok(copy)
    }
}

impl Drop for TempCopy {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// Formatea el texto de un archivo con el formateador del proyecto.
/// `Ok(None)` = el proyecto no tiene formateador para ese tipo de archivo.
#[tauri::command(async)]
pub fn format_text(path: String, text: String) -> Result<Option<String>, String> {
    use std::io::Write;
    let file = Path::new(&path);
    let dir = file.parent().ok_or("ruta sin carpeta")?;
    let root = find_root(dir, home().as_deref()).unwrap_or_else(|| dir.to_path_buf());
    let path_var = user_path();
    let path_dirs: Vec<PathBuf> = path_var.as_ref().map(|p| std::env::split_paths(p).collect()).unwrap_or_default();
    let Some(Formatter { prog, mut args, in_place, ok }) = pick_formatter(file, &root, &path_dirs) else { return Ok(None) };
    // Copia con el mismo nombre en una carpeta propia: hay reglas que miran el nombre.
    let copy = if in_place { Some(TempCopy::new(file, &text)?) } else { None };
    if let Some(c) = &copy {
        for a in args.iter_mut().filter(|a| *a == "{file}") {
            *a = c.file.to_string_lossy().into_owned();
        }
    }
    let mut cmd = crate::proc::quiet(&prog);
    cmd.args(&args).current_dir(&root).stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());
    if let Some(p) = &path_var {
        cmd.env("PATH", p);
    }
    let mut child = cmd.spawn().map_err(|e| format!("no se pudo correr {}: {e}", prog.display()))?;
    let mut stdin = child.stdin.take().ok_or("sin stdin")?;
    let input = if in_place { String::new() } else { text.clone() };
    let writer = std::thread::spawn(move || {
        let _ = stdin.write_all(input.as_bytes());
    });
    let start = std::time::Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if start.elapsed() < std::time::Duration::from_secs(15) => std::thread::sleep(std::time::Duration::from_millis(20)),
            _ => {
                let _ = child.kill();
                return Err("el formateador tardó demasiado".into());
            }
        }
    }
    let _ = writer.join();
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    // En PHP el programa es php y el formateador, su primer argumento.
    let tool = if in_place && prog.file_stem().is_some_and(|n| n == "php") { args.first().map(PathBuf::from) } else { None }.unwrap_or(prog);
    let name = tool.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    if !out.status.code().is_some_and(|c| ok.contains(&c)) {
        let err = String::from_utf8_lossy(if out.stderr.trim_ascii().is_empty() { &out.stdout } else { &out.stderr });
        let first = err.lines().find(|l| !l.trim().is_empty() && !l.starts_with("Picked up ")).unwrap_or("error").trim();
        return Err(format!("{name}: {}", first.chars().take(200).collect::<String>()));
    }
    if let Some(c) = &copy {
        return std::fs::read_to_string(&c.file).map(Some).map_err(|e| e.to_string());
    }
    let formatted = String::from_utf8(out.stdout).map_err(|_| "salida no es UTF-8".to_string())?;
    // Un formateador que no devuelve nada para un archivo con texto falló en silencio.
    if formatted.trim().is_empty() && !text.trim().is_empty() {
        return Ok(None);
    }
    Ok(Some(formatted))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("morph-dev-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn lee_package_json() {
        let pkg = r#"{"name":"tienda","scripts":{"lint":"eslint .","predev":"x","dev":"vite","build":"tsc && vite build","postbuild":"y","prepare":"husky"},"engines":{"node":">=20"}}"#;
        let (name, mut s, r) = parse_package_json(pkg, "pnpm");
        sort_scripts(&mut s);
        assert_eq!(name.as_deref(), Some("tienda"));
        let names: Vec<&str> = s.iter().map(|x| x.name.as_str()).collect();
        assert_eq!(names, ["dev", "build", "lint", "prepare"]);
        assert_eq!(s[0].command, "pnpm run dev");
        assert_eq!(s[1].detail, "tsc && vite build");
        assert_eq!(r, vec![Runtime { kind: "node".into(), version: ">=20".into(), file: "package.json (engines)".into() }]);
        let (_, s, _) = parse_package_json(pkg, "yarn");
        assert!(s.iter().any(|x| x.command == "yarn dev"));
    }

    #[test]
    fn lee_makefile_y_justfile() {
        let mk = ".PHONY: build test\nCC := gcc\nX = a:b\nbuild: deps ## Compila todo\n\tgo build\ntest:\n\tgo test\n%.o: %.c\n\tcc\nsrc/x.o: y\ninstall clean:\n";
        let names: Vec<String> = parse_makefile(mk).into_iter().map(|s| s.name).collect();
        assert_eq!(names, ["build", "test", "install", "clean"]);
        assert_eq!(parse_makefile(mk)[0].detail, "Compila todo");

        let just = "set dotenv-load\nversion := \"1\"\n\n# Levanta el servidor\ndev:\n  npm run dev\n\n_privada:\n  echo\n\n[group('ci')]\ntest filtro='':\n  pytest {{filtro}}\nalias t := test\n";
        let s = parse_justfile(just);
        let names: Vec<&str> = s.iter().map(|x| x.name.as_str()).collect();
        assert_eq!(names, ["dev", "test"]);
        assert_eq!(s[0].detail, "Levanta el servidor");
        assert_eq!(s[0].command, "just dev");
    }

    #[test]
    fn lee_pyproject() {
        let py = "[project]\nname = \"api\"\nrequires-python = \">=3.11\"\n\n[project.scripts]\napi = \"api.main:run\"\n\n[tool.poe.tasks]\nlint = \"ruff check .\"\nserve = { cmd = \"uvicorn api:app --reload\" }\n";
        let (name, s, r) = parse_pyproject(py, Some("uv"));
        assert_eq!(name.as_deref(), Some("api"));
        assert_eq!(s[0].command, "uv run api");
        assert_eq!(s[1].command, "uv run poe lint");
        assert_eq!(s[2].detail, "uvicorn api:app --reload");
        assert_eq!(r[0].version, ">=3.11");
    }

    #[test]
    fn version_de_venv() {
        assert_eq!(venv_version("home = /usr/bin\nversion = 3.12.1\n").as_deref(), Some("3.12.1"));
        assert_eq!(venv_version("implementation = CPython\nversion_info = 3.11.9.final.0\n").as_deref(), Some("3.11.9"));
    }

    #[test]
    fn encuentra_el_proyecto() {
        let d = tmp("raiz");
        std::fs::write(d.join("package.json"), r#"{"scripts":{"dev":"vite"}}"#).unwrap();
        std::fs::write(d.join("pnpm-lock.yaml"), "").unwrap();
        std::fs::write(d.join(".nvmrc"), "22\n").unwrap();
        std::fs::create_dir_all(d.join(".venv")).unwrap();
        std::fs::write(d.join(".venv/pyvenv.cfg"), "version = 3.12.4\n").unwrap();
        std::fs::create_dir_all(d.join("src/deep")).unwrap();
        let p = scan(&d.join("src/deep"), None).unwrap();
        assert_eq!(p.root, d.to_string_lossy());
        assert_eq!(p.node_pm.as_deref(), Some("pnpm"));
        assert_eq!(p.scripts[0].command, "pnpm run dev");
        assert_eq!(p.runtimes[0], Runtime { kind: "node".into(), version: "22".into(), file: ".nvmrc".into() });
        assert_eq!(p.venv.as_deref(), Some(".venv"));
        assert_eq!(p.venv_python.as_deref(), Some("3.12.4"));
        // La carpeta personal no cuenta como proyecto.
        assert!(scan(&d, Some(&d)).is_none());
        std::fs::remove_dir_all(d).ok();
    }

    #[test]
    fn elige_formateador() {
        let d = tmp("fmt");
        let bin = d.join("node_modules/.bin");
        std::fs::create_dir_all(&bin).unwrap();
        let exe = |n: &str| if cfg!(windows) { format!("{n}.cmd") } else { n.to_string() };
        std::fs::write(bin.join(exe("prettier")), "").unwrap();
        let Formatter { prog: p, args, .. } = pick_formatter(&d.join("src/a.ts"), &d, &[]).unwrap();
        assert!(p.ends_with(exe("prettier")));
        assert_eq!(args[0], "--stdin-filepath");
        // Con biome.json y biome instalado gana Biome.
        std::fs::write(d.join("biome.json"), "{}").unwrap();
        std::fs::write(bin.join(exe("biome")), "").unwrap();
        assert!(pick_formatter(&d.join("a.ts"), &d, &[]).unwrap().prog.ends_with(exe("biome")));
        // Python sin configuración de ruff/black: nada.
        assert!(pick_formatter(&d.join("a.py"), &d, &[]).is_none());
        std::fs::write(d.join("pyproject.toml"), "[tool.ruff]\nline-length = 100\n").unwrap();
        let vb = d.join(if cfg!(windows) { ".venv/Scripts" } else { ".venv/bin" });
        std::fs::create_dir_all(&vb).unwrap();
        std::fs::write(vb.join(if cfg!(windows) { "ruff.exe" } else { "ruff" }), "").unwrap();
        let Formatter { args, .. } = pick_formatter(&d.join("a.py"), &d, &[]).unwrap();
        assert_eq!(args[0], "format");
        assert!(pick_formatter(&d.join("a.sql"), &d, &[]).is_none());
        std::fs::remove_dir_all(d).ok();
    }

    #[test]
    fn lee_resultados_de_powershell() {
        let utf16: Vec<u8> = [0xff, 0xfe].into_iter().chain("ñ ok".encode_utf16().flat_map(u16::to_le_bytes)).collect();
        assert_eq!(decode_result(&utf16), "ñ ok");
        assert_eq!(decode_result("ñ ok".as_bytes()), "ñ ok");
        assert!(read_test_result("/etc/hosts".into()).is_err());
    }

    #[test]
    fn detecta_pruebas() {
        assert_eq!(js_test_kind(r#"{"devDependencies":{"vitest":"^3"}}"#).as_deref(), Some("vitest"));
        assert_eq!(js_test_kind(r#"{"devDependencies":{"jest":"^29"}}"#).as_deref(), Some("jest"));
        assert_eq!(js_test_kind(r#"{"dependencies":{"react":"^19"}}"#), None);
    }

    #[test]
    fn proyecto_de_django() {
        let d = tmp("django");
        std::fs::write(d.join("manage.py"), "").unwrap();
        std::fs::write(d.join("requirements.txt"), "django\n").unwrap();
        std::fs::create_dir_all(d.join("tests")).unwrap();
        let p = scan(&d, None).unwrap();
        let cmds: Vec<&str> = p.scripts.iter().map(|s| s.command.as_str()).collect();
        assert!(cmds.contains(&"python manage.py runserver"));
        assert!(cmds.contains(&"pytest"));
        assert_eq!(p.test_kind.as_deref(), Some("pytest"));
        std::fs::remove_dir_all(d).ok();
    }
}
