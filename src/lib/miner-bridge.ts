import { invoke, isTauri } from "@tauri-apps/api/core";
import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";
import type { IntensityPreset, SealNetAppConfig } from "./config";

export type GpuBrand = "NVIDIA" | "AMD";
export type MinerBackend = "rigel" | "teamredminer" | "bzminer";

export interface GpuDevice {
  id: string;
  index: number;
  brand: GpuBrand;
  model: string;
  vramGb: number;
  driverVersion: string;
  coreLoadPct: number;
  vramLoadPct: number;
  tempC: number;
  powerWatts: number;
  fanSpeedPct: number;
  defaultTdpWatts?: number | null;
  minPowerWatts?: number | null;
  maxPowerWatts?: number | null;
  currentPowerLimitWatts?: number | null;
}

export interface MinerDeviceTelemetry {
  index: number;
  hashrateMh: number;
  tempC: number;
  powerWatts: number;
}

export interface FriendlyMinerError {
  code: string;
  title: string;
  description: string;
  suggestion: string;
}

export interface MinerRuntimeStatus {
  running: boolean;
  pausedForGame: boolean;
  detectedGameProcess: string | null;
  backend: MinerBackend | null;
  hashrateMh: number;
  devices?: MinerDeviceTelemetry[];
  acceptedShares: number;
  rejectedShares: number;
  staleShares?: number;
  lastShareKind?: "accepted" | "rejected" | "stale" | null;
  uptimeSec: number;
  commandPreview: string;
  recentLogs: string[];
  binaryAvailable: boolean;
  isAdmin?: boolean;
  nvmlPermissionNeeded?: boolean;
  softwareDutyActive?: boolean;
  powerMode?: IntensityPreset;
  message?: string;
  friendlyError?: FriendlyMinerError | null;
}

export interface NvidiaGpuTarget {
  nvidiaIndex: number;
  defaultTdpWatts?: number | null;
}

export interface MinerLaunchCommand {
  backend: MinerBackend;
  displayName: string;
  binaryPath: string;
  args: string[];
  cliPreview: string;
  powerMode: IntensityPreset;
  defaultTdpWatts?: number;
  nvidiaGpuTargets?: NvidiaGpuTarget[];
  hardwarePowerLimitActive?: boolean;
}

export function filterDiscreteGpus(
  gpus: GpuDevice[],
  minVramGb = 3
): GpuDevice[] {
  return gpus.filter(
    (g) =>
      (g.brand === "NVIDIA" || g.brand === "AMD") &&
      Number.isFinite(g.vramGb) &&
      g.vramGb >= minVramGb
  );
}

export function selectOptimalMinerBackend(
  gpus: GpuDevice[],
  minVramGb = 3
): MinerBackend | null {
  const discrete = filterDiscreteGpus(gpus, minVramGb);
  if (discrete.length === 0) return null;

  const hasNvidia = discrete.some((g) => g.brand === "NVIDIA");
  const hasAmd = discrete.some((g) => g.brand === "AMD");

  if (hasNvidia && hasAmd) return "bzminer";
  if (hasNvidia) return "rigel";
  if (hasAmd) return "teamredminer";
  return null;
}

const BLOCKED_EXTRA_FLAG_NAMES = new Set([
  "-c",
  "--config",
  "-o",
  "--url",
  "-u",
  "--user",
  "-p",
  "--pass",
  "-w",
  "--worker",
  "--coin",
  "--api-bind",
  "--api_listen",
  "--api-port",
  "--api_port",
  "--http_address",
  "--http_host",
  "--http_listen",
  "--http_port",
  "--http_enabled",
  "--on-crash",
  "--script-on-crash",
  "--script_on_crash",
  "--watchdog-script",
  "--exec",
]);

const VALUE_TAKING_BLOCKED_SHORT_FLAGS = /^-[couwp]/i;

const STRATUM_URL_RE =
  /^(?:stratum\+tcp|stratum\+ssl|stratum\+tls|stratum2\+tcp|tcp|ssl):\/\/[A-Za-z0-9.\-:]+(?::\d{1,5})?(?:\/[^\s"'`$&|;<>]*)?$/i;

export function sanitizeStratumUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!STRATUM_URL_RE.test(trimmed)) {
    throw new Error("Invalid Stratum pool URL format.");
  }
  return trimmed;
}

export function sanitizeExtraCliFlags(extraFlags?: string): string[] {
  if (!extraFlags) return [];
  const rawTokens = extraFlags
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0);
  const safe: string[] = [];
  for (let i = 0; i < rawTokens.length; i++) {
    const token = rawTokens[i];
    if (/[\0\r\n;|&`$><"'\\]/.test(token)) {
      continue;
    }
    const eqIdx = token.indexOf("=");
    const flagName = (eqIdx >= 0 ? token.slice(0, eqIdx) : token).toLowerCase();
    if (
      BLOCKED_EXTRA_FLAG_NAMES.has(flagName) ||
      (eqIdx < 0 && VALUE_TAKING_BLOCKED_SHORT_FLAGS.test(flagName) && flagName.length > 2)
    ) {
      if (eqIdx < 0 && i + 1 < rawTokens.length && !rawTokens[i + 1].startsWith("-")) {
        i += 1;
      }
      continue;
    }
    if (token.includes("0.0.0.0")) {
      continue;
    }
    safe.push(token);
  }
  return safe;
}

export function computeGpuPowerTargetWatts(
  intensity: IntensityPreset,
  gpu?: Pick<GpuDevice, "defaultTdpWatts" | "minPowerWatts" | "maxPowerWatts"> | null
): number | undefined {
  if (intensity === "max") {
    return gpu?.defaultTdpWatts && gpu.defaultTdpWatts >= 60
      ? Math.round(gpu.defaultTdpWatts)
      : undefined;
  }
  const defaultTdp =
    gpu?.defaultTdpWatts && gpu.defaultTdpWatts >= 60 ? gpu.defaultTdpWatts : 125;
  const minWatts =
    gpu?.minPowerWatts && gpu.minPowerWatts >= 40
      ? gpu.minPowerWatts
      : Math.round(defaultTdp * 0.55);
  const maxWatts =
    gpu?.maxPowerWatts && gpu.maxPowerWatts >= defaultTdp
      ? gpu.maxPowerWatts
      : defaultTdp;
  const pct = intensity === "eco" ? 0.6 : 0.85;
  const raw = Math.round(defaultTdp * pct);
  return Math.max(Math.round(minWatts), Math.min(Math.round(maxWatts), raw));
}

export function buildMinerLaunchCommand(params: {
  backend: MinerBackend;
  walletAddress: string;
  workerName: string;
  stratumUrl: string;
  intensity: IntensityPreset;
  config: SealNetAppConfig;
  gpu?: GpuDevice | null;
  gpus?: GpuDevice[];
  selectedGpuIndices?: number[];
  isWindows?: boolean;
  extraFlags?: string;
}): MinerLaunchCommand {
  const {
    backend,
    walletAddress,
    workerName,
    stratumUrl,
    intensity,
    config,
    gpu,
    gpus,
    selectedGpuIndices,
    isWindows = true,
    extraFlags,
  } = params;

  const cleanWorker =
    workerName.trim().replace(/[^a-zA-Z0-9_-]/g, "") ||
    config.miner.defaultWorkerName;
  const safeStratumUrl = sanitizeStratumUrl(stratumUrl);
  const userWorker = `${walletAddress.trim()}.${cleanWorker}`;
  const customArgs = sanitizeExtraCliFlags(extraFlags);

  const allGpus = gpus && gpus.length > 0 ? gpus : gpu ? [gpu] : [];
  const selectedSet = new Set(selectedGpuIndices ?? []);
  const filteredActive =
    selectedSet.size > 0
      ? allGpus.filter((g) => selectedSet.has(g.index))
      : allGpus;
  const activeGpus = filteredActive.length > 0 ? filteredActive : allGpus;
  const primaryActive = activeGpus[0] ?? gpu ?? null;

  const defaultTdpWatts =
    primaryActive?.defaultTdpWatts && primaryActive.defaultTdpWatts >= 60
      ? primaryActive.defaultTdpWatts
      : undefined;

  const allNvidiaAll = allGpus.filter((g) => g.brand === "NVIDIA");
  const activeNvidiaAll = activeGpus.filter((g) => g.brand === "NVIDIA");
  const nvidiaGpuTargets: NvidiaGpuTarget[] = activeNvidiaAll.map((g) => {
    const relIdx = allNvidiaAll.findIndex((c) => c.index === g.index);
    return {
      nvidiaIndex: relIdx >= 0 ? relIdx : g.index,
      defaultTdpWatts:
        g.defaultTdpWatts && g.defaultTdpWatts >= 60 ? g.defaultTdpWatts : null,
    };
  });

  if (backend === "rigel") {
    const bin = isWindows
      ? config.miner.binaries.rigel.windows
      : config.miner.binaries.rigel.linux;
    const baseArgs = [
      "-a",
      "kawpow",
      "-o",
      safeStratumUrl,
      "-u",
      userWorker,
      "-p",
      "x",
    ];
    const targetGpus = activeNvidiaAll.length > 0 ? activeNvidiaAll : activeGpus;

    const deviceArgs =
      allNvidiaAll.length > 1 &&
      activeNvidiaAll.length > 0 &&
      activeNvidiaAll.length < allNvidiaAll.length
        ? [
            "-d",
            activeNvidiaAll
              .map((g) =>
                Math.max(
                  0,
                  allNvidiaAll.findIndex((candidate) => candidate.index === g.index)
                )
              )
              .join(","),
          ]
        : [];

    let plArgs: string[] = [];
    if (targetGpus.length > 1) {
      const perGpuWatts = targetGpus.map((g) =>
        computeGpuPowerTargetWatts(intensity, g)
      );
      if (perGpuWatts.some((w) => w !== undefined)) {
        plArgs = [
          "--pl",
          perGpuWatts.map((w) => (w !== undefined ? String(w) : "_")).join(","),
          "--multi-device-arg-mode",
          "match",
        ];
      }
    } else {
      const singleWatts = computeGpuPowerTargetWatts(intensity, primaryActive);
      if (singleWatts !== undefined) {
        plArgs = ["--pl", String(singleWatts)];
      }
    }

    // Eco (40% effort: ~60% TDP + 1150 MHz), Balanced (85% effort: 85% TDP + 1550 MHz), Max (stock TDP + unlocked core clock)
    const intensityArgs =
      intensity === "eco"
        ? [
            ...plArgs,
            "--lock-cclock",
            "1150",
            "--temp-limit",
            "tc[60-70]",
            "--dag-reset-mclock",
            "off",
            "--no-watchdog",
            "--no-tui",
            "--no-colour",
            "--stats-interval",
            "5",
          ]
        : intensity === "balanced"
          ? [
              ...plArgs,
              "--lock-cclock",
              "1550",
              "--temp-limit",
              "tc[65-78]",
              "--dag-reset-mclock",
              "off",
              "--no-watchdog",
              "--no-tui",
              "--no-colour",
              "--stats-interval",
              "5",
            ]
          : [
              ...plArgs,
              "--lock-cclock",
              "X",
              "--temp-limit",
              "tc[70-85]",
              "--dag-reset-mclock",
              "off",
              "--no-watchdog",
              "--no-tui",
              "--no-colour",
              "--stats-interval",
              "5",
            ];

    const apiArgs = [
      "--api-bind",
      `127.0.0.1:${config.miner.binaries.rigel.apiPort}`,
    ];
    return {
      backend,
      displayName: "Rigel (NVIDIA)",
      binaryPath: bin,
      args: [...baseArgs, ...deviceArgs, ...intensityArgs, ...apiArgs, ...customArgs],
      cliPreview: `rigel ${baseArgs.join(" ")}`,
      powerMode: intensity,
      defaultTdpWatts,
      nvidiaGpuTargets,
      hardwarePowerLimitActive: plArgs.length > 0,
    };
  }

  if (backend === "teamredminer") {
    const bin = isWindows
      ? config.miner.binaries.teamredminer.windows
      : config.miner.binaries.teamredminer.linux;
    const baseArgs = [
      "-a",
      "kawpow",
      "-o",
      safeStratumUrl,
      "-u",
      userWorker,
      "-p",
      "x",
    ];
    const allAmd = allGpus.filter((g) => g.brand === "AMD");
    const activeAmd = activeGpus.filter((g) => g.brand === "AMD");
    const deviceArgs =
      allAmd.length > 1 &&
      activeAmd.length > 0 &&
      activeAmd.length < allAmd.length
        ? [
            "-d",
            activeAmd
              .map((g) => Math.max(0, allAmd.findIndex((a) => a.index === g.index)))
              .join(","),
          ]
        : [];
    const intensityArgs =
      intensity === "eco"
        ? ["--prog_config=A384", "--kawpow_intensity=8", "--temp_limit=72"]
        : intensity === "balanced"
          ? ["--kawpow_intensity=13", "--temp_limit=80"]
          : ["--kawpow_intensity=15", "--temp_limit=86"];

    const apiArgs = [
      `--api_listen=127.0.0.1:${config.miner.binaries.teamredminer.apiPort}`,
    ];
    return {
      backend,
      displayName: "TeamRedMiner (AMD)",
      binaryPath: bin,
      args: [...baseArgs, ...deviceArgs, ...intensityArgs, ...apiArgs, ...customArgs],
      cliPreview: `teamredminer ${baseArgs.join(" ")}`,
      powerMode: intensity,
      defaultTdpWatts,
      nvidiaGpuTargets: [],
      hardwarePowerLimitActive: false,
    };
  }

  // Mixed NVIDIA + AMD -> BzMiner
  const bin = isWindows
    ? config.miner.binaries.bzminer.windows
    : config.miner.binaries.bzminer.linux;
  const baseArgs = ["-a", "kawpow", "-w", userWorker, "-p", safeStratumUrl];
  const deviceArgs =
    allGpus.length > 1 &&
    activeGpus.length > 0 &&
    activeGpus.length < allGpus.length
      ? ["--devices", activeGpus.map((g) => g.index).join(",")]
      : [];
  const bzTargetGpus =
    activeGpus.length > 0 ? activeGpus : primaryActive ? [primaryActive] : [];
  const bzEcoPls =
    bzTargetGpus.length > 0
      ? bzTargetGpus.map((g) =>
          String(computeGpuPowerTargetWatts("eco", g) ?? 75)
        )
      : ["75"];
  const bzBalancedPls =
    bzTargetGpus.length > 0
      ? bzTargetGpus.map((g) =>
          String(computeGpuPowerTargetWatts("balanced", g) ?? 106)
        )
      : ["106"];
  const intensityArgs =
    intensity === "eco"
      ? ["--oc_power_limit", ...bzEcoPls, "--intensity", "16", "--temp_stop", "73"]
      : intensity === "balanced"
        ? ["--oc_power_limit", ...bzBalancedPls, "--intensity", "27", "--temp_stop", "82"]
        : ["--intensity", "32", "--temp_stop", "88"];
  const apiArgs = [
    "--http_enabled",
    "1",
    "--http_address",
    "127.0.0.1",
    "--http_port",
    String(config.miner.binaries.bzminer.apiPort),
  ];

  return {
    backend: "bzminer",
    displayName: "BzMiner (NVIDIA + AMD)",
    binaryPath: bin,
    args: [...baseArgs, ...deviceArgs, ...intensityArgs, ...apiArgs, ...customArgs],
    cliPreview: `bzminer ${baseArgs.join(" ")}`,
    powerMode: intensity,
    defaultTdpWatts,
    nvidiaGpuTargets,
    hardwarePowerLimitActive:
      intensity === "eco" ||
      intensity === "balanced" ||
      nvidiaGpuTargets.some((g) => (g.defaultTdpWatts ?? 0) >= 60),
  };
}

export function translateFriendlyMinerError(
  rawMessage?: string,
  logs: string[] = []
): FriendlyMinerError | null {
  const combined = `${rawMessage || ""} ${logs.slice(-12).join(" ")}`.toLowerCase();
  if (!combined.trim()) return null;

  if (
    combined.includes("virus") ||
    combined.includes("potentially unwanted") ||
    combined.includes("os error 225") ||
    combined.includes("quarantine") ||
    combined.includes("defender") ||
    combined.includes("access is denied")
  ) {
    return {
      code: "defender_blocked",
      title: "Windows Security Blocked the Miner File",
      description:
        "Windows Defender quarantined or blocked the mining helper because GPU miners often trigger false positives.",
      suggestion:
        "Open Windows Security → Protection history, allow the SealNet miners folder, and click Start Mining again.",
    };
  }

  if (
    combined.includes("miner binary not found") ||
    combined.includes("os error 2")
  ) {
    return {
      code: "binary_missing",
      title: "Miner Helper File Missing",
      description:
        "The mining binary was not found in the SealNet miners/ folder (or was removed by antivirus).",
      suggestion:
        "Ensure Rigel, TeamRedMiner, or BzMiner is inside the SealNet miners/ folder and excluded in Windows Security.",
    };
  }

  if (
    combined.includes("cuda error") ||
    combined.includes("no cuda-capable device") ||
    combined.includes("no cuda device") ||
    combined.includes("cuda_error_out_of_memory") ||
    combined.includes("out of memory") ||
    combined.includes("driver version is insufficient") ||
    combined.includes("insufficient driver") ||
    combined.includes("opencl error") ||
    combined.includes("failed to initialize nvml") ||
    combined.includes("nvml error") ||
    combined.includes("no usable gpu") ||
    combined.includes("no supported devices")
  ) {
    return {
      code: "gpu_driver",
      title: "Graphics Driver Needs Attention",
      description:
        "Your graphics card driver could not allocate KAWPOW memory or needs a newer CUDA/OpenCL version.",
      suggestion:
        "Update your NVIDIA GeForce or AMD Adrenalin drivers, or switch GPU Mode to Eco while using other apps.",
    };
  }

  if (
    combined.includes("connection refused") ||
    combined.includes("connection failed") ||
    combined.includes("failed to connect") ||
    combined.includes("unable to connect") ||
    combined.includes("timed out") ||
    combined.includes("socket closed") ||
    combined.includes("socket error") ||
    combined.includes("authorizing failed") ||
    combined.includes("could not resolve")
  ) {
    return {
      code: "stratum_connection",
      title: "Cannot Reach Mining Pool Right Now",
      description:
        "Unable to maintain a connection to the SealNet mining pool right now.",
      suggestion:
        "Check your internet connection or verify the Stratum pool URL in Settings → Mining & Pool.",
    };
  }

  if (
    combined.includes("invalid value") ||
    combined.includes("miner exited with status")
  ) {
    return {
      code: "miner_config_error",
      title: "Miner Engine Stopped Unexpectedly",
      description:
        "The GPU mining engine exited before hashing started. Check the console output below for details.",
      suggestion:
        "Reset any custom CLI flags in Settings → Mining & Pool or click Retry Start Mining.",
    };
  }

  return null;
}

export async function detectSystemGpus(): Promise<{
  gpus: GpuDevice[];
  isNativeRuntime: boolean;
}> {
  if (isTauri()) {
    const gpus = await invoke<GpuDevice[]>("detect_gpus");
    return { gpus, isNativeRuntime: true };
  }
  return { gpus: [], isNativeRuntime: false };
}

export async function pollNativeTelemetry(): Promise<{
  gpus: GpuDevice[];
  miner: MinerRuntimeStatus | null;
}> {
  if (!isTauri()) {
    return { gpus: [], miner: null };
  }
  const [gpus, miner] = await Promise.all([
    invoke<GpuDevice[]>("poll_gpu_telemetry"),
    invoke<MinerRuntimeStatus>("get_miner_status"),
  ]);
  return { gpus, miner };
}

export interface EnsureMinerResult {
  ready: boolean;
  binaryPath: string;
  minersFolder: string;
  downloadedNow: boolean;
}

export async function ensureNativeMinerBinary(
  backend: MinerBackend,
  rawPath: string
): Promise<EnsureMinerResult | null> {
  if (!isTauri()) return null;
  return invoke<EnsureMinerResult>("ensure_miner_binary", {
    backend,
    rawPath,
  });
}

export async function getNativeMinersFolder(): Promise<string | null> {
  if (!isTauri()) return null;
  return invoke<string>("get_miners_folder").catch(() => null);
}

export async function startNativeMiner(params: {
  launch: MinerLaunchCommand;
  pauseWhileGaming: boolean;
  gamingProcesses: string[];
}): Promise<MinerRuntimeStatus> {
  if (!isTauri()) {
    throw new Error(
      "Native miner spawning requires the SealNet Desktop Tauri runtime."
    );
  }
  const ensured = await ensureNativeMinerBinary(
    params.launch.backend,
    params.launch.binaryPath
  );
  const resolvedPath = ensured?.binaryPath || params.launch.binaryPath;
  return invoke<MinerRuntimeStatus>("start_miner", {
    request: {
      backend: params.launch.backend,
      binaryPath: resolvedPath,
      args: params.launch.args,
      commandPreview: params.launch.cliPreview,
      pauseWhileGaming: params.pauseWhileGaming,
      gamingProcesses: params.gamingProcesses,
      powerMode: params.launch.powerMode,
      defaultTdpWatts: params.launch.defaultTdpWatts ?? null,
      nvidiaGpuTargets: params.launch.nvidiaGpuTargets ?? [],
      hardwarePowerLimitActive: Boolean(params.launch.hardwarePowerLimitActive),
    },
  });
}

export async function restartAsAdminForPowerControl(): Promise<void> {
  if (!isTauri()) return;
  await invoke("restart_as_admin");
}

export async function stopNativeMiner(): Promise<MinerRuntimeStatus> {
  if (!isTauri()) {
    return {
      running: false,
      pausedForGame: false,
      detectedGameProcess: null,
      backend: null,
      hashrateMh: 0,
      devices: [],
      acceptedShares: 0,
      rejectedShares: 0,
      staleShares: 0,
      lastShareKind: null,
      uptimeSec: 0,
      commandPreview: "",
      recentLogs: [],
      binaryAvailable: false,
    };
  }
  return invoke<MinerRuntimeStatus>("stop_miner");
}

export async function updateNativeGameGuard(params: {
  pauseWhileGaming: boolean;
  gamingProcesses: string[];
}): Promise<void> {
  if (!isTauri()) return;
  await invoke("set_game_guard", {
    pauseWhileGaming: params.pauseWhileGaming,
    gamingProcesses: params.gamingProcesses,
  }).catch(() => undefined);
}

export async function syncCloseBehavior(
  closeBehavior: "ask" | "tray" | "exit"
): Promise<void> {
  if (!isTauri()) return;
  await invoke("set_close_behavior", { closeBehavior }).catch(() => undefined);
}

export async function confirmHideToTray(): Promise<void> {
  if (!isTauri()) return;
  await invoke("confirm_hide_to_tray").catch(() => undefined);
}

export async function confirmFullExit(): Promise<void> {
  if (!isTauri()) return;
  await invoke("confirm_full_exit").catch(() => undefined);
}

export async function syncTrayLiveStatus(params: {
  isMining: boolean;
  isPaused: boolean;
  hashrateMh: number;
  balanceSlnt: number;
}): Promise<void> {
  if (!isTauri()) return;
  await invoke("update_tray_status", params).catch(() => undefined);
}

export async function notifyPoolPayout(
  title: string,
  body: string
): Promise<void> {
  if (isTauri()) {
    try {
      let granted = await isPermissionGranted();
      if (!granted) {
        const perm = await requestPermission();
        granted = perm === "granted";
      }
      if (granted) {
        sendNotification({ title, body });
      }
    } catch {
      // Ignore notification permission failure
    }
    return;
  }

  if (
    typeof window !== "undefined" &&
    "Notification" in window &&
    Notification.permission === "granted"
  ) {
    new Notification(title, { body });
  }
}
