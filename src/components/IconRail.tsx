import type { ComponentType } from "react";
import {
  ArrowLeftRight,
  History,
  Lock,
  Settings,
  Share2,
} from "lucide-react";

export type NavView = "dashboard" | "transfer" | "activity";

function MiningDashboardIcon({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.85}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      {/* Pickaxe handle & curved blade */}
      <path d="M6.2 10.6 12.4 4.4" />
      <path d="M11.6 3.5 13.7 5.6" />
      <path d="M8.5 2.6c3.8.5 6.8 3.5 7.9 8.4" />
      {/* Folder / vault container (bottom-left) */}
      <path d="M2.8 14.2c0-.9.7-1.6 1.6-1.6h2.7l1.3 1.2h3.1c.6 0 1 .4 1 1v4.7c0 .8-.7 1.5-1.5 1.5H4.4c-.9 0-1.6-.7-1.6-1.6v-5.2Z" />
      {/* Stacked ledger / node cylinder (bottom-right) */}
      <ellipse cx="16.8" cy="12.9" rx="4.4" ry="1.7" />
      <path d="M12.4 12.9v6.4c0 .9 2 1.7 4.4 1.7s4.4-.8 4.4-1.7v-6.4" />
      <path d="M12.4 16.1c0 .9 2 1.7 4.4 1.7s4.4-.8 4.4-1.7" />
      <circle cx="17.8" cy="14.9" r="0.55" fill="currentColor" stroke="none" />
      <circle cx="19.5" cy="14.6" r="0.55" fill="currentColor" stroke="none" />
    </svg>
  );
}

interface IconRailProps {
  activeView: NavView;
  settingsOpen: boolean;
  shareOpen?: boolean;
  walletUnlocked: boolean;
  walletConfigured?: boolean;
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
  walletConfigured = true,
  onSelectView,
  onOpenShare,
  onOpenSettings,
  onLockWallet,
}: IconRailProps) {
  const navItems: {
    id: NavView;
    label: string;
    icon: ComponentType<{ className?: string }>;
  }[] = [
    {
      id: "dashboard",
      label: "Dashboard (Mine & Wallet)",
      icon: MiningDashboardIcon,
    },
    { id: "transfer", label: "Send / Receive", icon: ArrowLeftRight },
    { id: "activity", label: "Transactions & Explorer", icon: History },
  ];

  return (
    <aside
      aria-label="Primary Navigation"
      className="flex w-[64px] shrink-0 flex-col items-center justify-between border-r border-[#D4AF37]/15 bg-[#081913]/[0.96] py-4"
    >
      {/* Top SealNet Emblem + Nav */}
      <div className="flex flex-col items-center gap-6">
        <button
          type="button"
          disabled={!walletConfigured}
          onClick={() => onSelectView("dashboard")}
          title={
            walletConfigured
              ? "SealNet Desktop"
              : "Set up or restore a wallet first"
          }
          className={`flex h-11 w-11 items-center justify-center rounded-2xl border border-[#D4AF37]/30 bg-[#194232]/70 p-1.5 transition-transform ${
            walletConfigured
              ? "cursor-pointer hover:scale-105"
              : "cursor-not-allowed opacity-50"
          }`}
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
            const isDisabled = !walletConfigured && item.id !== "transfer";
            return (
              <button
                key={item.id}
                type="button"
                disabled={isDisabled}
                title={
                  isDisabled
                    ? "Set up or restore a wallet first"
                    : item.label
                }
                aria-label={item.label}
                onClick={() => {
                  if (!isDisabled) onSelectView(item.id);
                }}
                className={`group relative flex h-12 w-12 items-center justify-center rounded-2xl transition-all ${
                  isDisabled
                    ? "cursor-not-allowed text-[#64748B] opacity-30"
                    : active
                      ? "cursor-pointer bg-[#194232] text-[#D4AF37] ring-1 ring-[#D4AF37]/50 shadow-[0_0_18px_rgba(212,175,55,0.2)]"
                      : "cursor-pointer text-[#94A3B8] hover:bg-[#194232]/40 hover:text-[#F8FAFC]"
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
          disabled={!walletConfigured}
          title={
            walletConfigured
              ? "Settings"
              : "Set up or restore a wallet first"
          }
          aria-label="Settings"
          onClick={() => {
            if (walletConfigured) onOpenSettings();
          }}
          className={`flex h-12 w-12 items-center justify-center rounded-2xl transition-all ${
            !walletConfigured
              ? "cursor-not-allowed text-[#64748B] opacity-30"
              : settingsOpen
                ? "cursor-pointer bg-[#D4AF37] text-[#081913]"
                : "cursor-pointer text-[#94A3B8] hover:bg-[#194232]/40 hover:text-[#F8FAFC]"
          }`}
        >
          <Settings className="h-5 w-5" />
        </button>
      </div>
    </aside>
  );
}
