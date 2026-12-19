use crate::{discover_portable_root, stop_backend, DesktopState};
use rfd::{MessageButtons, MessageDialog, MessageLevel};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    ffi::OsStr,
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    net::{SocketAddr, TcpStream},
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{Arc, Mutex, MutexGuard},
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, State, WebviewUrl, WebviewWindowBuilder};
use uuid::Uuid;

#[path = "hot_updater.rs"]
mod hot;
#[path = "update_cleanup.rs"]
mod cleanup;

fn full_kind() -> String { "full".into() }
pub fn mark_hot_ready(data: &Path) {
    hot::mark_ready(data);
    let data = data.to_path_buf();
    let active_hot = std::env::var("SHIYIN_HOT_READY_VERSION").ok();
    thread::spawn(move || cleanup_update_cache(&data, env!("CARGO_PKG_VERSION"), active_hot.as_deref()));
}

fn cleanup_update_cache(data: &Path, desktop_version: &str, active_hot: Option<&str>) {
    let pending = load_pending(data);
    if pending.is_none() && pending_path(data).exists() {
        log(data, "跳过更新缓存清理：待安装记录无法读取，保留缓存以供恢复");
        return;
    }
    let installed_hot = hot::installed_release(data);
    // 成功状态已落盘但 pending 尚未删除时，不让旧标记永久阻止缓存回收。
    let pending = pending.filter(|p| {
        if p.kind == "hot" {
            !valid_release_id(&p.version) || p.version > installed_hot || active_hot == Some(p.version.as_str())
        } else {
            normalize_version(&p.version).is_none() || version_is_newer(&p.version, desktop_version)
        }
    });
    let report = cleanup::clean(data, &installed_hot, desktop_version, active_hot, pending.as_ref());
    if report.files > 0 {
        log(data, &format!("更新缓存自动清理：删除 {} 个文件，释放 {} 字节", report.files, report.bytes));
    }
    for error in report.errors {
        log(data, &format!("更新缓存清理未完成，下次启动重试：{error}"));
    }
}
pub fn recover_hot_update() {
    if let Ok(root)=discover_portable_root() {
        if let Err(e)=hot::recover(&root,&root.join("data")) {
            MessageDialog::new().set_title("热更新恢复失败").set_description(&e).show();
            std::process::exit(1);
        }
    }
}

const RELEASE_API_URL: &str = "https://api.github.com/repos/luojiang419/SHIYIN-AI/releases/latest";
const INSTALLER_PREFIX: &str = "SHIYIN-AI-Setup-";
const AUTOMATIC: &str = "automatic";
const MANUAL: &str = "manual";
const DISABLED: &str = "disabled";
const AUTOMATIC_PROXY: &str = "automaticProxy";
const MANUAL_PROXY: &str = "manualProxy";
const DIRECT: &str = "direct";
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const PROGRESS_PREPARE_START: u8 = 2;
const PROGRESS_PREPARE_VERIFIED: u8 = 8;
const PROGRESS_WAITING_OLD_PROCESS: u8 = 16;
const PROGRESS_OLD_PROCESS_EXITED: u8 = 24;
const PROGRESS_INSTALLER_STARTING: u8 = 30;
const PROGRESS_INSTALLER_WAITING_LIMIT: u8 = 44;
const PROGRESS_INSTALLER_BASE: u8 = 30;
const PROGRESS_INSTALLER_SPAN: u8 = 64;
const PROGRESS_STARTING_NEW_APP: u8 = 96;
const PROGRESS_DONE: u8 = 100;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[serde(default)]
pub struct UpdateSettings {
    pub update_policy: String,
    pub network_mode: String,
    pub manual_proxy_url: String,
    pub lan_update_enabled: bool,
    pub lan_update_url: String,
}

impl Default for UpdateSettings {
    fn default() -> Self {
        Self {
            update_policy: AUTOMATIC.into(),
            network_mode: AUTOMATIC_PROXY.into(),
            manual_proxy_url: "http://127.0.0.1:7890".into(),
            lan_update_enabled: true,
            lan_update_url: "http://192.168.0.24:3011".into(),
        }
    }
}

#[derive(Debug, Deserialize)]
struct GitHubRelease {
    tag_name: String,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    body: String,
    #[serde(default)]
    assets: Vec<GitHubAsset>,
}

#[derive(Debug, Clone, Deserialize)]
struct GitHubAsset {
    name: String,
    browser_download_url: String,
    size: u64,
    #[serde(default)]
    digest: String,
}

#[derive(Deserialize)]
struct ModelScopeFullRelease {
    protocol_version: u8,
    version: String,
    size: u64,
    sha256: String,
    notes: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub source: String,
    pub kind: String,
    pub current_version: String,
    pub latest_version: String,
    pub available: bool,
    pub downloaded: bool,
    pub asset_name: String,
    pub asset_size: u64,
    pub release_notes: String,
    pub message: String,
    pub continuation: bool,
    pub plan_target: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CatchupPlan {
    target_version: String,
    #[serde(default)]
    last_step: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PendingUpdate {
    #[serde(default = "full_kind")]
    kind: String,
    version: String,
    asset_name: String,
    asset_path: String,
    sha256: String,
    size: u64,
    deferred: bool,
}

struct ResolvedRelease {
    version: String,
    asset: GitHubAsset,
    checksum: GitHubAsset,
    notes: String,
    agent: ureq::Agent,
}

fn update_dir(data: &Path) -> PathBuf {
    data.join("update")
}
fn settings_path(data: &Path) -> PathBuf {
    data.join("config").join("update.json")
}
fn pending_path(data: &Path) -> PathBuf {
    update_dir(data).join("pending.json")
}
fn catchup_path(data: &Path) -> PathBuf {
    update_dir(data).join("catchup.json")
}

fn valid_release_id(value: &str) -> bool {
    value.len() == 14 && value.bytes().all(|byte| byte.is_ascii_digit())
}

fn load_catchup(data: &Path) -> Option<CatchupPlan> {
    fs::read_to_string(catchup_path(data)).ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
}

fn save_catchup(data: &Path, plan: &CatchupPlan) -> Result<(), String> {
    fs::create_dir_all(update_dir(data)).map_err(|e| e.to_string())?;
    let target = catchup_path(data);
    let part = target.with_extension("json.part");
    fs::write(&part, serde_json::to_string_pretty(plan).map_err(|e| e.to_string())? + "\n")
        .map_err(|e| e.to_string())?;
    if target.exists() { fs::remove_file(&target).map_err(|e| e.to_string())?; }
    fs::rename(part, target).map_err(|e| e.to_string())
}

fn activate_catchup(data: &Path, target: &str, step: &str) -> Result<(), String> {
    if !valid_release_id(target) || !valid_release_id(step) || target < step {
        return Err("更新补齐计划版本无效".into());
    }
    let previous = load_catchup(data).filter(|plan| valid_release_id(&plan.target_version));
    if previous.as_ref().is_some_and(|plan| plan.target_version.as_str() >= target) { return Ok(()); }
    let target_version = previous.as_ref().map(|plan| plan.target_version.as_str()).unwrap_or("").max(target).to_string();
    save_catchup(data, &CatchupPlan { target_version, last_step: step.into() })
}

fn active_catchup_target(data: &Path) -> Option<String> {
    let Some(plan) = load_catchup(data) else { return None; };
    if !valid_release_id(&plan.target_version) || plan.target_version <= hot::installed_release(data) {
        let _ = fs::remove_file(catchup_path(data));
        return None;
    }
    Some(plan.target_version)
}

fn normalize_proxy(value: &str) -> String {
    let input = value.trim();
    let normalized = if input.contains("://") {
        input.to_string()
    } else {
        format!("http://{input}")
    };
    ureq::Proxy::new(&normalized)
        .map(|_| normalized)
        .unwrap_or_default()
}

fn normalize_settings(mut settings: UpdateSettings) -> Result<UpdateSettings, String> {
    if !matches!(
        settings.update_policy.as_str(),
        AUTOMATIC | MANUAL | DISABLED
    ) {
        return Err("更新策略无效。".into());
    }
    if !matches!(
        settings.network_mode.as_str(),
        AUTOMATIC_PROXY | MANUAL_PROXY | DIRECT
    ) {
        return Err("更新网络模式无效。".into());
    }
    settings.manual_proxy_url = normalize_proxy(&settings.manual_proxy_url);
    if settings.network_mode == MANUAL_PROXY && settings.manual_proxy_url.is_empty() {
        return Err("手动代理地址必须是 http:// 或 https:// URL。".into());
    }
    settings.lan_update_url = settings
        .lan_update_url
        .trim()
        .trim_end_matches('/')
        .to_string();
    if settings.lan_update_enabled
        && (!settings.lan_update_url.starts_with("http://")
            || settings.lan_update_url.contains('?')
            || settings.lan_update_url.contains('#'))
    {
        return Err("局域网更新地址必须是有效的 http:// 地址。".into());
    }
    Ok(settings)
}

fn load_settings(data: &Path) -> UpdateSettings {
    fs::read_to_string(settings_path(data))
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .and_then(|settings| normalize_settings(settings).ok())
        .unwrap_or_default()
}

fn save_settings_file(data: &Path, settings: &UpdateSettings) -> Result<(), String> {
    let target = settings_path(data);
    fs::create_dir_all(
        target
            .parent()
            .ok_or_else(|| "无法定位更新设置目录。".to_string())?,
    )
    .map_err(|e| e.to_string())?;
    let part = target.with_extension("json.part");
    fs::write(
        &part,
        serde_json::to_string_pretty(settings).map_err(|e| e.to_string())? + "\n",
    )
    .map_err(|e| e.to_string())?;
    fs::rename(part, target).map_err(|e| e.to_string())
}

fn load_pending(data: &Path) -> Option<PendingUpdate> {
    fs::read_to_string(pending_path(data))
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
}

fn save_pending(data: &Path, pending: &PendingUpdate) -> Result<(), String> {
    let target = pending_path(data);
    fs::create_dir_all(update_dir(data)).map_err(|e| e.to_string())?;
    let part = target.with_extension("json.part");
    fs::write(
        &part,
        serde_json::to_string_pretty(pending).map_err(|e| e.to_string())? + "\n",
    )
    .map_err(|e| e.to_string())?;
    fs::rename(part, target).map_err(|e| e.to_string())
}

fn clear_pending(data: &Path) {
    let _ = fs::remove_file(pending_path(data));
}

#[derive(Debug, Clone, Deserialize, Serialize)]
struct HotUpdateFile {
    path: String,
    size: u64,
    sha256: String,
}

#[cfg(test)]
#[derive(Debug, Clone, Deserialize, Serialize)]
struct HotUpdateManifest {
    protocol_version: u8,
    version: String,
    min_desktop_version: String,
    #[serde(default)]
    prune_roots: Vec<String>,
    files: Vec<HotUpdateFile>,
}

fn hot_update_state_path(data: &Path) -> PathBuf {
    update_dir(data).join("hot").join("applied.json")
}

#[cfg(test)]
fn hot_relative_path(value: &str) -> Result<PathBuf, String> {
    if value.is_empty() || value.contains('\\') || value.contains(':') || value.starts_with('/') {
        return Err("热更新文件路径无效。".into());
    }
    let parts: Vec<&str> = value.split('/').collect();
    if parts
        .iter()
        .any(|part| part.is_empty() || *part == "." || *part == "..")
    {
        return Err("热更新文件路径包含非法目录。".into());
    }
    let allowed = value.starts_with("app/web/")
        || value.starts_with("app/backend/canvas-backend/")
        || value.starts_with("app/skills/");
    if !allowed {
        return Err(format!("热更新文件不在允许目录：{value}"));
    }
    Ok(parts.iter().collect())
}

#[cfg(test)]
fn validate_hot_manifest(manifest: &HotUpdateManifest) -> Result<(), String> {
    if manifest.protocol_version != 1
        || manifest.version.len() != 14
        || !manifest.version.chars().all(|value| value.is_ascii_digit())
        || normalize_version(&manifest.min_desktop_version).is_none()
        || manifest.files.is_empty()
        || manifest.files.len() > 20_000
    {
        return Err("局域网热更新清单格式无效。".into());
    }
    let mut paths = HashSet::new();
    for file in &manifest.files {
        hot_relative_path(&file.path)?;
        if file.size == 0
            || file.sha256.len() != 64
            || !file.sha256.chars().all(|value| value.is_ascii_hexdigit())
            || !paths.insert(file.path.as_str())
        {
            return Err(format!("局域网热更新文件条目无效：{}", file.path));
        }
    }
    for root in &manifest.prune_roots {
        let probe = format!("{}/placeholder", root.trim_end_matches('/'));
        hot_relative_path(&probe)?;
    }
    Ok(())
}

fn normalize_version(value: &str) -> Option<String> {
    let parts: Vec<&str> = value.trim().trim_start_matches('v').split('.').collect();
    (parts.len() == 3
        && parts
            .iter()
            .all(|part| !part.is_empty() && part.chars().all(|c| c.is_ascii_digit())))
    .then(|| parts.join("."))
}

fn version_is_newer(candidate: &str, current: &str) -> bool {
    let (Some(candidate), Some(current)) =
        (normalize_version(candidate), normalize_version(current))
    else {
        return false;
    };
    let parts = |value: &str| {
        value
            .split('.')
            .map(|part| part.parse::<u64>().unwrap_or(0))
            .collect::<Vec<_>>()
    };
    parts(&candidate) > parts(&current)
}

fn installer_asset_name(version: &str) -> String {
    format!("{INSTALLER_PREFIX}{version}.exe")
}

fn local_proxy() -> Option<String> {
    let address: SocketAddr = "127.0.0.1:7890".parse().ok()?;
    TcpStream::connect_timeout(&address, Duration::from_millis(180))
        .ok()
        .map(|_| "http://127.0.0.1:7890".to_string())
}

fn build_update_agent(proxy_url: Option<&str>) -> Result<ureq::Agent, String> {
    let proxy = proxy_url
        .map(|url| ureq::Proxy::new(url).map_err(|_| "更新代理地址无效。".to_string()))
        .transpose()?;
    Ok(ureq::Agent::new_with_config(
        ureq::Agent::config_builder()
            .https_only(true)
            .timeout_global(Some(Duration::from_secs(20)))
            .proxy(proxy)
            .build(),
    ))
}

fn build_lan_update_agent() -> ureq::Agent {
    ureq::Agent::new_with_config(
        ureq::Agent::config_builder()
            .https_only(false)
            .timeout_global(Some(Duration::from_secs(5)))
            .build(),
    )
}

fn update_agents(settings: &UpdateSettings) -> Result<Vec<ureq::Agent>, String> {
    match settings.network_mode.as_str() {
        DIRECT => Ok(vec![build_update_agent(None)?]),
        MANUAL_PROXY => Ok(vec![build_update_agent(Some(&settings.manual_proxy_url))?]),
        AUTOMATIC_PROXY => {
            let mut proxies = Vec::new();
            if let Some(proxy) = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"]
                .iter()
                .find_map(|name| std::env::var(name).ok())
                .map(|value| normalize_proxy(&value))
                .filter(|value| !value.is_empty())
            {
                proxies.push(proxy);
            }
            if let Some(proxy) = local_proxy() {
                if !proxies
                    .iter()
                    .any(|value| value.eq_ignore_ascii_case(&proxy))
                {
                    proxies.push(proxy);
                }
            }
            let mut agents = proxies
                .iter()
                .map(|proxy| build_update_agent(Some(proxy)))
                .collect::<Result<Vec<_>, _>>()?;
            agents.push(build_update_agent(None)?);
            Ok(agents)
        }
        _ => Err("更新网络模式无效。".into()),
    }
}

fn fetch_text(agent: &ureq::Agent, url: &str) -> Result<String, String> {
    let response = agent
        .get(url)
        .header("Accept", "application/vnd.github+json")
        .header("User-Agent", "SHIYIN-AI-Updater")
        .call()
        .map_err(|e| format!("请求更新服务器失败：{e}"))?;
    let mut text = String::new();
    response
        .into_parts()
        .1
        .into_reader()
        .read_to_string(&mut text)
        .map_err(|e| format!("读取更新响应失败：{e}"))?;
    Ok(text)
}

fn parse_release(raw: &str, agent: ureq::Agent) -> Result<ResolvedRelease, String> {
    let release: GitHubRelease = serde_json::from_str(raw)
        .map_err(|_| "更新服务器返回了无效的 Release 数据。".to_string())?;
    if release.draft || release.prerelease {
        return Err("最新 Release 不是正式版本。".into());
    }
    let version = normalize_version(&release.tag_name)
        .ok_or_else(|| "Release 标签必须为 vX.Y.Z。".to_string())?;
    let expected = installer_asset_name(&version);
    let mut assets = release
        .assets
        .iter()
        .filter(|asset| asset.name == expected)
        .cloned();
    let asset = assets
        .next()
        .ok_or_else(|| format!("Release 缺少唯一的 EXE 更新包：{expected}"))?;
    if assets.next().is_some() || asset.size == 0 || asset.browser_download_url.is_empty() {
        return Err(format!("Release 的 EXE 更新资产无效或重复：{expected}"));
    }
    let checksum_name = format!("{expected}.sha256");
    let mut checksums = release
        .assets
        .iter()
        .filter(|asset| asset.name == checksum_name)
        .cloned();
    let checksum = checksums
        .next()
        .filter(|asset| {
            checksums.next().is_none() && asset.size > 0 && !asset.browser_download_url.is_empty()
        })
        .ok_or_else(|| format!("Release 缺少唯一的校验文件：{checksum_name}"))?;
    Ok(ResolvedRelease {
        version,
        asset,
        checksum,
        notes: release.body,
        agent,
    })
}

fn parse_modelscope_full(raw: &str, agent: ureq::Agent) -> Result<ResolvedRelease, String> {
    let payload = hot::verify_signed_payload(raw)?;
    let release: ModelScopeFullRelease =
        serde_json::from_str(&payload).map_err(|_| "魔搭全量清单格式错误")?;
    if release.protocol_version != 1
        || normalize_version(&release.version).as_deref() != Some(release.version.as_str())
        || release.size == 0
        || release.sha256.len() != 64
        || !release.sha256.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err("魔搭全量清单版本或安装包信息无效。".into());
    }
    let version = release.version;
    let name = installer_asset_name(&version);
    let path = format!("installers/{version}");
    Ok(ResolvedRelease {
        version,
        asset: GitHubAsset {
            browser_download_url: hot::modelscope_file(&format!("{path}/{name}")),
            name: name.clone(),
            size: release.size,
            digest: format!("sha256:{}", release.sha256),
        },
        checksum: GitHubAsset {
            name: format!("{name}.sha256"),
            browser_download_url: hot::modelscope_file(&format!("{path}/SHA256SUMS.txt")),
            size: 0,
            digest: String::new(),
        },
        notes: release.notes,
        agent,
    })
}

fn published_modelscope_full(settings: &UpdateSettings) -> Result<Option<ResolvedRelease>, String> {
    let url = hot::modelscope_file("public/full.json");
    let mut last_error = None;
    for agent in update_agents(settings)? {
        let mut response = match agent.get(&url).header("User-Agent", "SHIYIN-AI-Updater").call() {
            Ok(response) => response,
            Err(ureq::Error::StatusCode(404)) => return Ok(None),
            Err(error) => {
                last_error = Some(error.to_string());
                continue;
            }
        };
        const MAX_BYTES: u64 = 64 * 1024;
        let mut raw = String::new();
        response.body_mut().as_reader().take(MAX_BYTES + 1).read_to_string(&mut raw)
            .map_err(|_| "读取魔搭全量更新清单失败")?;
        if raw.len() as u64 > MAX_BYTES {
            return Err("魔搭全量更新清单过大。".into());
        }
        return parse_modelscope_full(&raw, agent).map(Some);
    }
    Err(format!("魔搭全量更新源不可用：{}", last_error.unwrap_or_default()))
}

fn resolve_release(data: &Path, settings: &UpdateSettings) -> Result<Option<ResolvedRelease>, String> {
    let lan = if settings.lan_update_enabled { published_lan_full(settings)? } else { None };
    if lan.as_ref().is_some_and(|release| version_is_newer(&release.version, env!("CARGO_PKG_VERSION"))) {
        return Ok(lan);
    }
    match published_modelscope_full(settings) {
        Ok(Some(release)) => return Ok(Some(release)),
        Ok(None) => {}
        Err(error) => {
            if settings.lan_update_enabled && lan.is_none() {
                return Err(error);
            }
            log(data, &error);
        }
    }
    if settings.lan_update_enabled {
        return Ok(lan);
    }
    for agent in update_agents(settings)? {
        if let Ok(raw) = fetch_text(&agent, RELEASE_API_URL) {
            return parse_release(&raw, agent).map(Some);
        }
    }
    Err("无法连接更新服务器。请检查网络或代理设置后重试。".into())
}

fn published_lan_full(settings: &UpdateSettings) -> Result<Option<ResolvedRelease>, String> {
    let agent=build_lan_update_agent();
    let url=format!("{}/update/manifest.json",settings.lan_update_url);
    let raw=match fetch_text(&agent,&url){Ok(raw)=>raw,Err(_)=>return Ok(None)};
    let release=parse_release(&raw,agent)?;
    let prefix=format!("{}/update/files/",settings.lan_update_url);
    if !release.asset.browser_download_url.starts_with(&prefix) || !release.checksum.browser_download_url.starts_with(&prefix){return Err("局域网全量包地址越界".into());}
    Ok(Some(release))
}

fn sha256(path: &Path) -> Result<String, String> {
    let mut file = File::open(path).map_err(|e| format!("无法读取更新文件：{e}"))?;
    let mut hash = Sha256::new();
    let mut buffer = [0u8; 131072];
    loop {
        let count = file.read(&mut buffer).map_err(|e| e.to_string())?;
        if count == 0 {
            break;
        }
        hash.update(&buffer[..count]);
    }
    Ok(format!("{:x}", hash.finalize()))
}

fn checksum_value(raw: &str, expected_name: &str) -> Result<String, String> {
    let fields: Vec<&str> = raw.split_whitespace().collect();
    if fields.len() != 2
        || fields[1] != expected_name
        || fields[0].len() != 64
        || !fields[0].chars().all(|c| c.is_ascii_hexdigit())
    {
        return Err("Release 校验文件格式或资产名不正确。".into());
    }
    Ok(fields[0].to_ascii_lowercase())
}

fn pending_valid(data: &Path, pending: &PendingUpdate) -> bool {
    if pending.kind == "hot" { return hot::pending_valid(data, pending); }
    let path = Path::new(&pending.asset_path);
    path.is_file()
        && path.file_name().and_then(|name| name.to_str()) == Some(pending.asset_name.as_str())
        && pending.asset_name == installer_asset_name(&pending.version)
        && pending.asset_name.to_ascii_lowercase().ends_with(".exe")
        && path
            .metadata()
            .map(|meta| meta.len() == pending.size)
            .unwrap_or(false)
        && sha256(path)
            .map(|value| value.eq_ignore_ascii_case(&pending.sha256))
            .unwrap_or(false)
        && version_is_newer(&pending.version, env!("CARGO_PKG_VERSION"))
        && pending_path(data).is_file()
}

fn info(release: &ResolvedRelease, downloaded: bool) -> UpdateInfo {
    UpdateInfo {
        source: if release.asset.browser_download_url.starts_with("https://modelscope.cn/") {
            "魔搭"
        } else if release.asset.browser_download_url.starts_with("https://github.com/") {
            "GitHub"
        } else {
            "局域网"
        }.into(),
        kind: "full".into(),
        current_version: env!("CARGO_PKG_VERSION").into(),
        latest_version: release.version.clone(),
        available: version_is_newer(&release.version, env!("CARGO_PKG_VERSION")),
        downloaded,
        asset_name: release.asset.name.clone(),
        asset_size: release.asset.size,
        release_notes: release.notes.clone(),
        message: String::new(),
        continuation: false,
        plan_target: release.version.clone(),
    }
}

fn no_full_update(data: &Path) -> UpdateInfo {
    let current = env!("CARGO_PKG_VERSION");
    let target = active_catchup_target(data);
    UpdateInfo {
        source: String::new(),
        kind: "full".into(),
        current_version: current.into(),
        latest_version: current.into(),
        available: false,
        downloaded: false,
        asset_name: String::new(),
        asset_size: 0,
        release_notes: String::new(),
        message: "暂无新的软件更新".into(),
        continuation: target.is_some(),
        plan_target: target.unwrap_or_default(),
    }
}

fn download_release(data: &Path, release: &ResolvedRelease) -> Result<(), String> {
    let expected_hash = checksum_value(
        &fetch_text(&release.agent, &release.checksum.browser_download_url)?,
        &release.asset.name,
    )?;
    if let Some(digest) = release.asset.digest.strip_prefix("sha256:") {
        if !digest.eq_ignore_ascii_case(&expected_hash) {
            return Err("安装包摘要与校验文件不一致。".into());
        }
    }
    let directory = update_dir(data).join("downloads");
    fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
    let destination = directory.join(&release.asset.name);
    if !(destination.is_file()
        && destination
            .metadata()
            .map(|meta| meta.len() == release.asset.size)
            .unwrap_or(false)
        && sha256(&destination)? == expected_hash)
    {
        let part = destination.with_extension("part");
        let _ = fs::remove_file(&destination);
        hot::download_blob(
            &release.agent,
            &release.asset.browser_download_url,
            &part,
            release.asset.size,
            &expected_hash,
            &release.asset.name,
        )?;
        fs::rename(&part, &destination).map_err(|e| e.to_string())?;
    }
    save_pending(
        data,
        &PendingUpdate {
            kind: "full".into(),
            version: release.version.clone(),
            asset_name: release.asset.name.clone(),
            asset_path: destination.display().to_string(),
            sha256: expected_hash,
            size: release.asset.size,
            deferred: false,
        },
    )
}

fn acquire_lock(update_busy: &Mutex<bool>) -> Result<MutexGuard<'_, bool>, String> {
    let mut lock = update_busy
        .lock()
        .map_err(|_| "更新任务状态异常。".to_string())?;
    if *lock {
        return Err("已有更新任务正在执行。".into());
    }
    *lock = true;
    Ok(lock)
}

fn release_lock(mut lock: MutexGuard<'_, bool>) {
    *lock = false;
}

#[tauri::command]
pub fn get_update_settings(state: State<'_, DesktopState>) -> UpdateSettings {
    load_settings(&state.data_root)
}

#[tauri::command]
pub fn save_update_settings(
    settings: UpdateSettings,
    state: State<'_, DesktopState>,
) -> Result<UpdateSettings, String> {
    let settings = normalize_settings(settings)?;
    save_settings_file(&state.data_root, &settings)?;
    Ok(settings)
}

// 检查和下载共享选择顺序。发现新版安装器时不再访问热更新目录。
fn select_update<F, H>(
    full: Result<Option<F>, String>,
    newer: impl FnOnce(&F) -> bool,
    hot: impl FnOnce() -> Result<Option<H>, String>,
) -> Result<(Option<F>, Option<H>), String> {
    if let Ok(Some(release)) = &full {
        if newer(release) {
            return Ok((full?, None));
        }
    }
    if let Some(update) = hot()? {
        return Ok((None, Some(update)));
    }
    Ok((full?, None))
}

fn resolve_update(data: &Path, settings: &UpdateSettings)
    -> Result<(Option<ResolvedRelease>, Option<(hot::Manifest, String, String)>), String>
{
    select_update(
        resolve_release(data, settings),
        |release| version_is_newer(&release.version, env!("CARGO_PKG_VERSION")),
        || hot::check(data, settings),
    )
}

#[tauri::command]
pub async fn check_for_update(state: State<'_, DesktopState>) -> Result<UpdateInfo, String> {
    let data_root = state.data_root.clone();
    let update_busy = Arc::clone(&state.update_busy);
    tauri::async_runtime::spawn_blocking(move || {
        let lock = acquire_lock(&update_busy)?;
        let result = (|| {
            let settings = load_settings(&data_root);
            if settings.update_policy == DISABLED {
                return Err("自动更新已在设置中关闭。".into());
            }
            let continuation = active_catchup_target(&data_root).is_some();
            let (full, hot_update) = resolve_update(&data_root, &settings)?;
            if let Some((manifest, _, base)) = hot_update {
                let downloaded = load_pending(&data_root).is_some_and(|p| p.kind == "hot" && p.version == manifest.version && hot::pending_valid(&data_root, &p));
                return Ok(hot::information(&manifest, &base, downloaded, continuation));
            }
            let Some(release) = full else {
                return Ok(no_full_update(&data_root));
            };
            let downloaded = load_pending(&data_root).is_some_and(|pending| {
                pending.kind == "full"
                    && pending.version == release.version
                    && pending.size == release.asset.size
                    && release.asset.digest.strip_prefix("sha256:").is_none_or(|sha| sha.eq_ignore_ascii_case(&pending.sha256))
                    && pending_valid(&data_root, &pending)
            });
            Ok(info(&release, downloaded))
        })();
        release_lock(lock);
        if let Err(error) = &result {
            log(&data_root, &format!("检查更新失败：{error}"));
        }
        result
    })
    .await
    .map_err(|error| format!("更新后台任务异常：{error}"))?
}

#[tauri::command]
pub async fn download_update(state: State<'_, DesktopState>) -> Result<UpdateInfo, String> {
    let data_root = state.data_root.clone();
    let install_root = state.portable_root.clone();
    let update_busy = Arc::clone(&state.update_busy);
    tauri::async_runtime::spawn_blocking(move || {
        let lock = acquire_lock(&update_busy)?;
        let result = (|| {
            let settings = load_settings(&data_root);
            if settings.update_policy == DISABLED {
                return Err("自动更新已在设置中关闭。".into());
            }
            let (full, hot_update) = resolve_update(&data_root, &settings)?;
            if let Some((manifest, raw, base)) = hot_update {
                activate_catchup(&data_root, &manifest.plan_target, &manifest.version)?;
                hot::download(&install_root, &data_root, &manifest, &raw, &base)?;
                return Ok(hot::information(&manifest, &base, true, true));
            }
            let Some(release) = full else {
                return Ok(no_full_update(&data_root));
            };
            let available = version_is_newer(&release.version, env!("CARGO_PKG_VERSION"));
            if available {
                download_release(&data_root, &release)?;
            }
            Ok(info(&release, available))
        })();
        release_lock(lock);
        if let Err(error) = &result {
            log(&data_root, &format!("下载更新失败：{error}"));
        }
        result
    })
    .await
    .map_err(|error| format!("更新后台任务异常：{error}"))?
}

#[tauri::command]
pub fn defer_downloaded_update(state: State<'_, DesktopState>) -> Result<(), String> {
    let mut pending =
        load_pending(&state.data_root).ok_or_else(|| "尚未下载可安装的更新。".to_string())?;
    if !pending_valid(&state.data_root, &pending) {
        clear_pending(&state.data_root);
        return Err("缓存的更新包无效，已清理。".into());
    }
    pending.deferred = true;
    save_pending(&state.data_root, &pending)
}

#[tauri::command]
pub fn apply_downloaded_update(
    app: AppHandle,
    state: State<'_, DesktopState>,
) -> Result<(), String> {
    let pending =
        load_pending(&state.data_root).ok_or_else(|| "尚未下载可安装的更新。".to_string())?;
    if !pending_valid(&state.data_root, &pending) {
        clear_pending(&state.data_root);
        return Err("缓存的更新包无效，已清理。".into());
    }
    launch_helper(
        &state.portable_root,
        &state.data_root,
        &pending,
        std::process::id(),
    )?;
    stop_backend(&app);
    app.exit(0);
    Ok(())
}

fn launch_helper(
    root: &Path,
    data: &Path,
    pending: &PendingUpdate,
    old_pid: u32,
) -> Result<(), String> {
    let current = std::env::current_exe().map_err(|e| format!("无法定位更新器：{e}"))?;
    let helper_dir = update_dir(data).join("helper");
    fs::create_dir_all(&helper_dir).map_err(|e| e.to_string())?;
    let helper = helper_dir.join(format!("SHIYIN-AI-updater-{}.exe", Uuid::new_v4()));
    fs::copy(current, &helper).map_err(|e| format!("无法准备独立更新器：{e}"))?;
    let session_id = format!("update_{}", Uuid::new_v4());
    let mut command = command_without_console(&helper);
    command.args([
        "--run-update-session",
        &format!("--session-id={session_id}"),
        &format!("--root={}", root.display()),
        &format!("--data={}", data.display()),
        &format!("--update-installer={}", pending.asset_path),
        &format!("--version={}", pending.version),
        &format!("--sha256={}", pending.sha256),
        &format!("--old-pid={old_pid}"),
        &format!("--kind={}", pending.kind),
    ]);
    let write_probe = root.join(format!(".update-write-probe-{}", Uuid::new_v4()));
    let writable = File::create(&write_probe).is_ok();
    let _ = fs::remove_file(&write_probe);
    if !writable && pending.kind == "hot" {
        let arguments: Vec<String> = command.get_args().map(|a| a.to_string_lossy().into_owned()).collect();
        let status = command_without_console("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", r#"$ErrorActionPreference='Stop'; $a=(($env:SHIYIN_HELPER_ARGS | ConvertFrom-Json) | ForEach-Object { '"' + $_.Replace('"','\"') + '"' }) -join ' '; Start-Process -FilePath $env:SHIYIN_HELPER_EXE -ArgumentList $a -WorkingDirectory $env:SHIYIN_HELPER_ROOT -WindowStyle Hidden -Verb RunAs | Out-Null"#])
            .env("SHIYIN_HELPER_ARGS", serde_json::to_string(&arguments).map_err(|e|e.to_string())?)
            .env("SHIYIN_HELPER_EXE", &helper).env("SHIYIN_HELPER_ROOT", root)
            .status().map_err(|e|e.to_string())?;
        if !status.success() { return Err("没有获得更新应用文件所需的管理员权限，当前软件保持运行。".into()); }
        return Ok(());
    }
    command
        .current_dir(root)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("无法启动独立更新器：{e}"))?;
    Ok(())
}

fn command_without_console(program: impl AsRef<OsStr>) -> Command {
    let mut command = Command::new(program);
    command.creation_flags(CREATE_NO_WINDOW);
    command
}

pub fn apply_pending_update_on_startup() -> bool {
    let Ok(root) = discover_portable_root() else {
        return false;
    };
    let data = root.join("data");
    let Some(pending) = load_pending(&data) else {
        return false;
    };
    if !pending.deferred {
        return false;
    }
    if !pending_valid(&data, &pending) {
        clear_pending(&data);
        return false;
    }
    launch_helper(&root, &data, &pending, std::process::id()).is_ok()
}

fn value(arguments: &[String], name: &str) -> Option<String> {
    arguments
        .iter()
        .find_map(|argument| argument.strip_prefix(name).map(str::to_string))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInstallSession {
    #[serde(default = "full_kind")]
    pub kind: String,
    pub session_id: String,
    pub version: String,
    pub installer_path: String,
    pub install_root: String,
    pub data_root: String,
    pub sha256: String,
    pub old_pid: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateProgress {
    step_index: u8,
    progress_percent: u8,
    step_label: String,
    message: String,
    substep: String,
    is_error: bool,
    is_success: bool,
}

pub struct UpdateSessionState {
    session: Mutex<Option<UpdateInstallSession>>,
}

fn parse_update_session_args(arguments: &[String]) -> Option<UpdateInstallSession> {
    if !arguments
        .iter()
        .any(|argument| argument == "--run-update-session")
    {
        return None;
    }
    Some(UpdateInstallSession {
        kind: value(arguments, "--kind=").unwrap_or_else(full_kind),
        session_id: value(arguments, "--session-id=")?,
        version: value(arguments, "--version=")?,
        installer_path: value(arguments, "--update-installer=")?,
        install_root: value(arguments, "--root=")?,
        data_root: value(arguments, "--data=")?,
        sha256: value(arguments, "--sha256=")?,
        old_pid: value(arguments, "--old-pid=")?.parse().ok()?,
    })
}

pub fn run_update_session_window_from_args() -> bool {
    let arguments: Vec<String> = std::env::args().collect();
    if hot::cli(&arguments) { return true; }
    let Some(session) = parse_update_session_args(&arguments) else {
        return false;
    };
    let data_for_log = PathBuf::from(&session.data_root);
    let data_for_log_setup = data_for_log.clone();
    let result = tauri::Builder::default()
        .manage(UpdateSessionState {
            session: Mutex::new(Some(session)),
        })
        .setup(move |app| {
            WebviewWindowBuilder::new(app, "update", WebviewUrl::App("updater.html".into()))
                .title("SHIYIN AI 正在更新")
                .inner_size(760.0, 500.0)
                .min_inner_size(640.0, 460.0)
                .build()
                .map_err(|error| {
                    Box::new(std::io::Error::other(error.to_string())) as Box<dyn std::error::Error>
                })?;
            log(
                &data_for_log_setup,
                "更新窗口已打开，等待页面注册进度监听器。",
            );
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![run_update_session])
        .run(tauri::generate_context!());
    if let Err(error) = result {
        log(&data_for_log, &format!("更新窗口启动失败：{error}"));
        MessageDialog::new()
            .set_level(MessageLevel::Error)
            .set_title("SHIYIN AI 更新失败")
            .set_description(&format!("无法打开独立更新器：{error}"))
            .set_buttons(MessageButtons::Ok)
            .show();
    }
    true
}

#[tauri::command]
pub fn run_update_session(
    app: AppHandle,
    state: State<'_, UpdateSessionState>,
) -> Result<(), String> {
    let session = state
        .session
        .lock()
        .map_err(|_| "更新会话状态异常。".to_string())?
        .take()
        .ok_or_else(|| "更新会话已经启动。".to_string())?;
    let log_data = PathBuf::from(&session.data_root);
    log(&log_data, "页面已请求启动更新会话，安装任务即将进入后台。");
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(error) = run_installer_session(&app, &session) {
            emit_progress(
                &app,
                2,
                PROGRESS_INSTALLER_STARTING,
                "更新失败",
                &error,
                "请重新打开软件后重试。",
                true,
                false,
            );
            log(&log_data, &format!("更新失败：{error}"));
        }
    });
    Ok(())
}

fn emit_progress(
    app: &AppHandle,
    step_index: u8,
    progress_percent: u8,
    step_label: &str,
    message: &str,
    substep: &str,
    is_error: bool,
    is_success: bool,
) {
    let _ = app.emit(
        "update-progress",
        UpdateProgress {
            step_index,
            progress_percent,
            step_label: step_label.to_string(),
            message: message.to_string(),
            substep: substep.to_string(),
            is_error,
            is_success,
        },
    );
}

fn run_installer_session(app: &AppHandle, session: &UpdateInstallSession) -> Result<(), String> {
    if session.kind == "hot" { return hot::session(app, session); }
    let data = Path::new(&session.data_root);
    let installer = Path::new(&session.installer_path);
    let root = Path::new(&session.install_root);
    emit_progress(
        app,
        0,
        PROGRESS_PREPARE_START,
        "准备安装",
        "正在准备独立更新器会话…",
        "",
        false,
        false,
    );
    log(
        data,
        &format!("准备安装 v{}，会话 {}", session.version, session.session_id),
    );
    if !installer.is_file()
        || !root.is_dir()
        || !version_is_newer(&session.version, env!("CARGO_PKG_VERSION"))
        || sha256(installer)? != session.sha256.to_ascii_lowercase()
        || installer.file_name().and_then(|name| name.to_str())
            != Some(installer_asset_name(&session.version).as_str())
    {
        return Err("更新会话校验失败，未修改当前软件。".into());
    }
    emit_progress(
        app,
        0,
        PROGRESS_PREPARE_VERIFIED,
        "准备安装",
        "安装包校验完成，正在准备更新环境…",
        "已确认版本、文件名和 SHA-256 校验值。",
        false,
        false,
    );

    emit_progress(
        app,
        1,
        PROGRESS_WAITING_OLD_PROCESS,
        "关闭旧版本",
        "正在等待旧版本退出…",
        "主程序即将关闭，更新窗口会继续完成安装。",
        false,
        false,
    );
    wait_for_exit_with_timeout(session.old_pid, Duration::from_secs(120))?;
    emit_progress(
        app,
        1,
        PROGRESS_OLD_PROCESS_EXITED,
        "关闭旧版本",
        "旧版本已退出，正在交接安装任务…",
        "更新窗口会保持打开，请不要手动关闭。",
        false,
        false,
    );

    let installer_log = update_dir(data)
        .join("sessions")
        .join(&session.session_id)
        .join("installer.log");
    let installer_progress = update_dir(data)
        .join("sessions")
        .join(&session.session_id)
        .join("installer-progress.txt");
    if let Some(parent) = installer_log.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    let _ = fs::remove_file(&installer_progress);
    emit_progress(
        app,
        2,
        PROGRESS_INSTALLER_STARTING,
        "安装新版本",
        "正在启动安装程序…",
        "正在等待安装器回传实时处理进度。",
        false,
        false,
    );
    let installer_command = r#"$installer = $env:SHIYIN_UPDATE_INSTALLER; $root = $env:SHIYIN_UPDATE_ROOT; $log = $env:SHIYIN_UPDATE_INSTALLER_LOG; $progress = $env:SHIYIN_UPDATE_PROGRESS; $arguments = @('/SP-', '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/NOCANCEL', '/CLOSEAPPLICATIONS', '/FORCECLOSEAPPLICATIONS', ('/DIR="' + $root + '"'), ('/LOG="' + $log + '"'), ('/UPDATEPROGRESS="' + $progress + '"')); $p = Start-Process -FilePath $installer -ArgumentList $arguments -Verb RunAs -Wait -PassThru; exit $p.ExitCode"#;
    let mut installer_process = command_without_console("powershell.exe")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            installer_command,
        ])
        .env("SHIYIN_UPDATE_INSTALLER", installer)
        .env("SHIYIN_UPDATE_ROOT", root)
        .env("SHIYIN_UPDATE_INSTALLER_LOG", &installer_log)
        .env("SHIYIN_UPDATE_PROGRESS", &installer_progress)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| format!("无法启动安装程序：{error}"))?;
    let mut last_progress = None;
    let mut latest_percent = PROGRESS_INSTALLER_STARTING;
    let mut waiting_percent = PROGRESS_INSTALLER_STARTING;
    let mut next_waiting_progress = Instant::now() + Duration::from_millis(900);
    let exit_code = loop {
        if let Some(percent) = emit_installer_progress(app, &installer_progress, &mut last_progress)
        {
            latest_percent = percent;
        } else if last_progress.is_none()
            && waiting_percent < PROGRESS_INSTALLER_WAITING_LIMIT
            && Instant::now() >= next_waiting_progress
        {
            waiting_percent = waiting_percent.saturating_add(1);
            latest_percent = waiting_percent;
            emit_progress(
                app,
                2,
                waiting_percent,
                "安装新版本",
                "安装程序正在接管更新…",
                "正在等待安装器回传实时处理进度。",
                false,
                false,
            );
            next_waiting_progress = Instant::now() + Duration::from_millis(900);
        }
        match installer_process
            .try_wait()
            .map_err(|error| format!("无法读取安装程序状态：{error}"))?
        {
            Some(status) => {
                if let Some(percent) =
                    emit_installer_progress(app, &installer_progress, &mut last_progress)
                {
                    latest_percent = percent;
                }
                break status.code().unwrap_or(1);
            }
            None => thread::sleep(Duration::from_millis(120)),
        }
    };
    if exit_code != 0 {
        let message = format!("安装程序退出码：{exit_code}");
        log(data, &message);
        emit_progress(
            app,
            2,
            latest_percent,
            "安装新版本",
            &message,
            "请重新打开软件后重试。",
            true,
            false,
        );
        return Err(message);
    }

    repair_start_menu_shortcuts(root, data);
    emit_progress(
        app,
        3,
        PROGRESS_STARTING_NEW_APP,
        "启动新版本",
        "安装完成，正在启动新版本…",
        "正在等待新版主程序可用。",
        false,
        false,
    );
    let app_exe = root.join("SHIYIN AI.exe");
    let deadline = Instant::now() + Duration::from_secs(30);
    while !app_exe.is_file() && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(300));
    }
    if !app_exe.is_file() {
        return Err("安装完成但未找到新版主程序。".into());
    }
    thread::sleep(Duration::from_millis(800));
    Command::new(&app_exe)
        .current_dir(root)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| format!("更新完成但无法重启新版：{error}"))?;
    let _ = fs::remove_file(pending_path(data));
    cleanup_update_cache(data, &session.version, None);
    emit_progress(
        app,
        4,
        PROGRESS_DONE,
        "完成",
        &format!("已启动 v{}", session.version),
        "更新完成。",
        false,
        true,
    );
    thread::sleep(Duration::from_millis(900));
    app.exit(0);
    Ok(())
}

fn read_installer_progress(path: &Path) -> Option<(u64, u64)> {
    let raw = fs::read_to_string(path).ok()?;
    let mut fields = raw.trim().split('|');
    let current = fields.next()?.parse::<u64>().ok()?;
    let total = fields.next()?.parse::<u64>().ok()?;
    (total > 0 && current <= total).then_some((current, total))
}

fn emit_installer_progress(
    app: &AppHandle,
    path: &Path,
    last_progress: &mut Option<(u64, u64)>,
) -> Option<u8> {
    let (current, total) = read_installer_progress(path)?;
    let percent = progress_percent(current, total);
    let overall_percent = installer_overall_percent(percent);
    if *last_progress != Some((current, total)) {
        *last_progress = Some((current, total));
        emit_progress(
            app,
            2,
            overall_percent,
            "安装新版本",
            "正在安装新版本…",
            &format!("安装器正在处理文件：{current} / {total}"),
            false,
            false,
        );
    }
    Some(overall_percent)
}

fn repair_start_menu_shortcuts(root: &Path, data: &Path) {
    const SHORTCUT_SCRIPT: &str = r#"
$ErrorActionPreference = 'Stop'
$root = $env:SHIYIN_UPDATE_ROOT
$target = Join-Path $root 'SHIYIN AI.exe'
if (-not (Test-Path -LiteralPath $target -PathType Leaf)) { exit 2 }

$shell = New-Object -ComObject WScript.Shell
function Set-Shortcut([string]$Path) {
    $shortcut = $shell.CreateShortcut($Path)
    $shortcut.TargetPath = $target
    $shortcut.WorkingDirectory = $root
    $shortcut.IconLocation = "$target,0"
    $shortcut.Description = 'SHIYIN AI'
    $shortcut.Save()
}
function Try-Set-Shortcut([string]$Path) {
    try {
        Set-Shortcut $Path
        return $true
    }
    catch {
        return $false
    }
}

$commonPrograms = [Environment]::GetFolderPath([Environment+SpecialFolder]::CommonPrograms)
if ([string]::IsNullOrWhiteSpace($commonPrograms)) { exit 3 }
$canonicalPath = Join-Path $commonPrograms 'SHIYIN AI.lnk'
[void](Try-Set-Shortcut $canonicalPath)

$programRoots = @(
    $commonPrograms,
    [Environment]::GetFolderPath([Environment+SpecialFolder]::Programs)
) | Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | Select-Object -Unique

foreach ($programRoot in $programRoots) {
    if (-not (Test-Path -LiteralPath $programRoot -PathType Container)) { continue }
    Get-ChildItem -LiteralPath $programRoot -Filter '*.lnk' -File -Recurse -ErrorAction SilentlyContinue |
        Where-Object { $_.BaseName -in @('SHIYIN AI', 'SHIYIN-AI') -and $_.FullName -ne $canonicalPath } |
        ForEach-Object { [void](Try-Set-Shortcut $_.FullName) }
}

if (-not (Test-Path -LiteralPath $canonicalPath -PathType Leaf)) { exit 4 }
$canonicalShortcut = $shell.CreateShortcut($canonicalPath)
if ($canonicalShortcut.TargetPath -ne $target) { exit 5 }
exit 0
"#;

    let output = command_without_console("powershell.exe")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            SHORTCUT_SCRIPT,
        ])
        .env("SHIYIN_UPDATE_ROOT", root)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output();
    match output {
        Ok(result) if result.status.success() => {
            log(data, "开始菜单快捷方式已注册并校正目标路径。");
        }
        Ok(result) => {
            let detail = String::from_utf8_lossy(&result.stderr);
            log(
                data,
                &format!(
                    "开始菜单快捷方式修复失败，退出码 {:?}：{}",
                    result.status.code(),
                    detail.trim()
                ),
            );
        }
        Err(error) => {
            log(data, &format!("开始菜单快捷方式修复进程启动失败：{error}"));
        }
    }
}

fn progress_percent(current: u64, total: u64) -> u8 {
    current
        .saturating_mul(100)
        .checked_div(total)
        .unwrap_or(0)
        .min(99) as u8
}

fn installer_overall_percent(installer_percent: u8) -> u8 {
    PROGRESS_INSTALLER_BASE
        .saturating_add(
            installer_percent
                .min(99)
                .saturating_mul(PROGRESS_INSTALLER_SPAN)
                / 100,
        )
        .min(PROGRESS_STARTING_NEW_APP.saturating_sub(1))
}

fn log(data: &Path, message: &str) {
    let _ = fs::create_dir_all(update_dir(data));
    if let Ok(mut file) = OpenOptions::new()
        .create(true)
        .append(true)
        .open(update_dir(data).join("updater.log"))
    {
        let _ = writeln!(file, "{message}");
    }
}

fn wait_for_exit_with_timeout(pid: u32, timeout: Duration) -> Result<(), String> {
    let deadline = Instant::now() + timeout;
    loop {
        let output = command_without_console("tasklist")
            .args(["/FI", &format!("PID eq {pid}"), "/FO", "CSV", "/NH"])
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .output()
            .map_err(|e| format!("无法等待旧进程退出：{e}"))?;
        if !String::from_utf8_lossy(&output.stdout).contains(&format!("\"{pid}\"")) {
            return Ok(());
        }
        if Instant::now() >= deadline {
            return Err(format!(
                "旧版本在 {} 秒内未退出，更新已取消。",
                timeout.as_secs()
            ));
        }
        thread::sleep(Duration::from_millis(250));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "需要访问已经发布的魔搭全量索引和安装包"]
    fn modelscope_full_download_when_lan_is_unreachable() {
        let data = std::env::temp_dir().join(format!("shiyin-public-full-test-{}", Uuid::new_v4()));
        let settings = UpdateSettings {
            network_mode: DIRECT.into(),
            lan_update_enabled: true,
            lan_update_url: "http://127.0.0.1:1".into(),
            ..UpdateSettings::default()
        };
        let expected = std::env::var("SHIYIN_TEST_PUBLIC_FULL_VERSION").unwrap();
        let release = resolve_release(&data, &settings).unwrap().unwrap();
        assert_eq!(release.version, expected);
        assert!(release.asset.browser_download_url.starts_with("https://modelscope.cn/"));
        assert!(release.asset.digest.starts_with("sha256:"));
        let raw = fetch_text(&release.agent, &hot::modelscope_file("public/full.json")).unwrap();
        let mut envelope: serde_json::Value = serde_json::from_str(&raw).unwrap();
        envelope["payload"] = format!("{} ", envelope["payload"].as_str().unwrap()).into();
        assert!(parse_modelscope_full(&envelope.to_string(), release.agent.clone()).is_err());
        download_release(&data, &release).unwrap();
        let pending = load_pending(&data).unwrap();
        assert_eq!(pending.version, expected);
        assert_eq!(pending.size, release.asset.size);
        assert_eq!(format!("sha256:{}", pending.sha256), release.asset.digest);
        fs::remove_dir_all(data).unwrap();
    }
    #[test]
    fn full_baseline_precedes_hot_and_allows_fallback() {
        let select = |full, hot| select_update(full, |v| *v > 36, || Ok(hot));
        assert_eq!(select(Ok(Some(37)), Some(1)).unwrap(), (Some(37), None));
        assert_eq!(select(Ok(Some(36)), Some(1)).unwrap(), (None, Some(1)));
        assert_eq!(select(Ok(None), None).unwrap(), (None, None));
        assert_eq!(select(Err("offline".into()), Some(1)).unwrap(), (None, Some(1)));
        assert!(select(Err("offline".into()), None).is_err());
    }

    #[test]
    fn version_comparison_handles_release_boundaries() {
        assert!(version_is_newer("1.0.74", "1.0.73"));
        assert!(!version_is_newer("1.0.73", "1.0.73"));
        assert!(!version_is_newer("1.0.72", "1.0.73"));
        assert!(!version_is_newer("v1.0", "1.0.73"));
    }
    #[test]
    fn asset_name_is_exact_and_versioned() {
        assert_eq!(installer_asset_name("1.2.3"), "SHIYIN-AI-Setup-1.2.3.exe");
    }
    #[test]
    fn checksum_rejects_wrong_asset_name() {
        assert!(checksum_value(
            "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef  other.exe",
            "expected.exe"
        )
        .is_err());
    }
    #[test]
    fn installer_progress_percentage_is_real_and_bounded() {
        assert_eq!(progress_percent(0, 100), 0);
        assert_eq!(progress_percent(25, 100), 25);
        assert_eq!(progress_percent(999, 1000), 99);
        assert_eq!(progress_percent(1000, 1000), 99);
    }
    #[test]
    fn every_update_policy_and_network_mode_is_valid() {
        for policy in [AUTOMATIC, MANUAL, DISABLED] {
            for network in [AUTOMATIC_PROXY, MANUAL_PROXY, DIRECT] {
                assert!(normalize_settings(UpdateSettings {
                    update_policy: policy.into(),
                    network_mode: network.into(),
                    manual_proxy_url: "127.0.0.1:7890".into(),
                    ..UpdateSettings::default()
                })
                .is_ok());
            }
        }
    }
    #[test]
    fn old_settings_gain_lan_update_defaults_and_invalid_urls_are_rejected() {
        let old = r#"{"updatePolicy":"manual","networkMode":"direct","manualProxyUrl":""}"#;
        let settings: UpdateSettings = serde_json::from_str(old).unwrap();
        assert!(settings.lan_update_enabled);
        assert_eq!(settings.lan_update_url, "http://192.168.0.24:3011");
        assert!(normalize_settings(UpdateSettings {
            lan_update_url: "https://example.com".into(),
            ..UpdateSettings::default()
        })
        .is_err());
    }

    #[test]
    fn hot_update_paths_are_confined_to_replaceable_app_directories() {
        assert_eq!(
            hot_relative_path("app/web/js/canvas.js").unwrap(),
            PathBuf::from("app/web/js/canvas.js")
        );
        assert!(hot_relative_path("SHIYIN AI.exe").is_err());
        assert!(hot_relative_path("app/web/../../data/config/app.json").is_err());
        assert!(hot_relative_path("app\\web\\index.html").is_err());
    }

    #[test]
    fn hot_update_manifest_rejects_duplicate_or_invalid_files() {
        let valid_file = HotUpdateFile {
            path: "app/web/index.html".into(),
            size: 5,
            sha256: "a".repeat(64),
        };
        let mut manifest = HotUpdateManifest {
            protocol_version: 1,
            version: "20260914160000".into(),
            min_desktop_version: env!("CARGO_PKG_VERSION").into(),
            prune_roots: vec!["app/web".into()],
            files: vec![valid_file.clone()],
        };
        assert!(validate_hot_manifest(&manifest).is_ok());
        manifest.files.push(valid_file);
        assert!(validate_hot_manifest(&manifest).is_err());
    }

    #[test]
    fn catchup_plan_persists_until_installed_target_is_reached() {
        let data = std::env::temp_dir().join(format!("shiyin-catchup-test-{}", Uuid::new_v4()));
        activate_catchup(&data, "20990101000000", "20260915120000").unwrap();
        assert_eq!(active_catchup_target(&data).as_deref(), Some("20990101000000"));
        activate_catchup(&data, "20980101000000", "20260915130000").unwrap();
        assert_eq!(load_catchup(&data).unwrap().target_version, "20990101000000");
        let applied = data.join("update/hot/applied.json");
        fs::create_dir_all(applied.parent().unwrap()).unwrap();
        fs::write(&applied, r#"{"version":"20990101000000"}"#).unwrap();
        assert!(active_catchup_target(&data).is_none());
        assert!(!catchup_path(&data).exists());
        assert!(activate_catchup(&data, "invalid", "20260915130000").is_err());
        fs::remove_dir_all(data).unwrap();
    }
}
