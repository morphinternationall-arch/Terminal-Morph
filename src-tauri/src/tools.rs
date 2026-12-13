//! Datos para el panel lateral: archivos, Git, hosts SSH y métricas.

use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use sysinfo::System;
use tauri::State;

#[derive(Serialize)]
pub struct Entry {
    name: String,
    path: String,
    is_dir: bool,
}

const HIDDEN: [&str; 3] = [".git", ".DS_Store", "node_modules"];

/// Lista una carpeta: primero carpetas, luego archivos, en orden alfabético.
#[tauri::command(async)]
pub fn list_dir(path: String, show_hidden: Option<bool>) -> Result<Vec<Entry>, String> {
    let show_hidden = show_hidden.unwrap_or(false);
    let mut out: Vec<Entry> = std::fs::read_dir(&path)
        .map_err(|e| format!("no se pudo leer {path}: {e}"))?
        .filter_map(|e| e.ok())
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            if HIDDEN.contains(&name.as_str()) || (!show_hidden && name.starts_with('.')) {
                return None;
            }
            let is_dir = e.file_type().map(|t| t.is_dir()).unwrap_or(false);
            Some(Entry { path: e.path().to_string_lossy().into_owned(), name, is_dir })
        })
        .collect();
    out.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    out.truncate(500);
    Ok(out)
}

#[derive(Serialize, Debug, PartialEq)]
pub struct GitFile {
    status: String,
    path: String,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct GitStatus {
    /// Raíz del repositorio: las rutas de `files` son relativas a ella.
    root: String,
    branch: String,
    ahead: u32,
    behind: u32,
    files: Vec<GitFile>,
}

/// git sin ventana y con rutas tal cual: sin `core.quotepath=off`, un
/// archivo como `año.txt` sale como `"a\303\261o.txt"` y no se puede abrir ni aprobar.
pub fn git_cmd() -> std::process::Command {
    let mut cmd = crate::proc::quiet(git_binary());
    cmd.args(["-c", "core.quotepath=off"]);
    cmd
}

/// Rutas donde suele estar git: las apps abiertas desde Finder tienen un PATH mínimo.
pub fn git_binary() -> PathBuf {
    for p in ["/opt/homebrew/bin/git", "/usr/local/bin/git", "/usr/bin/git"] {
        if Path::new(p).exists() {
            return PathBuf::from(p);
        }
    }
    PathBuf::from("git")
}

/// Interpreta `git status --porcelain=v1 -b`.
pub fn parse_status(out: &str) -> GitStatus {
    let mut st = GitStatus { root: String::new(), branch: String::new(), ahead: 0, behind: 0, files: vec![] };
    for line in out.lines() {
        if let Some(head) = line.strip_prefix("## ") {
            let (name, rest) = head.split_once("...").map(|(a, b)| (a, Some(b))).unwrap_or((head, None));
            st.branch = name.trim_start_matches("No commits yet on ").to_string();
            if let Some(rest) = rest.and_then(|r| r.split_once('[')).map(|(_, r)| r.trim_end_matches(']')) {
                for part in rest.split(", ") {
                    if let Some(n) = part.strip_prefix("ahead ") {
                        st.ahead = n.parse().unwrap_or(0);
                    } else if let Some(n) = part.strip_prefix("behind ") {
                        st.behind = n.parse().unwrap_or(0);
                    }
                }
            }
        } else if line.len() > 3 {
            st.files.push(GitFile { status: line[..2].trim().to_string(), path: line[3..].to_string() });
        }
    }
    st
}

/// Estado de Git de la carpeta, o `None` si no es un repositorio.
#[tauri::command(async)]
pub fn git_status(path: String) -> Option<GitStatus> {
    let out = git_cmd()
        .args(["-C", &path, "status", "--porcelain=v1", "-b", "--untracked-files=normal"])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let mut st = parse_status(&String::from_utf8_lossy(&out.stdout));
    st.files.truncate(200);
    if let Ok(o) = git_cmd().args(["-C", &path, "rev-parse", "--show-toplevel"]).output() {
        st.root = String::from_utf8_lossy(&o.stdout).trim().to_string();
    }
    Some(st)
}

/// Hosts de ~/.ssh/config (sin comodines).
pub fn parse_ssh_hosts(config: &str) -> Vec<String> {
    let mut hosts = vec![];
    for line in config.lines() {
        let line = line.trim();
        let mut parts = line.splitn(2, char::is_whitespace);
        if parts.next().map(|k| k.eq_ignore_ascii_case("host")) != Some(true) {
            continue;
        }
        for h in parts.next().unwrap_or("").split_whitespace() {
            if !h.contains(['*', '?', '!']) && !hosts.iter().any(|x| x == h) {
                hosts.push(h.to_string());
            }
        }
    }
    hosts
}

#[tauri::command(async)]
pub fn ssh_hosts() -> Vec<String> {
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" });
    home.map(|h| PathBuf::from(h).join(".ssh").join("config"))
        .and_then(|p| std::fs::read_to_string(p).ok())
        .map(|c| parse_ssh_hosts(&c))
        .unwrap_or_default()
}

#[tauri::command(async)]
pub fn home_dir() -> Option<String> {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(|h| h.to_string_lossy().into_owned())
}

pub struct MetricsState {
    sys: Option<System>,
    nets: Option<sysinfo::Networks>,
    last: Option<std::time::Instant>,
}

pub struct Metrics(pub Mutex<MetricsState>);

impl Default for Metrics {
    fn default() -> Self {
        Metrics(Mutex::new(MetricsState { sys: System::new().ok(), nets: sysinfo::Networks::new_with_refreshed_list().ok(), last: None }))
    }
}

#[derive(Serialize)]
pub struct MetricsSnapshot {
    cpu: f32,
    mem_used: u64,
    mem_total: u64,
    /// Uso de la GPU en %, si el sistema lo informa (macOS).
    gpu: Option<f32>,
    /// Bytes por segundo recibidos y enviados (todas las interfaces).
    net_rx: u64,
    net_tx: u64,
}

/// Lee «Device Utilization %» de la GPU en macOS (no necesita permisos).
pub fn parse_gpu_util(ioreg: &str) -> Option<f32> {
    let key = "\"Device Utilization %\"=";
    let vals: Vec<f32> = ioreg
        .match_indices(key)
        .filter_map(|(i, _)| {
            let rest = &ioreg[i + key.len()..];
            let end = rest.find(|c: char| !c.is_ascii_digit()).unwrap_or(rest.len());
            rest[..end].parse().ok()
        })
        .collect();
    vals.into_iter().reduce(f32::max)
}

fn gpu_usage() -> Option<f32> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    let out = crate::proc::quiet("/usr/sbin/ioreg").args(["-r", "-d", "1", "-w", "0", "-c", "IOAccelerator"]).output().ok()?;
    parse_gpu_util(&String::from_utf8_lossy(&out.stdout))
}

/// CPU, memoria, GPU y red. CPU y red se calculan entre una llamada y la siguiente.
#[tauri::command(async)]
pub fn system_metrics(state: State<'_, Metrics>) -> Option<MetricsSnapshot> {
    let mut guard = state.0.lock().unwrap();
    let now = std::time::Instant::now();
    let secs = guard.last.map(|l| now.duration_since(l).as_secs_f64()).unwrap_or(0.0);
    guard.last = Some(now);
    let (mut rx, mut tx) = (0u64, 0u64);
    if let Some(nets) = guard.nets.as_mut() {
        nets.refresh(true);
        for (name, n) in nets.iter() {
            if name.to_string_lossy().starts_with("lo") {
                continue;
            }
            rx += n.received();
            tx += n.transmitted();
        }
    }
    let per_sec = |b: u64| if secs > 0.2 { (b as f64 / secs) as u64 } else { 0 };
    let sys = guard.sys.as_mut()?;
    sys.refresh_cpu_usage();
    sys.refresh_memory();
    Some(MetricsSnapshot {
        cpu: sys.global_cpu_usage(),
        mem_used: sys.used_memory(),
        mem_total: sys.total_memory(),
        gpu: gpu_usage(),
        net_rx: per_sec(rx),
        net_tx: per_sec(tx),
    })
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Commit {
    hash: String,
    parents: Vec<String>,
    subject: String,
    author: String,
    date: String,
    refs: Vec<String>,
}

/// Interpreta `git log` con campos separados por 0x1f y commits por 0x1e.
pub fn parse_log(out: &str) -> Vec<Commit> {
    out.split('\u{1e}')
        .filter_map(|rec| {
            let f: Vec<&str> = rec.trim_matches(['\n', '\r']).split('\u{1f}').collect();
            if f.len() < 6 || f[0].is_empty() {
                return None;
            }
            Some(Commit {
                hash: f[0].to_string(),
                parents: f[1].split_whitespace().map(String::from).collect(),
                subject: f[2].to_string(),
                author: f[3].to_string(),
                date: f[4].to_string(),
                refs: f[5].split(", ").filter(|r| !r.is_empty()).map(String::from).collect(),
            })
        })
        .collect()
}

/// Últimos commits de todas las ramas, en orden topológico, para la gráfica.
#[tauri::command(async)]
pub fn git_log(path: String, limit: Option<u32>) -> Vec<Commit> {
    let n = format!("-n{}", limit.unwrap_or(80).min(500));
    let out = git_cmd()
        .args(["-C", &path, "log", "--all", "--topo-order", &n, "--date=relative"])
        .arg("--pretty=format:%H%x1f%P%x1f%s%x1f%an%x1f%ad%x1f%D%x1e")
        .output();
    match out {
        Ok(o) if o.status.success() => parse_log(&String::from_utf8_lossy(&o.stdout)),
        _ => vec![],
    }
}

const MAX_EDIT: u64 = 2 * 1024 * 1024;

/// Lee un archivo de texto para el editor (máximo 2 MB, sin binarios).
#[tauri::command(async)]
pub fn read_text_file(path: String) -> Result<String, String> {
    let meta = std::fs::metadata(&path).map_err(|e| format!("no se pudo abrir: {e}"))?;
    if meta.len() > MAX_EDIT {
        return Err("el archivo pesa más de 2 MB".into());
    }
    let bytes = std::fs::read(&path).map_err(|e| format!("no se pudo leer: {e}"))?;
    if bytes.iter().take(8000).any(|b| *b == 0) {
        return Err("parece un archivo binario".into());
    }
    String::from_utf8(bytes).map_err(|_| "no es texto UTF-8".into())
}

/// Guarda el archivo: escribe a un temporal y lo renombra, para no dejarlo a medias.
#[tauri::command(async)]
pub fn write_text_file(path: String, content: String) -> Result<(), String> {
    // Si es un enlace (p. ej. ~/.zshrc → repo de dotfiles), se guarda en el archivo real.
    let target = std::fs::canonicalize(&path).unwrap_or_else(|_| PathBuf::from(&path));
    let dir = target.parent().ok_or("ruta inválida")?;
    let name = target.file_name().ok_or("ruta inválida")?.to_string_lossy();
    let tmp = dir.join(format!(".{name}.morph-tmp"));
    std::fs::write(&tmp, content.as_bytes()).map_err(|e| format!("no se pudo guardar: {e}"))?;
    if let Ok(meta) = std::fs::metadata(&target) {
        let _ = std::fs::set_permissions(&tmp, meta.permissions());
    }
    std::fs::rename(&tmp, &target).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("no se pudo guardar: {e}")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lee_estado_de_git() {
        let st = parse_status("## main...origin/main [ahead 2, behind 1]\n M src/a.ts\n?? nuevo.txt\n");
        assert_eq!(st.branch, "main");
        assert_eq!((st.ahead, st.behind), (2, 1));
        assert_eq!(st.files.len(), 2);
        assert_eq!(st.files[0].status, "M");
        assert_eq!(st.files[1].path, "nuevo.txt");
        assert_eq!(parse_status("## No commits yet on main\n").branch, "main");
    }

    #[test]
    fn lee_hosts_ssh() {
        let cfg = "Host *\n  ForwardAgent no\nHost prod staging\n  HostName 1.2.3.4\nhost dev\n";
        assert_eq!(parse_ssh_hosts(cfg), vec!["prod", "staging", "dev"]);
    }

    #[test]
    fn lee_uso_de_gpu() {
        let out = r#"| |   "PerformanceStatistics" = {"In use system memory"=123,"Device Utilization %"=17,"Renderer Utilization %"=12}"#;
        assert_eq!(parse_gpu_util(out), Some(17.0));
        assert_eq!(parse_gpu_util("nada"), None);
    }

    #[test]
    fn lee_historial() {
        let out = "a1\u{1f}b2 c3\u{1f}Une ramas\u{1f}Ana\u{1f}hace 2 horas\u{1f}HEAD -> main, origin/main\u{1e}\nb2\u{1f}\u{1f}Inicio\u{1f}Ana\u{1f}ayer\u{1f}\u{1e}";
        let log = parse_log(out);
        assert_eq!(log.len(), 2);
        assert_eq!(log[0].parents, vec!["b2", "c3"]);
        assert_eq!(log[0].refs, vec!["HEAD -> main", "origin/main"]);
        assert!(log[1].parents.is_empty() && log[1].refs.is_empty());
    }

    #[test]
    fn lee_y_guarda_texto() {
        let dir = std::env::temp_dir().join(format!("morph-edit-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("hola.txt").to_string_lossy().into_owned();
        write_text_file(f.clone(), "hola ñ\n".into()).unwrap();
        assert_eq!(read_text_file(f.clone()).unwrap(), "hola ñ\n");
        std::fs::write(&f, [0u8, 1, 2]).unwrap();
        assert!(read_text_file(f).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
