import { invoke, isTauri } from "@tauri-apps/api/core";

export interface EncryptedVault {
  version: 1;
  kind: "mnemonic" | "wif";
  address: string;
  derivationPath?: string;
  kdf: "pbkdf2-sha256";
  iterations: number;
  saltB64: string;
  ivB64: string;
  ciphertextB64: string;
  createdAt: string;
}

export interface PlainWalletSecret {
  kind: "mnemonic" | "wif";
  secret: string; // 12/24-word mnemonic or WIF
  address: string;
  derivationPath?: string;
}

const LOCAL_VAULT_KEY = "sealnet.desktop.encryptedVault.v1";
const PBKDF2_ITERATIONS = 600_000;
const MIN_PBKDF2_ITERATIONS = 10_000;

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function fromBase64(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function deriveAesKey(
  password: string,
  salt: Uint8Array,
  iterations: number
): Promise<CryptoKey> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error("WebCrypto SubtleCrypto is unavailable in this runtime.");
  }

  const encoder = new TextEncoder();
  const baseKey = await subtle.importKey(
    "raw",
    encoder.encode(password),
    "PBKDF2",
    false,
    ["deriveKey"]
  );

  return subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: salt as BufferSource,
      iterations,
      hash: "SHA-256",
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

export async function encryptWalletSecret(
  payload: PlainWalletSecret,
  password: string,
  iterations = PBKDF2_ITERATIONS
): Promise<EncryptedVault> {
  if (password.length < 6) {
    throw new Error("Password must be at least 6 characters.");
  }

  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(password, salt, iterations);

  const encoded = new TextEncoder().encode(JSON.stringify(payload));
  const cipherBuffer = await globalThis.crypto.subtle.encrypt(
    { name: "AES-GCM", iv: iv as BufferSource },
    key,
    encoded
  );

  return {
    version: 1,
    kind: payload.kind,
    address: payload.address,
    derivationPath: payload.derivationPath,
    kdf: "pbkdf2-sha256",
    iterations,
    saltB64: toBase64(salt),
    ivB64: toBase64(iv),
    ciphertextB64: toBase64(new Uint8Array(cipherBuffer)),
    createdAt: new Date().toISOString(),
  };
}

export async function decryptWalletSecret(
  vault: EncryptedVault,
  password: string
): Promise<PlainWalletSecret> {
  if (!password) {
    throw new Error("Enter your wallet password to unlock.");
  }
  if (
    vault.version !== 1 ||
    vault.kdf !== "pbkdf2-sha256" ||
    !Number.isInteger(vault.iterations) ||
    vault.iterations < MIN_PBKDF2_ITERATIONS
  ) {
    throw new Error("Unsupported or tampered wallet vault parameters.");
  }

  const salt = fromBase64(vault.saltB64);
  const iv = fromBase64(vault.ivB64);
  const ciphertext = fromBase64(vault.ciphertextB64);
  const key = await deriveAesKey(password, salt, vault.iterations);

  try {
    const plainBuffer = await globalThis.crypto.subtle.decrypt(
      { name: "AES-GCM", iv: iv as BufferSource },
      key,
      ciphertext as BufferSource
    );
    const decoded = new TextDecoder().decode(plainBuffer);
    return JSON.parse(decoded) as PlainWalletSecret;
  } catch {
    throw new Error("Incorrect password or corrupted wallet vault.");
  }
}

export async function persistEncryptedVault(
  vault: EncryptedVault,
  rememberInKeychain = false,
  password?: string
): Promise<void> {
  const json = JSON.stringify(vault);

  if (isTauri()) {
    await invoke("save_encrypted_vault", { vaultJson: json });
    if (rememberInKeychain && password) {
      await invoke("keychain_set_unlock_secret", {
        address: vault.address,
        secret: password,
      }).catch(() => undefined);
    }
    return;
  }

  if (typeof window !== "undefined") {
    window.localStorage.setItem(LOCAL_VAULT_KEY, json);
  }
}

export async function readEncryptedVault(): Promise<EncryptedVault | null> {
  if (isTauri()) {
    const raw = await invoke<string | null>("load_encrypted_vault").catch(
      () => null
    );
    if (!raw) return null;
    return JSON.parse(raw) as EncryptedVault;
  }

  if (typeof window !== "undefined") {
    const raw = window.localStorage.getItem(LOCAL_VAULT_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as EncryptedVault;
  }

  return null;
}

export async function tryKeychainPassword(address: string): Promise<string | null> {
  if (!isTauri()) return null;
  return invoke<string | null>("keychain_get_unlock_secret", { address }).catch(
    () => null
  );
}

export async function clearEncryptedVault(address?: string): Promise<void> {
  if (isTauri()) {
    await invoke("delete_encrypted_vault").catch(() => undefined);
    if (address) {
      await invoke("keychain_delete_unlock_secret", { address }).catch(
        () => undefined
      );
    }
    return;
  }

  if (typeof window !== "undefined") {
    window.localStorage.removeItem(LOCAL_VAULT_KEY);
  }
}

export async function exportEncryptedBackupToFile(
  vault: EncryptedVault
): Promise<{ saved: boolean; path?: string }> {
  const shortAddr = vault.address.slice(0, 8);
  const dateStamp = new Date().toISOString().slice(0, 10);
  const defaultName = `sealnet-wallet-${shortAddr}-${dateStamp}.sealnet-backup.json`;
  const payload = JSON.stringify(
    {
      format: "sealnet-encrypted-backup-v1",
      network: "SealNet Mainnet",
      exportedAt: new Date().toISOString(),
      note: "Keep this encrypted file on a USB drive or safe offline folder. Unlock requires your wallet password.",
      vault,
    },
    null,
    2
  );

  if (isTauri()) {
    const res = await invoke<{ saved: boolean; path: string | null }>(
      "export_encrypted_backup_file",
      {
        defaultName,
        backupJson: payload,
      }
    );
    return {
      saved: res.saved,
      path: res.path ?? undefined,
    };
  }

  if (typeof document !== "undefined") {
    const blob = new Blob([payload], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = defaultName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    return { saved: true, path: defaultName };
  }

  return { saved: false };
}
