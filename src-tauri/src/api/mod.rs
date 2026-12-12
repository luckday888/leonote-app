// API 客户端：reqwest 封装，唯一网络出口
// 职责：base_url 拼接、Bearer 注入、401 刷新、429 退避、错误解包、multipart、流式下载
// 依赖方向：api 依赖 db/config/auth，不直接操作窗口
//
// 令牌注入：本模块持有共享的令牌槽（AccessTokenSlot），由 auth 模块在登录/刷新时写入；
// api 不负责令牌的获取与刷新决策，只负责"带上当前令牌 + 把 401 交给 auth 判定是否刷新"。

use std::sync::Arc;
use std::time::Duration;

use reqwest::{Client, Method, Response};
use tokio::sync::RwLock;

use crate::error::{ClientError, ServerErrorBody};

pub mod account;
pub mod admin;
pub mod export;
pub mod history;
pub mod mindmaps;
pub mod notebooks;
pub mod notes;
pub mod preferences;
pub mod search;
pub mod shares;
pub mod share_view;
pub mod tags;
pub mod todos;
pub mod trash;

/// 401 刷新钩子：命中 401 时由 api 层调用，成功后返回新的 access token；
/// 返回 None 表示刷新失败（会话已失效，调用方应中止请求并返回 401）。
/// 由 auth 模块注入，避免 api 反向依赖 auth 造成循环。
pub type RefreshHook = Arc<
    dyn Fn() -> std::pin::Pin<Box<dyn std::future::Future<Output = Option<String>> + Send>>
        + Send
        + Sync,
>;

/// 认证令牌槽：由 auth 模块维护，api 模块只读
/// 使用 RwLock 保证并发请求都能拿到最新令牌；None 表示未登录
#[derive(Debug, Default)]
pub struct TokenSlot {
    access: RwLock<Option<String>>,
}

impl TokenSlot {
    /// 写入 access token（登录/刷新成功后调用）
    pub async fn set(&self, token: String) {
        *self.access.write().await = Some(token);
    }

    /// 清空令牌（登出/刷新失败时调用）
    pub async fn clear(&self) {
        *self.access.write().await = None;
    }

    /// 读取当前令牌（无则 None）
    pub async fn get(&self) -> Option<String> {
        self.access.read().await.clone()
    }
}

/// API 客户端：持有 reqwest 客户端、服务器基地址与令牌槽
#[derive(Clone)]
pub struct ApiClient {
    inner: Client,
    /// 服务器基地址（首启配置后更新，故用 RwLock）
    base_url: Arc<RwLock<String>>,
    tokens: Arc<TokenSlot>,
    /// 401 刷新钩子（由 auth 模块注入；None 表示未接入刷新，401 直接失败）
    refresh_hook: Arc<RwLock<Option<RefreshHook>>>,
}

impl ApiClient {
    /// 构造 API 客户端；base_url 应为已去除末尾斜杠的服务器地址（如 https://notes.example.com）
    pub fn new(base_url: String, tokens: Arc<TokenSlot>) -> Self {
        let inner = Client::builder()
            .user_agent(crate::api::USER_AGENT)
            .timeout(Duration::from_secs(30))
            .connect_timeout(Duration::from_secs(10))
            .build()
            .expect("reqwest 客户端构建失败");
        Self {
            inner,
            base_url: Arc::new(RwLock::new(base_url.trim_end_matches('/').to_string())),
            tokens,
            refresh_hook: Arc::new(RwLock::new(None)),
        }
    }

    /// 注入 401 刷新钩子（auth 模块在初始化时调用，同步；初始化阶段无并发）
    pub fn set_refresh_hook(&self, hook: RefreshHook) {
        *self
            .refresh_hook
            .try_write()
            .expect("刷新钩子在初始化阶段写入，无并发竞争") = Some(hook);
    }

    /// 更新服务器基地址（首启向导配置服务器后调用）
    pub async fn set_base_url(&self, base_url: &str) {
        *self.base_url.write().await = base_url.trim_end_matches('/').to_string();
    }

    /// 当前服务器基地址
    pub async fn base_url(&self) -> String {
        self.base_url.read().await.clone()
    }

    /// 拼接完整 API URL：base + /api/v1 + 路径
    async fn api_url(&self, path: &str) -> String {
        format!("{}/api/v1{}", self.base_url.read().await, path)
    }

    /// 后台同步仅在已有会话时运行，避免未登录请求形成重试风暴
    pub async fn has_access_token(&self) -> bool {
        self.tokens.get().await.is_some()
    }

    /// 获取当前 access token（未登录为 None）
    async fn bearer(&self) -> Option<String> {
        let token = self.tokens.get().await;
        token.map(|t| format!("Bearer {t}"))
    }

    /// 执行 GET 请求并解包 JSON 响应
    pub async fn get<T>(&self, path: &str) -> Result<T, ClientError>
    where
        T: serde::de::DeserializeOwned,
    {
        let resp = self.request(Method::GET, path, None).await?;
        Ok(self.parse_json_envelope(resp).await?.data)
    }

    /// 执行带 JSON 请求体的 POST 请求并解包响应
    pub async fn post<T, B>(&self, path: &str, body: &B) -> Result<T, ClientError>
    where
        T: serde::de::DeserializeOwned,
        B: serde::Serialize,
    {
        let resp = self
            .request(
                Method::POST,
                path,
                Some(
                    serde_json::to_string(body)
                        .map_err(|e| ClientError::Storage(format!("序列化请求体失败：{e}")))?,
                ),
            )
            .await?;
        self.parse_json(resp).await
    }

    /// 执行带 JSON 请求体的 PUT 请求并解包响应
    pub async fn put<T, B>(&self, path: &str, body: &B) -> Result<T, ClientError>
    where
        T: serde::de::DeserializeOwned,
        B: serde::Serialize,
    {
        let resp = self
            .request(
                Method::PUT,
                path,
                Some(
                    serde_json::to_string(body)
                        .map_err(|e| ClientError::Storage(format!("序列化请求体失败：{e}")))?,
                ),
            )
            .await?;
        self.parse_json(resp).await
    }

    /// 执行带 JSON 请求体的 PATCH 请求并解包响应
    pub async fn patch<T, B>(&self, path: &str, body: &B) -> Result<T, ClientError>
    where
        T: serde::de::DeserializeOwned,
        B: serde::Serialize,
    {
        let resp = self
            .request(
                Method::PATCH,
                path,
                Some(
                    serde_json::to_string(body)
                        .map_err(|e| ClientError::Storage(format!("序列化请求体失败：{e}")))?,
                ),
            )
            .await?;
        self.parse_json(resp).await
    }

    /// 执行 DELETE 请求（无请求体）
    pub async fn delete<T>(&self, path: &str) -> Result<T, ClientError>
    where
        T: serde::de::DeserializeOwned,
    {
        let resp = self.request(Method::DELETE, path, None).await?;
        self.parse_json(resp).await
    }

    /// 执行带 JSON 请求体的 DELETE，用于账号注销等需要密码确认的端点
    pub async fn delete_with_body<T, B>(&self, path: &str, body: &B) -> Result<T, ClientError>
    where
        T: serde::de::DeserializeOwned,
        B: serde::Serialize,
    {
        let resp = self
            .request(
                Method::DELETE,
                path,
                Some(
                    serde_json::to_string(body)
                        .map_err(|e| ClientError::Storage(format!("序列化请求体失败：{e}")))?,
                ),
            )
            .await?;
        self.parse_json(resp).await
    }

    // -----------------------------------------------------------------------
    // 公开端点：登录前调用，不携带 Authorization 头
    // -----------------------------------------------------------------------

    /// 公开 POST：不带 Bearer，用于登录/注册/找回密码等未认证端点
    pub async fn post_public<T, B>(&self, path: &str, body: &B) -> Result<T, ClientError>
    where
        T: serde::de::DeserializeOwned,
        B: serde::Serialize,
    {
        let resp = self
            .request_public(
                Method::POST,
                path,
                Some(
                    serde_json::to_string(body)
                        .map_err(|e| ClientError::Storage(format!("序列化请求体失败：{e}")))?,
                ),
            )
            .await?;
        self.parse_json(resp).await
    }

    /// 公开 GET：不带 Bearer，用于验证码图片等未认证端点
    pub async fn get_public_bytes(&self, path: &str) -> Result<Vec<u8>, ClientError> {
        Ok(self.get_public_bytes_with_headers(path).await?.0)
    }

    /// 公开 GET 并同时取回响应头（验证码接口需从响应头取 captcha_id）
    pub async fn get_public_bytes_with_headers(
        &self,
        path: &str,
    ) -> Result<(Vec<u8>, reqwest::header::HeaderMap), ClientError> {
        let url = self.api_url(path).await;
        let resp = self
            .inner
            .get(&url)
            .header("Accept", "image/*,application/json")
            .send()
            .await
            .map_err(ClientError::Network)?;
        let status = resp.status();
        if !status.is_success() {
            return Err(ClientError::Server {
                code: "INTERNAL".to_string(),
                message: format!("服务器返回错误（{status}）"),
                fields: None,
                request_id: None,
            });
        }
        let headers = resp.headers().clone();
        let bytes = resp
            .bytes()
            .await
            .map(|b| b.to_vec())
            .map_err(ClientError::Network)?;
        Ok((bytes, headers))
    }

    /// 鉴权 GET 并返回原始字节与响应头，供文件缓存使用
    pub async fn get_bytes_with_headers(
        &self,
        path: &str,
    ) -> Result<(Vec<u8>, reqwest::header::HeaderMap), ClientError> {
        let resp = self.request(Method::GET, path, None).await?;
        if !resp.status().is_success() {
            return match self.parse_json::<serde_json::Value>(resp).await {
                Err(err) => Err(err),
                Ok(_) => Err(ClientError::Server {
                    code: "INTERNAL".to_string(),
                    message: "文件响应格式无效".to_string(),
                    fields: None,
                    request_id: None,
                }),
            };
        }
        let headers = resp.headers().clone();
        let bytes = resp
            .bytes()
            .await
            .map(|body| body.to_vec())
            .map_err(ClientError::Network)?;
        Ok((bytes, headers))
    }

    /// 健康检查：/readyz（不在 /api/v1 前缀下）
    pub async fn readyz(&self) -> Result<(), ClientError> {
        let url = format!("{}/readyz", self.base_url.read().await);
        let resp = self
            .inner
            .get(&url)
            .send()
            .await
            .map_err(ClientError::Network)?;
        if resp.status().is_success() {
            Ok(())
        } else {
            Err(ClientError::Server {
                code: "INTERNAL".to_string(),
                message: "服务器尚未就绪".to_string(),
                fields: None,
                request_id: None,
            })
        }
    }

    /// 执行公开原始请求（不注入 Bearer）
    async fn request_public(
        &self,
        method: Method,
        path: &str,
        body: Option<String>,
    ) -> Result<Response, ClientError> {
        let url = self.api_url(path).await;
        let origin = self.base_url().await;
        let mut req = self
            .inner
            .request(method, &url)
            .header("Accept", "application/json")
            // 服务端公开写端点仍执行同源校验；原生客户端显式声明配置的服务器来源。
            .header("Origin", origin);
        if let Some(b) = body {
            req = req.header("Content-Type", "application/json");
            req = req.body(b);
        }
        let resp = req.send().await.map_err(ClientError::Network)?;
        Ok(resp)
    }

    /// 执行原始请求：注入 Bearer、命中 401 时触发刷新钩子并重试一次、429 退避交给 parse_json
    /// 401 自动刷新：首次收到 401 且已注入刷新钩子时，调用钩子取新 access token 后重试一次；
    /// 刷新失败或重试仍 401 则直接返回 401 响应，由上层判定会话失效。
    async fn request(
        &self,
        method: Method,
        path: &str,
        body: Option<String>,
    ) -> Result<Response, ClientError> {
        let url = self.api_url(path).await;
        let mut req = self
            .inner
            .request(method.clone(), &url)
            .header("Accept", "application/json");

        if let Some(bearer) = self.bearer().await {
            req = req.header("Authorization", bearer);
        }

        if let Some(b) = body.as_ref() {
            req = req.header("Content-Type", "application/json");
            req = req.body(b.clone());
        }

        let resp = req.send().await.map_err(ClientError::Network)?;

        // 非 401 或未接入刷新钩子：直接返回
        if resp.status() != reqwest::StatusCode::UNAUTHORIZED {
            return Ok(resp);
        }
        let hook = self.refresh_hook.read().await.clone();
        let Some(hook) = hook else {
            return Ok(resp);
        };

        // 触发刷新（单飞在钩子内部保证），得新 token 后重建请求重试一次
        let Some(new_access) = hook().await else {
            return Ok(resp);
        };
        self.tokens.set(new_access).await;

        let mut retry = self
            .inner
            .request(method, &url)
            .header("Accept", "application/json");
        if let Some(bearer) = self.bearer().await {
            retry = retry.header("Authorization", bearer);
        }
        if let Some(b) = body {
            retry = retry.header("Content-Type", "application/json");
            retry = retry.body(b);
        }
        let resp = retry.send().await.map_err(ClientError::Network)?;
        Ok(resp)
    }

    /// 解包 JSON 响应并仅返回 data
    async fn parse_json<T>(&self, resp: Response) -> Result<T, ClientError>
    where
        T: serde::de::DeserializeOwned,
    {
        Ok(self.parse_json_envelope(resp).await?.data)
    }

    /// 解包 JSON 响应：2xx 保留完整包络；否则按统一错误格式转 ClientError::Server
    /// 429 时读取 Retry-After 写入错误（供同步引擎退避）
    async fn parse_json_envelope<T>(&self, resp: Response) -> Result<JsonWrapper<T>, ClientError>
    where
        T: serde::de::DeserializeOwned,
    {
        let status = resp.status();
        let retry_after = parse_retry_after(&resp);

        if status.is_success() {
            let wrapper: JsonWrapper<T> = resp
                .json()
                .await
                .map_err(|e| ClientError::Network(e.without_url()))?;
            return Ok(wrapper);
        }

        // 非 2xx：解析统一错误包络 {"error": { code, message, ... }}
        let body: Result<ErrorWrapper, _> = resp.json().await;
        match body {
            Ok(wrapper) => {
                let err = wrapper.error;
                let mut ce = ClientError::Server {
                    code: err.code,
                    message: err.message,
                    fields: err.fields,
                    request_id: err.request_id,
                };
                // 附加 Retry-After 到 Server 错误（供 429 处理）
                if let (Some(ra), ClientError::Server { ref mut fields, .. }) =
                    (retry_after, &mut ce)
                {
                    if fields.is_none() {
                        *fields = Some(serde_json::json!({ "retry_after": ra }));
                    }
                }
                Err(ce)
            }
            Err(_) => {
                // 响应体不是标准错误格式（如 502 网关 HTML）
                Err(ClientError::Server {
                    code: "INTERNAL".to_string(),
                    message: format!("服务器返回错误（{status}）"),
                    fields: None,
                    request_id: None,
                })
            }
        }
    }

    // -----------------------------------------------------------------------
    // 文件上传与下载
    // -----------------------------------------------------------------------

    /// multipart 上传：字段名固定为 file，附带 note_pid 等文本字段
    pub async fn upload_multipart<T>(
        &self,
        path: &str,
        file_field: &str,
        file_name: &str,
        file_bytes: Vec<u8>,
        mime: &str,
        extra_fields: &[(String, String)],
    ) -> Result<T, ClientError>
    where
        T: serde::de::DeserializeOwned,
    {
        let url = self.api_url(path).await;
        let part = reqwest::multipart::Part::bytes(file_bytes)
            .file_name(file_name.to_string())
            .mime_str(mime)
            .map_err(|e| ClientError::Storage(format!("构造上传请求失败：{e}")))?;
        let mut form = reqwest::multipart::Form::new().part(file_field.to_string(), part);
        for (k, v) in extra_fields {
            form = form.text(k.clone(), v.clone());
        }

        let mut req = self.inner.post(&url).multipart(form);
        if let Some(bearer) = self.bearer().await {
            req = req.header("Authorization", bearer);
        }
        let resp = req.send().await.map_err(ClientError::Network)?;
        self.parse_json(resp).await
    }

    /// 流式下载：把响应体写入指定路径（导出 zip 等大文件）
    /// 返回写入的字节数；文件名由调用方从 Content-Disposition 解析
    pub async fn download_to_file(
        &self,
        path: &str,
        dest: &std::path::Path,
    ) -> Result<u64, ClientError> {
        let url = self.api_url(path).await;
        let mut req = self.inner.get(&url);
        if let Some(bearer) = self.bearer().await {
            req = req.header("Authorization", bearer);
        }
        let resp = req.send().await.map_err(ClientError::Network)?;
        let status = resp.status();
        if !status.is_success() {
            return Err(ClientError::Server {
                code: "INTERNAL".to_string(),
                message: format!("下载失败（{status}）"),
                fields: None,
                request_id: None,
            });
        }

        // 先写临时文件，成功后改名，避免半截文件被当成完整产物
        let tmp = dest.with_extension("part");
        if let Some(parent) = tmp.parent() {
            std::fs::create_dir_all(parent).map_err(|e| ClientError::Storage(e.to_string()))?;
        }
        let mut file =
            std::fs::File::create(&tmp).map_err(|e| ClientError::Storage(e.to_string()))?;
        let mut total: u64 = 0;
        let mut stream = resp.bytes_stream();
        use futures_util::StreamExt;
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(ClientError::Network)?;
            use std::io::Write;
            file.write_all(&chunk)
                .map_err(|e| ClientError::Storage(e.to_string()))?;
            total += chunk.len() as u64;
        }
        drop(file);
        std::fs::rename(&tmp, dest).map_err(|e| ClientError::Storage(e.to_string()))?;
        Ok(total)
    }
}

/// 统一响应包装：`{ "data": ... }`，仅用于成功分支解包
#[derive(serde::Deserialize)]
pub(crate) struct JsonWrapper<T> {
    pub data: T,
}

/// 服务端统一错误包络，错误字段位于 error 对象内
#[derive(serde::Deserialize)]
struct ErrorWrapper {
    error: ServerErrorBody,
}

/// 解析响应头 Retry-After（秒），用于 429 退避
fn parse_retry_after(resp: &Response) -> Option<u64> {
    resp.headers()
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok())
}

/// 客户端 User-Agent：请求特征需与常规浏览器客户端一致，避免被前置网关按空 UA 拒绝
pub const USER_AGENT: &str = concat!("Leonote/", env!("CARGO_PKG_VERSION"));

/// 服务器基地址缓存键（存于 meta 表）
pub const SERVER_URL_META_KEY: &str = "server_base_url";

/// 将查询参数安全编码到 API 相对路径，游标等不透明值不得手工拼接。
pub(crate) fn query_path(path: &str, params: &[(String, String)]) -> Result<String, ClientError> {
    let mut url = reqwest::Url::parse("http://query.local")
        .map_err(|e| ClientError::Auth(format!("请求地址构造失败：{e}")))?;
    url.set_path(path);
    url.query_pairs_mut()
        .extend_pairs(params.iter().map(|(k, v)| (k.as_str(), v.as_str())));
    Ok(match url.query() {
        Some(query) => format!("{}?{query}", url.path()),
        None => url.path().to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn api_url_joins_base_and_path() {
        let client = ApiClient::new(
            "https://notes.example.com/".to_string(),
            Arc::new(TokenSlot::default()),
        );
        assert_eq!(
            client.api_url("/auth/login").await,
            "https://notes.example.com/api/v1/auth/login"
        );
    }

    #[tokio::test]
    async fn set_base_url_updates_target() {
        let client = ApiClient::new(
            "https://old.example.com".to_string(),
            Arc::new(TokenSlot::default()),
        );
        client.set_base_url("https://new.example.com/").await;
        assert_eq!(
            client.api_url("/auth/login").await,
            "https://new.example.com/api/v1/auth/login"
        );
    }

    #[test]
    fn error_envelope_preserves_server_code() {
        let wrapper: ErrorWrapper = serde_json::from_str(
            r#"{"error":{"code":"FORBIDDEN","message":"CSRF 校验失败","request_id":"01H"}}"#,
        )
        .unwrap();
        assert_eq!(wrapper.error.code, "FORBIDDEN");
        assert_eq!(wrapper.error.message, "CSRF 校验失败");
    }

    #[test]
    fn query_path_encodes_opaque_cursor() {
        let path =
            query_path("/notes", &[("cursor".to_string(), "a+b/中文=".to_string())]).unwrap();
        assert_eq!(path, "/notes?cursor=a%2Bb%2F%E4%B8%AD%E6%96%87%3D");
    }
}
