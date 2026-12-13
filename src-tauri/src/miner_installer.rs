use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{Cursor, Read};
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

#[derive(Debug, Clone, Copy)]
pub struct PinnedMinerSpec {
    pub backend: &'static str,
    pub repo: &'static str,
    pub version: &'static str,
    pub asset_name: &'static str,
    pub download_url: &'static str,
    pub exe_name: &'static str,
    pub archive_sha256: &'static str,
    pub binary_sha256: &'static str,
}

#[cfg(target_os = "windows")]
const PINNED_SPECS: [PinnedMinerSpec; 3] = [
    PinnedMinerSpec {
        backend: "rigel",
        repo: "rigelminer/rigel",
        version: "1.23.2",
        asset_name: "rigel-1.23.2-win.zip",
        download_url:
            "https://github.com/rigelminer/rigel/releases/download/1.23.2/rigel-1.23.2-win.zip",
        exe_name: "rigel.exe",
        archive_sha256: "0a35d37504e2595f2cd9bb25ae69eae39625be6f0ebbdbaf7427d4c381a7fd79",
        binary_sha256: "d3ec060c8459ece5a17730985c4751976f276c3d16e4487b6d19dfc998980a22",
    },
    PinnedMinerSpec {
        backend: "teamredminer",
        repo: "todxx/teamredminer",
        version: "v0.10.21",
        asset_name: "teamredminer-v0.10.21-win.zip",
        download_url:
            "https://github.com/todxx/teamredminer/releases/download/v0.10.21/teamredminer-v0.10.21-win.zip",
        exe_name: "teamredminer.exe",
        archive_sha256: "fdf3a18fb06213a9d0776cea4f2588cd33fcdd76044b3de4cd7a6e8289678af5",
        binary_sha256: "f5db7224ab6463031015fb00d64e3eb4eade24b7e0c83a77cf5d79d6642e60bf",
    },
    PinnedMinerSpec {
        backend: "bzminer",
        repo: "bzminer/bzminer",
        version: "v100.96",
        asset_name: "bzminer_v100.96_windows.zip",
        download_url:
            "https://github.com/bzminer/bzminer/releases/download/v100.96/bzminer_v100.96_windows.zip",
        exe_name: "bzminer.exe",
        archive_sha256: "535c9d179f16e4e692f2c5cd0ea383bbeac503bfc241db0178cb837eed80e382",
        binary_sha256: "ba48d9ff375b932b285e73b818e76de047ba7988d97193a1d82feefaed9fd807",
    },
];

#[cfg(target_os = "linux")]
const PINNED_SPECS: [PinnedMinerSpec; 3] = [
    PinnedMinerSpec {
        backend: "rigel",
        repo: "rigelminer/rigel",
        version: "1.23.2",
        asset_name: "rigel-1.23.2-linux.tar.gz",
        download_url:
            "https://github.com/rigelminer/rigel/releases/download/1.23.2/rigel-1.23.2-linux.tar.gz",
        exe_name: "rigel",
        archive_sha256: "eae492ffb64aeb4ab4ba7e66631567984a31d5adb1ef547bda6601aee1793f0d",
        binary_sha256: "4d5c8a3fe7333235d6519becd7a3ffc40628a51ab70b84fec8edf38f7ef5d244",
    },
    PinnedMinerSpec {
        backend: "teamredminer",
        repo: "todxx/teamredminer",
        version: "v0.10.21",
        asset_name: "teamredminer-v0.10.21-linux.tgz",
        download_url:
            "https://github.com/todxx/teamredminer/releases/download/v0.10.21/teamredminer-v0.10.21-linux.tgz",
        exe_name: "teamredminer",
        archive_sha256: "3d5987bba0125150cbb47c49b5929ea579dca1ac3cae4b7a70e96c2c5f843836",
        binary_sha256: "b71c87e4689b5f2c185d59a4ca1ff7346f9b6f941b2ea5dc7dd8afe6057ae31d",
    },
    PinnedMinerSpec {
        backend: "bzminer",
        repo: "bzminer/bzminer",
        version: "v100.96",
        asset_name: "bzminer_v100.96_linux.tar.gz",
        download_url:
            "https://github.com/bzminer/bzminer/releases/download/v100.96/bzminer_v100.96_linux.tar.gz",
        exe_name: "bzminer",
        archive_sha256: "43fc80b0cb4926e919ae427d15f990a1c8dd27fed638fc6f4ddab7b9b88b155c",
        binary_sha256: "95f2d84950237be90b578bbdf1d12e9c035e4fdd29e3b518bc0f84fce991c283",
    },
];

pub fn pinned_spec_for_backend(backend: &str) -> Result<&'static PinnedMinerSpec, String> {
    let valid_backend = validate_backend(backend)?;
    #[cfg(any(target_os = "windows", target_os = "linux"))]
    {
        PINNED_SPECS
            .iter()
            .find(|s| s.backend == valid_backend)
            .ok_or_else(|| format!("No pinned release manifest for miner backend: {valid_backend}"))
    }
    #[cfg(not(any(target_os = "windows", target_os = "linux")))]
    {
        let _ = valid_backend;
        Err("GPU miner downloads are only supported on Windows and Linux.".to_string())
    }
}

fn to_lower_hex(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

pub fn sha256_bytes_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    to_lower_hex(&digest)
}

pub fn constant_time_eq_hex(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() {
        return false;
    }
    let mut diff: u8 = 0;
    for (&x, &y) in ab.iter().zip(bb.iter()) {
        diff |= x.to_ascii_lowercase() ^ y.to_ascii_lowercase();
    }
    diff == 0
}

pub fn verify_bytes_sha256(bytes: &[u8], expected_hex: &str, label: &str) -> Result<(), String> {
    let actual = sha256_bytes_hex(bytes);
    if !constant_time_eq_hex(&actual, expected_hex) {
        return Err(format!(
            "SHA-256 verification failed for {label}: expected {expected_hex}, got {actual}."
        ));
    }
    Ok(())
}

pub fn verify_file_sha256(path: &Path, expected_hex: &str, label: &str) -> Result<(), String> {
    let mut file = fs::File::open(path)
        .map_err(|e| format!("Failed opening {label} for SHA-256 verification: {e}"))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|e| format!("Failed reading {label} for SHA-256 verification: {e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let actual = to_lower_hex(&hasher.finalize());
    if !constant_time_eq_hex(&actual, expected_hex) {
        return Err(format!(
            "SHA-256 verification failed for {label} ({}): expected {expected_hex}, got {actual}.",
            path.display()
        ));
    }
    Ok(())
}

pub fn verify_installed_miner_binary(path: &Path, backend: &str) -> Result<(), String> {
    let spec = pinned_spec_for_backend(backend)?;
    if !has_expected_binary_name(path, spec.exe_name) {
        return Err(format!(
            "Miner binary filename '{}' does not match expected '{}'.",
            path.display(),
            spec.exe_name
        ));
    }
    verify_file_sha256(path, spec.binary_sha256, spec.exe_name)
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
            .and_then(|p| p.file_name().map(|n| n.to_os_string()))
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
            .map_err(|e| format!("Failed to create {}: {e}", out_path.display()))?;
        std::io::copy(&mut entry, &mut out_file)
            .map_err(|e| format!("Failed to extract {}: {e}", out_path.display()))?;

        if is_target_exe {
            found_exe = Some(out_path);
        }
    }

    found_exe.ok_or_else(|| format!("Miner zip did not contain {exe_name}."))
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
    let spec = pinned_spec_for_backend(&backend)?;
    let valid_backend = spec.backend;
    let miners_root = app_miners_root(&app)?;
    let miners_folder = miners_root.to_string_lossy().to_string();

    if let Some(existing) = resolve_existing_miner_binary(&app, &raw_path, valid_backend) {
        if verify_installed_miner_binary(&existing, valid_backend).is_ok() {
            return Ok(EnsureMinerResult {
                ready: true,
                binary_path: existing.to_string_lossy().to_string(),
                miners_folder,
                downloaded_now: false,
            });
        }
        return Err(format!(
            "Existing {} binary at '{}' failed pinned SHA-256 verification ({}). Delete the tampered/outdated folder and retry to reinstall {}.",
            valid_backend,
            existing.display(),
            spec.version,
            spec.asset_name
        ));
    }

    let expected_prefix = format!("https://github.com/{}/releases/download/", spec.repo);
    if !spec.download_url.starts_with(&expected_prefix)
        || !is_trusted_github_asset_url(spec.download_url)
    {
        return Err("Refusing miner download from untrusted host or repo.".to_string());
    }

    let _ = app.emit(
        "sealnet://miner-setup-progress",
        format!(
            "Downloading verified {valid_backend} {} GPU engine (first-time setup)...",
            spec.version
        ),
    );

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(180))
        .https_only(true)
        .user_agent(concat!("SealNet-Desktop/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    let resp = client
        .get(spec.download_url)
        .send()
        .await
        .map_err(|e| format!("Download failed for {valid_backend} ({}): {e}", spec.version))?;

    if !resp.status().is_success() {
        return Err(format!(
            "Failed to download {valid_backend} {} (HTTP {}).",
            spec.version,
            resp.status()
        ));
    }

    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Failed reading {valid_backend} download stream: {e}"))?;

    verify_bytes_sha256(&bytes, spec.archive_sha256, spec.asset_name)?;

    let _ = app.emit(
        "sealnet://miner-setup-progress",
        format!("Extracting verified {valid_backend} {} GPU engine...", spec.version),
    );

    let dest_dir = miners_root.join(valid_backend);
    let installed_exe = extract_archive_bytes(&bytes, &dest_dir, spec.exe_name)?;
    if let Err(err) = verify_file_sha256(&installed_exe, spec.binary_sha256, spec.exe_name) {
        let _ = fs::remove_file(&installed_exe);
        return Err(err);
    }

    Ok(EnsureMinerResult {
        ready: true,
        binary_path: installed_exe.to_string_lossy().to_string(),
        miners_folder,
        downloaded_now: true,
    })
}

#[cfg(test)]
mod tests {
    use super::{
        pinned_spec_for_backend, sha256_bytes_hex, verify_bytes_sha256, verify_installed_miner_binary,
    };
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn manifest_pins_valid_64_hex_sha256_for_all_backends() {
        for backend in ["rigel", "teamredminer", "bzminer"] {
            let spec = pinned_spec_for_backend(backend).expect("pinned spec");
            assert_eq!(spec.archive_sha256.len(), 64);
            assert_eq!(spec.binary_sha256.len(), 64);
            assert!(spec.archive_sha256.chars().all(|c| c.is_ascii_hexdigit()));
            assert!(spec.binary_sha256.chars().all(|c| c.is_ascii_hexdigit()));
            assert!(spec.download_url.starts_with("https://github.com/"));
        }
    }

    #[test]
    fn archive_and_binary_sha256_rejects_tampered_bytes() {
        let payload = b"official-miner-bytes";
        let expected = sha256_bytes_hex(payload);
        assert!(verify_bytes_sha256(payload, &expected, "rigel-win.zip").is_ok());
        let err = verify_bytes_sha256(b"tampered-miner-bytes", &expected, "rigel-win.zip")
            .expect_err("tampered payload must fail");
        assert!(err.contains("SHA-256 verification failed"));
    }

    #[test]
    fn verify_installed_miner_binary_rejects_tampered_file() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("sealnet_bin_verify_{nonce}"));
        fs::create_dir_all(&dir).expect("temp dir");
        let spec = pinned_spec_for_backend("rigel").expect("rigel spec");
        let fake_exe = dir.join(spec.exe_name);
        fs::write(&fake_exe, b"not-the-real-rigel-binary").expect("write fake");

        let err = verify_installed_miner_binary(&fake_exe, "rigel")
            .expect_err("tampered binary must fail pre-spawn check");
        assert!(err.contains("SHA-256 verification failed"));

        let _ = fs::remove_dir_all(&dir);
    }
}
