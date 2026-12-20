import {
  HardDriveDownload,
  Pickaxe,
  Sparkles,
  Wallet,
  X,
} from "lucide-react";

interface FirstRunWelcomeModalProps {
  visible: boolean;
  onCreateOrImportWallet: () => void;
  onRestoreBackupJson?: () => void;
  onDismiss: () => void;
}

export function FirstRunWelcomeModal({
  visible,
  onCreateOrImportWallet,
  onRestoreBackupJson,
  onDismiss,
}: FirstRunWelcomeModalProps) {
  if (!visible) return null;

  const steps = [
    {
      num: "1",
      title: "1. Create or Import Wallet",
      body: "Generate a fresh 12-word self-custody wallet in 30 seconds or restore your existing S... address.",
      icon: Wallet,
      accent: "text-[#D4AF37] bg-[#D4AF37]/15 border-[#D4AF37]/30",
    },
    {
      num: "2",
      title: "2. Save Encrypted USB Backup",
      body: "Export an encrypted backup file to a USB stick or local folder so your keys stay safe forever.",
      icon: HardDriveDownload,
      accent: "text-[#10B981] bg-[#10B981]/15 border-[#10B981]/30",
    },
    {
      num: "3",
      title: "3. Click Start Mining",
      body: "Put your graphics card to work automatically and watch $SLNT stream directly to your Treasury.",
      icon: Pickaxe,
      accent: "text-[#F59E0B] bg-[#F59E0B]/15 border-[#F59E0B]/30",
    },
  ];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="welcome-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
    >
      <div className="relative w-full max-w-2xl overflow-hidden rounded-3xl border border-[#D4AF37]/35 bg-gradient-to-br from-[#123125] via-[#0B1F17] to-[#07140F] p-6 shadow-[0_24px_70px_rgba(0,0,0,0.65)]">
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss welcome guide"
          className="absolute top-5 right-5 flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-white/10 bg-[#081913]/80 text-[#94A3B8] transition-colors hover:border-[#D4AF37]/40 hover:text-[#F8FAFC]"
        >
          <X className="h-4 w-4" />
        </button>

        <div className="inline-flex items-center gap-2 rounded-full border border-[#D4AF37]/35 bg-[#D4AF37]/15 px-3 py-1 text-[11px] font-bold uppercase tracking-wider text-[#F3E5AB]">
          <Sparkles className="h-3.5 w-3.5 text-[#F59E0B]" />
          <span>Welcome to SealNet Desktop</span>
        </div>

        <h2
          id="welcome-modal-title"
          className="mt-3 text-2xl font-semibold tracking-[-0.015em] text-[#F8FAFC]"
        >
          Start Earning $SLNT in 3 Simple Steps
        </h2>
        <p className="mt-1 text-xs leading-relaxed text-[#CBD5E1]/90">
          Your wallet and keys never leave this PC. Set up your vault once, then mine with a single click.
        </p>

        <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-3">
          {steps.map((step) => {
            const Icon = step.icon;
            return (
              <div
                key={step.num}
                className="flex flex-col justify-between rounded-2xl border border-white/10 bg-[#07150F]/85 p-4"
              >
                <div>
                  <div
                    className={`inline-flex h-9 w-9 items-center justify-center rounded-xl border ${step.accent}`}
                  >
                    <Icon className="h-4 w-4" />
                  </div>
                  <h3 className="mt-3 text-xs font-semibold tracking-[-0.015em] text-[#F8FAFC]">
                    {step.title}
                  </h3>
                  <p className="mt-1.5 text-[11px] leading-relaxed text-[#CBD5E1]/85">
                    {step.body}
                  </p>
                </div>
              </div>
            );
          })}
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-4">
          <button
            type="button"
            onClick={onDismiss}
            className="cursor-pointer rounded-full border border-white/15 bg-[#081913] px-4 py-2 text-xs font-semibold text-[#CBD5E1] transition-colors hover:border-[#D4AF37]/40 hover:text-[#F8FAFC]"
          >
            Dismiss
          </button>

          <div className="flex flex-wrap items-center gap-2.5">
            {onRestoreBackupJson && (
              <button
                type="button"
                onClick={onRestoreBackupJson}
                className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-[#10B981]/45 bg-[#194232]/75 px-4 py-2.5 text-xs font-bold text-[#F8FAFC] transition-colors hover:bg-[#194232]"
              >
                <HardDriveDownload className="h-3.5 w-3.5 text-[#10B981]" />
                <span>Restore Backup (.json)</span>
              </button>
            )}

            <button
              type="button"
              onClick={onCreateOrImportWallet}
              className="inline-flex cursor-pointer items-center gap-2 rounded-full bg-gradient-to-r from-[#D4AF37] to-[#F59E0B] px-6 py-2.5 text-xs font-extrabold text-[#081913] shadow-[0_0_24px_rgba(245,158,11,0.35)] hover:brightness-105"
            >
              <Wallet className="h-4 w-4" />
              <span>Create or Import Wallet →</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
