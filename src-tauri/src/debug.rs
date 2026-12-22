//! Depurador: conecta la interfaz con el programa que se está depurando.
//!
//! El programa corre en una terminal del panel del depurador. Aquí solo se
//! pasan mensajes de texto entre él y la interfaz:
//! - Python: `morph_dbg.py` se conecta a un puerto local con una clave de un
//!   solo uso, y manda un JSON por línea.
//! - Node (JS y TS): `morph_dbg.cjs` abre el inspector que Node ya trae y deja
//!   su dirección en un archivo; nos conectamos ahí por WebSocket.
//!
//! La interfaz no puede abrir el WebSocket ella misma: su CSP no lo permite.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::ipc::Channel;
use tauri::Manager;
use tungstenite::protocol::{Role, WebSocketConfig};
use tungstenite::{Message, WebSocket};

const PY: &str = include_str!("../debug/morph_dbg.py");
const NODE: &str = include_str!("../debug/morph_dbg.cjs");

/// Avisos propios, distinguibles de los mensajes del programa.
const CONNECTED: &str = r#"{"morph":"connected"}"#;
const CLOSED: &str = r#"{"morph":"closed"}"#;

enum Link {
    Waiting,
    Lines(TcpStream),
    Ws(WebSocket<TcpStream>),
}

struct Conn {
    link: Mutex<Link>,
    stop: AtomicBool,
}

impl Conn {
    fn send(&self, msg: String) -> Result<(), String> {
        match &mut *self.link.lock().unwrap() {
            Link::Waiting => Err("el programa todavía no se conecta".into()),
            Link::Lines(s) => s.write_all((msg + "\n").as_bytes()).map_err(|e| e.to_string()),
            Link::Ws(ws) => ws.send(Message::text(msg)).map_err(|e| e.to_string()),
        }
    }

    fn close(&self) {
        self.stop.store(true, Ordering::Relaxed);
        match &*self.link.lock().unwrap() {
            Link::Waiting => {}
            Link::Lines(s) => drop(s.shutdown(Shutdown::Both)),
            Link::Ws(ws) => drop(ws.get_ref().shutdown(Shutdown::Both)),
        }
    }

    fn stopped(&self) -> bool {
        self.stop.load(Ordering::Relaxed)
    }
}

#[derive(Default)]
pub struct DebugState {
    next: AtomicU32,
    conns: Mutex<HashMap<u32, Arc<Conn>>>,
}

#[derive(serde::Serialize)]
pub struct Started {
    id: u32,
    /// Variables para la terminal donde va a correr el programa.
    env: HashMap<String, String>,
}

/// Clave difícil de adivinar (RandomState toma su semilla del sistema).
fn secret() -> String {
    use std::hash::{BuildHasher, Hasher};
    (0..2).map(|_| format!("{:016x}", std::collections::hash_map::RandomState::new().build_hasher().finish())).collect()
}

/// Un `--require` para NODE_OPTIONS: la ruta va entre comillas porque la
/// carpeta de datos en macOS trae un espacio ("Application Support").
fn node_require(path: &Path) -> String {
    // inspect-publish-uid: sin el aviso "Debugger listening on…" en la terminal.
    format!("--inspect-publish-uid=http --require \"{}\"", path.to_string_lossy().replace('\\', "/").replace('"', "\\\""))
}

/// Espera a que `morph_dbg.py` se conecte con la clave correcta.
fn accept(listener: &TcpListener, key: &str, conn: &Conn) -> Option<(TcpStream, BufReader<TcpStream>)> {
    listener.set_nonblocking(true).ok()?;
    while !conn.stopped() {
        let Ok((s, _)) = listener.accept() else {
            std::thread::sleep(Duration::from_millis(40));
            continue;
        };
        let hello = || -> Option<BufReader<TcpStream>> {
            s.set_nonblocking(false).ok()?;
            s.set_nodelay(true).ok()?;
            s.set_read_timeout(Some(Duration::from_secs(3))).ok()?;
            let mut r = BufReader::new(s.try_clone().ok()?);
            let mut line = String::new();
            std::io::Read::take(&mut r, 200).read_line(&mut line).ok()?;
            let v: serde_json::Value = serde_json::from_str(&line).ok()?;
            s.set_read_timeout(None).ok()?;
            (v["key"] == key).then_some(r)
        };
        if let Some(r) = hello() {
            return Some((s, r));
        }
    }
    None
}

/// Espera a que Node deje la dirección de su inspector y se conecta.
fn attach(file: &Path, conn: &Conn) -> Option<(WebSocket<TcpStream>, WebSocket<TcpStream>)> {
    let url = loop {
        if conn.stopped() {
            return None;
        }
        match std::fs::read_to_string(file) {
            Ok(t) if t.ends_with('\n') => break t.trim().to_string(),
            _ => std::thread::sleep(Duration::from_millis(40)),
        }
    };
    let _ = std::fs::remove_file(file);
    let host = url.strip_prefix("ws://")?.split('/').next()?;
    let s = TcpStream::connect(host).ok()?;
    s.set_nodelay(true).ok()?;
    // Los mapas de código fuente llegan dentro de los mensajes y pueden ser grandes.
    let config = WebSocketConfig::default().max_message_size(None).max_frame_size(None);
    let (reader, _) = tungstenite::client::client_with_config(&url, s, Some(config)).ok()?;
    let writer = WebSocket::from_raw_socket(reader.get_ref().try_clone().ok()?, Role::Client, None);
    Some((reader, writer))
}

fn serve_lines(conn: &Conn, listener: TcpListener, key: &str, send: &dyn Fn(String) -> bool) {
    let Some((s, reader)) = accept(&listener, key, conn) else { return };
    drop(listener);
    *conn.link.lock().unwrap() = Link::Lines(s);
    if !send(CONNECTED.into()) {
        return;
    }
    for line in reader.lines() {
        let Ok(line) = line else { break };
        if !send(line) {
            break;
        }
    }
}

fn serve_ws(conn: &Conn, file: &Path, send: &dyn Fn(String) -> bool) {
    let Some((mut reader, writer)) = attach(file, conn) else { return };
    *conn.link.lock().unwrap() = Link::Ws(writer);
    if !send(CONNECTED.into()) {
        return;
    }
    loop {
        match reader.read() {
            Ok(Message::Text(m)) => {
                if !send(m.to_string()) {
                    break;
                }
            }
            Ok(Message::Close(_)) | Err(_) => break,
            Ok(_) => {}
        }
    }
}

/// Carpeta para archivos de paso que solo el usuario puede ver.
fn run_dir(data: &Path) -> std::io::Result<PathBuf> {
    let dir = data.join("run");
    std::fs::create_dir_all(&dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700))?;
    }
    Ok(dir)
}

fn start(state: &DebugState, data: &Path, kind: &str, target: String, send: impl Fn(String) -> bool + Send + 'static) -> Result<Started, String> {
    let err = |e: std::io::Error| format!("no se pudo preparar el depurador: {e}");
    std::fs::create_dir_all(data).map_err(err)?;
    let id = state.next.fetch_add(1, Ordering::Relaxed) + 1;
    let conn = Arc::new(Conn { link: Mutex::new(Link::Waiting), stop: AtomicBool::new(false) });
    let mut env = HashMap::new();
    let c = conn.clone();
    let finish = move |c: &Conn, send: &dyn Fn(String) -> bool| {
        c.close();
        send(CLOSED.into());
    };
    if kind == "python" {
        let script = data.join("morph_dbg.py");
        crate::shell_integration::write_if_changed(&script, PY).map_err(err)?;
        let listener = TcpListener::bind("127.0.0.1:0").map_err(err)?;
        let port = listener.local_addr().map_err(err)?.port();
        let key = secret();
        env.insert("MORPH_DBG".into(), format!("{port}:{key}"));
        env.insert("MORPH_DBG_PY".into(), script.to_string_lossy().into_owned());
        std::thread::spawn(move || {
            serve_lines(&c, listener, &key, &send);
            finish(&c, &send);
        });
    } else {
        let script = data.join("morph_dbg.cjs");
        crate::shell_integration::write_if_changed(&script, NODE).map_err(err)?;
        let file = run_dir(data).map_err(err)?.join(secret());
        env.insert("MORPH_DBG_NODE".into(), node_require(&script));
        env.insert("MORPH_DBG_FILE".into(), file.to_string_lossy().into_owned());
        env.insert("MORPH_DBG_TARGET".into(), target);
        std::thread::spawn(move || {
            serve_ws(&c, &file, &send);
            let _ = std::fs::remove_file(&file);
            finish(&c, &send);
        });
    }
    state.conns.lock().unwrap().insert(id, conn);
    Ok(Started { id, env })
}

#[tauri::command(async)]
pub fn debug_start(app: tauri::AppHandle, state: tauri::State<'_, DebugState>, kind: String, target: String, on_msg: Channel<String>) -> Result<Started, String> {
    let data = app.path().app_data_dir().map_err(|e| e.to_string())?.join("debug");
    start(&state, &data, &kind, target, move |m| on_msg.send(m).is_ok())
}

// No es async: los mensajes deben salir en el orden en que se mandan.
#[tauri::command]
pub fn debug_send(state: tauri::State<'_, DebugState>, id: u32, msg: String) -> Result<(), String> {
    let conn = state.conns.lock().unwrap().get(&id).cloned().ok_or("la depuración ya terminó")?;
    conn.send(msg)
}

#[tauri::command]
pub fn debug_stop(state: tauri::State<'_, DebugState>, id: u32) {
    if let Some(c) = state.conns.lock().unwrap().remove(&id) {
        c.close();
    }
}

/// Ruta real de cada archivo (sin enlaces simbólicos): así las nombran Node y Python.
#[tauri::command(async)]
pub fn real_paths(paths: Vec<String>) -> Vec<String> {
    paths
        .into_iter()
        .map(|p| match std::fs::canonicalize(&p) {
            Ok(r) => {
                let r = r.to_string_lossy().into_owned();
                // En Windows canonicalize antepone \\?\ (o \\?\UNC\ en carpetas de red).
                match r.strip_prefix(r"\\?\UNC\") {
                    Some(net) => format!(r"\\{net}"),
                    None => r.strip_prefix(r"\\?\").unwrap_or(&r).to_string(),
                }
            }
            Err(_) => p,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::{Child, Stdio};
    use std::sync::mpsc::{channel, Receiver};

    fn dir(name: &str) -> PathBuf {
        // Con un espacio, como "Application Support".
        let d = std::env::temp_dir().join(format!("morph dbg {name} {}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn recv(rx: &Receiver<String>, has: &str) -> String {
        loop {
            let m = rx.recv_timeout(Duration::from_secs(20)).unwrap_or_else(|_| panic!("no llegó {has}"));
            if m.contains(has) {
                return m;
            }
        }
    }

    fn launch(prog: &str, args: &[&str], env: &HashMap<String, String>) -> Option<Child> {
        crate::proc::quiet(prog).args(args).envs(env).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().ok()
    }

    #[test]
    fn se_detiene_en_python() {
        let d = dir("py");
        let file = d.join("hola.py");
        std::fs::write(&file, "x = 41\nx += 1\nprint(x)\n").unwrap();
        let file = file.to_string_lossy().into_owned();
        let state = DebugState::default();
        let (tx, rx) = channel();
        let s = start(&state, &d, "python", file.clone(), move |m| tx.send(m).is_ok()).unwrap();
        // Una conexión sin la clave no se acepta ni estorba a la buena.
        let port = s.env["MORPH_DBG"].split(':').next().unwrap().to_string();
        TcpStream::connect(format!("127.0.0.1:{port}")).unwrap().write_all(b"{\"key\":\"mala\"}\n").unwrap();
        let py = if cfg!(windows) { "python" } else { "python3" };
        // En Windows "python" puede ser solo el acceso directo a la tienda.
        if !crate::proc::quiet(py).arg("--version").output().is_ok_and(|o| o.status.success()) {
            return;
        }
        let Some(mut child) = launch(py, &[&s.env["MORPH_DBG_PY"], &file], &s.env) else { return };
        recv(&rx, "connected");
        let conn = state.conns.lock().unwrap()[&s.id].clone();
        conn.send(serde_json::json!({ "id": 1, "cmd": "breaks", "file": file, "lines": [3] }).to_string()).unwrap();
        conn.send(r#"{"cmd":"start"}"#.into()).unwrap();
        assert!(recv(&rx, "paused").contains("breakpoint"));
        conn.send(r#"{"id":2,"cmd":"eval","frame":0,"text":"x"}"#.into()).unwrap();
        assert!(recv(&rx, r#""id": 2"#).contains("42"));
        conn.send(r#"{"cmd":"continue"}"#.into()).unwrap();
        recv(&rx, "closed");
        assert!(child.wait().unwrap().success());
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn se_conecta_con_node() {
        let d = dir("js");
        let file = d.join("hola.js");
        std::fs::write(&file, "globalThis.x = 42;\n").unwrap();
        let file = file.to_string_lossy().into_owned();
        let state = DebugState::default();
        let (tx, rx) = channel();
        let mut s = start(&state, &d, "node", file.clone(), move |m| tx.send(m).is_ok()).unwrap();
        s.env.insert("NODE_OPTIONS".into(), s.env["MORPH_DBG_NODE"].clone());
        let Some(mut child) = launch("node", &[&file], &s.env) else { return };
        recv(&rx, "connected");
        let conn = state.conns.lock().unwrap()[&s.id].clone();
        conn.send(r#"{"id":1,"method":"Runtime.enable"}"#.into()).unwrap();
        conn.send(r#"{"id":2,"method":"Runtime.runIfWaitingForDebugger"}"#.into()).unwrap();
        recv(&rx, "executionContextDestroyed");
        conn.close();
        assert!(child.wait().unwrap().success());
        assert_eq!(std::fs::read_dir(d.join("run")).unwrap().count(), 0);
        let _ = std::fs::remove_dir_all(d);
    }
}
