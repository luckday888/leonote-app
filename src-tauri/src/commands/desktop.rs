// 桌面设置、全局快捷键、自启、更新与分享链接 IPC

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_autostart::ManagerExt as AutostartManagerExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};

use crate::error::SerializableError;
use crate::state::AppState;
use crate::update::{InstallResult, UpdateInfo};

const DEFAULT_SHORTCUT: &str = "CommandOrControl+Shift+L";

#[derive(Debug, Serialize)]
pub struct DesktopSettings {
    pub close_to_tray: bool,
    pub autostart: bool,
    pub global_shortcut: String,
    pub global_shortcut_enabled: bool,
}

#[derive(Debug, Deserialize)]
pub struct BoolSettingRequest {
    pub value: bool,
}

#[derive(Debug, Deserialize)]
pub struct ShortcutRequest {
    pub shortcut: String,
}

#[derive(Debug, Deserialize)]
pub struct ShareLinkRequest {
    pub value: String,
}

#[derive(Debug, Serialize)]
pub struct SaveLocation {
    /// 默认保存目录（用户主目录下的 Downloads 或主目录本身）。
    pub directory: String,
    /// 常用子目录，供前端一键切换。
    pub suggestions: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub struct SaveDialogRequest {
    pub title: Option<String>,
    pub file_name: String,
    pub filter: Option<String>,
}

/// 打开居中的 GTK 系统保存对话框；返回用户确认的绝对路径。
#[cfg(target_os = "linux")]
#[tauri::command]
pub fn desktop_save_file(
    app: AppHandle,
    req: SaveDialogRequest,
) -> Result<Option<String>, SerializableError> {
    use gtk::prelude::*;

    let window = app
        .get_webview_window("main")
        .ok_or_else(|| SerializableError::new("WINDOW", "主窗口不存在"))?
        .gtk_window()
        .map_err(|error| SerializableError::new("WINDOW", format!("无法获取主窗口：{error}")))?;

    let dialog = gtk::FileChooserDialog::with_buttons(
        Some(req.title.as_deref().unwrap_or("保存文件")),
        Some(&window),
        gtk::FileChooserAction::Save,
        &[
            ("取消", gtk::ResponseType::Cancel),
            ("保存", gtk::ResponseType::Accept),
        ],
    );
    dialog.set_transient_for(Some(&window));
    dialog.set_modal(true);
    dialog.set_position(gtk::WindowPosition::Center);
    dialog.set_current_name(&req.file_name);

    if let Some(extension) = req
        .file_name
        .rsplit_once('.')
        .map(|(_, extension)| extension.to_lowercase())
    {
        let filter = gtk::FileFilter::new();
        let filter_name = req.filter.clone().unwrap_or_else(|| extension.to_uppercase());
        filter.set_name(Some(&filter_name));
        filter.add_pattern(&format!("*.{extension}"));
        dialog.add_filter(filter.clone());
        dialog.set_filter(&filter);
    }

    let accepted = dialog.run() == gtk::ResponseType::Accept;
    let destination = if accepted {
        dialog
            .filename()
            .map(|path| path.to_string_lossy().into_owned())
    } else {
        None
    };
    unsafe { dialog.destroy() };
    Ok(destination)
}

/// 返回默认保存目录；Tauri 原生保存对话框在 Linux 上会阻塞应用事件循环，
/// 桌面端改用应用内对话框，因此由 Rust 提供目录信息。
#[tauri::command]
pub fn desktop_save_location(app: AppHandle) -> Result<SaveLocation, SerializableError> {
    let home = app
        .path()
        .home_dir()
        .map_err(|error| SerializableError::new("STORAGE", format!("无法确定用户主目录：{error}")))?;
    let downloads = home.join("Downloads");
    let has_downloads = downloads.is_dir();
    let directory = if has_downloads {
        downloads.clone()
    } else {
        home.clone()
    };
    let mut suggestions = vec![home.to_string_lossy().into_owned()];
    if has_downloads {
        suggestions.insert(0, downloads.to_string_lossy().into_owned());
    }
    Ok(SaveLocation {
        directory: directory.to_string_lossy().into_owned(),
        suggestions,
    })
}

#[tauri::command]
pub fn desktop_get_settings(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<DesktopSettings, SerializableError> {
    let (close_to_tray, shortcut, shortcut_enabled) = state
        .sync
        .store()
        .with_connection(|conn| {
            Ok((
                crate::db::meta_get(conn, "desktop.close_to_tray")?
                    .map(|value| value != "false" && value != "0")
                    .unwrap_or(true),
                crate::db::meta_get(conn, "desktop.global_shortcut")?
                    .unwrap_or_else(|| DEFAULT_SHORTCUT.to_string()),
                crate::db::meta_get(conn, "desktop.global_shortcut_enabled")?
                    .map(|value| value != "false" && value != "0")
                    .unwrap_or(true),
            ))
        })
        .map_err(|error| error.to_serializable())?;
    Ok(DesktopSettings {
        close_to_tray,
        autostart: app.autolaunch().is_enabled().unwrap_or(false),
        global_shortcut: shortcut,
        global_shortcut_enabled: shortcut_enabled,
    })
}

#[tauri::command]
pub fn desktop_set_close_to_tray(
    app: AppHandle,
    state: State<'_, AppState>,
    req: BoolSettingRequest,
) -> Result<DesktopSettings, SerializableError> {
    state
        .sync
        .store()
        .with_connection(|conn| {
            crate::db::meta_set(
                conn,
                "desktop.close_to_tray",
                if req.value { "true" } else { "false" },
            )
        })
        .map_err(|error| error.to_serializable())?;
    desktop_get_settings(app, state)
}

#[tauri::command]
pub fn desktop_set_autostart(
    app: AppHandle,
    state: State<'_, AppState>,
    req: BoolSettingRequest,
) -> Result<DesktopSettings, SerializableError> {
    let result = if req.value {
        app.autolaunch().enable()
    } else {
        app.autolaunch().disable()
    };
    result.map_err(|error| SerializableError::new("STORAGE", error.to_string()))?;
    state
        .sync
        .store()
        .with_connection(|conn| {
            crate::db::meta_set(
                conn,
                "desktop.autostart",
                if req.value { "true" } else { "false" },
            )
        })
        .map_err(|error| error.to_serializable())?;
    desktop_get_settings(app, state)
}

#[tauri::command]
pub fn desktop_set_global_shortcut_enabled(
    app: AppHandle,
    state: State<'_, AppState>,
    req: BoolSettingRequest,
) -> Result<DesktopSettings, SerializableError> {
    let (shortcut, previous_enabled) = state
        .sync
        .store()
        .with_connection(|conn| {
            Ok((
                crate::db::meta_get(conn, "desktop.global_shortcut")?
                    .unwrap_or_else(|| DEFAULT_SHORTCUT.to_string()),
                crate::db::meta_get(conn, "desktop.global_shortcut_enabled")?
                    .map(|value| value != "false" && value != "0")
                    .unwrap_or(true),
            ))
        })
        .map_err(|error| error.to_serializable())?;
    if req.value != previous_enabled {
        let parsed = parse_shortcut(&shortcut)?;
        if req.value {
            app.global_shortcut()
                .register(parsed)
                .map_err(|error| SerializableError::new("SHORTCUT_CONFLICT", error.to_string()))?;
        } else {
            app.global_shortcut().unregister(parsed).ok();
        }
        state
            .sync
            .store()
            .with_connection(|conn| {
                crate::db::meta_set(
                    conn,
                    "desktop.global_shortcut_enabled",
                    if req.value { "true" } else { "false" },
                )
            })
            .map_err(|error| error.to_serializable())?;
    }
    desktop_get_settings(app, state)
}

#[tauri::command]
pub fn desktop_set_global_shortcut(
    app: AppHandle,
    state: State<'_, AppState>,
    req: ShortcutRequest,
) -> Result<DesktopSettings, SerializableError> {
    let next_value = req.shortcut.trim();
    let next = parse_shortcut(next_value)?;
    let (previous, enabled) = state
        .sync
        .store()
        .with_connection(|conn| {
            Ok((
                crate::db::meta_get(conn, "desktop.global_shortcut")?
                    .unwrap_or_else(|| DEFAULT_SHORTCUT.to_string()),
                crate::db::meta_get(conn, "desktop.global_shortcut_enabled")?
                    .map(|value| value != "false" && value != "0")
                    .unwrap_or(true),
            ))
        })
        .map_err(|error| error.to_serializable())?;
    if enabled && previous != next_value {
        if let Ok(previous) = previous.parse::<Shortcut>() {
            app.global_shortcut().unregister(previous).ok();
        }
        if let Err(error) = app.global_shortcut().register(next) {
            // 新快捷键冲突时恢复旧快捷键，避免设置失败后两项都不可用。
            if let Ok(previous) = previous.parse::<Shortcut>() {
                app.global_shortcut().register(previous).ok();
            }
            return Err(SerializableError::new(
                "SHORTCUT_CONFLICT",
                error.to_string(),
            ));
        }
    }
    state
        .sync
        .store()
        .with_connection(|conn| crate::db::meta_set(conn, "desktop.global_shortcut", next_value))
        .map_err(|error| error.to_serializable())?;
    desktop_get_settings(app, state)
}

/// 检查更新：查询发布源并返回版本信息。
/// 只在应用内展示结果，不打开任何网页。
#[tauri::command]
pub async fn desktop_check_updates() -> Result<UpdateInfo, SerializableError> {
    crate::update::check(env!("CARGO_PKG_VERSION"))
        .await
        .map_err(|error| SerializableError::new(error.code(), error.message()))
}

/// 安装更新：下载安装包并替换本机程序文件，完成后重启应用。
#[tauri::command]
pub async fn desktop_install_update(app: AppHandle) -> Result<InstallResult, SerializableError> {
    crate::update::install(&app)
        .await
        .map_err(|error| SerializableError::new(error.code(), error.message()))
}

#[tauri::command]
pub async fn desktop_open_share(
    state: State<'_, AppState>,
    req: ShareLinkRequest,
) -> Result<String, SerializableError> {
    let base_url = state.api.base_url().await;
    normalize_share_token(&req.value, &base_url)
}

#[tauri::command]
pub fn desktop_launch_args() -> Vec<String> {
    std::env::args().collect()
}

/// 启动时读取并注册快捷键；插件处理器已在 Builder 中统一配置
pub fn register_initial_shortcut(app: &AppHandle) -> Result<(), SerializableError> {
    let (shortcut, enabled) = app
        .try_state::<AppState>()
        .and_then(|state| {
            state
                .sync
                .store()
                .with_connection(|conn| {
                    Ok((
                        crate::db::meta_get(conn, "desktop.global_shortcut")?
                            .unwrap_or_else(|| DEFAULT_SHORTCUT.to_string()),
                        crate::db::meta_get(conn, "desktop.global_shortcut_enabled")?
                            .map(|value| value != "false" && value != "0")
                            .unwrap_or(true),
                    ))
                })
                .ok()
        })
        .unwrap_or_else(|| (DEFAULT_SHORTCUT.to_string(), true));
    if !enabled {
        return Ok(());
    }
    let parsed = parse_shortcut(&shortcut)?;
    app.global_shortcut()
        .register(parsed)
        .map_err(|error| SerializableError::new("SHORTCUT_CONFLICT", error.to_string()))
}

fn parse_shortcut(value: &str) -> Result<Shortcut, SerializableError> {
    let value = value.trim();
    if value.is_empty() || value.len() > 80 {
        return Err(SerializableError::new(
            "VALIDATION_FAILED",
            "快捷键格式无效",
        ));
    }
    value
        .parse::<Shortcut>()
        .map_err(|error| SerializableError::new("SHORTCUT_CONFLICT", error.to_string()))
}

fn normalize_share_token(value: &str, base_url: &str) -> Result<String, SerializableError> {
    let value = value.trim();
    let token = if value.contains("://") {
        let url = reqwest::Url::parse(value)
            .map_err(|_| SerializableError::new("VALIDATION_FAILED", "分享链接格式无效"))?;
        let base = reqwest::Url::parse(base_url)
            .map_err(|_| SerializableError::new("SERVER_NOT_CONFIGURED", "服务器地址未配置"))?;
        if url.scheme() != base.scheme()
            || url.host_str() != base.host_str()
            || url.port_or_known_default() != base.port_or_known_default()
        {
            return Err(SerializableError::new(
                "VALIDATION_FAILED",
                "只能打开当前服务器的分享链接",
            ));
        }
        url.path()
            .split("/s/")
            .nth(1)
            .and_then(|rest| rest.split('/').next())
            .unwrap_or("")
            .to_string()
    } else {
        value.strip_prefix("/s/").unwrap_or(value).to_string()
    };
    if (4..=128).contains(&token.len())
        && token
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
    {
        return Ok(token);
    }
    Err(SerializableError::new("VALIDATION_FAILED", "分享令牌无效"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn share_token_accepts_current_server_and_rejects_other_host() {
        assert_eq!(
            normalize_share_token(
                "https://notes.example.com/s/abcDEF123",
                "https://notes.example.com"
            )
            .unwrap(),
            "abcDEF123"
        );
        assert!(normalize_share_token(
            "https://other.example.com/s/abcDEF123",
            "https://notes.example.com"
        )
        .is_err());
        assert!(normalize_share_token("../secret", "https://notes.example.com").is_err());
    }
}
