//! Espacio de IA: detectar agentes, copias aisladas (git worktree) y revisión
//! de los cambios que hace cada sesión.

use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::Output;

fn git(dir: &str, args: &[&str]) -> Result<Output, String> {
    crate::tools::git_cmd().arg("-C").arg(dir).args(args).output().map_err(|e| format!("no se pudo correr git: {e}"))
}

/// Corre git y devuelve su salida, o el error que imprimió.
fn git_ok(dir: &str, args: &[&str]) -> Result<String, String> {
    let o = git(dir, args)?;
    if o.status.success() {
        Ok(String::from_utf8_lossy(&o.stdout).into_owned())
    } else {
        // Algunos errores (p. ej. «nothing to commit») salen por stdout.
        let err = String::from_utf8_lossy(&o.stderr).trim().to_string();
        let out = String::from_utf8_lossy(&o.stdout).trim().to_string();
        Err(if !err.is_empty() { err } else if !out.is_empty() { out } else { format!("git {} falló", args.join(" ")) })
    }
}

fn home() -> Option<PathBuf> {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from)
}

/// Busca un programa: primero en las carpetas típicas (las apps abiertas desde
/// Finder tienen un PATH mínimo) y luego preguntándole al shell de login.
fn find_program(name: &str) -> Option<String> {
    let mut dirs: Vec<PathBuf> = vec![];
    if let Some(h) = home() {
        for d in [".local/bin", ".claude/local", ".npm-global/bin", ".bun/bin", ".volta/bin", "AppData/Roaming/npm"] {
            dirs.push(h.join(d));
        }
    }
    for d in ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"] {
        dirs.push(PathBuf::from(d));
    }
    if let Some(path) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&path));
    }
    for d in dirs {
        let exts: &[&str] = if cfg!(windows) { &[".exe", ".cmd", ""] } else { &[""] };
        for cand in exts.iter().map(|e| d.join(format!("{name}{e}"))) {
            if cand.is_file() {
                return Some(cand.to_string_lossy().into_owned());
            }
        }
    }
    if cfg!(windows) {
        return None;
    }
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
    let o = crate::proc::quiet(shell).args(["-lc", &format!("command -v {name}")]).output().ok()?;
    let p = String::from_utf8_lossy(&o.stdout).lines().last()?.trim().to_string();
    (o.status.success() && p.starts_with('/')).then_some(p)
}

#[derive(Serialize)]
pub struct AgentInfo {
    id: String,
    path: Option<String>,
}

/// Qué agentes están instalados (Claude Code y Codex).
#[tauri::command(async)]
pub fn agents_detect() -> Vec<AgentInfo> {
    ["claude", "codex"].iter().map(|id| AgentInfo { id: id.to_string(), path: find_program(id) }).collect()
}

#[derive(Serialize, Debug)]
pub struct Worktree {
    path: String,
    branch: String,
    /// Rama donde estaba el repo al crear la copia (a donde se integra).
    base: String,
    root: String,
}

/// Nombre seguro para carpeta y rama.
pub fn slug(name: &str) -> String {
    let s: String = name
        .to_lowercase()
        .chars()
        .map(|c| match c {
            'á' | 'à' | 'ä' => 'a',
            'é' | 'è' | 'ë' => 'e',
            'í' | 'ì' | 'ï' => 'i',
            'ó' | 'ò' | 'ö' => 'o',
            'ú' | 'ù' | 'ü' => 'u',
            'ñ' => 'n',
            c if c.is_ascii_alphanumeric() => c,
            _ => '-',
        })
        .collect();
    let s = s.split('-').filter(|p| !p.is_empty()).collect::<Vec<_>>().join("-");
    let s: String = s.chars().take(40).collect();
    if s.is_empty() { "sesion".into() } else { s }
}

/// Crea una copia aislada del repo (git worktree) en una rama nueva, junto al
/// repo, en `.morph-worktrees/<repo>/<sesión>`.
#[tauri::command(async)]
pub fn worktree_create(dir: String, name: String) -> Result<Worktree, String> {
    let root = git_ok(&dir, &["rev-parse", "--show-toplevel"])?.trim().to_string();
    let base = git_ok(&root, &["rev-parse", "--abbrev-ref", "HEAD"])?.trim().to_string();
    if base == "HEAD" {
        return Err("el repo no está en una rama (HEAD suelto)".into());
    }
    let root_path = Path::new(&root);
    let repo_name = root_path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "repo".into());
    let parent = root_path.parent().ok_or("el repo no tiene carpeta padre")?;
    let base_slug = slug(&name);
    let mut n = 1;
    let (path, branch) = loop {
        let s = if n == 1 { base_slug.clone() } else { format!("{base_slug}-{n}") };
        let path = parent.join(".morph-worktrees").join(&repo_name).join(&s);
        let branch = format!("morph/{s}");
        let exists = git(&root, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{branch}")])?.status.success();
        if !path.exists() && !exists {
            break (path, branch);
        }
        n += 1;
    };
    let p = path.to_string_lossy().into_owned();
    git_ok(&root, &["worktree", "add", "-b", &branch, &p, "HEAD"])?;
    Ok(Worktree { path: p, branch, base, root })
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Change {
    path: String,
    /// "M" modificado, "A" nuevo, "D" borrado, "R" renombrado.
    status: String,
    added: u32,
    removed: u32,
    /// Ya aprobado (en el índice de git).
    approved: bool,
    /// Ya guardado en un commit de la rama (p. ej. el agente hizo commit): solo falta integrarlo.
    saved: bool,
}

/// Punto de comparación: el commit donde nació la copia, o HEAD si no hay base.
fn compare_point(dir: &str, base: Option<&str>) -> String {
    base.and_then(|b| git_ok(dir, &["merge-base", "HEAD", b]).ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "HEAD".into())
}

pub fn parse_name_status(out: &str) -> Vec<(String, String)> {
    out.lines()
        .filter_map(|l| {
            let mut parts = l.split('\t');
            let st = parts.next()?.chars().next()?.to_string();
            let path = parts.last()?.to_string();
            Some((st, path))
        })
        .collect()
}

pub fn parse_numstat(out: &str) -> std::collections::HashMap<String, (u32, u32)> {
    out.lines()
        .filter_map(|l| {
            let mut p = l.split('\t');
            let a = p.next()?.parse().unwrap_or(0);
            let r = p.next()?.parse().unwrap_or(0);
            let path = p.last()?;
            // Renombres: "viejo => nuevo" o "dir/{a => b}/x"
            let path = if let Some((pre, rest)) = path.split_once('{') {
                let (inner, post) = rest.split_once('}').unwrap_or((rest, ""));
                format!("{pre}{}{post}", inner.split(" => ").last().unwrap_or(inner))
            } else {
                path.split(" => ").last().unwrap_or(path).to_string()
            };
            Some((path, (a, r)))
        })
        .collect()
}

/// Archivos que cambió la sesión respecto al punto de partida.
#[tauri::command(async)]
pub fn session_changes(dir: String, base: Option<String>) -> Result<Vec<Change>, String> {
    let from = compare_point(&dir, base.as_deref());
    let names = git_ok(&dir, &["diff", "--name-status", "-M", &from])?;
    let nums = parse_numstat(&git_ok(&dir, &["diff", "--numstat", "-M", &from])?);
    let staged_out = git_ok(&dir, &["diff", "--cached", "--name-only", &from])?;
    let unstaged_out = git_ok(&dir, &["diff", "--name-only"])?;
    // Lo que cambió desde el último commit; lo demás ya está guardado en la rama.
    let since_head_out = git_ok(&dir, &["diff", "HEAD", "--name-only", "--no-renames"])?;
    let unstaged: Vec<&str> = unstaged_out.lines().collect();
    let staged: Vec<&str> = staged_out.lines().collect();
    let since_head: Vec<&str> = since_head_out.lines().collect();
    let mut out: Vec<Change> = parse_name_status(&names)
        .into_iter()
        .map(|(status, path)| {
            let (added, removed) = nums.get(&path).copied().unwrap_or((0, 0));
            let saved = !since_head.contains(&path.as_str());
            let approved = saved || (staged.contains(&path.as_str()) && !unstaged.contains(&path.as_str()));
            Change { path, status, added, removed, approved, saved }
        })
        .collect();
    // Archivos nuevos que git todavía no sigue.
    for path in git_ok(&dir, &["ls-files", "--others", "--exclude-standard"])?.lines() {
        let added = std::fs::read(Path::new(&dir).join(path))
            .map(|b| if b.contains(&0) { 0 } else { b.iter().filter(|c| **c == b'\n').count() as u32 })
            .unwrap_or(0);
        out.push(Change { path: path.to_string(), status: "A".into(), added, removed: 0, approved: false, saved: false });
    }
    out.truncate(500);
    Ok(out)
}

/// Diff unificado de un archivo.
#[tauri::command(async)]
pub fn session_file_diff(dir: String, base: Option<String>, file: String) -> Result<String, String> {
    let from = compare_point(&dir, base.as_deref());
    let tracked = !git_ok(&dir, &["ls-files", "--", &file])?.trim().is_empty();
    if tracked || !Path::new(&dir).join(&file).exists() {
        return git_ok(&dir, &["diff", "-M", "--no-color", "--no-ext-diff", &from, "--", &file]);
    }
    // Archivo nuevo sin seguir: git diff --no-index sale con 1 cuando hay diferencias.
    let o = git(&dir, &["diff", "--no-color", "--no-ext-diff", "--no-index", "--", "/dev/null", &file])?;
    Ok(String::from_utf8_lossy(&o.stdout).into_owned())
}

/// Aprueba un archivo: lo pasa al índice (queda listo para el commit).
#[tauri::command(async)]
pub fn change_approve(dir: String, file: String) -> Result<(), String> {
    git_ok(&dir, &["add", "-A", "--", &file]).map(|_| ())
}

/// Rechaza un archivo: lo deja como estaba en el punto de partida (o lo borra si es nuevo).
#[tauri::command(async)]
pub fn change_reject(dir: String, base: Option<String>, file: String) -> Result<(), String> {
    let from = compare_point(&dir, base.as_deref());
    let existed = git(&dir, &["cat-file", "-e", &format!("{from}:{file}")])?.status.success();
    if existed {
        git_ok(&dir, &["checkout", &from, "--", &file]).map(|_| ())
    } else {
        let _ = git(&dir, &["rm", "--cached", "--force", "--quiet", "--ignore-unmatch", "--", &file]);
        let full = Path::new(&dir).join(&file);
        if full.exists() {
            std::fs::remove_file(&full).map_err(|e| format!("no se pudo borrar {file}: {e}"))?;
        }
        Ok(())
    }
}

/// Guarda lo aprobado como commit en la rama de la copia.
#[tauri::command(async)]
pub fn worktree_commit(dir: String, message: String) -> Result<String, String> {
    let msg = if message.trim().is_empty() { "Cambios aprobados en Terminal Morph" } else { message.trim() };
    if git(&dir, &["diff", "--cached", "--quiet"])?.status.success() {
        return Err("no hay nada nuevo que guardar: lo aprobado ya está en un commit de la rama".into());
    }
    git_ok(&dir, &["commit", "-m", msg])?;
    Ok(git_ok(&dir, &["rev-parse", "--short", "HEAD"])?.trim().to_string())
}

/// Integra la rama de la copia en la rama base del repo original.
#[tauri::command(async)]
pub fn worktree_merge(root: String, branch: String, base: String) -> Result<(), String> {
    let current = git_ok(&root, &["rev-parse", "--abbrev-ref", "HEAD"])?.trim().to_string();
    if current != base {
        return Err(format!("el repo original está en «{current}», no en «{base}»; cámbialo de rama para integrar"));
    }
    let dirty = git_ok(&root, &["status", "--porcelain", "--untracked-files=no"])?;
    if !dirty.trim().is_empty() {
        let files: Vec<&str> = dirty.lines().filter_map(|l| l.get(3..)).take(5).collect();
        let more = dirty.lines().count().saturating_sub(files.len());
        let extra = if more > 0 { format!(" y {more} más") } else { String::new() };
        return Err(format!("el repo original ({root}) tiene cambios sin guardar en {}{extra}; haz commit o stash antes de integrar", files.join(", ")));
    }
    let msg = format!("Integra {branch}");
    match git_ok(&root, &["merge", "--no-ff", "-m", &msg, &branch]) {
        Ok(_) => Ok(()),
        Err(e) => {
            let _ = git(&root, &["merge", "--abort"]);
            Err(format!("no se pudo integrar sin conflictos: {e}"))
        }
    }
}

/// Borra la copia aislada y su rama.
#[tauri::command(async)]
pub fn worktree_remove(root: String, path: String, branch: String) -> Result<(), String> {
    // En Windows un antivirus o el indexador pueden retener un archivo un
    // instante justo después de cerrar los procesos: se reintenta con calma.
    let mut tries = 0;
    loop {
        match git_ok(&root, &["worktree", "remove", "--force", &path]) {
            Ok(_) => break,
            Err(e) if tries < 3 => {
                tries += 1;
                let _ = e;
                std::thread::sleep(std::time::Duration::from_millis(200 * tries));
            }
            Err(e) => return Err(e),
        }
    }
    let _ = git(&root, &["branch", "-D", &branch]);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(dir: &Path, args: &[&str]) {
        let o = crate::tools::git_cmd().arg("-C").arg(dir).args(args).output().unwrap();
        assert!(o.status.success(), "git {:?}: {}", args, String::from_utf8_lossy(&o.stderr));
    }

    #[test]
    fn nombres_seguros() {
        assert_eq!(slug("Refactor de reintentos (v2)"), "refactor-de-reintentos-v2");
        assert_eq!(slug("Año ñoño"), "ano-nono");
        assert_eq!(slug("!!!"), "sesion");
    }

    #[test]
    fn lee_numstat_con_renombres() {
        let m = parse_numstat("3\t1\tsrc/a.ts\n0\t0\tsrc/{viejo => nuevo}/b.ts\n-\t-\timg.png\n");
        assert_eq!(m["src/a.ts"], (3, 1));
        assert!(m.contains_key("src/nuevo/b.ts"));
        assert_eq!(m["img.png"], (0, 0));
    }

    #[test]
    fn flujo_de_copia_aislada() {
        let tmp = std::env::temp_dir().join(format!("morph-wt-{}", std::process::id()));
        let repo = tmp.join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        run(&repo, &["init", "-q", "-b", "main"]);
        run(&repo, &["config", "user.email", "t@t"]);
        run(&repo, &["config", "user.name", "t"]);
        std::fs::write(repo.join("a.txt"), "uno\n").unwrap();
        std::fs::write(repo.join("b.txt"), "dos\n").unwrap();
        run(&repo, &["add", "."]);
        run(&repo, &["commit", "-qm", "inicio"]);
        let r = repo.to_string_lossy().into_owned();

        let wt = worktree_create(r.clone(), "Mi sesión".into()).unwrap();
        assert_eq!(wt.branch, "morph/mi-sesion");
        assert_eq!(wt.base, "main");
        let w = Path::new(&wt.path);
        std::fs::write(w.join("a.txt"), "uno\ncambio\n").unwrap();
        std::fs::write(w.join("b.txt"), "dos\nmalo\n").unwrap();
        std::fs::write(w.join("nuevo.txt"), "hola\n").unwrap();

        let base = Some(wt.base.clone());
        let ch = session_changes(wt.path.clone(), base.clone()).unwrap();
        assert_eq!(ch.len(), 3, "{ch:?}");
        let a = ch.iter().find(|c| c.path == "a.txt").unwrap();
        assert_eq!((a.added, a.removed, a.approved), (1, 0, false));
        assert!(session_file_diff(wt.path.clone(), base.clone(), "nuevo.txt".into()).unwrap().contains("+hola"));

        change_approve(wt.path.clone(), "a.txt".into()).unwrap();
        change_approve(wt.path.clone(), "nuevo.txt".into()).unwrap();
        change_reject(wt.path.clone(), base.clone(), "b.txt".into()).unwrap();
        let ch = session_changes(wt.path.clone(), base.clone()).unwrap();
        assert_eq!(ch.len(), 2);
        assert!(ch.iter().all(|c| c.approved));

        assert!(ch.iter().all(|c| !c.saved));

        worktree_commit(wt.path.clone(), "Aprobado".into()).unwrap();
        // Ya guardados en la rama: siguen en la lista (falta integrar) pero no hay nada que guardar.
        let ch = session_changes(wt.path.clone(), base.clone()).unwrap();
        assert_eq!(ch.len(), 2);
        assert!(ch.iter().all(|c| c.saved && c.approved));
        assert!(worktree_commit(wt.path.clone(), "otra vez".into()).unwrap_err().contains("nada nuevo"));
        worktree_merge(wt.root.clone(), wt.branch.clone(), wt.base.clone()).unwrap();
        assert_eq!(std::fs::read_to_string(repo.join("a.txt")).unwrap(), "uno\ncambio\n");
        assert_eq!(std::fs::read_to_string(repo.join("b.txt")).unwrap(), "dos\n");
        assert!(repo.join("nuevo.txt").exists());

        worktree_remove(wt.root.clone(), wt.path.clone(), wt.branch.clone()).unwrap();
        assert!(!w.exists());
        std::fs::remove_dir_all(tmp).unwrap();
    }
}
