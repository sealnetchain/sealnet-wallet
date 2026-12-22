import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { AtmosphericCanvas } from "./components/AtmosphericCanvas";
import { CloseConfirmModal } from "./components/CloseConfirmModal";
import { ControlDock } from "./components/ControlDock";
import { FirstRunWelcomeModal } from "./components/FirstRunWelcomeModal";
import { IconRail, type NavView } from "./components/IconRail";
import { SettingsDrawer } from "./components/SettingsDrawer";
import { ShareSealNetModal } from "./components/ShareSealNetModal";
import { UpdateModal } from "./components/UpdateModal";
import { WalletLockOverlay } from "./components/WalletLockOverlay";
import { WalletTab, type ActiveWalletSession } from "./components/WalletTab";
import {
  checkForAppUpdate,
  closePendingUpdate,
  getAppVersion,
  installAppUpdate,
  type AppUpdate,
} from "./lib/updater";
import {
  loadConfig,
  loadPreferences,
  savePreferences,
  type IntensityPreset,
  type SealNetAppConfig,
  type UserPreferences,
} from "./lib/config";
import {
  decryptWalletSecret,
  readEncryptedVault,
  tryKeychainPassword,
  type EncryptedVault,
} from "./lib/crypto-vault";
import {
  countUncachedWalletTxIds,
  fetchFastWebsiteNetworkOverview,
  fetchLiveNetworkOverview,
  fetchPoolTrackerState,
  fetchSharedNetworkSnapshots,
  fetchWalletAddressSnapshot,
  hydrateWalletTransactions,
  mergeWalletExplorerState,
  readPersistedWalletTransactions,
  retainTransactionsWithSent,
  type LiveNetworkOverview,
  type PoolTrackerState,
  type TxHydrationProgress,
  type WalletAddressSnapshot,
  type WalletExplorerState,
} from "./lib/explorer-api";
import {
  buildMinerLaunchCommand,
  confirmFullExit,
  confirmHideToTray,
  detectSystemGpus,
  filterDiscreteGpus,
  getNativeMinersFolder,
  notifyPoolPayout,
  pollNativeTelemetry,
  restartAsAdminForPowerControl,
  selectOptimalMinerBackend,
  startNativeMiner,
  stopNativeMiner,
  syncCloseBehavior,
  syncTrayLiveStatus,
  translateFriendlyMinerError,
  updateNativeGameGuard,
  type FriendlyMinerError,
  type GpuDevice,
  type MinerRuntimeStatus,
} from "./lib/miner-bridge";
import { isWithinMiningSchedule } from "./lib/schedule";
import {
  deriveWalletFromMnemonic,
  deriveWalletFromWif,
  isValidSealNetAddress,
} from "./lib/sealnet-network";

const GUIDE_DISMISSED_KEY = "sealnet.desktop.quickGuideDismissed.v1";

const PREVIEW_SAMPLE_GPUS: GpuDevice[] = [
  {
    id: "preview-nvidia-0",
    index: 0,
    brand: "NVIDIA",
    model: "NVIDIA GeForce RTX 3070 (Preview)",
    vramGb: 8.0,
    driverVersion: "566.14",
    coreLoadPct: 12,
    vramLoadPct: 14,
    tempC: 41,
    powerWatts: 22,
    fanSpeedPct: 30,
  },
];

export function App() {
  const [activeView, setActiveView] = useState<NavView>("dashboard");
  const [transferFocus, setTransferFocus] = useState<
    "all" | "send" | "receive" | "activity" | "backup"
  >("all");
  const [restoreJsonRequestNonce, setRestoreJsonRequestNonce] = useState(0);
  const [exportBackupRequestNonce, setExportBackupRequestNonce] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const [config, setConfig] = useState<SealNetAppConfig>(() => loadConfig());
  const [preferences, setPreferences] = useState<UserPreferences>(() =>
    loadPreferences()
  );

  const [storedVault, setStoredVault] = useState<EncryptedVault | null>(null);
  const [vaultLoaded, setVaultLoaded] = useState(false);
  const [vaultCheckComplete, setVaultCheckComplete] = useState(false);
  const [activeWallet, setActiveWallet] = useState<ActiveWalletSession | null>(
    null
  );
  const [explorerState, setExplorerState] =
    useState<WalletExplorerState | null>(null);
  const [explorerSyncError, setExplorerSyncError] = useState<string | null>(
    null
  );
  const [hydratingExplorer, setHydratingExplorer] = useState(false);
  const [txHydrationProgress, setTxHydrationProgress] =
    useState<TxHydrationProgress | null>(null);
  const [networkOverview, setNetworkOverview] =
    useState<LiveNetworkOverview | null>(null);
  const [poolState, setPoolState] = useState<PoolTrackerState | null>(null);
  const [poolReachable, setPoolReachable] = useState(true);
  const [explorerReachable, setExplorerReachable] = useState(true);

  const [isNativeRuntime, setIsNativeRuntime] = useState(() => isTauri());
  const [rawGpus, setRawGpus] = useState<GpuDevice[]>([]);
  const [minerStatus, setMinerStatus] = useState<MinerRuntimeStatus>({
    running: false,
    pausedForGame: false,
    detectedGameProcess: null,
    backend: null,
    hashrateMh: 0,
    acceptedShares: 0,
    rejectedShares: 0,
    uptimeSec: 0,
    commandPreview: "",
    recentLogs: [],
    binaryAvailable: true,
  });

  const [switchingProfile, setSwitchingProfile] = useState(false);
  const [settingUpMiner, setSettingUpMiner] = useState<string | null>(null);
  const [minersFolder, setMinersFolder] = useState<string | null>(null);
  const [quickPauseUntil, setQuickPauseUntil] = useState<number | null>(null);
  const [quickPauseRemainingMs, setQuickPauseRemainingMs] = useState(0);
  const [previewHashing, setPreviewHashing] = useState(false);
  const [actionFriendlyError, setActionFriendlyError] =
    useState<FriendlyMinerError | null>(null);
  const [rawLogsOpen, setRawLogsOpen] = useState<boolean>(
    () => preferences.showRawLogs
  );
  const [closeModalOpen, setCloseModalOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const [appVersion, setAppVersion] = useState<string>(config.version);
  const [consecutiveSyncFailures, setConsecutiveSyncFailures] = useState(0);
  const [pendingUpdate, setPendingUpdate] = useState<AppUpdate | null>(null);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateCheckNotice, setUpdateCheckNotice] = useState<string | null>(
    null
  );
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [updateProgressPct, setUpdateProgressPct] = useState<number | null>(
    null
  );
  const [updateError, setUpdateError] = useState<string | null>(null);
  const pendingUpdateRef = useRef<AppUpdate | null>(null);
  pendingUpdateRef.current = pendingUpdate;

  const [gpuReady, setGpuReady] = useState(false);
  const [chainReady, setChainReady] = useState(false);
  const splashStartRef = useRef(Date.now());
  const splashCompletedRef = useRef(false);
  const scheduleStartedRef = useRef(false);
  const manualOverrideDuringWindowRef = useRef(false);
  const minerStatusRef = useRef(minerStatus);
  minerStatusRef.current = minerStatus;
  const lastConfirmedPaidRef = useRef<number | null>(null);
  const latestHashrateRef = useRef(0);
  const lastValidDailySlntRef = useRef(0);
  latestHashrateRef.current = minerStatus.hashrateMh;
  const networkOverviewRef = useRef<LiveNetworkOverview | null>(networkOverview);
  networkOverviewRef.current = networkOverview;
  const explorerStateRef = useRef<WalletExplorerState | null>(explorerState);
  explorerStateRef.current = explorerState;
  const isMountedRef = useRef(true);
  const txHydrationInFlightRef = useRef(false);
  const telemetryInFlightRef = useRef(false);
  const txHydrationSeqRef = useRef(0);
  const pendingHydrationSnapshotRef = useRef<WalletAddressSnapshot | null>(
    null
  );
  const [walletManuallyLocked, setWalletManuallyLocked] = useState(false);

  const [welcomeDismissed, setWelcomeDismissed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(GUIDE_DISMISSED_KEY) === "1";
    } catch {
      return false;
    }
  });

  function showToast(msg: string) {
    setToastMsg(msg);
    window.setTimeout(() => {
      setToastMsg((cur) => (cur === msg ? null : cur));
    }, 3600);
  }

  // Load vault & attempt OS keychain auto-unlock at boot
  useEffect(() => {
    let active = true;
    (async () => {
      if (isTauri()) {
        void emit("sealnet://splash-status", {
          text: "Loading non-custodial wallet...",
          progress: 35,
        }).catch(() => undefined);
      }
      try {
        const vault = await readEncryptedVault();
        if (!active) return;
        setStoredVault(vault);
        if (vault) {
          const keychainSecret = await tryKeychainPassword(vault.address);
          if (keychainSecret && active) {
            try {
              const plain = await decryptWalletSecret(vault, keychainSecret);
              const derived =
                plain.kind === "mnemonic"
                  ? deriveWalletFromMnemonic(plain.secret, plain.derivationPath)
                  : deriveWalletFromWif(plain.secret);
              setActiveWallet({
                address: derived.address,
                wif: derived.wif,
                kind: plain.kind,
                secret: plain.secret,
                derivationPath: derived.derivationPath,
              });
            } catch {
              // Require manual unlock
            }
          }
        }
      } finally {
        if (active) {
          setVaultLoaded(true);
          setVaultCheckComplete(true);
        }
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  // Detect discrete GPUs on startup
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        if (isTauri()) {
          void emit("sealnet://splash-status", {
            text: "Detecting GPU & miner engines...",
            progress: 68,
          }).catch(() => undefined);
        }
        const res = await detectSystemGpus();
        if (!active) return;
        setIsNativeRuntime(res.isNativeRuntime);
        if (res.isNativeRuntime) {
          setRawGpus(res.gpus);
          const folder = await getNativeMinersFolder();
          if (active) setMinersFolder(folder);
        } else {
          setRawGpus(PREVIEW_SAMPLE_GPUS);
        }
      } finally {
        if (active) setGpuReady(true);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  // Load app version & run silent update check 5s after startup
  useEffect(() => {
    let active = true;
    void getAppVersion().then((ver) => {
      if (active) setAppVersion(ver);
    });

    if (!isTauri()) {
      return () => {
        active = false;
      };
    }

    const timer = window.setTimeout(async () => {
      try {
        const found = await checkForAppUpdate();
        if (!active) {
          await closePendingUpdate(found);
          return;
        }
        if (found) {
          if (
            pendingUpdateRef.current &&
            pendingUpdateRef.current !== found
          ) {
            await closePendingUpdate(pendingUpdateRef.current);
          }
          setPendingUpdate(found);
          setUpdateModalOpen(true);
        }
      } catch {
        // Silent background check: ignore offline or missing manifest errors
      }
    }, 5000);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, []);

  // Release any un-installed Update resource on unmount
  useEffect(() => {
    return () => {
      void closePendingUpdate(pendingUpdateRef.current);
    };
  }, []);

  // Sync Windows close-button behavior preference ("ask" | "tray" | "exit")
  useEffect(() => {
    void syncCloseBehavior(preferences.closeBehavior ?? "ask");
  }, [preferences.closeBehavior]);

  // Sync Game Guard toggle to Rust backend
  useEffect(() => {
    void updateNativeGameGuard({
      pauseWhileGaming: preferences.pauseWhileGaming,
      gamingProcesses: config.miner.gamingProcesses,
    });
  }, [preferences.pauseWhileGaming, config.miner.gamingProcesses]);

  // 2-second GPU + Miner Telemetry Poll
  useEffect(() => {
    const id = window.setInterval(async () => {
      if (isNativeRuntime) {
        if (telemetryInFlightRef.current) return;
        telemetryInFlightRef.current = true;
        try {
          const { gpus, miner } = await pollNativeTelemetry();
          setRawGpus(gpus);
          if (miner) {
            setMinerStatus(miner);
            if (miner.running && (miner.hashrateMh > 0 || miner.acceptedShares > 0)) {
              setActionFriendlyError(null);
            }
          }
        } catch {
          // Ignore transient poll error
        } finally {
          telemetryInFlightRef.current = false;
        }
      } else {
        const speedMultiplier =
          preferences.gpuMode === "eco"
            ? 0.3
            : preferences.gpuMode === "max"
              ? 1.0
              : 0.6;
        setRawGpus((prev) =>
          (prev.length ? prev : PREVIEW_SAMPLE_GPUS).map((g) => ({
            ...g,
            coreLoadPct: previewHashing
              ? Math.round(96 * speedMultiplier)
              : 4,
            vramLoadPct: previewHashing ? 76 : 12,
            tempC: previewHashing
              ? Math.round(62 * speedMultiplier + 8)
              : 40,
            powerWatts: previewHashing
              ? Math.round(145 * speedMultiplier)
              : 20,
            fanSpeedPct: previewHashing
              ? Math.round(58 * speedMultiplier)
              : 30,
          }))
        );
        if (previewHashing) {
          setMinerStatus((prev) => ({
            ...prev,
            running: true,
            hashrateMh: Number(
              ((29.5 * speedMultiplier) + Math.random() * 0.6).toFixed(2)
            ),
            acceptedShares: prev.acceptedShares + (Math.random() > 0.78 ? 1 : 0),
            uptimeSec: prev.uptimeSec + 2,
          }));
        }
      }
    }, config.miner.telemetryPollIntervalMs);

    return () => window.clearInterval(id);
  }, [
    isNativeRuntime,
    previewHashing,
    preferences.gpuMode,
    config.miner.telemetryPollIntervalMs,
  ]);

  const discreteGpus = useMemo(
    () => filterDiscreteGpus(rawGpus, config.miner.minDiscreteVramGb),
    [rawGpus, config.miner.minDiscreteVramGb]
  );

  const activeGpus = useMemo(() => {
    const sel = new Set(preferences.selectedGpuIndices ?? []);
    if (sel.size === 0) return discreteGpus;
    const filtered = discreteGpus.filter((g) => sel.has(g.index));
    return filtered.length > 0 ? filtered : discreteGpus;
  }, [discreteGpus, preferences.selectedGpuIndices]);

  const primaryGpu = activeGpus[0] ?? discreteGpus[0] ?? null;

  const activeGpuNames = useMemo(
    () => activeGpus.map((g) => g.model),
    [activeGpus]
  );

  const selectedBackend = useMemo(
    () => selectOptimalMinerBackend(activeGpus, config.miner.minDiscreteVramGb),
    [activeGpus, config.miner.minDiscreteVramGb]
  );

  const payoutAddress = activeWallet?.address || storedVault?.address || "";

  const startMiningWithMode = useCallback(
    async (modeOverride?: IntensityPreset, selectedIndicesOverride?: number[]) => {
      setActionFriendlyError(null);
      if (!isValidSealNetAddress(payoutAddress)) {
        setTransferFocus("all");
        setActiveView("transfer");
        showToast("Create or unlock your wallet first so payouts go to your S... address.");
        return;
      }

      const indicesToUse =
        selectedIndicesOverride ?? preferences.selectedGpuIndices;
      const selSet = new Set(indicesToUse ?? []);
      const filteredForLaunch =
        selSet.size > 0
          ? discreteGpus.filter((g) => selSet.has(g.index))
          : discreteGpus;
      const targetGpus =
        filteredForLaunch.length > 0 ? filteredForLaunch : discreteGpus;
      const targetPrimaryGpu = targetGpus[0] ?? primaryGpu;

      const modeToUse = modeOverride ?? preferences.gpuMode;
      const backend =
        selectOptimalMinerBackend(targetGpus, config.miner.minDiscreteVramGb) ??
        selectedBackend ??
        "rigel";
      const launch = buildMinerLaunchCommand({
        backend,
        walletAddress: payoutAddress,
        workerName: preferences.workerName,
        stratumUrl: config.endpoints.stratumUrl,
        intensity: modeToUse,
        config,
        gpu: targetPrimaryGpu,
        gpus: discreteGpus,
        selectedGpuIndices: indicesToUse,
        extraFlags: preferences.extraCliFlags,
        isWindows:
          typeof navigator !== "undefined"
            ? !navigator.userAgent.toLowerCase().includes("linux")
            : true,
      });

      setQuickPauseUntil(null);
      setQuickPauseRemainingMs(0);
      manualOverrideDuringWindowRef.current = false;

      if (isNativeRuntime) {
        if (!selectedBackend) {
          setActionFriendlyError({
            code: "no_gpu",
            title: "No Dedicated GPU Detected",
            description:
              "SealNet Desktop requires a dedicated NVIDIA or AMD graphics card with at least 3 GB memory.",
            suggestion:
              "Verify your GPU drivers are installed, or connect your NVIDIA/AMD card.",
          });
          return;
        }
        try {
          setSettingUpMiner(`Preparing ${launch.displayName} GPU engine...`);
          const started = await startNativeMiner({
            launch,
            pauseWhileGaming: preferences.pauseWhileGaming,
            gamingProcesses: config.miner.gamingProcesses,
          });
          setMinerStatus(started);
        } catch (err) {
          const raw = err instanceof Error ? err.message : String(err);
          setActionFriendlyError(
            translateFriendlyMinerError(raw, minerStatus.recentLogs) ?? {
              code: "launch_failed",
              title: "Could Not Start Miner",
              description: raw,
              suggestion:
                "Check Advanced / Raw Miner Console or Settings → Mining & Pool.",
            }
          );
        } finally {
          setSettingUpMiner(null);
        }
        return;
      }

      // Preview mode outside Tauri
      setPreviewHashing(true);
      setMinerStatus({
        running: true,
        pausedForGame: false,
        detectedGameProcess: null,
        backend,
        hashrateMh: 26.8,
        acceptedShares: 1,
        rejectedShares: 0,
        uptimeSec: 2,
        commandPreview: launch.cliPreview,
        recentLogs: [
          `[Preview] Launching ${launch.displayName} (${modeToUse.toUpperCase()} mode)...`,
          `[Preview] Connected to ${config.endpoints.stratumUrl}`,
          `[Preview] Payout address: ${payoutAddress}.${preferences.workerName}`,
        ],
        binaryAvailable: true,
      });
    },
    [
      payoutAddress,
      preferences.gpuMode,
      preferences.workerName,
      preferences.extraCliFlags,
      preferences.pauseWhileGaming,
      preferences.selectedGpuIndices,
      discreteGpus,
      selectedBackend,
      primaryGpu,
      config,
      isNativeRuntime,
      minerStatus.recentLogs,
    ]
  );

  const stopMiningCleanly = useCallback(async () => {
    setPreviewHashing(false);
    if (isNativeRuntime) {
      const stopped = await stopNativeMiner();
      setMinerStatus(stopped);
    } else {
      setMinerStatus((prev) => ({
        ...prev,
        running: false,
        pausedForGame: false,
        hashrateMh: 0,
      }));
    }
  }, [isNativeRuntime]);

  const handleStartOrStop = useCallback(async () => {
    if (quickPauseRemainingMs > 0) {
      manualOverrideDuringWindowRef.current = false;
      await startMiningWithMode();
      return;
    }
    if (minerStatus.running || minerStatus.pausedForGame) {
      scheduleStartedRef.current = false;
      const inScheduledWindow =
        preferences.scheduleEnabled &&
        isWithinMiningSchedule(
          new Date(),
          preferences.scheduleStart,
          preferences.scheduleEnd
        );
      manualOverrideDuringWindowRef.current = inScheduledWindow;
      await stopMiningCleanly();
    } else {
      scheduleStartedRef.current = false;
      manualOverrideDuringWindowRef.current = false;
      await startMiningWithMode();
    }
  }, [
    quickPauseRemainingMs,
    minerStatus.running,
    minerStatus.pausedForGame,
    preferences.scheduleEnabled,
    preferences.scheduleStart,
    preferences.scheduleEnd,
    startMiningWithMode,
    stopMiningCleanly,
  ]);

  // Listen to Windows System Tray, miner download progress, and close requests
  useEffect(() => {
    if (!isTauri()) return;
    let unlistenTray: (() => void) | undefined;
    let unlistenProgress: (() => void) | undefined;
    let unlistenClose: (() => void) | undefined;
    listen("sealnet://tray-toggle-mining", () => {
      void handleStartOrStop();
    }).then((fn) => {
      unlistenTray = fn;
    });
    listen<string>("sealnet://miner-setup-progress", (evt) => {
      setSettingUpMiner(evt.payload);
    }).then((fn) => {
      unlistenProgress = fn;
    });
    listen("sealnet://close-requested", () => {
      setCloseModalOpen(true);
    }).then((fn) => {
      unlistenClose = fn;
    });
    return () => {
      unlistenTray?.();
      unlistenProgress?.();
      unlistenClose?.();
    };
  }, [handleStartOrStop]);

  async function handleConfirmHideToTray(rememberChoice: boolean) {
    setCloseModalOpen(false);
    if (rememberChoice) {
      const updated = savePreferences({
        closeBehavior: "tray",
        minimizeToTray: true,
      });
      setPreferences(updated);
      await syncCloseBehavior("tray");
    }
    await confirmHideToTray();
  }

  async function handleConfirmFullExit(rememberChoice: boolean) {
    setCloseModalOpen(false);
    if (rememberChoice) {
      const updated = savePreferences({
        closeBehavior: "exit",
        minimizeToTray: false,
      });
      setPreferences(updated);
      await syncCloseBehavior("exit");
    }
    await confirmFullExit();
  }

  async function handleCheckForUpdates() {
    if (!isNativeRuntime) {
      setUpdateCheckNotice(
        `Preview mode (v${appVersion}) — native updater runs in desktop build.`
      );
      return;
    }
    setCheckingUpdate(true);
    setUpdateCheckNotice(null);
    setUpdateError(null);
    try {
      const found = await checkForAppUpdate();
      if (found) {
        if (
          pendingUpdateRef.current &&
          pendingUpdateRef.current !== found
        ) {
          await closePendingUpdate(pendingUpdateRef.current);
        }
        setPendingUpdate(found);
        setUpdateCheckNotice(`Update v${found.version} is available!`);
        setSettingsOpen(false);
        setUpdateModalOpen(true);
      } else {
        setUpdateCheckNotice(`You're on the latest version (v${appVersion}).`);
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Could not reach update server.";
      setUpdateCheckNotice(`Update check failed: ${msg}`);
    } finally {
      setCheckingUpdate(false);
    }
  }

  async function handleInstallUpdate() {
    if (!pendingUpdate) return;
    setInstallingUpdate(true);
    setUpdateError(null);
    setUpdateProgressPct(0);
    setPreviewHashing(false);
    try {
      await installAppUpdate(pendingUpdate, (pct) => {
        setUpdateProgressPct(pct);
      });
    } catch (err) {
      setInstallingUpdate(false);
      setUpdateError(
        err instanceof Error
          ? err.message
          : "Update installation failed. Please try again."
      );
    }
  }

  async function handleEnableAdminPower() {
    try {
      await restartAsAdminForPowerControl();
    } catch (err) {
      showToast(
        err instanceof Error
          ? err.message
          : "Administrator permission was declined — software Eco throttling stays active."
      );
    }
  }

  // GPU Mode Switcher (Eco / Balanced / Max) — cleanly restarts sidecar if currently mining
  async function handleSelectGpuMode(mode: IntensityPreset) {
    if (mode === preferences.gpuMode) return;
    const updated = savePreferences({ gpuMode: mode });
    setPreferences(updated);

    if (minerStatus.running || previewHashing) {
      setSwitchingProfile(true);
      try {
        await stopMiningCleanly();
        await startMiningWithMode(mode);
        showToast(`Switched GPU Mode to ${mode.toUpperCase()}`);
      } finally {
        setSwitchingProfile(false);
      }
    }
  }

  // Multi-GPU Toggle — persists selected GPU indices and restarts sidecar if active
  async function handleToggleGpuIndex(gpuIndex: number) {
    const currentSet = new Set(
      preferences.selectedGpuIndices.length > 0
        ? preferences.selectedGpuIndices
        : discreteGpus.map((g) => g.index)
    );
    if (currentSet.has(gpuIndex)) {
      if (currentSet.size <= 1) return;
      currentSet.delete(gpuIndex);
    } else {
      currentSet.add(gpuIndex);
    }
    const nextIndices = discreteGpus
      .map((g) => g.index)
      .filter((idx) => currentSet.has(idx));
    const updated = savePreferences({ selectedGpuIndices: nextIndices });
    setPreferences(updated);

    if (minerStatus.running || previewHashing) {
      setSwitchingProfile(true);
      try {
        await stopMiningCleanly();
        await startMiningWithMode(undefined, nextIndices);
        showToast(`Updated active GPUs (${nextIndices.length} active)`);
      } finally {
        setSwitchingProfile(false);
      }
    }
  }

  // Quick Pause (2h / 8h / Resume) with live countdown & auto-resume
  async function handleQuickPause(hours: 2 | 8 | 0) {
    if (hours === 0) {
      setQuickPauseUntil(null);
      setQuickPauseRemainingMs(0);
      manualOverrideDuringWindowRef.current = false;
      await startMiningWithMode();
      return;
    }
    const target = Date.now() + hours * 3600 * 1000;
    setQuickPauseUntil(target);
    setQuickPauseRemainingMs(target - Date.now());
    await stopMiningCleanly();
    showToast(`Mining paused for ${hours} hours`);
  }

  useEffect(() => {
    if (!quickPauseUntil) {
      setQuickPauseRemainingMs(0);
      return;
    }
    const tick = () => {
      const rem = quickPauseUntil - Date.now();
      if (rem <= 0) {
        setQuickPauseUntil(null);
        setQuickPauseRemainingMs(0);
        void startMiningWithMode();
      } else {
        setQuickPauseRemainingMs(rem);
      }
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [quickPauseUntil, startMiningWithMode]);

  // Background Scheduled Mining Window (e.g. 23:00 - 07:00)
  useEffect(() => {
    manualOverrideDuringWindowRef.current = false;
    if (!preferences.scheduleEnabled) {
      scheduleStartedRef.current = false;
      return;
    }
    const checkSchedule = () => {
      if (quickPauseUntil && Date.now() < quickPauseUntil) return;
      const inWindow = isWithinMiningSchedule(
        new Date(),
        preferences.scheduleStart,
        preferences.scheduleEnd
      );
      if (!inWindow) {
        manualOverrideDuringWindowRef.current = false;
      }
      const status = minerStatusRef.current;
      if (
        inWindow &&
        !manualOverrideDuringWindowRef.current &&
        !status.running &&
        !status.pausedForGame
      ) {
        if (isValidSealNetAddress(payoutAddress)) {
          scheduleStartedRef.current = true;
          void startMiningWithMode();
        }
      } else if (!inWindow && scheduleStartedRef.current && status.running) {
        scheduleStartedRef.current = false;
        void stopMiningCleanly();
      }
    };
    checkSchedule();
    const id = window.setInterval(checkSchedule, 15_000);
    return () => window.clearInterval(id);
  }, [
    preferences.scheduleEnabled,
    preferences.scheduleStart,
    preferences.scheduleEnd,
    quickPauseUntil,
    payoutAddress,
    startMiningWithMode,
    stopMiningCleanly,
  ]);

  const hydrateSnapshotInBackground = useCallback(
    async (snapshot: WalletAddressSnapshot) => {
      if (!snapshot.explorerReachable) return;
      if (txHydrationInFlightRef.current) {
        pendingHydrationSnapshotRef.current = snapshot;
        return;
      }

      const hasUncachedTxs =
        countUncachedWalletTxIds(snapshot.txidsNewestFirst) > 0;
      txHydrationInFlightRef.current = true;
      if (hasUncachedTxs) {
        setHydratingExplorer(true);
        if (snapshot.txidsNewestFirst.length > 0) {
          setTxHydrationProgress({
            completed:
              snapshot.txidsNewestFirst.length -
              countUncachedWalletTxIds(snapshot.txidsNewestFirst),
            total: snapshot.txidsNewestFirst.length,
          });
        }
      }
      let nextSnapshot: WalletAddressSnapshot | null = snapshot;
      try {
        while (nextSnapshot) {
          const current = nextSnapshot;
          pendingHydrationSnapshotRef.current = null;
          const seqAtStart = txHydrationSeqRef.current;
          const uncachedCount = countUncachedWalletTxIds(
            current.txidsNewestFirst
          );
          const batchHasUncached = uncachedCount > 0;
          if (batchHasUncached) {
            setHydratingExplorer(true);
          }
          const hydrated = await hydrateWalletTransactions(
            current,
            config,
            explorerStateRef.current,
            batchHasUncached
              ? (prog) => {
                  if (seqAtStart === txHydrationSeqRef.current) {
                    setTxHydrationProgress(prog);
                  }
                }
              : undefined
          );
          if (seqAtStart === txHydrationSeqRef.current && hydrated.explorerReachable) {
            setExplorerState((prev) => mergeWalletExplorerState(prev, hydrated));
            if (hydrated.error) {
              setExplorerSyncError(hydrated.error);
            } else {
              setExplorerSyncError(null);
            }
          }
          nextSnapshot = pendingHydrationSnapshotRef.current;
        }
      } finally {
        txHydrationInFlightRef.current = false;
        setHydratingExplorer(false);
        setTxHydrationProgress(null);
      }
    },
    [config]
  );

  const refreshWalletExplorerNow = useCallback(async () => {
    if (!isValidSealNetAddress(payoutAddress)) return;
    const seqAtStart = txHydrationSeqRef.current;
    setHydratingExplorer(true);
    try {
      const addrSnapshot = await fetchWalletAddressSnapshot(
        payoutAddress,
        config
      );
      if (seqAtStart !== txHydrationSeqRef.current) return;

      if (!addrSnapshot.explorerReachable) {
        setExplorerSyncError(
          addrSnapshot.error || "Unable to reach SealNet Explorer"
        );
        setExplorerReachable(false);
        setExplorerState((prev) =>
          prev && prev.address === addrSnapshot.address
            ? { ...prev, error: addrSnapshot.error }
            : prev
        );
        return;
      }

      const resolvedBlockHeight =
        addrSnapshot.blockHeight > 0
          ? addrSnapshot.blockHeight
          : (networkOverviewRef.current?.blockHeight ?? 0);

      setExplorerSyncError(null);
      setExplorerReachable(true);
      setConsecutiveSyncFailures(0);

      setExplorerState((prev) => {
        if (prev && prev.address === addrSnapshot.address) {
          const nextTip =
            resolvedBlockHeight > 0 ? resolvedBlockHeight : prev.blockHeight;
          return {
            ...prev,
            balanceSlnt: addrSnapshot.balanceSlnt,
            receivedSlnt: addrSnapshot.receivedSlnt,
            sentSlnt: addrSnapshot.sentSlnt,
            sealgoldBalance: addrSnapshot.sealgoldBalance,
            assetBalances: addrSnapshot.assetBalances,
            transactions:
              nextTip > 0 && prev.transactions.length > 0
                ? retainTransactionsWithSent(prev.transactions, nextTip)
                : prev.transactions,
            txCount: addrSnapshot.txidsNewestFirst.length,
            blockHeight: nextTip,
            explorerReachable: true,
            lastSyncedAt: addrSnapshot.lastSyncedAt,
            error: undefined,
          };
        }
        return {
          address: addrSnapshot.address,
          balanceSlnt: addrSnapshot.balanceSlnt,
          receivedSlnt: addrSnapshot.receivedSlnt,
          sentSlnt: addrSnapshot.sentSlnt,
          sealgoldBalance: addrSnapshot.sealgoldBalance,
          immatureCoinbaseSlnt: 0,
          assetBalances: addrSnapshot.assetBalances,
          utxos: [],
          transactions: retainTransactionsWithSent(
            readPersistedWalletTransactions(addrSnapshot.address),
            resolvedBlockHeight
          ),
          txCount: addrSnapshot.txidsNewestFirst.length,
          blockHeight: resolvedBlockHeight,
          explorerReachable: true,
          lastSyncedAt: addrSnapshot.lastSyncedAt,
        };
      });

      if (addrSnapshot.txidsNewestFirst.length > 0) {
        const uncached = countUncachedWalletTxIds(
          addrSnapshot.txidsNewestFirst
        );
        setTxHydrationProgress({
          completed: addrSnapshot.txidsNewestFirst.length - uncached,
          total: addrSnapshot.txidsNewestFirst.length,
        });
      }

      await hydrateSnapshotInBackground({
        ...addrSnapshot,
        blockHeight: resolvedBlockHeight,
      });
    } catch (err) {
      setExplorerSyncError(
        err instanceof Error ? err.message : "Unable to reach SealNet Explorer"
      );
      setExplorerReachable(false);
    } finally {
      if (!txHydrationInFlightRef.current) {
        setHydratingExplorer(false);
        setTxHydrationProgress(null);
      }
    }
  }, [payoutAddress, config, hydrateSnapshotInBackground]);

  // Reset per-address explorer state cleanly when wallet address changes
  useEffect(() => {
    txHydrationSeqRef.current += 1;
    pendingHydrationSnapshotRef.current = null;
    setExplorerSyncError(null);
    setTxHydrationProgress(null);
    setExplorerState((prev) =>
      prev && prev.address !== payoutAddress ? null : prev
    );
  }, [payoutAddress]);

  // Live Network + Pool + Wallet Explorer Sync (non-overlapping recursive poll + decoupled tx hydration)
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    let inFlight = false;
    let pollTimerId: number | null = null;
    setConsecutiveSyncFailures(0);
    const syncDeadline = window.setTimeout(() => {
      if (active) setChainReady(true);
    }, 1600);

    const syncAll = async () => {
      if (!active || inFlight) return;
      inFlight = true;
      try {
        if (isTauri() && !splashCompletedRef.current) {
          void emit("sealnet://splash-status", {
            text: "Syncing SealNet chain tip...",
            progress: 92,
          }).catch(() => undefined);
        }

        // Seed CHAIN TIP immediately from low-latency network-stats (~200ms)
        // so the right rail never waits on slow /api/overview calls or gets discarded on vault-load re-renders.
        void fetchFastWebsiteNetworkOverview().then((fastOv) => {
          if (!isMountedRef.current || !fastOv?.isLive) return;
          setNetworkOverview((prev) => {
            if (!prev || prev.blockHeight <= 0) return fastOv;
            return {
              ...prev,
              blockHeight:
                prev.blockHeight > 0 ? prev.blockHeight : fastOv.blockHeight,
              difficulty:
                prev.difficulty > 0 ? prev.difficulty : fastOv.difficulty,
              networkHashrateMh:
                prev.networkHashrateMh > 0
                  ? prev.networkHashrateMh
                  : fastOv.networkHashrateMh,
              connections:
                (prev.connections ?? 0) > 0
                  ? prev.connections
                  : fastOv.connections,
            };
          });
        });

        const snapshots = await fetchSharedNetworkSnapshots(config);
        const [ov, pool, addrSnapshot] = await Promise.all([
          fetchLiveNetworkOverview(config, snapshots),
          fetchPoolTrackerState(
            isValidSealNetAddress(payoutAddress) ? payoutAddress : "",
            latestHashrateRef.current,
            config,
            snapshots
          ),
          isValidSealNetAddress(payoutAddress)
            ? fetchWalletAddressSnapshot(payoutAddress, config, snapshots)
            : Promise.resolve(null),
        ]);
        if (!active) return;

        if (ov.isLive) {
          setNetworkOverview((prev) => {
            if (!prev) return ov;
            return {
              ...ov,
              blockHeight: ov.blockHeight > 0 ? ov.blockHeight : prev.blockHeight,
              difficulty: ov.difficulty > 0 ? ov.difficulty : prev.difficulty,
              networkHashrateMh:
                ov.networkHashrateMh > 0
                  ? ov.networkHashrateMh
                  : prev.networkHashrateMh,
              poolHashrateMh:
                ov.poolHashrateMh > 0 ? ov.poolHashrateMh : prev.poolHashrateMh,
              activeMiners:
                ov.activeMiners > 0 ? ov.activeMiners : prev.activeMiners,
              activeWorkers:
                ov.activeWorkers > 0 ? ov.activeWorkers : prev.activeWorkers,
              connections:
                (ov.connections ?? 0) > 0 ? ov.connections : prev.connections,
              latestBlocks:
                ov.latestBlocks && ov.latestBlocks.length > 0
                  ? ov.latestBlocks
                  : prev.latestBlocks,
            };
          });
        }

        setPoolReachable(pool.poolReachable);
        if (pool.poolReachable) {
          setPoolState((prev) => {
            if (!prev) return pool;
            return {
              ...pool,
              unpaidBalanceSlnt: pool.minerReachable
                ? pool.unpaidBalanceSlnt
                : prev.unpaidBalanceSlnt,
              confirmedPayoutsSlnt: pool.minerReachable
                ? pool.confirmedPayoutsSlnt
                : prev.confirmedPayoutsSlnt,
              payoutThresholdSlnt:
                pool.payoutThresholdSlnt > 0
                  ? pool.payoutThresholdSlnt
                  : prev.payoutThresholdSlnt,
              poolHashrateMh:
                pool.poolHashrateMh > 0
                  ? pool.poolHashrateMh
                  : prev.poolHashrateMh,
              networkHashrateMh:
                pool.networkHashrateMh > 0
                  ? pool.networkHashrateMh
                  : prev.networkHashrateMh,
              networkDifficulty:
                pool.networkDifficulty > 0
                  ? pool.networkDifficulty
                  : prev.networkDifficulty,
              estimatedDailySlnt:
                pool.estimatedDailySlnt > 0
                  ? pool.estimatedDailySlnt
                  : prev.estimatedDailySlnt,
              blockHeight:
                pool.blockHeight > 0 ? pool.blockHeight : prev.blockHeight,
            };
          });
        }

        const explorerUp = addrSnapshot
          ? addrSnapshot.explorerReachable
          : Boolean(snapshots.overviewRes?.ok) ||
            Boolean(snapshots.explorerStatsRes?.ok) ||
            ov.isLive;
        setExplorerReachable(explorerUp);

        if (addrSnapshot) {
          if (addrSnapshot.explorerReachable) {
            const resolvedBlockHeight =
              addrSnapshot.blockHeight > 0
                ? addrSnapshot.blockHeight
                : ov.blockHeight;
            setExplorerSyncError(null);
            setExplorerState((prev) => {
              if (prev && prev.address === addrSnapshot.address) {
                return {
                  ...prev,
                  balanceSlnt: addrSnapshot.balanceSlnt,
                  receivedSlnt: addrSnapshot.receivedSlnt,
                  sentSlnt: addrSnapshot.sentSlnt,
                  sealgoldBalance: addrSnapshot.sealgoldBalance,
                  assetBalances: addrSnapshot.assetBalances,
                  txCount: addrSnapshot.txidsNewestFirst.length,
                  blockHeight:
                    resolvedBlockHeight > 0
                      ? resolvedBlockHeight
                      : prev.blockHeight,
                  explorerReachable: true,
                  lastSyncedAt: addrSnapshot.lastSyncedAt,
                  error: undefined,
                };
              }
              return {
                address: addrSnapshot.address,
                balanceSlnt: addrSnapshot.balanceSlnt,
                receivedSlnt: addrSnapshot.receivedSlnt,
                sentSlnt: addrSnapshot.sentSlnt,
                sealgoldBalance: addrSnapshot.sealgoldBalance,
                immatureCoinbaseSlnt: 0,
                assetBalances: addrSnapshot.assetBalances,
                utxos: [],
                transactions: retainTransactionsWithSent(
                  readPersistedWalletTransactions(addrSnapshot.address),
                  resolvedBlockHeight
                ),
                txCount: addrSnapshot.txidsNewestFirst.length,
                blockHeight: resolvedBlockHeight,
                explorerReachable: true,
                lastSyncedAt: addrSnapshot.lastSyncedAt,
              };
            });
            void hydrateSnapshotInBackground({
              ...addrSnapshot,
              blockHeight: resolvedBlockHeight,
            });
          } else {
            setExplorerSyncError(
              addrSnapshot.error || "Unable to reach SealNet Explorer"
            );
            setExplorerState((prev) =>
              prev && prev.address === addrSnapshot.address
                ? { ...prev, error: addrSnapshot.error }
                : prev
            );
          }
        }

        const anyCoreEndpointReachable =
          ov.isLive ||
          pool.poolReachable ||
          Boolean(addrSnapshot?.explorerReachable);
        if (anyCoreEndpointReachable) {
          setConsecutiveSyncFailures(0);
        } else {
          setConsecutiveSyncFailures((c) => c + 1);
        }

        // Payout desktop notification if confirmed payouts increased
        if (
          preferences.payoutNotifications &&
          pool.poolReachable &&
          lastConfirmedPaidRef.current !== null &&
          pool.confirmedPayoutsSlnt > lastConfirmedPaidRef.current + 0.0001
        ) {
          const diff = pool.confirmedPayoutsSlnt - lastConfirmedPaidRef.current;
          void notifyPoolPayout(
            "SealNet Pool Payout Received",
            `+${diff.toFixed(4)} SLNT confirmed to your wallet.`
          );
        }
        if (pool.poolReachable) {
          lastConfirmedPaidRef.current = pool.confirmedPayoutsSlnt;
        }
      } catch {
        if (active) {
          setConsecutiveSyncFailures((c) => c + 1);
        }
      } finally {
        inFlight = false;
        if (active) {
          setChainReady(true);
          pollTimerId = window.setTimeout(
            () => void syncAll(),
            config.miner.poolPollIntervalMs
          );
        }
      }
    };

    void syncAll();
    return () => {
      active = false;
      window.clearTimeout(syncDeadline);
      if (pollTimerId !== null) {
        window.clearTimeout(pollTimerId);
      }
    };
  }, [
    config,
    payoutAddress,
    preferences.payoutNotifications,
    hydrateSnapshotInBackground,
  ]);

  // Complete splash screen handoff cleanly after >= 1.2s smooth display
  useEffect(() => {
    if (!isTauri() || splashCompletedRef.current) return;
    if (!vaultLoaded || !gpuReady || !chainReady) return;

    const elapsed = Date.now() - splashStartRef.current;
    const delayMs = Math.max(0, 1200 - elapsed);
    const timer = window.setTimeout(() => {
      if (splashCompletedRef.current) return;
      splashCompletedRef.current = true;
      void emit("sealnet://splash-status", {
        text: "Syncing SealNet chain tip...",
        progress: 100,
      }).catch(() => undefined);
      void invoke("complete_splash").catch(() => undefined);
    }, delayMs);

    return () => window.clearTimeout(timer);
  }, [vaultLoaded, gpuReady, chainReady]);

  // Keep Windows Tray menu status & toggle label updated
  useEffect(() => {
    void syncTrayLiveStatus({
      isMining: minerStatus.running,
      isPaused: quickPauseRemainingMs > 0 || minerStatus.pausedForGame,
      hashrateMh: minerStatus.hashrateMh,
      balanceSlnt: explorerState?.balanceSlnt ?? 0,
    });
  }, [
    minerStatus.running,
    minerStatus.pausedForGame,
    minerStatus.hashrateMh,
    quickPauseRemainingMs,
    explorerState?.balanceSlnt,
  ]);

  useEffect(() => {
    if (
      vaultLoaded &&
      !storedVault &&
      !activeWallet &&
      welcomeDismissed &&
      activeView !== "transfer"
    ) {
      setSettingsOpen(false);
      setActiveView("transfer");
    }
  }, [vaultLoaded, storedVault, activeWallet, welcomeDismissed, activeView]);

  function handleExportUsbBackupFromDock() {
    setTransferFocus("backup");
    setActiveView("transfer");
    if (storedVault || activeWallet) {
      setExportBackupRequestNonce((n) => n + 1);
    }
  }

  function handleDismissWelcome() {
    setWelcomeDismissed(true);
    try {
      window.localStorage.setItem(GUIDE_DISMISSED_KEY, "1");
    } catch {
      // Ignore
    }
    if (!storedVault && !activeWallet) {
      setSettingsOpen(false);
      setActiveView("transfer");
    }
  }

  const isPausedAny =
    quickPauseRemainingMs > 0 || Boolean(minerStatus.pausedForGame);
  const pauseReasonLabel =
    quickPauseRemainingMs > 0
      ? "Paused by Quick Timer"
      : minerStatus.pausedForGame
        ? `Paused — ${minerStatus.detectedGameProcess || "Game"} Detected`
        : null;

  const isActivelyHashing =
    minerStatus.running &&
    (minerStatus.hashrateMh > 0 || minerStatus.acceptedShares > 0);

  const isStartingDag =
    minerStatus.running &&
    !isPausedAny &&
    minerStatus.hashrateMh <= 0 &&
    minerStatus.acceptedShares === 0 &&
    minerStatus.uptimeSec < 20;

  const effectiveFriendlyError =
    isActivelyHashing || isStartingDag
      ? null
      : actionFriendlyError ||
        minerStatus.friendlyError ||
        (!minerStatus.running
          ? translateFriendlyMinerError(minerStatus.message, minerStatus.recentLogs)
          : null);

  const isReconnecting = consecutiveSyncFailures >= 3;

  const netHashForYieldMh =
    (networkOverview?.networkHashrateMh ?? 0) > 0
      ? networkOverview!.networkHashrateMh
      : (poolState?.networkHashrateMh ?? 0);
  const blockRewardForYield =
    networkOverview?.blockRewardSlnt || poolState?.blockRewardSlnt || 5;
  let stabilizedDailySlnt = 0;
  if (minerStatus.running && !isPausedAny) {
    if (minerStatus.hashrateMh > 0 && netHashForYieldMh > 0) {
      const computed =
        (minerStatus.hashrateMh / netHashForYieldMh) * 1440 * blockRewardForYield;
      if (Number.isFinite(computed) && computed > 0) {
        lastValidDailySlntRef.current = computed;
      }
      stabilizedDailySlnt = lastValidDailySlntRef.current;
    } else {
      stabilizedDailySlnt =
        lastValidDailySlntRef.current || (poolState?.estimatedDailySlnt ?? 0);
    }
  } else {
    lastValidDailySlntRef.current = 0;
  }

  return (
    <div className="flex h-screen overflow-hidden bg-[#0E261D] text-[#F8FAFC]">
      {/* Slim Far-Left 64px Icon Rail */}
      <IconRail
        activeView={activeView}
        settingsOpen={settingsOpen}
        shareOpen={shareOpen}
        walletUnlocked={Boolean(activeWallet)}
        walletConfigured={Boolean(storedVault || activeWallet)}
        onSelectView={(v) => {
          if (!storedVault && !activeWallet && v !== "transfer") return;
          setSettingsOpen(false);
          setShareOpen(false);
          setTransferFocus(
            v === "transfer" ? "send" : v === "activity" ? "activity" : "all"
          );
          setActiveView(v);
        }}
        onOpenShare={() => {
          setSettingsOpen(false);
          setShareOpen(true);
        }}
        onOpenSettings={() => {
          if (!storedVault && !activeWallet) return;
          setShareOpen(false);
          setSettingsOpen(true);
        }}
        onLockWallet={() => {
          setWalletManuallyLocked(true);
          setActiveWallet(null);
          showToast("Wallet locked");
        }}
      />

      {/* Main Workspace */}
      <main
        className={`relative flex flex-1 flex-col bg-gradient-to-br from-[#0E261D] via-[#091A14] to-[#06110D] p-3 sm:p-4 ${
          activeView === "dashboard"
            ? "overflow-y-auto lg:overflow-hidden"
            : "overflow-y-auto"
        }`}
      >
        {toastMsg && (
          <div className="mb-3 flex items-center justify-between rounded-2xl border border-[#D4AF37]/40 bg-[#194232]/90 px-4 py-2 text-xs font-semibold text-[#F3E5AB] shadow-lg">
            <span>{toastMsg}</span>
            <button
              type="button"
              onClick={() => setToastMsg(null)}
              className="cursor-pointer text-xs opacity-75 hover:opacity-100"
            >
              Dismiss
            </button>
          </div>
        )}

        {activeView === "dashboard" ? (
          <div className="flex min-h-0 flex-1 flex-col gap-4 lg:flex-row">
            {/* Left Floating Control Dock + Gold Treasury */}
            <ControlDock
              walletAddress={activeWallet?.address || storedVault?.address || null}
              hasStoredVault={Boolean(storedVault)}
              explorerState={explorerState}
              poolState={poolState}
              estimatedDailySlnt={stabilizedDailySlnt}
              isReconnecting={isReconnecting}
              poolReachable={poolReachable}
              explorerReachable={explorerReachable}
              gpu={primaryGpu}
              gpus={discreteGpus}
              selectedGpuIndices={preferences.selectedGpuIndices}
              minerStatus={minerStatus}
              preferences={preferences}
              switchingProfile={switchingProfile}
              settingUpMiner={settingUpMiner}
              isStartingDag={isStartingDag}
              quickPauseRemainingMs={quickPauseRemainingMs}
              onStartOrStop={() => void handleStartOrStop()}
              onSelectGpuMode={(m) => void handleSelectGpuMode(m)}
              onToggleGpuIndex={(idx) => void handleToggleGpuIndex(idx)}
              onQuickPause={(h) => void handleQuickPause(h)}
              onOpenSend={() => {
                setTransferFocus("send");
                setActiveView("transfer");
              }}
              onOpenReceive={() => {
                setTransferFocus("receive");
                setActiveView("transfer");
              }}
              onOpenWalletSetup={() => {
                setTransferFocus("all");
                setActiveView("transfer");
              }}
              onExportUsbBackup={() => void handleExportUsbBackupFromDock()}
              onEnableAdminPower={() => void handleEnableAdminPower()}
            />

            {/* Right Live SealNet Vault Core Canvas + Vertical Block Height Ruler */}
            <AtmosphericCanvas
              isMining={minerStatus.running && !isPausedAny}
              isStartingDag={isStartingDag}
              isPaused={isPausedAny}
              gpuMode={preferences.gpuMode}
              pauseReason={pauseReasonLabel}
              hashrateMh={minerStatus.hashrateMh}
              acceptedShares={minerStatus.acceptedShares}
              gpu={primaryGpu}
              networkOverview={networkOverview}
              immatureCoinbaseSlnt={explorerState?.immatureCoinbaseSlnt ?? 0}
              explorerBaseUrl={config.endpoints.explorerBaseUrl}
              minerStatus={minerStatus}
              isReconnecting={isReconnecting}
              poolReachable={poolReachable}
              explorerReachable={explorerReachable}
              friendlyError={effectiveFriendlyError}
              minersFolder={minersFolder}
              settingUpMiner={settingUpMiner}
              showRawLogs={rawLogsOpen}
              onRetryMining={() => void startMiningWithMode()}
              onToggleRawLogs={() => setRawLogsOpen((open) => !open)}
              onOpenSettings={() => setSettingsOpen(true)}
            />
          </div>
        ) : (
          <div className="mx-auto w-full max-w-5xl space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h1 className="text-2xl font-semibold tracking-[-0.015em] text-[#F8FAFC]">
                  {activeView === "activity"
                    ? "Transactions & Explorer"
                    : !storedVault && !activeWallet
                      ? "Set Up Your SealNet Wallet"
                      : !activeWallet
                        ? "Unlock Your SealNet Wallet"
                        : "Send, Receive & Cold Backup"}
                </h1>
                <p className="text-sm text-[#94A3B8]">
                  {!storedVault && !activeWallet
                    ? "Your wallet stays safely on this computer — only you control your coins"
                    : "Your private SealNet wallet · Only you control your funds"}
                </p>
              </div>
              {(storedVault || activeWallet) && (
                <button
                  type="button"
                  onClick={() => setActiveView("dashboard")}
                  className="cursor-pointer rounded-full border border-[#D4AF37]/35 bg-[#194232]/70 px-5 py-2 text-sm font-bold text-[#F3E5AB] hover:bg-[#194232]"
                >
                  ← Back to Cockpit
                </button>
              )}
            </div>

            <WalletTab
              config={config}
              activeWallet={activeWallet}
              manuallyLocked={walletManuallyLocked}
              sharedExplorerState={explorerState}
              sharedExplorerError={explorerSyncError}
              hydratingExplorer={hydratingExplorer}
              txHydrationProgress={txHydrationProgress}
              onRefreshExplorer={refreshWalletExplorerNow}
              onSubTabChanged={(subTab) => {
                if (subTab === "activity") {
                  setTransferFocus("activity");
                  setActiveView("activity");
                } else if (subTab === "send-receive") {
                  setTransferFocus("send");
                  setActiveView("transfer");
                } else {
                  setTransferFocus("all");
                  setActiveView("transfer");
                }
              }}
              focusSection={
                activeView === "activity"
                  ? "activity"
                  : transferFocus === "backup"
                    ? "backup"
                    : transferFocus === "receive"
                      ? "receive"
                      : transferFocus === "send"
                        ? "send"
                        : "all"
              }
              restoreJsonRequestNonce={restoreJsonRequestNonce}
              exportBackupRequestNonce={exportBackupRequestNonce}
              onWalletUnlocked={(wallet) => {
                if (wallet) {
                  setWalletManuallyLocked(false);
                }
                setActiveWallet(wallet);
              }}
              onLockWallet={() => {
                setWalletManuallyLocked(true);
                setActiveWallet(null);
                showToast("Wallet locked");
              }}
              onVaultChanged={setStoredVault}
              onExplorerStateChanged={(next) => {
                if (!next) {
                  setExplorerState(null);
                  setExplorerSyncError(null);
                  return;
                }
                if (next.explorerReachable) {
                  setExplorerSyncError(null);
                  setExplorerReachable(true);
                  setConsecutiveSyncFailures(0);
                } else {
                  setExplorerSyncError(
                    next.error || "Unable to reach SealNet Explorer"
                  );
                  setExplorerReachable(false);
                }
                setExplorerState((prev) => mergeWalletExplorerState(prev, next));
              }}
            />
          </div>
        )}
      </main>

      {/* First-Run 3-Step Welcome Overlay (only when no wallet exists yet on launch) */}
      <FirstRunWelcomeModal
        visible={
          vaultLoaded &&
          !storedVault &&
          !activeWallet &&
          !welcomeDismissed &&
          activeView === "dashboard"
        }
        onCreateOrImportWallet={() => {
          handleDismissWelcome();
          setTransferFocus("all");
          setActiveView("transfer");
        }}
        onRestoreBackupJson={() => {
          handleDismissWelcome();
          setTransferFocus("all");
          setActiveView("transfer");
          setRestoreJsonRequestNonce((n) => n + 1);
        }}
        onDismiss={handleDismissWelcome}
      />

      {/* Two-Option Close Confirmation Modal (Hide to Tray vs Full Exit) */}
      <CloseConfirmModal
        open={closeModalOpen}
        isMining={minerStatus.running}
        onHideToTray={(remember) => void handleConfirmHideToTray(remember)}
        onFullExit={(remember) => void handleConfirmFullExit(remember)}
        onCancel={() => setCloseModalOpen(false)}
      />

      {/* Share SealNet Modal */}
      <ShareSealNetModal
        open={shareOpen}
        isMining={minerStatus.running && !isPausedAny}
        hashrateMh={minerStatus.hashrateMh}
        gpuNames={activeGpuNames}
        onClose={() => setShareOpen(false)}
      />

      {/* Categorized Tari-Style Settings Drawer */}
      <SettingsDrawer
        open={settingsOpen}
        config={config}
        preferences={preferences}
        storedVault={storedVault}
        appVersion={appVersion}
        availableUpdateVersion={pendingUpdate?.version ?? null}
        checkingUpdate={checkingUpdate}
        updateCheckNotice={updateCheckNotice}
        onCheckForUpdates={() => void handleCheckForUpdates()}
        onOpenAvailableUpdate={() => {
          setSettingsOpen(false);
          setUpdateModalOpen(true);
        }}
        onClose={() => setSettingsOpen(false)}
        onConfigUpdated={setConfig}
        onPreferencesUpdated={(nextPrefs) => {
          setPreferences(nextPrefs);
          setRawLogsOpen(nextPrefs.showRawLogs);
        }}
      />

      {/* In-App Auto-Update Modal */}
      <UpdateModal
        open={updateModalOpen}
        update={pendingUpdate}
        installing={installingUpdate}
        progressPct={updateProgressPct}
        error={updateError}
        onInstall={() => void handleInstallUpdate()}
        onDismiss={() => setUpdateModalOpen(false)}
      />

      {/* Full-Screen Passphrase Lock / Unlock Overlay */}
      {vaultCheckComplete && storedVault && !activeWallet && (
        <WalletLockOverlay
          storedVault={storedVault}
          minerRunning={minerStatus.running}
          minerPaused={isPausedAny}
          onUnlocked={(wallet) => {
            setWalletManuallyLocked(false);
            setActiveWallet(wallet);
          }}
          onResetComplete={() => {
            setStoredVault(null);
            setActiveWallet(null);
            setExplorerState(null);
            setExplorerSyncError(null);
            setWalletManuallyLocked(false);
            setTransferFocus("all");
            setActiveView("transfer");
            showToast("Wallet vault cleared");
          }}
        />
      )}
    </div>
  );
}

export default App;
