// Markdown/HTML 批量导入 IPC：前端只传字节与规范化相对路径，不授权后端读取任意本机路径

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::api::share_view::MultipartFile;
use crate::error::SerializableError;
use crate::state::AppState;

const MAX_IMPORT_REQUEST_BYTES: usize = 64 * 1024 * 1024;
const MAX_IMPORT_FILES: usize = 50;
const MAX_IMPORT_ASSETS: usize = 200;

#[derive(Debug, Deserialize)]
pub struct ImportDocumentInput {
    pub file_name: String,
    /// 文档在导入目录中的相对位置，用于解析同批图片；不传时使用 file_name。
    #[serde(default)]
    pub relative_path: Option<String>,
    pub bytes: Vec<u8>,
}

#[derive(Debug, Deserialize)]
pub struct ImportAssetInput {
    pub file_name: String,
    /// 资源相对路径，不能用绝对路径、盘符或 .. 段指向用户本机其他位置。
    #[serde(default)]
    pub relative_path: Option<String>,
    pub bytes: Vec<u8>,
    #[serde(default)]
    pub mime: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ImportDocumentsRequest {
    pub notebook_pid: String,
    #[serde(default)]
    pub import_images: bool,
    pub files: Vec<ImportDocumentInput>,
    #[serde(default)]
    pub assets: Vec<ImportAssetInput>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ImportedNote {
    pub pid: String,
    pub title: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct SkippedImportFile {
    pub filename: String,
    pub reason: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct FailedImportImage {
    pub url: String,
    pub reason: String,
}

/// 与服务端导入结果一一对应；部分文档/图片失败不会让已成功的笔记回滚。
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ImportDocumentsResult {
    #[serde(default)]
    pub imported: Vec<ImportedNote>,
    #[serde(default)]
    pub skipped: Vec<SkippedImportFile>,
    #[serde(default)]
    pub ignored_local_images: u32,
    #[serde(default)]
    pub failed_images: Vec<FailedImportImage>,
}

#[tauri::command]
pub async fn import_documents(
    state: State<'_, AppState>,
    req: ImportDocumentsRequest,
) -> Result<ImportDocumentsResult, SerializableError> {
    crate::files::validate_pid(&req.notebook_pid).map_err(|error| error.to_serializable())?;
    if req.files.is_empty() || req.files.len() > MAX_IMPORT_FILES {
        return Err(SerializableError::new(
            "VALIDATION_FAILED",
            format!("一次须选择 1 到 {MAX_IMPORT_FILES} 个文档"),
        ));
    }
    if req.import_images && req.assets.len() > MAX_IMPORT_ASSETS {
        return Err(SerializableError::new(
            "VALIDATION_FAILED",
            format!("一次最多携带 {MAX_IMPORT_ASSETS} 个图片资源"),
        ));
    }

    let mut total_bytes = 0usize;
    let mut fields = vec![
        ("notebook_pid".to_string(), req.notebook_pid.clone()),
        ("import_images".to_string(), req.import_images.to_string()),
    ];
    let mut parts = Vec::with_capacity(
        req.files.len() + if req.import_images { req.assets.len() } else { 0 },
    );

    for document in req.files {
        total_bytes = checked_total(total_bytes, document.bytes.len())?;
        let (file_name, relative_path) = safe_upload_name_and_path(
            &document.file_name,
            document.relative_path.as_deref(),
        )?;
        fields.push(("file_paths".to_string(), relative_path));
        let mime = if file_name.to_ascii_lowercase().ends_with(".html")
            || file_name.to_ascii_lowercase().ends_with(".htm")
        {
            "text/html"
        } else {
            "text/markdown"
        };
        parts.push(MultipartFile {
            field_name: "files".to_string(),
            file_name,
            mime: mime.to_string(),
            bytes: document.bytes,
        });
    }

    if req.import_images {
        for asset in req.assets {
            total_bytes = checked_total(total_bytes, asset.bytes.len())?;
            let (file_name, relative_path) =
                safe_upload_name_and_path(&asset.file_name, asset.relative_path.as_deref())?;
            fields.push(("asset_paths".to_string(), relative_path));
            let mime = asset
                .mime
                .as_deref()
                .filter(|mime| {
                    mime.starts_with("image/") && !mime.contains('\r') && !mime.contains('\n')
                })
                .unwrap_or("application/octet-stream")
                .to_string();
            parts.push(MultipartFile {
                field_name: "assets".to_string(),
                file_name,
                mime,
                bytes: asset.bytes,
            });
        }
    }

    state
        .api
        .post_multipart_files("/import", parts, &fields)
        .await
        .map_err(|error| error.to_serializable())
}

fn checked_total(current: usize, additional: usize) -> Result<usize, SerializableError> {
    let total = current
        .checked_add(additional)
        .ok_or_else(|| SerializableError::new("FILE_TOO_LARGE", "导入内容总大小超过限制"))?;
    if total > MAX_IMPORT_REQUEST_BYTES {
        return Err(SerializableError::new(
            "FILE_TOO_LARGE",
            "导入内容总大小不能超过 64MB",
        ));
    }
    Ok(total)
}

/// 返回安全显示文件名和相对路径。路径仅是本次 multipart 内的逻辑名，不会用于本机文件读取。
fn safe_upload_name_and_path(
    file_name: &str,
    relative_path: Option<&str>,
) -> Result<(String, String), SerializableError> {
    let raw = relative_path.unwrap_or(file_name).trim().replace('\\', "/");
    if raw.is_empty()
        || raw.len() > 1024
        || raw.starts_with('/')
        || raw.contains('\0')
        || raw.chars().any(|character| character.is_control())
    {
        return Err(invalid_path());
    }
    let segments: Vec<&str> = raw.split('/').collect();
    if segments.iter().any(|segment| {
        segment.is_empty() || matches!(*segment, "." | "..") || segment.contains(':')
    }) {
        return Err(invalid_path());
    }
    let normalized = segments.join("/");
    let display_name = segments
        .last()
        .copied()
        .filter(|name| !name.is_empty())
        .ok_or_else(invalid_path)?
        .to_string();
    Ok((display_name, normalized))
}

fn invalid_path() -> SerializableError {
    SerializableError::new(
        "VALIDATION_FAILED",
        "导入文件相对路径无效，不能包含绝对路径、盘符或 .. 段",
    )
}
