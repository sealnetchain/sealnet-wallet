import { getVersion } from "@tauri-apps/api/app";
import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import appConfig from "../config.json";
import "./splash.css";

interface SplashStatusPayload {
  text?: string;
  progress?: number;
}

document.addEventListener(
  "contextmenu",
  (event) => {
    event.preventDefault();
  },
  { capture: true }
);

const versionEl = document.getElementById("splash-version");
const statusEl = document.getElementById("splash-status");
const progressEl = document.getElementById("splash-progress");

if (versionEl) {
  versionEl.textContent = `v${appConfig.version}`;
  if (isTauri()) {
    void getVersion()
      .then((ver) => {
        if (ver && versionEl) {
          versionEl.textContent = `v${ver}`;
        }
      })
      .catch(() => undefined);
  }
}

function applyState(text?: string, progress?: number): void {
  if (statusEl && typeof text === "string" && text.trim()) {
    statusEl.textContent = text;
  }
  if (progressEl && typeof progress === "number" && Number.isFinite(progress)) {
    const clamped = Math.max(12, Math.min(100, progress));
    progressEl.style.width = `${clamped}%`;
  }
}

let receivedLiveEvent = false;

window.setTimeout(() => {
  if (!receivedLiveEvent) {
    applyState("Detecting GPU & miner engines...", 66);
  }
}, 420);

window.setTimeout(() => {
  if (!receivedLiveEvent) {
    applyState("Syncing SealNet chain tip...", 92);
  }
}, 860);

listen<SplashStatusPayload>("sealnet://splash-status", (event) => {
  receivedLiveEvent = true;
  applyState(event.payload?.text, event.payload?.progress);
}).catch(() => undefined);
