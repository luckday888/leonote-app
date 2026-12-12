// Todo 清单 API：DTO 与真实 /todos、/todo-folders 端点保持一致

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::ApiClient;
use crate::error::ClientError;

/// Todo 文件夹；服务端返回平铺邻接表，由调用方组树
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct TodoFolder {
    pub pid: String,
    #[serde(default)]
    pub parent_pid: Option<String>,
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
pub struct TodoFolderTree {
    pub folders: Vec<TodoFolder>,
}

/// Todo 事项完整视图
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Todo {
    pub pid: String,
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
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
    #[serde(default)]
    pub deleted_at: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct TodoList {
    pub todos: Vec<Todo>,
    pub has_more: bool,
    #[serde(default)]
    pub next_cursor: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct DeleteResult {
    pub deleted: bool,
}

impl ApiClient {
    /// 按状态、文件夹和不透明游标读取事项；folder_pid 空串表示未分类
    pub async fn todos_list(
        &self,
        status: &str,
        folder_pid: Option<&str>,
        cursor: Option<&str>,
        limit: u32,
    ) -> Result<TodoList, ClientError> {
        let mut url = reqwest::Url::parse("http://todos.local/todos/")
            .map_err(|error| ClientError::Storage(format!("Todo 请求地址构造失败：{error}")))?;
        {
            let mut query = url.query_pairs_mut();
            query.append_pair("status", status);
            query.append_pair("limit", &limit.to_string());
            if let Some(folder_pid) = folder_pid {
                query.append_pair("folder_pid", folder_pid);
            }
            if let Some(cursor) = cursor.filter(|value| !value.is_empty()) {
                query.append_pair("cursor", cursor);
            }
        }
        let path = match url.query() {
            Some(query) => format!("{}?{query}", url.path()),
            None => url.path().to_string(),
        };
        self.get(&path).await
    }

    pub async fn todo_create(&self, payload: &Value) -> Result<Todo, ClientError> {
        self.post("/todos/", payload).await
    }

    /// 真实服务端局部更新使用 PATCH，note/due_at 显式 null 表示清空
    pub async fn todo_update(&self, pid: &str, payload: &Value) -> Result<Todo, ClientError> {
        self.patch(&object_path("/todos", pid)?, payload).await
    }

    pub async fn todo_toggle(&self, pid: &str) -> Result<Todo, ClientError> {
        self.post(
            &format!("{}/toggle", object_path("/todos", pid)?),
            &serde_json::json!({}),
        )
        .await
    }

    pub async fn todo_delete(&self, pid: &str) -> Result<DeleteResult, ClientError> {
        self.delete(&object_path("/todos", pid)?).await
    }

    pub async fn todo_folder_tree(&self) -> Result<TodoFolderTree, ClientError> {
        self.get("/todo-folders/").await
    }

    pub async fn todo_folder_create(&self, payload: &Value) -> Result<TodoFolder, ClientError> {
        self.post("/todo-folders/", payload).await
    }

    /// 文件夹标题与排序更新同样使用 PATCH
    pub async fn todo_folder_update(
        &self,
        pid: &str,
        payload: &Value,
    ) -> Result<TodoFolder, ClientError> {
        self.patch(&object_path("/todo-folders", pid)?, payload)
            .await
    }

    pub async fn todo_folder_move(
        &self,
        pid: &str,
        parent_pid: Option<&str>,
    ) -> Result<TodoFolder, ClientError> {
        self.post(
            &format!("{}/move", object_path("/todo-folders", pid)?),
            &serde_json::json!({ "parent_pid": parent_pid.unwrap_or("") }),
        )
        .await
    }

    pub async fn todo_folder_delete(&self, pid: &str) -> Result<DeleteResult, ClientError> {
        self.delete(&object_path("/todo-folders", pid)?).await
    }
}

/// REST 写端点只接受服务端正式 ULID，避免 pid 被解释为路径
fn object_path(collection: &str, pid: &str) -> Result<String, ClientError> {
    let valid = pid.len() == 26 && pid.chars().all(|value| value.is_ascii_alphanumeric());
    if !valid {
        return Err(ClientError::Server {
            code: "VALIDATION_FAILED".to_string(),
            message: "Todo 对象标识无效".to_string(),
            fields: None,
            request_id: None,
        });
    }
    Ok(format!("{collection}/{pid}"))
}
