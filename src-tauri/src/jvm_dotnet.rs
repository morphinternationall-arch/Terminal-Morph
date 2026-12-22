//! Java y Kotlin (Maven o Gradle) y C# (.NET) para la sección "Proyecto".
//! Sus pruebas dejan un archivo por clase o por proyecto: aquí se juntan.

use crate::devtools::{find_in, read, Formatter};
use crate::langs::{base, entries, plain, Found};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub const MARKERS: [&str; 6] = ["pom.xml", "settings.gradle", "settings.gradle.kts", "build.gradle", "build.gradle.kts", "global.json"];

pub fn has_ext(p: &Path, exts: &[&str]) -> bool {
    p.extension().and_then(|e| e.to_str()).is_some_and(|e| exts.iter().any(|x| e.eq_ignore_ascii_case(x)))
}

const SOLUTION: [&str; 2] = ["sln", "slnx"];
const NET_PROJECT: [&str; 3] = ["csproj", "fsproj", "vbproj"];

/// ¿Hay una solución o un proyecto de .NET en la carpeta? (Se llaman como sea.)
pub fn is_dotnet(dir: &Path) -> bool {
    entries(dir).iter().any(|p| has_ext(p, &SOLUTION) || has_ext(p, &NET_PROJECT))
}

fn any_file(dir: &Path, names: &[&str]) -> bool {
    names.iter().any(|n| dir.join(n).is_file())
}

/// Un módulo de Gradle o un proyecto de una solución se corre desde la carpeta
/// que los agrupa: la busca hacia arriba, sin salir del repositorio.
pub fn lift(root: PathBuf, home: Option<&Path>) -> PathBuf {
    if root.join("package.json").is_file() {
        return root;
    }
    let settings = ["settings.gradle", "settings.gradle.kts"];
    let gradle = any_file(&root, &["build.gradle", "build.gradle.kts"]) && !any_file(&root, &settings);
    let files = entries(&root);
    let net = files.iter().any(|p| has_ext(p, &NET_PROJECT)) && !files.iter().any(|p| has_ext(p, &SOLUTION));
    if !gradle && !net {
        return root;
    }
    for d in root.ancestors().take(5) {
        if Some(d) == home || d.parent().is_none() {
            break;
        }
        if (gradle && any_file(d, &settings)) || (net && entries(d).iter().any(|p| has_ext(p, &SOLUTION))) {
            return d.to_path_buf();
        }
        if d.join(".git").exists() {
            break;
        }
    }
    root
}

pub fn scan(root: &Path, f: &mut Found) {
    maven(root, f);
    gradle(root, f);
    dotnet(root, f);
}

/// Contenido de la primera etiqueta `<tag>…</tag>`.
fn tag<'a>(xml: &'a str, name: &str) -> Option<&'a str> {
    let (_, rest) = xml.split_once(&format!("<{name}>"))?;
    Some(rest.split_once(&format!("</{name}>"))?.0.trim())
}

/// Valor entre comillas después de `key` (`name: "Tienda"`).
pub fn tag_quoted(text: &str, key: &str) -> Option<String> {
    text.split_once(key)?.1.trim_start().strip_prefix('"')?.split('"').next().map(String::from)
}

/// Recorre carpetas hasta `depth` niveles, sin las de dependencias ni las ocultas.
pub fn walk(dir: &Path, depth: usize, visit: &mut dyn FnMut(&Path) -> bool) {
    for p in entries(dir) {
        let n = base(&p);
        if n.starts_with('.') || n == "node_modules" {
            continue;
        }
        if visit(&p) && depth > 0 && p.is_dir() && !p.is_symlink() {
            walk(&p, depth - 1, visit);
        }
    }
}

fn jvm_langs(root: &Path, build_text: &str, f: &mut Found) {
    let (mut java, mut kotlin) = (false, build_text.contains("kotlin("));
    walk(root, 4, &mut |p| {
        let n = base(p);
        java |= n == "java" && p.parent().and_then(Path::parent).is_some_and(|d| d.ends_with("src"));
        kotlin |= n == "kotlin" && p.parent().and_then(Path::parent).is_some_and(|d| d.ends_with("src"));
        !["target", "build"].contains(&n.as_str())
    });
    if java || !kotlin {
        f.lang("java");
    }
    if kotlin {
        f.lang("kotlin");
    }
}

/// El programa incluido en el proyecto (mvnw, gradlew) o el instalado.
fn wrapper(root: &Path, unix: &str, windows: &str, installed: &str) -> String {
    let (file, prefix) = if cfg!(windows) { (windows, ".\\") } else { (unix, "./") };
    if root.join(file).is_file() {
        return format!("{prefix}{file}");
    }
    // Un módulo de Maven usa el mvnw de la carpeta de arriba.
    if root.parent().is_some_and(|p| p.join(file).is_file()) {
        return format!(".{prefix}{file}");
    }
    installed.into()
}

// ---------- Maven ----------

fn maven(root: &Path, f: &mut Found) {
    let Some(pom) = read(&root.join("pom.xml")) else { return };
    let mvn = wrapper(root, "mvnw", "mvnw.cmd", "mvn");
    // El artifactId propio, no el del padre.
    let own = match (pom.find("<parent>"), pom.find("</parent>")) {
        (Some(a), Some(b)) if a < b => format!("{}{}", &pom[..a], &pom[b..]),
        _ => pom.clone(),
    };
    f.named(tag(&own, "artifactId").map(String::from));
    let version = ["maven.compiler.release", "java.version", "maven.compiler.source"].iter().find_map(|t| tag(&pom, t)).filter(|v| !v.contains('$'));
    f.runtime("java", version.unwrap_or_default().to_string(), "pom.xml");
    jvm_langs(root, "", f);
    if pom.contains("spring-boot-maven-plugin") {
        f.script("maven", "run", format!("{mvn} spring-boot:run"), "spring-boot:run");
    } else if pom.contains("quarkus-maven-plugin") {
        f.script("maven", "dev", format!("{mvn} quarkus:dev"), "quarkus:dev");
    }
    for n in ["compile", "test", "package", "clean"] {
        f.script("maven", n, format!("{mvn} {n}"), format!("mvn {n}"));
    }
    f.tests("maven");
    f.build = Some(mvn);
}

// ---------- Gradle ----------

/// Versión de Java de `JavaLanguageVersion.of(21)` o `jvmToolchain(21)`.
fn gradle_java(text: &str) -> Option<String> {
    ["JavaLanguageVersion.of(", "jvmToolchain("].iter().find_map(|k| {
        let n: String = text.split_once(k)?.1.chars().take_while(char::is_ascii_digit).collect();
        (!n.is_empty()).then_some(n)
    })
}

fn gradle(root: &Path, f: &mut Found) {
    if f.build.is_some() || !any_file(root, &MARKERS[1..5]) {
        return;
    }
    let gradlew = wrapper(root, "gradlew", "gradlew.bat", "gradle");
    let mut text = String::new();
    walk(root, 2, &mut |p| {
        if ["build.gradle", "build.gradle.kts"].contains(&base(p).as_str()) {
            text.push_str(&read(p).unwrap_or_default());
            text.push('\n');
        }
        !["src", "build"].contains(&base(p).as_str())
    });
    let settings = read(&root.join("settings.gradle.kts")).or_else(|| read(&root.join("settings.gradle"))).unwrap_or_default();
    f.named(settings.lines().find_map(|l| {
        let v = l.trim().strip_prefix("rootProject.name")?.trim_start().strip_prefix('=')?.trim();
        Some(v.trim_matches(['"', '\'']).to_string())
    }));
    f.runtime("java", gradle_java(&text).unwrap_or_default(), "build.gradle");
    jvm_langs(root, &text, f);
    let android = text.contains("com.android.") || text.contains("libs.plugins.android");
    let mut tasks = vec![];
    if android {
        tasks.extend(["installDebug", "assembleDebug", "testDebugUnitTest", "lint"]);
    } else {
        if text.contains("org.springframework.boot") {
            tasks.push("bootRun");
        } else if text.contains("application") && (text.contains("mainClass") || text.contains("mainClassName")) {
            tasks.push("run");
        }
        tasks.extend(["build", "test"]);
    }
    tasks.push("clean");
    for n in tasks {
        f.script("gradle", n, format!("{gradlew} {n}"), format!("gradle {n}"));
    }
    if !android {
        f.tests("gradle");
    }
    f.build = Some(gradlew);
}

// ---------- .NET ----------

fn dotnet(root: &Path, f: &mut Found) {
    if !is_dotnet(root) {
        return;
    }
    let mut projects = vec![];
    walk(root, 3, &mut |p| {
        if has_ext(p, &NET_PROJECT) && projects.len() < 60 {
            projects.push(p.to_path_buf());
        }
        !["bin", "obj"].contains(&base(p).as_str())
    });
    f.lang(if projects.iter().any(|p| has_ext(p, &["fsproj"])) && !projects.iter().any(|p| has_ext(p, &["csproj"])) { "fsharp" } else { "csharp" });
    f.named(entries(root).iter().find(|p| has_ext(p, &SOLUTION)).or(projects.first()).and_then(|p| p.file_stem()).map(|n| n.to_string_lossy().into_owned()));
    let sdk = read(&root.join("global.json")).and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok()).and_then(|v| v.pointer("/sdk/version").and_then(|x| x.as_str()).map(String::from));
    f.runtime("dotnet", sdk.unwrap_or_default(), "global.json");
    let mut tests = false;
    let mut runs = vec![];
    for p in &projects {
        let text = read(p).unwrap_or_default();
        if let Some(v) = tag(&text, "TargetFramework").and_then(|v| v.strip_prefix("net")) {
            f.runtime("dotnet", v.to_string(), &base(p));
        }
        if text.contains("Microsoft.NET.Test.Sdk") {
            tests = true;
            continue;
        }
        let web = text.contains("Microsoft.NET.Sdk.Web") || text.contains("Sdk.BlazorWebAssembly");
        if web || text.contains("Microsoft.NET.Sdk.Worker") || tag(&text, "OutputType").is_some_and(|o| o.to_ascii_lowercase().ends_with("exe")) {
            runs.push((p, web));
        }
    }
    let single = runs.len() == 1;
    for (p, web) in runs.into_iter().take(10) {
        let dir = p.parent().and_then(|d| d.strip_prefix(root).ok()).map(|d| d.to_string_lossy().replace('\\', "/")).unwrap_or_default();
        if !dir.split('/').all(|s| s.is_empty() || plain(s)) {
            continue;
        }
        let arg = if dir.is_empty() { String::new() } else { format!(" --project {dir}") };
        let stem = p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        let name = |n: &str| if single { n.to_string() } else { format!("{n} {stem}") };
        f.script("dotnet", &name("run"), format!("dotnet run{arg}"), format!("dotnet run{arg}"));
        if web {
            f.script("dotnet", &name("watch"), format!("dotnet watch{arg}"), format!("dotnet watch{arg}"));
        }
    }
    for n in ["build", "test", "restore"] {
        if n != "test" || tests {
            f.script("dotnet", n, format!("dotnet {n}"), format!("dotnet {n}"));
        }
    }
    if tests {
        f.tests("dotnet");
    }
}

// ---------- Formateadores ----------

/// Solo si el proyecto los usa: google-java-format, ktlint y CSharpier.
pub fn pick_formatter(file: &Path, ext: &str, root: &Path, dirs: &[PathBuf]) -> Option<Formatter> {
    let f = file.to_string_lossy().into_owned();
    // Configuración del proyecto y la del módulo donde está el archivo.
    let builds = || -> String {
        file.ancestors().skip(1).take_while(|d| d.starts_with(root)).flat_map(|d| ["build.gradle", "build.gradle.kts", "pom.xml"].map(|n| d.join(n))).filter_map(|p| read(&p)).collect::<Vec<_>>().join("\n")
    };
    match ext {
        "java" => {
            let b = builds();
            if !b.contains("googleJavaFormat") && !b.contains("google-java-format") {
                return None;
            }
            let mut args: Vec<String> = vec![];
            if b.contains("aosp()") || b.contains("<style>AOSP</style>") {
                args.push("--aosp".into());
            }
            args.push("-".into());
            Some(Formatter::stdin(find_in(dirs, "google-java-format")?, args))
        }
        "kt" | "kts" => {
            let uses = builds().contains("ktlint") || read(&root.join(".editorconfig")).is_some_and(|t| t.contains("ktlint"));
            // Sale con 1 si quedan avisos que no puede corregir.
            let ktlint = if uses { find_in(dirs, "ktlint")? } else { return None };
            Some(Formatter { ok: vec![0, 1], ..Formatter::stdin(ktlint, ["--stdin", "-F", "--log-level=none", "--stdin-path"].iter().map(|s| s.to_string()).chain([f]).collect()) })
        }
        "cs" => {
            let manifest = root.ancestors().take(4).flat_map(|d| [d.join(".config/dotnet-tools.json"), d.join("dotnet-tools.json")]).find_map(|p| read(&p))?;
            if !manifest.contains("\"csharpier\"") {
                return None;
            }
            let mut dirs = dirs.to_vec();
            dirs.extend(["/usr/local/share/dotnet", "/usr/local/bin", "/opt/homebrew/bin"].map(PathBuf::from));
            // Desde la versión 1, "format" es un subcomando.
            let old = manifest.split("\"csharpier\"").nth(1).and_then(|t| t.split("\"version\"").nth(1)).is_some_and(|t| t.trim_start_matches([':', ' ', '"']).starts_with("0."));
            let args: &[&str] = if old { &["csharpier", "--write-stdout"] } else { &["csharpier", "format", "--write-stdout"] };
            Some(Formatter::stdin(find_in(&dirs, "dotnet")?, args.iter().map(|s| s.to_string()).collect()))
        }
        _ => None,
    }
}

// ---------- Resultados de pruebas ----------

#[derive(Serialize, Debug)]
struct Reports {
    /// Contenido de cada archivo de resultados.
    reports: Vec<String>,
    /// Archivos de pruebas del proyecto (los de Java no dicen su ruta).
    sources: Vec<String>,
}

fn collect(root: &Path, kind: &str, out: &Path, since: SystemTime) -> Reports {
    let mut files = vec![];
    let mut sources = vec![];
    if kind == "dotnet" {
        files = entries(out).into_iter().filter(|p| has_ext(p, &["trx"])).collect();
    } else if kind == "ctest" || kind == "swift" {
        files.push(out.to_path_buf());
        sources = crate::native::sources(root, kind);
    } else {
        // Maven: target/surefire-reports; Gradle: build/test-results/test.
        let folder = if kind == "maven" { "target" } else { "build" };
        walk(root, 24, &mut |p| {
            let n = base(p);
            if n == folder && p.is_dir() {
                walk(p, 3, &mut |r| {
                    if base(r).starts_with("TEST-") && has_ext(r, &["xml"]) {
                        files.push(r.to_path_buf());
                    }
                    let n = base(r);
                    !r.is_dir() || r.parent() != Some(p) || n == "surefire-reports" || n == "test-results"
                });
                return false;
            }
            if has_ext(p, &["java", "kt", "groovy"]) && sources.len() < 20_000 && p.components().any(|c| c.as_os_str().to_string_lossy().to_lowercase().contains("test")) {
                sources.push(p.to_string_lossy().into_owned());
            }
            true
        });
    }
    let mut budget = 32 * 1024 * 1024u64;
    let reports = files
        .iter()
        .filter(|p| {
            let Ok(m) = std::fs::metadata(p) else { return false };
            // Los de corridas anteriores no cuentan (con margen por discos que redondean la hora).
            let fresh = m.modified().is_ok_and(|t| t + Duration::from_secs(2) >= since);
            fresh && budget.checked_sub(m.len()).map(|b| budget = b).is_some()
        })
        .filter_map(|p| std::fs::read(p).ok())
        .map(|b| crate::devtools::decode_result(&b))
        .collect();
    Reports { reports, sources }
}

/// Junta los resultados que dejó la corrida que empezó en `since` (ms).
#[tauri::command(async)]
pub fn read_test_reports(root: String, kind: String, out: String, since: u64) -> Result<String, String> {
    let r = collect(Path::new(&root), &kind, Path::new(&out), UNIX_EPOCH + Duration::from_millis(since));
    if r.reports.is_empty() {
        return Err("sin resultados".into());
    }
    serde_json::to_string(&r).map_err(|e| e.to_string())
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
    fn proyecto_de_maven() {
        let d = tmp("mvn", &[
            ("pom.xml", "<project><parent><artifactId>spring-boot-starter-parent</artifactId></parent><artifactId>tienda</artifactId><properties><java.version>21</java.version></properties><plugin>spring-boot-maven-plugin</plugin></project>"),
            ("src/main/java/A.java", ""),
        ]);
        let f = run(&d);
        assert_eq!(f.name.as_deref(), Some("tienda"));
        assert_eq!(f.langs, ["java"]);
        assert_eq!(f.runtimes[0].version, "21");
        assert_eq!(commands(&f), ["mvn spring-boot:run", "mvn compile", "mvn test", "mvn package", "mvn clean"]);
        std::fs::remove_dir_all(d).ok();
    }

    #[test]
    fn proyecto_de_gradle() {
        let w = if cfg!(windows) { "gradlew.bat" } else { "gradlew" };
        let d = tmp("gradle", &[
            ("settings.gradle.kts", "rootProject.name = \"tienda\"\ninclude(\":app\")\n"),
            (w, ""),
            ("app/build.gradle.kts", "plugins { kotlin(\"jvm\"); application }\nkotlin { jvmToolchain(21) }\napplication { mainClass.set(\"AppKt\") }\n"),
            ("app/src/main/kotlin/App.kt", ""),
        ]);
        let f = run(&d);
        assert_eq!((f.name.as_deref(), f.langs[0].as_str(), f.langs.len()), (Some("tienda"), "kotlin", 1));
        assert_eq!(f.runtimes[0].version, "21");
        assert!(commands(&f)[0].ends_with(&format!("{w} run")));
        // Desde un módulo se llega a la carpeta que los agrupa.
        assert_eq!(lift(d.join("app"), None), d);
        std::fs::remove_dir_all(d).ok();
    }

    #[test]
    fn proyecto_de_net() {
        let d = tmp("net", &[
            ("Tienda.slnx", ""),
            ("src/Api/Api.csproj", "<Project Sdk=\"Microsoft.NET.Sdk.Web\"><TargetFramework>net10.0</TargetFramework></Project>"),
            ("tests/T/T.csproj", "<Project><PackageReference Include=\"Microsoft.NET.Test.Sdk\"/></Project>"),
        ]);
        let f = run(&d);
        assert_eq!(f.name.as_deref(), Some("Tienda"));
        assert_eq!(f.runtimes[0].version, "10.0");
        assert_eq!(commands(&f), ["dotnet run --project src/Api", "dotnet watch --project src/Api", "dotnet build", "dotnet test", "dotnet restore"]);
        assert_eq!(f.test_kind.as_deref(), Some("dotnet"));
        assert_eq!(lift(d.join("src/Api"), None), d);
        std::fs::remove_dir_all(d).ok();
    }

    #[test]
    fn junta_resultados() {
        let d = tmp("reportes", &[
            ("uno/target/surefire-reports/TEST-a.xml", "<a/>"),
            ("uno/target/classes/TEST-no.xml", "<no/>"),
            ("uno/src/test/java/com/ATest.java", ""),
            ("uno/src/main/java/com/A.java", ""),
        ]);
        let now = SystemTime::now();
        let r = collect(&d.join("uno"), "maven", Path::new(""), now);
        assert_eq!(r.reports, ["<a/>"]);
        assert!(r.sources.iter().any(|s| s.ends_with("ATest.java")));
        assert!(collect(&d, "maven", Path::new(""), now + Duration::from_secs(60)).reports.is_empty());
        std::fs::remove_dir_all(d).ok();
    }
}
