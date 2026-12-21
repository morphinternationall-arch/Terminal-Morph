//! Herramientas para programar: los scripts del proyecto (npm, pnpm, yarn,
//! bun, deno, make, just y Python) y las versiones de Node y Python que pide,
//! leídos de sus archivos sin ejecutar nada.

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
    /// "node" o "python".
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

fn home() -> Option<PathBuf> {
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
        if MARKERS.iter().any(|m| cur.join(m).is_file()) {
            return Some(cur.to_path_buf());
        }
        if cur.join(".git").exists() {
            return None;
        }
        d = cur.parent();
    }
    None
}

fn read(p: &Path) -> Option<String> {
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
fn toml_section<'a>(text: &'a str, section: &str) -> Vec<(String, &'a str)> {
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

fn toml_str(v: &str) -> String {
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
    }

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
    Some(ProjectInfo { root: root.to_string_lossy().into_owned(), name, node_pm, python_pm, venv, venv_python, scripts, runtimes })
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
    fn proyecto_de_django() {
        let d = tmp("django");
        std::fs::write(d.join("manage.py"), "").unwrap();
        std::fs::write(d.join("requirements.txt"), "django\n").unwrap();
        std::fs::create_dir_all(d.join("tests")).unwrap();
        let p = scan(&d, None).unwrap();
        let cmds: Vec<&str> = p.scripts.iter().map(|s| s.command.as_str()).collect();
        assert!(cmds.contains(&"python manage.py runserver"));
        assert!(cmds.contains(&"pytest"));
        std::fs::remove_dir_all(d).ok();
    }
}
