//! C y C++ (CMake o Meson) y Swift (Swift Package Manager) para la sección "Proyecto".

use crate::devtools::{find_in, read, Formatter};
use crate::jvm_dotnet::{has_ext, tag_quoted, walk};
use crate::langs::{base, entries, plain, Found};
use std::path::{Path, PathBuf};

pub const MARKERS: [&str; 3] = ["CMakeLists.txt", "meson.build", "Package.swift"];

/// Las subcarpetas de un proyecto de CMake o Meson tienen su propio archivo,
/// pero solo el de arriba dice `project(…)`: hacia allá sube.
pub fn lift(root: PathBuf, home: Option<&Path>) -> PathBuf {
    let Some(file) = ["CMakeLists.txt", "meson.build"].into_iter().find(|n| root.join(n).is_file()) else { return root };
    let has_project = |d: &Path| read(&d.join(file)).is_some_and(|t| t.lines().any(|l| l.trim_start().to_ascii_lowercase().starts_with("project")));
    if root.join("package.json").is_file() || has_project(&root) {
        return root;
    }
    for d in root.ancestors().skip(1).take(6) {
        if Some(d) == home || !d.join(file).is_file() {
            break;
        }
        if has_project(d) {
            return d.to_path_buf();
        }
    }
    root
}

pub fn scan(root: &Path, f: &mut Found) {
    cmake(root, f);
    meson(root, f);
    swift(root, f);
}

/// `a && b`, que PowerShell 5 no entiende.
fn chain(cmds: &[String]) -> String {
    if cfg!(windows) {
        cmds.iter().rev().fold(String::new(), |rest, c| if rest.is_empty() { c.clone() } else { format!("{c}; if ($?) {{ {rest} }}") })
    } else {
        cmds.join(" && ")
    }
}

// ---------- C y C++ ----------

/// Argumentos de cada llamada a `name(…)` en un CMakeLists.txt, sin comentarios.
fn calls(text: &str, name: &str) -> Vec<Vec<String>> {
    let clean: String = text.lines().map(|l| l.split('#').next().unwrap_or_default()).collect::<Vec<_>>().join("\n");
    let lower = clean.to_ascii_lowercase();
    let mut out = vec![];
    let mut from = 0;
    while let Some(i) = lower[from..].find(name) {
        let at = from + i;
        from = at + name.len();
        let starts = at == 0 || !lower.as_bytes()[at - 1].is_ascii_alphanumeric() && lower.as_bytes()[at - 1] != b'_';
        let Some(args) = clean[from..].trim_start().strip_prefix('(').filter(|_| starts) else { continue };
        out.push(args.split(')').next().unwrap_or_default().split_whitespace().map(|w| w.trim_matches('"').to_string()).collect());
    }
    out
}

fn cmake(root: &Path, f: &mut Found) {
    let Some(top) = read(&root.join("CMakeLists.txt")) else { return };
    f.lang("cpp");
    f.named(calls(&top, "project").first().and_then(|a| a.first().cloned()).filter(|n| !n.contains('$')));
    // La carpeta donde ya se compiló, o "build".
    let dir = ["build", "cmake-build-debug", "cmake-build-release", "out"].into_iter().find(|d| root.join(d).join("CMakeCache.txt").is_file()).unwrap_or("build");
    let mut lists = vec![(String::new(), top.clone())];
    walk(root, 3, &mut |p| {
        if base(p) == "CMakeLists.txt" && p.parent() != Some(root) && lists.len() < 60 {
            let rel = p.parent().and_then(|d| d.strip_prefix(root).ok()).map(|d| d.to_string_lossy().replace('\\', "/") + "/").unwrap_or_default();
            lists.push((rel, read(p).unwrap_or_default()));
        }
        !p.join("CMakeCache.txt").is_file() && !["third_party", "vendor", "external", "extern", "_deps"].contains(&base(p).as_str())
    });
    let all: String = lists.iter().map(|(_, t)| t.as_str()).collect::<Vec<_>>().join("\n");
    // Los programas de pruebas se corren con ctest.
    let tested: Vec<String> = ["add_test", "gtest_discover_tests", "catch_discover_tests", "doctest_discover_tests"].iter().flat_map(|n| calls(&all, n)).flatten().collect();
    // set(CMAKE_RUNTIME_OUTPUT_DIRECTORY ${CMAKE_BINARY_DIR}/bin)
    let bin = calls(&all, "set").into_iter().find(|a| a.first().is_some_and(|n| n == "CMAKE_RUNTIME_OUTPUT_DIRECTORY")).and_then(|a| a.get(1)?.split_once("BINARY_DIR}/").map(|(_, d)| format!("{d}/")));
    let setup = format!("cmake -B {dir}");
    let mut runs = vec![];
    for (rel, text) in &lists {
        for a in calls(text, "add_executable") {
            let Some(name) = a.first().filter(|n| plain(n)) else { continue };
            if a.iter().any(|w| w == "ALIAS" || w == "IMPORTED") || tested.contains(name) || name.to_ascii_lowercase().contains("test") {
                continue;
            }
            let place = bin.as_deref().unwrap_or(rel);
            let exe = if cfg!(windows) { format!(".\\{}", format!("{dir}/{place}Debug/{name}.exe").replace('/', "\\")) } else { format!("./{dir}/{place}{name}") };
            let sources = a[1..].iter().filter(|w| w.contains('.')).cloned().collect::<Vec<_>>().join(" ");
            runs.push((name.clone(), chain(&[setup.clone(), format!("cmake --build {dir} --target {name}"), exe]), if sources.is_empty() { name.clone() } else { sources }));
        }
    }
    let single = runs.len() == 1;
    for (name, cmd, detail) in runs.into_iter().take(12) {
        f.script("cmake", if single { "run" } else { &name }, cmd, detail);
    }
    let build = chain(&[setup, format!("cmake --build {dir}")]);
    f.script("cmake", "build", build.clone(), build);
    f.cmake_dir = Some(dir.into());
    if !calls(&all, "enable_testing").is_empty() || calls(&all, "include").iter().any(|a| a.first().is_some_and(|n| n == "CTest")) {
        f.script("cmake", "test", format!("ctest --test-dir {dir} --output-on-failure"), "ctest");
        f.tests("ctest");
    }
}

fn meson(root: &Path, f: &mut Found) {
    let Some(text) = read(&root.join("meson.build")) else { return };
    if f.cmake_dir.is_some() {
        return;
    }
    f.lang("cpp");
    f.named(text.split_once("project(").and_then(|(_, r)| r.split('\'').nth(1)).map(String::from));
    for (n, c) in [("setup", "meson setup build"), ("build", "meson compile -C build"), ("test", "meson test -C build")] {
        f.script("meson", n, c, c);
    }
}

// ---------- Swift ----------

fn swift(root: &Path, f: &mut Found) {
    let Some(text) = read(&root.join("Package.swift")) else { return };
    f.lang("swift");
    f.named(text.split_once("Package(").and_then(|(_, r)| tag_quoted(r, "name:")));
    let tools = text.lines().next().and_then(|l| l.split_once("swift-tools-version:")).map(|(_, v)| v.split(';').next().unwrap_or(v).trim().to_string());
    f.runtime("swift", read(&root.join(".swift-version")).map(|t| t.trim().to_string()).unwrap_or_default(), ".swift-version");
    f.runtime("swift", tools.unwrap_or_default(), "Package.swift");
    let bins: Vec<String> = text.split(".executableTarget(").skip(1).filter_map(|r| tag_quoted(r, "name:")).filter(|n| plain(n)).collect();
    for b in bins.iter().take(12) {
        let cmd = if bins.len() == 1 { "swift run".to_string() } else { format!("swift run {b}") };
        f.script("swift", if bins.len() == 1 { "run" } else { b }, cmd.clone(), cmd);
    }
    f.script("swift", "build", "swift build", "swift build");
    if text.contains(".testTarget(") {
        f.script("swift", "test", "swift test", "swift test");
        f.tests("swift");
    }
}

// ---------- Formateadores ----------

/// clang-format, SwiftFormat y swift-format, solo con su archivo de configuración.
pub fn pick_formatter(file: &Path, ext: &str, root: &Path, path_dirs: &[PathBuf]) -> Option<Formatter> {
    let f = file.to_string_lossy().into_owned();
    let configured = |names: &[&str]| file.ancestors().skip(1).take_while(|d| d.starts_with(root)).any(|d| names.iter().any(|n| d.join(n).is_file()));
    let mut dirs = path_dirs.to_vec();
    dirs.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"].map(PathBuf::from));
    match ext {
        "c" | "h" | "cc" | "cpp" | "cxx" | "hpp" | "hh" | "hxx" | "m" | "mm" if configured(&[".clang-format", "_clang-format"]) => {
            Some(Formatter::stdin(find_in(&dirs, "clang-format")?, vec!["--style=file".into(), format!("--assume-filename={f}")]))
        }
        "swift" if configured(&[".swiftformat"]) => Some(Formatter::stdin(find_in(&dirs, "swiftformat")?, vec!["stdin".into(), "--stdinpath".into(), f, "--quiet".into()])),
        "swift" if configured(&[".swift-format"]) => {
            // Sobre una copia: cómo leer de stdin cambió entre versiones.
            let cfg = file.ancestors().skip(1).map(|d| d.join(".swift-format")).find(|p| p.is_file())?;
            let rest = ["format", "-i", "{file}", "--configuration", &cfg.to_string_lossy()].map(String::from);
            // Desde Swift 6 viene incluido como "swift format".
            match find_in(&dirs, "swift-format") {
                Some(p) => Some(Formatter::in_place(p, rest.to_vec())),
                None => Some(Formatter::in_place(find_in(&dirs, "swift")?, std::iter::once("format".to_string()).chain(rest).collect())),
            }
        }
        _ => None,
    }
}

/// Código del proyecto, para ubicar los errores que solo dan el nombre del archivo.
pub fn sources(root: &Path, kind: &str) -> Vec<String> {
    let exts: &[&str] = if kind == "swift" { &["swift"] } else { &["c", "cc", "cpp", "cxx", "h", "hpp", "m", "mm"] };
    let mut out = vec![];
    walk(root, 12, &mut |p| {
        if has_ext(p, exts) && out.len() < 20_000 {
            out.push(p.to_string_lossy().into_owned());
        }
        !p.join("CMakeCache.txt").is_file()
    });
    out
}

/// ¿Es una carpeta solo con un proyecto de Xcode? Se abre en Xcode.
pub fn xcode(root: &Path, f: &mut Found) {
    if !cfg!(target_os = "macos") {
        return;
    }
    let all = entries(root);
    if let Some(p) = all.iter().find(|p| has_ext(p, &["xcworkspace"])).or_else(|| all.iter().find(|p| has_ext(p, &["xcodeproj"]))) {
        let n = base(p);
        if plain(&n) {
            f.script("xcode", "xcode", format!("open {n}"), format!("open {n}"));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::langs::tests::{commands, tmp};

    fn run(d: &Path) -> Found {
        let mut f = Found::default();
        scan(d, &mut f);
        f
    }

    #[test]
    fn proyecto_de_cmake() {
        let d = tmp("cmake", &[
            ("CMakeLists.txt", "cmake_minimum_required(VERSION 3.20)\nproject(Tienda VERSION 1.0)\nadd_subdirectory(src)\ninclude(CTest)\nadd_executable(suma_prueba a.cpp)\nadd_test(NAME suma COMMAND suma_prueba)\n# add_executable(viejo v.cpp)\n"),
            ("src/CMakeLists.txt", "add_executable(tienda\n  main.cpp)\nadd_executable(ns::x ALIAS tienda)\n"),
        ]);
        let f = run(&d);
        assert_eq!(f.name.as_deref(), Some("Tienda"));
        assert_eq!(f.test_kind.as_deref(), Some("ctest"));
        assert_eq!((f.scripts[0].name.as_str(), f.scripts[0].detail.as_str()), ("run", "main.cpp"));
        if !cfg!(windows) {
            assert_eq!(commands(&f), ["cmake -B build && cmake --build build --target tienda && ./build/src/tienda", "cmake -B build && cmake --build build", "ctest --test-dir build --output-on-failure"]);
        }
        assert_eq!(lift(d.join("src"), None), d);
        std::fs::remove_dir_all(d).ok();
    }

    #[test]
    fn proyecto_de_swift() {
        let d = tmp("swift", &[("Package.swift", "// swift-tools-version:6.0\nlet package = Package(\n  name: \"Tienda\",\n  targets: [.executableTarget(name: \"tienda\"), .testTarget(name: \"T\")])\n")]);
        let f = run(&d);
        assert_eq!(f.name.as_deref(), Some("Tienda"));
        assert_eq!(f.runtimes[0].version, "6.0");
        assert_eq!(commands(&f), ["swift run", "swift build", "swift test"]);
        std::fs::remove_dir_all(d).ok();
    }

    #[test]
    fn formateadores_con_configuracion() {
        let d = tmp("fmt-c", &[("src/a.cpp", "")]);
        let exe = if cfg!(windows) { "clang-format.exe" } else { "clang-format" };
        std::fs::write(d.join(exe), "").unwrap();
        let pick = || pick_formatter(&d.join("src/a.cpp"), "cpp", &d, &[d.clone()]);
        assert!(pick().is_none());
        std::fs::write(d.join(".clang-format"), "").unwrap();
        assert_eq!(pick().unwrap().args[0], "--style=file");
        std::fs::remove_dir_all(d).ok();
    }
}
