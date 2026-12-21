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
/// Prompt de cmd: OSC 7 con la carpeta ($P) terminado en ESC \\, y luego el
/// prompt de siempre (C:\\carpeta>).
const CMD_PROMPT: &str = "$E]7;file://localhost/$P$E\\$P$G";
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
        _ => ShellKind::Other,
    }
}

fn write_if_changed(path: &Path, content: &str) -> std::io::Result<()> {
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

/// Arma el comando del shell con la integración de Terminal Morph. Si algo
/// falla al prepararla, se abre el shell normal.
pub fn build_command(shell: &str, style: &InputStyle, data_dir: Option<PathBuf>) -> CommandBuilder {
    let mut cmd = CommandBuilder::new(shell);
    cmd.env("MORPH_HIGHLIGHT", if style.highlight { "1" } else { "0" });
    cmd.env("MORPH_UNDERLINE", if style.underline { "1" } else { "0" });
    cmd.env("MORPH_CMD_COLOR", style.color_name());
    cmd.env("MORPH_CMD_SGR", style.sgr());
    let kind = kind_of(shell);
    let dir = data_dir.map(|d| d.join("shell-integration"));
    let ready = dir.as_deref().map(|d| install(d).is_ok()).unwrap_or(false);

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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reconoce_shells() {
        assert_eq!(kind_of("/bin/zsh"), ShellKind::Zsh);
        assert_eq!(kind_of("/opt/homebrew/bin/bash"), ShellKind::Bash);
        assert_eq!(kind_of("powershell.exe"), ShellKind::PowerShell);
        assert_eq!(kind_of("/usr/local/bin/fish"), ShellKind::Other);
        assert_eq!(kind_of("cmd.exe"), ShellKind::Cmd);
        assert_eq!(CMD_PROMPT, "$E]7;file://localhost/$P$E\\$P$G");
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
        assert!(dir.join("morph.bash").exists());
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
