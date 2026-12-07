//! Datos para el panel lateral: archivos, Git, hosts SSH y métricas.

use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::Command;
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
#[tauri::command]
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
    branch: String,
    ahead: u32,
    behind: u32,
    files: Vec<GitFile>,
}

/// Rutas donde suele estar git: las apps abiertas desde Finder tienen un PATH mínimo.
fn git_binary() -> PathBuf {
    for p in ["/opt/homebrew/bin/git", "/usr/local/bin/git", "/usr/bin/git"] {
        if Path::new(p).exists() {
            return PathBuf::from(p);
        }
    }
    PathBuf::from("git")
}

/// Interpreta `git status --porcelain=v1 -b`.
pub fn parse_status(out: &str) -> GitStatus {
    let mut st = GitStatus { branch: String::new(), ahead: 0, behind: 0, files: vec![] };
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
#[tauri::command]
pub fn git_status(path: String) -> Option<GitStatus> {
    let out = Command::new(git_binary())
        .args(["-C", &path, "status", "--porcelain=v1", "-b", "--untracked-files=normal"])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let mut st = parse_status(&String::from_utf8_lossy(&out.stdout));
    st.files.truncate(200);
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

#[tauri::command]
pub fn ssh_hosts() -> Vec<String> {
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" });
    home.map(|h| PathBuf::from(h).join(".ssh").join("config"))
        .and_then(|p| std::fs::read_to_string(p).ok())
        .map(|c| parse_ssh_hosts(&c))
        .unwrap_or_default()
}

#[tauri::command]
pub fn home_dir() -> Option<String> {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(|h| h.to_string_lossy().into_owned())
}

pub struct Metrics(pub Mutex<Option<System>>);

impl Default for Metrics {
    fn default() -> Self {
        Metrics(Mutex::new(System::new().ok()))
    }
}

#[derive(Serialize)]
pub struct MetricsSnapshot {
    cpu: f32,
    mem_used: u64,
    mem_total: u64,
}

/// CPU y memoria. La CPU se calcula entre una llamada y la siguiente.
#[tauri::command]
pub fn system_metrics(state: State<'_, Metrics>) -> Option<MetricsSnapshot> {
    let mut guard = state.0.lock().unwrap();
    let sys = guard.as_mut()?;
    sys.refresh_cpu_usage();
    sys.refresh_memory();
    Some(MetricsSnapshot { cpu: sys.global_cpu_usage(), mem_used: sys.used_memory(), mem_total: sys.total_memory() })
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
}
