//! Otros lenguajes para la sección "Proyecto": Go, Rust, PHP y Ruby.
//! Como en `devtools`, se leen los archivos del proyecto sin ejecutar nada.

use crate::devtools::{find_in, read, toml_section, toml_str, Formatter, Runtime, Script};
use std::path::{Path, PathBuf};

/// Archivos que marcan la carpeta de un proyecto de estos lenguajes.
pub const MARKERS: [&str; 6] = ["go.mod", "go.work", "Cargo.toml", "composer.json", "Gemfile", "Rakefile"];

/// Lo que se encontró en la carpeta, para sumarlo a `ProjectInfo`.
#[derive(Default, Debug)]
pub struct Found {
    pub langs: Vec<String>,
    pub name: Option<String>,
    pub scripts: Vec<Script>,
    pub runtimes: Vec<Runtime>,
    pub test_kind: Option<String>,
    /// Ruta del módulo de Go (go.mod), para ubicar los archivos de cada paquete.
    pub go_module: Option<String>,
    /// Workspace de Cargo que contiene al paquete: ahí empiezan las rutas de sus errores.
    pub cargo_root: Option<String>,
    /// Cómo se llama a Maven o Gradle en el proyecto (./gradlew, mvn…).
    pub build: Option<String>,
    /// Carpeta donde compila CMake.
    pub cmake_dir: Option<String>,
}

impl Found {
    pub fn lang(&mut self, l: &str) {
        self.langs.push(l.into());
    }
    pub fn script(&mut self, source: &str, name: &str, command: impl Into<String>, detail: impl Into<String>) {
        self.scripts.push(Script { source: source.into(), name: name.into(), command: command.into(), detail: detail.into() });
    }
    pub fn runtime(&mut self, kind: &str, version: String, file: &str) {
        if !version.is_empty() && !self.runtimes.iter().any(|r| r.kind == kind) {
            self.runtimes.push(Runtime { kind: kind.into(), version, file: file.into() });
        }
    }
    pub fn tests(&mut self, kind: &str) {
        self.test_kind.get_or_insert_with(|| kind.into());
    }
    pub fn named(&mut self, name: Option<String>) {
        if self.name.is_none() {
            self.name = name.filter(|n| !n.is_empty());
        }
    }
}

pub fn scan(root: &Path) -> Found {
    let mut f = Found::default();
    go(root, &mut f);
    rust(root, &mut f);
    php(root, &mut f);
    ruby(root, &mut f);
    crate::jvm_dotnet::scan(root, &mut f);
    crate::native::scan(root, &mut f);
    if !f.langs.is_empty() {
        crate::native::xcode(root, &mut f);
    }
    f
}

/// Archivos y carpetas de `dir`, en orden (con un tope).
pub fn entries(dir: &Path) -> Vec<PathBuf> {
    let Ok(rd) = std::fs::read_dir(dir) else { return vec![] };
    let mut v: Vec<PathBuf> = rd.flatten().take(400).map(|e| e.path()).collect();
    v.sort();
    v
}

pub fn base(p: &Path) -> String {
    p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

/// Primera línea con contenido (para .ruby-version y parecidos).
fn first_line(text: &str) -> String {
    text.lines().map(str::trim).find(|l| !l.is_empty() && !l.starts_with('#')).unwrap_or_default().to_string()
}

/// Nombre que se puede escribir en la terminal sin comillas.
pub fn plain(name: &str) -> bool {
    !name.is_empty() && !name.starts_with('-') && name.chars().all(|c| c.is_ascii_alphanumeric() || "_-.:".contains(c))
}

// ---------- Go ----------

/// (módulo, versión) de go.mod.
pub fn parse_go_mod(text: &str) -> (Option<String>, Option<String>) {
    let mut module = None;
    let mut version = None;
    for l in text.lines() {
        let mut w = l.split_whitespace();
        match (w.next(), w.next()) {
            (Some("module"), Some(m)) if module.is_none() => module = Some(m.trim_matches('"').to_string()),
            (Some("go"), Some(v)) if version.is_none() => version = Some(v.to_string()),
            _ => {}
        }
    }
    (module, version)
}

/// ¿La carpeta tiene un programa (`package main`)?
fn go_main(dir: &Path) -> bool {
    entries(dir).iter().filter(|p| p.extension().is_some_and(|e| e == "go") && !base(p).ends_with("_test.go")).take(30).any(|p| {
        read(p).is_some_and(|t| t.lines().any(|l| l.split_whitespace().take(2).eq(["package", "main"])))
    })
}

fn go(root: &Path, f: &mut Found) {
    let text = read(&root.join("go.mod"));
    let work = read(&root.join("go.work"));
    if text.is_none() && work.is_none() {
        return;
    }
    f.lang("go");
    let file = if text.is_some() { "go.mod" } else { "go.work" };
    let (module, version) = parse_go_mod(text.as_deref().or(work.as_deref()).unwrap_or_default());
    f.runtime("go", version.unwrap_or_default(), file);
    if text.is_none() {
        return; // En un go.work sin módulo propio, "./..." no abarca los módulos.
    }
    f.named(module.as_deref().map(|m| {
        let mut parts = m.rsplit('/');
        let last = parts.next().unwrap_or(m);
        // example.com/tienda/v2 → tienda
        let is_ver = last.strip_prefix('v').is_some_and(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()));
        (if is_ver { parts.next().unwrap_or(last) } else { last }).to_string()
    }));
    f.go_module = module;
    if go_main(root) {
        f.script("go", "run", "go run .", "go run .");
    }
    for d in entries(&root.join("cmd")).into_iter().filter(|d| d.is_dir()).take(12) {
        let n = base(&d);
        if plain(&n) && go_main(&d) {
            f.script("go", &n, format!("go run ./cmd/{n}"), format!("go run ./cmd/{n}"));
        }
    }
    for (n, c) in [("build", "go build ./..."), ("test", "go test ./..."), ("vet", "go vet ./..."), ("tidy", "go mod tidy")] {
        f.script("go", n, c, c);
    }
    f.tests("go");
}

// ---------- Rust ----------

/// Programas del paquete: src/main.rs, src/bin/* y los [[bin]] de Cargo.toml.
fn cargo_bins(root: &Path, toml: &str, package: &str) -> Vec<String> {
    let mut bins: Vec<String> = toml_section(toml, "bin").into_iter().filter(|(k, _)| k == "name").map(|(_, v)| toml_str(v)).collect();
    let declared_main = toml_section(toml, "bin").iter().any(|(k, v)| k == "path" && toml_str(v) == "src/main.rs");
    if root.join("src/main.rs").is_file() && !declared_main {
        bins.insert(0, package.to_string());
    }
    for p in entries(&root.join("src/bin")) {
        if p.extension().is_some_and(|e| e == "rs") {
            bins.push(p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default());
        } else if p.join("main.rs").is_file() {
            bins.push(base(&p));
        }
    }
    let mut seen = vec![];
    bins.retain(|b| plain(b) && !seen.contains(b) && { seen.push(b.clone()); true });
    bins
}

/// Carpeta de arriba cuyo Cargo.toml tiene [workspace] (o la misma).
fn cargo_workspace(root: &Path) -> Option<PathBuf> {
    root.ancestors().take(6).find(|d| read(&d.join("Cargo.toml")).is_some_and(|t| t.lines().any(|l| l.trim().starts_with("[workspace")))).map(Path::to_path_buf)
}

fn cargo_field(root: &Path, key: &str) -> Option<String> {
    let own = read(&root.join("Cargo.toml"))?;
    let find = |t: &str, s: &str| toml_section(t, s).into_iter().find(|(k, _)| k == key).map(|(_, v)| toml_str(v));
    find(&own, "package").filter(|v| !v.starts_with('{')).or_else(|| find(&read(&cargo_workspace(root)?.join("Cargo.toml"))?, "workspace.package"))
}

fn rust(root: &Path, f: &mut Found) {
    let Some(text) = read(&root.join("Cargo.toml")) else { return };
    f.lang("rust");
    let package = toml_section(&text, "package").into_iter().find(|(k, _)| k == "name").map(|(_, v)| toml_str(v));
    let toolchain = read(&root.join("rust-toolchain.toml")).or_else(|| read(&root.join("rust-toolchain")));
    if let Some(t) = toolchain {
        let v = toml_section(&t, "toolchain").into_iter().find(|(k, _)| k == "channel").map(|(_, v)| toml_str(v)).unwrap_or_else(|| if t.contains('[') { String::new() } else { first_line(&t) });
        f.runtime("rust", v, "rust-toolchain");
    }
    f.runtime("rust", cargo_field(root, "rust-version").unwrap_or_default(), "Cargo.toml");
    if let Some(p) = &package {
        let bins = cargo_bins(root, &text, p);
        if bins.len() == 1 {
            f.script("cargo", "run", "cargo run", "cargo run");
        } else {
            for b in bins.iter().take(12) {
                f.script("cargo", b, format!("cargo run --bin {b}"), format!("cargo run --bin {b}"));
            }
        }
    }
    f.named(package);
    for (n, c) in [("build", "cargo build"), ("test", "cargo test"), ("check", "cargo check"), ("clippy", "cargo clippy"), ("fmt", "cargo fmt")] {
        f.script("cargo", n, c, c);
    }
    f.cargo_root = cargo_workspace(root).map(|p| p.to_string_lossy().into_owned());
    f.tests("cargo");
}

// ---------- PHP ----------

fn php(root: &Path, f: &mut Found) {
    let Some(text) = read(&root.join("composer.json")) else { return };
    let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) else { return };
    f.lang("php");
    f.named(v.get("name").and_then(|n| n.as_str()).and_then(|n| n.rsplit('/').next()).map(String::from));
    f.runtime("php", read(&root.join(".php-version")).map(|t| first_line(&t)).unwrap_or_default(), ".php-version");
    f.runtime("php", v.pointer("/require/php").and_then(|x| x.as_str()).unwrap_or_default().to_string(), "composer.json");
    if let Some(map) = v.get("scripts").and_then(|s| s.as_object()) {
        for (name, body) in map {
            // Los eventos de Composer (post-install-cmd…) se corren solos.
            if name.starts_with("pre-") || name.starts_with("post-") || !plain(name) {
                continue;
            }
            let detail = match body {
                serde_json::Value::String(s) => s.clone(),
                serde_json::Value::Array(a) => a.iter().filter_map(|x| x.as_str()).collect::<Vec<_>>().join(" && "),
                _ => String::new(),
            };
            f.script("composer", name, format!("composer run {name}"), detail);
        }
    }
    if root.join("artisan").is_file() {
        for n in ["serve", "migrate", "tinker"] {
            f.script("artisan", n, format!("php artisan {n}"), format!("artisan {n}"));
        }
    }
    let has = |dep: &str| ["require", "require-dev"].iter().any(|k| v.get(k).and_then(|d| d.get(dep)).is_some());
    let config = ["phpunit.xml", "phpunit.xml.dist", "phpunit.dist.xml"].iter().any(|n| root.join(n).is_file());
    if has("pestphp/pest") {
        f.tests("pest");
    } else if has("phpunit/phpunit") || config {
        f.tests("phpunit");
    }
}

// ---------- Ruby ----------

/// Texto entre comillas al principio de `s` ("a" o 'a').
fn quoted(s: &str) -> Option<&str> {
    let s = s.trim_start();
    let q = s.chars().next().filter(|c| *c == '"' || *c == '\'')?;
    s[1..].split(q).next()
}

/// Tareas de un Rakefile con `desc` (las que muestra `rake -T`).
pub fn parse_rakefile(text: &str) -> Vec<Script> {
    let mut out: Vec<Script> = vec![];
    let mut spaces: Vec<(usize, String)> = vec![]; // namespaces abiertos y su sangría
    let mut desc: Option<String> = None;
    // `:nombre`, `"nombre"` o `nombre:`
    let word = |s: &str| -> Option<String> {
        let s = s.trim_start().trim_start_matches('(').trim_start();
        if let Some(q) = quoted(s) {
            return Some(q.to_string());
        }
        let s = s.strip_prefix(':').unwrap_or(s);
        if let Some(q) = quoted(s) {
            return Some(q.to_string());
        }
        let n: String = s.chars().take_while(|c| c.is_alphanumeric() || *c == '_').collect();
        (!n.is_empty()).then_some(n)
    };
    for line in text.lines() {
        let l = line.trim_start();
        let indent = line.len() - l.len();
        if l.is_empty() || l.starts_with('#') {
            continue;
        }
        while spaces.last().is_some_and(|(i, _)| indent <= *i) {
            spaces.pop();
        }
        if let Some(r) = l.strip_prefix("namespace") {
            if let Some(n) = word(r) {
                spaces.push((indent, n));
            }
        } else if let Some(r) = l.strip_prefix("desc ").or_else(|| l.strip_prefix("desc(")) {
            desc = quoted(r).map(String::from);
        } else {
            let name = if let Some(r) = l.strip_prefix("task ").or_else(|| l.strip_prefix("task(")) {
                desc.take().and_then(|d| word(r).map(|n| (n, d)))
            } else if l.starts_with("Rake::TestTask.new") || l.starts_with("RSpec::Core::RakeTask.new") {
                let default = if l.starts_with("Rake") { "test" } else { "spec" };
                let arg = l.split_once(".new").map(|(_, r)| r).filter(|r| r.starts_with('(') || r.trim_start().starts_with(':')).and_then(word);
                Some((arg.unwrap_or_else(|| default.into()), desc.take().unwrap_or_default()))
            } else {
                None
            };
            if let Some((n, d)) = name {
                let full = spaces.iter().map(|(_, s)| s.as_str()).chain([n.as_str()]).collect::<Vec<_>>().join(":");
                if plain(&full) && !out.iter().any(|s| s.name == full) {
                    out.push(Script { source: "rake".into(), command: format!("rake {full}"), name: full, detail: d });
                }
            }
        }
    }
    out.truncate(40);
    out
}

fn ruby(root: &Path, f: &mut Found) {
    let gemfile = read(&root.join("Gemfile"));
    let rakefile = read(&root.join("Rakefile"));
    if gemfile.is_none() && rakefile.is_none() {
        return;
    }
    f.lang("ruby");
    let exec = if gemfile.is_some() { "bundle exec " } else { "" };
    if let Some(t) = read(&root.join(".ruby-version")) {
        f.runtime("ruby", first_line(&t).trim_start_matches("ruby-").to_string(), ".ruby-version");
    }
    let gems = format!("{}\n{}", gemfile.as_deref().unwrap_or_default(), read(&root.join("Gemfile.lock")).unwrap_or_default());
    if let Some(v) = gemfile.as_deref().and_then(|g| g.lines().find_map(|l| quoted(l.trim().strip_prefix("ruby ")?))) {
        f.runtime("ruby", v.to_string(), "Gemfile");
    }
    let rails = root.join("bin/rails").is_file();
    // En Windows los programas de bin/ se corren con ruby.
    let bin = if cfg!(windows) { "ruby " } else { "" };
    if root.join("bin/dev").is_file() {
        f.script("rails", "dev", format!("{bin}bin/dev"), "bin/dev");
    }
    if rails {
        for (n, a) in [("server", "server"), ("console", "console"), ("migrate", "db:migrate"), ("routes", "routes")] {
            f.script("rails", n, format!("{bin}bin/rails {a}"), format!("rails {a}"));
        }
    }
    for mut s in parse_rakefile(rakefile.as_deref().unwrap_or_default()) {
        s.command = format!("{exec}{}", s.command);
        f.scripts.push(s);
    }
    if root.join("spec").is_dir() && (gems.contains("rspec") || root.join(".rspec").is_file()) {
        f.tests("rspec");
    } else if rails && root.join("test").is_dir() {
        f.tests("rails");
    } else if gems.contains("minitest") && rakefile.is_some_and(|r| r.contains("TestTask")) {
        f.tests("minitest");
    }
}

// ---------- Formateadores ----------

/// gofmt y rustfmt vienen con el lenguaje, así que se usan siempre; Pint,
/// PHP CS Fixer y RuboCop, solo si el proyecto los tiene configurados.
pub fn pick_formatter(file: &Path, ext: &str, root: &Path, path_dirs: &[PathBuf]) -> Option<Formatter> {
    let f = file.to_string_lossy().into_owned();
    let mut dirs = path_dirs.to_vec();
    match ext {
        "go" => {
            dirs.extend([PathBuf::from("/usr/local/go/bin"), PathBuf::from("/opt/homebrew/bin")]);
            Some(Formatter::stdin(find_in(&dirs, "gofmt")?, vec![]))
        }
        "rs" => {
            if let Some(h) = crate::devtools::home() {
                dirs.push(h.join(".cargo").join("bin"));
            }
            let edition = cargo_field(root, "edition").unwrap_or_else(|| if root.join("Cargo.toml").is_file() { "2015".into() } else { "2024".into() });
            Some(Formatter::stdin(find_in(&dirs, "rustfmt")?, vec!["--edition".into(), edition, "--emit".into(), "stdout".into()]))
        }
        "php" => {
            // Las plantillas de Blade no son PHP puro.
            if f.ends_with(".blade.php") {
                return None;
            }
            let tool = |n: &str| Some(root.join("vendor").join("bin").join(n)).filter(|p| p.is_file()).map(|p| p.to_string_lossy().into_owned());
            let pint_cfg = root.join("pint.json");
            if pint_cfg.is_file() || read(&root.join("composer.json")).is_some_and(|t| t.contains("\"laravel/pint\"")) {
                if let Some(pint) = tool("pint") {
                    let mut args = vec![pint, "{file}".into()];
                    if pint_cfg.is_file() {
                        args.extend(["--config".into(), pint_cfg.to_string_lossy().into_owned()]);
                    }
                    return Some(Formatter::in_place(find_in(&dirs, "php")?, args));
                }
            }
            let cfg = [".php-cs-fixer.php", ".php-cs-fixer.dist.php"].iter().map(|n| root.join(n)).find(|p| p.is_file())?;
            let args = vec![tool("php-cs-fixer")?, "fix".into(), "{file}".into(), "--config".into(), cfg.to_string_lossy().into_owned(), "--using-cache=no".into()];
            Some(Formatter::in_place(find_in(&dirs, "php")?, args))
        }
        "rb" | "rake" => {
            if !root.join(".rubocop.yml").is_file() {
                return None;
            }
            // Solo espacios, sangría y saltos (-x): no cambia lo que hace el código.
            let mut args: Vec<String> = ["-x", "--stderr", "--stdin"].map(String::from).to_vec();
            args.push(f);
            let bundled = read(&root.join("Gemfile.lock")).is_some_and(|t| t.contains("rubocop"));
            let prog = if bundled {
                args.splice(0..0, ["exec".to_string(), "rubocop".to_string()]);
                find_in(&dirs, "bundle")?
            } else {
                find_in(&dirs, "rubocop")?
            };
            // Sale con 1 si quedan avisos que no son de formato.
            Some(Formatter { ok: vec![0, 1], ..Formatter::stdin(prog, args) })
        }
        _ => crate::jvm_dotnet::pick_formatter(file, ext, root, path_dirs).or_else(|| crate::native::pick_formatter(file, ext, root, path_dirs)),
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    pub fn tmp(name: &str, files: &[(&str, &str)]) -> PathBuf {
        let d = std::env::temp_dir().join(format!("morph-lang-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        for (f, text) in files {
            let p = d.join(f);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, text).unwrap();
        }
        d
    }

    pub fn commands(f: &Found) -> Vec<&str> {
        f.scripts.iter().map(|s| s.command.as_str()).collect()
    }

    #[test]
    fn proyecto_de_go() {
        let d = tmp("go", &[
            ("go.mod", "module example.com/ana/tienda/v2\n\ngo 1.24\n"),
            ("main.go", "// hola\npackage main\n"),
            ("cmd/srv/x.go", "package main\n"),
            ("cmd/util/x.go", "package util\n"),
        ]);
        let f = scan(&d);
        assert_eq!(f.name.as_deref(), Some("tienda"));
        assert_eq!(f.go_module.as_deref(), Some("example.com/ana/tienda/v2"));
        assert_eq!(f.runtimes[0].version, "1.24");
        assert_eq!(commands(&f), ["go run .", "go run ./cmd/srv", "go build ./...", "go test ./...", "go vet ./...", "go mod tidy"]);
        assert_eq!(f.test_kind.as_deref(), Some("go"));
        std::fs::remove_dir_all(d).ok();
    }

    #[test]
    fn proyecto_de_rust() {
        let d = tmp("rust", &[
            ("Cargo.toml", "[workspace]\nmembers = [\"uno\"]\n[workspace.package]\nedition = \"2021\"\nrust-version = \"1.80\"\n"),
            ("uno/Cargo.toml", "[package]\nname = \"uno\"\nedition.workspace = true\n"),
            ("uno/src/main.rs", ""),
        ]);
        let f = scan(&d.join("uno"));
        assert_eq!(f.name.as_deref(), Some("uno"));
        assert_eq!(commands(&f)[0], "cargo run");
        assert_eq!(f.cargo_root.as_deref(), Some(&*d.to_string_lossy()));
        assert_eq!(cargo_field(&d.join("uno"), "edition").as_deref(), Some("2021"));
        assert_eq!(f.runtimes[0].version, "1.80");
        // Con varios programas hay que decir cuál.
        std::fs::create_dir_all(d.join("uno/src/bin")).unwrap();
        std::fs::write(d.join("uno/src/bin/otro.rs"), "").unwrap();
        assert_eq!(commands(&scan(&d.join("uno")))[..2], ["cargo run --bin uno", "cargo run --bin otro"]);
        // La raíz del workspace no tiene programa propio.
        assert_eq!(commands(&scan(&d))[0], "cargo build");
        std::fs::remove_dir_all(d).ok();
    }

    #[test]
    fn proyecto_de_php() {
        let d = tmp("php", &[
            ("composer.json", r#"{"name":"ana/tienda","require":{"php":"^8.2"},"require-dev":{"phpunit/phpunit":"^11"},"scripts":{"dev":["@php artisan serve","npm run dev"],"post-install-cmd":"x"}}"#),
            ("artisan", ""),
        ]);
        let f = scan(&d);
        assert_eq!(f.name.as_deref(), Some("tienda"));
        assert_eq!(commands(&f), ["composer run dev", "php artisan serve", "php artisan migrate", "php artisan tinker"]);
        assert_eq!(f.scripts[0].detail, "@php artisan serve && npm run dev");
        assert_eq!(f.runtimes[0].version, "^8.2");
        assert_eq!(f.test_kind.as_deref(), Some("phpunit"));
        std::fs::remove_dir_all(d).ok();
    }

    #[test]
    fn proyecto_de_ruby() {
        let rake = "require 'rake/testtask'\nRake::TestTask.new do |t|\nend\nRSpec::Core::RakeTask.new(:spec)\ndesc \"Saluda\"\ntask :saluda do\nend\ntask :privada do\nend\nnamespace :db do\n  desc 'Limpia'\n  task limpia: :saluda do\n  end\nend\ndesc \"Fin\"\ntask \"fin\" => :saluda\n";
        let names: Vec<(String, String)> = parse_rakefile(rake).into_iter().map(|s| (s.name, s.detail)).collect();
        let want = [("test", ""), ("spec", ""), ("saluda", "Saluda"), ("db:limpia", "Limpia"), ("fin", "Fin")];
        assert_eq!(names, want.map(|(a, b)| (a.to_string(), b.to_string())));

        let d = tmp("ruby", &[("Gemfile", "source 'x'\nruby \"3.3.1\"\ngem 'rspec-rails'\n"), ("bin/rails", ""), ("Rakefile", ""), ("test/a_test.rb", "")]);
        let f = scan(&d);
        assert_eq!(f.runtimes[0].version, "3.3.1");
        assert!(commands(&f)[0].ends_with("bin/rails server"));
        assert_eq!(f.test_kind.as_deref(), Some("rails"));
        std::fs::create_dir_all(d.join("spec")).unwrap();
        assert_eq!(scan(&d).test_kind.as_deref(), Some("rspec"));
        std::fs::remove_dir_all(d).ok();
    }

    #[test]
    fn formateadores() {
        let d = tmp("fmt", &[("Cargo.toml", "[package]\nname=\"x\"\nedition=\"2021\"\n"), ("vendor/bin/pint", ""), ("composer.json", "{}")]);
        let exe = |n: &str| if cfg!(windows) { format!("{n}.exe") } else { n.to_string() };
        let bin = d.join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        for n in ["gofmt", "rustfmt", "php", "bundle"] {
            std::fs::write(bin.join(exe(n)), "").unwrap();
        }
        let pick = |f: &str| pick_formatter(&d.join(f), f.rsplit('.').next().unwrap(), &d, &[bin.clone()]);
        assert!(pick("a.go").unwrap().prog.ends_with(exe("gofmt")));
        assert_eq!(pick("a.rs").unwrap().args[..2], ["--edition", "2021"]);
        // PHP y Ruby, solo con su configuración.
        assert!(pick("a.php").is_none());
        assert!(pick("a.rb").is_none());
        std::fs::write(d.join("pint.json"), "{}").unwrap();
        std::fs::write(d.join(".rubocop.yml"), "").unwrap();
        std::fs::write(d.join("Gemfile.lock"), "rubocop (1.0)").unwrap();
        assert!(pick("a.php").unwrap().in_place);
        assert!(pick("a.blade.php").is_none());
        assert_eq!(pick("a.rb").unwrap().args[..2], ["exec", "rubocop"]);
        std::fs::remove_dir_all(d).ok();
    }
}
