// 笔记导出与后台 PDF 任务 API

use serde::{Deserialize, Serialize};

use super::{query_path, ApiClient};
use crate::error::ClientError;

/// 后台导出任务
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ExportTask {
    pub task_id: String,
    pub status: String,
    pub format: String,
    #[serde(default)]
    pub error_msg: Option<String>,
    #[serde(default)]
    pub download_url: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    #[serde(default)]
    pub completed_at: Option<String>,
}

impl ApiClient {
    /// 下载单篇导出文件
    pub async fn export_single(
        &self,
        pid: &str,
        format: &str,
        destination: &std::path::Path,
    ) -> Result<u64, ClientError> {
        let path = query_path(
            &format!("/notes/{pid}/export"),
            &[("format".to_string(), format.to_string())],
        )?;
        self.download_to_file(&path, destination).await
    }

    /// 启动批量导出；Markdown/HTML 直接返回 ZIP，PDF 返回任务
    pub async fn export_batch(
        &self,
        notebook_pid: Option<&str>,
        note_pids: &[String],
        format: &str,
        destination: &std::path::Path,
    ) -> Result<Option<ExportTask>, ClientError> {
        let mut params = vec![("format".to_string(), format.to_string())];
        if let Some(pid) = notebook_pid {
            params.push(("notebook_pid".to_string(), pid.to_string()));
        } else {
            params.push(("note_pids".to_string(), note_pids.join(",")));
        }
        let path = query_path("/notes/export.zip", &params)?;
        if format == "pdf" {
            return self.get(&path).await.map(Some);
        }
        self.download_to_file(&path, destination)
            .await
            .map(|_| None)
    }

    /// 查询后台导出任务
    pub async fn export_task_get(&self, task_id: &str) -> Result<ExportTask, ClientError> {
        self.get(&format!("/export/tasks/{task_id}")).await
    }

    /// 下载已完成的后台导出任务
    pub async fn export_task_download(
        &self,
        task_id: &str,
        destination: &std::path::Path,
    ) -> Result<u64, ClientError> {
        self.download_to_file(&format!("/export/tasks/{task_id}/download"), destination)
            .await
    }
}
