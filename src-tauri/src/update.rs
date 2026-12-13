// 应用内更新：查询发布源 → 比对版本 → 下载并安装
//
// 设计要点：
// - 发布源按优先级依次尝试，命中第一个能返回版本信息的源：
//   1) LEONOTE_UPDATE_MANIFEST 指向的自定义清单（归一化 JSON，自建部署与测试用）
//   2) LEONOTE_UPDATE_GITHUB_REPO（owner/repo）指向的 GitHub Releases
//   3) 项目自建 GitLab 的 Releases API（默认，与仓库远端一致）
//   自定义清单格式：
//   { "version": "0.2.0", "notes": "更新说明", "published_at": "2026-12-13T10:00:00Z",
//     "assets": { "linux-x86_64": { "name": "leonote-app-x86_64.AppImage",
//                                  "url": "https://host/leonote-app-x86_64.AppImage" } } }
// - 版本号按数字分段比较（v 前缀可选），0.1 与 0.1.0 视为同版本。
// - 安装包按「平台-架构」挑选：清单 assets 的键，或按发布附件名推断。
// - 安装动作：Windows 跑静默安装包；Linux 用 dpkg 装 deb 或直接覆盖可执行文件；
//   macOS 挂载 dmg 并把 .app 复制到 /Applications。装完由后台线程重启应用。
//
// 铁律：检查更新只做「查询 + 比对 + 展示」，不打开任何网页；
// 安装只下载并替换本机程序文件，同样不跳转浏览器。

use std::cmp::Ordering;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::api::USER_AGENT;

/// 项目自建 GitLab 主机（默认发布源）
const GITLAB_HOST: &str = "gitlab.leonshadow.cn";
/// 项目在 GitLab 上的路径（owner/project）
const GITLAB_PROJECT: &str = "liyang/Leonote-APP";
/// GitHub Releases API 根地址
const GITHUB_API: &str = "https://api.github.com";

/// 查询超时
const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
/// 下载超时
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(600);
/// 安装完成后等待前端收到结果再重启的间隔
const RESTART_DELAY: Duration = Duration::from_millis(800);

/// 更新过程错误
#[derive(Debug, Clone)]
pub enum UpdateError {
    /// 网络不可达（DNS/超时/断网）
    Network(String),
    /// 没有拿到可用的发布信息
    Unavailable(String),
    /// 下载或安装失败
    Failed(String),
}

impl UpdateError {
    /// 面向用户的文案
    pub fn message(&self) -> String {
        match self {
            UpdateError::Network(detail) => format!("网络不可达，无法连接发布源：{detail}"),
            UpdateError::Unavailable(detail) => detail.clone(),
            UpdateError::Failed(detail) => detail.clone(),
        }
    }

    /// IPC 错误码
    pub fn code(&self) -> &'static str {
        match self {
            UpdateError::Network(_) => "NETWORK_OFFLINE",
            UpdateError::Unavailable(_) => "UPDATE_UNAVAILABLE",
            UpdateError::Failed(_) => "UPDATE_FAILED",
        }
    }
}

/// 更新信息（返回前端）
#[derive(Debug, Clone, Serialize)]
pub struct UpdateInfo {
    /// 当前运行版本
    pub current_version: String,
    /// 发布源上的最新版本
    pub latest_version: String,
    /// 是否有可安装的新版本
    pub has_update: bool,
    /// 更新说明
    pub notes: String,
    /// 当前平台对应的安装包名（无则为空）
    pub asset_name: Option<String>,
    /// 当前平台对应的安装包下载地址（无则为空）
    pub download_url: Option<String>,
    /// 发布时间
    pub published_at: Option<String>,
    /// 命中的发布源（便于排查）
    pub source: String,
}

/// 安装结果
#[derive(Debug, Clone, Serialize)]
pub struct InstallResult {
    /// 是否已触发安装
    pub started: bool,
    /// 面向用户的结果说明
    pub message: String,
}

/// 归一化后的发布信息（各发布源适配器输出同一形状）
#[derive(Debug, Clone, Deserialize)]
pub struct Release {
    /// 版本号（不带 v 前缀）
    pub version: String,
    /// 更新说明
    #[serde(default)]
    pub notes: String,
    /// 发布时间
    #[serde(default)]
    pub published_at: Option<String>,
    /// 安装包：键为「平台-架构」
    #[serde(default)]
    pub assets: BTreeMap<String, Asset>,
}

/// 安装包信息
#[derive(Debug, Clone, Deserialize)]
pub struct Asset {
    /// 文件名
    pub name: String,
    /// 下载地址
    pub url: String,
}

// ---------------------------------------------------------------------------
// 版本比较
// ---------------------------------------------------------------------------

/// 解析版本号为数字分段；忽略 v 前缀与预发布后缀
fn parse_version(raw: &str) -> Vec<u64> {
    let trimmed = raw.trim();
    let trimmed = trimmed.strip_prefix('v').unwrap_or(trimmed);
    let core = trimmed
        .split(['-', '+'])
        .next()
        .unwrap_or(trimmed);
    core.split('.')
        .map(|part| part.parse::<u64>().unwrap_or(0))
        .collect()
}

/// 比较两个版本号：a > b 返回 Greater
fn compare_versions(a: &str, b: &str) -> Ordering {
    let left = parse_version(a);
    let right = parse_version(b);
    let len = left.len().max(right.len());
    for index in 0..len {
        let l = left.get(index).copied().unwrap_or(0);
        let r = right.get(index).copied().unwrap_or(0);
        match l.cmp(&r) {
            Ordering::Equal => continue,
            other => return other,
        }
    }
    Ordering::Equal
}

/// 发布源上的版本是否比当前版本新
fn is_newer(latest: &str, current: &str) -> bool {
    compare_versions(latest, current) == Ordering::Greater
}

// ---------------------------------------------------------------------------
// 平台与架构
// ---------------------------------------------------------------------------

/// 当前平台标识：linux / windows / macos
fn current_platform() -> &'static str {
    #[cfg(target_os = "linux")]
    {
        "linux"
    }
    #[cfg(target_os = "windows")]
    {
        "windows"
    }
    #[cfg(target_os = "macos")]
    {
        "macos"
    }
    #[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
    {
        "unknown"
    }
}

/// 当前架构标识：x86_64 / aarch64
fn current_arch() -> &'static str {
    match std::env::consts::ARCH {
        "x86_64" | "x64" => "x86_64",
        "aarch64" | "arm64" => "aarch64",
        other => other,
    }
}

/// 平台-架构键（清单 assets 的键）
fn platform_key(platform: &str, arch: &str) -> String {
    format!("{platform}-{arch}")
}

// ---------------------------------------------------------------------------
// 发布源
// ---------------------------------------------------------------------------

/// 发布源种类
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SourceKind {
    /// 自定义清单（环境变量指定），内容为归一化后的 Release JSON
    Manifest,
    /// GitHub Releases API
    GitHub,
    /// 项目自建 GitLab 的 Releases API
    GitLab,
}

/// 发布源描述
struct Source {
    kind: SourceKind,
    /// 展示名
    label: String,
    /// 请求地址
    url: String,
}

/// GitHub Releases API 地址（传入 owner/repo）
fn github_releases_url(repo: &str) -> String {
    let repo = repo.trim().trim_matches('/');
    format!("{GITHUB_API}/repos/{repo}/releases/latest")
}

/// 组装发布源列表：自定义清单 → GitHub → 项目 GitLab
fn sources() -> Vec<Source> {
    let mut list = Vec::new();
    if let Ok(url) = std::env::var("LEONOTE_UPDATE_MANIFEST") {
        let url = url.trim().to_string();
        if !url.is_empty() {
            list.push(Source {
                kind: SourceKind::Manifest,
                label: "自定义清单".to_string(),
                url,
            });
        }
    }
    if let Ok(repo) = std::env::var("LEONOTE_UPDATE_GITHUB_REPO") {
        let repo = repo.trim().trim_matches('/').to_string();
        if !repo.is_empty() {
            list.push(Source {
                kind: SourceKind::GitHub,
                label: format!("GitHub {repo}"),
                url: github_releases_url(&repo),
            });
        }
    }
    list.push(Source {
        kind: SourceKind::GitLab,
        label: format!("GitLab {GITLAB_PROJECT}"),
        url: format!(
            "https://{GITLAB_HOST}/api/v4/projects/{}/releases/permalink/latest",
            urlencode(GITLAB_PROJECT)
        ),
    });
    list
}

/// 访问令牌（可选）：私有仓库的 Releases API 需要，公开仓库不需要
fn access_token() -> Option<String> {
    std::env::var("LEONOTE_UPDATE_TOKEN")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

/// 路径编码（把 owner/project 编成 owner%2Fproject）
fn urlencode(value: &str) -> String {
    let mut out = String::new();
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char)
            }
            other => out.push_str(&format!("%{other:02X}")),
        }
    }
    out
}

/// GitLab Release 响应（只取用得到的字段）
#[derive(Debug, Deserialize)]
struct GitLabRelease {
    tag_name: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    released_at: Option<String>,
    #[serde(default)]
    assets: Option<GitLabAssets>,
}

#[derive(Debug, Default, Deserialize)]
struct GitLabAssets {
    #[serde(default)]
    links: Vec<GitLabLink>,
}

#[derive(Debug, Deserialize)]
struct GitLabLink {
    name: String,
    url: String,
    #[serde(default)]
    direct_asset_url: Option<String>,
}

/// GitHub Release 响应（只取用得到的字段）
#[derive(Debug, Deserialize)]
struct GitHubRelease {
    tag_name: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    body: String,
    #[serde(default)]
    published_at: Option<String>,
    #[serde(default)]
    assets: Vec<GitHubAsset>,
}

#[derive(Debug, Deserialize)]
struct GitHubAsset {
    name: String,
    browser_download_url: String,
}

/// 去掉版本号前缀 v
fn strip_version_prefix(raw: &str) -> String {
    let trimmed = raw.trim();
    trimmed
        .strip_prefix('v')
        .unwrap_or(trimmed)
        .trim()
        .to_string()
}

/// 把 GitLab Release 归一化
fn normalize_gitlab(release: GitLabRelease) -> Release {
    let version = strip_version_prefix(&release.tag_name);
    let notes = if release.description.trim().is_empty() {
        release.name
    } else {
        release.description
    };
    let mut assets = BTreeMap::new();
    if let Some(assets_raw) = release.assets {
        for link in assets_raw.links {
            let url = link
                .direct_asset_url
                .clone()
                .filter(|value| !value.is_empty())
                .unwrap_or(link.url.clone());
            if let Some(key) = asset_key_by_name(&link.name) {
                assets.insert(
                    key,
                    Asset {
                        name: link.name.clone(),
                        url,
                    },
                );
            }
        }
    }
    Release {
        version,
        notes,
        published_at: release.released_at,
        assets,
    }
}

/// 把 GitHub Release 归一化
fn normalize_github(release: GitHubRelease) -> Release {
    let version = strip_version_prefix(&release.tag_name);
    let notes = if release.body.trim().is_empty() {
        release.name
    } else {
        release.body
    };
    let mut assets = BTreeMap::new();
    for asset in release.assets {
        if let Some(key) = asset_key_by_name(&asset.name) {
            assets.insert(
                key,
                Asset {
                    name: asset.name.clone(),
                    url: asset.browser_download_url.clone(),
                },
            );
        }
    }
    Release {
        version,
        notes,
        published_at: release.published_at,
        assets,
    }
}

/// 按附件名推断「平台-架构」键
fn asset_key_by_name(name: &str) -> Option<String> {
    let lower = name.to_lowercase();
    let extension = Path::new(name)
        .extension()
        .map(|value| value.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    let platform = if extension == "appimage" || extension == "deb" {
        "linux"
    } else if extension == "exe" {
        "windows"
    } else if extension == "dmg" {
        "macos"
    } else {
        return None;
    };
    let arch = if lower.contains("arm64") || lower.contains("aarch64") {
        "aarch64"
    } else if lower.contains("x86_64") || lower.contains("amd64") || lower.contains("x64") {
        "x86_64"
    } else {
        return None;
    };
    Some(platform_key(platform, arch))
}

/// 挑选某平台的安装包
fn pick_asset<'a>(release: &'a Release, platform: &str, arch: &str) -> Option<&'a Asset> {
    release.assets.get(&platform_key(platform, arch))
}

/// 构建 HTTP 客户端
fn build_client(timeout: Duration) -> Result<reqwest::Client, UpdateError> {
    reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .timeout(timeout)
        .build()
        .map_err(|error| UpdateError::Failed(format!("构建更新请求失败：{error}")))
}

/// 查询发布源并返回归一化后的发布信息
async fn fetch_release(source: &Source) -> Result<Option<Release>, UpdateError> {
    let client = build_client(REQUEST_TIMEOUT)?;
    let mut request = client.get(&source.url);
    if let Some(token) = access_token() {
        request = request.header("Authorization", format!("Bearer {token}"));
    }
    let response = request
        .send()
        .await
        .map_err(|error| UpdateError::Network(error.to_string()))?;
    if !response.status().is_success() {
        return Ok(None);
    }
    match source.kind {
        SourceKind::Manifest => {
            let release: Release = response
                .json()
                .await
                .map_err(|error| UpdateError::Failed(format!("解析更新清单失败：{error}")))?;
            Ok(Some(release))
        }
        SourceKind::GitLab => {
            let release: GitLabRelease = response
                .json()
                .await
                .map_err(|error| UpdateError::Failed(format!("解析发布信息失败：{error}")))?;
            Ok(Some(normalize_gitlab(release)))
        }
        SourceKind::GitHub => {
            let release: GitHubRelease = response
                .json()
                .await
                .map_err(|error| UpdateError::Failed(format!("解析发布信息失败：{error}")))?;
            Ok(Some(normalize_github(release)))
        }
    }
}

/// 最近一次检查结果缓存（安装时据此取下载地址）
fn cache() -> &'static Mutex<Option<UpdateInfo>> {
    static CACHE: OnceLock<Mutex<Option<UpdateInfo>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

/// 写入缓存
fn store_cache(info: &UpdateInfo) {
    let mut guard = cache().lock().unwrap_or_else(|error| error.into_inner());
    *guard = Some(info.clone());
}

/// 读取缓存
fn load_cache() -> Option<UpdateInfo> {
    let guard = cache().lock().unwrap_or_else(|error| error.into_inner());
    guard.clone()
}

/// 检查更新：返回当前版本、最新版本与是否可更新
pub async fn check(current_version: &str) -> Result<UpdateInfo, UpdateError> {
    let mut last_error: Option<UpdateError> = None;
    for source in sources() {
        match fetch_release(&source).await {
            Ok(Some(release)) => {
                let platform = current_platform();
                let arch = current_arch();
                // 先取出安装包信息，再消费 release 的其余字段（避免借用与移动冲突）
                let (asset_name, download_url) = match pick_asset(&release, platform, arch) {
                    Some(item) => (Some(item.name.clone()), Some(item.url.clone())),
                    None => (None, None),
                };
                let info = UpdateInfo {
                    current_version: current_version.to_string(),
                    latest_version: release.version.clone(),
                    has_update: is_newer(&release.version, current_version),
                    notes: release.notes,
                    asset_name,
                    download_url,
                    published_at: release.published_at,
                    source: source.label.clone(),
                };
                store_cache(&info);
                return Ok(info);
            }
            Ok(None) => {
                last_error = Some(UpdateError::Unavailable(format!(
                    "发布源 {} 没有可用的版本信息",
                    source.label
                )));
            }
            Err(error) => last_error = Some(error),
        }
    }
    Err(last_error.unwrap_or_else(|| UpdateError::Unavailable("没有可用的发布源".to_string())))
}

// ---------------------------------------------------------------------------
// 下载与安装
// ---------------------------------------------------------------------------

/// 下载文件到目标路径，返回下载字节数
async fn download(url: &str, dest: &Path) -> Result<u64, UpdateError> {
    let client = build_client(DOWNLOAD_TIMEOUT)?;
    let response = client
        .get(url)
        .send()
        .await
        .map_err(|error| UpdateError::Network(error.to_string()))?;
    if !response.status().is_success() {
        return Err(UpdateError::Failed(format!(
            "下载失败（HTTP {}）",
            response.status()
        )));
    }
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|error| UpdateError::Failed(format!("创建下载目录失败：{error}")))?;
    }
    let mut file = std::fs::File::create(dest)
        .map_err(|error| UpdateError::Failed(format!("创建下载文件失败：{error}")))?;
    let mut total = 0u64;
    let mut stream = response.bytes_stream();
    use futures_util::StreamExt;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|error| UpdateError::Network(error.to_string()))?;
        use std::io::Write;
        file.write_all(&chunk)
            .map_err(|error| UpdateError::Failed(format!("写入下载文件失败：{error}")))?;
        total += chunk.len() as u64;
    }
    Ok(total)
}

/// 覆盖正在运行的可执行文件：先改名再写入，避免 ETXTBSY
fn replace_executable(source: &Path, target: &Path) -> Result<(), UpdateError> {
    let backup = target.with_extension("old");
    if backup.exists() {
        std::fs::remove_file(&backup)
            .map_err(|error| UpdateError::Failed(format!("清理旧备份失败：{error}")))?;
    }
    if target.exists() {
        std::fs::rename(target, &backup)
            .map_err(|error| UpdateError::Failed(format!("备份原程序失败：{error}")))?;
    }
    std::fs::copy(source, target).map_err(|error| {
        // 覆盖失败时把原程序换回来，避免应用被破坏
        if backup.exists() {
            let _ = std::fs::rename(&backup, target);
        }
        UpdateError::Failed(format!("替换程序文件失败：{error}"))
    })?;
    set_executable(target)?;
    if backup.exists() {
        std::fs::remove_file(&backup).ok();
    }
    Ok(())
}

/// 赋予可执行权限（Unix）
#[cfg(unix)]
fn set_executable(path: &Path) -> Result<(), UpdateError> {
    use std::os::unix::fs::PermissionsExt;
    let mut permissions = std::fs::metadata(path)
        .map_err(|error| UpdateError::Failed(format!("读取程序权限失败：{error}")))?
        .permissions();
    permissions.set_mode(0o755);
    std::fs::set_permissions(path, permissions)
        .map_err(|error| UpdateError::Failed(format!("设置程序权限失败：{error}")))
}

#[cfg(not(unix))]
fn set_executable(_path: &Path) -> Result<(), UpdateError> {
    Ok(())
}

/// 当前可执行文件路径（AppImage 场景取 APPIMAGE）
fn current_target() -> PathBuf {
    if let Ok(appimage) = std::env::var("APPIMAGE") {
        if !appimage.trim().is_empty() {
            return PathBuf::from(appimage);
        }
    }
    std::env::current_exe().unwrap_or_else(|_| PathBuf::from("leonote"))
}

/// 安装完成后的收尾方式
enum Finish {
    /// 重启应用
    Restart,
    /// 退出应用（由安装包负责重新拉起）
    Exit,
}

/// 按平台执行安装（不含重启，重启交由调用方在后台线程完成）
fn install_platform(package: &Path, file_name: &str) -> Result<(String, Finish), UpdateError> {
    let lower = file_name.to_lowercase();
    if lower.ends_with(".exe") {
        run_installer(package)?;
        return Ok((
            "安装包已启动，完成后应用会自动重新打开".to_string(),
            Finish::Exit,
        ));
    }
    if lower.ends_with(".deb") {
        install_deb(package)?;
        return Ok((
            "已通过系统包管理器安装新版本".to_string(),
            Finish::Restart,
        ));
    }
    if lower.ends_with(".dmg") {
        install_dmg(package)?;
        return Ok(("已安装新版本".to_string(), Finish::Restart));
    }
    // AppImage / 独立可执行文件：直接覆盖当前程序
    let target = current_target();
    replace_executable(package, &target)?;
    Ok(("已覆盖安装新版本".to_string(), Finish::Restart))
}

/// 启动 Windows 安装包（NSIS 静默模式）
#[cfg(target_os = "windows")]
fn run_installer(package: &Path) -> Result<(), UpdateError> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    std::process::Command::new(package)
        .arg("/S")
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map(|_| ())
        .map_err(|error| UpdateError::Failed(format!("启动安装包失败：{error}")))
}

#[cfg(not(target_os = "windows"))]
fn run_installer(_package: &Path) -> Result<(), UpdateError> {
    Err(UpdateError::Failed(
        "当前系统不支持 Windows 安装包".to_string(),
    ))
}

/// 安装 deb 包：root 直接 dpkg，普通用户走 pkexec
#[cfg(target_os = "linux")]
fn install_deb(package: &Path) -> Result<(), UpdateError> {
    use std::process::Command;
    let status = if running_as_root() {
        Command::new("dpkg")
            .arg("-i")
            .arg(package)
            .status()
            .map_err(|error| UpdateError::Failed(format!("执行 dpkg 失败：{error}")))?
    } else {
        Command::new("pkexec")
            .arg("dpkg")
            .arg("-i")
            .arg(package)
            .status()
            .map_err(|error| UpdateError::Failed(format!("执行 pkexec dpkg 失败：{error}")))?
    };
    if !status.success() {
        return Err(UpdateError::Failed("deb 安装失败".to_string()));
    }
    Ok(())
}

#[cfg(not(target_os = "linux"))]
fn install_deb(_package: &Path) -> Result<(), UpdateError> {
    Err(UpdateError::Failed(
        "当前系统不支持 deb 安装包".to_string(),
    ))
}

/// 当前进程是否以 root 运行（Linux）：读 /proc/self/status 的 Uid 行，不引入 libc 依赖
#[cfg(target_os = "linux")]
fn running_as_root() -> bool {
    if let Ok(content) = std::fs::read_to_string("/proc/self/status") {
        for line in content.lines() {
            if let Some(rest) = line.strip_prefix("Uid:") {
                if let Some(first) = rest.split_whitespace().next() {
                    if let Ok(uid) = first.parse::<u32>() {
                        return uid == 0;
                    }
                }
            }
        }
    }
    false
}

#[cfg(not(target_os = "linux"))]
fn running_as_root() -> bool {
    false
}

/// 安装 macOS dmg：挂载后把 .app 复制到 /Applications
#[cfg(target_os = "macos")]
fn install_dmg(package: &Path) -> Result<(), UpdateError> {
    use std::process::Command;
    let output = Command::new("hdiutil")
        .arg("attach")
        .arg("-nobrowse")
        .arg("-readonly")
        .arg(package)
        .output()
        .map_err(|error| UpdateError::Failed(format!("挂载 dmg 失败：{error}")))?;
    if !output.status.success() {
        return Err(UpdateError::Failed("挂载 dmg 失败".to_string()));
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let mount_point = text
        .lines()
        .filter_map(|line| line.rsplit("\t").next())
        .find(|value| value.starts_with("/Volumes/"))
        .unwrap_or("/Volumes")
        .to_string();
    let app_name = "Leonote.app";
    let source = Path::new(&mount_point).join(app_name);
    let target_dir = Path::new("/Applications");
    let target = target_dir.join(app_name);
    if std::fs::copy(&source, &target).is_err() {
        let fallback = PathBuf::from(std::env::var("HOME").unwrap_or_default())
            .join("Applications")
            .join(app_name);
        if let Some(parent) = fallback.parent() {
            std::fs::create_dir_all(parent).ok();
        }
        std::fs::copy(&source, &fallback)
            .map_err(|error| UpdateError::Failed(format!("复制应用失败：{error}")))?;
    }
    let _ = Command::new("hdiutil")
        .arg("detach")
        .arg(&mount_point)
        .status();
    Ok(())
}

#[cfg(not(target_os = "macos"))]
fn install_dmg(_package: &Path) -> Result<(), UpdateError> {
    Err(UpdateError::Failed(
        "当前系统不支持 dmg 安装包".to_string(),
    ))
}

/// 安装更新：下载安装包 → 按平台安装 → 后台线程收尾（重启或退出）
pub async fn install(app: &AppHandle) -> Result<InstallResult, UpdateError> {
    let info = load_cache().ok_or_else(|| {
        UpdateError::Unavailable("请先点击「检查更新」，再执行安装".to_string())
    })?;
    if !info.has_update {
        return Err(UpdateError::Unavailable(
            "当前已是最新版本，无需安装".to_string(),
        ));
    }
    let url = info.download_url.clone().ok_or_else(|| {
        UpdateError::Unavailable(format!(
            "发布源 {} 未提供当前平台的安装包",
            info.source
        ))
    })?;
    let file_name = info
        .asset_name
        .clone()
        .unwrap_or_else(|| "leonote-update".to_string());
    let cache_dir = app
        .path()
        .app_cache_dir()
        .map_err(|error| UpdateError::Failed(format!("无法确定缓存目录：{error}")))?;
    let package_path = cache_dir.join("update").join(&file_name);
    let bytes = download(&url, &package_path).await?;
    let (message, finish) = install_platform(&package_path, &file_name)?;

    // 收尾放后台线程：重启/退出会结束进程，需先让前端收到结果
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(RESTART_DELAY);
        match finish {
            Finish::Restart => handle.restart(),
            Finish::Exit => handle.exit(0),
        }
    });

    Ok(InstallResult {
        started: true,
        message: format!("{message}，正在重启应用（已下载 {bytes} 字节）"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_compare_detects_newer_release() {
        assert!(is_newer("0.2.0", "0.1.0"));
        assert!(is_newer("1.0.0", "0.9.9"));
        assert!(is_newer("0.1.1", "0.1.0"));
        assert!(!is_newer("0.1.0", "0.1.0"));
        assert!(!is_newer("0.1.0", "0.2.0"));
    }

    #[test]
    fn version_compare_ignores_prefix_and_short_form() {
        assert!(!is_newer("v0.1.0", "0.1.0"));
        assert!(!is_newer("0.1", "0.1.0"));
        assert!(is_newer("0.1.1-beta", "0.1.0"));
        assert!(!is_newer("0.1.0-beta", "0.1.0"));
    }

    #[test]
    fn asset_name_maps_to_platform_key() {
        assert_eq!(
            asset_key_by_name("leonote-app-x86_64.AppImage").as_deref(),
            Some("linux-x86_64")
        );
        assert_eq!(
            asset_key_by_name("leonote-app-x86_64.deb").as_deref(),
            Some("linux-x86_64")
        );
        assert_eq!(
            asset_key_by_name("leonote-app-x86_64.exe").as_deref(),
            Some("windows-x86_64")
        );
        assert_eq!(
            asset_key_by_name("leonote-app-arm64.dmg").as_deref(),
            Some("macos-aarch64")
        );
        assert_eq!(
            asset_key_by_name("leonote-app-x86_64.dmg").as_deref(),
            Some("macos-x86_64")
        );
        assert_eq!(asset_key_by_name("SHA256SUMS"), None);
    }

    #[test]
    fn gitlab_release_is_normalized_to_assets_by_platform() {
        let raw = r#"{
            "tag_name": "v0.2.0",
            "name": "v0.2.0",
            "description": "修复若干问题",
            "released_at": "2026-12-13T10:00:00Z",
            "assets": { "links": [
                {"name": "leonote-app-x86_64.AppImage", "url": "https://host/page",
                 "direct_asset_url": "https://host/download/appimage"},
                {"name": "leonote-app-x86_64.exe", "url": "https://host/page",
                 "direct_asset_url": "https://host/download/exe"}
            ] }
        }"#;
        let parsed: GitLabRelease = serde_json::from_str(raw).expect("解析 GitLab 发布信息");
        let release = normalize_gitlab(parsed);
        assert_eq!(release.version, "0.2.0");
        assert_eq!(release.notes, "修复若干问题");
        let linux = pick_asset(&release, "linux", "x86_64").expect("Linux 安装包");
        assert_eq!(linux.url, "https://host/download/appimage");
        assert_eq!(linux.name, "leonote-app-x86_64.AppImage");
        let windows = pick_asset(&release, "windows", "x86_64").expect("Windows 安装包");
        assert_eq!(windows.url, "https://host/download/exe");
        // macOS 没有对应产物时必须取不到，避免装错平台的包
        assert!(pick_asset(&release, "macos", "aarch64").is_none());
    }

    #[test]
    fn github_release_is_normalized_to_assets_by_platform() {
        let raw = r#"{
            "tag_name": "v0.3.0",
            "name": "Leonote 0.3.0",
            "body": "新增功能",
            "published_at": "2026-12-13T10:00:00Z",
            "assets": [
                {"name": "leonote-app-x86_64.AppImage",
                 "browser_download_url": "https://gh/leonote-app-x86_64.AppImage"},
                {"name": "SHA256SUMS", "browser_download_url": "https://gh/SHA256SUMS"}
            ]
        }"#;
        let parsed: GitHubRelease = serde_json::from_str(raw).expect("解析 GitHub 发布信息");
        let release = normalize_github(parsed);
        assert_eq!(release.version, "0.3.0");
        assert_eq!(release.notes, "新增功能");
        let linux = pick_asset(&release, "linux", "x86_64").expect("Linux 安装包");
        assert_eq!(linux.url, "https://gh/leonote-app-x86_64.AppImage");
        assert_eq!(release.assets.len(), 1);
    }

    #[test]
    fn manifest_release_is_read_directly() {
        let raw = r#"{
            "version": "0.3.0",
            "notes": "自定义清单",
            "assets": { "linux-x86_64": {
                "name": "leonote-app-x86_64.AppImage",
                "url": "https://host/app" } }
        }"#;
        let release: Release = serde_json::from_str(raw).expect("解析清单");
        assert_eq!(release.version, "0.3.0");
        let asset = pick_asset(&release, "linux", "x86_64").expect("Linux 安装包");
        assert_eq!(asset.url, "https://host/app");
    }

    #[test]
    fn default_source_is_project_gitlab_releases() {
        let list = sources();
        let last = list.last().expect("至少要有一个发布源");
        assert_eq!(last.kind, SourceKind::GitLab);
        assert_eq!(
            last.url,
            "https://gitlab.leonshadow.cn/api/v4/projects/liyang%2FLeonote-APP/releases/permalink/latest"
        );
    }

    #[test]
    fn github_repo_builds_releases_api_url() {
        assert_eq!(
            github_releases_url("liyang/Leonote-APP"),
            "https://api.github.com/repos/liyang/Leonote-APP/releases/latest"
        );
        // 前后斜杠不应拼进地址
        assert_eq!(
            github_releases_url("/liyang/Leonote-APP/"),
            "https://api.github.com/repos/liyang/Leonote-APP/releases/latest"
        );
    }

    #[test]
    fn update_check_never_opens_a_web_page() {
        // 护栏：检查更新只做「查询 + 比对 + 展示」，一旦改回打开 releases 页面即失败
        // 被检查的关键词用 concat! 拼出：本文件不得出现关键词的字面量，否则断言会自我命中
        let update_source = include_str!("update.rs").to_lowercase();
        let command_source = include_str!("commands/desktop.rs").to_lowercase();
        for keyword in [concat!("open", "_url"), concat!("open", "er")] {
            assert!(
                !update_source.contains(keyword),
                "更新模块不得打开网页或调用外部浏览器插件"
            );
            assert!(
                !command_source.contains(keyword),
                "更新命令不得打开网页或调用外部浏览器插件"
            );
        }
    }
}
