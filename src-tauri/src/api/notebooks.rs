// 笔记本与收到的共享笔记本 API：适配服务端平铺邻接表和分享视图

use serde::{Deserialize, Serialize};

use super::ApiClient;
use crate::error::ClientError;

/// 笔记本对外视图，与服务端 NotebookView 对齐
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Notebook {
    pub pid: String,
    pub title: String,
    #[serde(default)]
    pub parent_pid: Option<String>,
    #[serde(default)]
    pub sort_order: i64,
    #[serde(default)]
    pub note_count: i64,
    #[serde(default)]
    pub owner_pid: String,
    #[serde(default = "default_shared_role")]
    pub shared_role: String,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
    #[serde(default)]
    pub deleted_at: Option<String>,
}

fn default_shared_role() -> String {
    "none".to_string()
}

/// 工作台笔记本树数据
#[derive(Debug, Clone, Serialize)]
pub struct NotebookTree {
    pub notebooks: Vec<Notebook>,
}

#[derive(Debug, Deserialize)]
struct NotebookListData {
    notebooks: Vec<Notebook>,
}

#[derive(Debug, Deserialize)]
struct ReceivedShareListData {
    shares: Vec<ReceivedShare>,
}

#[derive(Debug, Deserialize)]
struct ReceivedShare {
    target_type: String,
    target_pid: String,
    target_title: String,
    permission: String,
    #[serde(default)]
    created_at: String,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct DeleteResult {
    pub deleted: bool,
}

impl ApiClient {
    /// 读取本人笔记本并合并共享给我的笔记本，供工作台统一建树
    pub async fn notebook_tree(&self) -> Result<NotebookTree, ClientError> {
        let mut own = self.get::<NotebookListData>("/notebooks").await?.notebooks;
        let received = self
            .get::<ReceivedShareListData>("/shares/received")
            .await?
            .shares;

        // 服务端笔记本列表只含本人数据；共享条目从收到的分享补齐并保留真实权限。
        own.extend(received.into_iter().filter_map(|share| {
            if share.target_type != "notebook" {
                return None;
            }
            Some(Notebook {
                pid: share.target_pid,
                title: share.target_title,
                parent_pid: None,
                sort_order: 0,
                note_count: 0,
                owner_pid: String::new(),
                shared_role: share.permission,
                created_at: share.created_at.clone(),
                updated_at: share.created_at,
                deleted_at: None,
            })
        }));
        Ok(NotebookTree { notebooks: own })
    }

    /// 新建笔记本，空父级表示顶级笔记本
    pub async fn notebook_create(
        &self,
        title: &str,
        parent_pid: Option<&str>,
    ) -> Result<Notebook, ClientError> {
        self.post(
            "/notebooks",
            &serde_json::json!({ "title": title, "parent_pid": parent_pid }),
        )
        .await
    }

    /// 改名仅提交标题字段，避免无意修改层级和排序
    pub async fn notebook_rename(&self, pid: &str, title: &str) -> Result<Notebook, ClientError> {
        self.put(
            &format!("/notebooks/{pid}"),
            &serde_json::json!({ "title": title }),
        )
        .await
    }

    /// 移动笔记本；null 父级由服务端解释为移动到顶级
    pub async fn notebook_move(
        &self,
        pid: &str,
        parent_pid: Option<&str>,
    ) -> Result<Notebook, ClientError> {
        self.post(
            &format!("/notebooks/{pid}/move"),
            &serde_json::json!({ "parent_pid": parent_pid }),
        )
        .await
    }

    /// 软删除笔记本；move_to 存在时由服务端事务先迁移直接内容。
    pub async fn notebook_delete(
        &self,
        pid: &str,
        move_to: Option<&str>,
    ) -> Result<DeleteResult, ClientError> {
        let path = match move_to.filter(|target| !target.is_empty()) {
            Some(target) => format!("/notebooks/{pid}?move_to={target}"),
            None => format!("/notebooks/{pid}"),
        };
        self.delete(&path).await
    }

    /// 复制笔记本子树；target_pid 为空表示复制到顶级。
    /// 服务端生成新 PID 并返回副本根节点，不改写源笔记本。
    pub async fn notebook_copy(
        &self,
        pid: &str,
        target_pid: Option<&str>,
    ) -> Result<Notebook, ClientError> {
        self.post(
            &format!("/notebooks/{pid}/copy"),
            &serde_json::json!({ "target_pid": target_pid.unwrap_or("") }),
        )
        .await
    }
}
