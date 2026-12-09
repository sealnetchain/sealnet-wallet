use serde::Serialize;
use std::fs;
use std::io::Cursor;
use std::path::{Component, Path, PathBuf};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

pub fn validate_backend(backend: &str) -> Result<&'static str, String> {
    match backend.trim() {
        "rigel" => Ok("rigel"),
        "teamredminer" => Ok("teamredminer"),
        "bzminer" => Ok("bzminer"),
        other => Err(format!("Unsupported miner backend: {other}")),
    }
}

fn has_expected_binary_name(path: &Path, expected_name: &str) -> bool {
    path.file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|name| {
            #[cfg(target_os = "windows")]
            {
                name.eq_ignore_ascii_case(expected_name)
            }
            #[cfg(not(target_os = "windows"))]
            {
                name == expected_name
            }
        })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnsureMinerResult {
    pub ready: bool,
    pub binary_path: String,
    pub miners_folder: String,
    pub downloaded_now: bool,
}

fn target_exe_name(backend: &str) -> &'static str {
    #[cfg(target_os = "windows")]
    {
        match backend {
            "rigel" => "rigel.exe",
            "teamredminer" => "teamredminer.exe",
            "bzminer" => "bzminer.exe",
            _ => "rigel.exe",
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        match backend {
            "rigel" => "rigel",
            "teamredminer" => "teamredminer",
            "bzminer" => "bzminer",
            _ => "rigel",
        }
    }
}

pub fn app_miners_root(app: &AppHandle) -> Result<PathBuf, String> {
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app data dir: {e}"))?;
    let root = data_dir.join("miners");
    fs::create_dir_all(&root).map_err(|e| format!("Failed to create miners folder: {e}"))?;
    Ok(root)
}

pub fn resolve_existing_miner_binary(
    app: &AppHandle,
    raw_path: &str,
    backend: &str,
) -> Option<PathBuf> {
    let valid_backend = validate_backend(backend).ok()?;
    let exe_name = target_exe_name(valid_backend);
    let rel_candidate = PathBuf::from(raw_path);
    let safe_relative = !rel_candidate.is_absolute()
        && !rel_candidate
            .components()
            .any(|c| matches!(c, Component::ParentDir | Component::Prefix(_)));

    if safe_relative {
        if let Ok(res_dir) = app.path().resource_dir() {
            let in_res = res_dir.join(&rel_candidate);
            if in_res.is_file() && has_expected_binary_name(&in_res, exe_name) {
                return Some(in_res);
            }
        }
        if let Ok(exe) = std::env::current_exe() {
            if let Some(parent) = exe.parent() {
                let sibling = parent.join(&rel_candidate);
                if sibling.is_file() && has_expected_binary_name(&sibling, exe_name) {
                    return Some(sibling);
                }
            }
        }
    }

    if let Ok(root) = app_miners_root(app) {
        let downloaded = root.join(valid_backend).join(exe_name);
        if downloaded.is_file() && has_expected_binary_name(&downloaded, exe_name) {
            return Some(downloaded);
        }
    }
    None
}

fn github_repo_for_backend(backend: &str) -> Result<&'static str, String> {
    match backend {
        "rigel" => Ok("rigelminer/rigel"),
        "teamredminer" => Ok("todxx/teamredminer"),
        "bzminer" => Ok("bzminer/bzminer"),
        _ => Err(format!("Unsupported miner backend: {backend}")),
    }
}

fn asset_matches_platform(name: &str, backend: &str) -> bool {
    let lower = name.to_lowercase();
    #[cfg(target_os = "windows")]
    {
        let _ = backend;
        lower.ends_with(".zip") && (lower.contains("win") || lower.contains("windows"))
    }
    #[cfg(target_os = "linux")]
    {
        let _ = backend;
        (lower.ends_with(".tar.gz") || lower.ends_with(".tgz"))
            && lower.contains("linux")
            && !lower.contains("arm")
            && !lower.contains("custom")
            && !lower.contains("mmpos")
            && !lower.contains("docker")
    }
    #[cfg(not(any(target_os = "windows", target_os = "linux")))]
    {
        let _ = (lower, backend);
        false
    }
}

#[cfg(target_os = "windows")]
fn extract_archive_bytes(bytes: &[u8], dest_dir: &Path, exe_name: &str) -> Result<PathBuf, String> {
    let reader = Cursor::new(bytes);
    let mut archive =
        zip::ZipArchive::new(reader).map_err(|e| format!("Failed to open miner zip: {e}"))?;

    fs::create_dir_all(dest_dir)
        .map_err(|e| format!("Failed to create destination folder: {e}"))?;

    let mut found_exe: Option<PathBuf> = None;

    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| format!("Zip read error: {e}"))?;
        if entry.is_dir() {
            continue;
        }
        let Some(fname) = entry
            .enclosed_name()
            .and_then(|p| p.file_name().map(|f| f.to_os_string()))
        else {
            continue;
        };
        let fname_str = fname.to_string_lossy().to_lowercase();
        let is_target_exe = fname_str == exe_name.to_lowercase();
        let is_runtime_dll = fname_str.ends_with(".dll");

        if !is_target_exe && !is_runtime_dll {
            continue;
        }

        let out_path = dest_dir.join(&fname);
        let mut out_file = fs::File::create(&out_path)
            .map_err(|e| format!("Failed to write {}: {e}", out_path.display()))?;
        std::io::copy(&mut entry, &mut out_file)
            .map_err(|e| format!("Failed to extract {}: {e}", out_path.display()))?;

        if is_target_exe {
            found_exe = Some(out_path);
        }
    }

    found_exe.ok_or_else(|| format!("Downloaded archive did not contain {exe_name}."))
}

#[cfg(not(target_os = "windows"))]
fn extract_archive_bytes(bytes: &[u8], dest_dir: &Path, exe_name: &str) -> Result<PathBuf, String> {
    use std::process::Command;

    fs::create_dir_all(dest_dir)
        .map_err(|e| format!("Failed to create destination folder: {e}"))?;
    let tmp_tar = dest_dir.join("miner_pkg.tar.gz");
    fs::write(&tmp_tar, bytes).map_err(|e| format!("Failed to write archive: {e}"))?;

    let status = Command::new("tar")
        .args([
            "-xzf",
            &tmp_tar.to_string_lossy(),
            "-C",
            &dest_dir.to_string_lossy(),
            "--strip-components=1",
        ])
        .status()
        .map_err(|e| format!("Failed to run tar: {e}"))?;
    let _ = fs::remove_file(&tmp_tar);

    if !status.success() {
        return Err("Failed to extract Linux miner archive.".to_string());
    }

    let exe_path = dest_dir.join(exe_name);
    if exe_path.exists() {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&exe_path, fs::Permissions::from_mode(0o755));
        }
        return Ok(exe_path);
    }

    Err(format!("Extracted archive did not contain {exe_name}."))
}

#[tauri::command]
pub fn get_miners_folder(app: AppHandle) -> Result<String, String> {
    let root = app_miners_root(&app)?;
    Ok(root.to_string_lossy().to_string())
}

fn is_trusted_github_asset_url(raw: &str) -> bool {
    let Ok(parsed) = reqwest::Url::parse(raw) else {
        return false;
    };
    if parsed.scheme() != "https" {
        return false;
    }
    let Some(host) = parsed.host_str() else {
        return false;
    };
    let lower = host.to_ascii_lowercase();
    lower == "github.com"
        || lower.ends_with(".github.com")
        || lower.ends_with(".githubusercontent.com")
}

#[tauri::command]
pub async fn ensure_miner_binary(
    app: AppHandle,
    backend: String,
    raw_path: String,
) -> Result<EnsureMinerResult, String> {
    let valid_backend = validate_backend(&backend)?;
    let miners_root = app_miners_root(&app)?;
    let miners_folder = miners_root.to_string_lossy().to_string();

    if let Some(existing) = resolve_existing_miner_binary(&app, &raw_path, valid_backend) {
        return Ok(EnsureMinerResult {
            ready: true,
            binary_path: existing.to_string_lossy().to_string(),
            miners_folder,
            downloaded_now: false,
        });
    }

    let repo = github_repo_for_backend(valid_backend)?;
    let exe_name = target_exe_name(valid_backend);

    let _ = app.emit(
        "sealnet://miner-setup-progress",
        format!("Downloading official {valid_backend} GPU engine (first-time setup)..."),
    );

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(180))
        .https_only(true)
        .user_agent("SealNet-Desktop/1.0.0")
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    let api_url = format!("https://api.github.com/repos/{repo}/releases/latest");
    let rel_json: serde_json::Value = client
        .get(&api_url)
        .send()
        .await
        .map_err(|e| format!("Could not reach GitHub releases for {valid_backend}: {e}"))?
        .json()
        .await
        .map_err(|e| format!("Invalid GitHub release metadata for {valid_backend}: {e}"))?;

    let assets = rel_json
        .get("assets")
        .and_then(|v| v.as_array())
        .ok_or_else(|| format!("No downloadable assets found for {valid_backend}."))?;

    let download_url = assets
        .iter()
        .find_map(|a| {
            let name = a.get("name")?.as_str()?;
            if asset_matches_platform(name, valid_backend) {
                a.get("browser_download_url")?
                    .as_str()
                    .map(|s| s.to_string())
            } else {
                None
            }
        })
        .ok_or_else(|| {
            format!("No compatible {valid_backend} release package found for this OS.")
        })?;

    if !is_trusted_github_asset_url(&download_url) {
        return Err("Refusing miner download from untrusted host.".to_string());
    }

    let resp = client
        .get(&download_url)
        .send()
        .await
        .map_err(|e| format!("Download failed for {valid_backend}: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!(
            "Failed to download {valid_backend} (HTTP {}).",
            resp.status()
        ));
    }

    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Failed reading {valid_backend} download stream: {e}"))?;

    let _ = app.emit(
        "sealnet://miner-setup-progress",
        format!("Extracting {valid_backend} GPU engine..."),
    );

    let dest_dir = miners_root.join(valid_backend);
    let installed_exe = extract_archive_bytes(&bytes, &dest_dir, exe_name)?;

    Ok(EnsureMinerResult {
        ready: true,
        binary_path: installed_exe.to_string_lossy().to_string(),
        miners_folder,
        downloaded_now: true,
    })
}
