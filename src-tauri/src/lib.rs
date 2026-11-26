use arboard::Clipboard;
use rfd::{FileDialog, MessageButtons, MessageDialog, MessageDialogResult, MessageLevel};
use serde::{Deserialize, Serialize};
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
use std::{
    fs::{self, OpenOptions},
    io::{Read, Write},
    net::{TcpListener, UdpSocket},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicU16, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    webview::DownloadEvent,
    AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Shortcut, ShortcutState};
use uuid::Uuid;

#[cfg(target_os = "windows")]
mod updater;
#[cfg(not(target_os = "windows"))]
#[path = "updater_macos.rs"]
mod updater;

#[cfg(target_os = "windows")]
unsafe extern "system" {
    fn GetForegroundWindow() -> *mut std::ffi::c_void;
}

pub fn run_update_session_window_from_args() -> bool {
    updater::run_update_session_window_from_args()
}

const APP_DISPLAY_NAME: &str = concat!("SHIYIN AI V", env!("CARGO_PKG_VERSION"));
const CLOSE_BEHAVIOR_ASK: &str = "ask_on_close";
const CLOSE_BEHAVIOR_TRAY: &str = "minimize_to_tray";
const CLOSE_BEHAVIOR_EXIT: &str = "exit";
const CLOSE_ACTION_MINIMIZE_LABEL: &str = "最小化到托盘";
const CLOSE_ACTION_EXIT_LABEL: &str = "退出软件";

fn boxed_error(message: impl Into<String>) -> Box<dyn std::error::Error> {
    Box::new(std::io::Error::other(message.into()))
}

fn fullscreen_shortcut() -> Shortcut {
    Shortcut::new(None, Code::F11)
}

fn should_toggle_fullscreen(shortcut: &Shortcut, state: ShortcutState, focused: bool) -> bool {
    focused && state == ShortcutState::Pressed && shortcut.id() == fullscreen_shortcut().id()
}

fn is_window_foreground(window: &WebviewWindow) -> bool {
    #[cfg(target_os = "windows")]
    {
        window
            .hwnd()
            .map(|handle| handle.0 == unsafe { GetForegroundWindow() })
            .unwrap_or(false)
    }
    #[cfg(not(target_os = "windows"))]
    {
        window.is_focused().unwrap_or(false)
    }
}

fn toggle_fullscreen(window: &WebviewWindow) -> Result<bool, String> {
    let fullscreen = window
        .is_fullscreen()
        .map_err(|error| format!("读取窗口全屏状态失败：{error}"))?;
    let next_fullscreen = !fullscreen;
    window
        .set_fullscreen(next_fullscreen)
        .map_err(|error| format!("切换窗口全屏状态失败：{error}"))?;
    Ok(next_fullscreen)
}

fn set_fullscreen_shortcut_registration(app: &AppHandle, register: bool) {
    let manager = app.global_shortcut();
    let shortcut = fullscreen_shortcut();
    let is_registered = manager.is_registered(shortcut);
    let result = match (register, is_registered) {
        (true, false) => manager.register(shortcut),
        (false, true) => manager.unregister(shortcut),
        _ => return,
    };
    if let Err(error) = result {
        eprintln!("更新 F11 全屏快捷键注册失败：{error}");
    }
}

fn is_legacy_webview_version_dir(name: &str) -> bool {
    let parts: Vec<&str> = name.split('.').collect();
    parts.len() == 3
        && parts.iter().all(|part| {
            !part.is_empty() && part.chars().all(|character| character.is_ascii_digit())
        })
}

#[cfg(test)]
fn prune_legacy_webview_profiles(webview_root: &Path, active_profile: &Path) {
    let Ok(entries) = fs::read_dir(webview_root) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if !file_type.is_dir() {
            continue;
        }
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            continue;
        };
        if !is_legacy_webview_version_dir(name) {
            continue;
        }
        let path = entry.path();
        if path == active_profile {
            continue;
        }
        // IndexedDB 包含未同步编辑及归档恢复记录，不能按普通浏览器缓存随升级删除。
        if path.join("EBWebView").join("Default").join("IndexedDB").is_dir() {
            continue;
        }
        if path.parent() == Some(webview_root) {
            let _ = fs::remove_dir_all(path);
        }
    }
}

fn prepare_webview_profile(webview_root: &Path, version: &str) -> Result<PathBuf, String> {
    let fixed = webview_root.join("profile");
    if !fixed.exists() {
        fs::create_dir_all(webview_root).map_err(|e| e.to_string())?;
        let current = webview_root.join(version);
        let preferred = if current.is_dir() && !current.is_symlink() {
            current
        } else {
            // 第一次从旧版本升级时沿用最新旧profile，不能按新版本号建空目录丢掉缓存和离线编辑。
            let mut profiles = fs::read_dir(webview_root).map_err(|e| e.to_string())?
                .filter_map(Result::ok)
                .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir() && !kind.is_symlink()))
                .filter_map(|entry| {
                    let name = entry.file_name().to_string_lossy().into_owned();
                    if !is_legacy_webview_version_dir(&name) { return None; }
                    let parts: Option<Vec<u32>> = name.split('.').map(|part| part.parse().ok()).collect();
                    parts.map(|parts| (parts, entry.path()))
                }).collect::<Vec<_>>();
            profiles.sort_by(|a,b| a.0.cmp(&b.0));
            profiles.pop().map(|entry| entry.1).unwrap_or(current)
        };
        if preferred.is_dir() && !preferred.is_symlink() {
            // 原子更名完整保留IndexedDB、缓存及未同步编辑；失败时不另建空配置覆盖旧数据。
            fs::rename(&preferred, &fixed).map_err(|e| format!("无法迁移浏览器配置：{e}"))?;
            let record = serde_json::json!({"source":preferred,"target":fixed,"method":"rename","version":version});
            let _ = fs::write(webview_root.join("profile-migration.json"), record.to_string());
        } else {
            fs::create_dir_all(&fixed).map_err(|e| e.to_string())?;
        }
    }
    // 只隔离浏览器会话恢复文件。IndexedDB、Local/Session Storage及HTTP缓存全部保留。
    let default = fixed.join("EBWebView").join("Default");
    for name in ["Sessions", "Current Session", "Current Tabs", "Last Session", "Last Tabs"] {
        let path = default.join(name);
        if path.exists() && !path.is_symlink() {
            let archive = fixed.join("session-restore-backups");
            fs::create_dir_all(&archive).map_err(|e| e.to_string())?;
            let target = archive.join(name);
            if !target.exists() {
                fs::rename(&path, target).map_err(|e| format!("无法隔离浏览器会话恢复文件：{e}"))?;
            } else if path.is_dir() {
                fs::remove_dir_all(&path).map_err(|e| e.to_string())?;
            } else {
                fs::remove_file(&path).map_err(|e| e.to_string())?;
            }
        }
    }
    Ok(fixed)
}

#[derive(Debug, Clone, Deserialize, Serialize)]
struct AppConfig {
    #[serde(default = "default_host")]
    host: String,
    #[serde(default = "default_port")]
    port: u16,
    #[serde(default)]
    port_defaults_revision: u8,
    #[serde(default = "default_true")]
    lan_enabled: bool,
    #[serde(default = "default_cache")]
    cache_max_bytes: u64,
    #[serde(default = "default_close_behavior")]
    close_behavior: String,
}

fn default_host() -> String {
    "0.0.0.0".to_string()
}
fn default_port() -> u16 {
    7777
}
fn default_true() -> bool {
    true
}
fn default_cache() -> u64 {
    10 * 1024 * 1024 * 1024
}
fn default_close_behavior() -> String {
    CLOSE_BEHAVIOR_ASK.to_string()
}

fn suggested_download_name(url: &tauri::Url, destination: &Path) -> String {
    let candidate = url
        .query_pairs()
        .find_map(|(key, value)| {
            (key == "name" && !value.trim().is_empty()).then(|| value.into_owned())
        })
        .or_else(|| {
            destination
                .file_name()
                .and_then(|value| value.to_str())
                .filter(|value| !value.trim().is_empty())
                .map(str::to_string)
        })
        .or_else(|| {
            url.path_segments()
                .and_then(|mut segments| segments.next_back())
                .filter(|value| !value.trim().is_empty())
                .map(str::to_string)
        })
        .unwrap_or_else(|| "SHIYIN-download".to_string());
    let sanitized: String = candidate
        .chars()
        .map(|character| {
            if character.is_control()
                || matches!(
                    character,
                    '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|'
                )
            {
                '_'
            } else {
                character
            }
        })
        .collect();
    let trimmed = sanitized
        .trim()
        .trim_end_matches(|character| character == '.' || character == ' ');
    let name = if trimmed.is_empty() {
        "SHIYIN-download".to_string()
    } else {
        trimmed.to_string()
    };
    // WebView 的目标名称来自响应头，优先采用服务端确认的格式。
    let extension = destination
        .extension()
        .and_then(|value| value.to_str())
        .map(str::to_string)
        .or_else(|| {
            url.query_pairs().find_map(|(key, value)| {
                if key != "url" {
                    return None;
                }
                let path = value.split(['?', '#']).next().unwrap_or("");
                Path::new(path)
                    .extension()
                    .and_then(|ext| ext.to_str())
                    .map(str::to_string)
            })
        });
    if let Some(extension) = extension {
        let mut corrected = PathBuf::from(name);
        corrected.set_extension(extension);
        corrected.to_string_lossy().into_owned()
    } else {
        name
    }
}

fn download_format(filename: &str) -> Option<(String, String)> {
    let extension = Path::new(filename)
        .extension()?
        .to_str()?
        .to_ascii_lowercase();
    if extension.is_empty() || !extension.chars().all(|value| value.is_ascii_alphanumeric()) {
        return None;
    }
    let label = format!("{} 文件 (*.{})", extension.to_ascii_uppercase(), extension);
    Some((label, extension))
}

fn download_destination(mut path: PathBuf, filename: &str) -> PathBuf {
    if let Some((_, extension)) = download_format(filename) {
        if !path
            .extension()
            .and_then(|value| value.to_str())
            .is_some_and(|value| value.eq_ignore_ascii_case(&extension))
        {
            path.set_extension(extension);
        }
    }
    path
}

fn download_save_dialog(filename: &str) -> FileDialog {
    let mut dialog = FileDialog::new()
        .set_title("保存作品")
        .set_file_name(filename);
    if let Some((label, extension)) = download_format(filename) {
        dialog = dialog.add_filter(&label, &[&extension]);
    }
    dialog
}

fn notify_download_result(webview: &tauri::Webview, url: &tauri::Url, success: bool,
                          cancelled: bool, path: Option<&Path>) {
    let payload = serde_json::json!({
        "type": "desktop.download.finished",
        "url": url.as_str(),
        "success": success,
        "cancelled": cancelled,
        "path": path.map(|value| value.display().to_string()),
    });
    let script = format!(
        "(()=>{{const message={payload};function notify(w){{w.postMessage(message,location.origin);for(const f of w.document.querySelectorAll('iframe')){{try{{notify(f.contentWindow)}}catch(_error){{}}}}}}notify(window);}})();"
    );
    let _ = webview.eval(&script);
}

fn native_download_handler(webview: tauri::Webview, event: DownloadEvent<'_>) -> bool {
    match event {
        DownloadEvent::Requested { url, destination } => {
            let suggested_name = suggested_download_name(&url, destination);
            let Some(path) = download_save_dialog(&suggested_name).save_file() else {
                notify_download_result(&webview, &url, false, true, None);
                return false;
            };
            let corrected = download_destination(path.clone(), &suggested_name);
            if corrected != path && corrected.exists() {
                let answer = MessageDialog::new()
                    .set_title("确认替换文件")
                    .set_description(format!("{} 已存在，是否替换？", corrected.display()))
                    .set_level(MessageLevel::Warning)
                    .set_buttons(MessageButtons::YesNo)
                    .show();
                if answer != MessageDialogResult::Yes {
                    notify_download_result(&webview, &url, false, true, None);
                    return false;
                }
            }
            *destination = corrected;
            true
        }
        DownloadEvent::Finished { url, path, success } => {
            notify_download_result(&webview, &url, success, false, path.as_deref());
            true
        }
        _ => true,
    }
}

#[tauri::command]
fn reveal_canvas_export(path: String) -> Result<(), String> {
    let file = Path::new(&path);
    if !file.is_absolute() || !file.is_file()
        || !file.extension().and_then(|value| value.to_str()).is_some_and(|ext| ext.eq_ignore_ascii_case("zip"))
    {
        return Err("找不到已导出的 ZIP 文件".into());
    }
    #[cfg(target_os = "windows")]
    let mut command = {
        if path.contains('"') {
            return Err("导出路径无效".into());
        }
        let windows = std::env::var_os("SystemRoot").ok_or("找不到 Windows 资源管理器")?;
        let mut explorer = Command::new(PathBuf::from(windows).join("explorer.exe"));
        explorer.raw_arg(format!("/select,\"{}\"", file.display()));
        explorer
    };
    #[cfg(target_os = "macos")]
    let mut command = {
        let mut finder = Command::new("/usr/bin/open");
        finder.arg("-R").arg(file);
        finder
    };
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let mut command = {
        let mut manager = Command::new("xdg-open");
        manager.arg(file.parent().ok_or("找不到导出目录")?);
        manager
    };
    command.spawn().map(|_| ()).map_err(|error| format!("打开导出路径失败：{error}"))
}

#[tauri::command]
fn choose_download_directory() -> Option<String> {
    FileDialog::new()
        .set_title("选择文件保存文件夹")
        .pick_folder()
        .map(|path| path.display().to_string())
}

#[tauri::command]
fn write_download_file(directory: String, filename: String, data: Vec<u8>) -> Result<(), String> {
    let trimmed_name = filename.trim();
    if trimmed_name.is_empty()
        || trimmed_name == "."
        || trimmed_name == ".."
        || trimmed_name.contains('\\')
        || trimmed_name.contains('/')
    {
        return Err("下载文件名无效".to_string());
    }
    let directory_path = PathBuf::from(directory.trim());
    if directory_path.as_os_str().is_empty() || !directory_path.is_dir() {
        return Err("所选保存文件夹不存在".to_string());
    }
    let source_name = Path::new(trimmed_name);
    let stem = source_name
        .file_stem()
        .and_then(|value| value.to_str())
        .filter(|value| !value.is_empty())
        .unwrap_or("download");
    let extension = source_name
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| format!(".{value}"))
        .unwrap_or_default();
    let mut target = directory_path.join(trimmed_name);
    let mut sequence = 2;
    while target.exists() {
        target = directory_path.join(format!("{stem} ({sequence}){extension}"));
        sequence += 1;
    }
    fs::write(target, data).map_err(|error| format!("写入文件失败：{error}"))
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            host: default_host(),
            port: default_port(),
            port_defaults_revision: 1,
            lan_enabled: true,
            cache_max_bytes: default_cache(),
            close_behavior: default_close_behavior(),
        }
    }
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
struct WindowPlacement {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    maximized: bool,
    #[serde(default)]
    scale_factor: f64,
}

struct DesktopState {
    backend: Mutex<Option<Child>>,
    quitting: AtomicBool,
    // 退出流程已开始：先让页面写完未保存的画布，再停止后端。
    exiting: AtomicBool,
    startup_busy: AtomicBool,
    startup_error: Mutex<Option<String>>,
    data_root: PathBuf,
    desktop_token: String,
    port: AtomicU16,
    portable_root: PathBuf,
    update_busy: Arc<Mutex<bool>>,
}

#[derive(Debug, Deserialize)]
struct BackendRuntimeState {
    pid: u32,
    port: u16,
    status: String,
}

fn discover_portable_root() -> Result<PathBuf, String> {
    if let Ok(root) = std::env::var("CANVAS_DEV_ROOT") {
        return Ok(PathBuf::from(root)
            .canonicalize()
            .unwrap_or_else(|_| PathBuf::from(".")));
    }
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let executable_dir = exe
        .parent()
        .map(Path::to_path_buf)
        .ok_or_else(|| "无法定位 SHIYIN AI.exe 所在目录".to_string())?;
    #[cfg(target_os = "macos")]
    if executable_dir.file_name().and_then(|name| name.to_str()) == Some("MacOS") {
        if let Some(resources) = executable_dir
            .parent()
            .map(|contents| contents.join("Resources"))
        {
            return Ok(resources);
        }
    }
    Ok(select_portable_root(&executable_dir, std::env::current_dir().ok().as_deref()))
}

fn select_portable_root(executable_dir: &Path, current_dir: Option<&Path>) -> PathBuf {
    // 安装版必须使用自身组件与data；调用者恰好在源码目录不能改变安装版身份。
    if executable_dir.join("app/backend").is_dir() || executable_dir.join("app/web").is_dir() {
        return executable_dir.to_path_buf();
    }
    if let Some(cwd) = current_dir {
        if cwd.join("backend_entry.py").is_file() {
            return cwd.to_path_buf();
        }
    }
    executable_dir.to_path_buf()
}

fn discover_data_root(portable_root: &Path) -> PathBuf {
    if let Some(configured) = std::env::var_os("CANVAS_DATA_DIR").filter(|value| !value.is_empty())
    {
        return PathBuf::from(configured);
    }
    #[cfg(target_os = "macos")]
    if let Some(home) = std::env::var_os("HOME").filter(|value| !value.is_empty()) {
        return PathBuf::from(home)
            .join("Library")
            .join("Application Support")
            .join("SHIYIN AI");
    }
    portable_root.join("data")
}

fn read_config(data_root: &Path) -> Result<AppConfig, String> {
    let config_dir = data_root.join("config");
    fs::create_dir_all(&config_dir).map_err(|e| format!("无法创建 data/config：{e}"))?;
    let path = config_dir.join("app.json");
    if !path.exists() {
        let value =
            serde_json::to_string_pretty(&AppConfig::default()).map_err(|e| e.to_string())? + "\n";
        fs::write(&path, value).map_err(|e| format!("无法创建 app.json：{e}"))?;
    }
    let raw = fs::read_to_string(&path).map_err(|e| format!("无法读取 app.json：{e}"))?;
    let mut config: AppConfig =
        serde_json::from_str(&raw).map_err(|e| format!("app.json 格式错误：{e}"))?;
    // 旧版 app.json 始终写入当时的默认值。新版已标记的显式端口照常使用。
    if config.port == 3000 && config.port_defaults_revision == 0 {
        config.port = default_port();
    }
    config.close_behavior = normalize_close_behavior(&config.close_behavior);
    Ok(config)
}

fn normalize_close_behavior(value: &str) -> String {
    match value {
        CLOSE_BEHAVIOR_TRAY => CLOSE_BEHAVIOR_TRAY.to_string(),
        CLOSE_BEHAVIOR_EXIT => CLOSE_BEHAVIOR_EXIT.to_string(),
        CLOSE_BEHAVIOR_ASK => CLOSE_BEHAVIOR_ASK.to_string(),
        _ => CLOSE_BEHAVIOR_ASK.to_string(),
    }
}

fn write_close_behavior(data_root: &Path, behavior: &str) -> Result<(), String> {
    let config_dir = data_root.join("config");
    fs::create_dir_all(&config_dir).map_err(|e| format!("无法创建 data/config：{e}"))?;
    let path = config_dir.join("app.json");
    let mut value = if path.exists() {
        let raw = fs::read_to_string(&path).map_err(|e| format!("无法读取 app.json：{e}"))?;
        serde_json::from_str::<serde_json::Value>(&raw).unwrap_or_else(|_| serde_json::json!({}))
    } else {
        serde_json::to_value(AppConfig::default()).map_err(|e| e.to_string())?
    };
    if !value.is_object() {
        value = serde_json::json!({});
    }
    value["close_behavior"] = serde_json::Value::String(normalize_close_behavior(behavior));
    let raw = serde_json::to_string_pretty(&value).map_err(|e| e.to_string())? + "\n";
    fs::write(&path, raw).map_err(|e| format!("无法保存 app.json：{e}"))
}

fn port_owner(port: u16) -> String {
    #[cfg(not(target_os = "windows"))]
    {
        let filter = format!("-iTCP:{port}");
        return command_stdout(
            "lsof",
            &["-nP", &filter, "-sTCP:LISTEN"],
            Duration::from_secs(2),
        )
        .and_then(|output| output.lines().nth(1).map(str::to_string))
        .unwrap_or_else(|| "未知进程".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        let Some(text) = command_stdout("netstat", &["-ano", "-p", "tcp"], Duration::from_secs(2))
        else {
            return "未知进程".to_string();
        };
        let needle = format!(":{port}");
        for line in text
            .lines()
            .filter(|line| line.contains(&needle) && line.contains("LISTENING"))
        {
            if let Some(pid) = line.split_whitespace().last() {
                let filter = format!("PID eq {pid}");
                let name = command_stdout(
                    "tasklist",
                    &["/FI", &filter, "/FO", "CSV", "/NH"],
                    Duration::from_secs(2),
                )
                .unwrap_or_default()
                .trim()
                .to_string();
                return format!("PID {pid} {name}");
            }
        }
        "未知进程".to_string()
    }
}

fn command_stdout(program: &str, args: &[&str], timeout: Duration) -> Option<String> {
    let mut child = Command::new(program)
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let deadline = Instant::now() + timeout;
    loop {
        if child.try_wait().ok().flatten().is_some() {
            let mut bytes = Vec::new();
            child.stdout.take()?.read_to_end(&mut bytes).ok()?;
            return Some(String::from_utf8_lossy(&bytes).into_owned());
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return None;
        }
        thread::sleep(Duration::from_millis(25));
    }
}

fn rotate_log(path: &Path, max_bytes: u64, backups: u8) {
    if path
        .metadata()
        .map(|metadata| metadata.len() <= max_bytes)
        .unwrap_or(true)
    {
        return;
    }
    let oldest = path.with_extension(format!("log.{backups}"));
    let _ = fs::remove_file(oldest);
    for number in (1..backups).rev() {
        let source = path.with_extension(format!("log.{number}"));
        let target = path.with_extension(format!("log.{}", number + 1));
        if source.exists() {
            let _ = fs::rename(source, target);
        }
    }
    let _ = fs::rename(path, path.with_extension("log.1"));
}

fn port_available(port: u16) -> bool {
    // Windows 允许 127.0.0.1 与 0.0.0.0 同时存在监听器；只检查通配地址
    // 会让桌面 sidecar 与源码后端并存，随后 WebView 可能命中错误的数据目录。
    !["0.0.0.0", "127.0.0.1"]
        .iter()
        .any(|address| TcpListener::bind((*address, port)).is_err())
}

fn launch_port(preferred_port: u16) -> u16 {
    if port_available(preferred_port) {
        preferred_port
    } else {
        // 端口 0 由操作系统在绑定时原子地替换为一个可用临时端口，避免探测后到
        // sidecar 真正监听之间被其他进程抢占。实际端口会由 backend.json 回传。
        eprintln!(
            "首选端口 {preferred_port} 已被占用（{}），将使用系统分配的临时端口",
            port_owner(preferred_port)
        );
        0
    }
}

#[cfg(target_os = "windows")]
fn source_python_executable(
    root: &Path,
    configured: Option<&std::ffi::OsStr>,
    path_env: Option<&std::ffi::OsStr>,
) -> Result<PathBuf, String> {
    let bundled = root.join("python").join("python.exe");
    if bundled.is_file() {
        return Ok(bundled);
    }
    if let Some(value) = configured.filter(|value| !value.is_empty()) {
        let candidate = PathBuf::from(value);
        if candidate.is_file() {
            return candidate.canonicalize().map_err(|error| error.to_string());
        }
        return Err(format!(
            "CANVAS_PYTHON_EXECUTABLE 指向的 Python 不存在：{}",
            candidate.display()
        ));
    }
    if let Some(value) = path_env {
        for directory in std::env::split_paths(value) {
            let candidate = directory.join("python.exe");
            if candidate.is_file() {
                return Ok(candidate);
            }
        }
    }
    Err("源码运行缺少 Python；请安装 Python 并加入 PATH，或设置 CANVAS_PYTHON_EXECUTABLE".to_string())
}

fn spawn_backend(
    root: &Path,
    data_root: &Path,
    config: &AppConfig,
    token: &str,
) -> Result<Child, String> {
    let packaged_app_root = root.join("app");
    let packaged_name = if cfg!(target_os = "windows") {
        "canvas-backend.exe"
    } else {
        "canvas-backend"
    };
    let packaged = packaged_app_root
        .join("backend")
        .join("canvas-backend")
        .join(packaged_name);
    let app_root = if packaged.is_file() {
        packaged_app_root
    } else {
        root.to_path_buf()
    };
    let parent_pid = std::process::id().to_string();
    let common = [
        "--data-dir".to_string(),
        data_root.display().to_string(),
        "--app-root".to_string(),
        app_root.display().to_string(),
        "--portable-root".to_string(),
        root.display().to_string(),
        "--host".to_string(),
        if config.lan_enabled {
            config.host.clone()
        } else {
            "127.0.0.1".to_string()
        },
        "--port".to_string(),
        config.port.to_string(),
        "--desktop-token".to_string(),
        token.to_string(),
        "--parent-pid".to_string(),
        parent_pid,
        "--runtime-mode".to_string(),
        "desktop".to_string(),
    ];
    let logs = data_root.join("logs");
    fs::create_dir_all(&logs).map_err(|e| e.to_string())?;
    let stdout_path = logs.join("backend.stdout.log");
    let stderr_path = logs.join("backend.stderr.log");
    rotate_log(&stdout_path, 10 * 1024 * 1024, 5);
    rotate_log(&stderr_path, 10 * 1024 * 1024, 5);
    let stdout = OpenOptions::new()
        .create(true)
        .append(true)
        .open(stdout_path)
        .map_err(|e| e.to_string())?;
    let stderr = OpenOptions::new()
        .create(true)
        .append(true)
        .open(stderr_path)
        .map_err(|e| e.to_string())?;
    let mut command;
    if packaged.is_file() {
        command = Command::new(packaged);
        command.args(&common);
    } else {
        let entry = root.join("backend_entry.py");
        #[cfg(target_os = "windows")]
        let python = source_python_executable(
            root,
            std::env::var_os("CANVAS_PYTHON_EXECUTABLE").as_deref(),
            std::env::var_os("PATH").as_deref(),
        )?;
        #[cfg(not(target_os = "windows"))]
        let python = PathBuf::from("python3");
        if !entry.is_file() {
            return Err(format!("源码后端入口不存在：{}", entry.display()));
        }
        command = Command::new(python);
        command
            .arg(entry)
            .args(&common)
            .env("PYTHONPATH", root)
            .current_dir(root);
    }
    #[cfg(target_os = "windows")]
    command.creation_flags(0x08000000);
    // 告知后端：本宿主会在启动维护心跳期间延长等待，可在服务前整理数据库。
    command.env(STARTUP_MAINTENANCE_ENV, "1");
    command
        .stdout(Stdio::from(stdout))
        .stderr(Stdio::from(stderr))
        .stdin(Stdio::null())
        .spawn()
        .map_err(|e| format!("启动后端失败：{e}"))
}

fn published_backend_port(data_root: &Path, child: &Child) -> Option<u16> {
    let state = fs::read_to_string(data_root.join("run").join("backend.json")).ok()?;
    let state: BackendRuntimeState = serde_json::from_str(&state).ok()?;
    (state.pid == child.id() && state.status == "running" && state.port > 0).then_some(state.port)
}

const STARTUP_MAINTENANCE_ENV: &str = "SHIYIN_HOST_STARTUP_MAINTENANCE";
const STARTUP_MAINTENANCE_HEARTBEAT: Duration = Duration::from_secs(10);
const STARTUP_MAINTENANCE_MAX_WAIT: Duration = Duration::from_secs(30 * 60);

// 后端在服务前整理数据库时每秒写一次心跳；心跳新鲜即表示仍在工作。
fn startup_maintenance_active(data_root: &Path) -> bool {
    fs::metadata(data_root.join("run").join("startup-maintenance.json"))
        .and_then(|meta| meta.modified())
        .ok()
        .and_then(|modified| modified.elapsed().ok())
        .is_some_and(|age| age < STARTUP_MAINTENANCE_HEARTBEAT)
}

fn wait_for_health(
    data_root: &Path,
    requested_port: u16,
    child: &mut Child,
    quitting: &AtomicBool,
) -> Result<u16, String> {
    let started = Instant::now();
    let mut deadline = started + Duration::from_secs(30);
    let mut port = requested_port;
    while Instant::now() < deadline {
        if startup_maintenance_active(data_root) {
            deadline = deadline
                .max(Instant::now() + Duration::from_secs(30))
                .min(started + STARTUP_MAINTENANCE_MAX_WAIT);
        }
        if quitting.load(Ordering::SeqCst) {
            return Err("启动已取消".to_string());
        }
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            return Err(format!("后端提前退出：{status}"));
        }
        if port == 0 {
            port = published_backend_port(data_root, child).unwrap_or(0);
            if port == 0 {
                thread::sleep(Duration::from_millis(50));
                continue;
            }
        }
        let url = format!("http://127.0.0.1:{port}/api/health");
        if ureq::get(&url)
            .config()
            .timeout_global(Some(Duration::from_millis(500)))
            .build()
            .call()
            .map(|r| r.status().as_u16() == 200)
            .unwrap_or(false)
        {
            return Ok(port);
        }
        thread::sleep(Duration::from_millis(100));
    }
    Err("后端未在 30 秒内完成启动，请检查 data/logs/backend.stderr.log".to_string())
}

fn log_desktop_startup(data_root: &Path, event: &str, elapsed: Duration) {
    let logs = data_root.join("logs");
    let _ = fs::create_dir_all(&logs);
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(logs.join("desktop-startup.log")) {
        let _ = writeln!(file, "pid={} event={} elapsed_ms={}", std::process::id(), event, elapsed.as_millis());
    }
}

fn start_backend_async(app: &AppHandle) {
    let state = app.state::<DesktopState>();
    if state.startup_busy.swap(true, Ordering::SeqCst) || state.quitting.load(Ordering::SeqCst) {
        return;
    }
    *state.startup_error.lock().unwrap() = None;
    let app = app.clone();
    thread::spawn(move || {
        let started = Instant::now();
        let state = app.state::<DesktopState>();
        let result = (|| -> Result<(), String> {
            let mut config = read_config(&state.data_root)?;
            // 不复用旧进程的鉴权凭据；同一安装目录快速重启时先等旧后端释放固定端口。
            if !port_available(config.port) {
                let previous = fs::read_to_string(state.data_root.join("run/backend.json")).ok()
                    .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok());
                let own_previous = previous.as_ref().is_some_and(|value| {
                    value["mode"] == "desktop" && value["port"].as_u64() == Some(config.port as u64)
                        && value["parent_pid"].as_u64().unwrap_or(0) > 0
                });
                if own_previous {
                    let deadline = Instant::now() + Duration::from_secs(9);
                    while !port_available(config.port) && Instant::now() < deadline && !state.quitting.load(Ordering::SeqCst) {
                        thread::sleep(Duration::from_millis(100));
                    }
                }
            }
            if state.quitting.load(Ordering::SeqCst) { return Ok(()); }
            config.port = launch_port(config.port);
            let mut child = spawn_backend(&state.portable_root, &state.data_root, &config, &state.desktop_token)?;
            let active_port = match wait_for_health(&state.data_root, config.port, &mut child, &state.quitting) {
                Ok(port) => port,
                Err(error) => { let _ = child.kill(); let _ = child.wait(); return Err(error); }
            };
            if state.quitting.load(Ordering::SeqCst) {
                let _ = child.kill(); let _ = child.wait(); return Ok(());
            }
            state.port.store(active_port, Ordering::SeqCst);
            *state.backend.lock().unwrap() = Some(child);
            let url: tauri::Url = format!("http://127.0.0.1:{active_port}/api/auth/bootstrap?token={}", state.desktop_token)
                .parse().map_err(|e| format!("URL错误：{e}"))?;
            let navigate_app = app.clone();
            app.run_on_main_thread(move || {
                if let Some(window) = navigate_app.get_webview_window("main") {
                    let _ = window.navigate(url);
                }
            }).map_err(|e| e.to_string())?;
            log_desktop_startup(&state.data_root, "backend_ready", started.elapsed());
            #[cfg(target_os = "windows")]
            updater::mark_hot_ready(&state.data_root);
            Ok(())
        })();
        if let Err(error) = result {
            if !state.quitting.load(Ordering::SeqCst) {
                *state.startup_error.lock().unwrap() = Some(error);
            }
        }
        state.startup_busy.store(false, Ordering::SeqCst);
    });
}

#[tauri::command]
fn startup_status(app: AppHandle) -> serde_json::Value {
    let state = app.state::<DesktopState>();
    serde_json::json!({"busy":state.startup_busy.load(Ordering::SeqCst),"error":*state.startup_error.lock().unwrap(),
        "maintenance":startup_maintenance_active(&state.data_root)})
}

#[tauri::command]
fn retry_backend(app: AppHandle) -> Result<(), String> {
    let state = app.state::<DesktopState>();
    if state.backend.lock().map_err(|e| e.to_string())?.is_some() {
        return Err("服务已经启动".to_string());
    }
    start_backend_async(&app);
    Ok(())
}

fn local_ip() -> String {
    UdpSocket::bind("0.0.0.0:0")
        .and_then(|socket| {
            socket.connect("8.8.8.8:80")?;
            socket.local_addr().map(|addr| addr.ip().to_string())
        })
        .unwrap_or_else(|_| "127.0.0.1".to_string())
}

fn show_main(app: &AppHandle) {
    // 退出保存期间窗口已隐藏，不能被再次启动或托盘点击重新显示。
    if app.state::<DesktopState>().exiting.load(Ordering::SeqCst) {
        return;
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn save_window_placement(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let Ok(position) = window.outer_position() else {
        return;
    };
    let Ok(size) = window.outer_size() else {
        return;
    };
    // Tauri 读取的是物理像素，创建窗口时要求的是逻辑像素。保存逻辑像素，
    // 才能在 Windows 的 125%/150% 缩放与高分屏之间正确恢复窗口。
    let scale_factor = window.scale_factor().unwrap_or(1.0).clamp(0.5, 4.0);
    let placement = WindowPlacement {
        x: (position.x as f64 / scale_factor).round() as i32,
        y: (position.y as f64 / scale_factor).round() as i32,
        width: (size.width as f64 / scale_factor).round().max(1.0) as u32,
        height: (size.height as f64 / scale_factor).round().max(1.0) as u32,
        maximized: window.is_maximized().unwrap_or(false),
        scale_factor,
    };
    let state = app.state::<DesktopState>();
    let path = state.data_root.join("config").join("window.json");
    if let Ok(raw) = serde_json::to_string_pretty(&placement) {
        let _ = fs::write(path, raw + "\n");
    }
}

// 画布保存有防抖；退出时等待页面写完再停后端，超时后仍按原流程强制退出。
const EXIT_SAVE_FLUSH_MS: u64 = 4500;
const EXIT_BACKEND_WAIT: Duration = Duration::from_millis(EXIT_SAVE_FLUSH_MS + 1500);

fn exit_app(app: &AppHandle) {
    let state = app.state::<DesktopState>();
    if state.exiting.swap(true, Ordering::SeqCst) {
        return;
    }
    save_window_placement(app);
    let app = app.clone();
    thread::spawn(move || {
        flush_pending_web_saves(&app);
        stop_backend(&app);
        app.exit(0);
    });
}

fn backend_exited(state: &DesktopState) -> bool {
    state
        .backend
        .lock()
        .ok()
        .map(|mut guard| match guard.as_mut() {
            Some(child) => child.try_wait().ok().flatten().is_some(),
            None => true,
        })
        .unwrap_or(true)
}

fn exit_flush_script(timeout_ms: u64, token: &str) -> String {
    let token = serde_json::to_string(token).unwrap_or_else(|_| "\"\"".to_string());
    format!(
        "(async()=>{{try{{if(window.ShiyinFlushPendingSaves)await window.ShiyinFlushPendingSaves({timeout_ms});}}catch(e){{}}\
try{{await fetch('/api/runtime/shutdown',{{method:'POST',headers:{{'X-Desktop-Token':{token}}},keepalive:true}});}}catch(e){{}}}})();"
    )
}

fn flush_pending_web_saves(app: &AppHandle) {
    let state = app.state::<DesktopState>();
    let port = state.port.load(Ordering::SeqCst);
    if port == 0 || backend_exited(&state) {
        return;
    }
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    // 占位页和启动错误页没有画布会话，直接走原退出流程。
    let on_backend = window
        .url()
        .map(|url| url.host_str() == Some("127.0.0.1") && url.port() == Some(port))
        .unwrap_or(false);
    if !on_backend || window.eval(exit_flush_script(EXIT_SAVE_FLUSH_MS, &state.desktop_token)).is_err() {
        return;
    }
    // 保存脚本已在页面内运行；先隐藏窗口，用户无需等待保存完成。
    let _ = window.hide();
    // 页面保存完成后才请求后端关闭；后端开始关闭即停止接受新连接，此时保存已经结束。
    // 打开的事件连接会让后端优雅退出等待更久，因此这里只等到不再接受连接，随后按原流程停止。
    let deadline = Instant::now() + EXIT_BACKEND_WAIT;
    while Instant::now() < deadline && !backend_exited(&state) && backend_accepting(port) {
        thread::sleep(Duration::from_millis(100));
    }
}

fn backend_accepting(port: u16) -> bool {
    let url = format!("http://127.0.0.1:{port}/api/health");
    match ureq::get(&url)
        .config()
        .timeout_global(Some(Duration::from_millis(400)))
        .build()
        .call()
    {
        Ok(_) => true,
        // 后端忙于保存时健康检查可能超时，仍视为在运行。
        Err(ureq::Error::Timeout(_)) => true,
        Err(ureq::Error::StatusCode(_)) => true,
        Err(_) => false,
    }
}

fn stop_backend(app: &AppHandle) {
    let state = app.state::<DesktopState>();
    if state.quitting.swap(true, Ordering::SeqCst) {
        return;
    }
    save_window_placement(app);
    // 当前最新版后端支持 runtime/shutdown，原始版后端没有该接口。
    // 只做一次很短的尝试，避免在窗口关闭事件线程中等待网络超时。
    let url = format!("http://127.0.0.1:{}/api/runtime/shutdown", state.port.load(Ordering::SeqCst));
    let _ = ureq::post(&url)
        .header("X-Desktop-Token", &state.desktop_token)
        .config()
        .timeout_global(Some(Duration::from_millis(250)))
        .build()
        .send_empty();
    let deadline = Instant::now() + Duration::from_millis(500);
    while Instant::now() < deadline {
        let exited = state
            .backend
            .lock()
            .ok()
            .and_then(|mut guard| {
                guard
                    .as_mut()
                    .and_then(|child| child.try_wait().ok().flatten())
            })
            .is_some();
        if exited {
            return;
        }
        thread::sleep(Duration::from_millis(100));
    }
    if let Ok(mut guard) = state.backend.lock() {
        if let Some(child) = guard.as_mut() {
            // 原版服务没有 shutdown 路由，超时后直接终止 sidecar，
            // 防止退出流程继续卡住桌面窗口。
            let _ = child.kill();
            let _ = child.wait();
        }
        *guard = None;
    };
}

fn setup_tray(app: &tauri::App) -> tauri::Result<()> {
    let open_item = MenuItem::with_id(app, "open", "打开软件", true, None::<&str>)?;
    let browser_item = MenuItem::with_id(app, "browser", "浏览器打开", true, None::<&str>)?;
    let copy_item = MenuItem::with_id(app, "copy", "复制局域网地址", true, None::<&str>)?;
    let data_item = MenuItem::with_id(app, "data", "打开 data 目录", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &open_item,
            &browser_item,
            &copy_item,
            &data_item,
            &quit_item,
        ],
    )?;
    let mut tray = TrayIconBuilder::new()
        .menu(&menu)
        .show_menu_on_left_click(false)
        .tooltip(APP_DISPLAY_NAME);
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.on_menu_event(|app, event| match event.id.as_ref() {
        "open" => show_main(app),
        "browser" => {
            let state = app.state::<DesktopState>();
            let port = state.port.load(Ordering::SeqCst);
            if port > 0 { let _ = open::that(format!("http://127.0.0.1:{port}")); }
            else { show_main(app); }
        }
        "copy" => {
            let state = app.state::<DesktopState>();
            let port = state.port.load(Ordering::SeqCst);
            if port > 0 {
                let address = format!("http://{}:{port}", local_ip());
                let _ = Clipboard::new().and_then(|mut value| value.set_text(address));
            }
        }
        "data" => {
            let state = app.state::<DesktopState>();
            let _ = open::that(&state.data_root);
        }
        "quit" => exit_app(app),
        _ => {}
    })
    .on_tray_icon_event(|tray, event| {
        if matches!(
            event,
            TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            }
        ) {
            show_main(tray.app_handle());
        }
    })
    .build(app)?;
    Ok(())
}

pub fn run() {
    let startup_started = Instant::now();
    #[cfg(target_os = "windows")]
    updater::recover_hot_update();
    if updater::apply_pending_update_on_startup() {
        return;
    }
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    let Some(window) = app.get_webview_window("main") else {
                        return;
                    };
                    let focused = is_window_foreground(&window);
                    if should_toggle_fullscreen(shortcut, event.state, focused) {
                        if let Err(error) = toggle_fullscreen(&window) {
                            eprintln!("F11 切换桌面全屏失败：{error}");
                        }
                    }
                })
                .build(),
        )
        .setup(move |app| {
            let root = discover_portable_root().map_err(boxed_error)?;
            let data_root = discover_data_root(&root);
            let token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
            app.manage(DesktopState { backend: Mutex::new(None), quitting: AtomicBool::new(false), exiting: AtomicBool::new(false),
                startup_busy: AtomicBool::new(false), startup_error: Mutex::new(None), data_root: data_root.clone(),
                desktop_token: token, port: AtomicU16::new(0), portable_root: root, update_busy: Arc::new(Mutex::new(false)) });
            let placement_path = data_root.join("config").join("window.json");
            let placement = fs::read_to_string(placement_path).ok().and_then(|raw| serde_json::from_str::<WindowPlacement>(&raw).ok()).unwrap_or_default();
            let mut window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title(APP_DISPLAY_NAME)
                .min_inner_size(960.0, 640.0)
                .inner_size(1440.0, 900.0)
                .disable_drag_drop_handler()
                // 宿主直接允许读取剪贴板，避免 WebView2 弹出文本/图片访问确认。
                .enable_clipboard_access()
                .initialization_script("window.__SHIYIN_NATIVE_DOWNLOAD_RESULT__ = true; window.__SHIYIN_REVEAL_CANVAS_EXPORT__ = true;")
                .on_download(native_download_handler);
            #[cfg(target_os = "windows")]
            {
                let root = data_root.join("cache").join("webview2");
                let profile = prepare_webview_profile(&root, env!("CARGO_PKG_VERSION")).map_err(boxed_error)?;
                window = window.data_directory(profile.clone());
                // 仅隔离验收实例可显式启用本机CDP，正式启动不开放调试端口。
                if std::env::var("SHIYIN_UPDATE_TEST_INSTANCE").as_deref() == Ok("175") {
                    if let Some(port) = std::env::var("SHIYIN_WEBVIEW_DEBUG_PORT").ok().and_then(|value| value.parse::<u16>().ok()).filter(|port| *port >= 1024) {
                        window = window.additional_browser_args(format!("--remote-debugging-port={port}").as_str());
                    }
                }
            }
            // 旧版 window.json 记录的是物理像素，不能再直接恢复；否则高 DPI
            // 环境会把已保存尺寸再次按系统缩放放大，导致窗口和界面被裁切。
            let placement_uses_logical_pixels = placement.scale_factor.is_finite()
                && (0.5..=4.0).contains(&placement.scale_factor);
            if placement_uses_logical_pixels && placement.width >= 960 && placement.height >= 640 {
                window = window.inner_size(placement.width as f64, placement.height as f64);
                let primary_scale = app.primary_monitor().ok().flatten().map(|monitor| monitor.scale_factor()).unwrap_or(placement.scale_factor);
                if (primary_scale - placement.scale_factor).abs() < 0.01 {
                    window = window.position(placement.x as f64, placement.y as f64);
                }
            }
            match window.build() {
                Ok(view) => {
                    log_desktop_startup(&data_root, "window_created", startup_started.elapsed());
                    if placement.maximized { let _ = view.maximize(); }
                    set_fullscreen_shortcut_registration(app.handle(), true);
                }
                Err(error) => {
                    stop_backend(app.handle());
                    let description = if cfg!(target_os = "windows") {
                        format!("SHIYIN AI 无法创建窗口：{error}\n\n请安装 Microsoft Edge WebView2 Evergreen Runtime 后重试。\nhttps://developer.microsoft.com/microsoft-edge/webview2/")
                    } else {
                        format!("SHIYIN AI 无法创建窗口：{error}\n\n请更新 macOS 后重试。")
                    };
                    MessageDialog::new().set_level(MessageLevel::Error).set_title("无法创建 SHIYIN AI 窗口").set_description(description).show();
                    return Err(boxed_error(error.to_string()));
                }
            }
            setup_tray(app)?;
            start_backend_async(app.handle());
            let monitor = app.handle().clone();
            thread::spawn(move || loop {
                thread::sleep(Duration::from_millis(500));
                let state = monitor.state::<DesktopState>();
                // 退出保存完成后由页面请求后端关闭，这不是异常退出。
                if state.quitting.load(Ordering::SeqCst) || state.exiting.load(Ordering::SeqCst) { break; }
                let exited = state.backend.lock().ok().and_then(|mut guard| guard.as_mut().and_then(|child| child.try_wait().ok().flatten()));
                if let Some(status) = exited {
                    *state.backend.lock().unwrap() = None;
                    state.port.store(0, Ordering::SeqCst);
                    *state.startup_error.lock().unwrap() = Some(format!("服务异常退出：{status}，请查看data/logs/backend.stderr.log后重试。"));
                    if let Some(window) = monitor.get_webview_window("main") {
                        let placeholder = if cfg!(target_os = "windows") { "http://tauri.localhost/index.html" } else { "tauri://localhost/index.html" };
                        let _ = window.navigate(placeholder.parse().unwrap());
                    }
                }
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::Focused(focused) = event {
                set_fullscreen_shortcut_registration(window.app_handle(), *focused);
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                let state = window.app_handle().state::<DesktopState>();
                if state.quitting.load(Ordering::SeqCst) {
                    return;
                }
                if state.exiting.load(Ordering::SeqCst) {
                    api.prevent_close();
                    return;
                }
                let mut close_behavior = read_config(&state.data_root)
                    .map(|config| config.close_behavior)
                    .unwrap_or_else(|_| CLOSE_BEHAVIOR_ASK.to_string());
                if close_behavior == CLOSE_BEHAVIOR_ASK {
                    let choice = MessageDialog::new()
                        .set_level(MessageLevel::Info)
                        .set_title("关闭 SHIYIN AI")
                        .set_description("首次点击窗口关闭按钮时，请选择关闭行为。\n\n最小化到托盘：后台继续运行，可从托盘恢复。\n退出软件：关闭窗口并停止后台服务。\n\n本次选择会被记住，后续不再提示。")
                        .set_buttons(MessageButtons::OkCancelCustom(
                            CLOSE_ACTION_MINIMIZE_LABEL.to_string(),
                            CLOSE_ACTION_EXIT_LABEL.to_string(),
                        ))
                        .show();
                    close_behavior = match choice {
                        MessageDialogResult::Custom(label) if label == CLOSE_ACTION_MINIMIZE_LABEL => {
                            CLOSE_BEHAVIOR_TRAY.to_string()
                        }
                        MessageDialogResult::Custom(label) if label == CLOSE_ACTION_EXIT_LABEL => {
                            CLOSE_BEHAVIOR_EXIT.to_string()
                        }
                        MessageDialogResult::Ok | MessageDialogResult::Yes => {
                            CLOSE_BEHAVIOR_TRAY.to_string()
                        }
                        MessageDialogResult::No => CLOSE_BEHAVIOR_EXIT.to_string(),
                        MessageDialogResult::Cancel | MessageDialogResult::Custom(_) => {
                            api.prevent_close();
                            return;
                        }
                    };
                    let _ = write_close_behavior(&state.data_root, &close_behavior);
                }
                let exit_on_close = close_behavior == CLOSE_BEHAVIOR_EXIT;
                save_window_placement(window.app_handle());
                if exit_on_close {
                    api.prevent_close();
                    exit_app(window.app_handle());
                } else {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            startup_status,
            retry_backend,
            updater::get_update_settings,
            updater::save_update_settings,
            updater::check_for_update,
            updater::download_update,
            updater::defer_downloaded_update,
            updater::apply_downloaded_update,
            choose_download_directory,
            write_download_file,
            reveal_canvas_export,
        ]);
    let mut context = tauri::generate_context!();
    // 隔离副本验收使用独立单实例标识，避免唤起用户正在使用的正式安装版。
    if std::env::var("SHIYIN_UPDATE_TEST_INSTANCE").as_deref() == Ok("175") {
        context.config_mut().identifier.push_str(".update-test-175");
    }
    builder
        .run(context)
        .expect("SHIYIN AI desktop runtime failed");
}

#[cfg(test)]
mod tests {
    use super::{
        download_destination, download_format, download_save_dialog, exit_flush_script, fullscreen_shortcut, startup_maintenance_active,
        is_legacy_webview_version_dir, launch_port, port_available, prune_legacy_webview_profiles,
        prepare_webview_profile, select_portable_root, should_toggle_fullscreen, suggested_download_name, write_download_file,
    };
    use std::fs;
    use std::net::TcpListener;
    use std::path::{Path, PathBuf};
    use tauri_plugin_global_shortcut::{Code, Shortcut, ShortcutState};

    #[test]
    fn startup_maintenance_heartbeat_extends_only_while_fresh() {
        let root = std::env::temp_dir().join(format!("shiyin-maintenance-{}", uuid::Uuid::new_v4()));
        assert!(!startup_maintenance_active(&root));
        fs::create_dir_all(root.join("run")).unwrap();
        fs::write(root.join("run/startup-maintenance.json"), "{}").unwrap();
        assert!(startup_maintenance_active(&root));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn exit_flush_script_saves_before_requesting_shutdown() {
        let script = exit_flush_script(4500, "a\"b'c");
        let flush = script.find("window.ShiyinFlushPendingSaves(4500)").unwrap();
        let shutdown = script.find("/api/runtime/shutdown").unwrap();
        assert!(flush < shutdown);
        assert!(script.contains("'X-Desktop-Token':\"a\\\"b'c\""));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn source_python_uses_bundled_then_configured_then_path() {
        use super::source_python_executable;
        let root = std::env::temp_dir().join(format!(
            "shiyin-source-python-test-{}",
            uuid::Uuid::new_v4()
        ));
        let path_dir = root.join("path-python");
        let bundled_dir = root.join("python");
        fs::create_dir_all(&path_dir).expect("create PATH fixture");
        fs::create_dir_all(&bundled_dir).expect("create bundled fixture");
        let path_python = path_dir.join("python.exe");
        let bundled_python = bundled_dir.join("python.exe");
        let configured_python = root.join("configured-python.exe");
        fs::write(&path_python, b"path").expect("write PATH fixture");
        fs::write(&configured_python, b"configured").expect("write configured fixture");
        let path_env = std::env::join_paths([path_dir.as_path()]).expect("valid PATH fixture");

        assert!(source_python_executable(&root, None, None).is_err());
        assert_eq!(
            source_python_executable(&root, None, Some(path_env.as_os_str())).unwrap(),
            path_python
        );
        assert_eq!(
            source_python_executable(
                &root,
                Some(configured_python.as_os_str()),
                Some(path_env.as_os_str())
            )
            .unwrap(),
            configured_python.canonicalize().unwrap()
        );
        fs::write(&bundled_python, b"bundled").expect("write bundled fixture");
        assert_eq!(
            source_python_executable(
                &root,
                Some(configured_python.as_os_str()),
                Some(path_env.as_os_str())
            )
            .unwrap(),
            bundled_python
        );

        for file in [&bundled_python, &configured_python, &path_python] {
            fs::remove_file(file).expect("remove fixture file");
        }
        fs::remove_dir(bundled_dir).expect("remove bundled fixture directory");
        fs::remove_dir(path_dir).expect("remove PATH fixture directory");
        fs::remove_dir(root).expect("remove fixture root");
    }

    #[test]
    fn download_name_prefers_query_name_and_sanitizes_windows_characters() {
        let url = "http://127.0.0.1:3000/api/download-output?url=%2Fassets%2Foutput%2Fresult.png&name=%E5%95%86%E5%93%81%3A%E4%B8%BB%E5%9B%BE%3F.png"
            .parse()
            .expect("valid URL");
        assert_eq!(
            suggested_download_name(&url, Path::new("download-output")),
            "商品_主图_.png"
        );
    }

    #[test]
    fn download_name_falls_back_to_webview_destination() {
        let url = "blob:http://127.0.0.1:3000/example"
            .parse()
            .expect("valid URL");
        let destination = if cfg!(target_os = "windows") {
            Path::new("C:\\Downloads\\local-work.webp")
        } else {
            Path::new("/Users/test/Downloads/local-work.webp")
        };
        assert_eq!(
            suggested_download_name(&url, destination),
            "local-work.webp"
        );
    }

    #[test]
    fn download_name_keeps_response_format_and_recovers_nested_source_extension() {
        for (query, destination, expected) in [
            (
                "name=SHIYIN-000001-20261023",
                "result.png",
                "SHIYIN-000001-20261023.png",
            ),
            ("name=movie.png", "result.mp4", "movie.mp4"),
            ("name=picture.png", "actual.webp", "picture.webp"),
            (
                "url=%2Fassets%2Fa.wav&name=sound",
                "download-output",
                "sound.wav",
            ),
        ] {
            let url = format!("http://localhost/api/download-output?{query}")
                .parse()
                .unwrap();
            assert_eq!(
                suggested_download_name(&url, Path::new(destination)),
                expected
            );
        }
    }

    #[test]
    fn download_filters_and_destinations_match_the_original_format() {
        for extension in [
            "png", "jpg", "webp", "gif", "mp4", "mov", "mp3", "wav", "zip", "pdf", "json",
        ] {
            let filename = format!("work.{extension}");
            let (label, filter) = download_format(&filename).unwrap();
            assert_eq!(filter, extension);
            assert!(label.contains(&format!("*.{extension}")));
            assert_eq!(
                download_destination(PathBuf::from("renamed"), &filename),
                PathBuf::from(format!("renamed.{extension}"))
            );
            assert_eq!(
                download_destination(PathBuf::from("renamed.wrong"), &filename),
                PathBuf::from(format!("renamed.{extension}"))
            );
        }
        assert!(download_format("work").is_none());
    }

    #[test]
    #[ignore = "人工检查原生保存窗口，取消对话框结束；不写入文件"]
    fn download_dialog_preview() {
        let filename = std::env::var("SHIYIN_DOWNLOAD_PREVIEW_NAME")
            .unwrap_or_else(|_| "SHIYIN-000001-20261023.png".to_string());
        let _ = download_save_dialog(&filename).save_file();
    }

    #[test]
    fn legacy_webview_cleanup_only_accepts_plain_semver_directories() {
        assert!(is_legacy_webview_version_dir("1.0.156"));
        assert!(is_legacy_webview_version_dir("12.34.5678"));
        for protected in ["shared", "1.0", "1.0.1-beta", "v1.0.1", "1..1", ""] {
            assert!(!is_legacy_webview_version_dir(protected));
        }
    }

    #[test]
    fn legacy_webview_cleanup_preserves_active_profile() {
        let root = std::env::temp_dir().join(format!(
            "shiyin-webview-cleanup-test-{}",
            uuid::Uuid::new_v4()
        ));
        let active = root.join("1.0.400");
        let legacy = root.join("1.0.399");
        let recovery = root.join("1.0.398").join("EBWebView").join("Default").join("IndexedDB");
        let shared = root.join("shared");
        for directory in [&active, &legacy, &shared, &recovery] {
            fs::create_dir_all(directory).expect("create webview test profile");
        }

        prune_legacy_webview_profiles(&root, &active);

        assert!(active.is_dir());
        assert!(!legacy.exists());
        assert!(shared.is_dir());
        assert!(recovery.is_dir(), "旧版离线编辑和归档记录必须保留");
        fs::remove_dir_all(root).expect("remove webview cleanup fixture");
    }

    #[test]
    fn fixed_profile_preserves_offline_edits_cache_and_reuses_across_versions() {
        let root = std::env::temp_dir().join(format!("shiyin-profile-{}", uuid::Uuid::new_v4()));
        let old = root.join("2.0.24");
        let default = old.join("EBWebView/Default");
        for name in ["IndexedDB", "Cache", "Session Storage", "Sessions"] {
            fs::create_dir_all(default.join(name)).unwrap();
            fs::write(default.join(name).join("data"), name.as_bytes()).unwrap();
        }
        let profile = prepare_webview_profile(&root, "2.0.24").unwrap();
        assert!(!old.exists());
        for name in ["IndexedDB", "Cache", "Session Storage"] {
            assert_eq!(fs::read(profile.join("EBWebView/Default").join(name).join("data")).unwrap(), name.as_bytes());
        }
        assert!(!profile.join("EBWebView/Default/Sessions").exists());
        assert!(profile.join("session-restore-backups/Sessions/data").exists());
        assert_eq!(prepare_webview_profile(&root, "2.0.25").unwrap(), profile);
        assert!(!root.join("2.0.25").exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn first_fixed_profile_upgrade_uses_latest_legacy_version() {
        let root = std::env::temp_dir().join(format!("shiyin-profile-upgrade-{}",uuid::Uuid::new_v4()));
        for version in ["2.0.9","2.0.23","2.0.24"] {
            fs::create_dir_all(root.join(version).join("EBWebView/Default/IndexedDB")).unwrap();
            fs::write(root.join(version).join("EBWebView/Default/IndexedDB/offline"),version).unwrap();
        }
        let profile=prepare_webview_profile(&root,"2.0.25").unwrap();
        assert_eq!(fs::read_to_string(profile.join("EBWebView/Default/IndexedDB/offline")).unwrap(),"2.0.24");
        assert!(!root.join("2.0.24").exists());
        assert!(root.join("2.0.23").exists());
        assert_eq!(prepare_webview_profile(&root,"2.0.26").unwrap(),profile);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn packaged_host_prefers_own_root_when_launched_from_source_directory() {
        let root=std::env::temp_dir().join(format!("shiyin-root-{}",uuid::Uuid::new_v4()));
        let installed=root.join("installed");let source=root.join("source");let development=root.join("target/release");
        fs::create_dir_all(installed.join("app/backend")).unwrap();
        fs::create_dir_all(&source).unwrap();fs::write(source.join("backend_entry.py"),b"fixture").unwrap();
        assert_eq!(select_portable_root(&installed,Some(&source)),installed);
        assert_eq!(select_portable_root(&development,Some(&source)),source);
        assert_eq!(select_portable_root(&development,None),development);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn desktop_download_writer_accepts_safe_name_and_rejects_path_escape() {
        let directory =
            std::env::temp_dir().join(format!("shiyin-download-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&directory).expect("create test directory");
        write_download_file(
            directory.display().to_string(),
            "sample.txt".to_string(),
            b"ok".to_vec(),
        )
        .expect("write safe file");
        assert_eq!(
            fs::read(directory.join("sample.txt")).expect("read safe file"),
            b"ok"
        );
        assert!(write_download_file(
            directory.display().to_string(),
            "..\\escape.txt".to_string(),
            vec![1]
        )
        .is_err());
        fs::remove_dir_all(directory).expect("remove test directory");
    }

    #[test]
    fn fullscreen_shortcut_only_toggles_for_focused_f11_press() {
        let f11 = fullscreen_shortcut();
        let f10 = Shortcut::new(None, Code::F10);

        assert!(should_toggle_fullscreen(&f11, ShortcutState::Pressed, true));
        assert!(!should_toggle_fullscreen(
            &f11,
            ShortcutState::Released,
            true
        ));
        assert!(!should_toggle_fullscreen(
            &f11,
            ShortcutState::Pressed,
            false
        ));
        assert!(!should_toggle_fullscreen(
            &f10,
            ShortcutState::Pressed,
            true
        ));
    }

    #[test]
    fn reads_new_default_and_migrates_legacy_port() {
        let root = std::env::temp_dir().join(format!("shiyin-port-test-{}", uuid::Uuid::new_v4()));
        assert_eq!(super::read_config(&root).unwrap().port, 7777);
        let path = root.join("config/app.json");
        for (config, expected) in [
            (r#"{"port":3000}"#, 7777),
            (r#"{"port":3000,"port_defaults_revision":1}"#, 3000),
            (r#"{"port":8088}"#, 8088),
        ] {
            fs::write(&path, config).unwrap();
            assert_eq!(super::read_config(&root).unwrap().port, expected);
            assert_eq!(fs::read_to_string(&path).unwrap(), config);
        }
        fs::remove_file(&path).unwrap();
        fs::remove_dir(path.parent().unwrap()).unwrap();
        fs::remove_dir(root).unwrap();
    }

    #[test]
    fn occupied_preferred_port_uses_system_assigned_port() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind test listener");
        let occupied = listener
            .local_addr()
            .expect("read test listener port")
            .port();
        assert!(!port_available(occupied));
        assert_eq!(launch_port(occupied), 0);
    }
}
