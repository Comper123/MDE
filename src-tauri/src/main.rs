#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]

use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    ffi::OsString,
    io::{Read, Write},
    path::{Component, Path, PathBuf},
    sync::Mutex,
};
use tauri::{Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

mod workspace;

#[derive(Default)]
struct Files {
    pending: Mutex<Vec<PathBuf>>,
    opened: Mutex<HashSet<PathBuf>>,
    recent: Mutex<HashSet<PathBuf>>,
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
    write_text_file(&path, &text)?;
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

fn write_text_file(path: &Path, text: &str) -> Result<(), String> {
    let parent = path.parent().ok_or("Не удалось определить папку файла.")?;
    let mut temporary = tempfile::NamedTempFile::new_in(parent).map_err(file_error)?;
    temporary.write_all(text.as_bytes()).map_err(file_error)?;
    temporary.as_file().sync_all().map_err(file_error)?;
    temporary.persist(path).map_err(file_error)?;
    Ok(())
}

const MAX_IMAGE_BYTES: usize = 8 * 1024 * 1024;
const MAX_DOCUMENT_IMAGE_BYTES: usize = 24 * 1024 * 1024;

fn image_format(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some(("png", "image/png"))
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        Some(("jpg", "image/jpeg"))
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some(("gif", "image/gif"))
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        Some(("webp", "image/webp"))
    } else {
        None
    }
}

fn document_directory(path: &str, files: &Files) -> Result<PathBuf, String> {
    let path = Path::new(path);
    if !files.opened.lock().map_err(file_error)?.contains(path) {
        return Err("Сначала сохраните или откройте Markdown-файл.".into());
    }
    path.parent()
        .map(Path::to_path_buf)
        .ok_or("У документа нет папки.".into())
}

#[tauri::command]
async fn attach_image(
    path: String,
    encoded: String,
    files: State<'_, Files>,
) -> Result<String, String> {
    let directory = document_directory(&path, &files)?;
    if encoded.len() > MAX_IMAGE_BYTES.div_ceil(3) * 4 {
        return Err("Размер изображения не должен превышать 8 МБ.".into());
    }
    let bytes = STANDARD.decode(encoded).map_err(file_error)?;
    if bytes.len() > MAX_IMAGE_BYTES {
        return Err("Размер изображения не должен превышать 8 МБ.".into());
    }
    let (extension, _) = image_format(&bytes).ok_or("Поддерживаются PNG, JPEG, GIF и WebP.")?;
    let folder = directory.join("mde-images");
    match std::fs::create_dir(&folder) {
        Ok(()) => (),
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => (),
        Err(error) => return Err(file_error(error)),
    }
    let actual_folder = folder.canonicalize().map_err(file_error)?;
    if actual_folder != folder {
        return Err("Папка mde-images должна находиться рядом с документом.".into());
    }
    let mut image = tempfile::Builder::new()
        .prefix("image-")
        .rand_bytes(12)
        .suffix(&format!(".{extension}"))
        .tempfile_in(&actual_folder)
        .map_err(file_error)?;
    image.write_all(&bytes).map_err(file_error)?;
    let (_, stored) = image.keep().map_err(file_error)?;
    let name = stored
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("Не удалось определить имя изображения.")?;
    Ok(format!("mde-images/{name}"))
}

#[tauri::command]
async fn read_document_images(
    path: String,
    sources: HashMap<String, String>,
    files: State<'_, Files>,
) -> Result<HashMap<String, String>, String> {
    let directory = document_directory(&path, &files)?;
    let mut images = HashMap::new();
    let mut remaining = MAX_DOCUMENT_IMAGE_BYTES;
    for (source, relative) in sources.into_iter().take(128) {
        let relative = Path::new(&relative);
        if !relative
            .components()
            .all(|part| matches!(part, Component::Normal(_) | Component::CurDir))
        {
            continue;
        }
        let Ok(resolved) = directory.join(relative).canonicalize() else {
            continue;
        };
        if !resolved.starts_with(&directory) || !resolved.is_file() {
            continue;
        }
        let Ok(file) = std::fs::File::open(resolved) else {
            continue;
        };
        let limit = remaining.min(MAX_IMAGE_BYTES);
        let mut bytes = Vec::new();
        if file.take(limit as u64 + 1).read_to_end(&mut bytes).is_err() || bytes.len() > limit {
            continue;
        }
        if let Some((_, mime)) = image_format(&bytes) {
            remaining -= bytes.len();
            images.insert(
                source,
                format!("data:{mime};base64,{}", STANDARD.encode(bytes)),
            );
        }
    }
    Ok(images)
}

fn export_destination(
    app: &tauri::AppHandle,
    name: String,
    label: &str,
    extension: &str,
) -> Result<Option<PathBuf>, String> {
    let Some(file) = app
        .dialog()
        .file()
        .set_file_name(name)
        .add_filter(label, &[extension])
        .blocking_save_file()
    else {
        return Ok(None);
    };
    let path = file.into_path().map_err(file_error)?;
    if path.extension().is_none() {
        let path = path.with_extension(extension);
        if path.exists() {
            return Err(
                "Файл уже существует. Выберите его в диалоге, чтобы подтвердить замену.".into(),
            );
        }
        return Ok(Some(path));
    }
    if !path
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case(extension))
    {
        return Err(format!("Выберите расширение .{extension}."));
    }
    Ok(Some(path))
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum TextFormat {
    Html,
    Txt,
}

#[tauri::command]
async fn export_text(
    app: tauri::AppHandle,
    name: String,
    text: String,
    format: TextFormat,
) -> Result<(), String> {
    let (label, extension) = match format {
        TextFormat::Html => ("HTML", "html"),
        TextFormat::Txt => ("Текст", "txt"),
    };
    if let Some(path) = export_destination(&app, name, label, extension)? {
        write_text_file(&path, &text)?;
    }
    Ok(())
}

#[tauri::command]
async fn export_pdf(window: tauri::WebviewWindow, name: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use webview2_com::{
            Microsoft::Web::WebView2::Win32::{ICoreWebView2Environment6, ICoreWebView2_7},
            PrintToPdfCompletedHandler,
        };
        use windows::core::{Interface, PCWSTR};

        let Some(path) = export_destination(window.app_handle(), name, "PDF", "pdf")? else {
            return Ok(());
        };
        let parent = path.parent().ok_or("Не удалось определить папку файла.")?;
        let temporary = tempfile::Builder::new()
            .suffix(".pdf")
            .tempfile_in(parent)
            .map_err(file_error)?
            .into_temp_path();
        let wide_path: Vec<u16> = temporary.as_os_str().encode_wide().chain([0]).collect();
        let (sender, mut receiver) = tauri::async_runtime::channel(1);
        window
            .with_webview(move |webview| {
                let completion = sender.clone();
                let callback =
                    PrintToPdfCompletedHandler::create(Box::new(move |result, success| {
                        let result = result.map_err(file_error).and_then(|()| {
                            success
                                .then_some(())
                                .ok_or_else(|| "Не удалось сформировать PDF.".into())
                        });
                        let _ = completion.try_send(result);
                        Ok(())
                    }));
                // WebView2 objects are accessed on the UI thread by with_webview.
                let start = unsafe {
                    (|| -> windows::core::Result<()> {
                        let view = webview
                            .controller()
                            .CoreWebView2()?
                            .cast::<ICoreWebView2_7>()?;
                        let settings = webview
                            .environment()
                            .cast::<ICoreWebView2Environment6>()?
                            .CreatePrintSettings()?;
                        settings.SetShouldPrintHeaderAndFooter(false)?;
                        settings.SetShouldPrintBackgrounds(true)?;
                        view.PrintToPdf(PCWSTR(wide_path.as_ptr()), &settings, &callback)
                    })()
                };
                if let Err(error) = start {
                    let _ = sender.try_send(Err(file_error(error)));
                }
            })
            .map_err(file_error)?;
        receiver
            .recv()
            .await
            .ok_or("Окно закрылось до завершения экспорта.")??;
        temporary.persist(path).map_err(file_error)?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = (window, name);
        Err("Экспорт PDF доступен в настольном приложении Windows.".into())
    }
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
            workspace::load_workspace,
            workspace::store_workspace,
            workspace::open_recent_document,
            attach_image,
            read_document_images,
            export_text,
            export_pdf,
            set_window_theme
        ])
        .run(tauri::generate_context!())
        .expect("failed to run MDE");
}
