// Linux/桌面外壳：托盘、关闭行为、窗口激活与系统通知

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, WindowEvent};
use tauri_plugin_notification::NotificationExt;

use crate::state::AppState;

pub const MAIN_WINDOW: &str = "main";

/// 初始化托盘图标与主窗口关闭行为
pub fn setup(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let new_note = MenuItem::with_id(app, "new-note", "新建笔记", true, None::<&str>)?;
    let sync_now = MenuItem::with_id(app, "sync-now", "立即同步", true, None::<&str>)?;
    let show = MenuItem::with_id(app, "show", "显示 Leonote", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&new_note, &sync_now, &show, &quit])?;
    let mut tray = tauri::tray::TrayIconBuilder::new()
        .menu(&menu)
        .tooltip("Leonote")
        .on_menu_event(|app, event| match event.id.as_ref() {
            "new-note" => {
                show_main_window(app);
                app.emit("app://new-note", ()).ok();
            }
            "sync-now" => {
                show_main_window(app);
                app.emit("app://sync-now", ()).ok();
            }
            "show" => show_main_window(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;

    let window = app.get_webview_window(MAIN_WINDOW).ok_or("主窗口不存在")?;
    let handle = app.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            if close_to_tray(&handle) {
                api.prevent_close();
                if let Some(window) = handle.get_webview_window(MAIN_WINDOW) {
                    window.hide().ok();
                }
            }
        }
    });
    Ok(())
}

/// 单实例二次启动、托盘和快捷键统一使用此入口恢复主窗口
pub fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        window.unminimize().ok();
        window.show().ok();
        window.set_focus().ok();
    }
}

/// 冲突、协作者更新和附件完成共用的系统通知入口
pub fn notify(app: &AppHandle, title: &str, body: &str) {
    app.notification()
        .builder()
        .title(title)
        .body(body)
        .show()
        .ok();
}

fn close_to_tray(app: &AppHandle) -> bool {
    app.try_state::<AppState>()
        .and_then(|state| {
            state
                .sync
                .store()
                .with_connection(|conn| crate::db::meta_get(conn, "desktop.close_to_tray"))
                .ok()
                .flatten()
        })
        .map(|value| value != "false" && value != "0")
        .unwrap_or(true)
}
