#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]

use serde::Serialize;
use std::{
    collections::HashSet,
    ffi::OsString,
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

#[derive(Default)]
struct Files {
    pending: Mutex<Vec<PathBuf>>,
    opened: Mutex<HashSet<PathBuf>>,
}

#[derive(Serialize)]
struct Document {
    name: String,
    path: String,
    text: String,
}

fn file_error(error: impl std::fmt::Display) -> String {
    error.to_string()
}

fn markdown_path(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("md") || ext.eq_ignore_ascii_case("markdown"))
}

fn startup_paths(args: impl IntoIterator<Item = OsString>, cwd: &Path) -> Vec<PathBuf> {
    args.into_iter()
        .skip(1)
        .map(|argument| cwd.join(argument))
        .filter(|path| markdown_path(path) && path.is_file())
        .collect()
}

fn read_document(path: PathBuf, files: &Files) -> Result<Document, String> {
    let path = path.canonicalize().map_err(file_error)?;
    let text = std::fs::read_to_string(&path).map_err(file_error)?;
    let name = path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    let path_string = path
        .to_str()
        .ok_or("Имя файла не поддерживается.")?
        .to_owned();
    files.opened.lock().map_err(file_error)?.insert(path);
    Ok(Document {
        name,
        path: path_string,
        text,
    })
}

#[tauri::command]
async fn take_open_requests(
    files: State<'_, Files>,
) -> Result<Vec<Result<Document, String>>, String> {
    let paths = std::mem::take(&mut *files.pending.lock().map_err(file_error)?);
    Ok(paths
        .into_iter()
        .map(|path| read_document(path, &files))
        .collect())
}

#[tauri::command]
async fn open_document(
    app: tauri::AppHandle,
    files: State<'_, Files>,
) -> Result<Option<Document>, String> {
    app.dialog()
        .file()
        .add_filter("Markdown", &["md", "markdown"])
        .blocking_pick_file()
        .map(|file| read_document(file.into_path().map_err(file_error)?, &files))
        .transpose()
}

#[tauri::command]
async fn save_document(
    app: tauri::AppHandle,
    files: State<'_, Files>,
    path: Option<String>,
    name: String,
    text: String,
    original: String,
) -> Result<Option<Document>, String> {
    let path = if let Some(path) = path {
        PathBuf::from(path)
    } else {
        let Some(file) = app
            .dialog()
            .file()
            .add_filter("Markdown", &["md", "markdown"])
            .set_file_name(name)
            .blocking_save_file()
        else {
            return Ok(None);
        };
        let path = file.into_path().map_err(file_error)?;
        let path = if path.extension().is_none() {
            path.with_extension("md")
        } else {
            path
        };
        if !markdown_path(&path) {
            return Err("Выберите расширение .md или .markdown.".into());
        }
        return write_document(path, text, &files, None).map(Some);
    };
    write_document(path, text, &files, Some(&original)).map(Some)
}

fn write_document(
    path: PathBuf,
    text: String,
    files: &Files,
    original: Option<&str>,
) -> Result<Document, String> {
    let mut opened = files.opened.lock().map_err(file_error)?;
    if let Some(original) = original {
        if !opened.contains(&path) {
            return Err("Сначала откройте файл в редакторе.".into());
        }
        if std::fs::read_to_string(&path).map_err(file_error)? != original {
            return Err(
                "Файл изменился на диске. Используйте «Сохранить как», чтобы сохранить копию."
                    .into(),
            );
        }
    }
    let parent = path.parent().ok_or("Не удалось определить папку файла.")?;
    let mut temporary = tempfile::NamedTempFile::new_in(parent).map_err(file_error)?;
    temporary.write_all(text.as_bytes()).map_err(file_error)?;
    temporary.as_file().sync_all().map_err(file_error)?;
    temporary.persist(&path).map_err(file_error)?;
    let path = path.canonicalize().map_err(file_error)?;
    let name = path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    let path_string = path
        .to_str()
        .ok_or("Имя файла не поддерживается.")?
        .to_owned();
    opened.insert(path);
    Ok(Document {
        name,
        path: path_string,
        text,
    })
}

#[tauri::command]
fn set_window_theme(
    window: tauri::WebviewWindow,
    dark: bool,
    colors: Option<[u32; 2]>,
) -> Result<(), String> {
    window
        .set_theme(colors.map(|_| {
            if dark {
                tauri::Theme::Dark
            } else {
                tauri::Theme::Light
            }
        }))
        .map_err(file_error)?;

    #[cfg(windows)]
    {
        use windows::Win32::Graphics::Dwm::{
            DwmSetWindowAttribute, DWMWA_CAPTION_COLOR, DWMWA_TEXT_COLOR,
        };

        let target = window.clone();
        window
            .run_on_main_thread(move || {
                let Ok(hwnd) = target.hwnd() else { return };
                let [background, text] = colors
                    .map(|rgb| rgb.map(|color| (color & 0x00ff_ffff).swap_bytes() >> 8))
                    .unwrap_or([u32::MAX; 2]);
                for (attribute, color) in
                    [(DWMWA_CAPTION_COLOR, background), (DWMWA_TEXT_COLOR, text)]
                {
                    // Custom caption colors require Windows 11. Older versions keep the native theme.
                    let _ = unsafe {
                        DwmSetWindowAttribute(hwnd, attribute, (&color as *const u32).cast(), 4)
                    };
                }
            })
            .map_err(file_error)?;
    }
    Ok(())
}

fn main() {
    let files = Files::default();
    if let Ok(cwd) = std::env::current_dir() {
        *files.pending.lock().expect("initial file queue") =
            startup_paths(std::env::args_os(), &cwd);
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            let paths = startup_paths(args.into_iter().map(OsString::from), Path::new(&cwd));
            if !paths.is_empty() {
                if let Ok(mut pending) = app.state::<Files>().pending.lock() {
                    pending.extend(paths);
                }
                let _ = app.emit("open-documents", ());
            }
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .manage(files)
        .invoke_handler(tauri::generate_handler![
            take_open_requests,
            open_document,
            save_document,
            set_window_theme
        ])
        .run(tauri::generate_context!())
        .expect("failed to run MDE");
}
