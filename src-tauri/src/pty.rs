//! Pseudo-terminales (PTY): cada panel de la interfaz es un shell real.
//!
//! La salida del shell se manda al frontend como bytes crudos por un
//! `Channel`, que es más rápido que los eventos JSON cuando un comando
//! imprime miles de líneas.

use portable_pty::{native_pty_system, Child, MasterPty, PtySize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::shell_integration;

struct Session {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn Child + Send + Sync>,
}

#[derive(Default)]
pub struct PtyState {
    next_id: AtomicU32,
    sessions: Arc<Mutex<HashMap<u32, Session>>>,
}

#[derive(Clone, serde::Serialize)]
struct ExitPayload {
    id: u32,
}

/// Shell del usuario: $SHELL (zsh por defecto en macOS) o PowerShell en Windows.
#[tauri::command]
pub fn default_shell() -> String {
    if cfg!(windows) {
        return "powershell.exe".into();
    }
    std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into())
}

fn home_dir_env() -> Option<std::ffi::OsString> {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
}

fn home_dir() -> Option<PathBuf> {
    home_dir_env().map(PathBuf::from)
}

#[tauri::command(async)]
pub fn pty_spawn(
    app: AppHandle,
    state: State<'_, PtyState>,
    on_data: Channel<InvokeResponseBody>,
    cols: u16,
    rows: u16,
    cwd: Option<String>,
    highlight: Option<bool>,
    underline: Option<bool>,
    input_color: Option<String>,
    shell: Option<String>,
) -> Result<u32, String> {
    let pair = native_pty_system()
        .openpty(PtySize { rows: rows.max(1), cols: cols.max(1), pixel_width: 0, pixel_height: 0 })
        .map_err(|e| format!("no se pudo abrir el PTY: {e}"))?;

    let data_dir = app.path().app_data_dir().ok();
    let style = shell_integration::InputStyle {
        highlight: highlight.unwrap_or(true),
        underline: underline.unwrap_or(false),
        color: input_color.unwrap_or_else(|| "magenta".into()),
    };
    // Shell elegido en Ajustes (si existe), si no el del sistema.
    let shell = shell.filter(|s| !s.trim().is_empty() && (Path::new(s.trim()).is_file() || !s.contains(['/', '\\']))).map(|s| s.trim().to_string());
    let mut cmd = shell_integration::build_command(&shell.unwrap_or_else(default_shell), &style, data_dir);
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd.env("TERM_PROGRAM", "TerminalMorph");
    cmd.env("TERM_PROGRAM_VERSION", env!("CARGO_PKG_VERSION"));
    if !cfg!(windows) && std::env::var_os("LANG").is_none() {
        cmd.env("LANG", "es_MX.UTF-8");
    }
    let dir = cwd.map(PathBuf::from).filter(|p| p.is_dir()).or_else(home_dir);
    if let Some(dir) = dir {
        cmd.cwd(dir);
    }

    let child = pair.slave.spawn_command(cmd).map_err(|e| format!("no se pudo iniciar el shell: {e}"))?;
    drop(pair.slave);

    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;

    let id = state.next_id.fetch_add(1, Ordering::Relaxed) + 1;
    state.sessions.lock().unwrap().insert(id, Session { master: pair.master, writer, child });

    let sessions = state.sessions.clone();
    std::thread::Builder::new()
        .name(format!("pty-{id}"))
        .spawn(move || {
            let mut buf = vec![0u8; 64 * 1024];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        if on_data.send(InvokeResponseBody::Raw(buf[..n].to_vec())).is_err() {
                            break;
                        }
                    }
                }
            }
            // Se saca la sesión soltando el candado ANTES de esperar al proceso:
            // así escribir o cerrar otros paneles nunca se queda bloqueado.
            let session = sessions.lock().unwrap().remove(&id);
            if let Some(mut s) = session {
                let _ = s.child.kill();
                let _ = s.child.wait();
            }
            let _ = app.emit("pty-exit", ExitPayload { id });
        })
        .map_err(|e| e.to_string())?;

    Ok(id)
}

/// Escribe bytes en un shell desde Rust (por ejemplo, una contraseña del Llavero).
pub fn write_bytes(state: &PtyState, id: u32, data: &[u8]) -> Result<(), String> {
    let mut sessions = state.sessions.lock().unwrap();
    let s = sessions.get_mut(&id).ok_or("sesión inexistente")?;
    s.writer.write_all(data).map_err(|e| e.to_string())?;
    s.writer.flush().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn pty_write(state: State<'_, PtyState>, id: u32, data: String) -> Result<(), String> {
    let mut sessions = state.sessions.lock().unwrap();
    let s = sessions.get_mut(&id).ok_or("sesión inexistente")?;
    s.writer.write_all(data.as_bytes()).map_err(|e| e.to_string())?;
    s.writer.flush().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn pty_resize(state: State<'_, PtyState>, id: u32, cols: u16, rows: u16) -> Result<(), String> {
    let sessions = state.sessions.lock().unwrap();
    let s = sessions.get(&id).ok_or("sesión inexistente")?;
    s.master
        .resize(PtySize { rows: rows.max(1), cols: cols.max(1), pixel_width: 0, pixel_height: 0 })
        .map_err(|e| e.to_string())
}

/// Mata el shell y cierra su PTY en un hilo aparte. En Windows (ConPTY) la
/// salida no termina hasta cerrar la pseudoconsola, y cerrarla puede tardar:
/// hacerlo en el hilo principal congelaba la app (y no se podía cerrar).
fn close_session(mut s: Session) {
    let _ = s.child.kill();
    std::thread::spawn(move || {
        let _ = s.child.wait();
        drop(s); // cierra la pseudoconsola: el hilo lector recibe fin de datos
    });
}

#[tauri::command]
pub fn pty_kill(state: State<'_, PtyState>, id: u32) -> Result<(), String> {
    let session = state.sessions.lock().unwrap().remove(&id);
    if let Some(s) = session {
        close_session(s);
    }
    Ok(())
}

/// Al salir de la app: mata todos los shells sin esperar a que cierren.
pub fn close_all(state: &PtyState) {
    let all: Vec<Session> = state.sessions.lock().unwrap().drain().map(|(_, s)| s).collect();
    for s in all {
        close_session(s);
    }
}
