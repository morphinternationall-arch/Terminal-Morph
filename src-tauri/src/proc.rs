//! Procesos auxiliares (git, docker…) sin ventana de consola.
use std::ffi::OsStr;
use std::process::Command;

/// Como `Command::new`, pero en Windows no abre una ventana de consola
/// (la app es gráfica: sin esto cada git o docker mostraba una ventana).
pub fn quiet<S: AsRef<OsStr>>(program: S) -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}
