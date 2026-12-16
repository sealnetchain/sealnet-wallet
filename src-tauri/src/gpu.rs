use nvml_wrapper::enum_wrappers::device::TemperatureSensor;
use nvml_wrapper::Nvml;
use serde::Serialize;
use std::process::Command;
use std::sync::OnceLock;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuDevice {
    pub id: String,
    pub index: usize,
    pub brand: String,
    pub model: String,
    pub vram_gb: f64,
    pub driver_version: String,
    pub core_load_pct: f64,
    pub vram_load_pct: f64,
    pub temp_c: f64,
    pub power_watts: f64,
    pub fan_speed_pct: f64,
    pub default_tdp_watts: Option<f64>,
    pub min_power_watts: Option<f64>,
    pub max_power_watts: Option<f64>,
    pub current_power_limit_watts: Option<f64>,
}

fn hidden_command(program: &str) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

fn parse_f64(raw: &str) -> f64 {
    raw.trim()
        .replace("[N/A]", "")
        .replace("N/A", "")
        .parse::<f64>()
        .unwrap_or(0.0)
}

fn compute_vram_gb_from_bytes(qw_memory_bytes: Option<u64>, adapter_ram_bytes: u64) -> f64 {
    let effective_bytes = match qw_memory_bytes {
        Some(b) if b > 0 => b,
        _ => adapter_ram_bytes,
    };
    ((effective_bytes as f64) / 1_073_741_824.0 * 10.0).round() / 10.0
}

static NVML_INSTANCE: OnceLock<Option<Nvml>> = OnceLock::new();

fn nvml_client() -> Option<&'static Nvml> {
    NVML_INSTANCE.get_or_init(|| Nvml::init().ok()).as_ref()
}

fn detect_nvidia_gpus_nvml() -> Option<Vec<GpuDevice>> {
    let nvml = nvml_client()?;
    let count = nvml.device_count().ok()?;
    let driver_version = nvml
        .sys_driver_version()
        .unwrap_or_else(|_| "NVML".to_string());
    let mut devices = Vec::new();

    for idx in 0..count {
        let Ok(dev) = nvml.device_by_index(idx) else {
            continue;
        };
        let Ok(mem) = dev.memory_info() else {
            continue;
        };
        let vram_gb = ((mem.total as f64) / 1_073_741_824.0 * 10.0).round() / 10.0;
        if vram_gb < 3.0 {
            continue;
        }

        let model = dev.name().unwrap_or_else(|_| format!("NVIDIA GPU #{idx}"));
        let util = dev.utilization_rates().ok();
        let core_load_pct = util.as_ref().map(|u| u.gpu as f64).unwrap_or(0.0);
        let vram_load_pct = util
            .as_ref()
            .map(|u| u.memory as f64)
            .unwrap_or_else(|| {
                if mem.total > 0 {
                    ((mem.used as f64 / mem.total as f64) * 100.0).round()
                } else {
                    0.0
                }
            });
        let temp_c = dev
            .temperature(TemperatureSensor::Gpu)
            .map(|t| t as f64)
            .unwrap_or(0.0);
        let power_watts = dev
            .power_usage()
            .map(|mw| (mw as f64 / 1000.0 * 10.0).round() / 10.0)
            .unwrap_or(0.0);
        let fan_speed_pct = dev.fan_speed(0).map(|f| f as f64).unwrap_or(0.0);

        let default_tdp_watts = dev
            .power_management_limit_default()
            .ok()
            .filter(|&mw| mw > 0)
            .map(|mw| (mw as f64 / 1000.0 * 10.0).round() / 10.0);
        let (min_power_watts, max_power_watts) = match dev.power_management_limit_constraints() {
            Ok(bounds) => (
                (bounds.min_limit > 0)
                    .then(|| (bounds.min_limit as f64 / 1000.0 * 10.0).round() / 10.0),
                (bounds.max_limit > 0)
                    .then(|| (bounds.max_limit as f64 / 1000.0 * 10.0).round() / 10.0),
            ),
            Err(_) => (None, None),
        };
        let current_power_limit_watts = dev
            .enforced_power_limit()
            .or_else(|_| dev.power_management_limit())
            .ok()
            .filter(|&mw| mw > 0)
            .map(|mw| (mw as f64 / 1000.0 * 10.0).round() / 10.0);

        let idx_usize = idx as usize;
        devices.push(GpuDevice {
            id: format!("nvidia-{idx_usize}"),
            index: idx_usize,
            brand: "NVIDIA".to_string(),
            model,
            vram_gb,
            driver_version: driver_version.clone(),
            core_load_pct,
            vram_load_pct,
            temp_c,
            power_watts,
            fan_speed_pct,
            default_tdp_watts,
            min_power_watts,
            max_power_watts,
            current_power_limit_watts,
        });
    }

    Some(devices)
}

fn detect_nvidia_gpus_smi() -> Vec<GpuDevice> {
    let output = hidden_command("nvidia-smi")
        .args([
            "--query-gpu=index,name,memory.total,driver_version,utilization.gpu,utilization.memory,temperature.gpu,power.draw,fan.speed,power.default_limit,power.min_limit,power.max_limit,power.limit",
            "--format=csv,noheader,nounits",
        ])
        .output();

    let Ok(out) = output else {
        return Vec::new();
    };
    if !out.status.success() {
        return Vec::new();
    }

    let stdout = String::from_utf8_lossy(&out.stdout);
    let mut devices = Vec::new();

    for line in stdout.lines() {
        let parts: Vec<&str> = line.split(',').map(|s| s.trim()).collect();
        if parts.len() < 9 {
            continue;
        }
        let idx = parts[0].parse::<usize>().unwrap_or(devices.len());
        let model = parts[1].to_string();
        let mem_mib = parse_f64(parts[2]);
        let vram_gb = (mem_mib / 1024.0 * 10.0).round() / 10.0;

        if vram_gb < 3.0 {
            continue;
        }

        let parse_opt_watts = |idx_col: usize| -> Option<f64> {
            parts
                .get(idx_col)
                .map(|s| parse_f64(s))
                .filter(|&w| w > 0.0)
        };

        devices.push(GpuDevice {
            id: format!("nvidia-{idx}"),
            index: idx,
            brand: "NVIDIA".to_string(),
            model,
            vram_gb,
            driver_version: parts[3].to_string(),
            core_load_pct: parse_f64(parts[4]),
            vram_load_pct: parse_f64(parts[5]),
            temp_c: parse_f64(parts[6]),
            power_watts: parse_f64(parts[7]),
            fan_speed_pct: parse_f64(parts[8]),
            default_tdp_watts: parse_opt_watts(9),
            min_power_watts: parse_opt_watts(10),
            max_power_watts: parse_opt_watts(11),
            current_power_limit_watts: parse_opt_watts(12),
        });
    }

    devices
}

fn detect_nvidia_gpus() -> Vec<GpuDevice> {
    if let Some(nvml_gpus) = detect_nvidia_gpus_nvml() {
        return nvml_gpus;
    }
    detect_nvidia_gpus_smi()
}

#[cfg(target_os = "windows")]
fn detect_amd_windows_gpus(start_index: usize) -> Vec<GpuDevice> {
    // Query Win32_VideoController alongside 64-bit HardwareInformation.qwMemorySize from display driver registry
    // so 8–24 GB AMD GPUs bypass the 32-bit 4 GiB AdapterRAM ceiling. Cached once at startup via OnceLock.
    let script = r#"
$regAdapters = Get-ItemProperty -Path 'HKLM:\SYSTEM\ControlSet001\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}\00*' -ErrorAction SilentlyContinue | ForEach-Object {
  $qw = $_.'HardwareInformation.qwMemorySize'
  $bytes = [uint64]0
  if ($qw -is [byte[]] -and $qw.Length -ge 8) {
    $bytes = [BitConverter]::ToUInt64($qw, 0)
  } elseif ($qw -is [int64] -or $qw -is [uint64] -or $qw -is [int32] -or $qw -is [uint32]) {
    $bytes = [uint64]$qw
  }
  [PSCustomObject]@{
    DriverDesc = $_.DriverDesc
    MatchingDeviceId = $_.MatchingDeviceId
    QwMemoryBytes = $bytes
  }
}
Get-CimInstance Win32_VideoController | Where-Object { $_.Name -match 'AMD|Radeon' -and $_.Name -notmatch 'Graphics$' } | ForEach-Object {
  $ctrl = $_
  $match = $regAdapters | Where-Object {
    ($_.DriverDesc -and $_.DriverDesc -eq $ctrl.Name) -or
    ($_.MatchingDeviceId -and $ctrl.PNPDeviceID -and $ctrl.PNPDeviceID.ToLower().StartsWith($_.MatchingDeviceId.ToLower()))
  } | Select-Object -First 1
  [PSCustomObject]@{
    Name = $ctrl.Name
    AdapterRAM = [uint64]($ctrl.AdapterRAM)
    QwMemoryBytes = if ($match) { [uint64]($match.QwMemoryBytes) } else { [uint64]0 }
    DriverVersion = $ctrl.DriverVersion
  }
} | ConvertTo-Json -Compress
"#;
    let output = hidden_command("powershell")
        .args(["-NoProfile", "-Command", script])
        .output();

    let Ok(out) = output else {
        return Vec::new();
    };
    if !out.status.success() {
        return Vec::new();
    }

    let raw = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if raw.is_empty() || raw == "null" {
        return Vec::new();
    }

    let parsed: serde_json::Value = match serde_json::from_str(&raw) {
        Ok(v) => v,
        Err(_) => return Vec::new(),
    };

    let items = match parsed {
        serde_json::Value::Array(arr) => arr,
        obj @ serde_json::Value::Object(_) => vec![obj],
        _ => Vec::new(),
    };

    let mut devices = Vec::new();
    for (i, item) in items.into_iter().enumerate() {
        let model = item
            .get("Name")
            .and_then(|v| v.as_str())
            .unwrap_or("AMD Radeon GPU")
            .to_string();
        let qw_bytes = item.get("QwMemoryBytes").and_then(|v| v.as_u64()).filter(|&b| b > 0);
        let ram_bytes = item.get("AdapterRAM").and_then(|v| v.as_u64()).unwrap_or(0);
        let vram_gb = compute_vram_gb_from_bytes(qw_bytes, ram_bytes);
        if vram_gb < 3.0 {
            continue;
        }
        let driver = item
            .get("DriverVersion")
            .and_then(|v| v.as_str())
            .unwrap_or("Adrenalin")
            .to_string();

        devices.push(GpuDevice {
            id: format!("amd-{}", start_index + i),
            index: start_index + i,
            brand: "AMD".to_string(),
            model,
            vram_gb,
            driver_version: driver,
            core_load_pct: 0.0,
            vram_load_pct: 0.0,
            temp_c: 0.0,
            power_watts: 0.0,
            fan_speed_pct: 0.0,
            default_tdp_watts: None,
            min_power_watts: None,
            max_power_watts: None,
            current_power_limit_watts: None,
        });
    }

    devices
}

#[cfg(target_os = "linux")]
fn detect_amd_linux_gpus(start_index: usize) -> Vec<GpuDevice> {
    use std::fs;
    use std::path::Path;

    let mut devices = Vec::new();
    let drm = Path::new("/sys/class/drm");
    let Ok(entries) = fs::read_dir(drm) else {
        return devices;
    };

    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if !name.starts_with("card") || name.contains('-') {
            continue;
        }
        let dev_path = entry.path().join("device");
        let vendor = fs::read_to_string(dev_path.join("vendor")).unwrap_or_default();
        if !vendor.trim().eq_ignore_ascii_case("0x1002") {
            continue;
        }

        let vram_bytes: u64 = fs::read_to_string(dev_path.join("mem_info_vram_total"))
            .ok()
            .and_then(|s| s.trim().parse().ok())
            .unwrap_or(0);
        let vram_gb = ((vram_bytes as f64) / 1_073_741_824.0 * 10.0).round() / 10.0;
        if vram_gb < 3.0 {
            continue;
        }

        let core_load_pct = fs::read_to_string(dev_path.join("gpu_busy_percent"))
            .ok()
            .and_then(|s| s.trim().parse::<f64>().ok())
            .unwrap_or(0.0);

        let vram_used: u64 = fs::read_to_string(dev_path.join("mem_info_vram_used"))
            .ok()
            .and_then(|s| s.trim().parse().ok())
            .unwrap_or(0);
        let vram_load_pct = if vram_bytes > 0 {
            ((vram_used as f64 / vram_bytes as f64) * 100.0).round()
        } else {
            0.0
        };

        let mut temp_c = 0.0;
        let mut power_watts = 0.0;
        let mut fan_speed_pct = 0.0;

        if let Ok(hwmon_dir) = fs::read_dir(dev_path.join("hwmon")) {
            if let Some(Ok(hwmon)) = hwmon_dir.into_iter().next() {
                let hp = hwmon.path();
                if let Ok(t) = fs::read_to_string(hp.join("temp1_input")) {
                    temp_c = t.trim().parse::<f64>().unwrap_or(0.0) / 1000.0;
                }
                if let Ok(p) = fs::read_to_string(hp.join("power1_average")) {
                    power_watts = p.trim().parse::<f64>().unwrap_or(0.0) / 1_000_000.0;
                }
                if let Ok(pwm) = fs::read_to_string(hp.join("pwm1")) {
                    fan_speed_pct =
                        (pwm.trim().parse::<f64>().unwrap_or(0.0) / 255.0 * 100.0).round();
                }
            }
        }

        let idx = start_index + devices.len();
        devices.push(GpuDevice {
            id: format!("amd-{idx}"),
            index: idx,
            brand: "AMD".to_string(),
            model: format!("AMD Radeon ({name})"),
            vram_gb,
            driver_version: "amdgpu".to_string(),
            core_load_pct,
            vram_load_pct,
            temp_c,
            power_watts,
            fan_speed_pct,
            default_tdp_watts: None,
            min_power_watts: None,
            max_power_watts: None,
            current_power_limit_watts: None,
        });
    }

    devices
}

#[cfg(not(any(target_os = "windows", target_os = "linux")))]
fn detect_amd_other(_start_index: usize) -> Vec<GpuDevice> {
    Vec::new()
}

#[cfg(target_os = "windows")]
static AMD_WINDOWS_CACHE: OnceLock<Vec<GpuDevice>> = OnceLock::new();

#[cfg(target_os = "windows")]
fn cached_amd_windows_gpus(start_index: usize) -> Vec<GpuDevice> {
    let cached = AMD_WINDOWS_CACHE.get_or_init(|| detect_amd_windows_gpus(0));
    cached
        .iter()
        .enumerate()
        .map(|(i, dev)| {
            let mut cloned = dev.clone();
            let idx = start_index + i;
            cloned.id = format!("amd-{idx}");
            cloned.index = idx;
            cloned
        })
        .collect()
}

pub fn collect_discrete_gpus() -> Vec<GpuDevice> {
    let mut gpus = detect_nvidia_gpus();
    let next_idx = gpus.len();

    #[cfg(target_os = "windows")]
    gpus.extend(cached_amd_windows_gpus(next_idx));

    #[cfg(target_os = "linux")]
    gpus.extend(detect_amd_linux_gpus(next_idx));

    #[cfg(not(any(target_os = "windows", target_os = "linux")))]
    gpus.extend(detect_amd_other(next_idx));

    gpus
}

#[tauri::command]
pub async fn detect_gpus() -> Vec<GpuDevice> {
    tokio::task::spawn_blocking(collect_discrete_gpus)
        .await
        .unwrap_or_default()
}

#[tauri::command]
pub async fn poll_gpu_telemetry() -> Vec<GpuDevice> {
    tokio::task::spawn_blocking(collect_discrete_gpus)
        .await
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::compute_vram_gb_from_bytes;

    #[test]
    fn compute_vram_gb_prefers_64bit_qw_memory_over_4gb_adapter_ram_cap() {
        // 8 GiB, 12 GiB, 24 GiB AMD cards capped at ~4 GiB in AdapterRAM
        let capped_u32 = 4_293_918_720u64;
        assert_eq!(compute_vram_gb_from_bytes(Some(8 * 1_073_741_824), capped_u32), 8.0);
        assert_eq!(compute_vram_gb_from_bytes(Some(12 * 1_073_741_824), capped_u32), 12.0);
        assert_eq!(compute_vram_gb_from_bytes(Some(24 * 1_073_741_824), capped_u32), 24.0);
        assert_eq!(compute_vram_gb_from_bytes(None, capped_u32), 4.0);
    }
}
