import { invoke, isTauri } from "@tauri-apps/api/core";
import { DEFAULT_CONFIG } from "./config";
import {
  deriveWalletFromMnemonic,
  deriveWalletFromWif,
  isValidSealNetAddress,
  normalizeMnemonic,
} from "./sealnet-network";

export const BACKUP_SCHEMA_VERSION = 1 as const;
export const BACKUP_FORMAT_ID = "sealnet-encrypted-backup-v1" as const;
export const BACKUP_NETWORK_ID = "SealNet Mainnet" as const;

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

export interface SealNetEncryptedBackupV1 {
  schemaVersion: 1;
  format: typeof BACKUP_FORMAT_ID;
  network: typeof BACKUP_NETWORK_ID;
  derivationPath?: string;
  address: string;
  kdf: {
    name: "pbkdf2-sha256";
    iterations: number;
    saltB64: string;
  };
  cipher: {
    name: "aes-256-gcm";
    ivB64: string;
  };
  exportedAt: string;
  note?: string;
  vault: EncryptedVault;
}

export interface PlainWalletSecret {
  kind: "mnemonic" | "wif";
  secret: string; // 12/24-word mnemonic or WIF
  address: string;
  derivationPath?: string;
}

export interface VerifiedBackupRestoreResult {
  wallet: {
    address: string;
    wif: string;
    kind: "mnemonic" | "wif";
    secret: string;
    derivationPath?: string;
  };
  vault: EncryptedVault;
  backup: SealNetEncryptedBackupV1 | null;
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
  if (typeof b64 !== "string" || !b64) {
    throw new Error("Missing base64 field in wallet vault.");
  }
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function validateEncryptedVaultShape(vault: unknown): asserts vault is EncryptedVault {
  if (!vault || typeof vault !== "object") {
    throw new Error("Invalid or missing encrypted vault object.");
  }
  const v = vault as Record<string, unknown>;
  if (
    v.version !== 1 ||
    (v.kind !== "mnemonic" && v.kind !== "wif") ||
    v.kdf !== "pbkdf2-sha256" ||
    typeof v.iterations !== "number" ||
    !Number.isInteger(v.iterations) ||
    v.iterations < MIN_PBKDF2_ITERATIONS
  ) {
    throw new Error("Unsupported or tampered wallet vault parameters.");
  }
  if (typeof v.address !== "string" || !isValidSealNetAddress(v.address)) {
    throw new Error("Invalid SealNet address fingerprint in backup vault.");
  }
  let salt: Uint8Array;
  let iv: Uint8Array;
  let ciphertext: Uint8Array;
  try {
    salt = fromBase64(String(v.saltB64 ?? ""));
    iv = fromBase64(String(v.ivB64 ?? ""));
    ciphertext = fromBase64(String(v.ciphertextB64 ?? ""));
  } catch {
    throw new Error("Corrupted base64 encoding inside wallet backup.");
  }
  if (salt.length < 8 || iv.length !== 12 || ciphertext.length <= 16) {
    throw new Error("Corrupted cryptographic parameters in wallet backup.");
  }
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
  validateEncryptedVaultShape(vault);

  const salt = fromBase64(vault.saltB64);
  const iv = fromBase64(vault.ivB64);
  const ciphertext = fromBase64(vault.ciphertextB64);
  const key = await deriveAesKey(password, salt, vault.iterations);

  let decodedPlain: unknown;
  try {
    const plainBuffer = await globalThis.crypto.subtle.decrypt(
      { name: "AES-GCM", iv: iv as BufferSource },
      key,
      ciphertext as BufferSource
    );
    const decoded = new TextDecoder().decode(plainBuffer);
    decodedPlain = JSON.parse(decoded);
  } catch {
    throw new Error("Incorrect password or corrupted wallet vault.");
  }

  if (!decodedPlain || typeof decodedPlain !== "object") {
    throw new Error("Corrupted decrypted wallet payload.");
  }
  const plain = decodedPlain as PlainWalletSecret;
  if (
    (plain.kind !== "mnemonic" && plain.kind !== "wif") ||
    typeof plain.secret !== "string" ||
    !plain.secret.trim() ||
    typeof plain.address !== "string"
  ) {
    throw new Error("Decrypted wallet payload is missing required fields.");
  }

  if (plain.kind !== vault.kind) {
    throw new Error("Address fingerprint mismatch: secret kind does not match vault.");
  }

  const normalizedSecret =
    plain.kind === "mnemonic"
      ? normalizeMnemonic(plain.secret)
      : plain.secret.trim();
  const pathUsed =
    plain.kind === "mnemonic"
      ? plain.derivationPath ||
        vault.derivationPath ||
        DEFAULT_CONFIG.network.derivationPath
      : undefined;

  const derived =
    plain.kind === "mnemonic"
      ? deriveWalletFromMnemonic(normalizedSecret, pathUsed)
      : deriveWalletFromWif(normalizedSecret);

  if (plain.address !== vault.address || derived.address !== vault.address) {
    throw new Error(
      "Address fingerprint mismatch: decrypted key does not match the backup address."
    );
  }

  return {
    kind: plain.kind,
    secret: normalizedSecret,
    address: derived.address,
    derivationPath: derived.derivationPath,
  };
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

export function buildEncryptedBackupPayload(vault: EncryptedVault): string {
  validateEncryptedVaultShape(vault);
  const derivationPath =
    vault.kind === "mnemonic"
      ? vault.derivationPath || DEFAULT_CONFIG.network.derivationPath
      : undefined;
  const doc: SealNetEncryptedBackupV1 = {
    schemaVersion: BACKUP_SCHEMA_VERSION,
    format: BACKUP_FORMAT_ID,
    network: BACKUP_NETWORK_ID,
    ...(derivationPath ? { derivationPath } : {}),
    address: vault.address,
    kdf: {
      name: vault.kdf,
      iterations: vault.iterations,
      saltB64: vault.saltB64,
    },
    cipher: {
      name: "aes-256-gcm",
      ivB64: vault.ivB64,
    },
    exportedAt: new Date().toISOString(),
    note: "Keep this encrypted file on a USB drive or safe offline folder. Unlock requires your wallet password.",
    vault: {
      ...vault,
      ...(derivationPath ? { derivationPath } : {}),
    },
  };
  return JSON.stringify(doc, null, 2);
}

export function parseEncryptedBackupDocument(rawJson: string): {
  backup: SealNetEncryptedBackupV1 | null;
  vault: EncryptedVault;
} {
  if (typeof rawJson !== "string" || !rawJson.trim()) {
    throw new Error("Backup file is empty.");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error("Invalid backup file: JSON appears malformed or truncated.");
  }
  if (!parsed || typeof parsed !== "object") {
    throw new Error("Invalid backup file structure.");
  }
  const obj = parsed as Record<string, unknown>;

  if ("vault" in obj && obj.vault !== undefined) {
    if (obj.schemaVersion !== undefined && obj.schemaVersion !== BACKUP_SCHEMA_VERSION) {
      throw new Error(`Unsupported backup schemaVersion: ${String(obj.schemaVersion)}.`);
    }
    if (obj.format !== undefined && obj.format !== BACKUP_FORMAT_ID) {
      throw new Error(`Unsupported backup format: ${String(obj.format)}.`);
    }
    if (obj.network !== undefined && obj.network !== BACKUP_NETWORK_ID) {
      throw new Error(`Backup belongs to an unsupported network: ${String(obj.network)}.`);
    }
    validateEncryptedVaultShape(obj.vault);
    const innerVault = obj.vault;

    if (typeof obj.address === "string" && obj.address !== innerVault.address) {
      throw new Error(
        "Address fingerprint mismatch: outer backup address does not match encrypted vault."
      );
    }
    if (
      typeof obj.derivationPath === "string" &&
      innerVault.derivationPath &&
      obj.derivationPath !== innerVault.derivationPath
    ) {
      throw new Error("Backup derivationPath metadata mismatch.");
    }
    if (obj.kdf && typeof obj.kdf === "object") {
      const k = obj.kdf as Record<string, unknown>;
      if (
        (k.name !== undefined && k.name !== innerVault.kdf) ||
        (k.iterations !== undefined && k.iterations !== innerVault.iterations) ||
        (k.saltB64 !== undefined && k.saltB64 !== innerVault.saltB64)
      ) {
        throw new Error("Backup KDF metadata does not match encrypted vault.");
      }
    }
    if (obj.cipher && typeof obj.cipher === "object") {
      const c = obj.cipher as Record<string, unknown>;
      if (
        (c.name !== undefined && String(c.name).toLowerCase() !== "aes-256-gcm") ||
        (c.ivB64 !== undefined && c.ivB64 !== innerVault.ivB64)
      ) {
        throw new Error("Backup cipher metadata does not match encrypted vault.");
      }
    }
    return {
      backup: obj as unknown as SealNetEncryptedBackupV1,
      vault: innerVault,
    };
  }

  validateEncryptedVaultShape(obj);
  return {
    backup: null,
    vault: obj,
  };
}

export async function restoreFromEncryptedBackupJson(
  rawJson: string,
  password: string
): Promise<VerifiedBackupRestoreResult> {
  if (!password) {
    throw new Error("Enter the password for this encrypted backup.");
  }
  const { backup, vault } = parseEncryptedBackupDocument(rawJson);
  const plain = await decryptWalletSecret(vault, password);
  const derived =
    plain.kind === "mnemonic"
      ? deriveWalletFromMnemonic(
          plain.secret,
          plain.derivationPath ||
            vault.derivationPath ||
            DEFAULT_CONFIG.network.derivationPath
        )
      : deriveWalletFromWif(plain.secret);

  if (derived.address !== vault.address) {
    throw new Error(
      "Address fingerprint mismatch after wallet re-derivation."
    );
  }

  return {
    wallet: {
      address: derived.address,
      wif: derived.wif,
      kind: plain.kind,
      secret: plain.secret,
      derivationPath: derived.derivationPath,
    },
    vault,
    backup,
  };
}

export interface ExportEncryptedBackupOptions {
  password: string;
  expectedAddress?: string;
  customWriteAndReadBack?: (
    defaultName: string,
    payload: string
  ) => Promise<{ saved: boolean; path?: string; readBackJson?: string }>;
}

export async function exportEncryptedBackupToFile(
  vault: EncryptedVault,
  options: ExportEncryptedBackupOptions
): Promise<{
  saved: boolean;
  path?: string;
  verified: boolean;
  backupJson?: string;
}> {
  if (!options?.password) {
    throw new Error("Enter your wallet password to export and verify backup.");
  }
  const expectedAddr = options.expectedAddress || vault.address;
  const plain = await decryptWalletSecret(vault, options.password);
  if (plain.address !== expectedAddr) {
    throw new Error(
      "Active wallet address mismatch; cannot export unverified backup."
    );
  }

  // Always generate a fresh random salt & IV per export
  const freshVault = await encryptWalletSecret(
    plain,
    options.password,
    vault.iterations
  );
  const payload = buildEncryptedBackupPayload(freshVault);

  const shortAddr = freshVault.address.slice(0, 8);
  const dateStamp = new Date().toISOString().slice(0, 10);
  const defaultName = `sealnet-wallet-${shortAddr}-${dateStamp}.sealnet-backup.json`;

  if (options.customWriteAndReadBack) {
    const res = await options.customWriteAndReadBack(defaultName, payload);
    if (!res.saved) {
      return { saved: false, verified: false };
    }
    if (!res.readBackJson) {
      throw new Error(
        "Backup verification failed: written file could not be read back."
      );
    }
    const verifiedRestore = await restoreFromEncryptedBackupJson(
      res.readBackJson,
      options.password
    );
    if (verifiedRestore.wallet.address !== expectedAddr) {
      throw new Error(
        "Post-export verification failed: backup address does not match active wallet."
      );
    }
    return {
      saved: true,
      path: res.path,
      verified: true,
      backupJson: res.readBackJson,
    };
  }

  if (isTauri()) {
    const res = await invoke<{
      saved: boolean;
      path: string | null;
      readBackJson?: string | null;
    }>("export_encrypted_backup_file", {
      defaultName,
      backupJson: payload,
    });
    if (!res.saved) {
      return { saved: false, verified: false };
    }
    if (!res.readBackJson) {
      throw new Error(
        "Backup verification failed: saved file could not be read back from disk."
      );
    }
    const verifiedRestore = await restoreFromEncryptedBackupJson(
      res.readBackJson,
      options.password
    );
    if (verifiedRestore.wallet.address !== expectedAddr) {
      throw new Error(
        "Post-export verification failed: restored address does not match active wallet."
      );
    }
    return {
      saved: true,
      path: res.path ?? undefined,
      verified: true,
      backupJson: res.readBackJson,
    };
  }

  if (typeof document !== "undefined") {
    const verifiedInMemory = await restoreFromEncryptedBackupJson(
      payload,
      options.password
    );
    if (verifiedInMemory.wallet.address !== expectedAddr) {
      throw new Error("Backup verification failed before download.");
    }
    const blob = new Blob([payload], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = defaultName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    return { saved: true, path: defaultName, verified: true, backupJson: payload };
  }

  return { saved: false, verified: false };
}
