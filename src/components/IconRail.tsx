import {
  ArrowLeftRight,
  History,
  LayoutDashboard,
  Lock,
  Settings,
  Share2,
} from "lucide-react";

export type NavView = "dashboard" | "transfer" | "activity";

interface IconRailProps {
  activeView: NavView;
  settingsOpen: boolean;
  shareOpen?: boolean;
  walletUnlocked: boolean;
  onSelectView: (view: NavView) => void;
  onOpenShare: () => void;
  onOpenSettings: () => void;
  onLockWallet: () => void;
}

export function IconRail({
  activeView,
  settingsOpen,
  shareOpen = false,
  walletUnlocked,
  onSelectView,
  onOpenShare,
  onOpenSettings,
  onLockWallet,
}: IconRailProps) {
  const navItems: {
    id: NavView;
    label: string;
    icon: typeof LayoutDashboard;
  }[] = [
    {
      id: "dashboard",
      label: "Dashboard (Mine & Wallet)",
      icon: LayoutDashboard,
    },
    { id: "transfer", label: "Send / Receive", icon: ArrowLeftRight },
    { id: "activity", label: "Transactions & Explorer", icon: History },
  ];

  return (
    <aside
      aria-label="Primary Navigation"
      className="flex w-[64px] shrink-0 flex-col items-center justify-between border-r border-[#D4AF37]/15 bg-[#081913]/95 py-4 backdrop-blur-xl"
    >
      {/* Top SealNet Emblem + Nav */}
      <div className="flex flex-col items-center gap-6">
        <button
          type="button"
          onClick={() => onSelectView("dashboard")}
          title="SealNet Desktop"
          className="flex h-11 w-11 cursor-pointer items-center justify-center rounded-2xl border border-[#D4AF37]/30 bg-[#194232]/70 p-1.5 transition-transform hover:scale-105"
        >
          <img
            src="/seal_net_logo.png"
            alt="SealNet"
            className="h-full w-full object-contain"
          />
        </button>

        <nav className="flex flex-col items-center gap-3">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeView === item.id && !settingsOpen;
            return (
              <button
                key={item.id}
                type="button"
                title={item.label}
                aria-label={item.label}
                onClick={() => onSelectView(item.id)}
                className={`group relative flex h-12 w-12 cursor-pointer items-center justify-center rounded-2xl transition-all ${
                  active
                    ? "bg-[#194232] text-[#D4AF37] ring-1 ring-[#D4AF37]/50 shadow-[0_0_18px_rgba(212,175,55,0.2)]"
                    : "text-[#94A3B8] hover:bg-[#194232]/40 hover:text-[#F8FAFC]"
                }`}
              >
                <Icon className="h-5 w-5" />
              </button>
            );
          })}
        </nav>
      </div>

      {/* Bottom: Share + Lock + Pinned Settings */}
      <div className="flex flex-col items-center gap-3">
        <button
          type="button"
          title="Share SealNet"
          aria-label="Share SealNet"
          onClick={onOpenShare}
          className={`flex h-11 w-11 cursor-pointer items-center justify-center rounded-2xl transition-all ${
            shareOpen
              ? "bg-[#194232] text-[#D4AF37] ring-1 ring-[#D4AF37]/50"
              : "text-[#94A3B8] hover:bg-[#194232]/40 hover:text-[#D4AF37]"
          }`}
        >
          <Share2 className="h-5 w-5" />
        </button>

        {walletUnlocked && (
          <button
            type="button"
            title="Lock Wallet"
            aria-label="Lock Wallet"
            onClick={onLockWallet}
            className="flex h-11 w-11 cursor-pointer items-center justify-center rounded-2xl text-[#94A3B8] transition-colors hover:bg-[#194232]/40 hover:text-[#F59E0B]"
          >
            <Lock className="h-5 w-5" />
          </button>
        )}

        <button
          type="button"
          title="Settings"
          aria-label="Settings"
          onClick={onOpenSettings}
          className={`flex h-12 w-12 cursor-pointer items-center justify-center rounded-2xl transition-all ${
            settingsOpen
              ? "bg-[#D4AF37] text-[#081913]"
              : "text-[#94A3B8] hover:bg-[#194232]/40 hover:text-[#F8FAFC]"
          }`}
        >
          <Settings className="h-5 w-5" />
        </button>
      </div>
    </aside>
  );
}
