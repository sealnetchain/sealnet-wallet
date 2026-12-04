import { useState } from "react";
import { MonitorDown, Power, X } from "lucide-react";

interface CloseConfirmModalProps {
  open: boolean;
  isMining: boolean;
  onHideToTray: (rememberChoice: boolean) => void;
  onFullExit: (rememberChoice: boolean) => void;
  onCancel: () => void;
}

export function CloseConfirmModal({
  open,
  isMining,
  onHideToTray,
  onFullExit,
  onCancel,
}: CloseConfirmModalProps) {
  const [rememberChoice, setRememberChoice] = useState(false);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="close-confirm-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      onClick={onCancel}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative w-full max-w-md overflow-hidden rounded-3xl border border-[#D4AF37]/35 bg-gradient-to-br from-[#123125] via-[#0B1F17] to-[#07140F] p-6 text-[#F8FAFC] shadow-[0_24px_70px_rgba(0,0,0,0.7)]"
      >
        <button
          type="button"
          onClick={onCancel}
          aria-label="Cancel closing SealNet Desktop"
          className="absolute top-4 right-4 flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-white/10 bg-[#081913]/80 text-[#94A3B8] transition-colors hover:border-[#D4AF37]/40 hover:text-[#F8FAFC]"
        >
          <X className="h-4 w-4" />
        </button>

        <h2
          id="close-confirm-title"
          className="text-lg font-semibold tracking-[-0.015em] text-[#F8FAFC]"
        >
          Close SealNet Desktop?
        </h2>
        <p className="mt-1.5 text-xs leading-relaxed text-[#CBD5E1]/90">
          {isMining
            ? "Your GPU is currently mining $SLNT. Keep it running quietly in the Windows System Tray, or stop the miner and exit completely."
            : "Hide SealNet Desktop to the Windows System Tray for quick access, or exit the application completely."}
        </p>

        <label className="mt-4 flex cursor-pointer items-start gap-2.5 rounded-2xl border border-white/10 bg-[#07150F]/80 p-3 text-xs text-[#CBD5E1]">
          <input
            type="checkbox"
            checked={rememberChoice}
            onChange={(e) => setRememberChoice(e.target.checked)}
            className="mt-0.5 h-4 w-4 shrink-0 accent-[#D4AF37]"
          />
          <span>
            <strong className="font-semibold text-[#F8FAFC]">
              Remember my choice
            </strong>
            <span className="block text-[11px] text-[#94A3B8]">
              You can change this anytime in Settings → General.
            </span>
          </span>
        </label>

        <div className="mt-5 grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={() => onHideToTray(rememberChoice)}
            className="inline-flex h-10 cursor-pointer items-center justify-center gap-2 rounded-full border border-[#10B981]/45 bg-[#194232]/85 px-4 text-xs font-bold text-[#F8FAFC] transition-colors hover:bg-[#1f523e]"
          >
            <MonitorDown className="h-4 w-4 text-[#10B981]" />
            <span>Hide to Tray</span>
          </button>

          <button
            type="button"
            onClick={() => onFullExit(rememberChoice)}
            className="inline-flex h-10 cursor-pointer items-center justify-center gap-2 rounded-full bg-gradient-to-r from-[#D4AF37] to-[#F59E0B] px-4 text-xs font-extrabold text-[#081913] shadow-[0_0_20px_rgba(245,158,11,0.3)] transition-all hover:brightness-105"
          >
            <Power className="h-4 w-4" />
            <span>Full Exit</span>
          </button>
        </div>
      </div>
    </div>
  );
}
