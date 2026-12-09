//! Contraseñas SSH guardadas en el Llavero de macOS (o el Administrador de
//! credenciales de Windows). La contraseña nunca vuelve a la interfaz: Rust la
//! escribe directo en el shell cuando ssh la pide.

use crate::pty::{self, PtyState};
use tauri::State;

const SERVICE: &str = "Terminal Morph SSH";

fn entry(host: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, host).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn ssh_password_set(host: String, password: String) -> Result<(), String> {
    if password.is_empty() {
        return Err("la contraseña está vacía".into());
    }
    entry(&host)?.set_password(&password).map_err(|e| format!("no se pudo guardar en el Llavero: {e}"))
}

#[tauri::command(async)]
pub fn ssh_password_delete(host: String) -> Result<(), String> {
    match entry(&host)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

/// Hosts de la lista que tienen contraseña guardada.
#[tauri::command(async)]
pub fn ssh_password_hosts(hosts: Vec<String>) -> Vec<String> {
    hosts.into_iter().filter(|h| entry(h).and_then(|e| e.get_password().map_err(|e| e.to_string())).is_ok()).collect()
}

/// Escribe la contraseña guardada (y Enter) en el shell `id`.
#[tauri::command(async)]
pub fn ssh_password_fill(state: State<'_, PtyState>, id: u32, host: String) -> Result<(), String> {
    let pass = entry(&host)?.get_password().map_err(|e| format!("sin contraseña guardada: {e}"))?;
    let mut bytes = pass.into_bytes();
    bytes.push(b'\r');
    let r = pty::write_bytes(&state, id, &bytes);
    bytes.iter_mut().for_each(|b| *b = 0);
    r
}
