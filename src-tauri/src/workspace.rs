use crate::{file_error, markdown_path, read_document, write_text_file, Document, Files};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, State};

#[derive(Deserialize, Serialize)]
struct RecentFile {
    name: String,
    path: String,
}

#[derive(Deserialize, Serialize)]
struct Draft {
    text: String,
    base: String,
}

#[derive(Deserialize, Serialize)]
struct Tab {
    id: String,
    name: String,
    path: Option<String>,
    draft: Option<Draft>,
    cursor: usize,
}

#[derive(Deserialize, Serialize)]
pub struct Snapshot {
    version: u8,
    active: Option<String>,
    tabs: Vec<Tab>,
    recent: Vec<RecentFile>,
}

#[derive(Serialize)]
pub struct RestoredWorkspace {
    snapshot: Snapshot,
    disk: Vec<Option<Document>>,
}

fn workspace_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_local_data_dir()
        .map_err(file_error)?
        .join("workspace.json"))
}

#[tauri::command]
pub async fn load_workspace(
    app: AppHandle,
    files: State<'_, Files>,
) -> Result<Option<RestoredWorkspace>, String> {
    let path = workspace_path(&app)?;
    let text = match std::fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(file_error(error)),
    };
    let snapshot: Snapshot = serde_json::from_str(&text).map_err(file_error)?;
    if snapshot.version != 1 {
        return Err("Эта версия MDE не поддерживает сохранённую сессию.".into());
    }
    files.recent.lock().map_err(file_error)?.extend(
        snapshot
            .recent
            .iter()
            .map(|file| PathBuf::from(&file.path))
            .filter(|path| path.is_absolute() && markdown_path(path)),
    );
    let disk = snapshot
        .tabs
        .iter()
        .map(|tab| {
            let path = PathBuf::from(tab.path.as_ref()?);
            if !path.is_absolute() || !markdown_path(&path) {
                return None;
            }
            read_document(path, &files).ok()
        })
        .collect();
    Ok(Some(RestoredWorkspace { snapshot, disk }))
}

#[tauri::command]
pub async fn store_workspace(
    app: AppHandle,
    mut snapshot: Snapshot,
    files: State<'_, Files>,
) -> Result<(), String> {
    let path = workspace_path(&app)?;
    let parent = path.parent().ok_or("Не удалось определить папку сессии.")?;
    std::fs::create_dir_all(parent).map_err(file_error)?;
    {
        let opened = files.opened.lock().map_err(file_error)?;
        let recent = files.recent.lock().map_err(file_error)?;
        snapshot.recent.retain(|file| {
            opened.contains(Path::new(&file.path)) || recent.contains(Path::new(&file.path))
        });
        snapshot.recent.truncate(30);
        for tab in &mut snapshot.tabs {
            if tab
                .path
                .as_ref()
                .is_some_and(|path| !opened.contains(Path::new(path)))
            {
                tab.path = None;
            }
        }
    }
    let text = serde_json::to_string(&snapshot).map_err(file_error)?;
    write_text_file(&path, &text)
}

#[tauri::command]
pub async fn open_recent_document(
    path: String,
    files: State<'_, Files>,
) -> Result<Document, String> {
    let path = PathBuf::from(path);
    let opened = files.opened.lock().map_err(file_error)?.contains(&path);
    let recent = files.recent.lock().map_err(file_error)?.contains(&path);
    if !opened && !recent {
        return Err("Файл отсутствует в списке недавних.".into());
    }
    let actual = path.canonicalize().map_err(file_error)?;
    if actual != path || !markdown_path(&actual) {
        return Err("Путь к файлу изменился. Откройте его через диалог выбора файла.".into());
    }
    read_document(actual, &files)
}
