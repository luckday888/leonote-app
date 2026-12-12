// 文件通道：受限 pid 协议、缓存与 pending 目录、上传元数据

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::Manager;

use crate::error::ClientError;
use crate::state::AppState;

/// 附件缓存目录名（相对 app_data_dir）
pub const CACHE_DIR: &str = "cache/files";
/// 待上传目录名（相对 app_data_dir）
pub const PENDING_DIR: &str = "pending";

/// 文件上传与缓存元数据
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct FileMetadata {
    pub pid: String,
    pub kind: String,
    pub original_name: String,
    pub url: String,
    pub mime: String,
    pub size_bytes: u64,
    #[serde(default)]
    pub width_px: Option<u32>,
    #[serde(default)]
    pub height_px: Option<u32>,
    #[serde(default)]
    pub note_pid: Option<String>,
}

/// 缓存文件及响应 MIME
pub struct CachedFile {
    pub bytes: Vec<u8>,
    pub mime: String,
}

/// 将上传内容写入应用 pending 目录，返回后续上传所需的本地路径
pub fn write_pending(
    app: &tauri::AppHandle,
    original_name: &str,
    bytes: &[u8],
) -> Result<PathBuf, ClientError> {
    validate_original_name(original_name)?;
    let dir = app_dir(app, PENDING_DIR)?;
    std::fs::create_dir_all(&dir).map_err(storage_err)?;
    let extension = Path::new(original_name)
        .extension()
        .and_then(|value| value.to_str())
        .filter(|value| value.len() <= 16 && value.chars().all(|c| c.is_ascii_alphanumeric()));
    let filename = match extension {
        Some(ext) => format!("{}.{}", ulid::Ulid::new(), ext),
        None => ulid::Ulid::new().to_string(),
    };
    let path = dir.join(filename);
    let tmp = path.with_extension("part");
    std::fs::write(&tmp, bytes).map_err(storage_err)?;
    std::fs::rename(&tmp, &path).map_err(storage_err)?;
    Ok(path)
}

/// 按 pid 返回可渲染的自定义协议地址，不接受本地路径
pub fn file_protocol_url(pid: &str) -> Result<String, ClientError> {
    validate_pid(pid)?;
    Ok(format!("leonote-file:///{pid}"))
}

/// 读取缓存；未命中时从服务器鉴权下载后写入缓存
pub async fn resolve_file(app: &tauri::AppHandle, pid: &str) -> Result<CachedFile, ClientError> {
    validate_pid(pid)?;
    let dir = app_dir(app, CACHE_DIR)?;
    let data_path = dir.join(format!("{pid}.bin"));
    let meta_path = dir.join(format!("{pid}.json"));
    if data_path.exists() {
        let bytes = std::fs::read(&data_path).map_err(storage_err)?;
        let metadata: Option<FileMetadata> = std::fs::read(&meta_path)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok());
        return Ok(CachedFile {
            bytes,
            mime: metadata
                .map(|value| value.mime)
                .unwrap_or_else(|| "application/octet-stream".to_string()),
        });
    }

    let state = app.state::<AppState>();
    let local = state.sync.store().with_connection(|conn| {
        let resolved = crate::db::pid_map_resolve(conn, pid)?;
        crate::db::file_get(conn, &resolved)
    })?;
    if let Some(metadata) = local {
        if let Some(path) = metadata.local_path.map(PathBuf::from) {
            let allowed = path.starts_with(app_dir(app, PENDING_DIR)?)
                || path.starts_with(app_dir(app, CACHE_DIR)?);
            if allowed && path.is_file() {
                return Ok(CachedFile {
                    bytes: std::fs::read(path).map_err(storage_err)?,
                    mime: metadata.mime,
                });
            }
        }
    }
    if pid.starts_with("t_") {
        return Err(ClientError::Server {
            code: "NOT_FOUND".to_string(),
            message: "待上传文件不存在".to_string(),
            fields: None,
            request_id: None,
        });
    }

    let (bytes, headers) = state
        .api
        .get_bytes_with_headers(&format!("/files/{pid}"))
        .await?;
    let mime = headers
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();
    let original_name = content_disposition_name(&headers).unwrap_or_else(|| pid.to_string());
    let metadata = FileMetadata {
        pid: pid.to_string(),
        kind: if mime.starts_with("image/") {
            "image"
        } else {
            "attachment"
        }
        .to_string(),
        original_name,
        url: format!("/api/v1/files/{pid}"),
        mime: mime.clone(),
        size_bytes: bytes.len() as u64,
        width_px: None,
        height_px: None,
        note_pid: None,
    };

    std::fs::create_dir_all(&dir).map_err(storage_err)?;
    let tmp = data_path.with_extension("part");
    std::fs::write(&tmp, &bytes).map_err(storage_err)?;
    std::fs::rename(&tmp, &data_path).map_err(storage_err)?;
    let meta_bytes =
        serde_json::to_vec(&metadata).map_err(|e| ClientError::Storage(e.to_string()))?;
    std::fs::write(meta_path, meta_bytes).map_err(storage_err)?;
    Ok(CachedFile { bytes, mime })
}

/// 保存前把本地文件协议还原为服务端站内地址
pub fn files_to_server(content: &str) -> String {
    replace_file_prefix(content, "leonote-file:///", "/api/v1/files/")
}

/// 读取后把配置服务器的站内文件地址换成本地协议
pub fn files_to_local(content: &str, base_url: &str) -> String {
    let absolute = replace_file_prefix(
        content,
        &format!("{}/api/v1/files/", base_url.trim_end_matches('/')),
        "leonote-file:///",
    );
    replace_file_prefix(&absolute, "/api/v1/files/", "leonote-file:///")
}

fn replace_file_prefix(content: &str, prefix: &str, replacement: &str) -> String {
    let mut output = String::with_capacity(content.len());
    let mut rest = content;
    while let Some(index) = rest.find(prefix) {
        output.push_str(&rest[..index]);
        let after = &rest[index + prefix.len()..];
        let pid_len = if after.starts_with("t_") { 28 } else { 26 };
        let pid: String = after.chars().take(pid_len).collect();
        if validate_pid(&pid).is_ok() {
            output.push_str(replacement);
            output.push_str(&pid);
            rest = &after[pid_len..];
        } else {
            output.push_str(prefix);
            rest = after;
        }
    }
    output.push_str(rest);
    output
}

/// 记录上传后的文件元数据，便于离线同步阶段统一查询
pub fn cache_upload_metadata(
    app: &tauri::AppHandle,
    metadata: &FileMetadata,
) -> Result<(), ClientError> {
    validate_pid(&metadata.pid)?;
    let dir = app_dir(app, CACHE_DIR)?;
    std::fs::create_dir_all(&dir).map_err(storage_err)?;
    let bytes = serde_json::to_vec(metadata).map_err(|e| ClientError::Storage(e.to_string()))?;
    std::fs::write(dir.join(format!("{}.json", metadata.pid)), bytes).map_err(storage_err)
}

/// 换账号或换服务器且用户确认后，清空文件缓存与待上传本体
pub fn clear_local_data(app: &tauri::AppHandle) -> Result<(), ClientError> {
    for relative in [CACHE_DIR, PENDING_DIR] {
        let dir = app_dir(app, relative)?;
        if dir.exists() {
            std::fs::remove_dir_all(&dir).map_err(storage_err)?;
        }
        std::fs::create_dir_all(&dir).map_err(storage_err)?;
    }
    Ok(())
}

fn app_dir(app: &tauri::AppHandle, relative: &str) -> Result<PathBuf, ClientError> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join(relative))
        .map_err(|e| ClientError::Storage(e.to_string()))
}

fn content_disposition_name(headers: &reqwest::header::HeaderMap) -> Option<String> {
    let value = headers
        .get(reqwest::header::CONTENT_DISPOSITION)?
        .to_str()
        .ok()?;
    value
        .split("filename*=UTF-8''")
        .nth(1)
        .or_else(|| {
            value
                .split("filename=\"")
                .nth(1)
                .and_then(|v| v.split('\"').next())
        })
        .map(|name| name.trim_end_matches(';').to_string())
}

/// 协议与缓存只接受正式 PID 或 t_ 临时 PID，路径和查询注入一律拒绝
pub fn validate_pid(pid: &str) -> Result<(), ClientError> {
    let server_pid = pid.len() == 26 && pid.chars().all(|c| c.is_ascii_alphanumeric());
    let temp_pid = pid.starts_with("t_")
        && pid.len() == 28
        && pid[2..].chars().all(|c| c.is_ascii_alphanumeric());
    if server_pid || temp_pid {
        return Ok(());
    }
    Err(ClientError::Server {
        code: "VALIDATION_FAILED".to_string(),
        message: "文件标识无效".to_string(),
        fields: None,
        request_id: None,
    })
}

fn validate_original_name(name: &str) -> Result<(), ClientError> {
    if name.is_empty()
        || name.len() > 255
        || name.contains(['/', '\\', '\0'])
        || name == "."
        || name == ".."
    {
        return Err(ClientError::Server {
            code: "VALIDATION_FAILED".to_string(),
            message: "文件名无效".to_string(),
            fields: None,
            request_id: None,
        });
    }
    Ok(())
}

fn storage_err(error: std::io::Error) -> ClientError {
    ClientError::Storage(error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn protocol_rejects_path_traversal() {
        assert!(validate_pid("../etc/passwd").is_err());
        assert!(validate_pid("01HF7Y3M4Q9N2P8R5T6V7W8X9Y").is_ok());
        assert!(file_protocol_url("01HF7Y3M4Q9N2P8R5T6V7W8X9Y")
            .unwrap()
            .starts_with("leonote-file:///"));
    }

    #[test]
    fn pending_name_rejects_absolute_and_parent_paths() {
        assert!(validate_original_name("../secret").is_err());
        assert!(validate_original_name("/etc/passwd").is_err());
        assert!(validate_original_name("图片.png").is_ok());
    }
}
