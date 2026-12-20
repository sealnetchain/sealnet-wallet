use serde::Serialize;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::{AppHandle, Manager};
use zeroize::Zeroizing;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const KEYCHAIN_SERVICE: &str = "tech.sealnetchain.desktop";
const MAX_VAULT_BYTES: usize = 128 * 1024;
const MAX_BACKUP_BYTES: usize = 256 * 1024;

fn validate_sealnet_address_key(address: &str) -> Result<String, String> {
    let trimmed = address.trim();
    if trimmed.len() < 26
        || trimmed.len() > 42
        || !trimmed.starts_with('S')
        || !trimmed.chars().all(|c| c.is_ascii_alphanumeric())
    {
        return Err("Invalid SealNet wallet address format.".to_string());
    }
    Ok(trimmed.to_string())
}

fn sanitize_backup_filename(raw: &str) -> String {
    let base = std::path::Path::new(raw)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("sealnet-wallet-backup.json");
    let cleaned: String = base
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
        .collect();
    if cleaned.is_empty() || cleaned.starts_with('.') {
        "sealnet-wallet-backup.json".to_string()
    } else if cleaned.to_lowercase().ends_with(".json") {
        cleaned
    } else {
        format!("{cleaned}.json")
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportBackupResult {
    pub saved: bool,
    pub path: Option<String>,
    pub read_back_json: Option<String>,
}

fn vault_file_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app data dir: {e}"))?;
    fs::create_dir_all(&dir).map_err(|e| format!("Failed to create app data dir: {e}"))?;
    Ok(dir.join("encrypted_vault.json"))
}

fn write_bytes_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let tmp_name = match path.file_name().and_then(|n| n.to_str()) {
        Some(name) => format!("{name}.tmp"),
        None => "encrypted_vault.json.tmp".to_string(),
    };
    let tmp_path = path.with_file_name(tmp_name);
    let write_res = (|| -> std::io::Result<()> {
        let mut file = fs::File::create(&tmp_path)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&tmp_path, path)?;
        Ok(())
    })();
    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("Failed to save vault: {err}"));
    }
    Ok(())
}

#[tauri::command]
pub fn save_encrypted_vault(app: AppHandle, vault_json: String) -> Result<(), String> {
    let secret_buf = Zeroizing::new(vault_json);
    if secret_buf.len() > MAX_VAULT_BYTES {
        return Err("Vault payload exceeds maximum allowed size.".to_string());
    }
    serde_json::from_str::<serde_json::Value>(&secret_buf)
        .map_err(|_| "Invalid encrypted vault JSON format.".to_string())?;
    let path = vault_file_path(&app)?;
    write_bytes_atomic(&path, secret_buf.as_bytes())
}

#[tauri::command]
pub fn load_encrypted_vault(app: AppHandle) -> Result<Option<String>, String> {
    let path = vault_file_path(&app)?;
    if !path.exists() {
        return Ok(None);
    }
    let contents = fs::read_to_string(path).map_err(|e| format!("Failed to read vault: {e}"))?;
    Ok(Some(contents))
}

#[tauri::command]
pub fn delete_encrypted_vault(app: AppHandle) -> Result<(), String> {
    let path = vault_file_path(&app)?;
    if path.exists() {
        fs::remove_file(path).map_err(|e| format!("Failed to delete vault: {e}"))?;
    }
    Ok(())
}

#[tauri::command]
pub fn keychain_set_unlock_secret(address: String, secret: String) -> Result<(), String> {
    let clean_addr = validate_sealnet_address_key(&address)?;
    let clean_secret = Zeroizing::new(secret);
    if clean_secret.trim().is_empty() || clean_secret.len() > 1024 {
        return Err("Invalid unlock secret length.".to_string());
    }
    let entry = keyring::Entry::new(KEYCHAIN_SERVICE, &clean_addr)
        .map_err(|e| format!("Keychain init error: {e}"))?;
    entry
        .set_password(&clean_secret)
        .map_err(|e| format!("Keychain store error: {e}"))
}

#[tauri::command]
pub fn keychain_get_unlock_secret(address: String) -> Result<Option<String>, String> {
    let clean_addr = validate_sealnet_address_key(&address)?;
    let entry = keyring::Entry::new(KEYCHAIN_SERVICE, &clean_addr)
        .map_err(|e| format!("Keychain init error: {e}"))?;
    match entry.get_password() {
        Ok(secret) => {
            let wrapped = Zeroizing::new(secret);
            Ok(Some((*wrapped).clone()))
        }
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(format!("Keychain read error: {e}")),
    }
}

#[tauri::command]
pub fn keychain_delete_unlock_secret(address: String) -> Result<(), String> {
    let clean_addr = validate_sealnet_address_key(&address)?;
    let entry = keyring::Entry::new(KEYCHAIN_SERVICE, &clean_addr)
        .map_err(|e| format!("Keychain init error: {e}"))?;
    match entry.delete_credential() {
        Ok(_) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("Keychain delete error: {e}")),
    }
}

#[cfg(target_os = "windows")]
fn prompt_save_dialog(default_name: &str) -> Result<Option<PathBuf>, String> {
    let safe_name = sanitize_backup_filename(default_name);
    let script = "Add-Type -AssemblyName System.Windows.Forms; \
         $dlg = New-Object System.Windows.Forms.SaveFileDialog; \
         $dlg.Title = 'Export Encrypted SealNet Wallet Backup (USB / Folder)'; \
         $dlg.Filter = 'SealNet Encrypted Backup (*.json)|*.json|All Files (*.*)|*.*'; \
         $dlg.FileName = $env:SEALNET_BACKUP_NAME; \
         if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dlg.FileName }";
    let mut cmd = Command::new("powershell");
    cmd.args(["-NoProfile", "-STA", "-Command", script])
        .env("SEALNET_BACKUP_NAME", &safe_name)
        .creation_flags(CREATE_NO_WINDOW);
    let out = cmd
        .output()
        .map_err(|e| format!("Save dialog failed: {e}"))?;

    if !out.status.success() {
        return Ok(None);
    }
    let picked = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if picked.is_empty() {
        Ok(None)
    } else {
        Ok(Some(PathBuf::from(picked)))
    }
}

#[cfg(target_os = "linux")]
fn prompt_save_dialog(default_name: &str) -> Result<Option<PathBuf>, String> {
    let out = Command::new("zenity")
        .args([
            "--file-selection",
            "--save",
            "--confirm-overwrite",
            "--title=Export Encrypted SealNet Wallet Backup",
            &format!("--filename={default_name}"),
        ])
        .output();

    if let Ok(res) = out {
        if res.status.success() {
            let picked = String::from_utf8_lossy(&res.stdout).trim().to_string();
            if !picked.is_empty() {
                return Ok(Some(PathBuf::from(picked)));
            }
        }
    }
    Ok(None)
}

#[cfg(not(any(target_os = "windows", target_os = "linux")))]
fn prompt_save_dialog(_default_name: &str) -> Result<Option<PathBuf>, String> {
    Ok(None)
}

#[tauri::command]
pub fn export_encrypted_backup_file(
    default_name: String,
    backup_json: String,
) -> Result<ExportBackupResult, String> {
    let clean_backup = Zeroizing::new(backup_json);
    if clean_backup.len() > MAX_BACKUP_BYTES {
        return Err("Backup payload exceeds maximum allowed size.".to_string());
    }
    serde_json::from_str::<serde_json::Value>(&clean_backup)
        .map_err(|_| "Invalid encrypted backup JSON format.".to_string())?;
    let safe_name = sanitize_backup_filename(&default_name);
    match prompt_save_dialog(&safe_name)? {
        Some(path) => {
            {
                let mut file = fs::File::create(&path)
                    .map_err(|e| format!("Failed to create backup file: {e}"))?;
                file.write_all(clean_backup.as_bytes())
                    .map_err(|e| format!("Failed to write backup file: {e}"))?;
                file.sync_all()
                    .map_err(|e| format!("Failed to flush backup file to disk: {e}"))?;
            }
            let read_back = fs::read_to_string(&path)
                .map_err(|e| format!("Failed to read back saved backup file for verification: {e}"))?;
            Ok(ExportBackupResult {
                saved: true,
                path: Some(path.to_string_lossy().to_string()),
                read_back_json: Some(read_back),
            })
        }
        None => Ok(ExportBackupResult {
            saved: false,
            path: None,
            read_back_json: None,
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::write_bytes_atomic;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn write_bytes_atomic_creates_and_replaces_without_leftover_tmp() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("sealnet_vault_test_{nonce}"));
        fs::create_dir_all(&dir).expect("create temp dir");
        let target = dir.join("encrypted_vault.json");
        let tmp = dir.join("encrypted_vault.json.tmp");

        write_bytes_atomic(&target, br#"{"version":1,"step":"initial"}"#)
            .expect("initial atomic write");
        assert_eq!(
            fs::read_to_string(&target).expect("read initial"),
            r#"{"version":1,"step":"initial"}"#
        );
        assert!(!tmp.exists(), "tmp file must be moved away");

        write_bytes_atomic(&target, br#"{"version":1,"step":"updated"}"#)
            .expect("replacement atomic write");
        assert_eq!(
            fs::read_to_string(&target).expect("read updated"),
            r#"{"version":1,"step":"updated"}"#
        );
        assert!(!tmp.exists(), "tmp file must not remain after replace");

        let _ = fs::remove_dir_all(&dir);
    }
}
