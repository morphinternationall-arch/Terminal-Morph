//! Diagnóstico del entorno local: puertos en uso, archivos .env por carpeta
//! y visor de logs (docker logs -f) en vivo.

use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Read};
use std::path::Path;
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
use tauri::ipc::Channel;

// ---------- Puertos ----------

/// Un proceso escuchando en un puerto TCP local.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Listener {
    pub port: u16,
    /// Dirección local: 127.0.0.1, 0.0.0.0, ::1, *…
    pub addr: String,
    pub pid: u32,
    pub name: String,
    /// Carpeta en la que corre el proceso (si el sistema la deja ver).
    pub cwd: Option<String>,
    /// Comando completo, recortado.
    pub cmd: String,
    /// Padres del proceso, del más cercano al más lejano (para saber de qué pestaña salió).
    pub ancestors: Vec<u32>,
}

/// Separa "dirección:puerto" (también "[::1]:5173" y "*:3000").
fn split_addr(s: &str) -> Option<(String, u16)> {
    let (addr, port) = s.rsplit_once(':')?;
    let port = port.parse::<u16>().ok()?;
    Some((addr.trim_start_matches('[').trim_end_matches(']').to_string(), port))
}

/// Interpreta `lsof -nP -iTCP -sTCP:LISTEN -Fpcn` (macOS y Linux).
pub fn parse_lsof(out: &str) -> Vec<(u32, String, String, u16)> {
    let mut res = vec![];
    let (mut pid, mut name) = (0u32, String::new());
    for line in out.lines() {
        let (tag, rest) = line.split_at(line.len().min(1));
        match tag {
            "p" => pid = rest.parse().unwrap_or(0),
            "c" => name = rest.to_string(),
            "n" => {
                // Solo la dirección local (si hubiera "->" sería una conexión, no un listen).
                if let Some((addr, port)) = split_addr(rest.split("->").next().unwrap_or(rest)) {
                    if pid != 0 {
                        res.push((pid, name.clone(), addr, port));
                    }
                }
            }
            _ => {}
        }
    }
    res
}

/// Interpreta `netstat -ano -p TCP` y `-p TCPv6` (Windows). Un socket en
/// escucha tiene la dirección remota en cero; así no depende del idioma de
/// Windows ("LISTENING", "ESCUCHANDO"…).
pub fn parse_netstat(out: &str) -> Vec<(u32, String, String, u16)> {
    let mut res = vec![];
    for line in out.lines() {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 5 || !cols[0].eq_ignore_ascii_case("TCP") {
            continue;
        }
        let remote = cols[2];
        if !(remote == "0.0.0.0:0" || remote == "[::]:0") {
            continue;
        }
        let Ok(pid) = cols[cols.len() - 1].parse::<u32>() else { continue };
        if pid == 0 {
            continue;
        }
        if let Some((addr, port)) = split_addr(cols[1]) {
            res.push((pid, String::new(), addr, port));
        }
    }
    res
}

fn raw_listeners() -> Result<Vec<(u32, String, String, u16)>, String> {
    if cfg!(windows) {
        let o = crate::proc::quiet("netstat").args(["-ano"]).output().map_err(|e| e.to_string())?;
        Ok(parse_netstat(&String::from_utf8_lossy(&o.stdout)))
    } else {
        let bin = ["/usr/sbin/lsof", "/usr/bin/lsof", "/bin/lsof"].into_iter().find(|p| Path::new(p).exists()).unwrap_or("lsof");
        let o = crate::proc::quiet(bin).args(["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpcn"]).output().map_err(|e| format!("lsof: {e}"))?;
        Ok(parse_lsof(&String::from_utf8_lossy(&o.stdout)))
    }
}

/// Une los resultados por proceso y puerto (IPv4 e IPv6 cuentan como uno).
fn merge(raw: Vec<(u32, String, String, u16)>) -> Vec<(u32, String, String, u16)> {
    let mut seen = HashSet::new();
    let mut out = vec![];
    for r in raw {
        if seen.insert((r.0, r.3)) {
            out.push(r);
        }
    }
    out.sort_by_key(|r| (r.3, r.0));
    out
}

/// Procesos escuchando en puertos TCP locales, con su carpeta y sus padres.
#[tauri::command(async)]
pub fn ports_list() -> Result<Vec<Listener>, String> {
    let raw = merge(raw_listeners()?);
    let mut sys = System::new().map_err(|e| e.to_string())?;
    sys.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing());
    let pids: Vec<Pid> = raw.iter().map(|r| Pid::from_u32(r.0)).collect();
    sys.refresh_processes_specifics(
        ProcessesToUpdate::Some(&pids),
        false,
        ProcessRefreshKind::nothing().with_cwd(UpdateKind::Always).with_cmd(UpdateKind::Always),
    );
    let procs = sys.processes();
    Ok(raw
        .into_iter()
        .map(|(pid, name, addr, port)| {
            let p = procs.get(&Pid::from_u32(pid));
            let mut ancestors = vec![];
            let mut cur = p.and_then(|p| p.parent());
            while let Some(pp) = cur {
                if ancestors.len() >= 16 || ancestors.contains(&pp.as_u32()) {
                    break;
                }
                ancestors.push(pp.as_u32());
                cur = procs.get(&pp).and_then(|x| x.parent());
            }
            let cmd: String = p
                .map(|p| p.cmd().iter().map(|s| s.to_string_lossy()).collect::<Vec<_>>().join(" "))
                .unwrap_or_default()
                .chars()
                .take(300)
                .collect();
            Listener {
                port,
                addr,
                pid,
                name: if name.is_empty() { p.map(|p| p.name().to_string_lossy().into_owned()).unwrap_or_default() } else { name },
                cwd: p.and_then(|p| p.cwd()).map(|c| c.to_string_lossy().into_owned()).filter(|c| !c.is_empty() && c != "/"),
                cmd,
                ancestors,
            }
        })
        .collect())
}

/// Termina un proceso que escucha en un puerto. Solo se aceptan procesos que
/// de verdad están escuchando ahora (no cualquier PID).
#[tauri::command(async)]
pub fn ports_kill(pid: u32) -> Result<(), String> {
    if pid == std::process::id() {
        return Err("ese es Terminal Morph".into());
    }
    if !raw_listeners()?.iter().any(|r| r.0 == pid) {
        return Err("ese proceso ya no está escuchando en ningún puerto".into());
    }
    kill_pid(pid)
}

pub fn kill_pid(pid: u32) -> Result<(), String> {
    let mut sys = System::new().map_err(|e| e.to_string())?;
    let p = Pid::from_u32(pid);
    sys.refresh_processes_specifics(ProcessesToUpdate::Some(&[p]), true, ProcessRefreshKind::nothing());
    let proc_ = sys.process(p).ok_or("el proceso ya terminó")?;
    // Primero amable (SIGTERM); si el sistema no lo tiene, a la fuerza.
    if proc_.kill_with(sysinfo::Signal::Term).unwrap_or_else(|| proc_.kill()) {
        Ok(())
    } else {
        Err("no se pudo terminar el proceso (¿es de otro usuario?)".into())
    }
}

/// ¿Es una dirección local (para abrirla en el navegador sin riesgo)?
pub fn is_local_url(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("http://").or_else(|| url.strip_prefix("https://")) else { return false };
    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host = match host.rsplit_once(':') {
        Some((h, p)) if p.chars().all(|c| c.is_ascii_digit()) && !h.is_empty() => h,
        _ => host,
    };
    matches!(host, "localhost" | "127.0.0.1" | "[::1]" | "0.0.0.0") && !url.chars().any(|c| c.is_whitespace() || c == '"')
}

/// Abre una dirección local (http://localhost:PUERTO) en el navegador.
#[tauri::command(async)]
pub fn open_local_url(url: String) -> Result<(), String> {
    if !is_local_url(&url) {
        return Err("solo se abren direcciones locales".into());
    }
    let r = if cfg!(target_os = "macos") {
        crate::proc::quiet("open").arg(&url).spawn()
    } else if cfg!(windows) {
        crate::proc::quiet("explorer").arg(&url).spawn()
    } else {
        crate::proc::quiet("xdg-open").arg(&url).spawn()
    };
    r.map(|_| ()).map_err(|e| e.to_string())
}

// ---------- Árbol de procesos ----------

/// Hijos, nietos… de `roots` (sin incluir a los propios `roots`).
pub fn descendants(parents: &HashMap<u32, u32>, roots: &[u32]) -> Vec<u32> {
    let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
    for (&pid, &pp) in parents {
        children.entry(pp).or_default().push(pid);
    }
    let mut out = vec![];
    let mut stack: Vec<u32> = roots.to_vec();
    let mut seen: HashSet<u32> = roots.iter().copied().collect();
    while let Some(p) = stack.pop() {
        for &c in children.get(&p).map(|v| v.as_slice()).unwrap_or(&[]) {
            if seen.insert(c) {
                out.push(c);
                stack.push(c);
            }
        }
    }
    out
}

/// ¿`path` está dentro de `dir`? (compara por componentes, no por texto)
fn inside(path: &Path, dir: &Path) -> bool {
    path.starts_with(dir)
}

/// Termina los procesos de una sesión: `pids` (los shells de sus paneles) y
/// todos sus descendientes, más (si se da `dir`, que debe ser una copia
/// aislada en `.morph-worktrees`) los procesos que quedaron corriendo dentro
/// de esa carpeta aunque se hayan separado del árbol (servidores con nohup…).
/// Primero SIGTERM; a los 1.5 s, SIGKILL a los que sigan vivos.
#[tauri::command(async)]
pub fn kill_session_procs(pids: Vec<u32>, dir: Option<String>) -> Result<u32, String> {
    let dir = dir.filter(|d| d.contains(".morph-worktrees")).map(std::path::PathBuf::from);
    let mut sys = System::new().map_err(|e| e.to_string())?;
    let kind = if dir.is_some() { ProcessRefreshKind::nothing().with_cwd(UpdateKind::Always) } else { ProcessRefreshKind::nothing() };
    sys.refresh_processes_specifics(ProcessesToUpdate::All, true, kind);
    let me = std::process::id();
    // Nunca tocar a Terminal Morph ni a sus padres.
    let mut protected: HashSet<u32> = HashSet::from([me]);
    let mut cur = sys.process(Pid::from_u32(me)).and_then(|p| p.parent());
    while let Some(p) = cur {
        if !protected.insert(p.as_u32()) {
            break;
        }
        cur = sys.process(p).and_then(|x| x.parent());
    }
    let parents: HashMap<u32, u32> = sys.processes().iter().filter_map(|(pid, p)| p.parent().map(|pp| (pid.as_u32(), pp.as_u32()))).collect();
    let roots: Vec<u32> = pids.into_iter().filter(|p| !protected.contains(p)).collect();
    // Orden: de las hojas hacia la raíz (los hijos reciben la señal antes que su padre).
    let mut targets: Vec<u32> = descendants(&parents, &roots);
    targets.reverse();
    targets.extend(&roots);
    if let Some(d) = &dir {
        let strays: Vec<u32> = sys.processes().iter().filter(|(_, p)| p.cwd().is_some_and(|c| inside(c, d))).map(|(pid, _)| pid.as_u32()).collect();
        for pid in strays {
            if !targets.contains(&pid) {
                let mut sub = descendants(&parents, &[pid]);
                sub.reverse();
                targets.extend(sub);
                targets.push(pid);
            }
        }
    }
    let mut seen = HashSet::new();
    targets.retain(|p| !protected.contains(p) && seen.insert(*p));
    // Se recuerda la hora de inicio para no matar a un proceso nuevo que reciclara el PID.
    let started: Vec<(u32, u64)> = targets
        .iter()
        .filter_map(|&p| sys.process(Pid::from_u32(p)).map(|x| (p, x.start_time())))
        .collect();
    for &(p, _) in &started {
        if let Some(x) = sys.process(Pid::from_u32(p)) {
            if x.kill_with(sysinfo::Signal::Term).is_none() {
                x.kill(); // Windows: no hay SIGTERM
            }
        }
    }
    let n = started.len() as u32;
    if n > 0 {
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(1500));
            let Ok(mut sys) = System::new() else { return };
            let pids: Vec<Pid> = started.iter().map(|(p, _)| Pid::from_u32(*p)).collect();
            sys.refresh_processes_specifics(ProcessesToUpdate::Some(&pids), true, ProcessRefreshKind::nothing());
            for (p, t) in started {
                if let Some(x) = sys.process(Pid::from_u32(p)) {
                    if x.start_time() == t {
                        x.kill();
                    }
                }
            }
        });
    }
    Ok(n)
}

// ---------- Contexto para los agentes ----------

fn git_text(dir: &str, args: &[&str]) -> String {
    crate::proc::quiet(crate::tools::git_binary())
        .arg("-C")
        .arg(dir)
        .args(args)
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
        .unwrap_or_default()
}

/// Recorta un texto largo dejando aviso de cuánto se quitó.
pub fn clip(text: &str, max: usize) -> String {
    if text.len() <= max {
        return text.to_string();
    }
    let mut cut = max;
    while !text.is_char_boundary(cut) {
        cut -= 1;
    }
    format!("{}\n… ({} bytes más recortados)", &text[..cut], text.len() - cut)
}

/// Lo que se mete en una instrucción con @git-diff, @git-status o @tree.
#[tauri::command(async)]
pub fn context_snippet(dir: String, kind: String) -> Result<String, String> {
    match kind.as_str() {
        "git-diff" => {
            let mut d = git_text(&dir, &["diff", "HEAD", "--stat", "--patch", "--no-color"]);
            let untracked = git_text(&dir, &["ls-files", "--others", "--exclude-standard"]);
            if !untracked.trim().is_empty() {
                d.push_str("\n# Archivos nuevos sin seguimiento:\n");
                d.push_str(&untracked);
            }
            Ok(clip(d.trim(), 60_000))
        }
        "git-status" => Ok(clip(git_text(&dir, &["status", "--short", "--branch"]).trim(), 20_000)),
        "tree" => {
            let files = git_text(&dir, &["ls-files", "--cached", "--others", "--exclude-standard"]);
            let list: Vec<String> = if files.trim().is_empty() {
                // No es repo de git: dos niveles de carpetas.
                let mut out = vec![];
                walk(Path::new(&dir), Path::new(&dir), 0, &mut out);
                out
            } else {
                files.lines().map(String::from).collect()
            };
            let n = list.len();
            let mut text = list.into_iter().take(800).collect::<Vec<_>>().join("\n");
            if n > 800 {
                text.push_str(&format!("\n… y {} archivos más", n - 800));
            }
            Ok(text)
        }
        _ => Err(format!("contexto desconocido: @{kind}")),
    }
}

fn walk(root: &Path, dir: &Path, depth: usize, out: &mut Vec<String>) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    let mut entries: Vec<_> = rd.filter_map(|e| e.ok()).collect();
    entries.sort_by_key(|e| e.file_name());
    for e in entries {
        let name = e.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') || name == "node_modules" || name == "target" {
            continue;
        }
        let path = e.path();
        let rel = path.strip_prefix(root).unwrap_or(&path).to_string_lossy().replace('\\', "/");
        let is_dir = e.file_type().map(|t| t.is_dir()).unwrap_or(false);
        out.push(if is_dir { format!("{rel}/") } else { rel });
        if is_dir && depth < 1 && out.len() < 800 {
            walk(root, &path, depth + 1, out);
        }
    }
}

// ---------- Archivos .env ----------

#[derive(Serialize, Debug, PartialEq)]
pub struct EnvVar {
    pub key: String,
    pub value: String,
}

#[derive(Serialize, Debug)]
pub struct EnvFile {
    pub name: String,
    /// Plantilla (.env.example, .env.sample, .env.template): sin secretos reales.
    pub example: bool,
    pub vars: Vec<EnvVar>,
}

#[derive(Serialize, Debug)]
pub struct EnvInfo {
    pub dir: String,
    pub files: Vec<EnvFile>,
    /// Claves de la plantilla que no están en .env ni en .env.local.
    pub missing: Vec<String>,
}

/// Lee un .env: KEY=valor, con "export", comillas y comentarios.
pub fn parse_env(text: &str) -> Vec<EnvVar> {
    let mut out = vec![];
    for line in text.lines() {
        let l = line.trim();
        if l.is_empty() || l.starts_with('#') {
            continue;
        }
        let l = l.strip_prefix("export ").unwrap_or(l).trim_start();
        let Some((k, v)) = l.split_once('=') else { continue };
        let k = k.trim();
        if k.is_empty() || !k.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.' || c == '-') {
            continue;
        }
        let v = v.trim();
        let value = if (v.starts_with('"') && v.ends_with('"') && v.len() >= 2) || (v.starts_with('\'') && v.ends_with('\'') && v.len() >= 2) {
            v[1..v.len() - 1].to_string()
        } else {
            // Sin comillas, " # comentario" al final no es parte del valor.
            v.split(" #").next().unwrap_or(v).trim_end().to_string()
        };
        out.push(EnvVar { key: k.to_string(), value });
    }
    out
}

pub fn is_env_name(n: &str) -> bool {
    n == ".env" || (n.starts_with(".env.") && n.len() > 5 && !n.ends_with(".swp") && !n.ends_with('~'))
}

fn is_example(n: &str) -> bool {
    matches!(n, ".env.example" | ".env.sample" | ".env.template" | ".env.dist" | ".env.defaults")
}

/// Claves de las plantillas que faltan en .env y .env.local.
pub fn missing_keys(files: &[EnvFile]) -> Vec<String> {
    let examples: Vec<&EnvFile> = files.iter().filter(|f| f.example).collect();
    if examples.is_empty() {
        return vec![];
    }
    let have: HashSet<&str> = files
        .iter()
        .filter(|f| f.name == ".env" || f.name == ".env.local")
        .flat_map(|f| f.vars.iter().map(|v| v.key.as_str()))
        .collect();
    let mut miss: Vec<String> = vec![];
    for f in examples {
        for v in &f.vars {
            if !have.contains(v.key.as_str()) && !miss.contains(&v.key) {
                miss.push(v.key.clone());
            }
        }
    }
    miss
}

/// Archivos .env de una carpeta (no se sube a las carpetas de arriba).
#[tauri::command(async)]
pub fn env_scan(dir: String) -> Result<EnvInfo, String> {
    let mut files = vec![];
    let rd = std::fs::read_dir(&dir).map_err(|e| e.to_string())?;
    let mut names: Vec<String> = rd
        .filter_map(|e| e.ok())
        .filter(|e| e.file_type().map(|t| t.is_file() || t.is_symlink()).unwrap_or(false))
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| is_env_name(n))
        .collect();
    names.sort_by_key(|n| (n != ".env", n != ".env.local", is_example(n), n.clone()));
    for name in names.into_iter().take(20) {
        let path = Path::new(&dir).join(&name);
        let Ok(meta) = std::fs::metadata(&path) else { continue };
        if meta.len() > 256 * 1024 {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(&path) else { continue };
        files.push(EnvFile { example: is_example(&name), vars: parse_env(&text), name });
    }
    let missing = missing_keys(&files);
    Ok(EnvInfo { dir, files, missing })
}

// ---------- Logs en vivo ----------

#[derive(Default)]
pub struct LogState {
    next: AtomicU32,
    children: Mutex<HashMap<u32, Child>>,
}

fn pump<R: Read + Send + 'static>(r: R, ch: Channel<String>) {
    std::thread::spawn(move || {
        let mut reader = BufReader::new(r);
        let mut buf = Vec::new();
        loop {
            buf.clear();
            match reader.read_until(b'\n', &mut buf) {
                Ok(0) | Err(_) => break,
                Ok(_) => {
                    let line = String::from_utf8_lossy(&buf).trim_end_matches(['\n', '\r']).to_string();
                    if ch.send(line).is_err() {
                        break;
                    }
                }
            }
        }
    });
}

/// Sigue los logs de un contenedor (`docker logs -f`). Cada línea llega por el canal.
#[tauri::command(async)]
pub fn logs_docker(state: tauri::State<'_, LogState>, container: String, tail: Option<u32>, on_line: Channel<String>) -> Result<u32, String> {
    if container.is_empty() || container.starts_with('-') {
        return Err("contenedor inválido".into());
    }
    let bin = crate::docker::docker_binary().ok_or("docker no está instalado")?;
    let mut child = crate::proc::quiet(bin)
        .args(["logs", "-f", "--tail", &tail.unwrap_or(1000).to_string(), &container])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    if let Some(o) = child.stdout.take() {
        pump(o, on_line.clone());
    }
    if let Some(e) = child.stderr.take() {
        pump(e, on_line);
    }
    let id = state.next.fetch_add(1, Ordering::Relaxed) + 1;
    state.children.lock().unwrap().insert(id, child);
    Ok(id)
}

#[tauri::command(async)]
pub fn logs_stop(state: tauri::State<'_, LogState>, id: u32) {
    if let Some(mut c) = state.children.lock().unwrap().remove(&id) {
        let _ = c.kill();
        let _ = c.wait();
    }
}

pub fn logs_close_all(state: &LogState) {
    for (_, mut c) in state.children.lock().unwrap().drain() {
        let _ = c.kill();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lee_lsof() {
        let out = "p501\ncnode\nf23\nn*:3000\nf24\nn[::1]:3000\np77\ncpython3\nf3\nn127.0.0.1:8000\n";
        let r = merge(parse_lsof(out));
        assert_eq!(r, vec![(501, "node".into(), "*".into(), 3000), (77, "python3".into(), "127.0.0.1".into(), 8000)]);
    }

    #[test]
    fn lee_netstat_en_cualquier_idioma() {
        let out = "\r\nConexiones activas\r\n\r\n  Proto  Dirección local   Dirección remota  Estado       PID\r\n  TCP    0.0.0.0:135       0.0.0.0:0         ESCUCHANDO   1012\r\n  TCP    127.0.0.1:5173    0.0.0.0:0         LISTENING    4242\r\n  TCP    10.0.0.2:50123    1.2.3.4:443       ESTABLISHED  99\r\n  TCP    [::]:5173         [::]:0            LISTENING    4242\r\n  UDP    0.0.0.0:5353      *:*                            7\r\n";
        let r = merge(parse_netstat(out));
        assert_eq!(r.len(), 2);
        assert_eq!(r[0].3, 135);
        assert_eq!((r[1].0, r[1].3), (4242, 5173));
    }

    #[test]
    fn solo_urls_locales() {
        assert!(is_local_url("http://localhost:3000"));
        assert!(is_local_url("http://127.0.0.1:8000/admin"));
        assert!(is_local_url("http://[::1]:5173/"));
        assert!(!is_local_url("http://evil.com"));
        assert!(!is_local_url("http://localhost.evil.com:80"));
        assert!(!is_local_url("file:///etc/passwd"));
        assert!(!is_local_url("http://localhost:3000/\" & calc"));
    }

    #[test]
    fn arbol_de_procesos() {
        let parents = HashMap::from([(2, 1), (3, 2), (4, 2), (5, 99), (6, 3)]);
        let mut d = descendants(&parents, &[2]);
        d.sort();
        assert_eq!(d, vec![3, 4, 6]);
        assert!(descendants(&parents, &[7]).is_empty());
    }

    #[test]
    fn recorta_sin_romper_letras() {
        assert_eq!(clip("hola", 10), "hola");
        let c = clip("ñññññ", 3);
        assert!(c.starts_with("ñ\n…"));
    }

    #[test]
    fn mata_un_hijo_y_su_nieto() {
        if cfg!(windows) {
            return;
        }
        let mut child = std::process::Command::new("sh").args(["-c", "sleep 30 & sleep 30; wait"]).spawn().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(200));
        let n = kill_session_procs(vec![child.id()], None).unwrap();
        assert!(n >= 3, "debió terminar sh y sus dos sleep, terminó {n}");
        let st = child.wait().unwrap();
        assert!(!st.success());
    }

    #[test]
    fn lee_env_y_faltantes() {
        let v = parse_env("# comentario\nexport API_KEY=\"abc 123\"\nDB_URL=postgres://x # nota\nEMPTY=\nmal linea\n");
        assert_eq!(v, vec![
            EnvVar { key: "API_KEY".into(), value: "abc 123".into() },
            EnvVar { key: "DB_URL".into(), value: "postgres://x".into() },
            EnvVar { key: "EMPTY".into(), value: "".into() },
        ]);
        let files = vec![
            EnvFile { name: ".env".into(), example: false, vars: parse_env("A=1\n") },
            EnvFile { name: ".env.local".into(), example: false, vars: parse_env("B=2\n") },
            EnvFile { name: ".env.example".into(), example: true, vars: parse_env("A=\nB=\nC=\n") },
        ];
        assert_eq!(missing_keys(&files), vec!["C".to_string()]);
        assert!(is_env_name(".env.production") && !is_env_name(".envrc") && !is_env_name(".env."));
    }
}

#[cfg(test)]
mod live {
    #[test]
    #[ignore = "necesita lsof o netstat"]
    fn ve_su_propio_puerto() {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        let list = super::ports_list().unwrap();
        let me = list.iter().find(|x| x.port == port).expect("no aparece el puerto");
        assert_eq!(me.pid, std::process::id());
        assert!(me.cwd.is_some());
        assert!(!me.ancestors.is_empty());
    }
}
