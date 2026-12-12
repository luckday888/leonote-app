// Todo 清单 IPC：全部读取与写入本地优先，写操作在同一事务进入出站队列

use std::collections::HashSet;

use chrono::{DateTime, Utc};
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::Value;
use tauri::{AppHandle, State};

use crate::api::todos::{DeleteResult, Todo, TodoFolder, TodoFolderTree, TodoList};
use crate::db::{self, TodoFolderRecord, TodoRecord};
use crate::error::{ClientError, SerializableError};
use crate::state::AppState;
use crate::sync::outbound::new_temp_pid;

#[derive(Debug, Deserialize)]
pub struct TodoJsonWriteRequest {
    pub destination: String,
    pub content: String,
}

#[derive(Debug, Deserialize)]
pub struct TodoListRequest {
    #[serde(default = "default_status")]
    pub status: String,
    /// None 表示全部，Some("") 表示未分类，其他值表示文件夹及其子孙
    #[serde(default)]
    pub folder_pid: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct CreateTodoRequest {
    #[serde(default)]
    pub folder_pid: Option<String>,
    pub title: String,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub done: bool,
    #[serde(default)]
    pub priority: i64,
    #[serde(default)]
    pub due_at: Option<String>,
    #[serde(default)]
    pub sort_order: i64,
}

/// 编辑器完整保存除 done 外的字段；完成状态只能经 todo_toggle 修改
#[derive(Debug, Deserialize)]
pub struct UpdateTodoRequest {
    pub pid: String,
    #[serde(default)]
    pub folder_pid: Option<String>,
    pub title: String,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub priority: i64,
    #[serde(default)]
    pub due_at: Option<String>,
    #[serde(default)]
    pub sort_order: i64,
}

#[derive(Debug, Deserialize)]
pub struct TodoPidRequest {
    pub pid: String,
}

#[derive(Debug, Deserialize)]
pub struct CreateTodoFolderRequest {
    #[serde(default)]
    pub parent_pid: Option<String>,
    pub title: String,
    #[serde(default)]
    pub sort_order: i64,
}

#[derive(Debug, Deserialize)]
pub struct UpdateTodoFolderRequest {
    pub pid: String,
    pub title: String,
    #[serde(default)]
    pub sort_order: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct MoveTodoFolderRequest {
    pub pid: String,
    #[serde(default)]
    pub parent_pid: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct TodoFolderPidRequest {
    pub pid: String,
}

fn default_status() -> String {
    "open".to_string()
}

enum FolderFilter {
    All,
    Uncategorized,
    Folder(String),
}

#[tauri::command]
pub fn todo_json_write(req: TodoJsonWriteRequest) -> Result<Value, SerializableError> {
    let destination = std::path::PathBuf::from(req.destination.trim());
    if !destination.is_absolute() {
        return Err(SerializableError::new(
            "VALIDATION_FAILED",
            "导出路径必须是绝对路径",
        ));
    }
    let bytes = req.content.as_bytes();
    if bytes.len() > 64 * 1024 * 1024 {
        return Err(SerializableError::new(
            "VALIDATION_FAILED",
            "Todo 导出内容不能超过 64MB",
        ));
    }
    std::fs::write(&destination, bytes).map_err(|error| {
        SerializableError::new("STORAGE", format!("写入 Todo 导出文件失败：{error}"))
    })?;
    Ok(serde_json::json!({ "bytes": bytes.len() }))
}

#[tauri::command]
pub async fn todo_folder_tree(
    state: State<'_, AppState>,
) -> Result<TodoFolderTree, SerializableError> {
    state
        .sync
        .store()
        .with_connection(|conn| {
            let folders = db::todo_folders_list(conn)?
                .into_iter()
                .map(folder_view)
                .collect();
            Ok(TodoFolderTree { folders })
        })
        .map_err(|error| error.to_serializable())
}

#[tauri::command]
pub async fn todos_list(
    state: State<'_, AppState>,
    req: TodoListRequest,
) -> Result<TodoList, SerializableError> {
    if !matches!(req.status.as_str(), "open" | "done" | "all") {
        return Err(validation("状态过滤条件必须为 open、done 或 all"));
    }
    let filter = match req.folder_pid.as_deref() {
        None => FolderFilter::All,
        Some("") => FolderFilter::Uncategorized,
        Some(pid) => {
            validate_pid(pid)?;
            FolderFilter::Folder(pid.to_string())
        }
    };

    state
        .sync
        .store()
        .with_connection(|conn| {
            let records = match &filter {
                FolderFilter::All => db::todos_list(conn)?,
                FolderFilter::Uncategorized => db::todos_list_by_folder(conn, None)?,
                FolderFilter::Folder(selected) => {
                    let selected = db::pid_map_resolve(conn, selected)?;
                    required_folder(conn, &selected)?;
                    let allowed = folder_and_descendants(&db::todo_folders_list(conn)?, &selected);
                    db::todos_list(conn)?
                        .into_iter()
                        .filter(|todo| {
                            todo.folder_pid
                                .as_ref()
                                .map(|pid| allowed.contains(pid))
                                .unwrap_or(false)
                        })
                        .collect()
                }
            };
            let todos = records
                .into_iter()
                .filter(|todo| match req.status.as_str() {
                    "open" => !todo.done,
                    "done" => todo.done,
                    _ => true,
                })
                .map(todo_view)
                .collect();
            // 本地 SQLite 一次返回完整过滤结果；游标字段仅为保持服务端 DTO 一致
            Ok(TodoList {
                todos,
                has_more: false,
                next_cursor: None,
            })
        })
        .map_err(|error| error.to_serializable())
}

#[tauri::command]
pub async fn todo_create(
    app: AppHandle,
    state: State<'_, AppState>,
    req: CreateTodoRequest,
) -> Result<Todo, SerializableError> {
    let title = validate_todo_title(&req.title)?.to_string();
    validate_note(req.note.as_deref())?;
    validate_priority(req.priority)?;
    validate_sort_order(req.sort_order)?;
    let due_at = validate_due_at(req.due_at.as_deref())?;
    let requested_folder = validate_optional_pid(req.folder_pid.as_deref())?;
    let created_at = now();
    let pid = new_temp_pid();

    let todo = state
        .sync
        .store()
        .with_connection(|conn| {
            db::with_transaction(conn, |tx| {
                let folder_pid = resolve_folder(tx, requested_folder.as_deref())?;
                let record = TodoRecord {
                    pid: pid.clone(),
                    server_pid: None,
                    folder_pid,
                    owner_pid: db::meta_get(tx, "current_user_pid")?.unwrap_or_default(),
                    title,
                    note: req.note.clone(),
                    done: req.done,
                    priority: req.priority,
                    due_at,
                    sort_order: req.sort_order,
                    created_at: created_at.clone(),
                    updated_at: created_at.clone(),
                    deleted_at: None,
                    dirty: true,
                };
                let payload = todo_create_payload(&record).to_string();
                db::todo_upsert(tx, &record)?;
                enqueue_operation(
                    tx,
                    "todo_create",
                    "todo",
                    &record.pid,
                    record.folder_pid.as_deref(),
                    payload,
                )?;
                Ok(todo_view(record))
            })
        })
        .map_err(|error| error.to_serializable())?;
    super::sync::wake_sync(&app);
    Ok(todo)
}

#[tauri::command]
pub async fn todo_update(
    app: AppHandle,
    state: State<'_, AppState>,
    req: UpdateTodoRequest,
) -> Result<Todo, SerializableError> {
    validate_pid(&req.pid)?;
    let title = validate_todo_title(&req.title)?.to_string();
    validate_note(req.note.as_deref())?;
    validate_priority(req.priority)?;
    validate_sort_order(req.sort_order)?;
    let due_at = validate_due_at(req.due_at.as_deref())?;
    let requested_folder = validate_optional_pid(req.folder_pid.as_deref())?;

    let todo = state
        .sync
        .store()
        .with_connection(|conn| {
            db::with_transaction(conn, |tx| {
                let pid = db::pid_map_resolve(tx, &req.pid)?;
                let mut todo = required_todo(tx, &pid)?;
                todo.folder_pid = resolve_folder(tx, requested_folder.as_deref())?;
                todo.title = title;
                todo.note = req.note.clone();
                todo.priority = req.priority;
                todo.due_at = due_at;
                todo.sort_order = req.sort_order;
                todo.updated_at = now();
                todo.dirty = true;
                db::todo_upsert(tx, &todo)?;

                if todo.server_pid.is_none() {
                    update_create_operation(
                        tx,
                        "todo_create",
                        &todo.pid,
                        todo.folder_pid.as_deref(),
                        todo_create_payload(&todo).to_string(),
                    )?;
                } else {
                    upsert_open_operation(
                        tx,
                        "todo_update",
                        "todo",
                        &todo.pid,
                        todo.folder_pid.as_deref(),
                        todo_update_payload(&todo).to_string(),
                    )?;
                }
                Ok(todo_view(todo))
            })
        })
        .map_err(|error| error.to_serializable())?;
    super::sync::wake_sync(&app);
    Ok(todo)
}

#[tauri::command]
pub async fn todo_toggle(
    app: AppHandle,
    state: State<'_, AppState>,
    req: TodoPidRequest,
) -> Result<Todo, SerializableError> {
    validate_pid(&req.pid)?;
    let todo = state
        .sync
        .store()
        .with_connection(|conn| {
            db::with_transaction(conn, |tx| {
                let pid = db::pid_map_resolve(tx, &req.pid)?;
                let mut todo = required_todo(tx, &pid)?;
                todo.done = !todo.done;
                todo.updated_at = now();
                todo.dirty = true;
                db::todo_upsert(tx, &todo)?;

                if todo.server_pid.is_none() {
                    update_create_operation(
                        tx,
                        "todo_create",
                        &todo.pid,
                        todo.folder_pid.as_deref(),
                        todo_create_payload(&todo).to_string(),
                    )?;
                } else {
                    // 每次勾选都独立入队，不能把两次反转合并成一次
                    enqueue_operation(
                        tx,
                        "todo_toggle",
                        "todo",
                        &todo.pid,
                        None,
                        "{}".to_string(),
                    )?;
                }
                Ok(todo_view(todo))
            })
        })
        .map_err(|error| error.to_serializable())?;
    super::sync::wake_sync(&app);
    Ok(todo)
}

#[tauri::command]
pub async fn todo_delete(
    app: AppHandle,
    state: State<'_, AppState>,
    req: TodoPidRequest,
) -> Result<DeleteResult, SerializableError> {
    validate_pid(&req.pid)?;
    state
        .sync
        .store()
        .with_connection(|conn| {
            db::with_transaction(conn, |tx| {
                let pid = db::pid_map_resolve(tx, &req.pid)?;
                let mut todo = required_todo(tx, &pid)?;
                if todo.server_pid.is_none() {
                    ensure_create_removable(tx, "todo_create", &pid)?;
                    db::outbound_delete_open_for(tx, &pid)?;
                    db::todo_delete(tx, &pid)?;
                } else {
                    let deleted_at = now();
                    todo.deleted_at = Some(deleted_at.clone());
                    todo.updated_at = deleted_at;
                    todo.dirty = true;
                    db::todo_upsert(tx, &todo)?;
                    enqueue_operation(
                        tx,
                        "todo_delete",
                        "todo",
                        &todo.pid,
                        None,
                        "{}".to_string(),
                    )?;
                }
                Ok(DeleteResult { deleted: true })
            })
        })
        .map_err(|error| error.to_serializable())?;
    super::sync::wake_sync(&app);
    Ok(DeleteResult { deleted: true })
}

#[tauri::command]
pub async fn todo_folder_create(
    app: AppHandle,
    state: State<'_, AppState>,
    req: CreateTodoFolderRequest,
) -> Result<TodoFolder, SerializableError> {
    let title = validate_folder_title(&req.title)?.to_string();
    validate_sort_order(req.sort_order)?;
    let requested_parent = validate_optional_pid(req.parent_pid.as_deref())?;
    let created_at = now();
    let pid = new_temp_pid();

    let folder = state
        .sync
        .store()
        .with_connection(|conn| {
            db::with_transaction(conn, |tx| {
                let parent_pid = resolve_folder(tx, requested_parent.as_deref())?;
                let record = TodoFolderRecord {
                    pid: pid.clone(),
                    parent_pid,
                    owner_pid: db::meta_get(tx, "current_user_pid")?.unwrap_or_default(),
                    title,
                    sort_order: req.sort_order,
                    created_at: created_at.clone(),
                    updated_at: created_at.clone(),
                    deleted_at: None,
                    dirty: true,
                };
                let payload = folder_create_payload(&record).to_string();
                db::todo_folder_upsert(tx, &record)?;
                enqueue_operation(
                    tx,
                    "todo_folder_create",
                    "todo_folder",
                    &record.pid,
                    record.parent_pid.as_deref(),
                    payload,
                )?;
                Ok(folder_view(record))
            })
        })
        .map_err(|error| error.to_serializable())?;
    super::sync::wake_sync(&app);
    Ok(folder)
}

#[tauri::command]
pub async fn todo_folder_update(
    app: AppHandle,
    state: State<'_, AppState>,
    req: UpdateTodoFolderRequest,
) -> Result<TodoFolder, SerializableError> {
    validate_pid(&req.pid)?;
    let title = validate_folder_title(&req.title)?.to_string();
    if let Some(sort_order) = req.sort_order {
        validate_sort_order(sort_order)?;
    }

    let folder = state
        .sync
        .store()
        .with_connection(|conn| {
            db::with_transaction(conn, |tx| {
                let pid = db::pid_map_resolve(tx, &req.pid)?;
                let mut folder = required_folder(tx, &pid)?;
                folder.title = title;
                if let Some(sort_order) = req.sort_order {
                    folder.sort_order = sort_order;
                }
                folder.updated_at = now();
                folder.dirty = true;
                db::todo_folder_upsert(tx, &folder)?;

                if folder.pid.starts_with("t_") {
                    update_create_operation(
                        tx,
                        "todo_folder_create",
                        &folder.pid,
                        folder.parent_pid.as_deref(),
                        folder_create_payload(&folder).to_string(),
                    )?;
                } else {
                    upsert_open_operation(
                        tx,
                        "todo_folder_update",
                        "todo_folder",
                        &folder.pid,
                        folder.parent_pid.as_deref(),
                        folder_update_payload(&folder).to_string(),
                    )?;
                }
                Ok(folder_view(folder))
            })
        })
        .map_err(|error| error.to_serializable())?;
    super::sync::wake_sync(&app);
    Ok(folder)
}

#[tauri::command]
pub async fn todo_folder_move(
    app: AppHandle,
    state: State<'_, AppState>,
    req: MoveTodoFolderRequest,
) -> Result<TodoFolder, SerializableError> {
    validate_pid(&req.pid)?;
    let requested_parent = validate_optional_pid(req.parent_pid.as_deref())?;

    let folder = state
        .sync
        .store()
        .with_connection(|conn| {
            db::with_transaction(conn, |tx| {
                let pid = db::pid_map_resolve(tx, &req.pid)?;
                let mut folder = required_folder(tx, &pid)?;
                let parent_pid = resolve_folder(tx, requested_parent.as_deref())?;
                validate_folder_parent(&db::todo_folders_list(tx)?, &pid, parent_pid.as_deref())?;
                folder.parent_pid = parent_pid;
                folder.updated_at = now();
                folder.dirty = true;
                db::todo_folder_upsert(tx, &folder)?;

                if folder.pid.starts_with("t_") {
                    update_create_operation(
                        tx,
                        "todo_folder_create",
                        &folder.pid,
                        folder.parent_pid.as_deref(),
                        folder_create_payload(&folder).to_string(),
                    )?;
                } else {
                    upsert_open_operation(
                        tx,
                        "todo_folder_move",
                        "todo_folder",
                        &folder.pid,
                        folder.parent_pid.as_deref(),
                        serde_json::json!({
                            "parent_pid": folder.parent_pid.clone().unwrap_or_default(),
                        })
                        .to_string(),
                    )?;
                }
                Ok(folder_view(folder))
            })
        })
        .map_err(|error| error.to_serializable())?;
    super::sync::wake_sync(&app);
    Ok(folder)
}

#[tauri::command]
pub async fn todo_folder_delete(
    app: AppHandle,
    state: State<'_, AppState>,
    req: TodoFolderPidRequest,
) -> Result<DeleteResult, SerializableError> {
    validate_pid(&req.pid)?;
    state
        .sync
        .store()
        .with_connection(|conn| {
            db::with_transaction(conn, |tx| {
                let pid = db::pid_map_resolve(tx, &req.pid)?;
                let mut folder = required_folder(tx, &pid)?;
                let has_todos = !db::todos_list_by_folder(tx, Some(&pid))?.is_empty();
                let has_children = db::todo_folders_list(tx)?
                    .iter()
                    .any(|child| child.parent_pid.as_deref() == Some(pid.as_str()));
                if has_todos || has_children {
                    return Err(domain_error(
                        "FOLDER_NOT_EMPTY",
                        "文件夹中仍有事项或子文件夹，无法删除",
                    ));
                }

                if pid.starts_with("t_") {
                    ensure_create_removable(tx, "todo_folder_create", &pid)?;
                    db::outbound_delete_open_for(tx, &pid)?;
                    db::todo_folder_delete(tx, &pid)?;
                } else {
                    let deleted_at = now();
                    folder.deleted_at = Some(deleted_at.clone());
                    folder.updated_at = deleted_at;
                    folder.dirty = true;
                    db::todo_folder_upsert(tx, &folder)?;
                    enqueue_operation(
                        tx,
                        "todo_folder_delete",
                        "todo_folder",
                        &folder.pid,
                        None,
                        "{}".to_string(),
                    )?;
                }
                Ok(DeleteResult { deleted: true })
            })
        })
        .map_err(|error| error.to_serializable())?;
    super::sync::wake_sync(&app);
    Ok(DeleteResult { deleted: true })
}

fn folder_and_descendants(folders: &[TodoFolderRecord], selected: &str) -> HashSet<String> {
    let mut allowed = HashSet::from([selected.to_string()]);
    let mut changed = true;
    while changed {
        changed = false;
        for folder in folders {
            if folder
                .parent_pid
                .as_ref()
                .map(|parent| allowed.contains(parent))
                .unwrap_or(false)
                && allowed.insert(folder.pid.clone())
            {
                changed = true;
            }
        }
    }
    allowed
}

fn validate_folder_parent(
    folders: &[TodoFolderRecord],
    pid: &str,
    parent: Option<&str>,
) -> Result<(), ClientError> {
    let mut current = parent;
    let mut visited = HashSet::new();
    while let Some(candidate) = current {
        if candidate == pid {
            return Err(domain_error(
                "CYCLE_DETECTED",
                "不能把文件夹移动到它自己或其子级下",
            ));
        }
        if !visited.insert(candidate.to_string()) {
            return Err(domain_error(
                "CYCLE_DETECTED",
                "文件夹层级存在循环，无法移动",
            ));
        }
        let folder = folders
            .iter()
            .find(|folder| folder.pid == candidate)
            .ok_or_else(|| ClientError::Storage("目标文件夹不存在或已删除".to_string()))?;
        current = folder.parent_pid.as_deref();
    }
    Ok(())
}

fn resolve_folder(conn: &Connection, pid: Option<&str>) -> Result<Option<String>, ClientError> {
    match pid {
        None => Ok(None),
        Some(pid) => {
            let resolved = db::pid_map_resolve(conn, pid)?;
            required_folder(conn, &resolved)?;
            Ok(Some(resolved))
        }
    }
}

fn required_todo(conn: &Connection, pid: &str) -> Result<TodoRecord, ClientError> {
    let todo = db::todo_get(conn, pid)?
        .ok_or_else(|| ClientError::Storage("Todo 事项不存在或尚未完成本地初始化".to_string()))?;
    if todo.deleted_at.is_some() {
        return Err(ClientError::Storage("Todo 事项已删除".to_string()));
    }
    Ok(todo)
}

fn required_folder(conn: &Connection, pid: &str) -> Result<TodoFolderRecord, ClientError> {
    let folder = db::todo_folder_get(conn, pid)?
        .ok_or_else(|| ClientError::Storage("Todo 文件夹不存在或尚未完成本地初始化".to_string()))?;
    if folder.deleted_at.is_some() {
        return Err(ClientError::Storage("Todo 文件夹已删除".to_string()));
    }
    Ok(folder)
}

fn update_create_operation(
    conn: &Connection,
    op_type: &str,
    pid: &str,
    ref_pid: Option<&str>,
    payload: String,
) -> Result<(), ClientError> {
    let create = db::outbound_latest_open_for(conn, op_type, pid)?
        .ok_or_else(|| ClientError::Storage("本地创建正在发送，请稍后重试".to_string()))?;
    if !db::outbound_update_open(conn, create.id, ref_pid, &payload, &now())? {
        return Err(ClientError::Storage(
            "本地创建正在发送，请稍后重试".to_string(),
        ));
    }
    Ok(())
}

fn upsert_open_operation(
    conn: &Connection,
    op_type: &str,
    object_type: &str,
    pid: &str,
    ref_pid: Option<&str>,
    payload: String,
) -> Result<(), ClientError> {
    if let Some(existing) = db::outbound_latest_open_for(conn, op_type, pid)? {
        if !db::outbound_update_open(conn, existing.id, ref_pid, &payload, &now())? {
            return Err(ClientError::Storage(
                "上一操作正在发送，请稍后重试".to_string(),
            ));
        }
    } else {
        enqueue_operation(conn, op_type, object_type, pid, ref_pid, payload)?;
    }
    Ok(())
}

fn enqueue_operation(
    conn: &Connection,
    op_type: &str,
    object_type: &str,
    pid: &str,
    ref_pid: Option<&str>,
    payload: String,
) -> Result<(), ClientError> {
    db::outbound_enqueue(
        conn,
        &db::NewOutboundOp {
            op_type: op_type.to_string(),
            object_type: object_type.to_string(),
            temp_pid: Some(pid.to_string()),
            ref_pid: ref_pid.map(str::to_string),
            base_version: None,
            payload,
            created_at: now(),
        },
    )?;
    Ok(())
}

fn ensure_create_removable(conn: &Connection, op_type: &str, pid: &str) -> Result<(), ClientError> {
    let create = db::outbound_list(conn)?
        .into_iter()
        .find(|op| op.op_type == op_type && op.temp_pid.as_deref() == Some(pid))
        .ok_or_else(|| ClientError::Storage("本地创建操作不存在，无法安全删除".to_string()))?;
    if matches!(create.status.as_str(), "sending" | "conflict") {
        return Err(ClientError::Storage(
            "本地创建正在同步，请同步完成后再删除".to_string(),
        ));
    }
    Ok(())
}

fn todo_create_payload(todo: &TodoRecord) -> Value {
    serde_json::json!({
        "folder_pid": todo.folder_pid.clone().unwrap_or_default(),
        "title": todo.title,
        "note": todo.note,
        "done": todo.done,
        "priority": todo.priority,
        "due_at": todo.due_at,
        "sort_order": todo.sort_order,
    })
}

/// PATCH 不携带 done，避免与独立 toggle 操作合并后改变 FIFO 语义
fn todo_update_payload(todo: &TodoRecord) -> Value {
    serde_json::json!({
        "folder_pid": todo.folder_pid.clone().unwrap_or_default(),
        "title": todo.title,
        "note": todo.note,
        "priority": todo.priority,
        "due_at": todo.due_at,
        "sort_order": todo.sort_order,
    })
}

fn folder_create_payload(folder: &TodoFolderRecord) -> Value {
    serde_json::json!({
        "parent_pid": folder.parent_pid.clone().unwrap_or_default(),
        "title": folder.title,
        "sort_order": folder.sort_order,
    })
}

fn folder_update_payload(folder: &TodoFolderRecord) -> Value {
    serde_json::json!({
        "title": folder.title,
        "sort_order": folder.sort_order,
    })
}

fn todo_view(todo: TodoRecord) -> Todo {
    Todo {
        pid: todo.pid,
        folder_pid: todo.folder_pid,
        title: todo.title,
        note: todo.note,
        done: todo.done,
        priority: todo.priority,
        due_at: todo.due_at,
        sort_order: todo.sort_order,
        created_at: todo.created_at,
        updated_at: todo.updated_at,
        deleted_at: todo.deleted_at,
    }
}

fn folder_view(folder: TodoFolderRecord) -> TodoFolder {
    TodoFolder {
        pid: folder.pid,
        parent_pid: folder.parent_pid,
        title: folder.title,
        sort_order: folder.sort_order,
        created_at: folder.created_at,
        updated_at: folder.updated_at,
        deleted_at: folder.deleted_at,
    }
}

fn now() -> String {
    Utc::now().to_rfc3339()
}

fn domain_error(code: &str, message: &str) -> ClientError {
    ClientError::Server {
        code: code.to_string(),
        message: message.to_string(),
        fields: None,
        request_id: None,
    }
}

fn validation(message: &str) -> SerializableError {
    SerializableError::new("VALIDATION_FAILED", message)
}

fn validate_pid(pid: &str) -> Result<(), SerializableError> {
    let server_pid = pid.len() == 26 && pid.chars().all(|value| value.is_ascii_alphanumeric());
    let temp_pid = pid.starts_with("t_")
        && pid.len() == 28
        && pid[2..].chars().all(|value| value.is_ascii_alphanumeric());
    if server_pid || temp_pid {
        Ok(())
    } else {
        Err(validation("Todo 对象标识无效"))
    }
}

fn validate_optional_pid(raw: Option<&str>) -> Result<Option<String>, SerializableError> {
    match raw {
        None | Some("") => Ok(None),
        Some(pid) => {
            validate_pid(pid)?;
            Ok(Some(pid.to_string()))
        }
    }
}

fn validate_todo_title(raw: &str) -> Result<&str, SerializableError> {
    validate_title(raw, 500, "事项标题不能为空", "事项标题不能超过 500 个字符")
}

fn validate_folder_title(raw: &str) -> Result<&str, SerializableError> {
    validate_title(
        raw,
        200,
        "文件夹名称不能为空",
        "文件夹名称不能超过 200 个字符",
    )
}

fn validate_title<'a>(
    raw: &'a str,
    maximum: usize,
    empty_message: &str,
    too_long_message: &str,
) -> Result<&'a str, SerializableError> {
    let title = raw.trim();
    if title.is_empty() {
        return Err(validation(empty_message));
    }
    if title.chars().count() > maximum {
        return Err(validation(too_long_message));
    }
    Ok(title)
}

fn validate_note(note: Option<&str>) -> Result<(), SerializableError> {
    if note.map(str::len).unwrap_or(0) > 65_535 {
        return Err(validation("事项备注不能超过 65535 字节"));
    }
    Ok(())
}

fn validate_priority(priority: i64) -> Result<(), SerializableError> {
    if (-128..=127).contains(&priority) {
        Ok(())
    } else {
        Err(validation("优先级必须在 -128 到 127 之间"))
    }
}

fn validate_sort_order(sort_order: i64) -> Result<(), SerializableError> {
    if (i32::MIN as i64..=i32::MAX as i64).contains(&sort_order) {
        Ok(())
    } else {
        Err(validation("排序值必须是 32 位整数"))
    }
}

fn validate_due_at(raw: Option<&str>) -> Result<Option<String>, SerializableError> {
    match raw {
        None => Ok(None),
        Some("") => Err(validation("截止时间不能为空字符串，清除时请传 null")),
        Some(value) => DateTime::parse_from_rfc3339(value)
            .map(|due_at| Some(due_at.with_timezone(&Utc).to_rfc3339()))
            .map_err(|_| validation("截止时间必须是合法的 RFC3339 时间")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pid_accepts_only_server_or_temp_shape() {
        assert!(validate_pid("01HF7Y3M4Q9N2P8R5T6V7W8X9Y").is_ok());
        assert!(validate_pid("t_01HF7Y3M4Q9N2P8R5T6V7W8X9Y").is_ok());
        for invalid in [
            "",
            " ",
            "../todos",
            "t_short",
            "01HF7Y3M4Q9N2P8R5T6V7W8X9Y/extra",
        ] {
            assert!(validate_pid(invalid).is_err());
        }
        assert_eq!(validate_optional_pid(Some("")).unwrap(), None);
        assert!(validate_optional_pid(Some(" ")).is_err());
    }

    #[test]
    fn titles_are_trimmed_and_count_unicode_characters() {
        assert_eq!(validate_todo_title("  完成交付  ").unwrap(), "完成交付");
        assert!(validate_todo_title(" \n ").is_err());
        assert!(validate_todo_title(&"事".repeat(500)).is_ok());
        assert!(validate_todo_title(&"事".repeat(501)).is_err());
        assert!(validate_folder_title(&"夹".repeat(201)).is_err());
    }

    #[test]
    fn priority_and_sort_order_match_server_ranges() {
        for valid in [-128, 0, 3, 127] {
            assert!(validate_priority(valid).is_ok());
        }
        for invalid in [-129, 128, i64::MAX] {
            assert!(validate_priority(invalid).is_err());
        }
        assert!(validate_sort_order(i32::MIN as i64).is_ok());
        assert!(validate_sort_order(i32::MAX as i64).is_ok());
        assert!(validate_sort_order(i32::MAX as i64 + 1).is_err());
    }

    #[test]
    fn due_at_requires_rfc3339_and_normalizes_to_utc() {
        let normalized = validate_due_at(Some("2026-01-01T08:00:00+08:00"))
            .unwrap()
            .unwrap();
        assert_eq!(normalized, "2026-01-01T00:00:00+00:00");
        assert_eq!(validate_due_at(None).unwrap(), None);
        for invalid in ["", "2026-01-01", "not-a-time"] {
            assert!(validate_due_at(Some(invalid)).is_err());
        }
    }

    #[test]
    fn note_uses_server_byte_limit() {
        assert!(validate_note(Some(&"a".repeat(65_535))).is_ok());
        assert!(validate_note(Some(&"a".repeat(65_536))).is_err());
        assert!(validate_note(Some(&"备".repeat(21_846))).is_err());
    }
}
