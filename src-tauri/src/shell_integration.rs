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
const BASH_RC: &str = include_str!("../shell/morph.bash");

/// Integración para PowerShell: avisa la carpeta actual (OSC 7) en cada
/// prompt y, si está activo, colorea lo que escribes con PSReadLine. Va en
/// línea con -Command para no depender de la política de ejecución.
fn pwsh_setup(highlight: bool) -> String {
    // Sin comillas dobles: así el argumento sobrevive intacto a la línea de
    // comandos de Windows.
    let mut s = String::from(
        "$global:__morphPrompt = $function:prompt; \
         function global:prompt { $p = $executionContext.SessionState.Path.CurrentLocation.ProviderPath; \
         ([char]27 + ']7;file://localhost/' + ($p -replace '\\\\','/') + [char]7) + (& $global:__morphPrompt) }; ",
    );
    if highlight {
        s.push_str(
            "if (Get-Module -ListAvailable PSReadLine) { $e = [char]27; \
             Set-PSReadLineOption -Colors @{ Default = $e + '[35m'; Command = $e + '[95m'; Parameter = $e + '[35m'; Variable = $e + '[35m' } }",
        );
    }
    s
}

#[derive(Debug, PartialEq, Eq)]
pub enum ShellKind {
    Zsh,
    Bash,
    PowerShell,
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
pub fn build_command(shell: &str, highlight: bool, data_dir: Option<PathBuf>) -> CommandBuilder {
    let mut cmd = CommandBuilder::new(shell);
    cmd.env("MORPH_HIGHLIGHT", if highlight { "1" } else { "0" });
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
            let setup = pwsh_setup(highlight);
            cmd.args(["-NoLogo", "-NoExit", "-Command", &setup]);
        }
        // Shell de login (-l): las apps abiertas desde Finder no heredan el
        // PATH de la terminal, así que el shell lo carga de tus archivos.
        _ => cmd.arg("-l"),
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
    }

    #[test]
    fn powershell_sin_comillas_dobles() {
        let s = pwsh_setup(true);
        assert!(!s.contains('"'));
        assert!(s.contains(r"-replace '\\','/'"));
    }

    #[test]
    fn instala_archivos() {
        let dir = std::env::temp_dir().join(format!("morph-test-{}", std::process::id()));
        install(&dir).unwrap();
        assert!(dir.join("zsh/.zshrc").exists());
        assert!(dir.join("morph.bash").exists());
        std::fs::remove_dir_all(dir).ok();
    }
}
