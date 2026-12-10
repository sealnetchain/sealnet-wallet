use crate::miner_installer::{resolve_existing_miner_binary, validate_backend};
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Instant;
use sysinfo::System;
use tauri::{AppHandle, State};

#[cfg(target_os = "windows")]
use std::os::windows::io::AsRawHandle;
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[cfg(target_os = "windows")]
mod win_job {
    use std::ffi::c_void;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    pub struct JobHandle(HANDLE);
    unsafe impl Send for JobHandle {}
    unsafe impl Sync for JobHandle {}

    impl JobHandle {
        pub fn create_kill_on_close() -> Option<Self> {
            unsafe {
                let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                if handle.is_null() {
                    return None;
                }
                let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                let ok = SetInformationJobObject(
                    handle,
                    JobObjectExtendedLimitInformation,
                    (&raw const info).cast::<c_void>(),
                    std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                );
                if ok == 0 {
                    CloseHandle(handle);
                    return None;
                }
                Some(Self(handle))
            }
        }

        pub fn assign_process(&self, raw_proc_handle: HANDLE) {
            unsafe {
                let _ = AssignProcessToJobObject(self.0, raw_proc_handle);
            }
        }
    }

    impl Drop for JobHandle {
        fn drop(&mut self) {
            unsafe {
                if !self.0.is_null() {
                    CloseHandle(self.0);
                }
            }
        }
    }
}

#[cfg(target_os = "windows")]
mod win_priv {
    use std::ffi::c_void;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::Security::{
        GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY,
    };
    use windows_sys::Win32::System::Threading::{
        GetCurrentProcess, OpenProcess, OpenProcessToken, PROCESS_SUSPEND_RESUME,
    };

    #[link(name = "ntdll")]
    extern "system" {
        fn NtSuspendProcess(process_handle: HANDLE) -> i32;
        fn NtResumeProcess(process_handle: HANDLE) -> i32;
    }

    pub fn is_elevated() -> bool {
        unsafe {
            let mut token: HANDLE = std::ptr::null_mut();
            if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
                return false;
            }
            let mut elevation: TOKEN_ELEVATION = std::mem::zeroed();
            let mut ret_len: u32 = 0;
            let ok = GetTokenInformation(
                token,
                TokenElevation,
                (&raw mut elevation).cast::<c_void>(),
                std::mem::size_of::<TOKEN_ELEVATION>() as u32,
                &mut ret_len,
            );
            CloseHandle(token);
            ok != 0 && elevation.TokenIsElevated != 0
        }
    }

    pub fn suspend_pid(pid: u32) -> bool {
        unsafe {
            let handle = OpenProcess(PROCESS_SUSPEND_RESUME, 0, pid);
            if handle.is_null() {
                return false;
            }
            let status = NtSuspendProcess(handle);
            CloseHandle(handle);
            status == 0
        }
    }

    pub fn resume_pid(pid: u32) -> bool {
        unsafe {
            let handle = OpenProcess(PROCESS_SUSPEND_RESUME, 0, pid);
            if handle.is_null() {
                return false;
            }
            let status = NtResumeProcess(handle);
            CloseHandle(handle);
            status == 0
        }
    }
}

#[cfg(not(target_os = "windows"))]
mod win_priv {
    pub fn is_elevated() -> bool {
        false
    }
    pub fn suspend_pid(_pid: u32) -> bool {
        false
    }
    pub fn resume_pid(_pid: u32) -> bool {
        false
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartMinerRequest {
    pub backend: String,
    pub binary_path: String,
    pub args: Vec<String>,
    pub command_preview: String,
    pub pause_while_gaming: bool,
    pub gaming_processes: Vec<String>,
    #[serde(default)]
    pub power_mode: Option<String>,
    #[serde(default)]
    pub default_tdp_watts: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FriendlyMinerError {
    pub code: String,
    pub title: String,
    pub description: String,
    pub suggestion: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MinerDeviceTelemetry {
    pub index: usize,
    pub hashrate_mh: f64,
    pub temp_c: f64,
    pub power_watts: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MinerRuntimeStatus {
    pub running: bool,
    pub paused_for_game: bool,
    pub detected_game_process: Option<String>,
    pub backend: Option<String>,
    pub hashrate_mh: f64,
    pub devices: Vec<MinerDeviceTelemetry>,
    pub accepted_shares: u64,
    pub rejected_shares: u64,
    pub stale_shares: u64,
    pub last_share_kind: Option<String>,
    pub uptime_sec: u64,
    pub command_preview: String,
    pub recent_logs: Vec<String>,
    pub binary_available: bool,
    pub is_admin: bool,
    pub nvml_permission_needed: bool,
    pub software_duty_active: bool,
    pub power_mode: String,
    pub message: Option<String>,
    pub friendly_error: Option<FriendlyMinerError>,
}

#[derive(Default)]
pub struct MinerInner {
    pub child: Option<Child>,
    pub child_pid: Option<u32>,
    #[cfg(target_os = "windows")]
    pub job: Option<win_job::JobHandle>,
    pub active_request: Option<StartMinerRequest>,
    pub user_wants_mining: bool,
    pub paused_for_game: bool,
    pub detected_game_process: Option<String>,
    pub pause_while_gaming: bool,
    pub gaming_processes: Vec<String>,
    pub hashrate_mh: f64,
    pub devices: Vec<MinerDeviceTelemetry>,
    pub accepted_shares: u64,
    pub rejected_shares: u64,
    pub stale_shares: u64,
    pub last_share_kind: Option<String>,
    pub started_at: Option<Instant>,
    pub last_game_check_at: Option<Instant>,
    pub last_api_update_at: Option<Instant>,
    pub low_hashrate_streak: u8,
    pub logs: VecDeque<String>,
    pub binary_available: bool,
    pub nvml_permission_needed: bool,
    pub software_duty_active: bool,
    pub duty_generation: u64,
    pub stratum_connected: bool,
    pub first_pool_error_at: Option<Instant>,
    pub pending_pool_error: Option<FriendlyMinerError>,
    pub message: Option<String>,
    pub friendly_error: Option<FriendlyMinerError>,
}

pub struct MinerManagerState {
    pub inner: Arc<Mutex<MinerInner>>,
}

impl Default for MinerManagerState {
    fn default() -> Self {
        Self {
            inner: Arc::new(Mutex::new(MinerInner::default())),
        }
    }
}

fn translate_miner_error(raw: &str, logs: &VecDeque<String>) -> Option<FriendlyMinerError> {
    let mut combined = raw.to_lowercase();
    for l in logs.iter().rev().take(12) {
        combined.push(' ');
        combined.push_str(&l.to_lowercase());
    }

    if combined.contains("virus")
        || combined.contains("potentially unwanted")
        || combined.contains("os error 225")
        || combined.contains("quarantine")
        || combined.contains("defender")
        || combined.contains("access is denied")
        || combined.contains("os error 5")
    {
        return Some(FriendlyMinerError {
            code: "defender_blocked".to_string(),
            title: "Windows Security Blocked the Miner File".to_string(),
            description: "Windows Defender or your antivirus paused or quarantined the mining helper because crypto miners often trigger generic security warnings.".to_string(),
            suggestion: "Open Windows Security → Virus & threat protection → Protection history, allow the SealNet miners folder, then click Start Mining again.".to_string(),
        });
    }

    if combined.contains("miner binary not found") || combined.contains("os error 2") {
        return Some(FriendlyMinerError {
            code: "binary_missing".to_string(),
            title: "Miner Engine Needs to Be Placed in App Folder".to_string(),
            description: "The GPU mining helper binary isn't present in the miners/ folder yet (or was removed by antivirus).".to_string(),
            suggestion: "Place the verified miner file (Rigel, TeamRedMiner, or BzMiner) into the SealNet miners/ folder and add an antivirus exclusion if needed.".to_string(),
        });
    }

    if combined.contains("cuda error")
        || combined.contains("no cuda-capable device")
        || combined.contains("no cuda device")
        || combined.contains("cuda_error_out_of_memory")
        || combined.contains("out of memory")
        || combined.contains("driver version is insufficient")
        || combined.contains("insufficient driver")
        || combined.contains("opencl error")
        || combined.contains("failed to initialize nvml")
        || combined.contains("nvml error")
        || combined.contains("no usable gpu")
        || combined.contains("no supported devices")
    {
        return Some(FriendlyMinerError {
            code: "gpu_driver".to_string(),
            title: "Graphics Driver Needs Attention".to_string(),
            description: "Your GPU driver could not initialize KAWPOW memory or reported an outdated CUDA/OpenCL runtime.".to_string(),
            suggestion: "Update to the latest NVIDIA GeForce or AMD Adrenalin drivers, or switch GPU Mode to Eco if another app is using VRAM.".to_string(),
        });
    }

    if combined.contains("connection refused")
        || combined.contains("connection failed")
        || combined.contains("failed to connect")
        || combined.contains("unable to connect")
        || combined.contains("timed out")
        || combined.contains("socket closed")
        || combined.contains("socket error")
        || combined.contains("authorizing failed")
        || combined.contains("could not resolve")
    {
        return Some(FriendlyMinerError {
            code: "stratum_connection".to_string(),
            title: "Cannot Reach Mining Pool Right Now".to_string(),
            description: "The connection to stratum+tcp://stratum.sealnetchain.tech:3333 dropped or was blocked by your network firewall.".to_string(),
            suggestion: "Check your internet connection, ensure port 3333 outbound is allowed, or verify the pool URL inside Settings → Mining & Pool.".to_string(),
        });
    }

    if combined.contains("invalid value") || combined.contains("miner exited with status") {
        return Some(FriendlyMinerError {
            code: "miner_config_error".to_string(),
            title: "Miner Engine Stopped Unexpectedly".to_string(),
            description: "The GPU mining engine exited before hashing started. Check the console output below for details.".to_string(),
            suggestion: "Reset custom CLI flags in Settings → Mining & Pool or click Retry Start Mining.".to_string(),
        });
    }

    None
}

fn resolve_binary_path(app: &AppHandle, raw_path: &str, backend: &str) -> Result<PathBuf, String> {
    let valid_backend = validate_backend(backend)?;
    resolve_existing_miner_binary(app, raw_path, valid_backend).ok_or_else(|| {
        format!("Miner binary for '{valid_backend}' was not found in the SealNet miners folder.")
    })
}

fn validate_miner_args(args: &[String]) -> Result<Vec<String>, String> {
    let mut cleaned = Vec::with_capacity(args.len());
    let mut idx = 0;
    while idx < args.len() {
        let token = &args[idx];
        let trimmed = token.trim();
        if trimmed.is_empty() {
            idx += 1;
            continue;
        }
        if trimmed
            .chars()
            .any(|c| c.is_control() || matches!(c, ';' | '&' | '|' | '`' | '$' | '>' | '<'))
        {
            return Err(
                "Rejected miner CLI argument containing unsafe shell characters.".to_string(),
            );
        }
        let lower = trimmed.to_ascii_lowercase();
        if lower == "0.0.0.0" || lower.contains("0.0.0.0:") {
            return Err(
                "Binding miner telemetry API to 0.0.0.0 is prohibited; only 127.0.0.1 is allowed."
                    .to_string(),
            );
        }
        if lower == "--on-crash"
            || lower.starts_with("--on-crash=")
            || lower == "--script-on-crash"
            || lower.starts_with("--script-on-crash=")
            || lower == "--script_on_crash"
            || lower.starts_with("--script_on_crash=")
            || lower == "--watchdog-script"
            || lower.starts_with("--watchdog-script=")
            || lower == "--exec"
            || lower.starts_with("--exec=")
        {
            return Err("Script-execution miner flags are disabled for security.".to_string());
        }
        if lower == "--api_listen"
            || lower.starts_with("--api_listen=")
            || lower == "--api-bind"
            || lower.starts_with("--api-bind=")
            || lower == "--http_address"
            || lower.starts_with("--http_address=")
            || lower == "--http_host"
            || lower.starts_with("--http_host=")
        {
            let val_opt = trimmed.split_once('=').map(|(_, v)| v).or_else(|| {
                if !trimmed.contains('=') {
                    args.get(idx + 1).map(|s| s.as_str())
                } else {
                    None
                }
            });
            if let Some(val) = val_opt {
                let v_lower = val.trim().to_ascii_lowercase();
                if !(v_lower == "127.0.0.1"
                    || v_lower.starts_with("127.0.0.1:")
                    || v_lower == "localhost"
                    || v_lower.starts_with("localhost:"))
                {
                    return Err(
                        "Local miner telemetry API must bind exclusively to 127.0.0.1.".to_string(),
                    );
                }
            }
        }
        cleaned.push(trimmed.to_string());
        idx += 1;
    }
    Ok(cleaned)
}

fn push_log(inner: &mut MinerInner, line: String) {
    if inner.logs.len() >= 100 {
        inner.logs.pop_front();
    }
    let empty_history = VecDeque::new();
    if let Some(fe) = translate_miner_error(&line, &empty_history) {
        if fe.code == "stratum_connection" {
            inner.stratum_connected = false;
            if inner.first_pool_error_at.is_none() {
                inner.first_pool_error_at = Some(Instant::now());
            }
            inner.pending_pool_error = Some(fe);
        } else {
            inner.friendly_error = Some(fe);
        }
    }
    inner.logs.push_back(line);
}

fn update_smoothed_hashrate(inner: &mut MinerInner, sample_mh: f64, from_api: bool) {
    if !sample_mh.is_finite() || sample_mh <= 0.0 || sample_mh >= 50_000.0 {
        return;
    }

    // Prefer structured local HTTP API over noisy stdout lines when API is active
    if !from_api {
        if let Some(last_api) = inner.last_api_update_at {
            if last_api.elapsed().as_secs() < 10 {
                return;
            }
        }
    }

    // Reject single-tick extreme drops (e.g. 13.22 -> 1.22 MH/s) unless repeated
    if inner.hashrate_mh > 1.0 && sample_mh < inner.hashrate_mh * 0.25 {
        inner.low_hashrate_streak = inner.low_hashrate_streak.saturating_add(1);
        if inner.low_hashrate_streak < 2 {
            return;
        }
    } else {
        inner.low_hashrate_streak = 0;
    }

    if inner.hashrate_mh <= 0.0 {
        inner.hashrate_mh = sample_mh;
    } else if from_api {
        inner.hashrate_mh = inner.hashrate_mh * 0.35 + sample_mh * 0.65;
    } else {
        inner.hashrate_mh = inner.hashrate_mh * 0.70 + sample_mh * 0.30;
    }

    inner.stratum_connected = true;
    inner.first_pool_error_at = None;
    inner.pending_pool_error = None;
    inner.friendly_error = None;
}

fn parse_hashrate_mh_from_log(lower: &str) -> Option<f64> {
    for (unit, divisor) in [("mh/s", 1.0), ("kh/s", 1_000.0)] {
        if let Some(idx) = lower.find(unit) {
            let prefix = lower[..idx].trim();
            if let Some(token) = prefix.split_whitespace().last() {
                let cleaned = token.trim_matches(|c: char| !c.is_ascii_digit() && c != '.');
                if let Ok(val) = cleaned.parse::<f64>() {
                    return Some(val / divisor);
                }
            }
        }
    }
    None
}

fn parse_miner_log_line(inner: &mut MinerInner, line: &str) {
    let lower = line.to_lowercase();

    // Only parse hashrate from complete summary lines, never transient per-GPU frames
    let is_per_gpu_line =
        lower.contains("gpu #") || lower.contains("gpu#") || lower.contains("gpu0") || lower.contains("gpu1");
    let is_summary_line =
        lower.contains("total") || lower.contains("summary") || lower.contains("kawpow") || !is_per_gpu_line;

    if is_summary_line {
        if let Some(mh) = parse_hashrate_mh_from_log(&lower) {
            update_smoothed_hashrate(inner, mh, false);
        }
    }

    if lower.contains("accepted") || lower.contains("share accepted") {
        inner.accepted_shares += 1;
        inner.last_share_kind = Some("accepted".to_string());
        inner.stratum_connected = true;
        inner.first_pool_error_at = None;
        inner.pending_pool_error = None;
        inner.friendly_error = None;
    }
    if (lower.contains("connected")
        && !lower.contains("connecting")
        && !lower.contains("disconnected"))
        || lower.contains("authorized")
        || lower.contains("extranonce")
        || lower.contains("new job")
    {
        inner.stratum_connected = true;
        inner.first_pool_error_at = None;
        inner.pending_pool_error = None;
        inner.friendly_error = None;
    }
    if lower.contains("stale")
        || lower.contains("job not found")
        || lower.contains("work expired")
        || lower.contains("unknown work")
    {
        inner.stale_shares += 1;
        inner.last_share_kind = Some("stale".to_string());
    } else if lower.contains("rejected")
        || lower.contains("invalid share")
        || lower.contains("low difficulty")
        || lower.contains("duplicate share")
    {
        inner.rejected_shares += 1;
        inner.last_share_kind = Some("rejected".to_string());
    }
    if (lower.contains("failed to set power limit")
        || lower.contains("failed to set locked core")
        || lower.contains("requires administrator"))
        && (lower.contains("nopermission")
            || lower.contains("permission")
            || lower.contains("administrator"))
    {
        inner.nvml_permission_needed = true;
    }
}

fn reset_nvidia_stock_limits_if_elevated(req: &StartMinerRequest) {
    if !win_priv::is_elevated() || req.backend != "rigel" {
        return;
    }
    if req.power_mode.as_deref() != Some("max") {
        return;
    }
    let mut rgc = Command::new("nvidia-smi");
    rgc.arg("-rgc");
    #[cfg(target_os = "windows")]
    rgc.creation_flags(CREATE_NO_WINDOW);
    let _ = rgc.output();

    if let Some(tdp) = req.default_tdp_watts {
        if tdp >= 50.0 {
            let mut pl = Command::new("nvidia-smi");
            pl.args(["-pl", &format!("{:.0}", tdp.round())]);
            #[cfg(target_os = "windows")]
            pl.creation_flags(CREATE_NO_WINDOW);
            let _ = pl.output();
        }
    }
}

fn spawn_duty_cycle_controller(inner_arc: &Arc<Mutex<MinerInner>>, pid: u32, gen: u64) {
    let shared = Arc::clone(inner_arc);
    thread::spawn(move || {
        loop {
            thread::sleep(std::time::Duration::from_millis(250));
            let (should_exit, should_throttle, active_ms, pause_ms) = {
                let Ok(mut guard) = shared.lock() else {
                    break;
                };
                if guard.duty_generation != gen
                    || guard.child.is_none()
                    || !guard.user_wants_mining
                    || guard.paused_for_game
                {
                    guard.software_duty_active = false;
                    (true, false, 0u64, 0u64)
                } else {
                    let mode = guard
                        .active_request
                        .as_ref()
                        .and_then(|r| r.power_mode.clone())
                        .unwrap_or_else(|| "balanced".to_string());
                    // Start effort throttling immediately once DAG is built and hashing starts
                    let ready = guard.hashrate_mh > 0.0;
                    let needs_throttle = mode != "max";
                    if ready && needs_throttle {
                        guard.software_duty_active = true;
                        let (a, p) = if mode == "eco" {
                            // Eco: ~40% effort
                            (400, 600)
                        } else {
                            // Balanced: ~85% effort
                            (850, 150)
                        };
                        (false, true, a, p)
                    } else {
                        guard.software_duty_active = false;
                        (false, false, 0, 0)
                    }
                }
            };

            if should_exit {
                let _ = win_priv::resume_pid(pid);
                break;
            }
            if !should_throttle {
                continue;
            }

            // Active burst window
            let mut active_elapsed = 0u64;
            let mut aborted = false;
            while active_elapsed < active_ms {
                let step = (active_ms - active_elapsed).min(150);
                thread::sleep(std::time::Duration::from_millis(step));
                active_elapsed += step;
                if let Ok(guard) = shared.lock() {
                    let mode = guard
                        .active_request
                        .as_ref()
                        .and_then(|r| r.power_mode.clone())
                        .unwrap_or_else(|| "balanced".to_string());
                    if guard.duty_generation != gen
                        || guard.child.is_none()
                        || !guard.user_wants_mining
                        || guard.paused_for_game
                        || mode == "max"
                    {
                        aborted = true;
                        break;
                    }
                }
            }
            if aborted {
                continue;
            }

            // Quiet pause window (reduces average GPU power & heat safely)
            if win_priv::suspend_pid(pid) {
                let pause_steps = (pause_ms / 150).max(1);
                for _ in 0..pause_steps {
                    thread::sleep(std::time::Duration::from_millis(150));
                    if let Ok(guard) = shared.lock() {
                        if guard.duty_generation != gen
                            || guard.child.is_none()
                            || !guard.user_wants_mining
                            || guard.paused_for_game
                        {
                            break;
                        }
                    }
                }
                let _ = win_priv::resume_pid(pid);
            }
        }
    });
}

fn spawn_child_process(
    app: &AppHandle,
    inner_arc: &Arc<Mutex<MinerInner>>,
    req: &StartMinerRequest,
) -> Result<(), String> {
    let valid_backend = validate_backend(&req.backend)?;
    let safe_args = validate_miner_args(&req.args)?;
    let resolved = resolve_binary_path(app, &req.binary_path, valid_backend)?;
    if !resolved.is_file() {
        return Err(format!(
            "Miner binary not found at '{}'. Place the official {} binary there or configure its path in config.json.",
            resolved.display(),
            valid_backend
        ));
    }

    reset_nvidia_stock_limits_if_elevated(req);

    let mut cmd = Command::new(&resolved);
    cmd.args(&safe_args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to launch {}: {e}", req.backend))?;

    #[cfg(target_os = "windows")]
    let job_handle = {
        let job = win_job::JobHandle::create_kill_on_close();
        if let Some(ref j) = job {
            j.assign_process(child.as_raw_handle() as windows_sys::Win32::Foundation::HANDLE);
        }
        job
    };

    if let Some(stdout) = child.stdout.take() {
        let shared = Arc::clone(inner_arc);
        thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines().map_while(Result::ok) {
                if let Ok(mut guard) = shared.lock() {
                    parse_miner_log_line(&mut guard, &line);
                    push_log(&mut guard, line);
                }
            }
        });
    }

    if let Some(stderr) = child.stderr.take() {
        let shared = Arc::clone(inner_arc);
        thread::spawn(move || {
            let reader = BufReader::new(stderr);
            for line in reader.lines().map_while(Result::ok) {
                if let Ok(mut guard) = shared.lock() {
                    parse_miner_log_line(&mut guard, &line);
                    push_log(&mut guard, line);
                }
            }
        });
    }

    let child_pid = child.id();
    let mut guard = inner_arc.lock().map_err(|_| "State lock error")?;
    #[cfg(target_os = "windows")]
    {
        guard.job = job_handle;
    }
    guard.duty_generation = guard.duty_generation.wrapping_add(1);
    let gen = guard.duty_generation;
    guard.child = Some(child);
    guard.child_pid = Some(child_pid);
    guard.binary_available = true;
    guard.nvml_permission_needed = false;
    guard.software_duty_active = false;
    guard.stratum_connected = false;
    guard.first_pool_error_at = None;
    guard.pending_pool_error = None;
    guard.started_at = Some(Instant::now());
    guard.message = None;
    guard.friendly_error = None;
    drop(guard);

    #[cfg(target_os = "windows")]
    spawn_duty_cycle_controller(inner_arc, child_pid, gen);

    Ok(())
}

pub fn kill_child(inner: &mut MinerInner) {
    inner.duty_generation = inner.duty_generation.wrapping_add(1);
    inner.software_duty_active = false;
    if let Some(pid) = inner.child_pid.take() {
        let _ = win_priv::resume_pid(pid);
    }
    if let Some(mut child) = inner.child.take() {
        let pid = child.id();
        let _ = win_priv::resume_pid(pid);
        let _ = child.kill();
        #[cfg(target_os = "windows")]
        {
            let mut tk = Command::new("taskkill");
            tk.args(["/F", "/T", "/PID", &pid.to_string()]);
            tk.creation_flags(CREATE_NO_WINDOW);
            let _ = tk.output();
        }
        let _ = child.wait();
    }
    #[cfg(target_os = "windows")]
    {
        // Dropping JobHandle closes the kernel handle, triggering KILL_ON_JOB_CLOSE
        inner.job = None;
    }
    inner.hashrate_mh = 0.0;
    inner.low_hashrate_streak = 0;
    inner.last_api_update_at = None;
    inner.devices.clear();
}

pub fn shutdown_miner_sync(state: &MinerManagerState) {
    if let Ok(mut guard) = state.inner.lock() {
        kill_child(&mut guard);
        guard.user_wants_mining = false;
        guard.paused_for_game = false;
        guard.detected_game_process = None;
    }
}

fn find_running_game(gaming_processes: &[String]) -> Option<String> {
    if gaming_processes.is_empty() {
        return None;
    }
    let mut sys = System::new();
    sys.refresh_processes(sysinfo::ProcessesToUpdate::All, true);

    for proc_info in sys.processes().values() {
        let name = proc_info.name().to_string_lossy().to_lowercase();
        for g in gaming_processes {
            let target = g.trim().to_lowercase();
            if !target.is_empty() && name == target {
                return Some(proc_info.name().to_string_lossy().to_string());
            }
        }
    }
    None
}

fn build_status(inner: &mut MinerInner) -> MinerRuntimeStatus {
    // Check if child exited unexpectedly
    if let Some(child) = inner.child.as_mut() {
        if let Ok(Some(exit)) = child.try_wait() {
            inner.child = None;
            #[cfg(target_os = "windows")]
            {
                inner.job = None;
            }
            inner.hashrate_mh = 0.0;
            inner.devices.clear();
            if inner.user_wants_mining && !inner.paused_for_game {
                inner.user_wants_mining = false;
                let msg = format!("Miner exited with status {exit}");
                if inner.friendly_error.is_none() {
                    inner.friendly_error = translate_miner_error(&msg, &inner.logs);
                }
                inner.message = Some(msg);
            }
        }
    }

    let running = inner.child.is_some();
    if running && (inner.hashrate_mh > 0.0 || inner.accepted_shares > 0) {
        inner.stratum_connected = true;
        inner.first_pool_error_at = None;
        inner.pending_pool_error = None;
        inner.friendly_error = None;
    } else if running
        && !inner.stratum_connected
        && inner.accepted_shares == 0
        && inner.hashrate_mh <= 0.0
    {
        if let (Some(err_at), Some(ref pending)) =
            (inner.first_pool_error_at, inner.pending_pool_error.clone())
        {
            if err_at.elapsed().as_secs() > 15 {
                inner.friendly_error = Some(pending.clone());
            }
        }
    }
    let uptime_sec = if running {
        inner.started_at.map(|s| s.elapsed().as_secs()).unwrap_or(0)
    } else {
        0
    };

    MinerRuntimeStatus {
        running,
        paused_for_game: inner.paused_for_game,
        detected_game_process: inner.detected_game_process.clone(),
        backend: inner.active_request.as_ref().map(|r| r.backend.clone()),
        hashrate_mh: inner.hashrate_mh,
        devices: inner.devices.clone(),
        accepted_shares: inner.accepted_shares,
        rejected_shares: inner.rejected_shares,
        stale_shares: inner.stale_shares,
        last_share_kind: inner.last_share_kind.clone(),
        uptime_sec,
        command_preview: inner
            .active_request
            .as_ref()
            .map(|r| r.command_preview.clone())
            .unwrap_or_default(),
        recent_logs: inner.logs.iter().cloned().collect(),
        binary_available: inner.binary_available,
        is_admin: win_priv::is_elevated(),
        nvml_permission_needed: inner.nvml_permission_needed,
        software_duty_active: inner.software_duty_active,
        power_mode: inner
            .active_request
            .as_ref()
            .and_then(|r| r.power_mode.clone())
            .unwrap_or_else(|| "balanced".to_string()),
        message: inner.message.clone(),
        friendly_error: inner.friendly_error.clone(),
    }
}

#[tauri::command]
pub fn restart_as_admin(app: AppHandle, state: State<'_, MinerManagerState>) -> Result<(), String> {
    shutdown_miner_sync(&state);

    #[cfg(target_os = "windows")]
    {
        let exe =
            std::env::current_exe().map_err(|e| format!("Failed to locate executable: {e}"))?;
        Command::new("powershell")
            .args([
                "-NoProfile",
                "-WindowStyle",
                "Hidden",
                "-Command",
                "Start-Process -FilePath $env:SEALNET_ELEVATE_EXE -Verb RunAs",
            ])
            .env("SEALNET_ELEVATE_EXE", exe)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("Elevation prompt canceled or failed: {e}"))?;
        app.exit(0);
        return Ok(());
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = app;
        Err("Administrator elevation is only required on Windows.".to_string())
    }
}

#[tauri::command]
pub fn start_miner(
    app: AppHandle,
    state: State<'_, MinerManagerState>,
    request: StartMinerRequest,
) -> Result<MinerRuntimeStatus, String> {
    {
        let mut guard = state.inner.lock().map_err(|_| "State lock error")?;
        kill_child(&mut guard);
        guard.active_request = Some(request.clone());
        guard.user_wants_mining = true;
        guard.pause_while_gaming = request.pause_while_gaming;
        guard.gaming_processes = request.gaming_processes.clone();
        guard.paused_for_game = false;
        guard.detected_game_process = None;
        guard.accepted_shares = 0;
        guard.rejected_shares = 0;
        guard.stale_shares = 0;
        guard.last_share_kind = None;
        guard.stratum_connected = false;
        guard.first_pool_error_at = None;
        guard.pending_pool_error = None;
        guard.last_game_check_at = None;
        guard.last_api_update_at = None;
        guard.low_hashrate_streak = 0;
        guard.devices.clear();
        guard.logs.clear();
        guard.friendly_error = None;
    }

    if request.pause_while_gaming {
        if let Some(game) = find_running_game(&request.gaming_processes) {
            let mut guard = state.inner.lock().map_err(|_| "State lock error")?;
            guard.paused_for_game = true;
            guard.detected_game_process = Some(game.clone());
            guard.message = Some(format!("Paused automatically while {game} is running."));
            return Ok(build_status(&mut guard));
        }
    }

    if let Err(err) = spawn_child_process(&app, &state.inner, &request) {
        let mut guard = state.inner.lock().map_err(|_| "State lock error")?;
        guard.user_wants_mining = false;
        guard.binary_available = false;
        guard.friendly_error = translate_miner_error(&err, &guard.logs);
        guard.message = Some(err.clone());
        return Err(err);
    }

    let mut guard = state.inner.lock().map_err(|_| "State lock error")?;
    Ok(build_status(&mut guard))
}

#[tauri::command]
pub fn stop_miner(state: State<'_, MinerManagerState>) -> Result<MinerRuntimeStatus, String> {
    let mut guard = state.inner.lock().map_err(|_| "State lock error")?;
    kill_child(&mut guard);
    guard.user_wants_mining = false;
    guard.paused_for_game = false;
    guard.detected_game_process = None;
    guard.stratum_connected = false;
    guard.first_pool_error_at = None;
    guard.pending_pool_error = None;
    guard.friendly_error = None;
    guard.message = Some("Mining stopped.".to_string());
    Ok(build_status(&mut guard))
}

#[tauri::command]
pub fn set_game_guard(
    state: State<'_, MinerManagerState>,
    pause_while_gaming: bool,
    gaming_processes: Vec<String>,
) -> Result<(), String> {
    let mut guard = state.inner.lock().map_err(|_| "State lock error")?;
    guard.pause_while_gaming = pause_while_gaming;
    guard.gaming_processes = gaming_processes;
    Ok(())
}

async fn poll_local_miner_api(
    backend: &str,
) -> Option<(f64, u64, u64, u64, Vec<MinerDeviceTelemetry>)> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_millis(600))
        .build()
        .ok()?;

    if backend == "rigel" {
        let val: serde_json::Value = client
            .get("http://127.0.0.1:5000")
            .send()
            .await
            .ok()?
            .json()
            .await
            .ok()?;

        let raw_hs = val
            .get("hashrate")
            .and_then(|h| h.get("kawpow"))
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);
        let mh = if raw_hs > 10_000.0 {
            raw_hs / 1_000_000.0
        } else {
            raw_hs
        };
        let stat = val
            .get("solution_stat")
            .and_then(|s| s.get("kawpow"))
            .or_else(|| val.get("solution_stat"));
        let acc = stat
            .and_then(|s| s.get("accepted"))
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        let rej = stat
            .and_then(|s| s.get("rejected"))
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        let stale = stat
            .and_then(|s| s.get("stale"))
            .and_then(|v| v.as_u64())
            .unwrap_or(0);

        let mut devices = Vec::new();
        if let Some(arr) = val.get("devices").and_then(|d| d.as_array()) {
            for (i, dev) in arr.iter().enumerate() {
                if !dev
                    .get("selected")
                    .and_then(|s| s.as_bool())
                    .unwrap_or(true)
                {
                    continue;
                }
                let index = dev.get("id").and_then(|v| v.as_u64()).unwrap_or(i as u64) as usize;
                let dev_raw_hs = dev
                    .get("hashrate")
                    .and_then(|h| h.get("kawpow"))
                    .and_then(|v| v.as_f64())
                    .unwrap_or(0.0);
                let dev_mh = if dev_raw_hs > 10_000.0 {
                    dev_raw_hs / 1_000_000.0
                } else {
                    dev_raw_hs
                };
                let mon = dev.get("monitoring_info");
                let temp_c = mon
                    .and_then(|m| m.get("core_temperature"))
                    .and_then(|v| v.as_f64())
                    .unwrap_or(0.0);
                let power_watts = mon
                    .and_then(|m| m.get("power_usage"))
                    .and_then(|v| v.as_f64())
                    .unwrap_or(0.0);
                devices.push(MinerDeviceTelemetry {
                    index,
                    hashrate_mh: dev_mh,
                    temp_c,
                    power_watts,
                });
            }
        }
        return Some((mh, acc, rej, stale, devices));
    }

    if backend == "bzminer" {
        let val: serde_json::Value = client
            .get("http://127.0.0.1:4014/status")
            .send()
            .await
            .ok()?
            .json()
            .await
            .ok()?;
        let pools = val.get("pools").and_then(|p| p.as_array());
        if let Some(first) = pools.and_then(|a| a.first()) {
            let mh = first
                .get("hashrate")
                .and_then(|v| v.as_f64())
                .map(|h| if h > 10_000.0 { h / 1_000_000.0 } else { h })
                .unwrap_or(0.0);
            let acc = first
                .get("valid_solutions")
                .and_then(|v| v.as_u64())
                .unwrap_or(0);
            let rej = first
                .get("rejected_solutions")
                .and_then(|v| v.as_u64())
                .unwrap_or(0);
            let stale = first
                .get("stale_solutions")
                .and_then(|v| v.as_u64())
                .unwrap_or(0);
            let mut devices = Vec::new();
            if let Some(arr) = val.get("devices").and_then(|d| d.as_array()) {
                for (i, dev) in arr.iter().enumerate() {
                    let index = dev
                        .get("id")
                        .or_else(|| dev.get("index"))
                        .and_then(|v| v.as_u64())
                        .unwrap_or(i as u64) as usize;
                    let raw_dev_hs = dev
                        .get("hashrate")
                        .and_then(|h| {
                            h.as_array()
                                .and_then(|a| a.first())
                                .and_then(|v| v.as_f64())
                                .or_else(|| h.as_f64())
                        })
                        .unwrap_or(0.0);
                    let dev_mh = if raw_dev_hs > 10_000.0 {
                        raw_dev_hs / 1_000_000.0
                    } else {
                        raw_dev_hs
                    };
                    let temp_c = dev
                        .get("core_temp")
                        .or_else(|| dev.get("temperature"))
                        .and_then(|v| v.as_f64())
                        .unwrap_or(0.0);
                    let power_watts = dev.get("power").and_then(|v| v.as_f64()).unwrap_or(0.0);
                    devices.push(MinerDeviceTelemetry {
                        index,
                        hashrate_mh: dev_mh,
                        temp_c,
                        power_watts,
                    });
                }
            }
            return Some((mh, acc, rej, stale, devices));
        }
    }

    None
}

#[tauri::command]
pub async fn get_miner_status(
    app: AppHandle,
    state: State<'_, MinerManagerState>,
) -> Result<MinerRuntimeStatus, String> {
    let (
        should_check_game,
        game_check_due,
        user_wants,
        pause_guard,
        processes,
        was_paused,
        req_opt,
        active_backend,
        is_running,
    ) = {
        let guard = state.inner.lock().map_err(|_| "State lock error")?;
        let due = guard
            .last_game_check_at
            .map(|t| t.elapsed().as_secs() >= 15)
            .unwrap_or(true);
        (
            guard.user_wants_mining && guard.pause_while_gaming,
            due,
            guard.user_wants_mining,
            guard.pause_while_gaming,
            guard.gaming_processes.clone(),
            guard.paused_for_game,
            guard.active_request.clone(),
            guard.active_request.as_ref().map(|r| r.backend.clone()),
            guard.child.is_some(),
        )
    };

    if is_running {
        if let Some(ref backend) = active_backend {
            if let Some((mh, acc, rej, stale, devices)) = poll_local_miner_api(backend).await {
                if let Ok(mut guard) = state.inner.lock() {
                    guard.devices = devices;
                    if mh > 0.0 {
                        guard.last_api_update_at = Some(Instant::now());
                        update_smoothed_hashrate(&mut guard, mh, true);
                    }
                    if acc > guard.accepted_shares {
                        guard.accepted_shares = acc;
                        guard.last_share_kind = Some("accepted".to_string());
                        guard.stratum_connected = true;
                        guard.first_pool_error_at = None;
                        guard.pending_pool_error = None;
                        guard.friendly_error = None;
                    }
                    if stale > guard.stale_shares {
                        guard.stale_shares = stale;
                        guard.last_share_kind = Some("stale".to_string());
                    }
                    if rej > guard.rejected_shares {
                        guard.rejected_shares = rej;
                        if guard.last_share_kind.as_deref() != Some("stale") {
                            guard.last_share_kind = Some("rejected".to_string());
                        }
                    }
                }
            }
        }
    }

    if should_check_game && game_check_due {
        let detected = find_running_game(&processes);
        if let Ok(mut guard) = state.inner.lock() {
            guard.last_game_check_at = Some(Instant::now());
        }
        if let Some(game) = detected {
            let mut guard = state.inner.lock().map_err(|_| "State lock error")?;
            if guard.child.is_some() {
                kill_child(&mut guard);
                push_log(
                    &mut guard,
                    format!("[GameGuard] Detected {game} — pausing miner automatically."),
                );
            }
            guard.paused_for_game = true;
            guard.detected_game_process = Some(game.clone());
            guard.message = Some(format!("Paused while gaming ({game})"));
            return Ok(build_status(&mut guard));
        } else if was_paused && user_wants {
            if let Some(req) = req_opt {
                if spawn_child_process(&app, &state.inner, &req).is_ok() {
                    let mut guard = state.inner.lock().map_err(|_| "State lock error")?;
                    guard.paused_for_game = false;
                    guard.detected_game_process = None;
                    push_log(
                        &mut guard,
                        "[GameGuard] Game exited — resuming SealNet miner.".to_string(),
                    );
                    return Ok(build_status(&mut guard));
                }
            }
        }
    } else if !pause_guard && was_paused && user_wants {
        if let Some(req) = req_opt {
            if spawn_child_process(&app, &state.inner, &req).is_ok() {
                let mut guard = state.inner.lock().map_err(|_| "State lock error")?;
                guard.paused_for_game = false;
                guard.detected_game_process = None;
                return Ok(build_status(&mut guard));
            }
        }
    }

    let mut guard = state.inner.lock().map_err(|_| "State lock error")?;
    Ok(build_status(&mut guard))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hashrate_smoothing_startup_ramp_and_steady_state() {
        let mut inner = MinerInner::default();

        // Transient zero during DAG warmup keeps hashrate at 0.0
        update_smoothed_hashrate(&mut inner, 0.0, false);
        assert_eq!(inner.hashrate_mh, 0.0);

        // First positive ramp reading sets initial hashrate directly
        update_smoothed_hashrate(&mut inner, 0.95, false);
        assert!((inner.hashrate_mh - 0.95).abs() < 1e-6);
        assert!(inner.stratum_connected);

        // Ramp toward full card speed smooths cleanly
        update_smoothed_hashrate(&mut inner, 13.0, false);
        let expected_ramp = 0.95 * 0.70 + 13.0 * 0.30;
        assert!((inner.hashrate_mh - expected_ramp).abs() < 1e-6);

        // Steady-state averaging settles smoothly via stdout 0.70/0.30 and API 0.35/0.65
        update_smoothed_hashrate(&mut inner, 13.4, false);
        let expected_stdout = expected_ramp * 0.70 + 13.4 * 0.30;
        assert!((inner.hashrate_mh - expected_stdout).abs() < 1e-6);

        inner.last_api_update_at = Some(Instant::now());
        update_smoothed_hashrate(&mut inner, 13.6, true);
        let expected_api = expected_stdout * 0.35 + 13.6 * 0.65;
        assert!((inner.hashrate_mh - expected_api).abs() < 1e-6);

        // Noisy stdout tick within 10s of a fresh API update is ignored
        update_smoothed_hashrate(&mut inner, 19.5, false);
        assert!((inner.hashrate_mh - expected_api).abs() < 1e-6);
    }

    #[test]
    fn hashrate_smoothing_ignores_transient_zeros_and_invalid_samples() {
        let mut inner = MinerInner::default();
        update_smoothed_hashrate(&mut inner, 13.25, true);

        for invalid in [0.0, -4.5, f64::NAN, f64::INFINITY, 50_000.0, 99_999.0] {
            update_smoothed_hashrate(&mut inner, invalid, true);
            assert!(
                (inner.hashrate_mh - 13.25).abs() < 1e-6,
                "invalid sample {invalid} should not alter smoothed hashrate"
            );
        }
    }

    #[test]
    fn hashrate_smoothing_dampens_spikes_and_guards_single_tick_drops() {
        let mut inner = MinerInner::default();
        update_smoothed_hashrate(&mut inner, 13.0, false);

        // Sudden stdout spike is dampened rather than replacing the value outright
        update_smoothed_hashrate(&mut inner, 26.0, false);
        let after_spike = 13.0 * 0.70 + 26.0 * 0.30;
        assert!((inner.hashrate_mh - after_spike).abs() < 1e-6);

        // Single extreme drop (< 25% of current when > 1.0 MH/s) is rejected
        update_smoothed_hashrate(&mut inner, 1.22, false);
        assert!((inner.hashrate_mh - after_spike).abs() < 1e-6);
        assert_eq!(inner.low_hashrate_streak, 1);

        // Second consecutive low sample confirms a real slowdown and updates EMA
        update_smoothed_hashrate(&mut inner, 1.22, false);
        let after_confirmed_drop = after_spike * 0.70 + 1.22 * 0.30;
        assert!((inner.hashrate_mh - after_confirmed_drop).abs() < 1e-6);
        assert_eq!(inner.low_hashrate_streak, 2);
    }

    #[test]
    fn rigel_console_parses_accepted_rejected_and_stale_shares() {
        let mut inner = MinerInner::default();

        parse_miner_log_line(
            &mut inner,
            "[2026-12-09 16:02:10] [kawpow] Share #1 accepted (42 ms)",
        );
        assert_eq!(inner.accepted_shares, 1);
        assert_eq!(inner.rejected_shares, 0);
        assert_eq!(inner.stale_shares, 0);
        assert_eq!(inner.last_share_kind.as_deref(), Some("accepted"));
        assert!(inner.stratum_connected);

        parse_miner_log_line(
            &mut inner,
            "[2026-12-09 16:02:20] [kawpow] Share #2 rejected: low difficulty",
        );
        assert_eq!(inner.accepted_shares, 1);
        assert_eq!(inner.rejected_shares, 1);
        assert_eq!(inner.stale_shares, 0);
        assert_eq!(inner.last_share_kind.as_deref(), Some("rejected"));

        parse_miner_log_line(
            &mut inner,
            "[2026-12-09 16:02:25] [kawpow] Share #3 rejected: job not found",
        );
        assert_eq!(inner.accepted_shares, 1);
        assert_eq!(inner.rejected_shares, 1);
        assert_eq!(inner.stale_shares, 1);
        assert_eq!(inner.last_share_kind.as_deref(), Some("stale"));
    }

    #[test]
    fn rigel_console_parses_kh_mh_units_and_temp_wattage_summary_rows() {
        let mut inner = MinerInner::default();

        // kH/s warmup reading converts cleanly to MH/s (950.0 kH/s = 0.95 MH/s)
        parse_miner_log_line(
            &mut inner,
            "[2026-12-09 16:02:05] [kawpow] Total: 950.0 kH/s | GPU #0 54C 48W",
        );
        assert!((inner.hashrate_mh - 0.95).abs() < 1e-6);

        // Complete KAWPOW MH/s summary row with GPU temp and wattage
        parse_miner_log_line(
            &mut inner,
            "[2026-12-09 16:02:30] [kawpow] Summary: GPU #0 64C 124W | Total: 13.40 MH/s",
        );
        let after_summary = 0.95 * 0.70 + 13.40 * 0.30;
        assert!((inner.hashrate_mh - after_summary).abs() < 1e-6);

        // Transient per-GPU frame without summary/total/kawpow marker is ignored
        parse_miner_log_line(&mut inner, "| GPU #0 | 64C | 81W | 1.22 MH/s |");
        assert!((inner.hashrate_mh - after_summary).abs() < 1e-6);

        // Rigel status table row with temp, power, and hashrate updates smoothed value
        parse_miner_log_line(
            &mut inner,
            "| #0 | GTX 1660 SUPER | 65C | 125W | 13.60 MH/s |",
        );
        let expected = after_summary * 0.70 + 13.60 * 0.30;
        assert!((inner.hashrate_mh - expected).abs() < 1e-6);
    }

    #[test]
    fn rigel_console_ignores_malformed_and_partial_lines() {
        let mut inner = MinerInner::default();
        parse_miner_log_line(
            &mut inner,
            "[2026-12-09 16:02:30] [kawpow] Total: 13.20 MH/s",
        );
        // Reset connection flag after seeding baseline hashrate so we also verify
        // malformed lines and "connecting..." do not spuriously mark stratum connected.
        inner.stratum_connected = false;

        for line in [
            "",
            "   ",
            "MH/s",
            "| -- MH/s |",
            "not-a-number MH/s",
            "[2026-12-09 16:02",
            "[2026-12-09 16:02:31] [stratum.sealnetchain.tech:3333] connecting...",
        ] {
            parse_miner_log_line(&mut inner, line);
        }

        assert!((inner.hashrate_mh - 13.20).abs() < 1e-6);
        assert_eq!(inner.accepted_shares, 0);
        assert_eq!(inner.rejected_shares, 0);
        assert_eq!(inner.stale_shares, 0);
        assert!(!inner.stratum_connected);
    }
}
