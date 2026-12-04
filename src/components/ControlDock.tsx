import { useState } from "react";
import {
  ArrowDownLeft,
  ArrowUpRight,
  Check,
  Clock,
  Copy,
  Cpu,
  Flame,
  Gauge,
  HardDriveDownload,
  Loader2,
  Pause,
  Play,
  ShieldCheck,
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
  gpu: GpuDevice | null;
  minerStatus: MinerRuntimeStatus;
  preferences: UserPreferences;
  switchingProfile: boolean;
  settingUpMiner: string | null;
  isStartingDag: boolean;
  quickPauseRemainingMs: number;
  onStartOrStop: () => void;
  onSelectGpuMode: (mode: IntensityPreset) => void;
  onQuickPause: (hours: 2 | 8 | 0) => void;
  onOpenSend: () => void;
  onOpenReceive: () => void;
  onOpenWalletSetup: () => void;
  onExportUsbBackup: () => void;
  onEnableAdminPower: () => void;
}

const GPU_MODES: { id: IntensityPreset; label: string; sub: string; tip: string }[] = [
  { id: "eco", label: "Eco", sub: "30%", tip: "30% effort · ultra-quiet work mode" },
  { id: "balanced", label: "Balanced", sub: "60%", tip: "60% effort · everyday default" },
  { id: "max", label: "Max", sub: "Full", tip: "100% full GPU power" },
];

function truncateAddressMiddle(address: string, head = 6, tail = 6): string {
  if (address.length <= head + tail + 3) return address;
  return `${address.slice(0, head)}...${address.slice(-tail)}`;
}

export function ControlDock({
  walletAddress,
  hasStoredVault,
  explorerState,
  poolState,
  gpu,
  minerStatus,
  preferences,
  switchingProfile,
  settingUpMiner,
  isStartingDag,
  quickPauseRemainingMs,
  onStartOrStop,
  onSelectGpuMode,
  onQuickPause,
  onOpenSend,
  onOpenReceive,
  onOpenWalletSetup,
  onExportUsbBackup,
  onEnableAdminPower,
}: ControlDockProps) {
  const [copiedAddr, setCopiedAddr] = useState(false);
  const [pauseMenuOpen, setPauseMenuOpen] = useState(false);

  const isQuickPaused = quickPauseRemainingMs > 0;
  const isHashing = minerStatus.running && !isQuickPaused;
  const isBusy = switchingProfile || Boolean(settingUpMiner);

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
      className="flex w-full shrink-0 flex-col justify-between gap-2.5 rounded-3xl border border-[#D4AF37]/25 bg-[#194232]/55 p-3.5 backdrop-blur-xl lg:w-[342px] xl:w-[356px]"
    >
      {/* 1. Hero 1-Click Action Pill + Status */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h1 className="text-base font-semibold tracking-[-0.015em] text-[#F8FAFC]">
              SealNet Cockpit
            </h1>
            <p className="text-[11px] font-medium text-[#CBD5E1]/90">
              {settingUpMiner
                ? settingUpMiner
                : switchingProfile
                  ? `Switching to ${preferences.gpuMode.toUpperCase()} mode...`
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
              className="inline-flex items-center gap-1 rounded-full border border-[#D4AF37]/35 bg-[#0E261D]/80 px-2 py-0.5 text-[11px] font-semibold text-[#F3E5AB]"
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
              ? "border border-[#F59E0B]/50 bg-[#0E261D] text-[#F3E5AB] shadow-[0_0_22px_rgba(212,175,55,0.28)] hover:bg-[#133327]"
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

        {/* 2. Power Profile (Eco / Balanced / Max) + Quick Pause Dropdown */}
        <div className="flex items-center justify-between gap-2">
          <div
            role="group"
            aria-label="GPU Power Mode"
            className="grid flex-1 grid-cols-3 rounded-xl border border-white/10 bg-[#0E261D]/90 p-0.5"
          >
            {GPU_MODES.map((m) => (
              <button
                key={m.id}
                type="button"
                title={m.tip}
                onClick={() => onSelectGpuMode(m.id)}
                className={`cursor-pointer rounded-lg py-1 text-[11px] font-bold leading-tight transition-colors ${
                  preferences.gpuMode === m.id
                    ? "bg-[#D4AF37] text-[#081913]"
                    : "text-[#CBD5E1] hover:text-[#F8FAFC]"
                }`}
              >
                <span>{m.label}</span>
                <span
                  className={`ml-1 text-[10px] font-extrabold ${
                    preferences.gpuMode === m.id
                      ? "text-[#081913]/75"
                      : "text-[#94A3B8]"
                  }`}
                >
                  {m.sub}
                </span>
              </button>
            ))}
          </div>

          {/* Quick Pause Dropdown */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setPauseMenuOpen((o) => !o)}
              className={`inline-flex h-8 cursor-pointer items-center gap-1 rounded-xl border px-3 text-[11px] font-bold transition-colors ${
                isQuickPaused
                  ? "border-[#F59E0B]/60 bg-[#F59E0B]/15 text-[#F3E5AB]"
                  : "border-white/10 bg-[#0E261D]/90 text-[#CBD5E1] hover:border-[#D4AF37]/40 hover:text-[#F8FAFC]"
              }`}
            >
              <Pause className="h-3 w-3" />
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
                  className="block w-full cursor-pointer rounded-lg px-3 py-1.5 text-left text-xs font-medium text-[#F8FAFC] hover:bg-[#194232]"
                >
                  Pause 2h
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onQuickPause(8);
                    setPauseMenuOpen(false);
                  }}
                  className="block w-full cursor-pointer rounded-lg px-3 py-1.5 text-left text-xs font-medium text-[#F8FAFC] hover:bg-[#194232]"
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
                    className="block w-full cursor-pointer rounded-lg px-3 py-1.5 text-left text-xs font-bold text-[#10B981] hover:bg-[#194232]"
                  >
                    Resume Now
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Power Control / Privilege Helper Pill */}
        {preferences.gpuMode !== "max" &&
          (minerStatus.nvmlPermissionNeeded || minerStatus.softwareDutyActive) &&
          !minerStatus.isAdmin && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-[#D4AF37]/30 bg-[#0E261D]/90 px-2.5 py-1.5 text-[11px]">
              <span className="truncate font-medium text-[#CBD5E1]">
                {minerStatus.softwareDutyActive
                  ? "Software Eco active"
                  : "Power limit requires Admin"}
              </span>
              <button
                type="button"
                onClick={onEnableAdminPower}
                className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full bg-[#D4AF37]/20 px-2.5 py-0.5 text-[11px] font-bold text-[#F3E5AB] transition-colors hover:bg-[#D4AF37]/35"
              >
                <ShieldCheck className="h-3 w-3 text-[#D4AF37]" />
                <span>Enable Power Control (Admin)</span>
              </button>
            </div>
          )}

        {/* 3. Live Hardware & Pool Telemetry Badges */}
        <div className="grid grid-cols-2 gap-2">
          <div className="col-span-2 flex items-center justify-between rounded-xl border border-white/10 bg-[#0E261D]/85 px-3 py-2">
            <div className="flex min-w-0 items-center gap-2">
              <Cpu className="h-3.5 w-3.5 shrink-0 text-[#D4AF37]" />
              <span className="truncate text-xs font-semibold text-[#F8FAFC]">
                {gpu ? gpu.model : "Detecting GPU..."}
              </span>
            </div>
            <span className="shrink-0 font-mono text-[11px] font-semibold text-[#CBD5E1]">
              {gpu ? `${gpu.vramGb.toFixed(0)} GB` : "—"}
            </span>
          </div>

          <div className="rounded-xl border border-white/10 bg-[#0E261D]/85 px-3 py-2.5">
            <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#94A3B8]">
              <Gauge className="h-3 w-3 text-[#10B981]" />
              <span>Hashrate</span>
            </div>
            <div className="mt-0.5 font-mono text-base font-extrabold text-[#10B981] tabular-nums">
              {minerStatus.hashrateMh.toFixed(2)}{" "}
              <span className="text-[11px] font-semibold text-[#94A3B8]">
                MH/s
              </span>
            </div>
          </div>

          <div className="rounded-xl border border-white/10 bg-[#0E261D]/85 px-3 py-2.5">
            <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#94A3B8]">
              <Flame className="h-3 w-3 text-[#F59E0B]" />
              <span>GPU Temp</span>
            </div>
            <div className="mt-0.5 font-mono text-base font-extrabold text-[#F3E5AB] tabular-nums">
              {gpu ? `${gpu.tempC.toFixed(0)}°C` : "—"}{" "}
              <span className="text-[11px] font-semibold text-[#94A3B8]">
                {gpu ? `${gpu.powerWatts.toFixed(0)}W` : ""}
              </span>
            </div>
          </div>

          <div className="rounded-xl border border-white/10 bg-[#0E261D]/85 px-3 py-2.5">
            <div className="text-[11px] font-bold uppercase tracking-wider text-[#94A3B8]">
              Shares (A / R)
            </div>
            <div className="mt-0.5 font-mono text-sm font-extrabold text-[#F8FAFC] tabular-nums">
              {minerStatus.acceptedShares}{" "}
              <span className="text-[#94A3B8]">
                / {minerStatus.rejectedShares}
              </span>
            </div>
          </div>

          <div className="rounded-xl border border-white/10 bg-[#0E261D]/85 px-3 py-2.5">
            <div className="text-[11px] font-bold uppercase tracking-wider text-[#94A3B8]">
              Pending / Est. Day
            </div>
            <div className="mt-0.5 font-mono text-sm font-extrabold text-[#F3E5AB] tabular-nums">
              {pendingSlnt.toFixed(3)} /{" "}
              <span className="text-[#10B981]">
                {(poolState?.estimatedDailySlnt ?? 0).toFixed(2)}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* 4. Warm Gold Treasury Card (Bottom of Dock) */}
      <div className="relative overflow-hidden rounded-2xl border border-[#F3E5AB]/50 bg-gradient-to-br from-[#D4AF37] via-[#E5BA41] to-[#F59E0B] p-3.5 text-[#081913] shadow-[0_10px_28px_rgba(212,175,55,0.25)]">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#081913]/90">
            <Wallet className="h-3.5 w-3.5" />
            <span>Treasury</span>
          </div>
          {walletAddress && (
            <button
              type="button"
              onClick={onExportUsbBackup}
              title="Export Encrypted Backup to USB / File"
              className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-[#081913]/15 px-2.5 py-0.5 text-[11px] font-bold text-[#081913] hover:bg-[#081913]/25"
            >
              <HardDriveDownload className="h-3 w-3" />
              <span>USB Backup</span>
            </button>
          )}
        </div>

        {walletAddress ? (
          <>
            <div className="mt-2 grid grid-cols-2 gap-2.5">
              <div>
                <div className="text-[11px] font-bold uppercase tracking-wider text-[#081913]/75">
                  $SLNT Balance
                </div>
                <div className="font-mono text-xl font-black leading-tight tabular-nums">
                  {(explorerState?.balanceSlnt ?? 0).toLocaleString("en-US", {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 4,
                  })}
                </div>
              </div>
              <div>
                <div className="text-[11px] font-bold uppercase tracking-wider text-[#081913]/75">
                  SEALGOLD
                </div>
                <div className="font-mono text-xl font-black leading-tight tabular-nums">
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
            <div className="mt-2.5 rounded-xl bg-[#081913]/10 px-2.5 py-1.5">
              <div className="flex items-center justify-between text-[11px] font-bold text-[#081913]/85">
                <span className="tabular-nums">
                  Pending: {pendingSlnt.toFixed(2)} /{" "}
                  {payoutThreshold.toFixed(2)} SLNT to next payout
                </span>
              </div>
              <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-[#081913]/20">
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
              className="mt-2 flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl bg-[#081913]/15 px-2.5 py-2 font-mono text-xs font-bold text-[#081913] transition-colors hover:bg-[#081913]/25"
            >
              <span className="truncate">
                {copiedAddr
                  ? "Copied to clipboard!"
                  : truncateAddressMiddle(walletAddress)}
              </span>
              <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-extrabold">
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

            <div className="mt-2 grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={onOpenSend}
                className="inline-flex h-8 cursor-pointer items-center justify-center gap-1 rounded-full bg-[#081913] text-xs font-bold text-[#F3E5AB] transition-opacity hover:opacity-90"
              >
                <ArrowUpRight className="h-3.5 w-3.5" />
                <span>Send</span>
              </button>
              <button
                type="button"
                onClick={onOpenReceive}
                className="inline-flex h-8 cursor-pointer items-center justify-center gap-1 rounded-full bg-[#081913]/15 text-xs font-bold text-[#081913] transition-colors hover:bg-[#081913]/25"
              >
                <ArrowDownLeft className="h-3.5 w-3.5" />
                <span>Receive</span>
              </button>
            </div>
          </>
        ) : (
          <div className="mt-2 space-y-2.5">
            <p className="text-xs font-semibold leading-relaxed text-[#081913]/85">
              {hasStoredVault
                ? "Your wallet is safely locked on this PC. Unlock to view balances and mine directly to your S... address."
                : "Create or restore your SealNet wallet in 30 seconds to hold $SLNT & SEALGOLD."}
            </p>
            <button
              type="button"
              onClick={onOpenWalletSetup}
              className="inline-flex h-9 w-full cursor-pointer items-center justify-center gap-1.5 rounded-full bg-[#081913] text-xs font-extrabold text-[#F3E5AB] hover:opacity-90"
            >
              <Wallet className="h-3.5 w-3.5" />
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
