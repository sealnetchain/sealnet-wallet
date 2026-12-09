import defaultConfig from "../../config.json";

export type IntensityPreset = "eco" | "balanced" | "max";
export type CloseBehavior = "ask" | "tray" | "exit";

export interface SealNetAppConfig {
  appName: string;
  version: string;
  network: {
    name: string;
    ticker: string;
    secondaryAsset: string;
    addressPrefix: string;
    pubKeyHash: number;
    scriptHash: number;
    wif: number;
    bip44CoinType: number;
    derivationPath: string;
    satoshisPerCoin: number;
    defaultFeeRateSatPerByte: number;
    dustThresholdSat: number;
  };
  endpoints: {
    explorerBaseUrl: string;
    addressInfoPath: string;
    addressTxHistoryPath: string;
    txDetailPath: string;
    txBroadcastPath: string;
    poolBaseUrl: string;
    poolStatsPath: string;
    poolMinerPath: string;
    stratumUrl: string;
  };
  miner: {
    defaultWorkerName: string;
    minDiscreteVramGb: number;
    telemetryPollIntervalMs: number;
    poolPollIntervalMs: number;
    payoutThresholdSlnt?: number;
    defaultIntensity: IntensityPreset;
    defaultPauseWhileGaming: boolean;
    binaries: {
      rigel: { windows: string; linux: string; apiPort: number };
      teamredminer: { windows: string; linux: string; apiPort: number };
      bzminer: { windows: string; linux: string; apiPort: number };
    };
    gamingProcesses: string[];
  };
}

export interface UserPreferences {
  gpuMode: IntensityPreset;
  workerName: string;
  extraCliFlags: string;
  pauseWhileGaming: boolean;
  minimizeToTray: boolean;
  closeBehavior: CloseBehavior;
  launchOnStartup: boolean;
  payoutNotifications: boolean;
  scheduleEnabled: boolean;
  scheduleStart: string;
  scheduleEnd: string;
  showRawLogs: boolean;
  selectedGpuIndices: number[];
}

const STORAGE_KEY = "sealnet.desktop.endpointOverrides.v1";
const PREFS_KEY = "sealnet.desktop.userPreferences.v1";

export const DEFAULT_CONFIG: SealNetAppConfig = defaultConfig as SealNetAppConfig;

export const DEFAULT_PREFERENCES: UserPreferences = {
  gpuMode: DEFAULT_CONFIG.miner.defaultIntensity,
  workerName: DEFAULT_CONFIG.miner.defaultWorkerName,
  extraCliFlags: "",
  pauseWhileGaming: DEFAULT_CONFIG.miner.defaultPauseWhileGaming,
  minimizeToTray: true,
  closeBehavior: "ask",
  launchOnStartup: false,
  payoutNotifications: true,
  scheduleEnabled: false,
  scheduleStart: "23:00",
  scheduleEnd: "07:00",
  showRawLogs: false,
  selectedGpuIndices: [],
};

export interface EndpointOverrides {
  explorerBaseUrl?: string;
  poolBaseUrl?: string;
  stratumUrl?: string;
}

const BROKEN_PROXY_STRATUM_RE = /^stratum\+tcp:\/\/pool\.sealnetchain\.tech(?::3333)?$|^pool\.sealnetchain\.tech(?::3333)?$/i;

export function migrateStratumUrl(rawUrl?: string): string | undefined {
  if (!rawUrl) return undefined;
  const trimmed = rawUrl.trim();
  if (!trimmed) return undefined;
  if (BROKEN_PROXY_STRATUM_RE.test(trimmed)) {
    return DEFAULT_CONFIG.endpoints.stratumUrl;
  }
  return trimmed;
}

function sanitizeHttpEndpointOverride(rawUrl?: string): string | undefined {
  if (!rawUrl) return undefined;
  const trimmed = rawUrl.trim().replace(/\/+$/, "");
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    const isLoopback =
      parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost";
    if (parsed.protocol === "https:" || (parsed.protocol === "http:" && isLoopback)) {
      return trimmed;
    }
  } catch {
    // Reject invalid override
  }
  return undefined;
}

export function loadConfig(): SealNetAppConfig {
  try {
    const raw =
      typeof window !== "undefined"
        ? window.localStorage.getItem(STORAGE_KEY)
        : null;
    if (!raw) return DEFAULT_CONFIG;
    const parsed = JSON.parse(raw) as EndpointOverrides;
    const migratedStratum = migrateStratumUrl(parsed.stratumUrl);
    if (
      migratedStratum &&
      parsed.stratumUrl &&
      migratedStratum !== parsed.stratumUrl.trim() &&
      typeof window !== "undefined"
    ) {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ ...parsed, stratumUrl: migratedStratum })
      );
    }
    const safeExplorer = sanitizeHttpEndpointOverride(parsed.explorerBaseUrl);
    const safePool = sanitizeHttpEndpointOverride(parsed.poolBaseUrl);
    return {
      ...DEFAULT_CONFIG,
      endpoints: {
        ...DEFAULT_CONFIG.endpoints,
        ...(safeExplorer ? { explorerBaseUrl: safeExplorer } : {}),
        ...(safePool ? { poolBaseUrl: safePool } : {}),
        ...(migratedStratum ? { stratumUrl: migratedStratum } : {}),
      },
    };
  } catch {
    return DEFAULT_CONFIG;
  }
}

export function saveEndpointOverrides(
  overrides: EndpointOverrides
): SealNetAppConfig {
  if (typeof window !== "undefined") {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(overrides));
  }
  return loadConfig();
}

export function resetEndpointOverrides(): SealNetAppConfig {
  if (typeof window !== "undefined") {
    window.localStorage.removeItem(STORAGE_KEY);
  }
  return DEFAULT_CONFIG;
}

export function loadPreferences(): UserPreferences {
  try {
    const raw =
      typeof window !== "undefined"
        ? window.localStorage.getItem(PREFS_KEY)
        : null;
    if (!raw) return DEFAULT_PREFERENCES;
    const parsed = JSON.parse(raw) as Partial<UserPreferences>;
    return {
      ...DEFAULT_PREFERENCES,
      ...parsed,
    };
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

export function savePreferences(
  next: Partial<UserPreferences>
): UserPreferences {
  const merged = {
    ...loadPreferences(),
    ...next,
  };
  if (typeof window !== "undefined") {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(merged));
  }
  return merged;
}
