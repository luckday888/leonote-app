// 思维导图 API：严格对应服务端 /mindmaps、/mindmap-folders 与附件端点
// 创建、保存、删除由同步 FIFO 回放；本模块仅提供缓存补全与实时附件传输。

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{query_path, ApiClient};
use crate::error::ClientError;

/// 思维导图文件夹平铺记录，树形结构由前端按 parent_pid 组装。
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct MindmapFolder {
    pub pid: String,
    #[serde(default)]
    pub parent_pid: Option<String>,
    #[serde(default)]
    pub owner_pid: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub sort_order: i64,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
    #[serde(default)]
    pub deleted_at: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct MindmapFolderTree {
    pub folders: Vec<MindmapFolder>,
}

/// 导图列表项；服务端列表不返回 data 与 thumbnail。
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Mindmap {
    pub pid: String,
    #[serde(default)]
    pub folder_pid: Option<String>,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
}

/// 导图运行期配置；服务端实时读站点设置下发。
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct MindmapClientConfig {
    /// 导入文件前端预检上限（字节）；<=0 表示不限制。
    #[serde(default)]
    pub import_file_max_bytes: i64,
    /// 画布撤销历史栈深度；<=0 表示用库默认值。
    #[serde(default)]
    pub max_history_count: i64,
    /// 单导图 data 上限（字节）；<=0 表示不限制。
    #[serde(default)]
    pub data_max_bytes: i64,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct MindmapList {
    pub mindmaps: Vec<Mindmap>,
}

/// 导图详情；data 在 HTTP 响应中是对象，进入出站请求前再序列化为字符串。
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct MindmapDetail {
    pub pid: String,
    #[serde(default)]
    pub folder_pid: Option<String>,
    #[serde(default)]
    pub title: String,
    pub data: Value,
    /// 服务端详情不返回该字段，本地缓存读取时补充；远端反序列化缺省为空。
    #[serde(default)]
    pub thumbnail: String,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct DeleteResult {
    pub deleted: bool,
}

/// 附件上传响应与服务端字段完全一致，url 保留服务端返回值。
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct MindmapAttachment {
    pub pid: String,
    pub name: String,
    pub size: i64,
    pub mime: String,
    pub url: String,
}

impl ApiClient {
    /// 查询导图列表；Some("") 表示仅未分类，None 表示不过滤。
    pub async fn mindmaps_list(
        &self,
        folder_pid: Option<&str>,
    ) -> Result<MindmapList, ClientError> {
        let path = match folder_pid {
            Some(pid) => query_path(
                "/mindmaps/",
                &[("folder_pid".to_string(), pid.to_string())],
            )?,
            None => "/mindmaps/".to_string(),
        };
        self.get(&path).await
    }

    /// 按需获取导图完整 data，用于本地缓存缺失时补全。
    pub async fn mindmap_get(&self, pid: &str) -> Result<MindmapDetail, ClientError> {
        self.get(&format!("/mindmaps/{pid}")).await
    }

    /// 导图运行期配置（导入上限、撤销栈深度、data 上限）；实时读站点设置。
    pub async fn mindmap_client_config(&self) -> Result<MindmapClientConfig, ClientError> {
        self.get("/mindmaps/client-config").await
    }

    /// 获取文件夹平铺列表，供同步对账或调用方主动刷新。
    pub async fn mindmap_folder_tree(&self) -> Result<MindmapFolderTree, ClientError> {
        self.get("/mindmap-folders/").await
    }

    /// 真实 multipart 上传，附件没有同步事件，不写入 outbound FIFO。
    pub async fn mindmap_attachment_upload(
        &self,
        file_name: &str,
        bytes: Vec<u8>,
        mime: &str,
    ) -> Result<MindmapAttachment, ClientError> {
        self.upload_multipart(
            "/mindmap-attachments/",
            "file",
            file_name,
            bytes,
            mime,
            &[],
        )
        .await
    }

    /// 按属主权限流式下载附件到用户选择的位置。
    pub async fn mindmap_attachment_download(
        &self,
        pid: &str,
        destination: &std::path::Path,
    ) -> Result<u64, ClientError> {
        self.download_to_file(&format!("/mindmap-attachments/{pid}"), destination)
            .await
    }

    /// 复制导图文件夹子树；target_pid 为空表示复制到顶级。
    /// 服务端生成新 PID 并返回副本根节点，不改写源文件夹。
    pub async fn mindmap_folder_copy(
        &self,
        pid: &str,
        target_pid: Option<&str>,
    ) -> Result<MindmapFolder, ClientError> {
        self.post(
            &format!("/mindmap-folders/{pid}/copy"),
            &serde_json::json!({ "target_pid": target_pid.unwrap_or("") }),
        )
        .await
    }
}
