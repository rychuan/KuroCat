use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::Command;

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalPathInfo {
    pub path: String,
    pub name: String,
    pub is_dir: bool,
}

fn expand_path(raw: &str) -> Result<PathBuf, String> {
    let raw = raw.trim();
    if let Some(rest) = raw.strip_prefix("~/") {
        let home = std::env::var_os("HOME").map(PathBuf::from).ok_or("HOME is unavailable")?;
        return Ok(home.join(rest));
    }
    if !raw.starts_with('/') {
        return Err("path must be absolute or start with ~/".into());
    }
    Ok(PathBuf::from(raw))
}

fn inspect(raw: &str) -> Result<LocalPathInfo, String> {
    let candidate = expand_path(raw)?;
    let path = candidate.canonicalize().map_err(|error| format!("could not resolve path: {error}"))?;
    let metadata = path.metadata().map_err(|error| format!("could not inspect path: {error}"))?;
    Ok(LocalPathInfo {
        name: path.file_name().and_then(|name| name.to_str()).unwrap_or("/").to_string(),
        is_dir: metadata.is_dir(),
        path: path.to_string_lossy().into_owned(),
    })
}

fn finder_arguments(path: &Path) -> [String; 2] {
    ["-R".into(), path.to_string_lossy().into_owned()]
}

#[tauri::command]
pub async fn local_chat_inspect_path(path: String) -> Result<LocalPathInfo, String> {
    tauri::async_runtime::spawn_blocking(move || inspect(&path))
        .await
        .map_err(|error| format!("path inspection task failed: {error}"))?
}

#[cfg(target_os = "macos")]
fn reveal(path: &Path) -> Result<(), String> {
    let status = Command::new("open")
        .args(finder_arguments(path))
        .status()
        .map_err(|error| format!("could not open Finder: {error}"))?;
    if status.success() { Ok(()) } else { Err("Finder could not reveal this path".into()) }
}

#[tauri::command]
pub async fn local_chat_reveal_path(path: String) -> Result<(), String> {
    let info = inspect(&path)?;
    #[cfg(target_os = "macos")]
    {
        return tauri::async_runtime::spawn_blocking(move || reveal(Path::new(&info.path)))
            .await
            .map_err(|error| format!("Finder task failed: {error}"))?;
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = info;
        Err("reveal in Finder is macOS only".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inspection_accepts_existing_absolute_paths_and_rejects_relative_input() {
        let root = std::env::temp_dir().join(format!("kurocat-item192-path-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let file = root.join("a file.rs");
        std::fs::write(&file, "fn main() {}").unwrap();
        let info = inspect(file.to_str().unwrap()).unwrap();
        assert_eq!(info.path, file.canonicalize().unwrap().to_string_lossy());
        assert_eq!(info.name, "a file.rs");
        assert!(!info.is_dir);
        assert!(inspect("Cargo.toml").is_err(), "an existing relative path must still be rejected");
        assert!(inspect("https://example.com/a").is_err());
        assert!(inspect(root.join("missing").to_str().unwrap()).is_err());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn finder_arguments_pass_one_opaque_path_without_a_shell() {
        let path = Path::new("/tmp/a; touch should-not-run");
        assert_eq!(finder_arguments(path), ["-R".to_string(), path.to_string_lossy().to_string()]);
    }
}
