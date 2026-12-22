//! Escritorio: shells instalados, batería, diagnóstico y búsqueda de actualizaciones.

use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Serialize, Debug, PartialEq)]
pub struct ShellInfo {
    pub name: String,
    pub path: String,
}

fn push(out: &mut Vec<ShellInfo>, name: &str, path: impl Into<PathBuf>) {
    let path: PathBuf = path.into();
    let p = path.to_string_lossy().into_owned();
    if path.is_file() && !out.iter().any(|s| s.path.eq_ignore_ascii_case(&p)) {
        out.push(ShellInfo { name: name.into(), path: p });
    }
}

fn on_path(exe: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path).map(|d| d.join(exe)).find(|p| p.is_file())
}

/// Nombre legible de un shell por su ruta.
pub fn shell_name(path: &str) -> String {
    let file = path.rsplit(['/', '\\']).next().unwrap_or(path);
    let stem = file.strip_suffix(".exe").or_else(|| file.strip_suffix(".EXE")).unwrap_or(file).to_ascii_lowercase();
    match stem.as_str() {
        "zsh" => "zsh".into(),
        "bash" if path.to_ascii_lowercase().contains("git") => "Git Bash".into(),
        "bash" => "bash".into(),
        "fish" => "fish".into(),
        "nu" => "Nushell".into(),
        "pwsh" => "PowerShell 7".into(),
        "powershell" => "Windows PowerShell".into(),
        "cmd" => "Símbolo del sistema (cmd)".into(),
        "wsl" => "WSL (distribución predeterminada)".into(),
        other => other.into(),
    }
}

/// Shells instalados: en macOS los de /etc/shells (y Homebrew); en Windows
/// PowerShell 7, Windows PowerShell, Git Bash, WSL y cmd.
#[tauri::command(async)]
pub fn detect_shells() -> Vec<ShellInfo> {
    let mut out = vec![];
    if cfg!(windows) {
        let pf = std::env::var_os("ProgramFiles").map(PathBuf::from).unwrap_or_else(|| "C:\\Program Files".into());
        if let Some(p) = on_path("pwsh.exe") {
            push(&mut out, "PowerShell 7", p);
        }
        push(&mut out, "PowerShell 7", pf.join("PowerShell\\7\\pwsh.exe"));
        let sys = std::env::var_os("SystemRoot").map(PathBuf::from).unwrap_or_else(|| "C:\\Windows".into());
        push(&mut out, "Windows PowerShell", sys.join("System32\\WindowsPowerShell\\v1.0\\powershell.exe"));
        push(&mut out, "Git Bash", pf.join("Git\\bin\\bash.exe"));
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            push(&mut out, "Git Bash", PathBuf::from(local).join("Programs\\Git\\bin\\bash.exe"));
        }
        push(&mut out, "WSL", sys.join("System32\\wsl.exe"));
        push(&mut out, "cmd", sys.join("System32\\cmd.exe"));
    } else {
        let listed = std::fs::read_to_string("/etc/shells").unwrap_or_default();
        let mut paths: Vec<String> = listed.lines().map(str::trim).filter(|l| l.starts_with('/')).map(String::from).collect();
        for extra in ["/opt/homebrew/bin/fish", "/usr/local/bin/fish", "/opt/homebrew/bin/nu", "/opt/homebrew/bin/bash", "/opt/homebrew/bin/zsh"] {
            paths.push(extra.into());
        }
        for p in paths {
            let name = shell_name(&p);
            if matches!(name.as_str(), "sh" | "csh" | "tcsh" | "ksh" | "dash") {
                continue;
            }
            push(&mut out, &format!("{name} ({p})"), p);
        }
    }
    out
}

/// ¿El equipo está usando la batería?
#[tauri::command(async)]
pub fn on_battery() -> bool {
    if cfg!(target_os = "macos") {
        crate::proc::quiet("pmset")
            .args(["-g", "batt"])
            .output()
            .map(|o| String::from_utf8_lossy(&o.stdout).contains("'Battery Power'"))
            .unwrap_or(false)
    } else if cfg!(windows) {
        // BatteryStatus 1 = descargándose. Sin batería (escritorio) no imprime nada.
        crate::proc::quiet("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", "(Get-CimInstance Win32_Battery).BatteryStatus"])
            .output()
            .map(|o| String::from_utf8_lossy(&o.stdout).lines().any(|l| l.trim() == "1"))
            .unwrap_or(false)
    } else {
        std::fs::read_dir("/sys/class/power_supply")
            .map(|rd| rd.filter_map(|e| e.ok()).any(|e| std::fs::read_to_string(e.path().join("status")).map(|s| s.trim() == "Discharging").unwrap_or(false)))
            .unwrap_or(false)
    }
}

/// Quita rutas y nombres personales de un texto de diagnóstico.
pub fn scrub(text: &str, home: Option<&str>, user: Option<&str>) -> String {
    let mut s = text.to_string();
    if let Some(h) = home.filter(|h| h.len() > 3) {
        s = s.replace(h, "~");
        s = s.replace(&h.replace('\\', "/"), "~");
    }
    if let Some(u) = user.filter(|u| u.len() > 2) {
        s = s.replace(u, "<usuario>");
    }
    s
}

#[derive(Serialize)]
pub struct Diagnostics {
    pub app_version: String,
    pub os: String,
    pub arch: String,
    pub default_shell: String,
    pub shells: Vec<String>,
    pub tools: Vec<(String, bool)>,
    pub cpus: usize,
    pub memory_gb: f64,
}

/// Datos del sistema para el paquete de diagnóstico (sin rutas personales).
#[tauri::command(async)]
pub fn diagnostics() -> Diagnostics {
    let home = std::env::var(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).ok();
    let user = std::env::var(if cfg!(windows) { "USERNAME" } else { "USER" }).ok();
    let clean = |s: &str| scrub(s, home.as_deref(), user.as_deref());
    let mut sys = sysinfo::System::new().ok();
    if let Some(s) = sys.as_mut() {
        s.refresh_memory();
        s.refresh_cpu_list(sysinfo::CpuRefreshKind::nothing());
    }
    let tools = ["git", "docker", "claude", "codex", "lsof"]
        .iter()
        .map(|t| {
            let exe = if cfg!(windows) { format!("{t}.exe") } else { t.to_string() };
            let found = on_path(&exe).is_some()
                || (*t == "docker" && crate::docker::docker_binary().is_some())
                || (*t == "lsof" && Path::new("/usr/sbin/lsof").exists());
            (t.to_string(), found)
        })
        .collect();
    Diagnostics {
        app_version: env!("CARGO_PKG_VERSION").into(),
        os: sysinfo::System::long_os_version().unwrap_or_else(|_| std::env::consts::OS.into()),
        arch: std::env::consts::ARCH.into(),
        default_shell: clean(&crate::pty::default_shell()),
        shells: detect_shells().into_iter().map(|s| clean(&s.path)).collect(),
        tools,
        cpus: sys.as_ref().map(|s| s.cpus().len()).unwrap_or(0),
        memory_gb: sys.as_ref().map(|s| (s.total_memory() as f64 / 1e9 * 10.0).round() / 10.0).unwrap_or(0.0),
    }
}

/// ¿La app se instaló desde Microsoft Store (paquete MSIX)? Windows le da
/// "identidad de paquete" al proceso. Ahí las versiones nuevas las instala la
/// tienda: la app no puede reemplazarse a sí misma.
#[cfg(windows)]
fn packaged() -> bool {
    #[link(name = "kernel32")]
    extern "system" {
        fn GetCurrentPackageFullName(length: *mut u32, name: *mut u16) -> i32;
    }
    const APPMODEL_ERROR_NO_PACKAGE: i32 = 15700;
    let mut len = 0u32;
    // Con largo 0 solo pregunta: responde "falta espacio" si hay paquete.
    unsafe { GetCurrentPackageFullName(&mut len, std::ptr::null_mut()) != APPMODEL_ERROR_NO_PACKAGE }
}

#[cfg(not(windows))]
fn packaged() -> bool {
    false
}

#[tauri::command]
pub fn is_store_app() -> bool {
    packaged()
}

/// Dónde quedó de verdad algo que la app guardó. En la versión de Microsoft
/// Store, Windows desvía lo que la app escribe en AppData a una carpeta
/// privada del paquete, y los programas que abre (shells, servidores de
/// lenguaje) corren fuera de él y no lo verían en la ruta original.
pub fn real_path(path: &Path) -> PathBuf {
    if !packaged() {
        return path.to_path_buf();
    }
    let Ok(real) = std::fs::canonicalize(path) else { return path.to_path_buf() };
    // Sin el prefijo \\?\ que agrega Windows: bash y WSL no lo entienden.
    let s = real.to_string_lossy();
    PathBuf::from(s.strip_prefix(r"\\?\").unwrap_or(&s))
}

fn only_outside_store() -> Result<(), String> {
    if packaged() {
        return Err("esta versión se actualiza desde Microsoft Store".into());
    }
    Ok(())
}

/// Lee el manifiesto de actualizaciones (JSON por https) con curl, que trae macOS y Windows 10+.
#[tauri::command(async)]
pub fn fetch_update_manifest(url: String) -> Result<String, String> {
    if !url.starts_with("https://") || url.chars().any(|c| c.is_whitespace() || c == '"') {
        return Err("el canal de actualizaciones debe ser una dirección https".into());
    }
    let o = crate::proc::quiet("curl")
        .args(["-fsSL", "--max-time", "10", "--max-filesize", "200000", &url])
        .output()
        .map_err(|e| format!("curl: {e}"))?;
    if !o.status.success() {
        return Err(String::from_utf8_lossy(&o.stderr).trim().to_string());
    }
    Ok(String::from_utf8_lossy(&o.stdout).into_owned())
}

/// Releases de este proyecto: de aquí, y solo de aquí, se bajan instaladores.
const RELEASE_DOWNLOADS: &str = "https://github.com/morphinternationall-arch/Terminal-Morph/releases/download/";

/// Nombre del instalador si la dirección es una descarga de un release del proyecto.
fn installer_name(url: &str) -> Option<&str> {
    let rest = url.strip_prefix(RELEASE_DOWNLOADS)?;
    let (tag, name) = rest.split_once('/')?;
    let ok = |s: &str| !s.is_empty() && !s.starts_with('.') && s.chars().all(|c| c.is_ascii_alphanumeric() || "._+-".contains(c));
    let ext = name.rsplit('.').next()?.to_ascii_lowercase();
    (ok(tag) && ok(name) && ["dmg", "exe", "msi", "appimage", "deb"].contains(&ext.as_str())).then_some(name)
}

/// Baja un instalador de los Releases del proyecto a `dir`. Devuelve su ruta.
fn fetch_installer(url: &str, dir: &std::path::Path) -> Result<std::path::PathBuf, String> {
    let name = installer_name(url).ok_or("solo se descargan instaladores de los Releases de Terminal Morph")?;
    std::fs::create_dir_all(dir).map_err(|e| format!("no se pudo crear {}: {e}", dir.display()))?;
    let dest = dir.join(name);
    let part = dir.join(format!("{name}.part"));
    let o = crate::proc::quiet("curl")
        .args(["-fL", "--retry", "2", "--max-time", "900", "-o"])
        .arg(&part)
        .arg(url)
        .output()
        .map_err(|e| format!("curl: {e}"))?;
    if !o.status.success() {
        let _ = std::fs::remove_file(&part);
        return Err(format!("no se pudo descargar: {}", String::from_utf8_lossy(&o.stderr).trim()));
    }
    let _ = std::fs::remove_file(&dest);
    std::fs::rename(&part, &dest).map_err(|e| format!("no se pudo guardar {}: {e}", dest.display()))?;
    Ok(dest)
}

/// Baja el instalador de una versión nueva a Descargas y lo abre (en Mac monta
/// el .dmg; en Windows arranca el asistente). Devuelve dónde quedó.
#[tauri::command(async)]
pub fn download_update(url: String) -> Result<String, String> {
    only_outside_store()?;
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).ok_or("no se encontró la carpeta de inicio")?;
    let dest = fetch_installer(&url, &std::path::Path::new(&home).join("Downloads"))?;
    let r = if cfg!(target_os = "macos") {
        crate::proc::quiet("open").arg(&dest).spawn()
    } else if cfg!(windows) {
        crate::proc::quiet("explorer").arg(&dest).spawn()
    } else {
        crate::proc::quiet("xdg-open").arg(&dest).spawn()
    };
    r.map_err(|e| format!("se descargó en {}, pero no se pudo abrir: {e}", dest.display()))?;
    Ok(dest.to_string_lossy().into_owned())
}

/// Comillas simples para sh: 'a'\''b'.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// Comillas simples para PowerShell: 'a''b'.
#[cfg_attr(not(windows), allow(dead_code))]
fn ps_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

/// Carpeta .app que contiene al ejecutable (…/Terminal Morph.app/Contents/MacOS/x).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn app_bundle(exe: &std::path::Path) -> Option<std::path::PathBuf> {
    let b = exe.parent()?.parent()?.parent()?;
    (b.extension().and_then(|e| e.to_str()) == Some("app")).then(|| b.to_path_buf())
}

/// Instala sola una versión nueva: la baja, prepara un ayudante que espera a
/// que la app se cierre, la reemplaza y la vuelve a abrir, y cierra la app.
/// Las pestañas se restauran al volver a abrir.
#[tauri::command(async)]
pub fn apply_update(app: tauri::AppHandle, url: String) -> Result<(), String> {
    only_outside_store()?;
    let work = std::env::temp_dir().join("terminal-morph-update");
    let _ = std::fs::remove_dir_all(&work);
    let installer = fetch_installer(&url, &work)?;
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let pid = std::process::id();
    let ext = installer.extension().and_then(|e| e.to_str()).unwrap_or_default().to_ascii_lowercase();

    if cfg!(target_os = "macos") && ext == "dmg" {
        let bundle = app_bundle(&exe).ok_or("la app no está dentro de un paquete .app")?;
        let parent = bundle.parent().ok_or("carpeta de la app desconocida")?;
        // Sin permiso para escribir junto a la app (p. ej. /Applications de otro
        // usuario) no se intenta: se usa la descarga manual.
        let probe = parent.join(".terminal-morph-update-test");
        std::fs::write(&probe, b"").map_err(|_| format!("no se puede escribir en {}", parent.display()))?;
        let _ = std::fs::remove_file(&probe);
        let mnt = work.join("mnt");
        let o = crate::proc::quiet("hdiutil")
            .args(["attach", "-nobrowse", "-readonly", "-noautoopen", "-mountpoint"])
            .arg(&mnt)
            .arg(&installer)
            .output()
            .map_err(|e| format!("hdiutil: {e}"))?;
        if !o.status.success() {
            return Err(format!("no se pudo abrir el .dmg: {}", String::from_utf8_lossy(&o.stderr).trim()));
        }
        let src = std::fs::read_dir(&mnt)
            .map_err(|e| e.to_string())?
            .filter_map(|e| e.ok().map(|e| e.path()))
            .find(|p| p.extension().and_then(|e| e.to_str()) == Some("app"));
        let staged = parent.join(".Terminal Morph.update.app");
        let copied = src.as_ref().map(|src| {
            let _ = std::fs::remove_dir_all(&staged);
            crate::proc::quiet("ditto").arg(src).arg(&staged).status().map(|s| s.success()).unwrap_or(false)
        });
        let _ = crate::proc::quiet("hdiutil").args(["detach", "-quiet"]).arg(&mnt).status();
        if copied != Some(true) {
            let _ = std::fs::remove_dir_all(&staged);
            return Err("el .dmg no trae la app".into());
        }
        let (b, st) = (sh_quote(&bundle.to_string_lossy()), sh_quote(&staged.to_string_lossy()));
        let script = format!(
            "while kill -0 {pid} 2>/dev/null; do sleep 0.3; done; \
             rm -rf {b}.old; \
             if mv {b} {b}.old; then if mv {st} {b}; then rm -rf {b}.old; else mv {b}.old {b}; fi; fi; \
             rm -rf {st}; open {b}"
        );
        crate::proc::quiet("/bin/sh").args(["-c", &script]).spawn().map_err(|e| format!("sh: {e}"))?;
    } else if cfg!(windows) && ext == "exe" {
        // Instalador NSIS en modo silencioso (/S); luego vuelve a abrir la app.
        let script = format!(
            "Wait-Process -Id {pid} -ErrorAction SilentlyContinue; \
             Start-Process -Wait -FilePath {i} -ArgumentList '/S'; \
             Start-Process -FilePath {e}",
            i = ps_quote(&installer.to_string_lossy()),
            e = ps_quote(&exe.to_string_lossy()),
        );
        crate::proc::quiet("powershell")
            .args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", &script])
            .spawn()
            .map_err(|e| format!("powershell: {e}"))?;
    } else {
        return Err("en este sistema la actualización se instala a mano".into());
    }
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(300));
        app.exit(0);
    });
    Ok(())
}

/// Abre una página https en el navegador (p. ej. la descarga de una versión nueva).
#[tauri::command(async)]
pub fn open_external(url: String) -> Result<(), String> {
    if !url.starts_with("https://") || url.chars().any(|c| c.is_whitespace() || c == '"' || c == '\'' || c == '`') {
        return Err("solo se abren direcciones https".into());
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn solo_instaladores_del_proyecto() {
        let base = RELEASE_DOWNLOADS;
        assert_eq!(installer_name(&format!("{base}v0.4.0/Terminal.Morph_0.4.0_universal.dmg")), Some("Terminal.Morph_0.4.0_universal.dmg"));
        assert_eq!(installer_name(&format!("{base}v0.4.0/Terminal.Morph_0.4.0_x64-setup.exe")), Some("Terminal.Morph_0.4.0_x64-setup.exe"));
        assert_eq!(installer_name(&format!("{base}v0.4.0/../../x.dmg")), None);
        assert_eq!(installer_name(&format!("{base}v0.4.0/notas.txt")), None);
        assert_eq!(installer_name("https://github.com/otro/repo/releases/download/v1/x.dmg"), None);
    }

    #[test]
    fn comillas_para_el_ayudante() {
        assert_eq!(sh_quote("/Applications/Terminal Morph.app"), "'/Applications/Terminal Morph.app'");
        assert_eq!(sh_quote("a'b"), "'a'\\''b'");
        assert_eq!(ps_quote("C:\\Users\\o'neil\\x.exe"), "'C:\\Users\\o''neil\\x.exe'");
        let exe = std::path::Path::new("/Applications/Terminal Morph.app/Contents/MacOS/terminal-morph");
        assert_eq!(app_bundle(exe).as_deref(), Some(std::path::Path::new("/Applications/Terminal Morph.app")));
        assert_eq!(app_bundle(std::path::Path::new("/usr/bin/x/y/z")), None);
    }

    #[test]
    fn nombres_de_shells() {
        assert_eq!(shell_name("C:\\Program Files\\Git\\bin\\bash.exe"), "Git Bash");
        assert_eq!(shell_name("/bin/bash"), "bash");
        assert_eq!(shell_name("C:\\Program Files\\PowerShell\\7\\pwsh.exe"), "PowerShell 7");
        assert_eq!(shell_name("/opt/homebrew/bin/nu"), "Nushell");
    }

    #[test]
    fn limpia_datos_personales() {
        let s = scrub("shell /Users/ana/.zsh de ana", Some("/Users/ana"), Some("ana"));
        assert_eq!(s, "shell ~/.zsh de <usuario>");
        let w = scrub("C:\\Users\\ana\\x y C:/Users/ana/y", Some("C:\\Users\\ana"), Some("ana"));
        assert_eq!(w, "~\\x y ~/y");
    }

    #[test]
    fn rechaza_urls_raras() {
        assert!(fetch_update_manifest("http://x.com/a.json".into()).is_err());
        assert!(open_external("file:///etc/passwd".into()).is_err());
        assert!(open_external("https://x.com/\" & calc".into()).is_err());
    }

    #[test]
    fn encuentra_algun_shell() {
        if cfg!(unix) && Path::new("/etc/shells").exists() {
            assert!(!detect_shells().is_empty());
        }
    }
}
