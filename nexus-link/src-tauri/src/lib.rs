// Nexus Link — desktop companion for Nexus Dev Hub.
//
// Scope of this milestone:
//   * register a workstation with a one-time enrolment token
//   * keep the device credential in the OS credential store (never in a file)
//   * report presence every 30 seconds
//   * show a visible system-tray state
//   * let the local owner approve or deny view-only requests
//   * disconnect and revoke the credential
//   * registered development servers (project name + port)
//   * outbound WebSocket preview tunnel requested by the Dev Hub dashboard
//   * native folder picker that returns a chosen path to the dashboard
//
// It does NOT capture the screen, move the pointer, send key presses, run
// commands, or read files. There is no code path for any of those actions.
//
// The crate compiles with `cargo check`; helper tests run with `cargo test`.
// The desktop window and native dialogs still need manual checks on Windows.
//
// This file is the library target (`[lib] name = "nexus_link_lib"`). The Windows
// entry point is the thin `main.rs` binary, which calls `run()`.

use std::{
    fs,
    path::PathBuf,
    sync::Mutex,
    time::Duration,
};

use serde::{Deserialize, Serialize};
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::{TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, State,
};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};

const KEYRING_SERVICE: &str = "mw.nexuslabs.nexuslink";
const KEYRING_USER: &str = "device-credential";
const DEFAULT_API_BASE: &str = "http://127.0.0.1:8787";
const HEARTBEAT_SECONDS: u64 = 30;

// --------------------------------------------------------------------- models
#[derive(Clone, Serialize, Deserialize)]
struct RegisteredServer {
    project_name: String,
    port: u16,
    start_path: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
struct Config {
    api_base: String,
    device_id: Option<String>,
    display_name: String,
    background_startup: bool,
    registered_servers: Vec<RegisteredServer>,
    active_preview_session: Option<String>,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            api_base: DEFAULT_API_BASE.to_string(),
            device_id: None,
            display_name: whoami_display_name(),
            background_startup: false,
            registered_servers: Vec::new(),
            active_preview_session: None,
        }
    }
}

fn whoami_display_name() -> String {
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .map(|name| format!("{name} (Nexus Link)"))
        .unwrap_or_else(|_| "Nexus Link workstation".to_string())
}

#[derive(Clone, Serialize, Deserialize)]
struct PendingRequest {
    id: String,
    note: Option<String>,
    expires_at: String,
}

#[derive(Clone, Serialize, Default)]
struct Status {
    connection: String,
    message: String,
    device_name: String,
    registered: bool,
    approved: bool,
    last_heartbeat: Option<String>,
    pending_requests: Vec<PendingRequest>,
    milestone_note: String,
    preview_active: bool,
    preview_session_id: Option<String>,
    preview_port: Option<u16>,
}

struct AppState {
    config: Mutex<Config>,
    status: Mutex<Status>,
    http: reqwest::Client,
    preview_shutdown: Mutex<Option<tokio::sync::oneshot::Sender<()>>>,
}

fn config_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("config.json"))
}

fn load_config(app: &AppHandle) -> Config {
    let Ok(path) = config_path(app) else {
        return Config::default();
    };
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

fn save_config(app: &AppHandle, config: &Config) -> Result<(), String> {
    let path = config_path(app)?;
    let raw = serde_json::to_string_pretty(config).map_err(|e| e.to_string())?;
    fs::write(path, raw).map_err(|e| e.to_string())
}

fn credential_entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER).map_err(|e| e.to_string())
}

fn read_credential() -> Option<String> {
    credential_entry().ok()?.get_password().ok()
}

fn store_credential(token: &str) -> Result<(), String> {
    credential_entry()?
        .set_password(token)
        .map_err(|e| e.to_string())
}

fn delete_credential() -> Result<(), String> {
    match credential_entry()?.delete_credential() {
        Ok(()) => Ok(()),
        Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(error.to_string()),
    }
}

fn set_status(app: &AppHandle, status: Status) {
    if let Some(state) = app.try_state::<AppState>() {
        if let Ok(mut guard) = state.status.lock() {
            *guard = status.clone();
        }
    }
    let _ = app.emit("nexus://status", status);
}

fn current_status(app: &AppHandle) -> Status {
    app.try_state::<AppState>()
        .and_then(|state| state.status.lock().ok().map(|guard| guard.clone()))
        .unwrap_or_default()
}

fn tray_title(status: &Status) -> String {
    if status.preview_active {
        return "Nexus Link — preview active".to_string();
    }
    match status.connection.as_str() {
        "online" => "Nexus Link — connected".to_string(),
        "awaiting_approval" => "Nexus Link — waiting for approval".to_string(),
        "not_registered" => "Nexus Link — not registered".to_string(),
        "api_unreachable" => "Nexus Link — API unreachable".to_string(),
        _ => "Nexus Link — offline".to_string(),
    }
}

// -------------------------------------------------------------------- commands
#[tauri::command]
fn get_state(state: State<AppState>) -> Result<serde_json::Value, String> {
    let config = state.config.lock().map_err(|e| e.to_string())?.clone();
    let status = state.status.lock().map_err(|e| e.to_string())?.clone();
    let has_credential = read_credential().is_some();
    Ok(serde_json::json!({
        "config": config,
        "status": status,
        "hasCredential": has_credential,
    }))
}

#[tauri::command]
fn save_settings(
    app: AppHandle,
    state: State<AppState>,
    api_base: String,
    display_name: String,
) -> Result<(), String> {
    let api_base = api_base.trim().trim_end_matches('/').to_string();
    if !api_base.starts_with("http://") && !api_base.starts_with("https://") {
        return Err("The API address must start with http:// or https://".into());
    }
    let display_name = display_name.trim().to_string();
    if display_name.is_empty() {
        return Err("Give this workstation a name.".into());
    }
    let mut config = state.config.lock().map_err(|e| e.to_string())?;
    config.api_base = api_base;
    config.display_name = display_name;
    save_config(&app, &config)?;
    Ok(())
}

#[tauri::command]
async fn register_device(
    app: AppHandle,
    state: State<'_, AppState>,
    enrollment_token: String,
) -> Result<(), String> {
    let config = state.config.lock().map_err(|e| e.to_string())?.clone();
    let url = format!("{}/api/nexus/register", config.api_base);
    let response = state
        .http
        .post(url)
        .json(&serde_json::json!({
            "enrollmentToken": enrollment_token.trim(),
            "displayName": config.display_name,
            "platform": "Windows",
            "appVersion": env!("CARGO_PKG_VERSION"),
        }))
        .send()
        .await
        .map_err(|_| "Cannot reach the Dev Hub API.".to_string())?;

    if !response.status().is_success() {
        let detail = response
            .json::<serde_json::Value>()
            .await
            .ok()
            .and_then(|body| body.get("detail").and_then(|d| d.as_str()).map(str::to_string))
            .unwrap_or_else(|| "Enrolment failed.".to_string());
        return Err(detail);
    }

    let body: serde_json::Value = response.json().await.map_err(|e| e.to_string())?;
    let token = body
        .get("deviceToken")
        .and_then(|value| value.as_str())
        .ok_or("The API did not return a device credential.")?;
    store_credential(token)?;

    let mut config = state.config.lock().map_err(|e| e.to_string())?;
    config.device_id = body
        .get("deviceId")
        .and_then(|value| value.as_str())
        .map(str::to_string);
    save_config(&app, &config)?;

    let mut status = state.status.lock().map_err(|e| e.to_string())?;
    status.connection = "awaiting_approval".to_string();
    status.registered = true;
    status.approved = false;
    status.device_name = config.display_name.clone();
    status.message = "Enrolled. Ask the workspace owner to approve this workstation.".to_string();
    let snapshot = status.clone();
    drop(status);
    set_status(&app, snapshot);
    Ok(())
}

#[tauri::command]
async fn disconnect_device(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let config = state.config.lock().map_err(|e| e.to_string())?.clone();
    if let Some(token) = read_credential() {
        let url = format!("{}/api/nexus/disconnect", config.api_base);
        let _ = state
            .http
            .post(url)
            .bearer_auth(token)
            .send()
            .await;
    }
    delete_credential()?;
    let mut status = state.status.lock().map_err(|e| e.to_string())?;
    status.connection = "not_registered".to_string();
    status.registered = false;
    status.approved = false;
    status.last_heartbeat = None;
    status.pending_requests.clear();
    status.preview_active = false;
    status.preview_session_id = None;
    status.preview_port = None;
    status.message = "Disconnected. The credential was removed from this computer.".to_string();
    let snapshot = status.clone();
    drop(status);
    set_status(&app, snapshot);
    Ok(())
}

#[tauri::command]
async fn respond_to_request(
    app: AppHandle,
    state: State<'_, AppState>,
    request_id: String,
    approve: bool,
) -> Result<(), String> {
    let token = read_credential().ok_or("This workstation has no credential.")?;
    let config = state.config.lock().map_err(|e| e.to_string())?.clone();
    let url = format!(
        "{}/api/nexus/view-requests/{}/respond",
        config.api_base, request_id
    );
    let response = state
        .http
        .post(url)
        .bearer_auth(token)
        .json(&serde_json::json!({
            "decision": if approve { "approve" } else { "deny" }
        }))
        .send()
        .await
        .map_err(|_| "Cannot reach the Dev Hub API.".to_string())?;

    if !response.status().is_success() {
        return Err("The decision could not be recorded.".into());
    }
    let mut status = state.status.lock().map_err(|e| e.to_string())?;
    status
        .pending_requests
        .retain(|item| item.id != request_id);
    status.message = if approve {
        "View-only request approved locally. Screen streaming is not implemented.".to_string()
    } else {
        "View-only request denied locally.".to_string()
    };
    let snapshot = status.clone();
    drop(status);
    set_status(&app, snapshot);
    Ok(())
}

#[tauri::command]
fn set_background_startup(
    app: AppHandle,
    state: State<AppState>,
    enabled: bool,
) -> Result<(), String> {
    let autostart = app.autolaunch();
    if enabled {
        autostart.enable().map_err(|e| e.to_string())?;
    } else {
        autostart.disable().map_err(|e| e.to_string())?;
    }
    let mut config = state.config.lock().map_err(|e| e.to_string())?;
    config.background_startup = enabled;
    save_config(&app, &config)?;
    Ok(())
}

#[derive(Clone, Serialize)]
struct PickedFolder {
    path: String,
    device_id: Option<String>,
    display_name: String,
}

// Opens the dashboard inside a Nexus Link webview window so the page can call
// the controlled native folder picker command. The window is labelled
// "dashboard" and only the commands allowed by the capability file are exposed.
fn open_dashboard_window(app: &AppHandle, config: &Config) -> Result<(), String> {
    let url = format!("{}/developers/dashboard/", config.api_base.trim_end_matches('/'));
    let parsed = url
        .parse::<tauri::Url>()
        .map_err(|_| "The dashboard URL is not valid.".to_string())?;
    if let Some(window) = app.get_webview_window("dashboard") {
        let _ = window.show();
        let _ = window.set_focus();
        return Ok(());
    }
    tauri::WebviewWindowBuilder::new(app, "dashboard", tauri::WebviewUrl::External(parsed))
        .title("Nexus Dev Hub")
        .inner_size(1280.0, 900.0)
        .min_inner_size(360.0, 520.0)
        .build()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn open_dashboard(app: AppHandle, state: State<AppState>) -> Result<(), String> {
    let config = state.config.lock().map_err(|e| e.to_string())?.clone();
    open_dashboard_window(&app, &config)
}

// Native folder picker. Opens the Windows folder dialog so the user chooses an
// existing folder or creates a new one. Returns only the chosen path and the
// registered device identity. It never lists, reads or uploads folder contents.
#[tauri::command]
async fn pick_project_folder(app: AppHandle) -> Result<Option<PickedFolder>, String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog().file().pick_folder(move |folder| {
        let _ = tx.send(folder);
    });
    let selected = rx
        .await
        .map_err(|_| "The folder picker did not return a result.".to_string())?;
    let Some(file_path) = selected else {
        return Ok(None);
    };
    let path = file_path
        .into_path()
        .map_err(|_| "The selected folder path is not valid.".to_string())?;
    let state = app.state::<AppState>();
    let config = state.config.lock().map_err(|e| e.to_string())?.clone();
    Ok(Some(PickedFolder {
        path: path.to_string_lossy().to_string(),
        device_id: config.device_id,
        display_name: config.display_name,
    }))
}

#[tauri::command]
fn show_window(app: AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

// ---------------------------------------------------------------- registered servers
#[tauri::command]
fn register_server(
    app: AppHandle,
    state: State<AppState>,
    project_name: String,
    port: u16,
    start_path: Option<String>,
) -> Result<(), String> {
    if port < 1024 {
        return Err("Port must be 1024 or above.".into());
    }
    let mut config = state.config.lock().map_err(|e| e.to_string())?;
    // Check for duplicate
    if config.registered_servers.iter().any(|s| s.project_name == project_name) {
        return Err("A server with that project name already exists.".into());
    }
    config.registered_servers.push(RegisteredServer {
        project_name,
        port,
        start_path,
    });
    save_config(&app, &config)?;
    Ok(())
}

#[tauri::command]
fn list_registered_servers(state: State<AppState>) -> Result<Vec<RegisteredServer>, String> {
    let config = state.config.lock().map_err(|e| e.to_string())?;
    Ok(config.registered_servers.clone())
}

#[tauri::command]
fn remove_registered_server(
    app: AppHandle,
    state: State<AppState>,
    project_name: String,
) -> Result<(), String> {
    let mut config = state.config.lock().map_err(|e| e.to_string())?;
    let before = config.registered_servers.len();
    config.registered_servers.retain(|s| s.project_name != project_name);
    if config.registered_servers.len() == before {
        return Err("Server not found.".into());
    }
    save_config(&app, &config)?;
    Ok(())
}

// ---------------------------------------------------------------- preview commands
// Preview sessions are created in Dev Hub with the founder's cookie session.
// The dashboard then asks Nexus Link, through this controlled command, to open
// the outbound tunnel. Nexus Link never trusts a browser-supplied port: it
// verifies the preview and retrieves the authoritative registered server and
// port from the API using its keyring device credential before prompting the
// local user.

fn verify_preview_port(claimed: Option<u16>, authoritative: u16) -> Result<u16, String> {
    if !(1024..=65535).contains(&authoritative) {
        return Err("Registered server port is out of range.".into());
    }
    if let Some(port) = claimed {
        if port != authoritative {
            return Err("Preview port does not match the registered server.".into());
        }
    }
    Ok(authoritative)
}

fn is_allowed_preview_method(method: &str) -> bool {
    matches!(
        method,
        "GET" | "POST" | "PUT" | "DELETE" | "PATCH" | "HEAD" | "OPTIONS"
    )
}

fn stop_tunnel(slot: &Mutex<Option<tokio::sync::oneshot::Sender<()>>>) {
    if let Ok(mut guard) = slot.lock() {
        if let Some(tx) = guard.take() {
            let _ = tx.send(());
        }
    }
}

#[tauri::command]
async fn start_preview_tunnel(
    app: AppHandle,
    state: State<'_, AppState>,
    preview_id: String,
    access_token: String,
    port: Option<u16>,
) -> Result<(), String> {
    if preview_id.trim().is_empty() || access_token.trim().is_empty() {
        return Err("Preview session details are missing.".into());
    }
    let token = read_credential()
        .ok_or("This workstation is not enrolled. Enrol it in Nexus Link first.")?;
    let config = state.config.lock().map_err(|e| e.to_string())?.clone();

    // Ask the API for the authoritative registered server and port bound to
    // this preview session and device credential.
    let auth_url = format!("{}/api/nexus/previews/authorize", config.api_base);
    let response = state
        .http
        .post(auth_url)
        .bearer_auth(&token)
        .json(&serde_json::json!({
            "previewId": preview_id.trim(),
            "accessToken": access_token.trim(),
        }))
        .send()
        .await
        .map_err(|_| "Cannot reach the Dev Hub API to verify the preview.".to_string())?;

    if !response.status().is_success() {
        let detail = response
            .json::<serde_json::Value>()
            .await
            .ok()
            .and_then(|body| body.get("detail").and_then(|d| d.as_str()).map(str::to_string))
            .unwrap_or_else(|| "Preview authorization was rejected by the API.".to_string());
        return Err(detail);
    }

    let authorized: serde_json::Value = response
        .json()
        .await
        .map_err(|_| "The API returned an invalid preview authorization response.".to_string())?;
    let server_id = authorized
        .get("registeredServerId")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .ok_or("The API did not return a registered server ID.")?
        .to_string();
    let project_name = authorized
        .get("projectName")
        .and_then(|v| v.as_str())
        .unwrap_or("registered server")
        .to_string();
    let authoritative_port = authorized
        .get("port")
        .and_then(|v| v.as_u64())
        .and_then(|p| u16::try_from(p).ok())
        .ok_or("The API did not return a valid registered server port.")?;
    let verified_port = verify_preview_port(port, authoritative_port)?;

    // Local publisher confirmation using the API-verified project and port.
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
    let (confirm_tx, confirm_rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .message(format!(
            "Allow this workstation to share '{}' (preview {}) on local port {}? Only that registered local server can be reached through the preview tunnel.",
            project_name, preview_id, verified_port
        ))
        .title("Share Live Preview?")
        .buttons(MessageDialogButtons::OkCancel)
        .show(move |allowed| {
            let _ = confirm_tx.send(allowed);
        });
    let allowed = confirm_rx
        .await
        .map_err(|_| "The preview confirmation did not return a result.".to_string())?;
    if !allowed {
        return Err("Preview sharing was cancelled on this workstation.".into());
    }

    stop_tunnel(&state.preview_shutdown);

    let (shutdown_tx, shutdown_rx) = tokio::sync::oneshot::channel();
    {
        let mut slot = state.preview_shutdown.lock().map_err(|e| e.to_string())?;
        *slot = Some(shutdown_tx);
    }
    {
        let mut cfg = state.config.lock().map_err(|e| e.to_string())?;
        cfg.active_preview_session = Some(preview_id.clone());
        save_config(&app, &cfg)?;
    }
    {
        let mut status = state.status.lock().map_err(|e| e.to_string())?;
        status.preview_active = true;
        status.preview_session_id = Some(preview_id.clone());
        status.preview_port = Some(verified_port);
        status.message = format!("Preview active on port {}.", verified_port);
        let snapshot = status.clone();
        drop(status);
        set_status(&app, snapshot);
    }

    let app_handle = app.clone();
    let api_base = config.api_base.clone();
    let preview_id_clone = preview_id.trim().to_string();
    let access_token_clone = access_token.trim().to_string();
    tauri::async_runtime::spawn(async move {
        run_publisher_tunnel(
            app_handle,
            api_base,
            preview_id_clone,
            access_token_clone,
            server_id,
            verified_port,
            token,
            shutdown_rx,
        )
        .await;
    });

    Ok(())
}

#[tauri::command]
fn stop_preview_tunnel(
    app: AppHandle,
    state: State<'_, AppState>,
    preview_id: Option<String>,
) -> Result<(), String> {
    let _ = preview_id;
    stop_tunnel(&state.preview_shutdown);
    if let Ok(mut cfg) = state.config.lock() {
        cfg.active_preview_session = None;
        let _ = save_config(&app, &cfg);
    }
    if let Ok(mut status) = state.status.lock() {
        status.preview_active = false;
        status.preview_session_id = None;
        status.preview_port = None;
        status.message = "Preview ended.".to_string();
        let snapshot = status.clone();
        drop(status);
        set_status(&app, snapshot);
    }
    Ok(())
}

// ---------------------------------------------------------------- publisher tunnel
fn preview_ws_url(api_base: &str, preview_id: &str) -> String {
    let trimmed = api_base.trim_end_matches('/');
    let base = if let Some(rest) = trimmed.strip_prefix("https://") {
        format!("wss://{rest}")
    } else if let Some(rest) = trimmed.strip_prefix("http://") {
        format!("ws://{rest}")
    } else {
        trimmed.to_string()
    };
    format!("{base}/api/previews/ws/publisher/{preview_id}")
}

fn percent_decode_once(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_value(bytes[i + 1]), hex_value(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

// Only relative HTTP paths are forwarded to the registered local development
// server. Absolute URLs, file:// targets, backslashes, control bytes and parent
// traversal (including percent-encoded and double-encoded forms) are refused.
fn safe_preview_path(path: &str) -> Option<String> {
    let trimmed = path.trim();
    let candidate = if trimmed.is_empty() { "/" } else { trimmed };
    if !candidate.starts_with('/') || candidate.starts_with("//") {
        return None;
    }
    let mut current = candidate.to_string();
    for _ in 0..=3 {
        let lower = current.to_ascii_lowercase();
        if current.contains('\0')
            || current.contains('\r')
            || current.contains('\n')
            || lower.contains("://")
            || lower.contains("file:")
            || current.contains('\\')
            || current.starts_with("//")
            || current.split('/').any(|seg| seg == "..")
        {
            return None;
        }
        let decoded = percent_decode_once(&current);
        if decoded == current {
            break;
        }
        current = decoded;
    }
    Some(candidate.to_string())
}

// Forward only ordinary request headers. Secrets and hop-by-hop headers stay out.
fn safe_request_headers(headers: &serde_json::Value) -> Vec<(String, String)> {
    let mut out = Vec::new();
    if let Some(map) = headers.as_object() {
        for (key, value) in map {
            let lower = key.to_ascii_lowercase();
            if matches!(
                lower.as_str(),
                "host"
                    | "connection"
                    | "content-length"
                    | "transfer-encoding"
                    | "upgrade"
                    | "cookie"
                    | "authorization"
                    | "x-csrf-token"
            ) {
                continue;
            }
            if !key
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
            {
                continue;
            }
            if let Some(text) = value.as_str() {
                if !text.contains('\r') && !text.contains('\n') {
                    out.push((key.clone(), text.to_string()));
                }
            }
        }
    }
    out
}

async fn run_publisher_tunnel(
    app: AppHandle,
    api_base: String,
    preview_id: String,
    access_token: String,
    registered_server_id: String,
    port: u16,
    device_token: String,
    mut shutdown: tokio::sync::oneshot::Receiver<()>,
) {
    use tokio_tungstenite::connect_async;
    use futures_util::sink::SinkExt;
    use futures_util::StreamExt;

    let ws_url = preview_ws_url(&api_base, &preview_id);

    let (ws_stream, _) = match connect_async(&ws_url).await {
        Ok(result) => result,
        Err(_) => {
            let snapshot = {
                let state = app.state::<AppState>();
                let mut status = state.status.lock().unwrap();
                status.preview_active = false;
                status.message = "Cannot connect to relay.".to_string();
                status.clone()
            };
            set_status(&app, snapshot);
            return;
        }
    };

    let (mut write, mut read) = ws_stream.split();

    // Send auth message including the API-verified registered server and port.
    let auth_msg = serde_json::json!({
        "type": "auth",
        "device_token": device_token,
        "access_token": access_token,
        "registered_server_id": registered_server_id,
        "port": port,
    });
    if write.send(tokio_tungstenite::tungstenite::Message::Text(auth_msg.to_string())).await.is_err() {
        return;
    }

    // Wait for explicit server confirmation matching our verified server/port.
    let auth_ok = tokio::select! {
        _ = &mut shutdown => false,
        reply = tokio::time::timeout(Duration::from_secs(10), read.next()) => {
            match reply {
                Ok(Some(Ok(tokio_tungstenite::tungstenite::Message::Text(text)))) => {
                    serde_json::from_str::<serde_json::Value>(&text)
                        .ok()
                        .map(|val| {
                            val.get("type").and_then(|v| v.as_str()) == Some("auth_ok")
                                && val.get("registered_server_id").and_then(|v| v.as_str())
                                    == Some(registered_server_id.as_str())
                                && val.get("port").and_then(|v| v.as_u64()) == Some(port as u64)
                        })
                        .unwrap_or(false)
                }
                _ => false,
            }
        }
    };
    if !auth_ok {
        let _ = write
            .send(tokio_tungstenite::tungstenite::Message::Close(None))
            .await;
        if let Ok(mut cfg) = app.state::<AppState>().config.lock() {
            if cfg.active_preview_session.as_deref() == Some(preview_id.as_str()) {
                cfg.active_preview_session = None;
                let _ = save_config(&app, &cfg);
            }
        }
        let snapshot = {
            let state = app.state::<AppState>();
            let mut status = state.status.lock().unwrap();
            status.preview_active = false;
            status.preview_session_id = None;
            status.preview_port = None;
            status.message = "Preview tunnel rejected by relay.".to_string();
            status.clone()
        };
        set_status(&app, snapshot);
        return;
    }

    // Handle incoming requests until the relay closes the socket or the
    // publisher stops sharing on this workstation.
    loop {
        let msg = tokio::select! {
            _ = &mut shutdown => {
                let _ = write
                    .send(tokio_tungstenite::tungstenite::Message::Close(None))
                    .await;
                break;
            }
            next = read.next() => next,
        };
        let Some(msg) = msg else { break; };
        match msg {
            Ok(tokio_tungstenite::tungstenite::Message::Text(text)) => {
                if let Ok(data) = serde_json::from_str::<serde_json::Value>(&text) {
                    if data.get("type").and_then(|v| v.as_str()) == Some("request") {
                        let request_id = data.get("request_id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                        let method = data.get("method").and_then(|v| v.as_str()).unwrap_or("GET").to_string();
                        let raw_path = data.get("path").and_then(|v| v.as_str()).unwrap_or("/");
                        let Some(path) = safe_preview_path(raw_path) else {
                            let blocked = serde_json::json!({
                                "type": "error",
                                "request_id": request_id,
                                "error": "Blocked request path.",
                            });
                            let _ = write.send(tokio_tungstenite::tungstenite::Message::Text(blocked.to_string())).await;
                            continue;
                        };
                        let query = data.get("query").and_then(|v| v.as_str()).unwrap_or("").to_string();
                        let headers = data.get("headers").cloned().unwrap_or(serde_json::json!({}));
                        let body_b64 = data.get("body").and_then(|v| v.as_str()).unwrap_or("");

                        if !is_allowed_preview_method(method.as_str()) {
                            let rejected = serde_json::json!({
                                "type": "error",
                                "request_id": request_id,
                                "error": "Method not allowed through previews.",
                            });
                            let _ = write.send(tokio_tungstenite::tungstenite::Message::Text(rejected.to_string())).await;
                            continue;
                        }

                        // Make HTTP request to the one local development server on 127.0.0.1.
                        let url = format!("http://127.0.0.1:{}{}{}", port, path, if query.is_empty() { String::new() } else { format!("?{}", query) });

                        let client = reqwest::Client::new();
                        let mut req_builder = match method.as_str() {
                            "GET" => client.get(&url),
                            "POST" => client.post(&url),
                            "PUT" => client.put(&url),
                            "DELETE" => client.delete(&url),
                            "PATCH" => client.patch(&url),
                            "HEAD" => client.head(&url),
                            "OPTIONS" => client.request(reqwest::Method::OPTIONS, &url),
                            _ => unreachable!("checked by is_allowed_preview_method"),
                        };

                        // Add filtered headers only.
                        for (key, value) in safe_request_headers(&headers) {
                            req_builder = req_builder.header(&key, &value);
                        }

                        // Add body
                        if !body_b64.is_empty() {
                            use base64::Engine;
                            if let Ok(body_bytes) = base64::engine::general_purpose::STANDARD.decode(body_b64) {
                                req_builder = req_builder.body(body_bytes);
                            }
                        }

                        // Execute request
                        let response = req_builder.send().await;
                        let response_msg = match response {
                            Ok(resp) => {
                                let status = resp.status().as_u16();
                                let resp_headers: serde_json::Map<String, serde_json::Value> = resp
                                    .headers()
                                    .iter()
                                    .map(|(k, v)| (k.to_string(), serde_json::Value::String(v.to_str().unwrap_or("").to_string())))
                                    .collect();
                                let body_bytes = resp.bytes().await.unwrap_or_default();
                                use base64::Engine;
                                let body_b64 = base64::engine::general_purpose::STANDARD.encode(&body_bytes);

                                serde_json::json!({
                                    "type": "response",
                                    "request_id": request_id,
                                    "status": status,
                                    "headers": resp_headers,
                                    "body": body_b64,
                                })
                            }
                            Err(e) => {
                                serde_json::json!({
                                    "type": "error",
                                    "request_id": request_id,
                                    "error": format!("Failed to reach local server: {}", e),
                                })
                            }
                        };

                        let _ = write.send(tokio_tungstenite::tungstenite::Message::Text(response_msg.to_string())).await;
                    }
                }
            }
            Ok(tokio_tungstenite::tungstenite::Message::Close(_)) => break,
            Err(_) => break,
            _ => {}
        }
    }

    // Connection closed or stopped by the owner.
    if let Ok(mut cfg) = app.state::<AppState>().config.lock() {
        if cfg.active_preview_session.as_deref() == Some(preview_id.as_str()) {
            cfg.active_preview_session = None;
            let _ = save_config(&app, &cfg);
        }
    }
    let snapshot = {
        let state = app.state::<AppState>();
        let mut status = match state.status.lock() {
            Ok(guard) => guard,
            Err(_) => return,
        };
        status.preview_active = false;
        status.preview_session_id = None;
        status.preview_port = None;
        status.message = "Preview tunnel closed.".to_string();
        status.clone()
    };
    set_status(&app, snapshot);
}

// ---------------------------------------------------------------- heartbeat loop
async fn heartbeat_once(app: &AppHandle) {
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    let config = match state.config.lock() {
        Ok(config) => config.clone(),
        Err(_) => return,
    };
    let Some(token) = read_credential() else {
        let mut status = match state.status.lock() {
            Ok(status) => status,
            Err(_) => return,
        };
        status.connection = "not_registered".to_string();
        status.registered = false;
        status.message = "No device credential on this computer.".to_string();
        let snapshot = status.clone();
        drop(status);
        set_status(app, snapshot);
        return;
    };

    let url = format!("{}/api/nexus/heartbeat", config.api_base);
    let response = state.http.post(url).bearer_auth(token).send().await;

    let Ok(response) = response else {
        let snapshot = {
            let mut status = match state.status.lock() {
                Ok(status) => status,
                Err(_) => return,
            };
            status.connection = "api_unreachable".to_string();
            status.message = "Cannot reach the Dev Hub API. Check that the service is running.".to_string();
            status.clone()
        };
        set_status(app, snapshot);
        return;
    };

    if response.status() == reqwest::StatusCode::UNAUTHORIZED {
        let _ = delete_credential();
        let snapshot = {
            let mut status = match state.status.lock() {
                Ok(status) => status,
                Err(_) => return,
            };
            status.connection = "not_registered".to_string();
            status.registered = false;
            status.approved = false;
            status.pending_requests.clear();
            status.message = "The credential was rejected. Enrol this workstation again.".to_string();
            status.clone()
        };
        set_status(app, snapshot);
        return;
    }

    if !response.status().is_success() {
        let snapshot = {
            let mut status = match state.status.lock() {
                Ok(status) => status,
                Err(_) => return,
            };
            status.connection = "error".to_string();
            status.message = "The API returned an unexpected status.".to_string();
            status.clone()
        };
        set_status(app, snapshot);
        return;
    }

    // Read the body before taking the status lock: a MutexGuard must not be
    // held across an await in a task that must be Send.
    let body = response.json::<serde_json::Value>().await;
    let mut status = match state.status.lock() {
        Ok(status) => status,
        Err(_) => return,
    };
    if let Ok(body) = body {
        let approved = body
            .get("approved")
            .and_then(|value| value.as_bool())
            .unwrap_or(false);
        status.registered = true;
        status.approved = approved;
        status.connection = if approved { "online" } else { "awaiting_approval" }.to_string();
        status.last_heartbeat = body
            .get("serverTime")
            .and_then(|value| value.as_str())
            .map(str::to_string);
        status.device_name = body
            .get("device")
            .and_then(|device| device.get("displayName"))
            .and_then(|value| value.as_str())
            .unwrap_or(&config.display_name)
            .to_string();
        status.pending_requests = body
            .get("pendingViewRequests")
            .and_then(|value| value.as_array())
            .map(|items| {
                items
                    .iter()
                    .map(|item| PendingRequest {
                        id: item
                            .get("id")
                            .and_then(|value| value.as_str())
                            .unwrap_or_default()
                            .to_string(),
                        note: item
                            .get("note")
                            .and_then(|value| value.as_str())
                            .map(str::to_string),
                        expires_at: item
                            .get("expiresAt")
                            .and_then(|value| value.as_str())
                            .unwrap_or_default()
                            .to_string(),
                    })
                    .collect()
            })
            .unwrap_or_default();
        status.message = if approved {
            "Connected.".to_string()
        } else {
            "Waiting for the workspace owner to approve this workstation.".to_string()
        };
    }

    let snapshot = status.clone();
    drop(status);
    set_status(app, snapshot);
}

fn spawn_heartbeat(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        loop {
            heartbeat_once(&app).await;
            tokio::time::sleep(Duration::from_secs(HEARTBEAT_SECONDS)).await;
        }
    });
}

// ------------------------------------------------------------------------ main
fn build_tray(app: &tauri::App) -> tauri::Result<()> {
    let handle = app.handle();

    let open = MenuItem::with_id(handle, "open", "Open Nexus Link", true, None::<&str>)?;
    let dashboard = MenuItem::with_id(handle, "dashboard", "Open Dev Hub", true, None::<&str>)?;
    let autostart = CheckMenuItem::with_id(
        handle,
        "autostart",
        "Start with Windows",
        true,
        app.state::<AppState>()
            .config
            .lock()
            .map(|config| config.background_startup)
            .unwrap_or(false),
        None::<&str>,
    )?;
    let disconnect = MenuItem::with_id(
        handle,
        "disconnect",
        "Disconnect and revoke credential",
        true,
        None::<&str>,
    )?;
    let quit = MenuItem::with_id(handle, "quit", "Quit Nexus Link", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(handle)?;

    let menu = Menu::with_items(
        handle,
        &[
            &MenuItem::with_id(handle, "status", tray_title(&current_status(handle)), false, None::<&str>)?,
            &separator,
            &open,
            &dashboard,
            &autostart,
            &MenuItem::with_id(handle, "disconnect-sep", "—", false, None::<&str>)?,
            &disconnect,
            &quit,
        ],
    )?;

    let mut builder = TrayIconBuilder::with_id("nexus-link")
        .tooltip("Nexus Link")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => show_window(app.clone()),
            "dashboard" => {
                let state = app.state::<AppState>();
                let config = state.config.lock().unwrap().clone();
                let _ = open_dashboard_window(app, &config);
            }
            "autostart" => {
                let state = app.state::<AppState>();
                let enabled = !state
                    .config
                    .lock()
                    .map(|config| config.background_startup)
                    .unwrap_or(false);
                let autostart_manager = app.autolaunch();
                let result = if enabled {
                    autostart_manager.enable()
                } else {
                    autostart_manager.disable()
                };
                if result.is_ok() {
                    if let Ok(mut config) = state.config.lock() {
                        config.background_startup = enabled;
                        let _ = save_config(app, &config);
                    }
                }
            }
            "disconnect" => {
                let app_handle = app.clone();
                tauri::async_runtime::spawn(async move {
                    let state = app_handle.state::<AppState>();
                    let config = state.config.lock().unwrap().clone();
                    if let Some(token) = read_credential() {
                        let _ = state
                            .http
                            .post(format!("{}/api/nexus/disconnect", config.api_base))
                            .bearer_auth(token)
                            .send()
                            .await;
                    }
                    let _ = delete_credential();
                    let mut status = state.status.lock().unwrap();
                    status.connection = "not_registered".to_string();
                    status.registered = false;
                    status.approved = false;
                    status.pending_requests.clear();
                    status.message = "Disconnected. Credential revoked.".to_string();
                    let snapshot = status.clone();
                    drop(status);
                    set_status(&app_handle, snapshot);
                });
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { .. } = event {
                let app = tray.app_handle();
                show_window(app.clone());
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder.build(app)?;
    Ok(())
}

pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec!["--background"]),
        ))
        .setup(|app| {
            let config = load_config(app.handle());
            let has_credential = read_credential().is_some();

            let status = Status {
                connection: if has_credential {
                    "offline".to_string()
                } else {
                    "not_registered".to_string()
                },
                message: if has_credential {
                    "Starting heartbeat…".to_string()
                } else {
                    "Not enrolled. Enter an enrolment token from Nexus Dev Hub.".to_string()
                },
                device_name: config.display_name.clone(),
                registered: has_credential,
                approved: false,
                last_heartbeat: None,
                pending_requests: Vec::new(),
                milestone_note: "Screen streaming and remote control are not implemented. Live previews available.".to_string(),
                preview_active: false,
                preview_session_id: None,
                preview_port: None,
            };

            app.manage(AppState {
                config: Mutex::new(config),
                status: Mutex::new(status),
                http: reqwest::Client::builder()
                    .timeout(Duration::from_secs(15))
                    .build()
                    .expect("HTTP client"),
                preview_shutdown: Mutex::new(None),
            });

            build_tray(app)?;
            spawn_heartbeat(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_state,
            save_settings,
            register_device,
            disconnect_device,
            respond_to_request,
            set_background_startup,
            open_dashboard,
            show_window,
            register_server,
            list_registered_servers,
            remove_registered_server,
            start_preview_tunnel,
            stop_preview_tunnel,
            pick_project_folder,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Nexus Link");

    app.run(|_app, event| {
        if let tauri::RunEvent::ExitRequested { api, .. } = event {
            // The tray keeps the app alive when the window is closed.
            api.prevent_exit();
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn preview_ws_url_maps_http_schemes() {
        assert_eq!(
            preview_ws_url("http://127.0.0.1:8787/", "pv1"),
            "ws://127.0.0.1:8787/api/previews/ws/publisher/pv1"
        );
        assert_eq!(
            preview_ws_url("https://hub.example.test", "pv2"),
            "wss://hub.example.test/api/previews/ws/publisher/pv2"
        );
    }

    #[test]
    fn safe_preview_path_allows_only_relative_paths() {
        assert_eq!(safe_preview_path("").as_deref(), Some("/"));
        assert_eq!(safe_preview_path("/index.html").as_deref(), Some("/index.html"));
        assert_eq!(safe_preview_path("/assets/app.js").as_deref(), Some("/assets/app.js"));
        assert!(safe_preview_path("http://evil.test/").is_none());
        assert!(safe_preview_path("//evil.test/").is_none());
        assert!(safe_preview_path("file:///C:/secret").is_none());
        assert!(safe_preview_path("/../secret").is_none());
        assert!(safe_preview_path("/%2e%2e/secret").is_none());
        assert!(safe_preview_path("/%252e%252e/secret").is_none());
        assert!(safe_preview_path("/a\\b").is_none());
        assert!(safe_preview_path("/a%5cb").is_none());
        assert!(safe_preview_path("/a%255cb").is_none());
        assert!(safe_preview_path("/%2f%2fevil.test/").is_none());
        assert!(safe_preview_path("/file%3a%2f%2f/C:/secret").is_none());
        assert!(safe_preview_path("/a%00b").is_none());
        assert!(safe_preview_path("index.html").is_none());
    }

    #[test]
    fn verify_preview_port_enforces_authoritative_match() {
        assert_eq!(verify_preview_port(None, 3000), Ok(3000));
        assert_eq!(verify_preview_port(Some(3000), 3000), Ok(3000));
        assert!(verify_preview_port(Some(4000), 3000).is_err());
        assert!(verify_preview_port(None, 80).is_err());
    }

    #[test]
    fn allowed_preview_methods_match_viewer_proxy() {
        for method in ["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"] {
            assert!(is_allowed_preview_method(method), "{method} should be allowed");
        }
        for method in ["TRACE", "CONNECT", "PROPFIND"] {
            assert!(!is_allowed_preview_method(method), "{method} should be rejected");
        }
    }

    #[test]
    fn safe_request_headers_drops_secrets_and_injection() {
        let filtered = safe_request_headers(&json!({
            "Accept": "text/html",
            "Cookie": "nexus_dev_session=secret",
            "Authorization": "Bearer ndl_secret",
            "X-CSRF-Token": "csrf",
            "Host": "127.0.0.1:8787",
            "Connection": "keep-alive",
            "Bad Header": "value",
            "X-Injected": "a\r\nX-Evil: 1",
            "Content-Type": "application/json"
        }));
        let names: Vec<&str> = filtered.iter().map(|(k, _)| k.as_str()).collect();
        assert!(names.contains(&"Accept"));
        assert!(names.contains(&"Content-Type"));
        for blocked in [
            "Cookie",
            "Authorization",
            "X-CSRF-Token",
            "Host",
            "Connection",
            "Bad Header",
            "X-Injected",
        ] {
            assert!(!names.contains(&blocked), "{blocked} should be dropped");
        }
    }
}
