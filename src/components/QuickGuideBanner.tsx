import { CheckCircle2, Pickaxe, Sparkles, Wallet, X } from "lucide-react";

interface QuickGuideBannerProps {
  visible: boolean;
  hasWallet: boolean;
  onDismiss: () => void;
}

export function QuickGuideBanner({
  visible,
  hasWallet,
  onDismiss,
}: QuickGuideBannerProps) {
  if (!visible) return null;

  const steps = [
    {
      num: "1",
      title: "Step 1 — Your Wallet is Ready",
      body: "Your personal SealNet address is created and saved safely on this PC.",
      icon: Wallet,
      done: hasWallet,
    },
    {
      num: "2",
      title: 'Step 2 — Click "Start Mining"',
      body: "Your graphics card automatically earns SLNT coins in the background.",
      icon: Pickaxe,
      done: false,
    },
    {
      num: "3",
      title: "Step 3 — Track & Spend",
      body: "Watch your earned coins grow live and view them anytime in My Wallet.",
      icon: Sparkles,
      done: false,
    },
  ];

  return (
    <div className="mb-5 rounded-3xl border border-[#D4AF37]/25 bg-gradient-to-r from-[#194232]/65 via-[#0D131B] to-[#0D131B] p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span className="rounded-full bg-[#F59E0B]/15 px-3 py-1 text-xs font-bold text-[#F59E0B]">
            How It Works
          </span>
          <span className="text-sm font-semibold text-[#CBD5E1]">
            Start earning SLNT from home in 3 simple steps
          </span>
        </div>

        <button
          type="button"
          onClick={onDismiss}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-white/15 bg-[#090D12] px-4 py-1.5 text-sm font-semibold text-[#F3E5AB] transition-colors hover:border-[#D4AF37]/50 hover:bg-[#111822]"
        >
          <span>Got it</span>
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="mt-4 grid grid-cols-1 gap-3.5 md:grid-cols-3">
        {steps.map((step) => {
          const Icon = step.icon;
          return (
            <div
              key={step.num}
              className="flex items-start gap-3 rounded-2xl border border-white/[0.08] bg-[#090D12]/80 p-4"
            >
              <div
                className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                  step.done
                    ? "bg-[#10B981]/20 text-[#10B981]"
                    : "bg-[#194232] text-[#D4AF37]"
                }`}
              >
                {step.done ? (
                  <CheckCircle2 className="h-4.5 w-4.5" />
                ) : (
                  <Icon className="h-4.5 w-4.5" />
                )}
              </div>
              <div>
                <div className="text-sm font-semibold tracking-[-0.015em] text-[#F8FAFC]">
                  {step.title}
                </div>
                <p className="mt-1 text-xs leading-relaxed text-[#CBD5E1]/85">
                  {step.body}
                </p>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
