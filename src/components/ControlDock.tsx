import { useEffect, useRef, useState } from "react";
import {
  ArrowDownLeft,
  ArrowUpRight,
  Check,
  ChevronDown,
  Clock,
  Coins,
  Copy,
  Cpu,
  Flame,
  HardDriveDownload,
  Loader2,
  Pause,
  Play,
  ShieldCheck,
  Sparkles,
  Square,
  Wallet,
} from "lucide-react";
import type { IntensityPreset, UserPreferences } from "../lib/config";
import type { PoolTrackerState, WalletExplorerState } from "../lib/explorer-api";
import type { GpuDevice, MinerRuntimeStatus } from "../lib/miner-bridge";
import { formatCountdownRemaining } from "../lib/schedule";

interface ControlDockProps {
  walletAddress: string | null;
  hasStoredVault: boolean;
  explorerState: WalletExplorerState | null;
  poolState: PoolTrackerState | null;
  estimatedDailySlnt?: number;
  isReconnecting?: boolean;
  poolReachable?: boolean;
  explorerReachable?: boolean;
  gpu: GpuDevice | null;
  gpus: GpuDevice[];
  selectedGpuIndices: number[];
  minerStatus: MinerRuntimeStatus;
  preferences: UserPreferences;
  switchingProfile: boolean;
  settingUpMiner: string | null;
  isStartingDag: boolean;
  quickPauseRemainingMs: number;
  onStartOrStop: () => void;
  onSelectGpuMode: (mode: IntensityPreset) => void;
  onToggleGpuIndex: (index: number) => void;
  onQuickPause: (hours: 2 | 8 | 0) => void;
  onOpenSend: () => void;
  onOpenReceive: () => void;
  onOpenWalletSetup: () => void;
  onExportUsbBackup: () => void;
  onEnableAdminPower: () => void;
}

const GPU_MODES: {
  id: IntensityPreset;
  label: string;
  desc: string;
}[] = [
  {
    id: "eco",
    label: "Eco (40%)",
    desc: "Quiet work mode · ~60% power & cool temps",
  },
  {
    id: "balanced",
    label: "Balanced (85%)",
    desc: "Everyday default · 85% power & strong MH/s",
  },
  {
    id: "max",
    label: "Max (100%)",
    desc: "Full stock GPU power · maximum MH/s",
  },
];

function truncateAddressMiddle(address: string, head = 6, tail = 6): string {
  if (address.length <= head + tail + 3) return address;
  return `${address.slice(0, head)}...${address.slice(-tail)}`;
}

function formatShortGpuModel(model: string): string {
  return model
    .replace(/^NVIDIA\s+GeForce\s+/i, "")
    .replace(/^AMD\s+Radeon\s+/i, "")
    .trim();
}

function formatDailyYieldSlnt(val: number): string {
  if (!Number.isFinite(val) || val <= 0) return "0";
  if (val >= 100) {
    return Math.round(val).toLocaleString("en-US");
  }
  return val.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function ControlDock({
  walletAddress,
  hasStoredVault,
  explorerState,
  poolState,
  estimatedDailySlnt,
  isReconnecting = false,
  poolReachable = true,
  explorerReachable = true,
  gpu,
  gpus,
  selectedGpuIndices,
  minerStatus,
  preferences,
  switchingProfile,
  settingUpMiner,
  isStartingDag,
  quickPauseRemainingMs,
  onStartOrStop,
  onSelectGpuMode,
  onToggleGpuIndex,
  onQuickPause,
  onOpenSend,
  onOpenReceive,
  onOpenWalletSetup,
  onExportUsbBackup,
  onEnableAdminPower,
}: ControlDockProps) {
  const [copiedAddr, setCopiedAddr] = useState(false);
  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const [pauseMenuOpen, setPauseMenuOpen] = useState(false);
  const [gpuMenuOpen, setGpuMenuOpen] = useState(false);

  const modeMenuRef = useRef<HTMLDivElement | null>(null);
  const pauseMenuRef = useRef<HTMLDivElement | null>(null);
  const gpuMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!modeMenuOpen && !pauseMenuOpen && !gpuMenuOpen) return;
    const handlePointerDown = (evt: MouseEvent) => {
      const target = evt.target as Node;
      if (modeMenuOpen && !modeMenuRef.current?.contains(target)) {
        setModeMenuOpen(false);
      }
      if (pauseMenuOpen && !pauseMenuRef.current?.contains(target)) {
        setPauseMenuOpen(false);
      }
      if (gpuMenuOpen && !gpuMenuRef.current?.contains(target)) {
        setGpuMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    return () => document.removeEventListener("mousedown", handlePointerDown);
  }, [modeMenuOpen, pauseMenuOpen, gpuMenuOpen]);

  const isQuickPaused = quickPauseRemainingMs > 0;
  const isHashing = minerStatus.running && !isQuickPaused;
  const isBusy = switchingProfile || Boolean(settingUpMiner);

  const activeSet = new Set(selectedGpuIndices);
  const activeGpus =
    gpus.length > 0
      ? activeSet.size > 0
        ? gpus.filter((g) => activeSet.has(g.index))
        : gpus
      : gpu
        ? [gpu]
        : [];
  const effectiveActiveGpus = activeGpus.length > 0 ? activeGpus : gpus;
  const activeGpuIndexSet = new Set(effectiveActiveGpus.map((g) => g.index));

  const deviceTelemetryByIndex = new Map(
    (minerStatus.devices ?? []).map((d) => [d.index, d])
  );

  const cappedGpu = effectiveActiveGpus.find(
    (g) =>
      g.defaultTdpWatts &&
      g.currentPowerLimitWatts &&
      g.currentPowerLimitWatts < g.defaultTdpWatts - 2
  );
  const hasCappedPowerLimit = Boolean(cappedGpu);

  const showAdminPowerPrompt =
    !minerStatus.isAdmin &&
    (hasCappedPowerLimit ||
      (preferences.gpuMode !== "max" &&
        (minerStatus.nvmlPermissionNeeded || minerStatus.softwareDutyActive)));

  const primaryDisplayGpu = effectiveActiveGpus[0] ?? gpu;
  const totalPowerWatts = effectiveActiveGpus.reduce((sum, g) => {
    const dev = deviceTelemetryByIndex.get(g.index);
    const watts = dev && dev.powerWatts > 0 ? dev.powerWatts : g.powerWatts;
    return sum + (Number.isFinite(watts) ? watts : 0);
  }, 0);
  const peakTempC = effectiveActiveGpus.reduce((maxT, g) => {
    const dev = deviceTelemetryByIndex.get(g.index);
    const t = dev && dev.tempC > 0 ? dev.tempC : g.tempC;
    return Math.max(maxT, Number.isFinite(t) ? t : 0);
  }, 0);

  const currentModeInfo =
    GPU_MODES.find((m) => m.id === preferences.gpuMode) ?? GPU_MODES[1];

  const pendingSlnt = poolState?.unpaidBalanceSlnt ?? 0;
  const payoutThreshold = poolState?.payoutThresholdSlnt || 5;
  const payoutPct = Math.min(
    100,
    Math.max(0, (pendingSlnt / Math.max(0.01, payoutThreshold)) * 100)
  );

  async function handleCopyAddress() {
    if (!walletAddress) return;
    try {
      await navigator.clipboard.writeText(walletAddress);
      setCopiedAddr(true);
      window.setTimeout(() => setCopiedAddr(false), 2000);
    } catch {
      // Clipboard blocked
    }
  }

  return (
    <section
      aria-label="Mining and Treasury Control Dock"
      className="flex w-full shrink-0 flex-col justify-between gap-2.5 rounded-3xl border border-[#D4AF37]/25 bg-[#0F2B20]/[0.96] p-3.5 lg:w-[342px] xl:w-[356px]"
    >
      {/* 1. Hero 1-Click Action Pill + Mode + Stats */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h1 className="text-base font-semibold tracking-[-0.015em] text-[#F8FAFC]">
              SealNet Cockpit
            </h1>
            <p className="text-xs font-medium text-[#CBD5E1]/90">
              {settingUpMiner
                ? settingUpMiner
                : switchingProfile
                  ? `Switching to ${currentModeInfo.label}...`
                  : isQuickPaused
                    ? `Paused · ${formatCountdownRemaining(quickPauseRemainingMs)} left`
                    : minerStatus.pausedForGame
                      ? `Paused for ${minerStatus.detectedGameProcess || "Game"}`
                      : isStartingDag
                        ? "Starting miner & building DAG..."
                        : isHashing
                          ? "Earning $SLNT automatically"
                          : "1-Click Home GPU Miner"}
            </p>
          </div>

          {preferences.scheduleEnabled && (
            <span
              title={`Scheduled window: ${preferences.scheduleStart} – ${preferences.scheduleEnd}`}
              className="inline-flex items-center gap-1 rounded-full border border-[#D4AF37]/35 bg-[#081913] px-2.5 py-0.5 text-[11px] font-semibold text-[#F3E5AB]"
            >
              <Clock className="h-3 w-3 text-[#D4AF37]" />
              <span>
                {preferences.scheduleStart}–{preferences.scheduleEnd}
              </span>
            </span>
          )}
        </div>

        {/* Hero 1-Click Start / Stop Pill */}
        <button
          type="button"
          onClick={onStartOrStop}
          disabled={isBusy}
          className={`relative flex h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-full text-sm font-extrabold transition-all disabled:opacity-80 ${
            isHashing || minerStatus.pausedForGame
              ? "border border-[#F59E0B]/50 bg-[#081913] text-[#F3E5AB] shadow-[0_0_22px_rgba(212,175,55,0.28)] hover:bg-[#133327]"
              : "bg-gradient-to-r from-[#D4AF37] to-[#F59E0B] text-[#081913] shadow-[0_0_24px_rgba(245,158,11,0.35)] hover:brightness-105"
          }`}
        >
          {isBusy ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>
                {settingUpMiner ? "Setting Up GPU Engine..." : "Switching..."}
              </span>
            </>
          ) : (
            <>
              {isHashing && (
                <span className="h-2 w-2 animate-ping rounded-full bg-[#10B981]" />
              )}
              {isHashing || minerStatus.pausedForGame ? (
                <>
                  <Square className="h-3.5 w-3.5 fill-current text-[#F59E0B]" />
                  <span>Stop Mining</span>
                </>
              ) : (
                <>
                  <Play className="h-3.5 w-3.5 fill-current" />
                  <span>{isQuickPaused ? "Resume Mining" : "Start Mining"}</span>
                </>
              )}
            </>
          )}
        </button>

        {/* 2. Mode Dropdown + Quick Pause Dropdown */}
        <div className="flex items-center gap-2">
          <div ref={modeMenuRef} className="relative flex-1">
            <button
              type="button"
              aria-haspopup="listbox"
              aria-expanded={modeMenuOpen}
              onClick={() => {
                setPauseMenuOpen(false);
                setGpuMenuOpen(false);
                setModeMenuOpen((o) => !o);
              }}
              className="flex h-9 w-full cursor-pointer items-center justify-between rounded-xl border border-white/10 bg-[#081913] px-3 text-[13px] font-bold text-[#F3E5AB] transition-colors hover:border-[#D4AF37]/45"
            >
              <span>{currentModeInfo.label}</span>
              <ChevronDown
                className={`h-4 w-4 text-[#D4AF37] transition-transform ${
                  modeMenuOpen ? "rotate-180" : ""
                }`}
              />
            </button>

            {modeMenuOpen && (
              <div
                role="listbox"
                aria-label="GPU Power Mode"
                className="absolute left-0 z-30 mt-1.5 w-64 overflow-hidden rounded-2xl border border-[#D4AF37]/30 bg-[#091A14] p-1.5 shadow-2xl"
              >
                {GPU_MODES.map((m) => {
                  const selected = preferences.gpuMode === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onClick={() => {
                        setModeMenuOpen(false);
                        onSelectGpuMode(m.id);
                      }}
                      className={`flex w-full cursor-pointer items-start justify-between gap-2 rounded-xl px-3 py-2 text-left transition-colors ${
                        selected
                          ? "bg-[#D4AF37]/15 text-[#F3E5AB]"
                          : "text-[#F8FAFC] hover:bg-[#194232]/70"
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-[13px] font-bold leading-tight">
                          {m.label}
                        </div>
                        <div className="mt-0.5 text-[11px] text-[#94A3B8]">
                          {m.desc}
                        </div>
                      </div>
                      {selected && (
                        <Check className="mt-0.5 h-4 w-4 shrink-0 text-[#D4AF37]" />
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Quick Pause Dropdown */}
          <div ref={pauseMenuRef} className="relative">
            <button
              type="button"
              onClick={() => {
                setModeMenuOpen(false);
                setGpuMenuOpen(false);
                setPauseMenuOpen((o) => !o);
              }}
              className={`inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-xl border px-3 text-[13px] font-bold transition-colors ${
                isQuickPaused
                  ? "border-[#F59E0B]/60 bg-[#F59E0B]/15 text-[#F3E5AB]"
                  : "border-white/10 bg-[#081913] text-[#CBD5E1] hover:border-[#D4AF37]/40 hover:text-[#F8FAFC]"
              }`}
            >
              <Pause className="h-3.5 w-3.5" />
              <span>
                {isQuickPaused
                  ? formatCountdownRemaining(quickPauseRemainingMs)
                  : "Pause"}
              </span>
            </button>

            {pauseMenuOpen && (
              <div className="absolute right-0 z-30 mt-1.5 w-36 overflow-hidden rounded-xl border border-[#D4AF37]/30 bg-[#091A14] p-1 shadow-2xl">
                <button
                  type="button"
                  onClick={() => {
                    onQuickPause(2);
                    setPauseMenuOpen(false);
                  }}
                  className="block w-full cursor-pointer rounded-lg px-3 py-1.5 text-left text-[13px] font-medium text-[#F8FAFC] hover:bg-[#194232]"
                >
                  Pause 2h
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onQuickPause(8);
                    setPauseMenuOpen(false);
                  }}
                  className="block w-full cursor-pointer rounded-lg px-3 py-1.5 text-left text-[13px] font-medium text-[#F8FAFC] hover:bg-[#194232]"
                >
                  Pause 8h
                </button>
                {isQuickPaused && (
                  <button
                    type="button"
                    onClick={() => {
                      onQuickPause(0);
                      setPauseMenuOpen(false);
                    }}
                    className="block w-full cursor-pointer rounded-lg px-3 py-1.5 text-left text-[13px] font-bold text-[#10B981] hover:bg-[#194232]"
                  >
                    Resume Now
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Power Control / Privilege Helper Pill */}
        {showAdminPowerPrompt && (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-[#D4AF37]/30 bg-[#081913] px-2.5 py-1.5 text-[11px]">
            <span className="truncate font-medium text-[#CBD5E1]">
              {cappedGpu
                ? `Capped ${cappedGpu.currentPowerLimitWatts?.toFixed(0)}/${cappedGpu.defaultTdpWatts?.toFixed(0)}W`
                : minerStatus.softwareDutyActive
                  ? "Software throttle"
                  : "Power control needs Admin"}
            </span>
            <button
              type="button"
              onClick={onEnableAdminPower}
              title="Restart SealNet Desktop as Administrator to apply GPU wattage & clock limits natively"
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full bg-[#D4AF37]/20 px-2.5 py-0.5 text-[11px] font-bold text-[#F3E5AB] transition-colors hover:bg-[#D4AF37]/35"
            >
              <ShieldCheck className="h-3 w-3 text-[#D4AF37]" />
              <span>Enable Admin</span>
            </button>
          </div>
        )}

        {/* 3. Adaptive GPU Badge / Multi-GPU Selector */}
        {gpus.length >= 2 ? (
          <div ref={gpuMenuRef} className="relative">
            <button
              type="button"
              aria-expanded={gpuMenuOpen}
              onClick={() => {
                setModeMenuOpen(false);
                setPauseMenuOpen(false);
                setGpuMenuOpen((o) => !o);
              }}
              className="flex w-full cursor-pointer items-center justify-between rounded-xl border border-white/10 bg-[#081913] px-3 py-2 text-left transition-colors hover:border-[#D4AF37]/40"
            >
              <div className="flex min-w-0 items-center gap-2">
                <Cpu className="h-4 w-4 shrink-0 text-[#D4AF37]" />
                <span className="truncate text-[13px] font-semibold text-[#F8FAFC]">
                  {effectiveActiveGpus.length === gpus.length
                    ? `All GPUs (${gpus.length} Active)`
                    : `${effectiveActiveGpus.length} of ${gpus.length} GPUs Active`}
                </span>
              </div>
              <ChevronDown
                className={`h-4 w-4 shrink-0 text-[#94A3B8] transition-transform ${
                  gpuMenuOpen ? "rotate-180" : ""
                }`}
              />
            </button>

            {gpuMenuOpen && (
              <div className="absolute left-0 right-0 z-30 mt-1.5 space-y-1.5 rounded-2xl border border-[#D4AF37]/30 bg-[#091A14] p-2 shadow-2xl">
                {gpus.map((g) => {
                  const isActive = activeGpuIndexSet.has(g.index);
                  const isLastActive = isActive && effectiveActiveGpus.length <= 1;
                  const dev = deviceTelemetryByIndex.get(g.index);
                  const devMh = dev?.hashrateMh ?? 0;
                  const devTemp = dev && dev.tempC > 0 ? dev.tempC : g.tempC;
                  const devWatts =
                    dev && dev.powerWatts > 0 ? dev.powerWatts : g.powerWatts;
                  return (
                    <div
                      key={g.id}
                      className="flex items-center justify-between gap-2 rounded-xl border border-white/5 bg-[#0E261D]/70 px-2.5 py-2"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-bold text-[#F8FAFC]">
                          #{g.index} {formatShortGpuModel(g.model)} ·{" "}
                          {g.vramGb.toFixed(0)} GB
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] text-[#94A3B8] tabular-nums">
                          {isActive && isHashing ? `${devMh.toFixed(2)} MH/s` : "Idle"} •{" "}
                          {devTemp.toFixed(0)}°C • {devWatts.toFixed(0)}W
                        </div>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={isActive}
                        disabled={isLastActive}
                        title={
                          isLastActive
                            ? "At least one GPU must stay active"
                            : isActive
                              ? "Disable this GPU for mining"
                              : "Enable this GPU for mining"
                        }
                        onClick={() => onToggleGpuIndex(g.index)}
                        className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                          isActive ? "bg-[#10B981]" : "bg-[#334155]"
                        }`}
                      >
                        <span
                          className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                            isActive ? "translate-x-4.5" : "translate-x-1"
                          }`}
                        />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
          <div
            title={primaryDisplayGpu?.model || "Detecting GPU..."}
            className="flex items-center justify-between rounded-xl border border-white/10 bg-[#081913] px-3 py-2"
          >
            <div className="flex min-w-0 items-center gap-2">
              <Cpu className="h-4 w-4 shrink-0 text-[#D4AF37]" />
              <span className="truncate text-[13px] font-semibold text-[#F8FAFC]">
                {primaryDisplayGpu
                  ? `${formatShortGpuModel(primaryDisplayGpu.model)} • ${primaryDisplayGpu.vramGb.toFixed(0)} GB`
                  : "Detecting GPU..."}
              </span>
            </div>
          </div>
        )}

        {/* 4. Three Clean, Readable Stat Rows */}
        <div className="space-y-2">
          <div className="flex items-center justify-between rounded-xl border border-white/10 bg-[#081913] px-3.5 py-2.5">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#94A3B8]">
              <Coins className="h-3.5 w-3.5 text-[#10B981]" />
              <span>Est. Daily Yield</span>
            </div>
            <div className="font-mono text-lg font-extrabold text-[#10B981] tabular-nums">
              ~
              {formatDailyYieldSlnt(
                estimatedDailySlnt ?? poolState?.estimatedDailySlnt ?? 0
              )}{" "}
              <span className="text-xs font-bold text-[#94A3B8]">SLNT</span>
            </div>
          </div>

          <div className="flex items-center justify-between rounded-xl border border-white/10 bg-[#081913] px-3.5 py-2.5">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#94A3B8]">
              <Sparkles className="h-3.5 w-3.5 text-[#D4AF37]" />
              <span>Accepted Shares</span>
            </div>
            <div className="font-mono text-lg font-extrabold text-[#F8FAFC] tabular-nums">
              {minerStatus.acceptedShares.toLocaleString("en-US")}
              {minerStatus.rejectedShares > 0 && (
                <span className="ml-2 text-xs font-bold text-red-400">
                  · {minerStatus.rejectedShares} rej
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center justify-between rounded-xl border border-white/10 bg-[#081913] px-3.5 py-2.5">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#94A3B8]">
              <Flame className="h-3.5 w-3.5 text-[#F59E0B]" />
              <span>GPU Temp &amp; Power</span>
            </div>
            <div className="font-mono text-lg font-extrabold text-[#F3E5AB] tabular-nums">
              {effectiveActiveGpus.length > 0
                ? `${peakTempC.toFixed(0)}°C • ${totalPowerWatts.toFixed(0)}W`
                : "—"}
            </div>
          </div>
        </div>
      </div>

      {/* 5. Warm Gold Treasury Card (Bottom of Dock) */}
      <div className="relative overflow-hidden rounded-2xl border border-[#F3E5AB]/50 bg-gradient-to-br from-[#D4AF37] via-[#E5BA41] to-[#F59E0B] p-4 text-[#081913] shadow-[0_10px_28px_rgba(212,175,55,0.25)]">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#081913]/90">
            <Wallet className="h-4 w-4" />
            <span>Treasury</span>
          </div>
          <div className="flex items-center gap-1.5">
            {isReconnecting ? (
              <span
                title={`Pool: ${poolReachable ? "Online" : "Offline"} · Explorer: ${explorerReachable ? "Online" : "Offline"}`}
                className="rounded-full bg-[#081913]/20 px-2 py-0.5 text-[10px] font-bold text-[#081913]"
              >
                Offline / Reconnecting...
              </span>
            ) : !explorerReachable ? (
              <span
                title={`Pool: ${poolReachable ? "Online" : "Offline"} · Explorer: Offline`}
                className="rounded-full bg-[#081913]/20 px-2 py-0.5 text-[10px] font-bold text-[#081913]"
              >
                Explorer Sync Delayed
              </span>
            ) : !poolReachable ? (
              <span
                title="Pool: Unreachable · Explorer: Online"
                className="rounded-full bg-[#081913]/20 px-2 py-0.5 text-[10px] font-bold text-[#081913]"
              >
                Pool Unreachable
              </span>
            ) : null}
            {walletAddress && (
              <button
                type="button"
                onClick={onExportUsbBackup}
                title="Export Encrypted Backup to USB / File"
                className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-[#081913]/15 px-2.5 py-1 text-xs font-bold text-[#081913] hover:bg-[#081913]/25"
              >
                <HardDriveDownload className="h-3.5 w-3.5" />
                <span>USB Backup</span>
              </button>
            )}
          </div>
        </div>

        {walletAddress ? (
          <>
            <div className="mt-2.5 grid grid-cols-2 gap-3">
              <div>
                <div className="text-xs font-bold uppercase tracking-wider text-[#081913]/75">
                  $SLNT Balance
                </div>
                <div className="font-mono text-2xl font-black leading-tight tabular-nums">
                  {(explorerState?.balanceSlnt ?? 0).toLocaleString("en-US", {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 4,
                  })}
                </div>
              </div>
              <div>
                <div className="text-xs font-bold uppercase tracking-wider text-[#081913]/75">
                  SEALGOLD
                </div>
                <div className="font-mono text-2xl font-black leading-tight tabular-nums">
                  {(explorerState?.sealgoldBalance ?? 0).toLocaleString(
                    "en-US",
                    {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 4,
                    }
                  )}
                </div>
              </div>
            </div>

            {/* Next Auto-Payout Progress Bar */}
            <div className="mt-3 rounded-xl bg-[#081913]/10 px-3 py-2">
              <div className="flex items-center justify-between text-xs font-bold text-[#081913]/85">
                <span className="tabular-nums">
                  Pending: {pendingSlnt.toFixed(2)} /{" "}
                  {payoutThreshold.toFixed(2)} SLNT to next payout
                </span>
              </div>
              <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[#081913]/20">
                <div
                  className="h-full rounded-full bg-[#081913] transition-all duration-500"
                  style={{ width: `${payoutPct}%` }}
                />
              </div>
            </div>

            {/* 1-Click Copy S... Address (Middle-Truncated) */}
            <button
              type="button"
              onClick={() => void handleCopyAddress()}
              title={walletAddress}
              className="mt-2.5 flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl bg-[#081913]/15 px-3 py-2.5 font-mono text-[13px] font-bold text-[#081913] transition-colors hover:bg-[#081913]/25"
            >
              <span className="truncate">
                {copiedAddr
                  ? "Copied to clipboard!"
                  : truncateAddressMiddle(walletAddress)}
              </span>
              <span className="inline-flex shrink-0 items-center gap-1 text-[13px] font-extrabold">
                {copiedAddr ? (
                  <Check className="h-3.5 w-3.5" />
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    <span>Copy Address</span>
                  </>
                )}
              </span>
            </button>

            <div className="mt-2.5 grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={onOpenSend}
                className="inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-full bg-[#081913] text-[13px] font-bold text-[#F3E5AB] transition-opacity hover:opacity-90"
              >
                <ArrowUpRight className="h-4 w-4" />
                <span>Send</span>
              </button>
              <button
                type="button"
                onClick={onOpenReceive}
                className="inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-full bg-[#081913]/15 text-[13px] font-bold text-[#081913] transition-colors hover:bg-[#081913]/25"
              >
                <ArrowDownLeft className="h-4 w-4" />
                <span>Receive</span>
              </button>
            </div>
          </>
        ) : (
          <div className="mt-2.5 space-y-3">
            <p className="text-[13px] font-semibold leading-relaxed text-[#081913]/85">
              {hasStoredVault
                ? "Your wallet is safely locked on this PC. Unlock to view balances and mine directly to your S... address."
                : "Create or restore your SealNet wallet in 30 seconds to hold $SLNT & SEALGOLD."}
            </p>
            <button
              type="button"
              onClick={onOpenWalletSetup}
              className="inline-flex h-10 w-full cursor-pointer items-center justify-center gap-1.5 rounded-full bg-[#081913] text-[13px] font-extrabold text-[#F3E5AB] hover:opacity-90"
            >
              <Wallet className="h-4 w-4" />
              <span>
                {hasStoredVault ? "Unlock My Wallet" : "Create / Restore Wallet"}
              </span>
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
