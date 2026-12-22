mod agents;
mod debug;
mod devtools;
mod docker;
mod jvm_dotnet;
mod langs;
mod local;
mod lsp;
mod native;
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

/// Pestañas que pasan a una ventana nueva: la ventana las recoge al abrir.
#[derive(Default)]
struct Handoff {
    next: std::sync::atomic::AtomicU32,
    pending: std::sync::Mutex<std::collections::HashMap<String, String>>,
}

/// Abre otra ventana de Terminal Morph en (x, y) con la pestaña arrastrada.
/// Es async: en Windows crear ventanas desde un comando síncrono se traba.
#[tauri::command]
async fn open_window(app: tauri::AppHandle, state: tauri::State<'_, Handoff>, payload: String, x: f64, y: f64) -> Result<(), String> {
    let n = state.next.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
    let label = format!("w{n}");
    state.pending.lock().unwrap().insert(label.clone(), payload);
    let builder = tauri::WebviewWindowBuilder::new(&app, &label, tauri::WebviewUrl::App("index.html".into()))
        .title("Terminal Morph")
        .inner_size(1000.0, 680.0)
        .min_inner_size(520.0, 320.0)
        .position(x, y);
    #[cfg(target_os = "macos")]
    let builder = builder.title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true).transparent(true);
    if let Err(e) = builder.build() {
        state.pending.lock().unwrap().remove(&label);
        return Err(e.to_string());
    }
    Ok(())
}

#[tauri::command]
fn take_handoff(window: tauri::Window, state: tauri::State<'_, Handoff>) -> Option<String> {
    state.pending.lock().unwrap().remove(window.label())
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(pty::PtyState::default())
        .manage(tools::Metrics::default())
        .manage(local::LogState::default())
        .manage(debug::DebugState::default())
        .manage(lsp::LspState::default())
        .manage(Handoff::default())
        .on_window_event(|window, event| {
            use tauri::Manager;
            if let tauri::WindowEvent::Destroyed = event {
                pty::close_owned(&window.state::<pty::PtyState>(), window.label());
                lsp::close_owned(&window.state::<lsp::LspState>(), window.label());
            }
        })
        .invoke_handler(tauri::generate_handler![
            pty::pty_spawn,
            pty::pty_attach,
            open_window,
            take_handoff,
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
            devtools::project_scan,
            devtools::files_exist,
            devtools::temp_result_path,
            devtools::format_text,
            devtools::read_test_result,
            jvm_dotnet::read_test_reports,
            debug::debug_start,
            debug::debug_send,
            debug::debug_stop,
            debug::real_paths,
            lsp::lsp_info,
            lsp::lsp_install,
            lsp::lsp_start,
            lsp::lsp_send,
            lsp::lsp_stop,
            system::detect_shells,
            system::on_battery,
            system::diagnostics,
            system::is_store_app,
            system::fetch_update_manifest,
            system::download_update,
            system::apply_update,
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
                lsp::close_all(&app.state::<lsp::LspState>());
            }
        });
}
