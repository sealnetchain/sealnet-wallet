import { getVersion } from "@tauri-apps/api/app";
import { isTauri } from "@tauri-apps/api/core";
import { relaunch } from "@tauri-apps/plugin-process";
import {
  check,
  type DownloadEvent,
  type Update,
} from "@tauri-apps/plugin-updater";
import { DEFAULT_CONFIG } from "./config";
import { stopNativeMiner } from "./miner-bridge";

export type AppUpdate = Update;

export async function getAppVersion(): Promise<string> {
  if (!isTauri()) {
    return DEFAULT_CONFIG.version;
  }
  try {
    return await getVersion();
  } catch {
    return DEFAULT_CONFIG.version;
  }
}

export async function checkForAppUpdate(): Promise<Update | null> {
  if (!isTauri()) {
    return null;
  }
  return check();
}

export async function closePendingUpdate(
  update: Update | null | undefined
): Promise<void> {
  if (!update) return;
  try {
    await update.close();
  } catch {
    // Ignore resource close errors
  }
}

export async function installAppUpdate(
  update: Update,
  onProgress?: (percent: number | null) => void
): Promise<void> {
  let contentLength = 0;
  let downloadedBytes = 0;

  // Download and verify the signed update package BEFORE stopping any active miner,
  // so offline or failed downloads never interrupt ongoing mining.
  await update.download((event: DownloadEvent) => {
    if (event.event === "Started") {
      contentLength = event.data.contentLength ?? 0;
      downloadedBytes = 0;
      onProgress?.(contentLength > 0 ? 0 : null);
    } else if (event.event === "Progress") {
      downloadedBytes += event.data.chunkLength;
      if (contentLength > 0) {
        const pct = Math.min(
          100,
          Math.round((downloadedBytes / contentLength) * 100)
        );
        onProgress?.(pct);
      } else {
        onProgress?.(null);
      }
    } else if (event.event === "Finished") {
      onProgress?.(100);
    }
  });

  // Critical Windows safeguard: stop any running miner sidecar right before install
  // so rigel.exe / teamredminer.exe / bzminer.exe never locks files during NSIS update.
  await stopNativeMiner().catch(() => undefined);
  await update.install();
  await relaunch().catch(() => undefined);
}
