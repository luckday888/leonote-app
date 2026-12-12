// 集成测试：面向真实后端验证客户端 API 层的新增端点。
//
// 这些用例需要可用的后端服务，默认跳过；用下面命令显式运行：
//   LEONOTE_TEST_BASE_URL=http://127.0.0.1:8080 \
//   LEONOTE_TEST_EMAIL=admin LEONOTE_TEST_PASSWORD=123456 \
//   cargo test --test api_integration -- --ignored --test-threads=1
//
// 环境变量缺省时用 LEONOTE_TEST_BASE_URL 的默认值，其余缺省则跳过用例，
// 保证 `cargo test` 在没有后端的环境里依然全绿。

use std::sync::Arc;

use leonote_lib::api::notebooks::{Notebook, NotebookTree};
use leonote_lib::api::{ApiClient, TokenSlot};
use serde::Deserialize;

/// 服务端登录响应（只取测试需要的字段）。
#[derive(Debug, Deserialize)]
struct AuthResponse {
    access_token: String,
}

/// 笔记本列表响应。
#[derive(Debug, Deserialize)]
struct NotebookListData {
    notebooks: Vec<Notebook>,
}

/// 取得测试用 API 客户端；缺少配置时返回 None 表示跳过。
async fn test_client() -> Option<ApiClient> {
    let base_url = std::env::var("LEONOTE_TEST_BASE_URL")
        .unwrap_or_else(|_| "http://127.0.0.1:8080".to_string());
    let email = std::env::var("LEONOTE_TEST_EMAIL").ok()?;
    let password = std::env::var("LEONOTE_TEST_PASSWORD").ok()?;

    let tokens = Arc::new(TokenSlot::default());
    let client = ApiClient::new(base_url, tokens.clone());

    let resp: AuthResponse = client
        .post_public(
            "/auth/login",
            &serde_json::json!({ "email": email, "password": password }),
        )
        .await
        .expect("登录测试后端失败（检查 LEONOTE_TEST_* 环境变量与后端可用性）");
    tokens.set(resp.access_token).await;
    Some(client)
}

/// 找出一个「至少含一篇笔记」的笔记本；没有则跳过该断言。
async fn notebook_with_notes(client: &ApiClient) -> Option<Notebook> {
    let list: NotebookListData = client
        .get("/notebooks")
        .await
        .expect("读取笔记本列表失败");
    list.notebooks
        .into_iter()
        .find(|notebook| notebook.note_count > 0)
}

/// 复制含笔记的笔记本：副本应有新的对外 ID，笔记数与源一致。
#[tokio::test]
#[ignore = "需要真实后端服务"]
async fn copy_notebook_with_notes_creates_full_copy() {
    let Some(client) = test_client().await else {
        eprintln!("跳过：缺少 LEONOTE_TEST_EMAIL / LEONOTE_TEST_PASSWORD");
        return;
    };
    let Some(source) = notebook_with_notes(&client).await else {
        eprintln!("跳过：后端没有含笔记的笔记本");
        return;
    };

    let copied = client
        .notebook_copy(&source.pid, None)
        .await
        .expect("复制含笔记的笔记本失败");

    assert_ne!(copied.pid, source.pid, "副本应有新的对外 ID");
    assert_eq!(
        copied.note_count, source.note_count,
        "副本笔记数应与源一致"
    );
    assert_eq!(copied.title, source.title, "副本标题应与源一致");

    // 副本必须出现在列表中，且源仍在（复制不改写源）。
    let list: NotebookListData = client.get("/notebooks").await.expect("读取笔记本列表失败");
    assert!(
        list.notebooks.iter().any(|item| item.pid == copied.pid),
        "副本应出现在笔记本列表中"
    );
    assert!(
        list.notebooks.iter().any(|item| item.pid == source.pid),
        "源笔记本应保持不变"
    );
}

/// 复制到指定目标笔记本：副本父级应是目标。
#[tokio::test]
#[ignore = "需要真实后端服务"]
async fn copy_notebook_into_target_sets_parent() {
    let Some(client) = test_client().await else {
        eprintln!("跳过：缺少 LEONOTE_TEST_EMAIL / LEONOTE_TEST_PASSWORD");
        return;
    };
    let tree: NotebookTree = client.notebook_tree().await.expect("读取笔记本树失败");
    let Some(source) = tree.notebooks.iter().find(|item| item.note_count > 0) else {
        eprintln!("跳过：后端没有含笔记的笔记本");
        return;
    };
    let Some(target) = tree
        .notebooks
        .iter()
        .find(|item| item.pid != source.pid && item.shared_role == "none")
    else {
        eprintln!("跳过：没有可用的目标笔记本");
        return;
    };

    let copied = client
        .notebook_copy(&source.pid, Some(&target.pid))
        .await
        .expect("复制到目标笔记本失败");

    assert_eq!(
        copied.parent_pid.as_deref(),
        Some(target.pid.as_str()),
        "副本父级应为指定目标"
    );
    assert_ne!(copied.pid, source.pid, "副本应有新的对外 ID");
}
