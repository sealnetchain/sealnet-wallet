import { Download, Loader2, RefreshCw, Sparkles, X } from "lucide-react";
import type { AppUpdate } from "../lib/updater";

interface UpdateModalProps {
  open: boolean;
  update: AppUpdate | null;
  installing: boolean;
  progressPct: number | null;
  error: string | null;
  onInstall: () => void;
  onDismiss: () => void;
}

export function UpdateModal({
  open,
  update,
  installing,
  progressPct,
  error,
  onInstall,
  onDismiss,
}: UpdateModalProps) {
  if (!open || !update) return null;

  const notes =
    update.body?.trim() ||
    "Includes performance improvements, miner tuning, and stability fixes.";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="sealnet-update-title"
      onClick={() => {
        if (!installing) onDismiss();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative w-full max-w-[460px] overflow-hidden rounded-3xl border border-[#D4AF37]/40 bg-gradient-to-br from-[#0F2B20] via-[#0B1F17] to-[#07140F] p-5 text-[#F8FAFC] shadow-[0_24px_70px_rgba(0,0,0,0.72)]"
      >
        {!installing && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Close Update Dialog"
            className="absolute top-4 right-4 flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-white/10 bg-[#081913] text-[#94A3B8] transition-colors hover:border-[#D4AF37]/40 hover:text-[#F8FAFC]"
          >
            <X className="h-4 w-4" />
          </button>
        )}

        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-2xl border border-[#F59E0B]/35 bg-[#194232] text-[#FBBF24]">
            <Sparkles className="h-4 w-4" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2
                id="sealnet-update-title"
                className="text-lg font-semibold tracking-[-0.015em] text-[#F8FAFC]"
              >
                Update Available
              </h2>
              <span className="rounded-full border border-[#F59E0B]/40 bg-[#F59E0B]/15 px-2.5 py-0.5 font-mono text-xs font-bold text-[#FBBF24]">
                v{update.version}
              </span>
            </div>
            <p className="text-xs text-[#94A3B8]">
              Current version: v{update.currentVersion}
            </p>
          </div>
        </div>

        {/* Release Notes */}
        <div className="mt-4">
          <div className="text-xs font-semibold uppercase tracking-wider text-[#94A3B8]">
            Release Notes
          </div>
          <div className="mt-1.5 max-h-36 overflow-y-auto whitespace-pre-wrap rounded-2xl border border-white/10 bg-[#081913] p-3 text-[13px] leading-relaxed text-[#CBD5E1]">
            {notes}
          </div>
        </div>

        {/* Download Progress */}
        {installing && (
          <div className="mt-4 rounded-2xl border border-[#D4AF37]/30 bg-[#081913] p-3">
            <div className="flex items-center justify-between text-xs font-semibold text-[#F3E5AB]">
              <span className="inline-flex items-center gap-1.5">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#F59E0B]" />
                <span>
                  {progressPct === 100
                    ? "Installing update & restarting..."
                    : "Stopping miner & downloading update..."}
                </span>
              </span>
              <span className="font-mono font-bold tabular-nums text-[#FBBF24]">
                {progressPct !== null ? `${progressPct}%` : "..."}
              </span>
            </div>
            <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-white/10">
              <div
                className="h-full rounded-full bg-gradient-to-r from-[#D4AF37] to-[#FBBF24] transition-all duration-200"
                style={{ width: `${progressPct ?? 35}%` }}
              />
            </div>
          </div>
        )}

        {error && (
          <div className="mt-3 rounded-xl border border-red-400/40 bg-[#2C1214] p-2.5 text-xs text-red-200">
            {error}
          </div>
        )}

        <div className="mt-5 flex items-center justify-end gap-2.5">
          {!installing && (
            <button
              type="button"
              onClick={onDismiss}
              className="cursor-pointer rounded-full border border-white/10 bg-[#081913] px-4 py-2 text-[13px] font-semibold text-[#CBD5E1] transition-colors hover:text-[#F8FAFC]"
            >
              Later
            </button>
          )}
          <button
            type="button"
            onClick={onInstall}
            disabled={installing}
            className="inline-flex cursor-pointer items-center gap-2 rounded-full bg-gradient-to-r from-[#F59E0B] to-[#FBBF24] px-5 py-2 text-[13px] font-extrabold text-[#081913] transition-opacity hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-70"
          >
            {installing ? (
              <>
                <RefreshCw className="h-4 w-4 animate-spin" />
                <span>Updating...</span>
              </>
            ) : (
              <>
                <Download className="h-4 w-4" />
                <span>Update &amp; Restart</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
