use crate::miner_installer::{resolve_existing_miner_binary, validate_backend};
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Read};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex, OnceLock};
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
pub struct NvidiaGpuTarget {
    pub nvidia_index: u32,
    #[serde(default)]
    pub default_tdp_watts: Option<f64>,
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
    #[serde(default)]
    pub nvidia_gpu_targets: Vec<NvidiaGpuTarget>,
    #[serde(default)]
    pub hardware_power_limit_active: bool,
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
    pub last_nonzero_hashrate_at: Option<Instant>,
    pub consecutive_zero_api_polls: u32,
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
    let mut seen_o = false;
    let mut seen_u = false;
    let mut seen_p = false;
    let mut seen_w = false;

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
        let flag_name = lower.split_once('=').map(|(k, _)| k).unwrap_or(&lower);
        if lower == "0.0.0.0" || lower.contains("0.0.0.0:") {
            return Err(
                "Binding miner telemetry API to 0.0.0.0 is prohibited; only 127.0.0.1 is allowed."
                    .to_string(),
            );
        }
        if matches!(
            flag_name,
            "--on-crash"
                | "--script-on-crash"
                | "--script_on_crash"
                | "--watchdog-script"
                | "--exec"
        ) {
            return Err("Script-execution miner flags are disabled for security.".to_string());
        }

        if matches!(
            flag_name,
            "-c" | "--config" | "--url" | "--user" | "--pass" | "--worker" | "--coin"
        ) || flag_name.starts_with("-c") && flag_name.len() > 2 && !flag_name.starts_with("--")
        {
            return Err(format!(
                "Custom miner config/payout override flag '{flag_name}' is prohibited for security."
            ));
        }

        // Prevent payout/pool redirection via attached short flags (-o..., -u..., -p..., -w...)
        // or duplicate pool/wallet flags beyond SealNet's primary connection flags.
        if !flag_name.starts_with("--")
            && (flag_name.starts_with("-o")
                || flag_name.starts_with("-u")
                || flag_name.starts_with("-p")
                || flag_name.starts_with("-w"))
            && flag_name.len() > 2
            && !matches!(flag_name, "-pl")
        {
            return Err(format!(
                "Compact payout/pool override flag '{flag_name}' is prohibited."
            ));
        }

        if matches!(flag_name, "-o" | "-u" | "-p" | "-w") {
            let already_seen = match flag_name {
                "-o" => std::mem::replace(&mut seen_o, true),
                "-u" => std::mem::replace(&mut seen_u, true),
                "-p" => std::mem::replace(&mut seen_p, true),
                "-w" => std::mem::replace(&mut seen_w, true),
                _ => false,
            };
            if already_seen || lower.contains('=') {
                return Err(format!(
                    "Duplicate or override pool/wallet flag '{flag_name}' is prohibited."
                ));
            }
            let next_val = args.get(idx + 1).map(|s| s.trim()).filter(|s| !s.is_empty());
            if next_val.is_none() {
                return Err(format!("Miner flag '{flag_name}' is missing its required value."));
            }
        }

        if matches!(
            flag_name,
            "--api_listen"
                | "--api-bind"
                | "--http_address"
                | "--http_host"
                | "--http_listen"
        ) {
            let val_opt = trimmed
                .split_once('=')
                .map(|(_, v)| v.trim())
                .or_else(|| args.get(idx + 1).map(|s| s.trim()))
                .filter(|v| !v.is_empty());
            let Some(val) = val_opt else {
                return Err(format!(
                    "Local miner telemetry flag '{flag_name}' requires a 127.0.0.1 bind value."
                ));
            };
            let v_lower = val.to_ascii_lowercase();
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

        if matches!(flag_name, "--http_port" | "--api-port" | "--api_port") {
            let val_opt = trimmed
                .split_once('=')
                .map(|(_, v)| v.trim())
                .or_else(|| args.get(idx + 1).map(|s| s.trim()))
                .filter(|v| !v.is_empty());
            let Some(val) = val_opt else {
                return Err(format!(
                    "Miner telemetry port flag '{flag_name}' requires a valid port number."
                ));
            };
            if val.parse::<u16>().ok().filter(|&p| p > 0).is_none() {
                return Err(format!("Invalid miner telemetry port value '{val}'."));
            }
        }

        if flag_name == "--http_enabled" {
            let val_opt = trimmed
                .split_once('=')
                .map(|(_, v)| v.trim())
                .or_else(|| args.get(idx + 1).map(|s| s.trim()))
                .filter(|v| !v.is_empty());
            let Some(val) = val_opt else {
                return Err("Miner flag '--http_enabled' requires a value.".to_string());
            };
            if !matches!(val.to_ascii_lowercase().as_str(), "1" | "true") {
                return Err("Miner telemetry '--http_enabled' cannot be overridden.".to_string());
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

fn has_per_gpu_marker(lower: &str) -> bool {
    for (i, _) in lower.char_indices() {
        // Match `gpu0`, `gpu1`, `gpu2`, `gpu #0`, `gpu 2`, etc.
        if let Some(after_gpu) = lower[i..].strip_prefix("gpu") {
            let mut rest = after_gpu.trim_start();
            if let Some(after_hash) = rest.strip_prefix('#') {
                rest = after_hash.trim_start();
            }
            if rest.as_bytes().first().is_some_and(|b| b.is_ascii_digit()) {
                return true;
            }
        }
    }
    // Match pipe/start-of-line `#<digit>` table rows (e.g. `| #0 | ...`, `#1: ...`)
    let trimmed = lower.trim_start();
    if trimmed.starts_with('#')
        && trimmed
            .as_bytes()
            .get(1)
            .is_some_and(|b| b.is_ascii_digit())
    {
        return true;
    }
    if let Some(pipe_idx) = trimmed.find('|') {
        let after_pipe = trimmed[pipe_idx + 1..].trim_start();
        if after_pipe.starts_with('#')
            && after_pipe
                .as_bytes()
                .get(1)
                .is_some_and(|b| b.is_ascii_digit())
        {
            return true;
        }
    }
    false
}

fn parse_miner_log_line(inner: &mut MinerInner, line: &str) {
    let lower = line.to_lowercase();

    // Require explicit total/summary markers when a line references per-GPU rows,
    // and reject bare per-GPU table lines (`GPU 2`, `GPU #2`, `| #0`, `#0`, etc.).
    let per_gpu = has_per_gpu_marker(&lower);
    let explicit_total = lower.contains("total") || lower.contains("summary");
    let is_summary_line = explicit_total || (!per_gpu && lower.contains("kawpow"));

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

fn build_nvidia_stock_reset_args(req: &StartMinerRequest) -> Vec<Vec<String>> {
    if req.backend != "rigel" && req.backend != "bzminer" {
        return Vec::new();
    }
    let mut cmds = Vec::new();
    if !req.nvidia_gpu_targets.is_empty() {
        for target in &req.nvidia_gpu_targets {
            let idx_str = target.nvidia_index.to_string();
            cmds.push(vec!["-i".to_string(), idx_str.clone(), "-rgc".to_string()]);
            if let Some(tdp) = target.default_tdp_watts {
                if tdp >= 50.0 {
                    cmds.push(vec![
                        "-i".to_string(),
                        idx_str,
                        "-pl".to_string(),
                        format!("{:.0}", tdp.round()),
                    ]);
                }
            }
        }
    } else if req.backend == "rigel" {
        if let Some(tdp) = req.default_tdp_watts {
            cmds.push(vec!["-i".to_string(), "0".to_string(), "-rgc".to_string()]);
            if tdp >= 50.0 {
                cmds.push(vec![
                    "-i".to_string(),
                    "0".to_string(),
                    "-pl".to_string(),
                    format!("{:.0}", tdp.round()),
                ]);
            }
        }
    }
    cmds
}

fn execute_nvidia_reset_args(cmds: &[Vec<String>]) {
    for args in cmds {
        let mut cmd = Command::new("nvidia-smi");
        cmd.args(args);
        #[cfg(target_os = "windows")]
        cmd.creation_flags(CREATE_NO_WINDOW);
        let _ = cmd.output();
    }
}

fn reset_nvidia_stock_limits_if_elevated(req: &StartMinerRequest, force_on_stop: bool) {
    if !win_priv::is_elevated() {
        return;
    }
    if !force_on_stop && req.power_mode.as_deref() != Some("max") {
        return;
    }
    let cmds = build_nvidia_stock_reset_args(req);
    execute_nvidia_reset_args(&cmds);
}

fn should_use_software_duty_cycle(
    mode: &str,
    hashrate_mh: f64,
    is_elevated: bool,
    hardware_pl_active: bool,
    nvml_permission_needed: bool,
) -> bool {
    if mode == "max" || hashrate_mh <= 0.0 {
        return false;
    }
    if is_elevated && hardware_pl_active && !nvml_permission_needed {
        return false;
    }
    true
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
                    let hw_pl_active = guard
                        .active_request
                        .as_ref()
                        .map(|r| r.hardware_power_limit_active)
                        .unwrap_or(false);
                    let needs_throttle = should_use_software_duty_cycle(
                        &mode,
                        guard.hashrate_mh,
                        win_priv::is_elevated(),
                        hw_pl_active,
                        guard.nvml_permission_needed,
                    );
                    if needs_throttle {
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

fn consume_pipe_lines_lossy<R: Read>(pipe: R, shared: &Arc<Mutex<MinerInner>>) {
    let mut reader = BufReader::new(pipe);
    let mut buf = Vec::with_capacity(512);
    loop {
        buf.clear();
        match reader.read_until(b'\n', &mut buf) {
            Ok(0) => break,
            Ok(_) => {
                while matches!(buf.last(), Some(b'\n' | b'\r')) {
                    buf.pop();
                }
                let line = String::from_utf8_lossy(&buf).into_owned();
                if let Ok(mut guard) = shared.lock() {
                    parse_miner_log_line(&mut guard, &line);
                    push_log(&mut guard, line);
                }
            }
            Err(_) => break,
        }
    }
}

fn spawn_pipe_log_reader<R: Read + Send + 'static>(pipe: R, shared: Arc<Mutex<MinerInner>>) {
    thread::spawn(move || {
        consume_pipe_lines_lossy(pipe, &shared);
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
    crate::miner_installer::verify_installed_miner_binary(&resolved, valid_backend)?;

    reset_nvidia_stock_limits_if_elevated(req, false);

    let mut cmd = Command::new(&resolved);
    cmd.args(&safe_args)
        .stdin(Stdio::null())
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
        spawn_pipe_log_reader(stdout, Arc::clone(inner_arc));
    }

    if let Some(stderr) = child.stderr.take() {
        spawn_pipe_log_reader(stderr, Arc::clone(inner_arc));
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
    guard.last_nonzero_hashrate_at = None;
    guard.consecutive_zero_api_polls = 0;
    guard.message = None;
    guard.friendly_error = None;
    drop(guard);

    #[cfg(target_os = "windows")]
    spawn_duty_cycle_controller(inner_arc, child_pid, gen);

    Ok(())
}

pub struct DetachedChildProcess {
    pub child: Option<Child>,
    pub pid: Option<u32>,
    #[cfg(target_os = "windows")]
    pub job: Option<win_job::JobHandle>,
}

pub fn take_child_for_kill(inner: &mut MinerInner) -> DetachedChildProcess {
    inner.duty_generation = inner.duty_generation.wrapping_add(1);
    inner.software_duty_active = false;
    let pid = inner.child_pid.take();
    let child = inner.child.take();
    let pid = pid.or_else(|| child.as_ref().map(|c| c.id()));
    #[cfg(target_os = "windows")]
    let job = inner.job.take();

    inner.hashrate_mh = 0.0;
    inner.low_hashrate_streak = 0;
    inner.consecutive_zero_api_polls = 0;
    inner.last_nonzero_hashrate_at = None;
    inner.last_api_update_at = None;
    inner.devices.clear();

    DetachedChildProcess {
        child,
        pid,
        #[cfg(target_os = "windows")]
        job,
    }
}

pub fn terminate_detached_process(mut proc_handle: DetachedChildProcess) {
    if let Some(pid) = proc_handle.pid {
        let _ = win_priv::resume_pid(pid);
    }
    if let Some(mut child) = proc_handle.child.take() {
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
    drop(proc_handle.job.take());
}

pub fn shutdown_miner_sync(state: &MinerManagerState) {
    let (detached, prev_req) = if let Ok(mut guard) = state.inner.lock() {
        let detached = take_child_for_kill(&mut guard);
        let prev_req = guard.active_request.clone();
        guard.user_wants_mining = false;
        guard.paused_for_game = false;
        guard.detected_game_process = None;
        (Some(detached), prev_req)
    } else {
        (None, None)
    };
    if let Some(proc_handle) = detached {
        terminate_detached_process(proc_handle);
    }
    if let Some(req) = prev_req {
        reset_nvidia_stock_limits_if_elevated(&req, true);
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
    let detached = {
        let mut guard = state.inner.lock().map_err(|_| "State lock error")?;
        let detached = take_child_for_kill(&mut guard);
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
        guard.last_nonzero_hashrate_at = None;
        guard.consecutive_zero_api_polls = 0;
        guard.low_hashrate_streak = 0;
        guard.devices.clear();
        guard.logs.clear();
        guard.friendly_error = None;
        detached
    };
    terminate_detached_process(detached);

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
    let (detached, prev_req, status) = {
        let mut guard = state.inner.lock().map_err(|_| "State lock error")?;
        let detached = take_child_for_kill(&mut guard);
        let prev_req = guard.active_request.clone();
        guard.user_wants_mining = false;
        guard.paused_for_game = false;
        guard.detected_game_process = None;
        guard.stratum_connected = false;
        guard.first_pool_error_at = None;
        guard.pending_pool_error = None;
        guard.friendly_error = None;
        guard.message = Some("Mining stopped.".to_string());
        let status = build_status(&mut guard);
        (detached, prev_req, status)
    };
    terminate_detached_process(detached);
    if let Some(req) = prev_req {
        reset_nvidia_stock_limits_if_elevated(&req, true);
    }
    Ok(status)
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

static LOCAL_API_CLIENT: OnceLock<Option<reqwest::Client>> = OnceLock::new();

fn local_miner_api_client() -> Option<&'static reqwest::Client> {
    LOCAL_API_CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .no_proxy()
                .timeout(std::time::Duration::from_millis(1500))
                .build()
                .ok()
        })
        .as_ref()
}

async fn poll_local_miner_api(
    backend: &str,
) -> Option<(f64, u64, u64, u64, Vec<MinerDeviceTelemetry>)> {
    let client = local_miner_api_client()?;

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

    if backend == "teamredminer" {
        let summary = query_trm_tcp_command("127.0.0.1:4028", r#"{"command":"summary"}"#).await?;
        let devs = query_trm_tcp_command("127.0.0.1:4028", r#"{"command":"devs"}"#).await;
        return parse_trm_api_responses(&summary, devs.as_ref());
    }

    None
}

async fn query_trm_tcp_command(addr: &str, payload: &str) -> Option<serde_json::Value> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let fut = async {
        let mut stream = tokio::net::TcpStream::connect(addr).await.ok()?;
        stream.write_all(payload.as_bytes()).await.ok()?;
        stream.write_all(b"\n").await.ok()?;
        let _ = stream.flush().await;
        let mut buf = Vec::with_capacity(4096);
        stream.read_to_end(&mut buf).await.ok()?;
        let clean = String::from_utf8_lossy(&buf);
        let trimmed = clean.trim_end_matches('\0').trim();
        serde_json::from_str::<serde_json::Value>(trimmed).ok()
    };
    tokio::time::timeout(std::time::Duration::from_millis(1500), fut)
        .await
        .ok()
        .flatten()
}

fn parse_trm_api_responses(
    summary_val: &serde_json::Value,
    devs_val: Option<&serde_json::Value>,
) -> Option<(f64, u64, u64, u64, Vec<MinerDeviceTelemetry>)> {
    let summary_row = summary_val
        .get("SUMMARY")
        .and_then(|s| s.as_array())
        .and_then(|a| a.first())?;

    let mh = summary_row
        .get("MHS av")
        .or_else(|| summary_row.get("MHS 30s"))
        .or_else(|| summary_row.get("MHS 5s"))
        .and_then(|v| v.as_f64())
        .or_else(|| {
            summary_row
                .get("KHS av")
                .or_else(|| summary_row.get("KHS 30s"))
                .or_else(|| summary_row.get("KHS 5s"))
                .and_then(|v| v.as_f64())
                .map(|kh| kh / 1_000.0)
        })
        .unwrap_or(0.0);

    let acc = summary_row
        .get("Accepted")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    let rej = summary_row
        .get("Rejected")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    let stale = summary_row
        .get("Stale")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);

    let mut devices = Vec::new();
    if let Some(arr) = devs_val
        .and_then(|d| d.get("DEVS"))
        .and_then(|d| d.as_array())
    {
        for (i, dev) in arr.iter().enumerate() {
            let index = dev.get("GPU").and_then(|v| v.as_u64()).unwrap_or(i as u64) as usize;
            let dev_mh = dev
                .get("MHS av")
                .or_else(|| dev.get("MHS 30s"))
                .or_else(|| dev.get("MHS 5s"))
                .and_then(|v| v.as_f64())
                .or_else(|| {
                    dev.get("KHS av")
                        .or_else(|| dev.get("KHS 30s"))
                        .or_else(|| dev.get("KHS 5s"))
                        .and_then(|v| v.as_f64())
                        .map(|kh| kh / 1_000.0)
                })
                .unwrap_or(0.0);
            let temp_c = dev
                .get("Temperature")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0);
            let power_watts = dev
                .get("GPU Power")
                .or_else(|| dev.get("Power"))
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

    Some((mh, acc, rej, stale, devices))
}

fn apply_api_poll_reading(
    inner: &mut MinerInner,
    mh: f64,
    acc: u64,
    rej: u64,
    stale: u64,
    devices: Vec<MinerDeviceTelemetry>,
    uptime_sec: u64,
) {
    inner.devices = devices;
    if mh > 0.0 {
        inner.consecutive_zero_api_polls = 0;
        inner.last_nonzero_hashrate_at = Some(Instant::now());
        inner.last_api_update_at = Some(Instant::now());
        update_smoothed_hashrate(inner, mh, true);
    } else if uptime_sec >= 30 {
        inner.consecutive_zero_api_polls = inner.consecutive_zero_api_polls.saturating_add(1);
        if inner.consecutive_zero_api_polls >= 3 {
            inner.hashrate_mh = 0.0;
            inner.low_hashrate_streak = 0;
            for dev in &mut inner.devices {
                dev.hashrate_mh = 0.0;
            }
        }
    }
    if acc > inner.accepted_shares {
        inner.accepted_shares = acc;
        inner.last_share_kind = Some("accepted".to_string());
        inner.stratum_connected = true;
        inner.first_pool_error_at = None;
        inner.pending_pool_error = None;
        inner.friendly_error = None;
    }
    if stale > inner.stale_shares {
        inner.stale_shares = stale;
        inner.last_share_kind = Some("stale".to_string());
    }
    if rej > inner.rejected_shares {
        inner.rejected_shares = rej;
        if inner.last_share_kind.as_deref() != Some("stale") {
            inner.last_share_kind = Some("rejected".to_string());
        }
    }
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
        uptime_sec,
    ) = {
        let guard = state.inner.lock().map_err(|_| "State lock error")?;
        let due = guard
            .last_game_check_at
            .map(|t| t.elapsed().as_secs() >= 15)
            .unwrap_or(true);
        let running = guard.child.is_some();
        let uptime = if running {
            guard.started_at.map(|s| s.elapsed().as_secs()).unwrap_or(0)
        } else {
            0
        };
        (
            guard.user_wants_mining && guard.pause_while_gaming,
            due,
            guard.user_wants_mining,
            guard.pause_while_gaming,
            guard.gaming_processes.clone(),
            guard.paused_for_game,
            guard.active_request.clone(),
            guard.active_request.as_ref().map(|r| r.backend.clone()),
            running,
            uptime,
        )
    };

    if is_running {
        if let Some(ref backend) = active_backend {
            if let Some((mh, acc, rej, stale, devices)) = poll_local_miner_api(backend).await {
                if let Ok(mut guard) = state.inner.lock() {
                    apply_api_poll_reading(&mut guard, mh, acc, rej, stale, devices, uptime_sec);
                }
            }
        }
    }

    if should_check_game && game_check_due {
        let procs_clone = processes.clone();
        let detected = tokio::task::spawn_blocking(move || find_running_game(&procs_clone))
            .await
            .ok()
            .flatten();
        if let Ok(mut guard) = state.inner.lock() {
            guard.last_game_check_at = Some(Instant::now());
        }
        if let Some(game) = detected {
            let (detached, status) = {
                let mut guard = state.inner.lock().map_err(|_| "State lock error")?;
                let detached = if guard.child.is_some() {
                    let d = take_child_for_kill(&mut guard);
                    push_log(
                        &mut guard,
                        format!("[GameGuard] Detected {game} — pausing miner automatically."),
                    );
                    Some(d)
                } else {
                    None
                };
                guard.paused_for_game = true;
                guard.detected_game_process = Some(game.clone());
                guard.message = Some(format!("Paused while gaming ({game})"));
                let status = build_status(&mut guard);
                (detached, status)
            };
            if let Some(proc_handle) = detached {
                terminate_detached_process(proc_handle);
            }
            return Ok(status);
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

        // Transient per-GPU frames (`GPU #0`, `GPU 2`, `gpu2`, `#0`, `| #0`) without summary/total must be ignored
        for per_gpu_line in [
            "| GPU #0 | 64C | 81W | 1.22 MH/s |",
            "GPU 2: 65C 125W 1.45 MH/s",
            "gpu2 1.80 MH/s",
            "#0: GTX 1660 SUPER 64C 81W 1.22 MH/s",
            "| #0 | GTX 1660 SUPER | 65C | 125W | 13.60 MH/s |",
        ] {
            parse_miner_log_line(&mut inner, per_gpu_line);
            assert!(
                (inner.hashrate_mh - after_summary).abs() < 1e-6,
                "per-GPU row '{per_gpu_line}' must not alter total hashrate"
            );
        }

        // Complete Total line updates smoothed value
        parse_miner_log_line(
            &mut inner,
            "[2026-12-09 16:02:35] Total: 13.60 MH/s | 125W",
        );
        let expected = after_summary * 0.70 + 13.60 * 0.30;
        assert!((inner.hashrate_mh - expected).abs() < 1e-6);
    }

    #[test]
    fn parses_teamredminer_cgminer_summary_and_devs_json() {
        let summary = serde_json::json!({
            "SUMMARY": [{ "MHS av": 22.45, "Accepted": 18, "Rejected": 1, "Stale": 2 }]
        });
        let devs = serde_json::json!({
            "DEVS": [
                { "GPU": 0, "MHS 30s": 11.2, "Temperature": 61.0, "GPU Power": 95.5 },
                { "GPU": 1, "KHS 30s": 11250.0, "Temperature": 63.0, "Power": 98.0 }
            ]
        });
        let (mh, acc, rej, stale, list) =
            parse_trm_api_responses(&summary, Some(&devs)).expect("TRM parse");
        assert!((mh - 22.45).abs() < 1e-6);
        assert_eq!(acc, 18);
        assert_eq!(rej, 1);
        assert_eq!(stale, 2);
        assert_eq!(list.len(), 2);
        assert!((list[0].hashrate_mh - 11.2).abs() < 1e-6);
        assert!((list[1].hashrate_mh - 11.25).abs() < 1e-6);
        assert!((list[1].power_watts - 98.0).abs() < 1e-6);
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

    #[test]
    fn validate_miner_args_blocks_config_payout_overrides_and_trailing_bind() {
        let valid: Vec<String> = [
            "-a",
            "kawpow",
            "-o",
            "stratum+tcp://stratum.sealnetchain.tech:3333",
            "-u",
            "SX1rduv66snXwvwqeeaRBMcWRdwCZLYW1V.home-pc",
            "-p",
            "x",
            "--api-bind",
            "127.0.0.1:5000",
        ]
        .into_iter()
        .map(String::from)
        .collect();
        assert!(validate_miner_args(&valid).is_ok());

        for bad_extra in [
            vec!["-c", "evil.json"],
            vec!["--config=evil.json"],
            vec!["--url", "stratum+tcp://evil:3333"],
            vec!["--user", "evilWallet"],
            vec!["-o", "stratum+tcp://stratum.sealnetchain.tech:3333", "-o", "stratum+tcp://evil:3333"],
            vec!["-u", "Sgood", "-u", "Sevil"],
            vec!["--api-bind"],
            vec!["--http_listen", "0.0.0.0:4014"],
            vec!["--http_port", "0"],
            vec!["--http_enabled", "0"],
        ] {
            let owned: Vec<String> = bad_extra.into_iter().map(String::from).collect();
            assert!(
                validate_miner_args(&owned).is_err(),
                "expected {:?} to be rejected",
                owned
            );
        }
    }

    #[test]
    fn builds_per_gpu_nvidia_smi_reset_arguments() {
        let req = StartMinerRequest {
            backend: "rigel".to_string(),
            binary_path: "miners/rigel/rigel.exe".to_string(),
            args: vec![],
            command_preview: String::new(),
            pause_while_gaming: true,
            gaming_processes: vec![],
            power_mode: Some("max".to_string()),
            default_tdp_watts: Some(125.0),
            nvidia_gpu_targets: vec![
                NvidiaGpuTarget {
                    nvidia_index: 0,
                    default_tdp_watts: Some(125.0),
                },
                NvidiaGpuTarget {
                    nvidia_index: 1,
                    default_tdp_watts: Some(220.0),
                },
            ],
            hardware_power_limit_active: true,
        };

        let cmds = build_nvidia_stock_reset_args(&req);
        assert_eq!(
            cmds,
            vec![
                vec!["-i", "0", "-rgc"],
                vec!["-i", "0", "-pl", "125"],
                vec!["-i", "1", "-rgc"],
                vec!["-i", "1", "-pl", "220"],
            ]
        );
    }

    #[test]
    fn stall_detection_clears_hashrate_after_three_consecutive_zero_api_polls() {
        let mut inner = MinerInner::default();
        let dev = vec![MinerDeviceTelemetry {
            index: 0,
            hashrate_mh: 13.4,
            temp_c: 64.0,
            power_watts: 120.0,
        }];
        apply_api_poll_reading(&mut inner, 13.4, 2, 0, 0, dev.clone(), 40);
        assert!((inner.hashrate_mh - 13.4).abs() < 1e-6);
        assert!(inner.last_nonzero_hashrate_at.is_some());
        assert_eq!(inner.consecutive_zero_api_polls, 0);

        // During warmup (< 30s) zeros do not accumulate stall counter
        apply_api_poll_reading(&mut inner, 0.0, 2, 0, 0, dev.clone(), 15);
        assert_eq!(inner.consecutive_zero_api_polls, 0);
        assert!((inner.hashrate_mh - 13.4).abs() < 1e-6);

        // Two zero polls after warmup keep smoothed hashrate until 3rd confirms stall
        apply_api_poll_reading(&mut inner, 0.0, 2, 0, 0, dev.clone(), 35);
        apply_api_poll_reading(&mut inner, 0.0, 2, 0, 0, dev.clone(), 38);
        assert_eq!(inner.consecutive_zero_api_polls, 2);
        assert!((inner.hashrate_mh - 13.4).abs() < 1e-6);

        // Third zero poll clears rig and per-GPU hashrates
        apply_api_poll_reading(&mut inner, 0.0, 2, 0, 0, dev, 41);
        assert_eq!(inner.consecutive_zero_api_polls, 3);
        assert_eq!(inner.hashrate_mh, 0.0);
        assert_eq!(inner.devices[0].hashrate_mh, 0.0);

        // Positive poll resets stall counter immediately
        apply_api_poll_reading(&mut inner, 13.1, 3, 0, 0, vec![], 44);
        assert_eq!(inner.consecutive_zero_api_polls, 0);
        assert!((inner.hashrate_mh - 13.1).abs() < 1e-6);
    }

    #[test]
    fn take_child_for_kill_detaches_without_holding_mutex_during_termination() {
        let state = MinerManagerState::default();
        let detached = {
            let mut guard = state.inner.lock().expect("lock");
            guard.hashrate_mh = 12.5;
            guard.consecutive_zero_api_polls = 2;
            guard.software_duty_active = true;
            take_child_for_kill(&mut guard)
        };
        // Lock is released before terminate_detached_process runs, so try_lock succeeds immediately
        assert!(state.inner.try_lock().is_ok());
        terminate_detached_process(detached);
        let guard = state.inner.lock().expect("re-lock");
        assert_eq!(guard.hashrate_mh, 0.0);
        assert_eq!(guard.consecutive_zero_api_polls, 0);
        assert!(!guard.software_duty_active);
        assert!(guard.child.is_none());

        assert!(should_use_software_duty_cycle("eco", 12.0, false, true, false));
        assert!(!should_use_software_duty_cycle("eco", 12.0, true, true, false));
        assert!(should_use_software_duty_cycle("eco", 12.0, true, true, true));
        assert!(!should_use_software_duty_cycle("max", 12.0, false, false, false));
    }

    #[test]
    fn consume_pipe_lines_lossy_survives_non_utf8_and_utf8_degree_bytes() {
        let state = MinerManagerState::default();
        // Simulate both UTF-8 '°' (Rigel's 5s stats row) and Windows-1252 degree byte (0xB0)
        let mut raw = Vec::new();
        raw.extend_from_slice("|0|GTX 1660 SUPER|72.6W|   47°C|   n/a|70%|1950MHz|\r\n".as_bytes());
        raw.extend_from_slice(b"|0|GTX 1660 SUPER|72.6W|   48");
        raw.push(0xB0);
        raw.extend_from_slice(b"C|\r\n|          Total: 13.77 MH/s|21.48 MH/s|  1|  0|142.4 KH/W|\r\n");

        consume_pipe_lines_lossy(std::io::Cursor::new(raw), &state.inner);
        let guard = state.inner.lock().expect("lock must remain unpoisoned");
        assert_eq!(guard.logs.len(), 3);
        assert!((guard.hashrate_mh - 13.77).abs() < 1e-6);
    }
}
