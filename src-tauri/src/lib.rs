mod agents;
mod docker;
mod local;
mod proc;
mod pty;
mod secrets;
mod shell_integration;
mod system;
mod tools;

/// Desenfoque del fondo (vibrancy) en macOS; en otros sistemas no hace nada.
#[tauri::command]
fn set_blur(window: tauri::WebviewWindow, on: bool) -> bool {
    #[cfg(target_os = "macos")]
    {
        use window_vibrancy::{apply_vibrancy, clear_vibrancy, NSVisualEffectMaterial, NSVisualEffectState};
        return if on {
            apply_vibrancy(&window, NSVisualEffectMaterial::HudWindow, Some(NSVisualEffectState::Active), None).is_ok()
        } else {
            clear_vibrancy(&window).unwrap_or(false)
        };
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (window, on);
        false
    }
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(pty::PtyState::default())
        .manage(tools::Metrics::default())
        .manage(local::LogState::default())
        .invoke_handler(tauri::generate_handler![
            pty::pty_spawn,
            pty::pty_write,
            pty::pty_resize,
            pty::pty_kill,
            pty::default_shell,
            pty::pty_pids,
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
            agents::agents_detect,
            agents::worktree_create,
            agents::session_changes,
            agents::session_file_diff,
            agents::change_approve,
            agents::change_reject,
            agents::worktree_commit,
            agents::worktree_merge,
            agents::worktree_remove,
            docker::docker_ps,
            docker::docker_action,
            local::ports_list,
            local::ports_kill,
            local::open_local_url,
            local::env_scan,
            local::logs_docker,
            local::logs_stop,
            local::kill_session_procs,
            local::context_snippet,
            system::detect_shells,
            system::on_battery,
            system::diagnostics,
            system::fetch_update_manifest,
            system::open_external,
            set_blur,
        ])
        .build(tauri::generate_context!())
        .expect("no se pudo iniciar Terminal Morph")
        .run(|app, event| {
            use tauri::Manager;
            if let tauri::RunEvent::Exit = event {
                pty::close_all(&app.state::<pty::PtyState>());
                local::logs_close_all(&app.state::<local::LogState>());
            }
        });
}
