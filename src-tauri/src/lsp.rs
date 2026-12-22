//! Servidores de lenguaje para el editor (sugerencias y errores al escribir).
//!
//! Se usan dos programas nativos que no necesitan Node ni Python instalados:
//! el compilador de TypeScript 7 (`tsc --lsp`) para JS y TS, y `ty` para
//! Python. Se descargan una vez, cuando la persona lo pide, a la carpeta de
//! datos de la app, en una versión fija y comprobando su huella (SHA).
//! Nunca se corre el servidor que traiga un proyecto: abrir un archivo de un
//! repositorio ajeno no debe ejecutar programas suyos.
use serde::Serialize;
use sha2::Digest;
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{mpsc, Mutex};
use tauri::ipc::Channel;
use tauri::Manager;

/// Un servidor descargable para este sistema.
struct Package {
    version: &'static str,
    url: String,
    /// SHA-256 (64 dígitos) o SHA-512 (128) del archivo descargado, en hexadecimal.
    sha: &'static str,
    size_mb: u32,
    /// Programa dentro del paquete y sus argumentos.
    exe: String,
    args: &'static [&'static str],
}

const TS_VERSION: &str = "7.1.2";
const TY_VERSION: &str = "1.5.0";

fn package(kind: &str, os: &str, arch: &str) -> Option<Package> {
    let win = os == "windows";
    match kind {
        "typescript" => {
            let (plat, sha) = match (os, arch) {
                ("macos", "aarch64") => ("darwin-arm64", "44e56087c76d8a9a1910f17ff624f42978e649862a12f264134959d38842397b8933b69a664fdcaa8ae48d34f14e0e5f94d3668139229c830a2eca3bc6ca9000"),
                ("macos", "x86_64") => ("darwin-x64", "33a958a8ffd1464fd1eea842d7fd70e76f536bd8fec4f98f0b4ed556a25f7cf443712795ea06a916edf3ea4a63bfca6de43dee9238e89c6ece67eea569ae00f5"),
                ("windows", "x86_64") => ("win32-x64", "48d55d19a20eab526edc3c206c5a7a6603b798b8d1d8695abfc55991355c7e5df2ad55675395d72872c7cd236eb90ce1fde07bd80ffe7a4a9e277bebf287ef81"),
                ("windows", "aarch64") => ("win32-arm64", "ad7d38ca087227f8fe307793678b45f94106c49779a2edef37cfcc8443f51f2886c310f1f9d8ba016bfb8df429a415b92f7d5df5e22b68882423ae120f062214"),
                ("linux", "x86_64") => ("linux-x64", "2d2bff26d3793961426e9b51381525aa019a605d5fee817c8c30afad988621440965911f09623a40f5735772ffa3c6add0f6af3d2ceb8d585f50f76926f83472"),
                _ => return None,
            };
            Some(Package {
                version: TS_VERSION,
                url: format!("https://registry.npmjs.org/@typescript/typescript-{plat}/-/typescript-{plat}-{TS_VERSION}.tgz"),
                sha,
                size_mb: 10,
                exe: format!("package/lib/tsc{}", if win { ".exe" } else { "" }),
                args: &["--lsp", "--stdio"],
            })
        }
        "python" => {
            let (path, sha) = match (os, arch) {
                ("macos", "aarch64") => ("b2/19/b6681ee5642d6ac2b3b40cc7599c14cd518238b14b7d94d67d8e1ab1f3ff/ty-1.5.0-py3-none-macosx_11_0_arm64.whl", "ad9f3530a051f37eae87a95abb52fb41d0ebc664c8dfed5e2b151da626423168"),
                ("macos", "x86_64") => ("88/96/d7673a811c4977e068269303f4a2d9a98a9bc9a12de45e549bbc29407c9b/ty-1.5.0-py3-none-macosx_10_12_x86_64.whl", "8108868f6654f3cd495f022d171397995d3490a22ae200e57c569c0778907402"),
                ("windows", "x86_64") => ("b2/96/e425c6d203dca6ea6a086a9773f48468221743c4fc08618c83adc0631710/ty-1.5.0-py3-none-win_amd64.whl", "17498058539ef9ba5fc90259ac0e5837f31e98812ffb7c380316aa59ccdab72a"),
                ("windows", "aarch64") => ("34/c5/c41e424e5727b3406ea243d7d0a29e1bd48a5dc017897bf2842311b95b45/ty-1.5.0-py3-none-win_arm64.whl", "f0d81d10f852c4c4436846d66de67469e1694713dc815d3219bdda69bc226c58"),
                ("linux", "x86_64") => ("e9/55/3bd5e411bc3b41c457fb0c4a61e19db5223b47b2b7ce6a10273d7247fe44/ty-1.5.0-py3-none-manylinux2014_x86_64.manylinux_2_17_x86_64.whl", "af44fb4ec1a86f03c1689e45428886a9c1758307ef39af094f143d067534543a"),
                _ => return None,
            };
            Some(Package {
                version: TY_VERSION,
                url: format!("https://files.pythonhosted.org/packages/{path}"),
                sha,
                size_mb: 16,
                exe: format!("ty-{TY_VERSION}.data/scripts/ty{}", if win { ".exe" } else { "" }),
                args: &["server"],
            })
        }
        _ => None,
    }
}

fn package_here(kind: &str) -> Result<Package, String> {
    package(kind, std::env::consts::OS, std::env::consts::ARCH).ok_or_else(|| "no hay sugerencias para este lenguaje en este sistema".into())
}

fn base_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(real_base(&app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("lsp")))
}

/// La carpeta en su ruta real: curl, tar y los servidores corren fuera del
/// paquete de Microsoft Store y no ven la ruta desviada de AppData.
fn real_base(dir: &Path) -> PathBuf {
    let _ = std::fs::create_dir_all(dir);
    crate::system::real_path(dir)
}

fn install_dir(base: &Path, kind: &str, p: &Package) -> PathBuf {
    base.join(format!("{kind}-{}", p.version))
}

#[derive(Serialize)]
pub struct LspInfo {
    installed: bool,
    size_mb: u32,
}

/// Si el servidor de un lenguaje está listo; `None` si no existe para este sistema.
#[tauri::command(async)]
pub fn lsp_info(app: tauri::AppHandle, kind: String) -> Result<Option<LspInfo>, String> {
    let Ok(p) = package_here(&kind) else { return Ok(None) };
    let installed = install_dir(&base_dir(&app)?, &kind, &p).join(&p.exe).is_file();
    Ok(Some(LspInfo { installed, size_mb: p.size_mb }))
}

/// ¿El contenido tiene la huella esperada?
fn check_sha(bytes: &[u8], expected: &str) -> bool {
    let hex = |b: &[u8]| b.iter().map(|x| format!("{x:02x}")).collect::<String>();
    let got = if expected.len() == 128 { hex(&sha2::Sha512::digest(bytes)) } else { hex(&sha2::Sha256::digest(bytes)) };
    got == expected
}

/// Descomprime un .tgz o un .whl (que es un zip). El `tar` de macOS y el de
/// Windows 10+ abren los dos; en Windows se usa el del sistema, porque el de
/// Git for Windows no abre zips.
fn extract(archive: &Path, dir: &Path) -> Result<(), String> {
    let zip = archive.extension().is_some_and(|e| e == "whl");
    let mut cmd = if cfg!(windows) {
        let root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
        crate::proc::quiet(Path::new(&root).join("System32").join("tar.exe"))
    } else if zip && cfg!(target_os = "linux") {
        crate::proc::quiet("unzip")
    } else {
        crate::proc::quiet("tar")
    };
    if zip && cfg!(target_os = "linux") {
        cmd.arg("-q").arg(archive).arg("-d").arg(dir);
    } else {
        cmd.arg("-xf").arg(archive).arg("-C").arg(dir);
    }
    let o = cmd.stdin(Stdio::null()).output().map_err(|e| format!("no se pudo descomprimir: {e}"))?;
    if !o.status.success() {
        return Err(format!("no se pudo descomprimir: {}", String::from_utf8_lossy(&o.stderr).trim()));
    }
    Ok(())
}

/// Descarga, comprueba y deja listo un paquete. Se arma en una carpeta aparte
/// y se renombra al final: si algo falla, no queda una instalación a medias.
fn install(base: &Path, kind: &str, p: &Package) -> Result<PathBuf, String> {
    // Dos ventanas podrían pedirlo a la vez: la segunda espera y ya lo encuentra.
    static LOCK: Mutex<()> = Mutex::new(());
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let dest = install_dir(base, kind, p);
    let exe = dest.join(&p.exe);
    if exe.is_file() {
        return Ok(exe);
    }
    let work = base.join(format!("{kind}.tmp"));
    let _ = std::fs::remove_dir_all(&work);
    let unpacked = work.join("x");
    std::fs::create_dir_all(&unpacked).map_err(|e| format!("no se pudo crear {}: {e}", unpacked.display()))?;
    let result = (|| {
        let archive = work.join(p.url.rsplit('/').next().unwrap_or("paquete"));
        let o = crate::proc::quiet("curl")
            .args(["-fsSL", "--retry", "2", "--connect-timeout", "20", "--max-time", "900", "-o"])
            .arg(&archive)
            .arg(&p.url)
            .output()
            .map_err(|e| format!("curl: {e}"))?;
        if !o.status.success() {
            return Err(format!("no se pudo descargar: {}", String::from_utf8_lossy(&o.stderr).trim()));
        }
        if !check_sha(&std::fs::read(&archive).map_err(|e| e.to_string())?, p.sha) {
            return Err("la descarga no coincide con la esperada; inténtalo de nuevo".to_string());
        }
        extract(&archive, &unpacked)?;
        let program = unpacked.join(&p.exe);
        if !program.is_file() {
            return Err("el paquete no trae el programa esperado".to_string());
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).map_err(|e| e.to_string())?;
        }
        let _ = std::fs::remove_dir_all(&dest);
        std::fs::rename(&unpacked, &dest).map_err(|e| format!("no se pudo guardar: {e}"))
    })();
    let _ = std::fs::remove_dir_all(&work);
    result?;
    remove_old(base, kind, &dest);
    Ok(exe)
}

/// Borra las versiones anteriores del mismo servidor.
fn remove_old(base: &Path, kind: &str, keep: &Path) {
    let prefix = format!("{kind}-");
    for e in std::fs::read_dir(base).into_iter().flatten().flatten() {
        if e.path() != keep && e.file_name().to_string_lossy().starts_with(&prefix) {
            let _ = std::fs::remove_dir_all(e.path());
        }
    }
}

#[tauri::command(async)]
pub fn lsp_install(app: tauri::AppHandle, kind: String) -> Result<(), String> {
    install(&base_dir(&app)?, &kind, &package_here(&kind)?).map(|_| ())
}

struct Server {
    child: Child,
    /// Lo que se manda pasa por un hilo: escribir en la tubería puede bloquear.
    tx: mpsc::Sender<String>,
    window: String,
}

#[derive(Default)]
pub struct LspState {
    next: AtomicU32,
    servers: Mutex<HashMap<u32, Server>>,
}

/// Lee un mensaje (`Content-Length: N`, línea vacía y N bytes). `None` al terminar.
fn read_message<R: BufRead>(r: &mut R) -> Option<String> {
    let mut len = None;
    loop {
        let mut line = String::new();
        if r.read_line(&mut line).ok()? == 0 {
            return None;
        }
        let line = line.trim_end();
        if line.is_empty() {
            if len.is_some() {
                break;
            }
            continue;
        }
        if let Some((k, v)) = line.split_once(':') {
            if k.eq_ignore_ascii_case("content-length") {
                len = v.trim().parse::<usize>().ok();
            }
        }
    }
    let mut buf = Vec::new();
    let len = len?;
    r.take(len as u64).read_to_end(&mut buf).ok()?;
    (buf.len() == len).then(|| String::from_utf8_lossy(&buf).into_owned())
}

fn write_message<W: Write>(w: &mut W, msg: &str) -> std::io::Result<()> {
    write!(w, "Content-Length: {}\r\n\r\n{msg}", msg.len())?;
    w.flush()
}

/// Entorno virtual del proyecto (o de una carpeta de arriba, en monorepos).
fn find_venv(root: &Path) -> Option<PathBuf> {
    root.ancestors().take(4).flat_map(|d| [d.join(".venv"), d.join("venv")]).find(|v| v.join("pyvenv.cfg").is_file())
}

/// Arranca el servidor para un proyecto. Cada mensaje suyo llega por el canal;
/// uno vacío avisa que terminó. Sin `root` (archivo suelto en la carpeta
/// personal, por ejemplo) trabaja en una carpeta vacía, para no recorrer todo
/// el disco. Devuelve su número y la carpeta de trabajo.
#[tauri::command(async)]
pub fn lsp_start(
    app: tauri::AppHandle,
    window: tauri::Window,
    state: tauri::State<'_, LspState>,
    kind: String,
    root: Option<String>,
    on_message: Channel<String>,
) -> Result<(u32, String), String> {
    let p = package_here(&kind)?;
    let base = base_dir(&app)?;
    let exe = install_dir(&base, &kind, &p).join(&p.exe);
    let root = match root {
        Some(r) => PathBuf::from(r),
        None => {
            let d = base.join("suelto");
            std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
            d
        }
    };
    let mut cmd = crate::proc::quiet(&exe);
    cmd.args(p.args).current_dir(&root).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
    if let Some(path) = crate::devtools::user_path() {
        cmd.env("PATH", path);
    }
    if kind == "python" {
        if let Some(v) = find_venv(&root) {
            cmd.env("VIRTUAL_ENV", v);
        }
    }
    let mut child = cmd.spawn().map_err(|e| format!("no se pudo iniciar: {e}"))?;
    let mut stdin = child.stdin.take().ok_or("sin stdin")?;
    let stdout = child.stdout.take().ok_or("sin stdout")?;
    let (tx, rx) = mpsc::channel::<String>();
    std::thread::spawn(move || {
        for msg in rx {
            if write_message(&mut stdin, &msg).is_err() {
                break;
            }
        }
    });
    std::thread::spawn(move || {
        let mut r = BufReader::new(stdout);
        while let Some(msg) = read_message(&mut r) {
            if on_message.send(msg).is_err() {
                return;
            }
        }
        let _ = on_message.send(String::new());
    });
    let id = state.next.fetch_add(1, Ordering::Relaxed) + 1;
    state.servers.lock().unwrap().insert(id, Server { child, tx, window: window.label().into() });
    Ok((id, root.to_string_lossy().into_owned()))
}

/// Manda un mensaje. No es async a propósito: así llegan en orden.
#[tauri::command]
pub fn lsp_send(state: tauri::State<'_, LspState>, id: u32, message: String) {
    if let Some(s) = state.servers.lock().unwrap().get(&id) {
        let _ = s.tx.send(message);
    }
}

fn stop(mut s: Server) {
    let _ = s.child.kill();
    let _ = s.child.wait();
}

#[tauri::command(async)]
pub fn lsp_stop(state: tauri::State<'_, LspState>, id: u32) {
    let s = state.servers.lock().unwrap().remove(&id);
    if let Some(s) = s {
        stop(s);
    }
}

/// Termina los servidores de una ventana que se cerró.
pub fn close_owned(state: &LspState, window: &str) {
    let mut map = state.servers.lock().unwrap();
    let ids: Vec<u32> = map.iter().filter(|(_, s)| s.window == window).map(|(id, _)| *id).collect();
    for s in ids.into_iter().filter_map(|id| map.remove(&id)) {
        stop(s);
    }
}

pub fn close_all(state: &LspState) {
    for (_, s) in state.servers.lock().unwrap().drain() {
        stop(s);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mensajes_de_ida_y_vuelta() {
        let mut buf = Vec::new();
        write_message(&mut buf, "{\"a\":\"ñ\"}").unwrap();
        buf.extend_from_slice(b"Content-Type: x\r\ncontent-length: 2\r\n\r\n{}");
        let mut r = BufReader::new(&buf[..]);
        assert_eq!(read_message(&mut r).as_deref(), Some("{\"a\":\"ñ\"}"));
        assert_eq!(read_message(&mut r).as_deref(), Some("{}"));
        assert_eq!(read_message(&mut r), None);
        // Cortado a la mitad: no se entrega un mensaje incompleto.
        assert_eq!(read_message(&mut BufReader::new(&b"Content-Length: 9\r\n\r\n{}"[..])), None);
    }

    #[test]
    fn hay_paquete_para_cada_sistema() {
        for kind in ["typescript", "python"] {
            for (os, arch) in [("macos", "aarch64"), ("macos", "x86_64"), ("windows", "x86_64"), ("windows", "aarch64"), ("linux", "x86_64")] {
                let p = package(kind, os, arch).unwrap();
                assert!(p.url.starts_with("https://"));
                assert!(p.sha.len() == 64 || p.sha.len() == 128);
                assert_eq!(p.exe.ends_with(".exe"), os == "windows");
            }
        }
        assert!(package("cobol", "macos", "aarch64").is_none());
    }

    #[test]
    fn comprueba_la_huella() {
        assert!(check_sha(b"hola", "b221d9dbb083a7f33428d7c2a3c3198ae925614d70210e28716ccaa7cd4ddb79"));
        assert!(!check_sha(b"otra cosa", "b221d9dbb083a7f33428d7c2a3c3198ae925614d70210e28716ccaa7cd4ddb79"));
    }

    #[test]
    fn encuentra_el_venv() {
        let d = std::env::temp_dir().join(format!("morph-lsp-venv-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("venv")).unwrap();
        std::fs::create_dir_all(d.join("api")).unwrap();
        assert_eq!(find_venv(&d.join("api")), None);
        std::fs::write(d.join("venv/pyvenv.cfg"), "").unwrap();
        assert_eq!(find_venv(&d.join("api")), Some(d.join("venv")));
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Descarga los servidores de verdad y les pide abrir una sesión. Usa la
    /// red, así que solo corre a pedido: en CI se corre en Windows
    /// (`cargo test --lib servidores_reales -- --ignored`).
    #[test]
    #[ignore]
    fn servidores_reales() {
        // En AppData, como la app: así también sirve para probar el paquete de la tienda.
        let datos = std::env::var_os("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(std::env::temp_dir);
        let base = real_base(&datos.join(format!("morph-lsp-{}", std::process::id())));
        for kind in ["typescript", "python"] {
            let p = package_here(kind).unwrap();
            let exe = install(&base, kind, &p).unwrap();
            let mut child = crate::proc::quiet(&exe).args(p.args).current_dir(&base).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().unwrap();
            let msg = r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"processId":null,"rootUri":null,"capabilities":{}}}"#;
            write_message(child.stdin.as_mut().unwrap(), msg).unwrap();
            let mut r = BufReader::new(child.stdout.take().unwrap());
            let answer = std::iter::from_fn(|| read_message(&mut r)).find(|m| m.contains("\"id\":1")).unwrap();
            assert!(answer.contains("completionProvider"), "{kind}: {answer}");
            let _ = child.kill();
            let _ = child.wait();
        }
        let _ = std::fs::remove_dir_all(&base);
    }
}
