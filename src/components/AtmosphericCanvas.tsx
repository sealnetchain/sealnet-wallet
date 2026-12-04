import { useEffect, useRef, useState, type CSSProperties } from "react";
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
import sealnetCoin3d from "../assets/sealnet-coin-3d.png";
import type { IntensityPreset } from "../lib/config";
import type { LiveNetworkOverview } from "../lib/explorer-api";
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
  minerStatus: MinerRuntimeStatus;
  friendlyError: FriendlyMinerError | null;
  minersFolder: string | null;
  settingUpMiner: string | null;
  showRawLogs: boolean;
  onRetryMining: () => void;
  onToggleRawLogs: () => void;
  onOpenSettings: () => void;
}

interface StackedCoin {
  id: number;
  absIndex: number;
  animateDrop: boolean;
}

interface ImpactParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  alpha: number;
  color: string;
  trail: { x: number; y: number }[];
}

interface ShockwaveFlash {
  rx: number;
  ry: number;
  alpha: number;
}

type ShareOutcomeKind = "accepted" | "stale" | "rejected";

interface ShareOutcomeEvent {
  id: number;
  kind: ShareOutcomeKind;
  text: string;
}

interface RimShockwaveItem {
  id: number;
  bottomPx: number;
}

const MAX_VISIBLE_COINS = 14;
const COIN_STEP_PX = 21;
const STAGE_HEIGHT_PX = 445;
const SPARK_PALETTE = ["#FFF3B0", "#FFD166", "#D4AF37", "#F59E0B"] as const;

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
  minerStatus,
  friendlyError,
  minersFolder,
  settingUpMiner,
  showRawLogs,
  onRetryMining,
  onToggleRawLogs,
  onOpenSettings,
}: AtmosphericCanvasProps) {
  const consolePreRef = useRef<HTMLPreElement | null>(null);
  const impactCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const impactParticlesRef = useRef<ImpactParticle[]>([]);
  const shockwavesRef = useRef<{ x: number; y: number; flash: ShockwaveFlash }[]>(
    []
  );
  const impactRafRef = useRef<number>(0);

  const prevSharesRef = useRef(acceptedShares);
  const prevRejectedRef = useRef(minerStatus.rejectedShares);
  const prevStaleRef = useRef(minerStatus.staleShares ?? 0);
  const prevHeightRef = useRef(networkOverview?.blockHeight ?? 0);
  const lastBlockChangeAtRef = useRef<number>(0);
  const nextCoinIdRef = useRef(1);

  const [coins, setCoins] = useState<StackedCoin[]>([
    { id: 0, absIndex: 0, animateDrop: false },
  ]);
  const [reboundActive, setReboundActive] = useState(false);
  const [sealFlashActive, setSealFlashActive] = useState(false);
  const [rimShockwaves, setRimShockwaves] = useState<RimShockwaveItem[]>([]);
  const [rejectedFlashSeq, setRejectedFlashSeq] = useState(0);
  const [lastSharePill, setLastSharePill] = useState<ShareOutcomeEvent | null>(
    null
  );
  const [blockSeconds, setBlockSeconds] = useState(0);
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

  // Cancel any active particle loop immediately when hidden or in Console Focus Mode
  useEffect(() => {
    if (isHiddenOrMinimized || showRawLogs) {
      if (impactRafRef.current) {
        window.cancelAnimationFrame(impactRafRef.current);
        impactRafRef.current = 0;
      }
      impactParticlesRef.current = [];
      shockwavesRef.current = [];
    }
  }, [isHiddenOrMinimized, showRawLogs]);

  // Spawn an on-demand 180ms gold impact burst along the coin contact seam
  const triggerImpactBurst = (visibleSlotIndex: number) => {
    if (isHiddenOrMinimized || showRawLogs) return;
    const canvas = impactCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(200, rect.width);
    const height = Math.max(120, rect.height);
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Contact seam Y between newly landed top coin and coin beneath it
    const cx = width * 0.5;
    const coinVisOffsetFromBottom = 38;
    const seamBottomPx =
      Math.max(1, visibleSlotIndex) * COIN_STEP_PX - 12 + coinVisOffsetFromBottom;
    const seamY = Math.max(40, height - seamBottomPx);

    const count = 32;
    for (let i = 0; i < count; i++) {
      const dir = i % 2 === 0 ? -1 : 1;
      const spreadRatio = Math.random();
      impactParticlesRef.current.push({
        x: cx + dir * (20 + spreadRatio * 104),
        y: seamY + (Math.random() - 0.5) * 6,
        vx: dir * (2.6 + Math.random() * 4.6),
        vy: -1.1 - Math.random() * 2.6,
        r: 1.0 + Math.random() * 1.5,
        alpha: 0.92 + Math.random() * 0.08,
        color: SPARK_PALETTE[i % SPARK_PALETTE.length],
        trail: [],
      });
    }

    shockwavesRef.current.push({
      x: cx,
      y: seamY,
      flash: { rx: 92, ry: 15, alpha: 0.92 },
    });

    if (impactRafRef.current) return;

    const tick = () => {
      ctx.clearRect(0, 0, width, height);

      const nextWaves: { x: number; y: number; flash: ShockwaveFlash }[] = [];
      for (const w of shockwavesRef.current) {
        w.flash.rx += 4.6;
        w.flash.ry += 0.85;
        w.flash.alpha *= 0.86;
        if (w.flash.alpha > 0.03) {
          ctx.beginPath();
          ctx.ellipse(w.x, w.y, w.flash.rx, w.flash.ry, 0, 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(255, 243, 176, ${w.flash.alpha})`;
          ctx.lineWidth = 2.0;
          ctx.stroke();
          nextWaves.push(w);
        }
      }
      shockwavesRef.current = nextWaves;

      const nextParticles: ImpactParticle[] = [];
      for (const p of impactParticlesRef.current) {
        p.trail.push({ x: p.x, y: p.y });
        if (p.trail.length > 5) p.trail.shift();

        p.x += p.vx;
        p.y += p.vy;
        p.vx *= 0.965;
        p.vy += 0.17;
        p.alpha *= 0.93;
        if (p.alpha > 0.04) {
          // Glowing trail behind each spark
          for (let t = 0; t < p.trail.length; t++) {
            const pt = p.trail[t];
            const frac = ((t + 1) / p.trail.length) * p.alpha * 0.48;
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, p.r * 0.75, 0, Math.PI * 2);
            ctx.fillStyle = p.color;
            ctx.globalAlpha = frac;
            ctx.fill();
          }

          ctx.globalAlpha = p.alpha;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
          ctx.fillStyle = p.color;
          ctx.fill();
          ctx.globalAlpha = 1;
          nextParticles.push(p);
        }
      }
      impactParticlesRef.current = nextParticles;

      if (nextParticles.length > 0 || nextWaves.length > 0) {
        impactRafRef.current = window.requestAnimationFrame(tick);
      } else {
        impactRafRef.current = 0;
        ctx.clearRect(0, 0, width, height);
      }
    };

    impactRafRef.current = window.requestAnimationFrame(tick);
  };

  // Helper to update persistent top-right share status pill
  const emitShareOutcome = (kind: ShareOutcomeKind, text: string) => {
    const evt: ShareOutcomeEvent = {
      id: Date.now() + Math.random(),
      kind,
      text,
    };
    setLastSharePill(evt);
  };

  // State 1 transition: reset to 1 completely still base coin when Idle / Stopped / Paused
  useEffect(() => {
    if (!isMining || isPaused) {
      const freshId = nextCoinIdRef.current++;
      setCoins([{ id: freshId, absIndex: 0, animateDrop: false }]);
      setReboundActive(false);
      prevSharesRef.current = acceptedShares;
      prevRejectedRef.current = minerStatus.rejectedShares;
      prevStaleRef.current = minerStatus.staleShares ?? 0;
    }
  }, [isMining, isPaused]);

  // State 3 transition: Share Accepted -> Mint & Stack + 180ms Impact Burst + Infinite Conveyor
  useEffect(() => {
    if (!isMining || isPaused) {
      prevSharesRef.current = acceptedShares;
      return;
    }

    if (acceptedShares > prevSharesRef.current) {
      const delta = Math.min(3, acceptedShares - prevSharesRef.current);
      let finalTopAbs = 0;
      setCoins((prev) => {
        let next = [...prev];
        for (let i = 0; i < delta; i++) {
          const topAbs = next[next.length - 1]?.absIndex ?? 0;
          const newAbs = topAbs + 1;
          finalTopAbs = newAbs;
          next.push({
            id: nextCoinIdRef.current++,
            absIndex: newAbs,
            animateDrop: true,
          });
        }
        if (next.length > MAX_VISIBLE_COINS + 1) {
          next = next.slice(-(MAX_VISIBLE_COINS + 1));
        }
        return next;
      });

      const slotAfterScroll = Math.min(MAX_VISIBLE_COINS - 1, finalTopAbs);
      const seamBottomPx =
        Math.max(1, slotAfterScroll) * COIN_STEP_PX - 12 + 38;
      let reboundResetTimer: number | undefined;
      let sealFlashTimer: number | undefined;
      let shockRemoveTimer: number | undefined;
      const impactTimer = window.setTimeout(() => {
        const waveId = Date.now() + Math.random();
        setReboundActive(true);
        setSealFlashActive(true);
        setRimShockwaves((prev) => [
          ...prev.slice(-3),
          { id: waveId, bottomPx: seamBottomPx },
        ]);
        triggerImpactBurst(slotAfterScroll);
        reboundResetTimer = window.setTimeout(() => {
          setReboundActive(false);
        }, 160);
        sealFlashTimer = window.setTimeout(() => {
          setSealFlashActive(false);
        }, 350);
        shockRemoveTimer = window.setTimeout(() => {
          setRimShockwaves((prev) => prev.filter((item) => item.id !== waveId));
        }, 380);
      }, 170);

      emitShareOutcome("accepted", "Share Accepted");
      prevSharesRef.current = acceptedShares;
      return () => {
        window.clearTimeout(impactTimer);
        if (reboundResetTimer !== undefined) {
          window.clearTimeout(reboundResetTimer);
        }
        if (sealFlashTimer !== undefined) {
          window.clearTimeout(sealFlashTimer);
        }
        if (shockRemoveTimer !== undefined) {
          window.clearTimeout(shockRemoveTimer);
        }
      };
    }

    prevSharesRef.current = acceptedShares;
  }, [acceptedShares, isMining, isPaused, isHiddenOrMinimized, showRawLogs]);

  // Share Stale & Share Rejected events (no coin minted)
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
        setRejectedFlashSeq((s) => s + 1);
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

  // Track network block tip advances (used for both timer reset & stale race detection)
  useEffect(() => {
    const h = networkOverview?.blockHeight ?? 0;
    if (h > 0 && prevHeightRef.current > 0 && h > prevHeightRef.current) {
      lastBlockChangeAtRef.current = Date.now();
      setBlockSeconds(0);
      prevHeightRef.current = h;
      return;
    }
    if (h > 0) prevHeightRef.current = h;
  }, [networkOverview?.blockHeight]);

  // Live 1s block timer for Vertical Block Height Ruler (paused when hidden)
  useEffect(() => {
    if (isHiddenOrMinimized || showRawLogs) return;
    const id = window.setInterval(() => {
      setBlockSeconds((s) => (s + 1) % 600);
    }, 1000);
    return () => window.clearInterval(id);
  }, [isHiddenOrMinimized, showRawLogs]);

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
  const topAbsIndex = coins[coins.length - 1]?.absIndex ?? 0;
  const scrollSteps = Math.max(0, topAbsIndex - (MAX_VISIBLE_COINS - 1));
  const conveyorTranslateY = scrollSteps * COIN_STEP_PX;
  const visibleTopSlot = Math.min(MAX_VISIBLE_COINS - 1, topAbsIndex);

  const isActiveMinting = isMining && !isPaused;
  const pulseDuration =
    gpuMode === "max" ? "1.3s" : gpuMode === "balanced" ? "2.4s" : "3.6s";

  // Vertical-only bottom fade (top stays 100% black/opaque; bottom scrolling coins fade out smoothly)
  const bottomFadeMaskStyle: CSSProperties = {
    WebkitMaskImage:
      "linear-gradient(to bottom, black 0%, black 80%, transparent 100%)",
    maskImage: "linear-gradient(to bottom, black 0%, black 80%, transparent 100%)",
  };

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

      {/* Main Content Area (Leaves room on right for Chain Tip Ruler) */}
      <div className="relative z-10 flex flex-1 flex-col justify-between p-5 pr-36 sm:p-6 sm:pr-44">
        {/* Top Atmospheric Status Row + Latest Share Pill */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-[#07150F]/80 px-3.5 py-1 text-xs backdrop-blur-md">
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

          {lastSharePill && (
            <div
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-semibold backdrop-blur-md ${shareOutcomeClasses(lastSharePill.kind)}`}
            >
              <ShareOutcomeIcon kind={lastSharePill.kind} />
              <span>{lastSharePill.text}</span>
            </div>
          )}
        </div>

        {/* Upper Hero Hashrate Readout */}
        <div className="flex flex-col items-start pt-1">
          <span className="text-[11px] font-bold uppercase tracking-widest text-[#D4AF37]/90">
            {gpu ? gpu.model : "SealNet Home GPU Engine"}
          </span>

          <div className="mt-0.5 flex items-baseline gap-2.5">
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
                    ? "Your graphics card is securing the SealNet ledger and stacking minted shares below."
                    : "Click Start Mining in the cockpit dock on the left to put idle GPU power to work."}
          </p>

          {settingUpMiner && (
            <div className="mt-2.5 inline-flex items-center gap-2 rounded-xl border border-[#D4AF37]/35 bg-[#194232]/80 px-3.5 py-2 text-xs font-semibold text-[#F3E5AB]">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#D4AF37]" />
              <span>{settingUpMiner}</span>
            </div>
          )}
        </div>

        {/* Lower-Center Stage: Unclipped Wide Infinite Coin Stacker OR Friendly Error Card */}
        {friendlyError && !settingUpMiner ? (
          <div className="my-auto max-w-lg rounded-2xl border border-[#F59E0B]/45 bg-[#1C140A]/92 p-4 backdrop-blur-md">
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
          <div className="relative mt-auto flex w-full items-end justify-center pb-1 select-none">
            {/* Wide Stage (max-w-[460px]) gives left/right + top headroom so 360deg glows never clip */}
            <div
              className="relative flex w-full max-w-[460px] items-end justify-center"
              style={{ height: `${STAGE_HEIGHT_PX}px` }}
            >
              {/* External 360-degree Active Golden Aura (OUTSIDE overflow-hidden so zero top/side cutoff) */}
              {isActiveMinting && (
                <div
                  aria-hidden="true"
                  className="animate-sealnet-active-halo pointer-events-none absolute left-1/2 z-0 h-40 w-[390px] rounded-full blur-2xl"
                  style={
                    {
                      bottom: `${visibleTopSlot * COIN_STEP_PX + 70}px`,
                      "--sealnet-pulse-duration": pulseDuration,
                      background:
                        gpuMode === "max"
                          ? "radial-gradient(ellipse at center, rgba(245, 158, 11, 0.56) 0%, rgba(212, 175, 55, 0.24) 48%, rgba(14, 38, 29, 0) 76%)"
                          : "radial-gradient(ellipse at center, rgba(212, 175, 55, 0.44) 0%, rgba(212, 175, 55, 0.16) 52%, rgba(14, 38, 29, 0) 76%)",
                    } as CSSProperties
                  }
                />
              )}

              {/* Unclipped Soft Ambient Gold Pedestal Shadow */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute bottom-3 h-10 w-[76%] rounded-full blur-xl"
                style={{
                  background:
                    "radial-gradient(ellipse at center, rgba(212, 175, 55, 0.24) 0%, rgba(212, 175, 55, 0.08) 54%, rgba(14, 38, 29, 0) 78%)",
                }}
              />

              {/* Bright Golden Rim Shockwave Rings at Contact Seam (OUTSIDE overflow-hidden) */}
              {rimShockwaves.map((wave) => (
                <div
                  key={wave.id}
                  aria-hidden="true"
                  style={{ bottom: `${wave.bottomPx}px` }}
                  className="animate-sealnet-rim-shockwave pointer-events-none absolute left-1/2 z-20 h-11 w-[260px] rounded-[100%] border-2 border-[#FFF3B0] shadow-[0_0_22px_rgba(245,158,11,0.78)]"
                />
              ))}

              {/* Wide Vertical-Only Bottom-Faded Conveyor Stage (pt-16 + px-14 give full headroom) */}
              <div
                className="relative z-10 h-full w-full overflow-hidden px-14 pt-16"
                style={bottomFadeMaskStyle}
              >
                {/* Compression Rebound Wrapper (2px impact settle, toggled without remount) */}
                <div
                  className={`relative h-full w-full ${
                    reboundActive ? "animate-sealnet-stack-rebound" : ""
                  }`}
                >
                  {/* Infinite Stack Conveyor Track (+21px downward step past 14 coins) */}
                  <div
                    className="absolute inset-x-0 bottom-0 h-full transition-transform duration-500 ease-[cubic-bezier(0.22,1,0.36,1)]"
                    style={{
                      transform: `translate3d(0, ${conveyorTranslateY}px, 0)`,
                    }}
                  >
                    {coins.map((coin) => {
                      const isTopCoin = coin.absIndex === topAbsIndex;
                      const showRejectFlash = isTopCoin && rejectedFlashSeq > 0;
                      const showSealFlash = isTopCoin && sealFlashActive;
                      return (
                        <div
                          key={coin.id}
                          className="pointer-events-none absolute inset-x-0 flex items-center justify-center"
                          style={{
                            bottom: `${coin.absIndex * COIN_STEP_PX - 12}px`,
                            zIndex: coin.absIndex + 1,
                          }}
                        >
                          {/* State 3: Dropping Coin + Top Seal Impact Flash / Rejected Rim Flash */}
                          <div
                            className={`relative w-[528px] max-w-full ${
                              coin.animateDrop ? "animate-sealnet-coin-drop" : ""
                            }`}
                          >
                            <img
                              key={
                                showRejectFlash
                                  ? `rej-${rejectedFlashSeq}`
                                  : "steady"
                              }
                              src={sealnetCoin3d}
                              alt={
                                isTopCoin
                                  ? "Active SealNet Coin"
                                  : "Stacked SealNet Coin"
                              }
                              draggable={false}
                              className={`block h-auto w-full object-contain ${
                                showRejectFlash
                                  ? "animate-sealnet-rejected-rim"
                                  : showSealFlash
                                    ? "animate-sealnet-seal-flash"
                                    : isTopCoin && isActiveMinting
                                      ? "animate-sealnet-active-coin"
                                      : ""
                              }`}
                              style={
                                isTopCoin &&
                                isActiveMinting &&
                                !showRejectFlash &&
                                !showSealFlash
                                  ? ({
                                      "--sealnet-pulse-duration": pulseDuration,
                                    } as CSSProperties)
                                  : !showRejectFlash && !showSealFlash
                                    ? {
                                        filter:
                                          "drop-shadow(0 6px 12px rgba(0, 0, 0, 0.55))",
                                      }
                                    : undefined
                              }
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* On-Demand Gold Impact Burst Canvas Overlay */}
              <canvas
                ref={impactCanvasRef}
                className="pointer-events-none absolute inset-0 z-30 h-full w-full"
              />
            </div>
          </div>
        )}

        {/* Bottom Optional Raw Miner Console Drawer Toggle */}
        <div>
          <button
            type="button"
            onClick={onToggleRawLogs}
            className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-white/10 bg-[#07150F]/80 px-3.5 py-1.5 text-[11px] font-semibold text-[#CBD5E1] backdrop-blur-md transition-colors hover:border-[#D4AF37]/40 hover:text-[#F3E5AB]"
          >
            <Terminal className="h-3 w-3 text-[#D4AF37]" />
            <span>
              Show Raw Miner Console ({minerStatus.recentLogs.length})
            </span>
          </button>
        </div>
      </div>

      {/* Right-Edge Vertical Block Height Ruler */}
      <aside
        aria-label="Live Block Height Ruler"
        className="absolute top-0 right-0 bottom-0 z-20 flex w-32 flex-col justify-between border-l border-[#D4AF37]/15 bg-[#07150F]/80 px-3 py-4 backdrop-blur-md sm:w-40 sm:px-3.5"
      >
        <div>
          <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#D4AF37]">
            <Blocks className="h-3.5 w-3.5" />
            <span>Chain Tip</span>
          </div>
          <div className="mt-1 font-mono text-base font-extrabold text-[#F8FAFC] tabular-nums">
            {currentHeight > 0
              ? `#${currentHeight.toLocaleString()}`
              : "Syncing"}
          </div>
          <div className="mt-0.5 font-mono text-[11px] text-[#10B981] tabular-nums">
            {String(Math.floor(blockSeconds / 60)).padStart(2, "0")}:
            {String(blockSeconds % 60).padStart(2, "0")} / 60s
          </div>
        </div>

        {/* Vertical Ruler Ticks */}
        <div className="my-3 flex flex-1 flex-col justify-center gap-2.5 border-r border-white/15 pr-2.5">
          {rulerBlocks.length > 0 ? (
            rulerBlocks.map((blk) => {
              const isTip = blk === currentHeight;
              const isFuture = blk > currentHeight;
              return (
                <div
                  key={blk}
                  className="flex items-center justify-end gap-2 font-mono text-[11px] tabular-nums"
                >
                  <span
                    className={
                      isTip
                        ? "rounded bg-[#D4AF37] px-1.5 py-0.5 text-[11px] font-extrabold text-[#07150F]"
                        : isFuture
                          ? "text-[#94A3B8]/40"
                          : "text-[#CBD5E1]"
                    }
                  >
                    #{blk.toLocaleString()}
                  </span>
                  <span
                    className={`h-0.5 rounded-full ${
                      isTip
                        ? "w-3.5 bg-[#D4AF37]"
                        : isFuture
                          ? "w-1.5 bg-white/15"
                          : "w-2 bg-[#10B981]/55"
                    }`}
                  />
                </div>
              );
            })
          ) : (
            <div className="text-right font-mono text-[11px] text-[#94A3B8]">
              Waiting for tip...
            </div>
          )}
        </div>

        {/* Difficulty & Network Speed */}
        <div className="space-y-2 border-t border-white/10 pt-2.5 text-[11px]">
          <div>
            <div className="flex items-center gap-1 font-bold uppercase tracking-wider text-[#94A3B8]">
              <Activity className="h-3 w-3 text-[#10B981]" />
              <span>Difficulty</span>
            </div>
            <div className="mt-0.5 font-mono text-xs font-bold text-[#F8FAFC] tabular-nums">
              {networkOverview?.difficulty
                ? networkOverview.difficulty.toFixed(4)
                : "—"}
            </div>
          </div>

          <div>
            <div className="font-bold uppercase tracking-wider text-[#94A3B8]">
              Net Hashrate
            </div>
            <div className="mt-0.5 font-mono text-xs font-bold text-[#10B981] tabular-nums">
              {networkOverview?.networkHashrateMh
                ? `${networkOverview.networkHashrateMh.toFixed(2)} MH/s`
                : "—"}
            </div>
          </div>
        </div>
      </aside>
    </div>
  );
}
