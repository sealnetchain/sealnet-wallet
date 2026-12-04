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
import { WalletTab, type ActiveWalletSession } from "./components/WalletTab";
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
  exportEncryptedBackupToFile,
  readEncryptedVault,
  tryKeychainPassword,
  type EncryptedVault,
} from "./lib/crypto-vault";
import {
  fetchLiveNetworkOverview,
  fetchPoolTrackerState,
  fetchWalletExplorerState,
  type LiveNetworkOverview,
  type PoolTrackerState,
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
    "all" | "send" | "receive" | "activity"
  >("all");
  const [settingsOpen, setSettingsOpen] = useState(false);

  const [config, setConfig] = useState<SealNetAppConfig>(() => loadConfig());
  const [preferences, setPreferences] = useState<UserPreferences>(() =>
    loadPreferences()
  );

  const [storedVault, setStoredVault] = useState<EncryptedVault | null>(null);
  const [vaultLoaded, setVaultLoaded] = useState(false);
  const [activeWallet, setActiveWallet] = useState<ActiveWalletSession | null>(
    null
  );
  const [explorerState, setExplorerState] =
    useState<WalletExplorerState | null>(null);
  const [networkOverview, setNetworkOverview] =
    useState<LiveNetworkOverview | null>(null);
  const [poolState, setPoolState] = useState<PoolTrackerState | null>(null);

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
  const [rawLogsOpen, setRawLogsOpen] = useState(false);
  const [closeModalOpen, setCloseModalOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const [gpuReady, setGpuReady] = useState(false);
  const [chainReady, setChainReady] = useState(false);
  const splashStartRef = useRef(Date.now());
  const splashCompletedRef = useRef(false);
  const scheduleStartedRef = useRef(false);
  const lastConfirmedPaidRef = useRef<number | null>(null);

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
        if (active) setVaultLoaded(true);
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
  const primaryGpu = discreteGpus[0] ?? null;

  const selectedBackend = useMemo(
    () => selectOptimalMinerBackend(discreteGpus, config.miner.minDiscreteVramGb),
    [discreteGpus, config.miner.minDiscreteVramGb]
  );

  const payoutAddress = activeWallet?.address || storedVault?.address || "";

  const startMiningWithMode = useCallback(
    async (modeOverride?: IntensityPreset) => {
      setActionFriendlyError(null);
      if (!isValidSealNetAddress(payoutAddress)) {
        setTransferFocus("all");
        setActiveView("transfer");
        showToast("Create or unlock your wallet first so payouts go to your S... address.");
        return;
      }

      const modeToUse = modeOverride ?? preferences.gpuMode;
      const backend = selectedBackend ?? "rigel";
      const launch = buildMinerLaunchCommand({
        backend,
        walletAddress: payoutAddress,
        workerName: preferences.workerName,
        stratumUrl: config.endpoints.stratumUrl,
        intensity: modeToUse,
        config,
        gpu: primaryGpu,
        extraFlags: preferences.extraCliFlags,
        isWindows:
          typeof navigator !== "undefined"
            ? !navigator.userAgent.toLowerCase().includes("linux")
            : true,
      });

      setQuickPauseUntil(null);
      setQuickPauseRemainingMs(0);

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
      await startMiningWithMode();
      return;
    }
    if (minerStatus.running || minerStatus.pausedForGame) {
      scheduleStartedRef.current = false;
      await stopMiningCleanly();
    } else {
      scheduleStartedRef.current = false;
      await startMiningWithMode();
    }
  }, [
    quickPauseRemainingMs,
    minerStatus.running,
    minerStatus.pausedForGame,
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
      await stopMiningCleanly();
      await startMiningWithMode(mode);
      setSwitchingProfile(false);
      showToast(`Switched GPU Mode to ${mode.toUpperCase()}`);
    }
  }

  // Quick Pause (2h / 8h / Resume) with live countdown & auto-resume
  async function handleQuickPause(hours: 2 | 8 | 0) {
    if (hours === 0) {
      setQuickPauseUntil(null);
      setQuickPauseRemainingMs(0);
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
      if (inWindow && !minerStatus.running && !minerStatus.pausedForGame) {
        if (isValidSealNetAddress(payoutAddress)) {
          scheduleStartedRef.current = true;
          void startMiningWithMode();
        }
      } else if (!inWindow && scheduleStartedRef.current && minerStatus.running) {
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
    minerStatus.running,
    minerStatus.pausedForGame,
    payoutAddress,
    startMiningWithMode,
    stopMiningCleanly,
  ]);

  // Live Network + Pool + Wallet Explorer Sync
  useEffect(() => {
    let active = true;
    const syncDeadline = window.setTimeout(() => {
      if (active) setChainReady(true);
    }, 1600);

    const syncAll = async () => {
      try {
        if (isTauri() && !splashCompletedRef.current) {
          void emit("sealnet://splash-status", {
            text: "Syncing SealNet chain tip...",
            progress: 92,
          }).catch(() => undefined);
        }
        const [ov, pool, walletData] = await Promise.all([
          fetchLiveNetworkOverview(config),
          fetchPoolTrackerState(
            isValidSealNetAddress(payoutAddress) ? payoutAddress : "",
            minerStatus.hashrateMh,
            config
          ),
          isValidSealNetAddress(payoutAddress)
            ? fetchWalletExplorerState(payoutAddress, config)
            : Promise.resolve(null),
        ]);
        if (!active) return;
        setNetworkOverview(ov);
        setPoolState(pool);
        if (walletData) setExplorerState(walletData);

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
      } finally {
        if (active) setChainReady(true);
      }
    };

    void syncAll();
    const id = window.setInterval(() => void syncAll(), config.miner.poolPollIntervalMs);
    return () => {
      active = false;
      window.clearTimeout(syncDeadline);
      window.clearInterval(id);
    };
  }, [
    config,
    payoutAddress,
    minerStatus.hashrateMh,
    preferences.payoutNotifications,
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

  async function handleExportUsbBackupFromDock() {
    const vault = storedVault || (await readEncryptedVault());
    if (!vault) {
      setActiveView("transfer");
      return;
    }
    try {
      const res = await exportEncryptedBackupToFile(vault);
      if (res.saved) {
        showToast(
          res.path
            ? `Cold backup saved: ${res.path}`
            : "Encrypted USB backup exported"
        );
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Backup export failed");
    }
  }

  function handleDismissWelcome() {
    setWelcomeDismissed(true);
    try {
      window.localStorage.setItem(GUIDE_DISMISSED_KEY, "1");
    } catch {
      // Ignore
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

  return (
    <div className="flex h-screen overflow-hidden bg-[#0E261D] text-[#F8FAFC]">
      {/* Slim Far-Left 64px Icon Rail */}
      <IconRail
        activeView={activeView}
        settingsOpen={settingsOpen}
        shareOpen={shareOpen}
        walletUnlocked={Boolean(activeWallet)}
        onSelectView={(v) => {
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
          setShareOpen(false);
          setSettingsOpen(true);
        }}
        onLockWallet={() => {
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
              gpu={primaryGpu}
              minerStatus={minerStatus}
              preferences={preferences}
              switchingProfile={switchingProfile}
              settingUpMiner={settingUpMiner}
              isStartingDag={isStartingDag}
              quickPauseRemainingMs={quickPauseRemainingMs}
              onStartOrStop={() => void handleStartOrStop()}
              onSelectGpuMode={(m) => void handleSelectGpuMode(m)}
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
              minerStatus={minerStatus}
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
                    : "Send, Receive & Cold Backup"}
                </h1>
                <p className="text-sm text-[#94A3B8]">
                  100% non-custodial SealNet wallet · Offline transaction signing
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActiveView("dashboard")}
                className="cursor-pointer rounded-full border border-[#D4AF37]/35 bg-[#194232]/70 px-5 py-2 text-sm font-bold text-[#F3E5AB] hover:bg-[#194232]"
              >
                ← Back to Cockpit
              </button>
            </div>

            <WalletTab
              config={config}
              activeWallet={activeWallet}
              focusSection={
                activeView === "activity"
                  ? "activity"
                  : transferFocus === "receive"
                    ? "receive"
                    : transferFocus === "send"
                      ? "send"
                      : "all"
              }
              onWalletUnlocked={setActiveWallet}
              onVaultChanged={setStoredVault}
              onExplorerStateChanged={setExplorerState}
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
        onClose={() => setShareOpen(false)}
      />

      {/* Categorized Tari-Style Settings Drawer */}
      <SettingsDrawer
        open={settingsOpen}
        config={config}
        preferences={preferences}
        storedVault={storedVault}
        onClose={() => setSettingsOpen(false)}
        onConfigUpdated={setConfig}
        onPreferencesUpdated={setPreferences}
      />
    </div>
  );
}

export default App;
