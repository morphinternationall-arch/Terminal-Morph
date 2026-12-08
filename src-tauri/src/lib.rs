mod pty;
mod secrets;
mod shell_integration;
mod tools;

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(pty::PtyState::default())
        .manage(tools::Metrics::default())
        .invoke_handler(tauri::generate_handler![
            pty::pty_spawn,
            pty::pty_write,
            pty::pty_resize,
            pty::pty_kill,
            pty::default_shell,
            tools::list_dir,
            tools::git_status,
            tools::ssh_hosts,
            tools::home_dir,
            tools::system_metrics,
            tools::git_log,
            tools::read_text_file,
            tools::write_text_file,
            secrets::ssh_password_set,
            secrets::ssh_password_delete,
            secrets::ssh_password_hosts,
            secrets::ssh_password_fill,
        ])
        .run(tauri::generate_context!())
        .expect("no se pudo iniciar Terminal Morph");
}
