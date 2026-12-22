//! Integración con el shell: hace que lo que escribe el usuario se vea en
//! otro color que la salida de los comandos. Se logra sin tocar los archivos
//! del usuario: cargamos sus configuraciones desde nuestros propios archivos
//! de arranque y al final agregamos el resaltado.

use portable_pty::CommandBuilder;
use std::path::{Path, PathBuf};

const ZSH_FILES: [(&str, &str); 4] = [
    (".zshenv", include_str!("../shell/zsh/.zshenv")),
    (".zprofile", include_str!("../shell/zsh/.zprofile")),
    (".zshrc", include_str!("../shell/zsh/.zshrc")),
    (".zlogin", include_str!("../shell/zsh/.zlogin")),
];
/// Prompt de cmd: fin del comando anterior (OSC 133;D, sin código: cmd no
/// lo puede poner en el prompt), carpeta (OSC 7, $P), inicio del prompt
/// (OSC 133;A) y el prompt de siempre (C:\\carpeta>). Cada OSC termina en
/// ESC \\. El inicio de cada comando lo marca la app al mandar la línea.
const CMD_PROMPT: &str = "$E]133;D$E\\$E]7;file://localhost/$P$E\\$E]133;A$E\\$P$G";
const BASH_RC: &str = include_str!("../shell/morph.bash");

/// Integración para PowerShell: avisa la carpeta actual (OSC 7) en cada
/// prompt y, si está activo, colorea lo que escribes con PSReadLine. Va en
/// línea con -Command para no depender de la política de ejecución.
/// Cómo se ve lo que escribe el usuario.
#[derive(Debug, Clone)]
pub struct InputStyle {
    pub highlight: bool,
    pub underline: bool,
    /// Nombre de color ANSI: red, green, yellow, blue, magenta, cyan, white.
    pub color: String,
}

impl Default for InputStyle {
    fn default() -> Self {
        InputStyle { highlight: true, underline: false, color: "magenta".into() }
    }
}

impl InputStyle {
    /// Código SGR (p. ej. "35;4" = magenta subrayado).
    pub fn sgr(&self) -> String {
        let mut parts = vec![];
        if self.highlight {
            parts.push(
                match self.color.as_str() {
                    "red" => "31",
                    "green" => "32",
                    "yellow" => "33",
                    "blue" => "34",
                    "cyan" => "36",
                    "white" => "37",
                    _ => "35",
                }
                .to_string(),
            );
        }
        if self.underline {
            parts.push("4".into());
        }
        parts.join(";")
    }

    fn color_name(&self) -> &str {
        match self.color.as_str() {
            c @ ("red" | "green" | "yellow" | "blue" | "cyan" | "white") => c,
            _ => "magenta",
        }
    }
}

/// Entorno del proyecto en PowerShell: al entrar a una carpeta con .venv lo
/// activa (VIRTUAL_ENV + Scripts al PATH, sin Activate.ps1 para no chocar con
/// la política de ejecución), cambia la versión de Node de .nvmrc con fnm y
/// avisa qué hay activo con OSC 1717;env. Solo desactiva lo que activó él.
const PWSH_ENV: &str = "$global:__morphEnvKey = ''; $global:__morphEnvVenv = ''; $global:__morphEnvNode = ''; \
     function global:__morphVenvOff { if ($global:__morphEnvVenv -and $env:VIRTUAL_ENV -eq $global:__morphEnvVenv) { $v = $global:__morphEnvVenv; $sep = [IO.Path]::PathSeparator; \
     $env:PATH = (($env:PATH -split $sep) | Where-Object { $_ -ne (Join-Path $v 'Scripts') -and $_ -ne (Join-Path $v 'bin') }) -join $sep; \
     Remove-Item Env:VIRTUAL_ENV -ErrorAction SilentlyContinue }; $global:__morphEnvVenv = '' }; \
     function global:__morphEnv { try { \
     $p = $executionContext.SessionState.Path.CurrentLocation.ProviderPath; \
     if (($p + '|' + $env:VIRTUAL_ENV + '|' + $env:PATH) -eq $global:__morphEnvKey) { return '' }; \
     $d = $p; $venv = $null; $nf = $null; $proj = $false; \
     while ($d -and $d -ne $HOME) { \
     if (-not $venv) { foreach ($n in '.venv','venv') { if (Test-Path -LiteralPath (Join-Path (Join-Path $d $n) 'pyvenv.cfg')) { $venv = Join-Path $d $n; break } } }; \
     if (-not $nf) { foreach ($n in '.nvmrc','.node-version') { $f = Join-Path $d $n; if (Test-Path -LiteralPath $f) { $nf = $f; break } } }; \
     if (Test-Path -LiteralPath (Join-Path $d 'package.json')) { $proj = $true }; \
     if (($venv -and $nf) -or (Test-Path -LiteralPath (Join-Path $d '.git'))) { break }; \
     $d = Split-Path -Parent $d }; \
     if ($env:MORPH_AUTOENV -ne '0') { \
     if ($venv) { if ($env:VIRTUAL_ENV -ne $venv -and (-not $env:VIRTUAL_ENV -or $env:VIRTUAL_ENV -eq $global:__morphEnvVenv)) { __morphVenvOff; \
     $s = Join-Path $venv 'Scripts'; if (-not (Test-Path -LiteralPath $s)) { $s = Join-Path $venv 'bin' }; \
     $env:VIRTUAL_ENV = $venv; $env:PATH = $s + [IO.Path]::PathSeparator + $env:PATH; $global:__morphEnvVenv = $venv } } \
     else { __morphVenvOff }; \
     if ($nf -ne $global:__morphEnvNode) { if ($env:FNM_MULTISHELL_PATH -and (Get-Command fnm -ErrorAction SilentlyContinue)) { \
     if ($nf) { $ver = (Get-Content -LiteralPath $nf -TotalCount 1).Trim(); fnm use --silent-if-unchanged $ver *> $null } \
     elseif ($global:__morphEnvNode) { fnm use default *> $null } }; $global:__morphEnvNode = $nf } }; \
     $py = ''; if ($env:VIRTUAL_ENV) { $c = Join-Path $env:VIRTUAL_ENV 'pyvenv.cfg'; if (Test-Path -LiteralPath $c) { \
     foreach ($l in Get-Content -LiteralPath $c) { if ($l -match '^\\s*version(_info)?\\s*=\\s*(\\d+(\\.\\d+){0,2})') { $py = $Matches[2]; break } } } }; \
     $nv = ''; if ($proj -or $nf) { $n = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1; \
     if ($n) { $nv = (& $n.Source --version 2>$null) } }; \
     $global:__morphEnvKey = $p + '|' + $env:VIRTUAL_ENV + '|' + $env:PATH; \
     $vn = ''; if ($env:VIRTUAL_ENV) { $vn = Split-Path -Leaf $env:VIRTUAL_ENV }; \
     [char]27 + ']1717;env;py=' + $py + ';venv=' + $vn + ';node=' + $nv + [char]7 } catch { '' } }; ";

/// La app borra la línea con Ctrl+Inicio antes de escribir un comando (ver
/// clearLineKeys en tools.ts). Solo el modo Windows de PSReadLine lo trae
/// asignado: aquí se asigna también para quien usa el modo Emacs o Vi. La
/// función se llama BackwardDeleteLine en PSReadLine 2.0 (PowerShell 5.1).
const PWSH_CLEAR_LINE: &str = "if ($env:OS -eq 'Windows_NT' -and (Get-Module PSReadLine)) { \
     try { Set-PSReadLineKeyHandler -Chord Ctrl+Home -Function BackwardDeleteInput -ErrorAction Stop } \
     catch { try { Set-PSReadLineKeyHandler -Chord Ctrl+Home -Function BackwardDeleteLine -ErrorAction Stop } catch { } } }; ";

fn pwsh_setup(style: &InputStyle) -> String {
    // Sin comillas dobles: así el argumento sobrevive intacto a la línea de
    // comandos de Windows.
    //
    // Marcas para la vista de chat, igual que zsh y bash:
    //   prompt → OSC 133;D;código (si corrió algo), OSC 7 y OSC 133;A
    //   Enter  → OSC 1717;cmd;texto y OSC 133;C (PSReadLine no tiene
    //            "preexec": envolvemos PSConsoleHostReadLine, que devuelve
    //            la línea justo después de Enter y antes de ejecutarla).
    let mut s = String::from(PWSH_ENV);
    s.push_str(
        "$global:__morphRan = $false; \
         $global:__morphPrompt = $function:prompt; \
         function global:prompt { $ok = $global:?; $ec = if ($ok) { 0 } elseif ($global:LASTEXITCODE) { $global:LASTEXITCODE } else { 1 }; \
         $e = [char]27; $b = [char]7; $m = ''; \
         if ($global:__morphRan) { $m = $e + ']133;D;' + $ec + $b; $global:__morphRan = $false }; \
         $p = $executionContext.SessionState.Path.CurrentLocation.ProviderPath; \
         $m + $e + ']7;file://localhost/' + ($p -replace '\\\\','/') + $b + (__morphEnv) + $e + ']133;A' + $b + (& $global:__morphPrompt) }; \
         Import-Module PSReadLine -ErrorAction SilentlyContinue; \
         if (Test-Path Function:\\PSConsoleHostReadLine) { $global:__morphReadLine = $function:PSConsoleHostReadLine; \
         function global:PSConsoleHostReadLine { $l = & $global:__morphReadLine; \
         if ($l -and $l.Trim()) { $global:__morphRan = $true; $t = $l -replace '[\\x00-\\x1f\\x7f]',' '; \
         [Console]::Write([char]27 + ']1717;cmd;' + $t + [char]7 + [char]27 + ']133;C' + [char]7) }; $l } }; ",
    );
    s.push_str(PWSH_CLEAR_LINE);
    let sgr = style.sgr();
    if !sgr.is_empty() {
        // "Default" es también el color con el que PSReadLine borra (escribe
        // espacios) al usar Retroceso: si llevara subrayado, la raya crecería
        // y nunca se borraría. Por eso el subrayado va solo en las palabras.
        let plain = InputStyle { underline: false, ..style.clone() }.sgr();
        let plain = if plain.is_empty() { "0".to_string() } else { plain };
        s.push_str(&format!(
            "if (Get-Module -ListAvailable PSReadLine) {{ $c = [char]27 + '[{sgr}m'; $d = [char]27 + '[{plain}m'; \
             Set-PSReadLineOption -Colors @{{ Default = $d; Command = $c; Parameter = $c; Variable = $c; String = $c; Number = $c; \
             Operator = $c; Member = $c; Type = $c; Keyword = $c }} }}"
        ));
    }
    s
}

#[derive(Debug, PartialEq, Eq)]
pub enum ShellKind {
    Zsh,
    Bash,
    PowerShell,
    Cmd,
    Wsl,
    Other,
}

pub fn kind_of(shell: &str) -> ShellKind {
    let name = Path::new(shell)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    match name.as_str() {
        "zsh" => ShellKind::Zsh,
        "bash" => ShellKind::Bash,
        "powershell" | "pwsh" => ShellKind::PowerShell,
        "cmd" => ShellKind::Cmd,
        "wsl" => ShellKind::Wsl,
        _ => ShellKind::Other,
    }
}

fn write_if_changed(path: &Path, content: &str) -> std::io::Result<()> {
    // Un checkout en Windows puede convertir los saltos de línea a CRLF:
    // bash (Git Bash o WSL) falla con "\r". Siempre se escriben con LF.
    let content = content.replace("\r\n", "\n");
    let content = content.as_str();
    if std::fs::read_to_string(path).map(|c| c == content).unwrap_or(false) {
        return Ok(());
    }
    std::fs::write(path, content)
}

/// Escribe los archivos de integración en `dir` (se reescriben si cambiaron).
fn install(dir: &Path) -> std::io::Result<()> {
    let zsh = dir.join("zsh");
    std::fs::create_dir_all(&zsh)?;
    for (name, content) in ZSH_FILES {
        write_if_changed(&zsh.join(name), content)?;
    }
    write_if_changed(&dir.join("morph.bash"), BASH_RC)
}

/// Dónde quedó de verdad una carpeta. En la app de Microsoft Store, Windows
/// desvía lo que la app escribe en AppData a una carpeta privada del paquete,
/// y los shells, que corren fuera de él, no la verían en la ruta original.
fn real_path(dir: PathBuf) -> PathBuf {
    if !crate::system::is_store_app() {
        return dir;
    }
    let Ok(real) = std::fs::canonicalize(dir.join("morph.bash")) else { return dir };
    let s = real.to_string_lossy();
    // Sin el prefijo \\?\ que agrega Windows: bash y WSL no lo entienden.
    let s = s.strip_prefix(r"\\?\").unwrap_or(&s);
    Path::new(s).parent().map(Path::to_path_buf).unwrap_or(dir)
}

/// Arma el comando del shell con la integración de Terminal Morph. Si algo
/// falla al prepararla, se abre el shell normal.
pub fn build_command(shell: &str, style: &InputStyle, data_dir: Option<PathBuf>, cwd: Option<&str>) -> CommandBuilder {
    let mut cmd = CommandBuilder::new(shell);
    cmd.env("MORPH_HIGHLIGHT", if style.highlight { "1" } else { "0" });
    cmd.env("MORPH_UNDERLINE", if style.underline { "1" } else { "0" });
    cmd.env("MORPH_CMD_COLOR", style.color_name());
    cmd.env("MORPH_CMD_SGR", style.sgr());
    let kind = kind_of(shell);
    let dir = data_dir.map(|d| d.join("shell-integration"));
    let ready = dir.as_deref().map(|d| install(d).is_ok()).unwrap_or(false);
    let dir = dir.map(|d| if ready { real_path(d) } else { d });

    match (kind, ready) {
        (ShellKind::Zsh, true) => {
            let dir = dir.unwrap();
            let user_zdotdir = std::env::var_os("ZDOTDIR").or_else(|| std::env::var_os("HOME"));
            if let Some(z) = user_zdotdir {
                cmd.env("MORPH_USER_ZDOTDIR", z);
            }
            cmd.env("ZDOTDIR", dir.join("zsh"));
            cmd.arg("-l");
        }
        (ShellKind::Bash, true) => {
            let dir = dir.unwrap();
            cmd.arg("--rcfile");
            cmd.arg(dir.join("morph.bash"));
            cmd.arg("-i");
        }
        (ShellKind::PowerShell, _) => {
            let setup = pwsh_setup(style);
            cmd.args(["-NoLogo", "-NoExit", "-Command", &setup]);
        }
        // WSL: el mismo bash de siempre con nuestra integración, leída desde
        // la carpeta de Windows (/mnt/c/…). Los MORPH_* pasan por WSLENV y la
        // carpeta de Linux de la pestaña (p. ej. /home/ana) con --cd.
        (ShellKind::Wsl, true) => {
            let rc = dir.unwrap().join("morph.bash");
            let mut wslenv = std::env::var("WSLENV").unwrap_or_default();
            for k in ["MORPH_HIGHLIGHT", "MORPH_UNDERLINE", "MORPH_CMD_COLOR", "MORPH_CMD_SGR", "TERM_PROGRAM"] {
                if !wslenv.is_empty() {
                    wslenv.push(':');
                }
                wslenv.push_str(k);
            }
            cmd.env("WSLENV", wslenv);
            if let Some(c) = cwd.filter(|c| c.starts_with('/')) {
                cmd.args(["--cd", c]);
            }
            match win_to_wsl(&rc.to_string_lossy()) {
                Some(p) => cmd.args(["-e", "bash", "--rcfile", &p, "-i"]),
                None => {}
            }
        }
        // cmd no tiene ganchos antes/después de cada comando: solo avisa la
        // carpeta (OSC 7) desde el prompt, así la pestaña es una terminal normal
        // (sin vista de chat) que sí sabe dónde está. Se respeta un PROMPT propio.
        (ShellKind::Cmd, _) => {
            if std::env::var_os("PROMPT").is_none() {
                cmd.env("PROMPT", CMD_PROMPT);
            }
        }
        // Shell de login (-l): las apps abiertas desde Finder no heredan el
        // PATH de la terminal, así que el shell lo carga de tus archivos.
        // En Windows (WSL, cmd, nu) no: `wsl.exe -l` lista las distros y sale.
        _ if cfg!(windows) => {}
        _ => {
            cmd.arg("-l");
        }
    }
    cmd
}

/// C:\\Users\\ana\\x → /mnt/c/Users/ana/x (cómo ve WSL los discos de Windows).
fn win_to_wsl(p: &str) -> Option<String> {
    let mut chars = p.chars();
    let drive = chars.next()?;
    if !drive.is_ascii_alphabetic() || chars.next()? != ':' {
        return None;
    }
    let rest: String = chars.collect::<String>().replace('\\', "/");
    Some(format!("/mnt/{}{}", drive.to_ascii_lowercase(), rest))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rutas_para_wsl() {
        assert_eq!(win_to_wsl("C:\\Users\\Ana Pérez\\AppData\\morph.bash").as_deref(), Some("/mnt/c/Users/Ana Pérez/AppData/morph.bash"));
        assert_eq!(win_to_wsl("/home/ana"), None);
    }

    #[test]
    fn reconoce_shells() {
        assert_eq!(kind_of("/bin/zsh"), ShellKind::Zsh);
        assert_eq!(kind_of("/opt/homebrew/bin/bash"), ShellKind::Bash);
        assert_eq!(kind_of("powershell.exe"), ShellKind::PowerShell);
        assert_eq!(kind_of("/usr/local/bin/fish"), ShellKind::Other);
        assert_eq!(kind_of("cmd.exe"), ShellKind::Cmd);
        assert_eq!(kind_of("wsl.exe"), ShellKind::Wsl);
        assert!(CMD_PROMPT.starts_with("$E]133;D$E\\"));
        assert!(CMD_PROMPT.ends_with("$E]133;A$E\\$P$G"));
    }

    #[test]
    fn powershell_sin_comillas_dobles() {
        let s = pwsh_setup(&InputStyle { highlight: true, underline: true, color: "cyan".into() });
        assert!(!s.contains('"'));
        assert!(s.contains(r"-replace '\\','/'"));
        assert!(s.contains("[36;4m"));
        // El color con el que se borra no lleva subrayado.
        assert!(s.contains("$d = [char]27 + '[36m'"));
        assert!(s.contains("Default = $d"));
    }

    #[test]
    fn powershell_marca_prompts_y_comandos() {
        // Sin estas marcas la vista de chat nunca se activa en Windows.
        let s = pwsh_setup(&InputStyle { highlight: false, underline: false, color: "x".into() });
        assert!(!s.contains('"'));
        assert!(s.contains("]133;A"));
        assert!(s.contains("]133;C"));
        assert!(s.contains("]133;D;"));
        assert!(s.contains("]1717;cmd;"));
        assert!(s.contains("function global:PSConsoleHostReadLine"));
    }

    #[test]
    fn estilo_de_entrada() {
        let st = |h, u, c: &str| InputStyle { highlight: h, underline: u, color: c.into() }.sgr();
        assert_eq!(st(true, false, "magenta"), "35");
        assert_eq!(st(true, true, "green"), "32;4");
        assert_eq!(st(false, true, "green"), "4");
        assert_eq!(st(false, false, "x"), "");
        assert_eq!(st(true, false, "rojo; rm -rf"), "35");
    }

    #[test]
    fn instala_archivos() {
        let dir = std::env::temp_dir().join(format!("morph-test-{}", std::process::id()));
        install(&dir).unwrap();
        assert!(dir.join("zsh/.zshrc").exists());
        assert!(!std::fs::read_to_string(dir.join("morph.bash")).unwrap().contains('\r'));
        write_if_changed(&dir.join("x.sh"), "a\r\nb\r\n").unwrap();
        assert_eq!(std::fs::read_to_string(dir.join("x.sh")).unwrap(), "a\nb\n");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn entorno_de_powershell_sin_comillas_dobles() {
        // Va dentro de -Command: las comillas dobles se pierden en Windows.
        assert!(!PWSH_ENV.contains('"'));
        let setup = pwsh_setup(&InputStyle::default());
        assert!(setup.starts_with(PWSH_ENV));
        assert!(setup.contains("(__morphEnv) + $e + ']133;A'"));
    }
}

/// Pruebas con los shells de verdad de Windows (corren en la PC con Windows
/// del CI): que cada uno mande las marcas que usa la vista de chat.
#[cfg(all(test, windows))]
mod windows_reales {
    use super::*;
    use portable_pty::{native_pty_system, PtySize};
    use std::path::Path;
    use std::io::{Read, Write};
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    /// Ctrl+Inicio: lo que manda la app para borrar la línea en cmd y PowerShell
    /// (clearLineKeys en tools.ts).
    const BORRAR: &str = "\x1b[1;5H";

    /// Abre el shell con la integración, escribe `echo hola` y devuelve todo lo que imprimió.
    fn correr(shell: &str) -> String {
        escribir(shell, &["echo hola\r"])
    }

    /// Abre el shell con la integración, escribe cada texto y devuelve todo lo que imprimió.
    fn escribir(shell: &str, textos: &[&str]) -> String {
        // En AppData, como la app: ahí es donde el paquete de la tienda desvía lo que se escribe.
        let base = std::env::var_os("APPDATA").map(std::path::PathBuf::from).unwrap_or_else(std::env::temp_dir);
        let dir = base.join(format!("morph-win-{}-{}", std::process::id(), Path::new(shell).file_stem().unwrap().to_string_lossy()));
        let pair = native_pty_system().openpty(PtySize { rows: 30, cols: 120, pixel_width: 0, pixel_height: 0 }).unwrap();
        let cmd = build_command(shell, &InputStyle::default(), Some(dir.clone()), None);
        let mut child = pair.slave.spawn_command(cmd).unwrap();
        drop(pair.slave);
        let out = Arc::new(Mutex::new(Vec::<u8>::new()));
        let writer = Arc::new(Mutex::new(pair.master.take_writer().unwrap()));
        let mut reader = pair.master.try_clone_reader().unwrap();
        {
            let (out, writer) = (out.clone(), writer.clone());
            std::thread::spawn(move || {
                let mut buf = [0u8; 8192];
                while let Ok(n) = reader.read(&mut buf) {
                    if n == 0 {
                        break;
                    }
                    let chunk = &buf[..n];
                    // ConPTY pregunta dónde está el cursor al arrancar y espera respuesta.
                    if chunk.windows(4).any(|w| w == b"\x1b[6n") {
                        let _ = writer.lock().unwrap().write_all(b"\x1b[1;1R");
                    }
                    out.lock().unwrap().extend_from_slice(chunk);
                }
            });
        }
        let esperar = |pat: &str, secs: u64| {
            let t = Instant::now();
            while t.elapsed() < Duration::from_secs(secs) {
                if String::from_utf8_lossy(&out.lock().unwrap()).contains(pat) {
                    return;
                }
                std::thread::sleep(Duration::from_millis(100));
            }
        };
        esperar("]133;A", 20);
        for t in textos {
            writer.lock().unwrap().write_all(t.as_bytes()).unwrap();
            std::thread::sleep(Duration::from_millis(if t.ends_with('\r') { 3000 } else { 500 }));
        }
        let _ = writer.lock().unwrap().write_all(b"exit\r");
        std::thread::sleep(Duration::from_secs(1));
        let _ = child.kill();
        std::fs::remove_dir_all(dir).ok();
        let s = String::from_utf8_lossy(&out.lock().unwrap()).into_owned();
        println!("--- {shell} ---\n{}", s.escape_debug());
        s
    }

    /// Dentro del paquete MSIX: cada shell escribe en AppData y en el registro
    /// del usuario. `msstore/probar.ps1` revisa desde fuera que se vean, es
    /// decir, que lo que instale el usuario (npm -g, pip…) quede en su lugar real.
    #[test]
    #[ignore = "la corre msstore/probar.ps1 dentro del paquete"]
    fn sonda_appdata() {
        println!("SONDA paquete={}", crate::system::is_store_app());
        // Control: lo que escribe la propia app (no un shell) sí se desvía si el
        // paquete está virtualizado. Sin esto, la prueba no demostraría nada.
        let propia = Path::new(&std::env::var("APPDATA").unwrap()).join("MorphSondaApp");
        std::fs::create_dir_all(&propia).unwrap();
        std::fs::write(propia.join("app.txt"), "x").unwrap();
        escribir("cmd.exe", &["mkdir \"%APPDATA%\\MorphSonda\"\r", "echo x> \"%APPDATA%\\MorphSonda\\cmd.txt\"\r", "reg add HKCU\\Software\\MorphSonda /v cmd /d x /f\r"]);
        escribir("powershell.exe", &["mkdir \"$env:LOCALAPPDATA\\MorphSonda\"\r", "cmd /c \"echo x> %LOCALAPPDATA%\\MorphSonda\\nieto.txt\"\r"]);
    }

    fn marcas(s: &str) -> usize {
        s.matches("]133;A").count()
    }

    #[test]
    fn windows_powershell() {
        let s = correr("powershell.exe");
        assert!(s.contains("]1717;cmd;echo hola"), "falta el comando");
        assert!(s.contains("]133;C"), "falta el inicio de la salida");
        assert!(s.contains("]133;D;0"), "falta el fin con código 0");
        assert!(marcas(&s) >= 2, "faltan prompts");
    }

    #[test]
    fn windows_cmd() {
        let s = correr("cmd.exe");
        assert!(s.contains("]7;file://localhost/"), "falta la carpeta");
        assert!(s.contains("]133;D"), "falta el fin del comando");
        assert!(marcas(&s) >= 2, "faltan prompts");
    }

    #[test]
    fn windows_git_bash() {
        let bash = Path::new(&std::env::var("ProgramFiles").unwrap_or_default()).join("Git\\bin\\bash.exe");
        if !bash.is_file() {
            println!("Git Bash no está instalado: se omite");
            return;
        }
        let s = correr(&bash.to_string_lossy());
        assert!(s.contains("]133;C"), "bash no cargó la integración");
        assert!(marcas(&s) >= 2, "faltan prompts");
    }

    fn pwsh7() -> Option<String> {
        let pwsh = Path::new(&std::env::var("ProgramFiles").unwrap_or_default()).join("PowerShell\\7\\pwsh.exe");
        if !pwsh.is_file() {
            println!("PowerShell 7 no está instalado: se omite");
            return None;
        }
        Some(pwsh.to_string_lossy().into_owned())
    }

    /// Borrar la línea antes del comando: ni el prefijo ni lo que había a
    /// medias deben llegar al shell. El resultado no aparece en lo que se
    /// escribe, así que solo sale si el comando corrió de verdad.
    #[test]
    fn windows_borra_la_linea_cmd() {
        let s = escribir("cmd.exe", &[&format!("{BORRAR}set /a 700000+77\r"), "basura a medias", &format!("{BORRAR}set /a 800000+88\r")]);
        assert!(s.contains("700077"), "no corrió con la línea vacía");
        assert!(s.contains("800088"), "no borró el texto a medias");
    }

    #[test]
    fn windows_borra_la_linea_powershell() {
        for shell in [Some("powershell.exe".to_string()), pwsh7()].into_iter().flatten() {
            for modo in ["Windows", "Emacs", "Vi"] {
                // Como si el perfil del usuario eligiera el modo de edición: se
                // cambia (eso borra las teclas asignadas) y se asignan otra vez.
                let archivo = std::env::temp_dir().join(format!("morph-modo-{}-{modo}.ps1", std::process::id()));
                std::fs::write(&archivo, format!("Set-PSReadLineOption -EditMode {modo}; {PWSH_CLEAR_LINE}")).unwrap();
                let cargar = format!("Invoke-Expression (Get-Content -Raw '{}')\r", archivo.display());
                let s = escribir(
                    &shell,
                    &[&cargar, &format!("{BORRAR}& \"$env:ComSpec\" /c 'set /a 700000+77'\r"), "basura a medias", &format!("{BORRAR}\"r=$(800000+88)\"\r")],
                );
                std::fs::remove_file(&archivo).ok();
                assert!(s.contains("700077"), "{shell} {modo}: no corrió con la línea vacía");
                assert!(s.contains("r=800088"), "{shell} {modo}: no borró el texto a medias");
            }
        }
    }

    #[test]
    fn windows_pwsh7() {
        let Some(pwsh) = pwsh7() else { return };
        let s = correr(&pwsh);
        assert!(s.contains("]1717;cmd;echo hola"));
        assert!(s.contains("]133;D;0"));
    }

    #[test]
    fn windows_wsl() {
        // WSL solo existe para el usuario que lo instaló (no para un servicio).
        let ok = crate::proc::quiet("wsl.exe").args(["-e", "true"]).status().map(|s| s.success()).unwrap_or(false);
        if !ok {
            println!("WSL no está disponible para este usuario: se omite");
            return;
        }
        let s = correr("wsl.exe");
        assert!(s.contains("]1717;cmd;echo hola"));
        assert!(s.contains("]133;D;0"));
        assert!(s.contains("]7;file://"));
    }
}
