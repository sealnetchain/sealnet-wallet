import { memo, useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  Activity,
  AlertTriangle,
  Blocks,
  Check,
  Clock,
  Copy,
  Loader2,
  RotateCw,
  ShieldAlert,
  Sparkles,
  Terminal,
} from "lucide-react";
import { BlockchainVisual } from "./BlockchainVisual";
import type { IntensityPreset } from "../lib/config";
import {
  formatDynamicHashrateFromMh,
  openExternalUrl,
  type LiveNetworkOverview,
} from "../lib/explorer-api";
import type {
  FriendlyMinerError,
  GpuDevice,
  MinerRuntimeStatus,
} from "../lib/miner-bridge";

interface AtmosphericCanvasProps {
  isMining: boolean;
  isStartingDag: boolean;
  isPaused: boolean;
  gpuMode: IntensityPreset;
  pauseReason: string | null;
  hashrateMh: number;
  acceptedShares: number;
  gpu: GpuDevice | null;
  networkOverview: LiveNetworkOverview | null;
  immatureCoinbaseSlnt?: number;
  explorerBaseUrl?: string;
  minerStatus: MinerRuntimeStatus;
  isReconnecting?: boolean;
  poolReachable?: boolean;
  explorerReachable?: boolean;
  friendlyError: FriendlyMinerError | null;
  minersFolder: string | null;
  settingUpMiner: string | null;
  showRawLogs: boolean;
  onRetryMining: () => void;
  onToggleRawLogs: () => void;
  onOpenSettings: () => void;
}

type ShareOutcomeKind = "accepted" | "stale" | "rejected";

interface ShareOutcomeEvent {
  id: number;
  kind: ShareOutcomeKind;
  text: string;
}

const ChainTipTimer = memo(function ChainTipTimer({
  blockHeight,
  paused,
}: {
  blockHeight: number;
  paused: boolean;
}) {
  const [blockSeconds, setBlockSeconds] = useState(0);
  const prevHeightRef = useRef(blockHeight);

  useEffect(() => {
    if (blockHeight > 0 && prevHeightRef.current > 0 && blockHeight > prevHeightRef.current) {
      setBlockSeconds(0);
    }
    if (blockHeight > 0) prevHeightRef.current = blockHeight;
  }, [blockHeight]);

  useEffect(() => {
    if (paused) return;
    const id = window.setInterval(() => {
      setBlockSeconds((s) => (s + 1) % 600);
    }, 1000);
    return () => window.clearInterval(id);
  }, [paused]);

  const pacePct = Math.min(100, Math.round((blockSeconds / 60) * 100));
  const isOverTarget = blockSeconds > 60;

  return (
    <div className="mt-1 space-y-1">
      <div
        className={`font-mono text-xs font-semibold tabular-nums ${
          isOverTarget ? "text-[#F59E0B]" : "text-[#10B981]"
        }`}
      >
        {String(Math.floor(blockSeconds / 60)).padStart(2, "0")}:
        {String(blockSeconds % 60).padStart(2, "0")} / 60s
      </div>
      <div
        aria-hidden="true"
        className="h-0.5 w-full overflow-hidden rounded-full bg-white/10"
      >
        <div
          className={`h-full rounded-full transition-[width] duration-500 ease-linear ${
            isOverTarget ? "bg-[#F59E0B]" : "bg-[#10B981]"
          }`}
          style={{ width: `${Math.max(4, pacePct)}%` }}
        />
      </div>
    </div>
  );
});

function formatBlockSolveDelta(deltaSec: number): string {
  if (deltaSec < 60) return `${deltaSec}s`;
  const mins = Math.floor(deltaSec / 60);
  const secs = deltaSec % 60;
  return secs > 0 ? `${mins}m${String(secs).padStart(2, "0")}s` : `${mins}m`;
}

export function AtmosphericCanvas({
  isMining,
  isStartingDag,
  isPaused,
  gpuMode,
  pauseReason,
  hashrateMh,
  acceptedShares,
  gpu,
  networkOverview,
  immatureCoinbaseSlnt = 0,
  explorerBaseUrl = "https://explorer.sealnetchain.tech",
  minerStatus,
  isReconnecting = false,
  poolReachable = true,
  explorerReachable = true,
  friendlyError,
  minersFolder,
  settingUpMiner,
  showRawLogs,
  onRetryMining,
  onToggleRawLogs,
  onOpenSettings,
}: AtmosphericCanvasProps) {
  const consolePreRef = useRef<HTMLPreElement | null>(null);

  const prevSharesRef = useRef(acceptedShares);
  const prevRejectedRef = useRef(minerStatus.rejectedShares);
  const prevStaleRef = useRef(minerStatus.staleShares ?? 0);
  const prevHeightRef = useRef(networkOverview?.blockHeight ?? 0);
  const lastBlockChangeAtRef = useRef<number>(0);

  const [lastSharePill, setLastSharePill] = useState<ShareOutcomeEvent | null>(
    null
  );
  const [copiedFolder, setCopiedFolder] = useState(false);
  const [copiedLogs, setCopiedLogs] = useState(false);
  const [autoScrollLogs, setAutoScrollLogs] = useState(true);
  const [isHiddenOrMinimized, setIsHiddenOrMinimized] = useState(() =>
    typeof document !== "undefined" ? document.hidden : false
  );

  // Track hidden / minimized / tray state for 0% background GPU overhead
  useEffect(() => {
    const updateHiddenState = async () => {
      if (typeof document !== "undefined" && document.hidden) {
        setIsHiddenOrMinimized(true);
        return;
      }
      if (isTauri()) {
        try {
          const win = getCurrentWindow();
          const [minimized, visible] = await Promise.all([
            win.isMinimized(),
            win.isVisible(),
          ]);
          setIsHiddenOrMinimized(minimized || !visible);
          return;
        } catch {
          // Ignore window API read error
        }
      }
      setIsHiddenOrMinimized(false);
    };

    const onVisibility = () => {
      void updateHiddenState();
    };
    const onResize = () => {
      void updateHiddenState();
    };

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("resize", onResize);

    let unlistenTrayHide: (() => void) | undefined;
    if (isTauri()) {
      listen<boolean>("sealnet://window-hidden", (evt) => {
        setIsHiddenOrMinimized(Boolean(evt.payload));
      }).then((fn) => {
        unlistenTrayHide = fn;
      });
    }

    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("resize", onResize);
      unlistenTrayHide?.();
    };
  }, []);

  // Helper to update persistent top-right share status pill
  const emitShareOutcome = (kind: ShareOutcomeKind, text: string) => {
    const evt: ShareOutcomeEvent = {
      id: Date.now() + Math.random(),
      kind,
      text,
    };
    setLastSharePill(evt);
  };

  // Reset share counters when Idle / Stopped / Paused
  useEffect(() => {
    if (!isMining || isPaused) {
      prevSharesRef.current = acceptedShares;
      prevRejectedRef.current = minerStatus.rejectedShares;
      prevStaleRef.current = minerStatus.staleShares ?? 0;
    }
  }, [isMining, isPaused]);

  // Share Accepted status pill
  useEffect(() => {
    if (!isMining || isPaused) {
      prevSharesRef.current = acceptedShares;
      return;
    }

    if (acceptedShares > prevSharesRef.current) {
      emitShareOutcome("accepted", "Share Accepted");
    }

    prevSharesRef.current = acceptedShares;
  }, [acceptedShares, isMining, isPaused]);

  // Share Stale & Share Rejected events
  useEffect(() => {
    const curStale = minerStatus.staleShares ?? 0;
    const curRej = minerStatus.rejectedShares;
    if (!isMining || isPaused) {
      prevStaleRef.current = curStale;
      prevRejectedRef.current = curRej;
      return;
    }

    if (curStale > prevStaleRef.current) {
      emitShareOutcome("stale", "Share Stale · Block Found Just Ahead");
    } else if (curRej > prevRejectedRef.current) {
      const nearBlockRace =
        Date.now() - lastBlockChangeAtRef.current <= 12_000 ||
        minerStatus.lastShareKind === "stale";
      if (nearBlockRace) {
        emitShareOutcome("stale", "Share Stale · Block Found Just Ahead");
      } else {
        emitShareOutcome("rejected", "Share Rejected");
      }
    }

    prevStaleRef.current = curStale;
    prevRejectedRef.current = curRej;
  }, [
    minerStatus.staleShares,
    minerStatus.rejectedShares,
    minerStatus.lastShareKind,
    isMining,
    isPaused,
  ]);

  // Track network block tip advances for stale race detection
  useEffect(() => {
    const h = networkOverview?.blockHeight ?? 0;
    if (h > 0 && prevHeightRef.current > 0 && h > prevHeightRef.current) {
      lastBlockChangeAtRef.current = Date.now();
      prevHeightRef.current = h;
      return;
    }
    if (h > 0) prevHeightRef.current = h;
  }, [networkOverview?.blockHeight]);

  // Auto-scroll console logs to bottom when Console Focus Mode is expanded
  useEffect(() => {
    if (!showRawLogs || !autoScrollLogs) return;
    const pre = consolePreRef.current;
    if (pre) {
      pre.scrollTop = pre.scrollHeight;
    }
  }, [showRawLogs, autoScrollLogs, minerStatus.recentLogs]);

  async function copyMinersFolder() {
    if (!minersFolder) return;
    try {
      await navigator.clipboard.writeText(minersFolder);
      setCopiedFolder(true);
      window.setTimeout(() => setCopiedFolder(false), 2000);
    } catch {
      // Clipboard blocked
    }
  }

  async function copyConsoleLogs() {
    const text = minerStatus.recentLogs.join("\n");
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedLogs(true);
      window.setTimeout(() => setCopiedLogs(false), 2000);
    } catch {
      // Clipboard blocked
    }
  }

  const currentHeight = networkOverview?.blockHeight || 0;
  const rulerBlocks =
    currentHeight > 0
      ? [
          currentHeight + 2,
          currentHeight + 1,
          currentHeight,
          currentHeight - 1,
          currentHeight - 2,
          currentHeight - 3,
          currentHeight - 4,
          currentHeight - 5,
          currentHeight - 6,
        ]
      : [];

  // Console Focus Mode (~80% height terminal beneath compact single-row live telemetry bar)
  if (showRawLogs) {
    return (
      <div className="relative flex min-h-[500px] flex-1 flex-col gap-3 overflow-hidden rounded-3xl border border-[#D4AF37]/25 bg-[#06110D] p-4 lg:min-h-0">
        {/* Compact Single-Row Live Telemetry Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-white/10 bg-[#0A1D16] px-3.5 py-2.5">
          <div className="flex min-w-0 flex-wrap items-center gap-3 text-xs">
            <div className="flex items-center gap-2 font-bold text-[#F8FAFC]">
              <span
                className={`h-2 w-2 shrink-0 rounded-full ${
                  isStartingDag
                    ? "animate-pulse bg-[#F59E0B]"
                    : isMining
                      ? "animate-pulse bg-[#10B981]"
                      : isPaused
                        ? "bg-[#F59E0B]"
                        : "bg-[#64748B]"
                }`}
              />
              <span className="max-w-[180px] truncate">
                {gpu ? gpu.model : "SealNet GPU"}
              </span>
            </div>

            <span className="text-white/15">|</span>

            <span className="font-mono font-extrabold text-[#10B981] tabular-nums">
              {isMining ? hashrateMh.toFixed(2) : "0.00"} MH/s
            </span>

            <span className="text-white/15">|</span>

            <span className="font-mono text-[#F3E5AB] tabular-nums">
              {gpu
                ? `${gpu.tempC.toFixed(0)}°C · ${gpu.powerWatts.toFixed(0)}W`
                : "—"}
            </span>

            <span className="text-white/15">|</span>

            <span className="font-mono text-[#CBD5E1] tabular-nums">
              Shares: {minerStatus.acceptedShares} /{" "}
              {minerStatus.rejectedShares}
            </span>
          </div>

          <button
            type="button"
            onClick={onToggleRawLogs}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[#D4AF37]/40 bg-[#194232] px-3.5 py-1 text-[11px] font-bold text-[#F3E5AB] transition-colors hover:bg-[#1f523e]"
          >
            <Terminal className="h-3.5 w-3.5 text-[#D4AF37]" />
            <span>Hide Raw Miner Console</span>
          </button>
        </div>

        {/* ~80%+ Height Expanded Console Terminal Box */}
        <div className="flex min-h-0 flex-[4] flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#040A07]">
          <div className="flex items-center justify-between border-b border-white/10 bg-[#081510] px-3.5 py-2">
            <div className="flex items-center gap-2 text-[11px] font-semibold text-[#94A3B8]">
              <Terminal className="h-3.5 w-3.5 text-[#D4AF37]" />
              <span>
                Raw Miner Console ({minerStatus.recentLogs.length} lines)
              </span>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setAutoScrollLogs((s) => !s)}
                className={`cursor-pointer rounded-full border px-2.5 py-0.5 text-[11px] font-semibold transition-colors ${
                  autoScrollLogs
                    ? "border-[#10B981]/45 bg-[#10B981]/15 text-[#10B981]"
                    : "border-white/10 bg-[#07150F] text-[#94A3B8] hover:text-[#F8FAFC]"
                }`}
              >
                Auto-scroll: {autoScrollLogs ? "On" : "Off"}
              </button>

              <button
                type="button"
                onClick={() => void copyConsoleLogs()}
                disabled={minerStatus.recentLogs.length === 0}
                className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-white/10 bg-[#07150F] px-2.5 py-0.5 text-[11px] font-semibold text-[#F3E5AB] transition-colors hover:border-[#D4AF37]/40 disabled:opacity-40"
              >
                {copiedLogs ? (
                  <>
                    <Check className="h-3 w-3 text-[#10B981]" />
                    <span>Copied!</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3 text-[#D4AF37]" />
                    <span>Copy Logs</span>
                  </>
                )}
              </button>
            </div>
          </div>

          <pre
            ref={consolePreRef}
            className="flex-1 overflow-auto p-3.5 font-mono text-xs leading-relaxed text-[#CBD5E1]"
          >
            {minerStatus.recentLogs.length > 0
              ? minerStatus.recentLogs.join("\n")
              : "No miner console output yet. Click Start Mining on the left to stream live miner logs."}
          </pre>
        </div>

        {friendlyError && !settingUpMiner && (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-[#F59E0B]/40 bg-[#1C140A] px-3.5 py-2 text-xs">
            <span className="truncate font-semibold text-[#F3E5AB]">
              {friendlyError.title}: {friendlyError.description}
            </span>
            <button
              type="button"
              onClick={onRetryMining}
              className="shrink-0 cursor-pointer rounded-full bg-[#D4AF37] px-3 py-1 text-[11px] font-extrabold text-[#081913]"
            >
              Retry
            </button>
          </div>
        )}
      </div>
    );
  }

  // Infinite Coin Stacker calculations
  const isActiveMinting = isMining && !isPaused;

  function shareOutcomeClasses(kind: ShareOutcomeKind): string {
    if (kind === "accepted") {
      return "border-[#D4AF37]/55 bg-[#D4AF37]/15 text-[#F3E5AB]";
    }
    if (kind === "stale") {
      return "border-[#F59E0B]/45 bg-[#2A1D0B]/90 text-[#FDE68A]";
    }
    return "border-red-400/50 bg-[#2C1214]/90 text-red-200";
  }

  function ShareOutcomeIcon({ kind }: { kind: ShareOutcomeKind }) {
    if (kind === "accepted") {
      return <Sparkles className="h-3 w-3 text-[#D4AF37]" />;
    }
    if (kind === "stale") {
      return <Clock className="h-3 w-3 text-[#F59E0B]" />;
    }
    return <AlertTriangle className="h-3 w-3 text-red-300" />;
  }

  return (
    <div
      className={`relative flex min-h-[500px] flex-1 overflow-hidden rounded-3xl border border-[#D4AF37]/20 bg-gradient-to-br from-[#0E261D] via-[#091A14] to-[#06110D] lg:min-h-0 ${
        isHiddenOrMinimized ? "sealnet-animations-paused" : ""
      }`}
    >
      {/* Subtle Static Ambient Backdrop Glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background: isActiveMinting
            ? "radial-gradient(circle at 46% 62%, rgba(212, 175, 55, 0.11) 0%, rgba(16, 185, 129, 0.08) 38%, rgba(6, 17, 13, 0) 72%)"
            : "radial-gradient(circle at 46% 62%, rgba(25, 66, 50, 0.22) 0%, rgba(6, 17, 13, 0) 70%)",
        }}
      />

      {/* Static Blueprint Dot Matrix (0% GPU/animation cost) */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-60"
        style={{
          backgroundImage:
            "radial-gradient(rgba(16, 185, 129, 0.12) 1px, transparent 1px)",
          backgroundSize: "24px 24px",
        }}
      />

      {/* Main Content Area (Leaves room on right for Chrono Block Tape) */}
      <div className="relative z-10 flex flex-1 flex-col justify-between p-5 pr-48 sm:p-6 sm:pr-56">
        {/* Top Atmospheric Status Row + Reconnecting / Latest Share Pill */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-[#07150F]/[0.92] px-3.5 py-1 text-xs">
              <span
                className={`h-2 w-2 rounded-full ${
                  isStartingDag
                    ? "animate-pulse bg-[#F59E0B]"
                    : isActiveMinting
                      ? "animate-pulse bg-[#10B981]"
                      : isPaused
                        ? "bg-[#F59E0B]"
                        : "bg-[#64748B]"
                }`}
              />
              <span className="font-semibold text-[#F8FAFC]">
                {isPaused
                  ? pauseReason || "Mining Paused"
                  : isStartingDag
                    ? "Starting miner & building DAG..."
                    : isActiveMinting
                      ? `Hashing KAWPOW · ${gpuMode.toUpperCase()} Mode`
                      : "Standing By · Ready to Earn"}
              </span>
            </div>

            {isReconnecting ? (
              <div
                title={`Pool: ${poolReachable ? "Online" : "Offline"} · Explorer: ${explorerReachable ? "Online" : "Offline"}`}
                className="inline-flex items-center gap-1.5 rounded-full border border-[#F59E0B]/45 bg-[#2A1D0B] px-3 py-1 text-[11px] font-semibold text-[#FDE68A]"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-[#F59E0B]" />
                <span>Offline / Reconnecting...</span>
              </div>
            ) : !poolReachable || !explorerReachable ? (
              <div
                title={`Pool: ${poolReachable ? "Online" : "Offline"} · Explorer: ${explorerReachable ? "Online" : "Offline"}`}
                className="inline-flex items-center gap-1.5 rounded-full border border-[#F59E0B]/35 bg-[#2A1D0B]/90 px-3 py-1 text-[11px] font-semibold text-[#FDE68A]"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-[#F59E0B]" />
                <span>
                  {!poolReachable
                    ? "Explorer Online · Pool Reconnecting"
                    : "Pool Online · Explorer Reconnecting"}
                </span>
              </div>
            ) : null}
          </div>

          <div className="flex items-center gap-2">
            {lastSharePill && (
              <div
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-semibold ${shareOutcomeClasses(lastSharePill.kind)}`}
              >
                <ShareOutcomeIcon kind={lastSharePill.kind} />
                <span>{lastSharePill.text}</span>
              </div>
            )}
            <span className="hidden select-none rounded-full border border-white/10 bg-[#07150F]/80 px-2.5 py-1 font-mono text-[10px] font-medium tracking-wider text-[#94A3B8]/80 lg:inline-flex">
              KAWPOW · 60s · 21M CAP
            </span>
          </div>
        </div>

        {/* Upper Hero Hashrate Readout */}
        <div className="flex flex-col items-start pt-1">
          <div className="flex items-baseline gap-2.5">
            <span className="font-mono text-5xl font-extrabold leading-none tracking-tight text-[#F8FAFC] tabular-nums">
              {isActiveMinting ? hashrateMh.toFixed(2) : "0.00"}
            </span>
            <span className="font-mono text-xl font-bold text-[#D4AF37]">
              MH/s
            </span>
          </div>

          <p className="mt-1 max-w-md text-xs leading-relaxed text-[#CBD5E1]/90">
            {settingUpMiner
              ? settingUpMiner
              : isPaused
                ? "Your GPU is resting while paused. Resume anytime with one click."
                : isStartingDag
                  ? "Generating KAWPOW DAG in GPU memory — this normally takes 10–20 seconds."
                  : isActiveMinting
                    ? "Your graphics card is securing the SealNet ledger and streaming verified shares below."
                    : "Click Start Mining in the cockpit dock on the left to put idle GPU power to work."}
          </p>

          {settingUpMiner && (
            <div className="mt-2.5 inline-flex items-center gap-2 rounded-xl border border-[#D4AF37]/35 bg-[#194232]/80 px-3.5 py-2 text-xs font-semibold text-[#F3E5AB]">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#D4AF37]" />
              <span>{settingUpMiner}</span>
            </div>
          )}
        </div>

        {/* Lower-Center Stage: Isometric Linked Blockchain Visual OR Friendly Error Card */}
        {friendlyError && !settingUpMiner ? (
          <div className="my-auto max-w-lg rounded-2xl border border-[#F59E0B]/45 bg-[#1C140A]/[0.96] p-4">
            <div className="flex items-start gap-2.5">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#F59E0B]" />
              <div className="min-w-0 flex-1">
                <h4 className="text-sm font-semibold tracking-[-0.015em] text-[#F3E5AB]">
                  {friendlyError.title}
                </h4>
                <p className="mt-1 text-xs leading-relaxed text-[#CBD5E1]">
                  {friendlyError.description}
                </p>
                <p className="mt-1.5 text-xs font-medium text-[#10B981]">
                  Tip: {friendlyError.suggestion}
                </p>

                {minersFolder && (
                  <div className="mt-2.5 flex items-center justify-between gap-2 rounded-xl border border-white/10 bg-[#07150F] px-2.5 py-1.5">
                    <code className="truncate font-mono text-[11px] text-[#CBD5E1]">
                      {minersFolder}
                    </code>
                    <button
                      type="button"
                      onClick={() => void copyMinersFolder()}
                      className="inline-flex shrink-0 cursor-pointer items-center gap-1 text-[11px] font-bold text-[#D4AF37] hover:underline"
                    >
                      {copiedFolder ? (
                        <>
                          <Check className="h-3 w-3 text-[#10B981]" />
                          <span>Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" />
                          <span>Copy Folder</span>
                        </>
                      )}
                    </button>
                  </div>
                )}

                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={onRetryMining}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-[#D4AF37] px-3.5 py-1 text-[11px] font-extrabold text-[#081913] hover:bg-[#F59E0B]"
                  >
                    <RotateCw className="h-3 w-3" />
                    <span>Retry Start Mining</span>
                  </button>
                  <button
                    type="button"
                    onClick={onOpenSettings}
                    className="cursor-pointer rounded-full border border-white/15 bg-[#090D12] px-3.5 py-1 text-[11px] font-semibold text-[#F8FAFC] hover:border-[#D4AF37]/50"
                  >
                    Open Settings
                  </button>
                  <button
                    type="button"
                    onClick={onToggleRawLogs}
                    className="cursor-pointer rounded-full border border-white/15 bg-[#090D12] px-3.5 py-1 text-[11px] font-semibold text-[#94A3B8] hover:text-[#F8FAFC]"
                  >
                    Inspect Raw Console
                  </button>
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="relative flex min-h-0 w-full flex-1 items-center justify-center py-1">
            <BlockchainVisual
              isMining={isMining}
              isPaused={isPaused}
              isHidden={isHiddenOrMinimized || showRawLogs}
              gpuMode={gpuMode}
              acceptedShares={acceptedShares}
              blockHeight={currentHeight}
              latestBlocks={networkOverview?.latestBlocks}
              onInspectBlock={(blk) => {
                const base = explorerBaseUrl.replace(/\/+$/, "");
                void openExternalUrl(
                  `${base}/?q=${encodeURIComponent(String(blk))}`
                );
              }}
            />
          </div>
        )}

        {/* Bottom Optional Raw Miner Console Drawer Toggle */}
        <div>
          <button
            type="button"
            onClick={onToggleRawLogs}
            className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-white/10 bg-[#07150F]/[0.92] px-3.5 py-1.5 text-[11px] font-semibold text-[#CBD5E1] transition-colors hover:border-[#D4AF37]/40 hover:text-[#F3E5AB]"
          >
            <Terminal className="h-3 w-3 text-[#D4AF37]" />
            <span>
              Show Raw Miner Console ({minerStatus.recentLogs.length})
            </span>
          </button>
        </div>
      </div>

      {/* Right-Edge Chrono Block Tape */}
      <aside
        aria-label="Live Block Height Ruler"
        className="absolute top-0 right-0 bottom-0 z-20 flex w-44 flex-col justify-between border-l border-[#D4AF37]/15 bg-[#07150F]/[0.94] px-3.5 py-4 sm:w-52 sm:px-4"
      >
        <div>
          <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#D4AF37]">
            <Blocks className="h-3.5 w-3.5" />
            <span>Chain Tip</span>
          </div>
          <div className="mt-1 font-mono text-lg font-extrabold text-[#F8FAFC] tabular-nums">
            {currentHeight > 0
              ? `#${currentHeight.toLocaleString()}`
              : "Syncing"}
          </div>
          <ChainTipTimer
            blockHeight={currentHeight}
            paused={isHiddenOrMinimized || showRawLogs}
          />

          {currentHeight > 0 && currentHeight < 30_000 ? (
            <div
              title={`Core v1.0.4 coinbase maturity upgrade at Block 30,000 (${(
                30_000 - currentHeight
              ).toLocaleString()} blocks remaining)`}
              className="mt-2.5 rounded-lg border border-white/[0.07] bg-[#0B2017] px-2.5 py-2"
            >
              <div className="flex items-center justify-between font-mono text-xs tabular-nums">
                <span className="font-semibold text-[#CBD5E1]">#30,000</span>
                <span className="font-semibold text-[#F3E5AB]">
                  ~{((30_000 - currentHeight) / 1440).toFixed(1)}d
                </span>
              </div>
              <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                <div
                  className="h-full rounded-full bg-[#D4AF37]/80"
                  style={{
                    width: `${Math.min(100, Math.round((currentHeight / 30_000) * 100))}%`,
                  }}
                />
              </div>
            </div>
          ) : immatureCoinbaseSlnt > 0 ? (
            <div
              title="Newly mined rewards unlock after 100 confirmations (Core v1.0.4)"
              className="mt-2.5 rounded-lg border border-[#F59E0B]/25 bg-[#2A1D0B]/70 px-2.5 py-2 font-mono text-xs"
            >
              <div className="flex items-center justify-between text-[#FDE68A]">
                <span>Maturing</span>
                <span>{immatureCoinbaseSlnt.toFixed(1)} SLNT</span>
              </div>
            </div>
          ) : null}
        </div>

        {/* Graduated Vernier Ruler */}
        <div className="my-2.5 flex flex-1 flex-col justify-between border-r border-white/15 pr-2.5">
          {rulerBlocks.length > 0 ? (
            (() => {
              const latest = networkOverview?.latestBlocks ?? [];
              const metaByHeight = new Map<
                number,
                { deltaSec: number | null; txCount: number }
              >();
              for (let i = 0; i < latest.length; i++) {
                const cur = latest[i];
                const prev = latest[i + 1];
                const deltaSec =
                  prev && cur.time > 0 && prev.time > 0
                    ? Math.max(1, cur.time - prev.time)
                    : null;
                metaByHeight.set(cur.height, { deltaSec, txCount: cur.txCount });
              }
              const explorerRoot = explorerBaseUrl.replace(/\/+$/, "");

              return rulerBlocks.map((blk, idx) => {
                const isTip = blk === currentHeight;
                const isFuture = blk > currentHeight;
                const meta = metaByHeight.get(blk);
                const deltaSec = meta?.deltaSec ?? null;
                const tooltip = isFuture
                  ? `Upcoming block #${blk.toLocaleString()}`
                  : `Block #${blk.toLocaleString()}${
                      meta ? ` · ${meta.txCount} tx` : ""
                    }${
                      deltaSec !== null
                        ? ` · Mined in ${formatBlockSolveDelta(deltaSec)}`
                        : ""
                    } — Open in Explorer`;

                return (
                  <div
                    key={blk}
                    className="flex flex-1 flex-col justify-between"
                  >
                    <div className="flex items-center justify-end gap-2 font-mono text-xs tabular-nums">
                      {isFuture ? (
                        <span
                          title={tooltip}
                          className="text-[#94A3B8]/55"
                        >
                          #{blk.toLocaleString()}
                        </span>
                      ) : (
                        <button
                          type="button"
                          title={tooltip}
                          onClick={() =>
                            void openExternalUrl(
                              `${explorerRoot}/?q=${encodeURIComponent(String(blk))}`
                            )
                          }
                          className={`cursor-pointer transition-colors ${
                            isTip
                              ? "rounded bg-[#D4AF37] px-2 py-0.5 text-xs font-extrabold text-[#07150F] hover:bg-[#F59E0B]"
                              : "font-medium text-[#CBD5E1] hover:text-[#F3E5AB]"
                          }`}
                        >
                          #{blk.toLocaleString()}
                        </button>
                      )}

                      <span
                        className={`h-0.5 rounded-full ${
                          isTip
                            ? "w-3.5 bg-[#D4AF37]"
                            : isFuture
                              ? "w-1.5 bg-white/15"
                              : "w-2.5 bg-[#10B981]/60"
                        }`}
                      />
                    </div>

                    {idx < rulerBlocks.length - 1 && (
                      <div
                        aria-hidden="true"
                        className="my-auto flex justify-end pr-0"
                      >
                        <span className="h-px w-1.5 bg-white/15" />
                      </div>
                    )}
                  </div>
                );
              });
            })()
          ) : (
            <div className="my-auto text-right font-mono text-xs text-[#94A3B8]">
              Waiting for tip...
            </div>
          )}
        </div>

        {/* Difficulty, Network Speed, Peers & Share */}
        <div className="space-y-2.5 border-t border-white/10 pt-3">
          <div>
            <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#94A3B8]">
              <Activity className="h-3.5 w-3.5 text-[#10B981]" />
              <span>Difficulty</span>
            </div>
            <div className="mt-0.5 font-mono text-sm font-bold text-[#F8FAFC] tabular-nums">
              {networkOverview?.difficulty
                ? networkOverview.difficulty.toFixed(4)
                : "—"}
            </div>
          </div>

          <div>
            <div className="text-[11px] font-bold uppercase tracking-wider text-[#94A3B8]">
              Net Hashrate
            </div>
            <div className="mt-0.5 font-mono text-sm font-bold text-[#10B981] tabular-nums">
              {formatDynamicHashrateFromMh(
                networkOverview?.networkHashrateMh ?? 0
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 border-t border-white/[0.06] pt-2.5">
            <div>
              <div className="text-[11px] font-bold uppercase tracking-wider text-[#94A3B8]">
                Peers
              </div>
              <div className="mt-0.5 font-mono text-sm font-bold text-[#CBD5E1] tabular-nums">
                {networkOverview?.connections
                  ? networkOverview.connections
                  : "—"}
              </div>
            </div>
            <div>
              <div className="text-[11px] font-bold uppercase tracking-wider text-[#94A3B8]">
                {isMining && hashrateMh > 0 ? "Your Share" : "Pool Fee"}
              </div>
              <div className="mt-0.5 font-mono text-sm font-bold text-[#F3E5AB] tabular-nums">
                {isMining &&
                hashrateMh > 0 &&
                (networkOverview?.networkHashrateMh ?? 0) > 0
                  ? `${((hashrateMh / networkOverview!.networkHashrateMh) * 100).toFixed(1)}%`
                  : "0%"}
              </div>
            </div>
          </div>
        </div>
      </aside>
    </div>
  );
}
