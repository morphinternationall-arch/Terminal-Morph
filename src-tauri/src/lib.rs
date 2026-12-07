mod pty;
mod shell_integration;

pub fn run() {
    tauri::Builder::default()
        .manage(pty::PtyState::default())
        .invoke_handler(tauri::generate_handler![
            pty::pty_spawn,
            pty::pty_write,
            pty::pty_resize,
            pty::pty_kill,
            pty::default_shell,
        ])
        .run(tauri::generate_context!())
        .expect("no se pudo iniciar Terminal Morph");
}
