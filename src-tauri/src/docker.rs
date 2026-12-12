//! Panel de Docker: lista de contenedores y acciones básicas.

use serde::Serialize;
use std::path::PathBuf;

/// El binario de docker. Las apps abiertas desde Finder no ven el PATH del
/// shell, así que se buscan las rutas de Docker Desktop, OrbStack, Colima y Homebrew.
pub(crate) fn docker_binary() -> Option<PathBuf> {
    let mut cands: Vec<PathBuf> = vec![];
    if let Some(h) = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from) {
        cands.push(h.join(".orbstack/bin/docker"));
        cands.push(h.join(".docker/bin/docker"));
        cands.push(h.join(".rd/bin/docker"));
    }
    for p in [
        "/usr/local/bin/docker",
        "/opt/homebrew/bin/docker",
        "/Applications/Docker.app/Contents/Resources/bin/docker",
        "/usr/bin/docker",
        "C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe",
    ] {
        cands.push(PathBuf::from(p));
    }
    if let Some(path) = std::env::var_os("PATH") {
        for d in std::env::split_paths(&path) {
            cands.push(d.join(if cfg!(windows) { "docker.exe" } else { "docker" }));
        }
    }
    cands.into_iter().find(|p| p.is_file())
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Container {
    id: String,
    name: String,
    image: String,
    /// running, exited, paused, created, restarting…
    state: String,
    /// Texto de docker, p. ej. "Up 2 hours" o "Exited (0) 3 days ago".
    status: String,
    ports: String,
    /// Proyecto de docker compose, si lo hay.
    project: String,
}

#[derive(Serialize)]
pub struct DockerInfo {
    /// ¿Está instalado el comando docker?
    installed: bool,
    /// Error al hablar con el daemon (p. ej. Docker Desktop cerrado).
    error: Option<String>,
    containers: Vec<Container>,
}

fn field(v: &serde_json::Value, k: &str) -> String {
    v.get(k).and_then(|x| x.as_str()).unwrap_or("").to_string()
}

/// Interpreta `docker ps -a --format '{{json .}}'` (un JSON por línea).
pub fn parse_ps(out: &str) -> Vec<Container> {
    let mut list: Vec<Container> = out
        .lines()
        .filter_map(|l| serde_json::from_str::<serde_json::Value>(l).ok())
        .map(|v| {
            let labels = field(&v, "Labels");
            let project = labels
                .split(',')
                .find_map(|kv| kv.strip_prefix("com.docker.compose.project="))
                .unwrap_or("")
                .to_string();
            Container {
                id: field(&v, "ID"),
                name: field(&v, "Names"),
                image: field(&v, "Image"),
                state: field(&v, "State").to_lowercase(),
                status: field(&v, "Status"),
                ports: field(&v, "Ports"),
                project,
            }
        })
        .collect();
    // Primero los que corren, luego por proyecto y nombre.
    list.sort_by(|a, b| (a.state != "running", &a.project, &a.name).cmp(&(b.state != "running", &b.project, &b.name)));
    list
}

#[tauri::command(async)]
pub fn docker_ps() -> DockerInfo {
    let Some(bin) = docker_binary() else {
        return DockerInfo { installed: false, error: None, containers: vec![] };
    };
    match crate::proc::quiet(bin).args(["ps", "-a", "--no-trunc", "--format", "{{json .}}"]).output() {
        Ok(o) if o.status.success() => {
            DockerInfo { installed: true, error: None, containers: parse_ps(&String::from_utf8_lossy(&o.stdout)) }
        }
        Ok(o) => {
            let err = String::from_utf8_lossy(&o.stderr);
            let msg = if err.contains("daemon") || err.contains("connect") || err.contains("docker.sock") {
                "Docker no está corriendo. Abre Docker Desktop (u OrbStack/Colima) y vuelve a intentar.".to_string()
            } else {
                err.trim().to_string()
            };
            DockerInfo { installed: true, error: Some(msg), containers: vec![] }
        }
        Err(e) => DockerInfo { installed: true, error: Some(e.to_string()), containers: vec![] },
    }
}

/// Arranca, detiene, reinicia, pausa o reanuda un contenedor.
#[tauri::command(async)]
pub fn docker_action(id: String, action: String) -> Result<(), String> {
    if !["start", "stop", "restart", "pause", "unpause"].contains(&action.as_str()) {
        return Err(format!("acción no permitida: {action}"));
    }
    if id.is_empty() || id.starts_with('-') {
        return Err("contenedor inválido".into());
    }
    let bin = docker_binary().ok_or("docker no está instalado")?;
    let o = crate::proc::quiet(bin).args([action.as_str(), id.as_str()]).output().map_err(|e| e.to_string())?;
    if o.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&o.stderr).trim().to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lee_contenedores() {
        let out = r#"{"ID":"a1","Names":"web","Image":"nginx","State":"exited","Status":"Exited (0) 2 days ago","Ports":"","Labels":""}
{"ID":"b2","Names":"db","Image":"postgres:16","State":"running","Status":"Up 3 hours","Ports":"0.0.0.0:5432->5432/tcp","Labels":"com.docker.compose.project=tienda,com.docker.compose.service=db"}
basura
"#;
        let c = parse_ps(out);
        assert_eq!(c.len(), 2);
        assert_eq!(c[0].name, "db");
        assert_eq!(c[0].project, "tienda");
        assert_eq!(c[1].state, "exited");
    }

    #[test]
    fn rechaza_acciones_raras() {
        assert!(docker_action("x".into(), "rm".into()).is_err());
        assert!(docker_action("--help".into(), "stop".into()).is_err());
    }
}
