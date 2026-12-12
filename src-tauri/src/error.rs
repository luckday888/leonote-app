// 错误定义与 IPC 边界统一错误序列化
// 客户端错误分三类：透传服务端错误码 / 本地错误 / 网络错误，均在 IPC 边界统一为
// { code, message, fields?, retry_after? } 结构返回给前端

use serde::{Deserialize, Serialize};
use thiserror::Error;

/// 服务端统一错误体（对应 ASD 1.4 统一错误格式）
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ServerErrorBody {
    pub code: String,
    pub message: String,
    #[serde(default)]
    pub fields: Option<serde_json::Value>,
    #[serde(default)]
    pub request_id: Option<String>,
}

/// 客户端本地错误码（区别于服务端错误码枚举，前缀 NETWORK_ 等）
pub mod local_codes {
    /// 未配置服务器地址
    pub const SERVER_NOT_CONFIGURED: &str = "SERVER_NOT_CONFIGURED";
    /// 网络不可达 / DNS 解析失败 / 连接超时
    pub const NETWORK_OFFLINE: &str = "NETWORK_OFFLINE";
    /// 本地存储（SQLite / 配置 / 钥匙串）读写失败
    pub const STORAGE: &str = "STORAGE";
    /// 认证态异常（如刷新令牌失效）
    pub const AUTH: &str = "AUTH";
    /// 本地冲突（与 409 语义一致，但由客户端本地判定产生）
    pub const CONFLICT: &str = "CONFLICT";
    /// 尚未实现的能力（占位，与 501 对应）
    pub const NOT_IMPLEMENTED: &str = "NOT_IMPLEMENTED";
    /// 未分类的内部错误
    pub const INTERNAL: &str = "INTERNAL";
}

/// 客户端统一错误类型
#[derive(Debug, Error)]
pub enum ClientError {
    /// 服务端返回的错误（透传错误码与文案）
    #[error("{code}: {message}")]
    Server {
        code: String,
        message: String,
        fields: Option<serde_json::Value>,
        #[allow(dead_code)]
        request_id: Option<String>,
    },

    /// 网络层错误（DNS/超时/断网）
    #[error("网络不可达")]
    Network(#[source] reqwest::Error),

    /// 服务器地址未配置
    #[error("服务器地址未配置")]
    ServerNotConfigured,

    /// 本地存储错误
    #[error("本地存储错误")]
    Storage(String),

    /// 认证错误
    #[error("认证失败")]
    Auth(String),
}

/// 序列化给前端的错误对象（IPC 边界）
#[derive(Debug, Serialize)]
pub struct SerializableError {
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fields: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retry_after: Option<u64>,
}

impl ClientError {
    /// 将客户端错误规范化为可跨 IPC 序列化的结构
    pub fn to_serializable(&self) -> SerializableError {
        match self {
            ClientError::Server {
                code,
                message,
                fields,
                ..
            } => {
                let retry_after = fields
                    .as_ref()
                    .and_then(|value| value.get("retry_after"))
                    .and_then(|value| {
                        value
                            .as_u64()
                            .or_else(|| value.as_str()?.parse::<u64>().ok())
                    });
                SerializableError {
                    code: code.clone(),
                    message: message.clone(),
                    fields: fields.clone(),
                    retry_after,
                }
            },
            ClientError::Network(_) => SerializableError {
                code: local_codes::NETWORK_OFFLINE.to_string(),
                message: "网络不可达，请检查网络连接或服务器地址".to_string(),
                fields: None,
                retry_after: None,
            },
            ClientError::ServerNotConfigured => SerializableError {
                code: local_codes::SERVER_NOT_CONFIGURED.to_string(),
                message: "服务器地址未配置".to_string(),
                fields: None,
                retry_after: None,
            },
            ClientError::Storage(msg) => SerializableError {
                code: local_codes::STORAGE.to_string(),
                message: format!("本地存储错误：{msg}"),
                fields: None,
                retry_after: None,
            },
            ClientError::Auth(msg) => SerializableError {
                code: local_codes::AUTH.to_string(),
                message: format!("认证失败：{msg}"),
                fields: None,
                retry_after: None,
            },
        }
    }
}

/// 便捷构造：带错误码的序列化错误（用于 commands 层手写的本地校验错误）
impl SerializableError {
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            fields: None,
            retry_after: None,
        }
    }
}

/// 从 reqwest 网络错误转客户端错误
impl From<reqwest::Error> for ClientError {
    fn from(err: reqwest::Error) -> Self {
        ClientError::Network(err)
    }
}

/// 从 rusqlite 错误转客户端本地存储错误
impl From<rusqlite::Error> for ClientError {
    fn from(err: rusqlite::Error) -> Self {
        ClientError::Storage(err.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn server_error_maps_code_and_message() {
        let err = ClientError::Server {
            code: "CONFLICT_VERSION".to_string(),
            message: "内容已被其他设备修改".to_string(),
            fields: None,
            request_id: None,
        };
        let ser = err.to_serializable();
        assert_eq!(ser.code, "CONFLICT_VERSION");
        assert_eq!(ser.message, "内容已被其他设备修改");
        assert!(ser.fields.is_none());
        assert!(ser.retry_after.is_none());
    }

    #[test]
    fn rate_limit_maps_retry_after_from_fields() {
        let err = ClientError::Server {
            code: "RATE_LIMITED".to_string(),
            message: "请求过于频繁".to_string(),
            fields: Some(serde_json::json!({ "retry_after": 30 })),
            request_id: None,
        };
        assert_eq!(err.to_serializable().retry_after, Some(30));
    }

    #[test]
    fn server_not_configured_maps_local_code() {
        let err = ClientError::ServerNotConfigured;
        let ser = err.to_serializable();
        assert_eq!(ser.code, local_codes::SERVER_NOT_CONFIGURED);
    }

    #[test]
    fn storage_error_embeds_detail() {
        let err = ClientError::Storage("磁盘写入失败".to_string());
        let ser = err.to_serializable();
        assert_eq!(ser.code, local_codes::STORAGE);
        assert!(ser.message.contains("磁盘写入失败"));
    }
}
