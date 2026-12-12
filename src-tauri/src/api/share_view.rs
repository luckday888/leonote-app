// 匿名公开分享 API：独立 reqwest Client 与访客 Cookie 罐，不读取登录令牌
// 同时提供 crate 内多文件 multipart 传输，供导入命令复用登录 ApiClient 的认证与错误解包。

use std::sync::{Arc, Mutex};
use std::time::Duration;

use reqwest::{Client, Method, RequestBuilder, Response};
use serde::{de::DeserializeOwned, Deserialize, Serialize};

use super::ApiClient;
use crate::error::{ClientError, ServerErrorBody};

const SHARE_VISITOR_COOKIE: &str = "share_visitor";

/// 公开分享元信息；status 严格对应 ok / password_required / invalid 三态。
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ShareViewMeta {
    pub status: String,
    #[serde(default)]
    pub target_type: Option<String>,
    #[serde(default)]
    pub target_pid: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    pub requires_password: bool,
    #[serde(default)]
    pub permission: Option<String>,
}

/// 公开分享只读正文；服务端只返回净化后的 rendered_html，不返回可写原文和版本。
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ShareViewNoteContent {
    pub pid: String,
    #[serde(default)]
    pub title: String,
    pub content_type: String,
    #[serde(default)]
    pub rendered_html: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ShareViewTreeItem {
    pub pid: String,
    #[serde(default)]
    pub title: String,
    pub updated_at: String,
}

/// 服务端当前返回笔记本直属笔记的扁平清单，由视图组成根节点目录树。
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ShareViewNotebookTree {
    pub notebook_pid: String,
    #[serde(default)]
    pub notes: Vec<ShareViewTreeItem>,
}

/// 导图链接分享的只读内容；data 是 simple-mind-map JSON 字符串（服务端不解析）。
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ShareViewMindmapContent {
    pub pid: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub data: String,
    #[serde(default)]
    pub updated_at: String,
}

/// 导图文件夹链接分享的只读目录。
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ShareViewMindmapFolderTree {
    pub folder_pid: String,
    #[serde(default)]
    pub mindmaps: Vec<ShareViewTreeItem>,
}

/// Todo 事项链接分享的只读条目。
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ShareViewTodoItem {
    pub pid: String,
    #[serde(default)]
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
    pub updated_at: String,
}

/// Todo 文件夹链接分享的只读清单。
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ShareViewTodoFolderList {
    pub folder_pid: String,
    #[serde(default)]
    pub todos: Vec<ShareViewTodoItem>,
}

/// 匿名 Cookie 罐只接受服务端约定的 share_visitor，不保存登录或 CSRF Cookie。
#[derive(Debug, Default)]
struct AnonymousCookieJar {
    share_visitor: Option<String>,
}

/// 公开分享专用客户端。克隆只共享同一匿名访客会话，绝不与 ApiClient 共享 Cookie/令牌。
#[derive(Clone)]
pub struct ShareViewClient {
    inner: Client,
    base_url: Arc<String>,
    cookies: Arc<Mutex<AnonymousCookieJar>>,
}

impl ShareViewClient {
    pub fn new(base_url: String) -> Result<Self, ClientError> {
        let base_url = base_url.trim().trim_end_matches('/').to_string();
        let parsed = reqwest::Url::parse(&base_url)
            .map_err(|_| ClientError::Auth("服务器地址无效".to_string()))?;
        if !matches!(parsed.scheme(), "http" | "https")
            || parsed.host_str().is_none()
            || !parsed.username().is_empty()
            || parsed.password().is_some()
        {
            return Err(ClientError::Auth("服务器地址无效".to_string()));
        }
        let inner = Client::builder()
            .user_agent(crate::api::USER_AGENT)
            .timeout(Duration::from_secs(30))
            .connect_timeout(Duration::from_secs(10))
            // 分享令牌只发送到配置的服务器，不跟随重定向把路径令牌带到其他来源。
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(ClientError::Network)?;
        Ok(Self {
            inner,
            base_url: Arc::new(base_url),
            cookies: Arc::new(Mutex::new(AnonymousCookieJar::default())),
        })
    }

    pub async fn meta(&self, token: &str) -> Result<ShareViewMeta, ClientError> {
        self.get(token, "meta").await
    }

    pub async fn verify(
        &self,
        token: &str,
        password: &str,
    ) -> Result<ShareViewMeta, ClientError> {
        let request = self
            .request(Method::POST, token, "verify")?
            .header("Origin", self.base_url.as_str())
            .header("Content-Type", "application/json")
            .body(
                serde_json::to_string(&serde_json::json!({ "password": password }))
                    .map_err(|error| ClientError::Storage(error.to_string()))?,
            );
        self.send(request).await
    }

    pub async fn note_content(&self, token: &str) -> Result<ShareViewNoteContent, ClientError> {
        self.get(token, "note/content").await
    }

    pub async fn notebook_tree(
        &self,
        token: &str,
    ) -> Result<ShareViewNotebookTree, ClientError> {
        self.get(token, "notebook/tree").await
    }

    pub async fn linked_note_content(
        &self,
        token: &str,
        note_pid: &str,
    ) -> Result<ShareViewNoteContent, ClientError> {
        self.get(token, &format!("notes/{note_pid}/content")).await
    }

    /// 导图只读内容；pid 为空表示直连导图链接的链接目标，
    /// 文件夹链接时必须传该文件夹内的子导图 pid。
    pub async fn mindmap_content(
        &self,
        token: &str,
        pid: &str,
    ) -> Result<ShareViewMindmapContent, ClientError> {
        let suffix = match pid.is_empty() {
            true => "mindmap/content".to_string(),
            false => format!("mindmap/content?pid={}", encode_query(pid)),
        };
        self.get(token, &suffix).await
    }

    /// 导图文件夹链接下的只读导图目录。
    pub async fn mindmap_folder_tree(
        &self,
        token: &str,
    ) -> Result<ShareViewMindmapFolderTree, ClientError> {
        self.get(token, "mindmap-folder/tree").await
    }

    /// Todo 事项只读内容；pid 为空表示直连事项链接的链接目标。
    pub async fn todo_content(
        &self,
        token: &str,
        pid: &str,
    ) -> Result<ShareViewTodoItem, ClientError> {
        let suffix = match pid.is_empty() {
            true => "todo/content".to_string(),
            false => format!("todo/content?pid={}", encode_query(pid)),
        };
        self.get(token, &suffix).await
    }

    /// Todo 文件夹链接下的只读事项清单。
    pub async fn todo_folder_list(
        &self,
        token: &str,
    ) -> Result<ShareViewTodoFolderList, ClientError> {
        self.get(token, "todo-folder/list").await
    }

    async fn get<T: DeserializeOwned>(&self, token: &str, suffix: &str) -> Result<T, ClientError> {
        self.send(self.request(Method::GET, token, suffix)?).await
    }

    fn request(
        &self,
        method: Method,
        token: &str,
        suffix: &str,
    ) -> Result<RequestBuilder, ClientError> {
        let mut request = self.inner.request(
            method,
            format!("{}/api/v1/s/{token}/{suffix}", self.base_url.as_str()),
        );
        request = request.header("Accept", "application/json");
        let cookie = self
            .cookies
            .lock()
            .map_err(|_| ClientError::Storage("匿名分享 Cookie 罐不可用".to_string()))?
            .share_visitor
            .clone();
        if let Some(value) = cookie {
            // 值仅来自服务端 Set-Cookie；HeaderValue 校验同时拒绝 CRLF 等非法内容。
            let header = reqwest::header::HeaderValue::from_str(&format!(
                "{SHARE_VISITOR_COOKIE}={value}"
            ))
            .map_err(|_| ClientError::Auth("匿名分享访客 Cookie 无效".to_string()))?;
            request = request.header(reqwest::header::COOKIE, header);
        }
        Ok(request)
    }

    async fn send<T: DeserializeOwned>(&self, request: RequestBuilder) -> Result<T, ClientError> {
        let response = request.send().await.map_err(ClientError::Network)?;
        self.remember_visitor_cookie(&response)?;
        parse_public_json(response).await
    }

    fn remember_visitor_cookie(&self, response: &Response) -> Result<(), ClientError> {
        let mut jar = self
            .cookies
            .lock()
            .map_err(|_| ClientError::Storage("匿名分享 Cookie 罐不可用".to_string()))?;
        for value in response.headers().get_all(reqwest::header::SET_COOKIE).iter() {
            let Ok(raw) = value.to_str() else { continue };
            let Some(pair) = raw.split(';').next() else { continue };
            let Some((name, cookie_value)) = pair.split_once('=') else { continue };
            if name.trim() != SHARE_VISITOR_COOKIE {
                continue;
            }
            let expired = raw.split(';').any(|attribute| {
                let attribute = attribute.trim();
                attribute.eq_ignore_ascii_case("max-age=0")
                    || attribute.eq_ignore_ascii_case("expires=thu, 01 jan 1970 00:00:00 gmt")
            });
            jar.share_visitor = if expired || cookie_value.is_empty() {
                None
            } else {
                Some(cookie_value.to_string())
            };
        }
        Ok(())
    }
}

#[derive(Deserialize)]
struct PublicJsonWrapper<T> {
    data: T,
}

/// 查询串百分号编码：只放行 ULID 形态的字符，其余一律编码，
/// 避免 pid 被解释为查询串结构。
fn encode_query(value: &str) -> String {
    let mut encoded = String::with_capacity(value.len());
    for byte in value.as_bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' => {
                encoded.push(*byte as char);
            }
            _ => encoded.push_str(&format!("%{byte:02X}")),
        }
    }
    encoded
}
#[derive(Deserialize)]
struct PublicErrorWrapper {
    error: ServerErrorBody,
}

async fn parse_public_json<T: DeserializeOwned>(response: Response) -> Result<T, ClientError> {
    let status = response.status();
    if status.is_success() {
        let wrapper: PublicJsonWrapper<T> = response
            .json()
            .await
            .map_err(|error| ClientError::Network(error.without_url()))?;
        return Ok(wrapper.data);
    }
    match response.json::<PublicErrorWrapper>().await {
        Ok(wrapper) => {
            let error = wrapper.error;
            Err(ClientError::Server {
                code: error.code,
                message: error.message,
                fields: error.fields,
                request_id: error.request_id,
            })
        }
        Err(_) => Err(ClientError::Server {
            code: "INTERNAL".to_string(),
            message: format!("服务器返回错误（{status}）"),
            fields: None,
            request_id: None,
        }),
    }
}

/// multipart 文件块；字段名、显示文件名与正文分别传递，避免手工拼 multipart。
pub(crate) struct MultipartFile {
    pub field_name: String,
    pub file_name: String,
    pub mime: String,
    pub bytes: Vec<u8>,
}

impl ApiClient {
    /// 登录态多文件 multipart。放在 API 层以复用私有 Client、Bearer 与统一错误解包，
    /// commands 不接触访问令牌；匿名分享请求不会经过此入口。
    pub(crate) async fn post_multipart_files<T: DeserializeOwned>(
        &self,
        path: &str,
        files: Vec<MultipartFile>,
        text_fields: &[(String, String)],
    ) -> Result<T, ClientError> {
        let url = self.api_url(path).await;
        let mut form = reqwest::multipart::Form::new();
        for (key, value) in text_fields {
            form = form.text(key.clone(), value.clone());
        }
        for file in files {
            let part = reqwest::multipart::Part::bytes(file.bytes)
                .file_name(file.file_name)
                .mime_str(&file.mime)
                .map_err(|error| ClientError::Storage(format!("构造上传请求失败：{error}")))?;
            form = form.part(file.field_name, part);
        }
        let mut request = self.inner.post(&url).multipart(form);
        if let Some(bearer) = self.bearer().await {
            request = request.header("Authorization", bearer);
        }
        let response = request.send().await.map_err(ClientError::Network)?;
        self.parse_json(response).await
    }
}
