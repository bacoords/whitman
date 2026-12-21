#[cfg(not(target_os = "macos"))]
compile_error!("Whitman desktop targets macOS only.");

mod backup;
mod files;
mod updates;
mod workspaces;

use files::{Action, Error, Result, Trash};
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use serde_json::Value;
use std::process::Command;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex, MutexGuard,
};
use tauri::{
    menu::{Menu, MenuItem, SubmenuBuilder},
    AppHandle, Emitter, Manager, RunEvent, State, WindowEvent,
};
use tauri_plugin_dialog::DialogExt;
use workspaces::{Session, Store, Workspaces};

struct Desktop {
    store: Mutex<Store>,
    files: Mutex<Trash>,
    backup: Mutex<()>,
    watcher: Mutex<Option<RecommendedWatcher>>,
    ready: AtomicBool,
}

fn lock<T>(mutex: &Mutex<T>) -> Result<MutexGuard<'_, T>> {
    mutex
        .lock()
        .map_err(|_| Error::new(500, "Restart Whitman and try again."))
}

#[tauri::command]
async fn workspaces(state: State<'_, Desktop>) -> Result<Workspaces> {
    Ok(lock(&state.store)?.data.clone())
}

#[tauri::command]
fn set_appearance(
    app: AppHandle,
    state: State<'_, Desktop>,
    theme: Option<tauri::Theme>,
    top_toolbar: bool,
) -> Result<()> {
    lock(&state.store)?.set_appearance(theme, top_toolbar)?;
    app.set_theme(theme);
    Ok(())
}

#[tauri::command]
async fn remember(state: State<'_, Desktop>, folder: String, session: Session) -> Result<()> {
    lock(&state.store)?.remember(&folder, session)
}

#[tauri::command]
async fn change_workspace(
    state: State<'_, Desktop>,
    folder: String,
    forget: bool,
) -> Result<Workspaces> {
    lock(&state.store)?.change(&folder, forget)
}

#[tauri::command]
async fn git_backup(app: AppHandle, folder: String, action: backup::Action) -> Result<Value> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Desktop>();
        // Never hold the settings or note lock while waiting for Git or the network.
        let _running = state
            .backup
            .try_lock()
            .map_err(|_| Error::new(409, "A Git backup is already running."))?;
        backup::perform(&state.store, &folder, action)
    })
    .await
    .map_err(|_| Error::new(500, "Couldn’t finish the Git operation."))?
}

#[tauri::command]
async fn choose_folder(app: AppHandle, state: State<'_, Desktop>) -> Result<Option<String>> {
    let Some(folder) = app
        .dialog()
        .file()
        .set_title("Open a Markdown folder")
        .blocking_pick_folder()
    else {
        return Ok(None);
    };
    let path = folder
        .into_path()
        .map_err(|_| Error::new(400, "Choose a local folder."))?;
    lock(&state.store)?.add(&path).map(Some)
}

#[tauri::command]
async fn open_web_link(url: String) -> Result<()> {
    let url = web_url(&url)?;
    // Keep the browser choice native. The webview can supply only a web URL.
    let open = |args: &[&str]| {
        Command::new("/usr/bin/open")
            .args(args)
            .arg(url.as_str())
            .status()
            .is_ok_and(|status| status.success())
    };
    if open(&["-b", "com.google.Chrome"]) || open(&[]) {
        Ok(())
    } else {
        Err(Error::new(
            500,
            "Couldn’t open the link. Check that a web browser is installed.",
        ))
    }
}

fn web_url(raw: &str) -> Result<tauri::Url> {
    tauri::Url::parse(raw)
        .ok()
        .filter(|url| matches!(url.scheme(), "http" | "https") && url.has_host())
        .ok_or_else(|| {
            Error::new(
                400,
                "Check the link. Only HTTP and HTTPS web addresses can open in the browser.",
            )
        })
}

#[tauri::command]
async fn list_folder(state: State<'_, Desktop>, folder: String) -> Result<Value> {
    // Directory scans can take a while on large vaults. They need no write lock.
    let root = lock(&state.store)?.data.get(&folder)?.root.clone();
    tauri::async_runtime::spawn_blocking(move || files::listing(&root, &folder))
        .await
        .map_err(|_| Error::new(500, "Could not list the workspace. Try again."))?
}

#[tauri::command]
async fn note(app: AppHandle, folder: String, action: Action) -> Result<Value> {
    // Keep recursive scans and disk operations off the UI and async runtime threads.
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Desktop>();
        let root = lock(&state.store)?.data.get(&folder)?.root.clone();
        let mut trash = lock(&state.files)?;
        files::perform(&root, &folder, action, &mut trash)
    })
    .await
    .map_err(|_| Error::new(500, "Could not finish the file operation. Try again."))?
}

#[tauri::command]
async fn watch(app: AppHandle, state: State<'_, Desktop>, folder: Option<String>) -> Result<()> {
    let mut slot = lock(&state.watcher)?;
    *slot = None;
    let Some(id) = folder else { return Ok(()) };
    let root = lock(&state.store)?.data.get(&id)?.root.clone();
    files::verify_root(&root)?;
    let base = root.clone();
    let failed = |_| {
        Error::new(
            500,
            "Live updates are unavailable. Checking for changes every five seconds.",
        )
    };
    let mut watcher = notify::recommended_watcher(move |result: notify::Result<notify::Event>| {
        if let Ok(event) = result {
            if event.kind.is_access() {
                return;
            }
            if !event.paths.is_empty()
                && event.paths.iter().all(|path| {
                    path.strip_prefix(&base).is_ok_and(|relative| {
                        relative
                            .iter()
                            .any(|part| !files::visible(&part.to_string_lossy()))
                    })
                })
            {
                return;
            }
        }
        let _ = app.emit("disk-change", &id);
    })
    .map_err(failed)?;
    watcher
        .watch(&root, RecursiveMode::Recursive)
        .map_err(failed)?;
    *slot = Some(watcher);
    Ok(())
}

fn menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let item = |id: &str, text: &str, key: &str| MenuItem::with_id(app, id, text, true, Some(key));
    let application = SubmenuBuilder::new(app, "Whitman")
        .about(None)
        .item(&MenuItem::with_id(
            app,
            "updates",
            "Check for Updates…",
            true,
            None::<&str>,
        )?)
        .separator()
        .item(&item("settings", "Settings…", "Cmd+Comma")?)
        .separator()
        .services()
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .item(&item("quit", "Quit Whitman", "Cmd+Q")?)
        .build()?;
    let file = SubmenuBuilder::with_id(app, "file", "File")
        .item(&item("new", "New Markdown File…", "Cmd+N")?)
        .item(&item("open", "Open Folder…", "Cmd+O")?)
        .separator()
        .item(&item("close", "Close Tab", "Cmd+W")?)
        .item(&item("quit-window", "Close Window", "Cmd+Shift+W")?)
        .build()?;
    let edit = SubmenuBuilder::new(app, "Edit")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;
    let view = SubmenuBuilder::new(app, "View")
        .item(&item("sidebar", "Toggle Files Sidebar", "Ctrl+Cmd+S")?)
        .separator()
        .fullscreen()
        .build()?;
    let mut go_to_tab = SubmenuBuilder::new(app, "Go to Tab");
    for number in 1..=9 {
        go_to_tab = go_to_tab.item(&item(
            &format!("tab-{number}"),
            &format!("Tab {number}"),
            &format!("Cmd+{number}"),
        )?);
    }
    let window = SubmenuBuilder::new(app, "Window")
        .minimize()
        .maximize()
        .separator()
        .item(&go_to_tab.build()?)
        .build()?;
    Menu::with_items(app, &[&application, &file, &edit, &view, &window])
}

#[tauri::command]
fn set_daily_menu(app: AppHandle, enabled: bool) -> tauri::Result<()> {
    if let Some(tauri::menu::MenuItemKind::Submenu(file)) =
        app.menu().and_then(|menu| menu.get("file"))
    {
        match (enabled, file.get("daily")) {
            (true, None) => {
                let item =
                    MenuItem::with_id(&app, "daily", "Today’s Daily Note", true, None::<&str>)?;
                file.insert(&item, 2)?;
            }
            (false, Some(item)) => file.remove(&item)?,
            _ => (),
        }
    }
    Ok(())
}

#[tauri::command]
fn editor_ready(state: State<'_, Desktop>) {
    state.ready.store(true, Ordering::Release);
}

#[tauri::command]
fn finish_exit(app: AppHandle) {
    app.exit(0);
}

fn send_action(app: &AppHandle, id: &str) {
    if app.state::<Desktop>().ready.load(Ordering::Acquire) {
        let _ = app.emit("app-action", id);
    } else if id == "quit" || id == "quit-window" {
        app.exit(0);
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            let store = Store::load(&dir)?;
            app.set_theme(store.data.theme);
            app.manage(Desktop {
                store: Mutex::new(store),
                files: Mutex::default(),
                backup: Mutex::default(),
                watcher: Mutex::default(),
                ready: AtomicBool::new(false),
            });
            Ok(())
        })
        .menu(menu)
        .on_menu_event(|app, event| send_action(app, event.id().as_ref()))
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                send_action(window.app_handle(), "quit");
            }
        })
        .invoke_handler(tauri::generate_handler![
            workspaces,
            set_appearance,
            git_backup,
            remember,
            change_workspace,
            choose_folder,
            open_web_link,
            list_folder,
            note,
            set_daily_menu,
            watch,
            editor_ready,
            finish_exit,
            updates::check_update,
            updates::install_update
        ])
        .build(tauri::generate_context!())
        .expect("Could not launch Whitman")
        .run(|app, event| {
            if let RunEvent::ExitRequested {
                api, code: None, ..
            } = event
            {
                if app.state::<Desktop>().ready.load(Ordering::Acquire) {
                    api.prevent_exit();
                    send_action(app, "quit");
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn browser_only_accepts_web_urls() {
        for address in [
            "https://example.com/report.md?one=1&two=a%20b#notes",
            "http://127.0.0.1:4178/",
        ] {
            assert_eq!(web_url(address).unwrap().as_str(), address);
        }
        for address in [
            "file:///tmp/secret.md",
            "tauri://localhost",
            "javascript:alert(1)",
            "data:text/plain,hello",
            "mailto:a@example.org",
            "Notes.md",
            "-a",
            "https://",
        ] {
            assert!(web_url(address).is_err(), "{address}");
        }
    }
}
