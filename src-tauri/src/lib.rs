// Leonote 桌面客户端核心库：组装应用各模块并启动 Tauri
// 依赖方向（强制）：commands → sync/files → api → db/config/auth

use tauri::{Emitter, Manager};

pub mod api;
pub mod auth;
pub mod commands;
pub mod config;
pub mod db;
pub mod error;
pub mod files;
pub mod shell;
pub mod state;
pub mod sync;
pub mod update;

/// 护栏模块：仅测试期编译，用于锁死前端样式与实现约定
#[cfg(test)]
mod markdown_preview_styles;

/// 应用启动入口：初始化各模块、注册命令、启动窗口与托盘
pub fn run() {
    // Linux WebKitGTK 的 DMA-BUF 合成在部分桌面环境只输出白屏，默认回退到软件绘制。
    #[cfg(target_os = "linux")]
    if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }

    // 以 Builder 方式组装，后续按模块逐步接入插件与命令
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            crate::shell::desktop::show_main_window(app);
            for arg in args {
                if arg.contains("/s/") {
                    app.emit("app://deep-link", arg).ok();
                }
            }
        }))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state == tauri_plugin_global_shortcut::ShortcutState::Pressed {
                        crate::shell::desktop::show_main_window(app);
                        app.emit("app://shortcut", ()).ok();
                    }
                })
                .build(),
        )
        .plugin(tauri_plugin_log::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_process::init())
        .register_uri_scheme_protocol("leonote-file", |ctx, request| {
            let uri = request.uri();
            let raw_path = uri.path();
            let pid = raw_path.strip_prefix('/').unwrap_or(raw_path);
            let result = if uri.query().is_some() || pid.contains('/') {
                Err(crate::error::ClientError::Server {
                    code: "VALIDATION_FAILED".to_string(),
                    message: "文件协议地址无效".to_string(),
                    fields: None,
                    request_id: None,
                })
            } else {
                tauri::async_runtime::block_on(crate::files::resolve_file(ctx.app_handle(), pid))
            };
            match result {
                Ok(file) => tauri::http::Response::builder()
                    .header(tauri::http::header::CONTENT_TYPE, file.mime)
                    .header(tauri::http::header::X_CONTENT_TYPE_OPTIONS, "nosniff")
                    .body(file.bytes)
                    .unwrap_or_else(|_| tauri::http::Response::new(Vec::new())),
                Err(_) => tauri::http::Response::builder()
                    .status(tauri::http::StatusCode::NOT_FOUND)
                    .body(Vec::new())
                    .unwrap_or_else(|_| tauri::http::Response::new(Vec::new())),
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::app_init,
            commands::desktop::desktop_get_settings,
            commands::desktop::desktop_set_close_to_tray,
            commands::desktop::desktop_set_autostart,
            commands::desktop::desktop_set_global_shortcut,
            commands::desktop::desktop_set_global_shortcut_enabled,
            commands::desktop::desktop_check_updates,
            commands::desktop::desktop_install_update,
            commands::desktop::desktop_save_location,
            #[cfg(target_os = "linux")]
            commands::desktop::desktop_save_file,
            commands::desktop::desktop_open_share,
            commands::desktop::desktop_launch_args,
            commands::account::account_profile,
            commands::account::account_update_username,
            commands::account::account_upload_avatar,
            commands::account::account_clear_avatar,
            commands::account::account_change_password,
            commands::account::account_resend_verification,
            commands::account::account_change_email,
            commands::account::account_confirm_email_change,
            commands::account::account_devices,
            commands::account::account_revoke_device,
            commands::account::account_logout_all,
            commands::account::account_delete,
            commands::configure_server,
            commands::check_server,
            commands::login,
            commands::register,
            commands::logout,
            commands::forgot_password,
            commands::reset_password,
            commands::get_captcha,
            commands::totp_probe,
            commands::totp_status,
            commands::totp_enable,
            commands::totp_confirm,
            commands::totp_disable,
            commands::notebooks::notebook_tree,
            commands::notebooks::notebook_create,
            commands::notebooks::notebook_rename,
            commands::notebooks::notebook_move,
            commands::notebooks::notebook_delete,
            commands::notebooks::notebook_copy,
            commands::notes::notes_list,
            commands::notes::note_create,
            commands::notes::note_content_get,
            commands::notes::note_save_content,
            commands::notes::note_move,
            commands::notes::note_pin,
            commands::notes::note_trash,
            commands::notes::note_set_tags,
            commands::tags::tags_list,
            commands::tags::tag_create,
            commands::tags::tag_rename,
            commands::tags::tag_delete,
            commands::trash::trash_list,
            commands::trash::trash_restore,
            commands::trash::trash_purge,
            commands::trash::trash_empty,
            commands::search::search_online,
            commands::preferences::preferences_get,
            commands::preferences::preferences_refresh,
            commands::preferences::preferences_save,
            commands::files::file_url,
            commands::files::upload_image,
            commands::files::upload_attachment,
            commands::files::upload_avatar,
            commands::files::download_file,
            commands::history::history_list,
            commands::history::history_get,
            commands::history::history_rollback,
            commands::shares::shares_list,
            commands::shares::shares_received,
            commands::shares::share_create,
            commands::shares::share_update,
            commands::shares::share_revoke,
            commands::export::export_notes,
            commands::export::export_batch_start,
            commands::export::export_tasks_get,
            commands::export::export_tasks_download,
            commands::sync::sync_status,
            commands::sync::sync_now,
            commands::sync::sync_get_settings,
            commands::sync::sync_set_auto,
            commands::sync::conflicts_list,
            commands::sync::conflict_resolve,
            commands::sync::search_local,
            commands::todos::todo_folder_tree,
            commands::todos::todo_json_write,
            commands::todos::todos_list,
            commands::todos::todo_create,
            commands::todos::todo_update,
            commands::todos::todo_toggle,
            commands::todos::todo_delete,
            commands::todos::todo_folder_create,
            commands::todos::todo_folder_update,
            commands::todos::todo_folder_move,
            commands::todos::todo_folder_delete,
            commands::mindmaps::mindmap_folder_tree,
            commands::mindmaps::mindmap_folder_get,
            commands::mindmaps::mindmap_folder_create,
            commands::mindmaps::mindmap_folder_update,
            commands::mindmaps::mindmap_folder_move,
            commands::mindmaps::mindmap_folder_delete,
            commands::mindmaps::mindmap_folder_copy,
            commands::mindmaps::mindmaps_list,
            commands::mindmaps::mindmap_create,
            commands::mindmaps::mindmap_get,
            commands::mindmaps::mindmap_client_config,
            commands::mindmaps::mindmap_save,
            commands::mindmaps::mindmap_delete,
            commands::mindmaps::mindmap_attachment_upload,
            commands::mindmaps::mindmap_attachment_download,
            commands::mindmaps::mindmap_export_write,
            commands::mindmaps::mindmap_export_write_zip,
            commands::admin::admin_session,
            commands::admin::admin_users_list,
            commands::admin::admin_user_create,
            commands::admin::admin_user_update,
            commands::admin::admin_user_reset_password,
            commands::admin::admin_user_delete,
            commands::admin::admin_settings_schema,
            commands::admin::admin_settings_get,
            commands::admin::admin_settings_update,
            commands::admin::admin_mail_test,
            commands::admin::admin_attachment_types,
            commands::admin::admin_redis_test,
            commands::admin::admin_database_test,
            commands::admin::admin_settings_secret_reveal,
            commands::admin::admin_tag_create,
            commands::admin::admin_audit_list,
            commands::admin::admin_system_logs_list,
            commands::admin::admin_tags_list,
            commands::admin::admin_tag_rename,
            commands::admin::admin_tags_delete,
            commands::share_view::share_view_server_url,
            commands::share_view::share_view_meta,
            commands::share_view::share_view_verify,
            commands::share_view::share_view_note_content,
            commands::share_view::share_view_notebook_tree,
            commands::share_view::share_view_linked_note_content,
            commands::share_view::share_view_mindmap_content,
            commands::share_view::share_view_mindmap_folder_tree,
            commands::share_view::share_view_todo_content,
            commands::share_view::share_view_todo_folder_list,
            commands::import::import_documents,
        ])
        .setup(|app| {
            // 按已保存配置构建共享状态（API 客户端 + 认证 + 本地库）
            let config = crate::config::load(app.handle());
            let base_url = config.server.map(|s| s.base_url).unwrap_or_default();
            let db_path = app
                .path()
                .app_data_dir()
                .expect("获取应用数据目录失败")
                .join("leonote.db");
            let state =
                crate::state::AppState::new(base_url, &db_path).expect("初始化应用状态失败");
            app.manage(state);
            crate::shell::desktop::setup(app.handle())?;
            if let Err(error) = commands::desktop::register_initial_shortcut(app.handle()) {
                log::warn!("全局快捷键注册失败：{}", error.message);
            }
            let background = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                // 本地优先：默认不自动同步。仅当用户在设置中开启自动同步后，
                // 才按配置的间隔周期执行同步；否则本循环只空转等待。
                loop {
                    let (enabled, interval_secs) = {
                        let state = background.state::<crate::state::AppState>();
                        let settings = match crate::commands::sync::read_sync_settings(&state).await
                        {
                            Ok(s) => s,
                            Err(_) => crate::commands::sync::SyncSettings {
                                auto_sync_enabled: false,
                                auto_sync_interval_seconds: 300,
                            },
                        };
                        (
                            settings.auto_sync_enabled,
                            settings.auto_sync_interval_seconds.clamp(30, 86_400) as u64,
                        )
                    };
                    let delay = if enabled {
                        std::time::Duration::from_secs(interval_secs)
                    } else {
                        // 未开启时仅周期性复查设置，避免忙等；此处等待 60s 后重新读取开关。
                        std::time::Duration::from_secs(60)
                    };
                    tokio::time::sleep(delay).await;
                    let authenticated = {
                        let state = background.state::<crate::state::AppState>();
                        state.api.has_access_token().await
                    };
                    if enabled && authenticated {
                        if let Err(error) = crate::commands::sync::run_sync(&background).await {
                            log::warn!("定时同步失败：{}", error.message);
                        }
                    }
                }
            });
            Ok(())
        });

    app.run(tauri::generate_context!())
        .expect("Tauri 应用启动失败");
}
