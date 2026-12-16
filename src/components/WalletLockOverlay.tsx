import React, { useEffect, useRef, useState } from "react";
import { AlertTriangle, Lock, Trash2, Unlock, X } from "lucide-react";
import {
  clearEncryptedVault,
  decryptWalletSecret,
  type EncryptedVault,
} from "../lib/crypto-vault";
import {
  deriveWalletFromMnemonic,
  deriveWalletFromWif,
} from "../lib/sealnet-network";
import type { ActiveWalletSession } from "./WalletTab";

interface WalletLockOverlayProps {
  storedVault: EncryptedVault;
  minerRunning: boolean;
  minerPaused: boolean;
  onUnlocked: (wallet: ActiveWalletSession) => void;
  onResetComplete: () => void;
}

function maskVaultAddress(address: string): string {
  const trimmed = address.trim();
  if (trimmed.length <= 6) return trimmed;
  return `${trimmed.slice(0, 1)}...${trimmed.slice(-4)}`;
}

export function WalletLockOverlay({
  storedVault,
  minerRunning,
  minerPaused,
  onUnlocked,
  onResetComplete,
}: WalletLockOverlayProps) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const passwordInputRef = useRef<HTMLInputElement | null>(null);

  const [resetModalOpen, setResetModalOpen] = useState(false);
  const [resetConfirmInput, setResetConfirmInput] = useState("");
  const [resetError, setResetError] = useState<string | null>(null);
  const [resetBusy, setResetBusy] = useState(false);

  useEffect(() => {
    passwordInputRef.current?.focus();
  }, [storedVault.address]);

  const minerPillLabel = minerPaused
    ? "Miner Paused"
    : minerRunning
      ? "Miner Active"
      : "Miner Idle";

  async function handleUnlock(e: React.FormEvent) {
    e.preventDefault();
    if (!password) {
      setError("Enter your wallet passphrase to unlock.");
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const plain = await decryptWalletSecret(storedVault, password);
      const derived =
        plain.kind === "mnemonic"
          ? deriveWalletFromMnemonic(plain.secret, plain.derivationPath)
          : deriveWalletFromWif(plain.secret);
      setPassword("");
      onUnlocked({
        address: derived.address,
        wif: derived.wif,
        kind: plain.kind,
        secret: plain.secret,
        derivationPath: derived.derivationPath,
      });
    } catch (err) {
      setError(
        err instanceof Error && err.message
          ? err.message
          : "Incorrect wallet passphrase."
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmReset(e: React.FormEvent) {
    e.preventDefault();
    setResetError(null);
    const input = resetConfirmInput;
    const isKeywordReset = input.trim() === "RESET";

    setResetBusy(true);
    try {
      if (!isKeywordReset) {
        if (!input) {
          setResetError(
            "Enter your current wallet passphrase or type RESET to wipe this vault."
          );
          return;
        }
        try {
          await decryptWalletSecret(storedVault, input);
        } catch {
          setResetError(
            "Incorrect passphrase. Enter your wallet passphrase or type RESET."
          );
          return;
        }
      }

      await clearEncryptedVault(storedVault.address);
      setResetConfirmInput("");
      setResetModalOpen(false);
      onResetComplete();
    } finally {
      setResetBusy(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Unlock SealNet Wallet"
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#06130e] p-4"
    >
      <div className="w-full max-w-md rounded-3xl border border-[#D4AF37]/30 bg-[#0E261D] p-7 shadow-2xl">
        <div className="flex items-center justify-between gap-3">
          <div className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-[#081913] px-3 py-1 text-[11px] font-semibold text-[#CBD5E1]">
            <span
              className={`h-2 w-2 rounded-full ${
                minerPaused
                  ? "bg-[#F59E0B]"
                  : minerRunning
                    ? "bg-[#10B981]"
                    : "bg-[#64748B]"
              }`}
            />
            <span>{minerPillLabel}</span>
          </div>

          <span className="font-mono text-xs font-semibold text-[#F3E5AB]">
            {maskVaultAddress(storedVault.address)}
          </span>
        </div>

        <div className="mt-6 flex items-center gap-3.5">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-[#D4AF37]/30 bg-[#194232] text-[#D4AF37]">
            <Lock className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-xl font-semibold tracking-[-0.015em] text-[#F8FAFC]">
              Wallet Locked
            </h1>
            <p className="text-xs text-[#94A3B8]">
              Enter your passphrase to unlock SealNet Desktop.
            </p>
          </div>
        </div>

        <form onSubmit={(e) => void handleUnlock(e)} className="mt-6 space-y-4">
          <div>
            <label
              htmlFor="wallet-lock-passphrase"
              className="block text-xs font-semibold text-[#CBD5E1]"
            >
              Wallet Passphrase
            </label>
            <input
              id="wallet-lock-passphrase"
              ref={passwordInputRef}
              type="password"
              autoFocus
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (error) setError(null);
              }}
              placeholder="Enter your passphrase..."
              className="mt-1.5 h-11 w-full rounded-xl border border-white/10 bg-[#081913] px-3.5 text-sm text-[#F8FAFC] placeholder-[#64748B] focus:border-[#D4AF37] focus:outline-none"
            />
          </div>

          {error && (
            <div className="flex items-center gap-2 rounded-xl border border-red-400/35 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-200">
              <AlertTriangle className="h-4 w-4 shrink-0 text-red-300" />
              <span>{error}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={busy}
            className="inline-flex h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-full bg-[#D4AF37] px-6 text-sm font-extrabold text-[#081913] transition-colors hover:bg-[#F59E0B] disabled:opacity-60"
          >
            <Unlock className="h-4 w-4" />
            <span>{busy ? "Unlocking..." : "Unlock Wallet"}</span>
          </button>
        </form>

        <div className="mt-5 flex items-center justify-between border-t border-white/10 pt-4">
          <span className="text-[11px] text-[#94A3B8]">
            AES-256-GCM Non-Custodial Vault
          </span>
          <button
            type="button"
            onClick={() => {
              setResetConfirmInput("");
              setResetError(null);
              setResetModalOpen(true);
            }}
            className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-[#94A3B8] transition-colors hover:text-red-300"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Switch / Reset Wallet</span>
          </button>
        </div>
      </div>

      {resetModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
          <div className="w-full max-w-md rounded-3xl border border-red-400/35 bg-[#0E261D] p-6 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5 text-red-200">
                <AlertTriangle className="h-5 w-5 text-red-400" />
                <h2 className="text-base font-semibold text-[#F8FAFC]">
                  Switch or Reset Local Wallet?
                </h2>
              </div>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setResetModalOpen(false)}
                className="cursor-pointer rounded-full p-1 text-[#94A3B8] hover:bg-white/10 hover:text-[#F8FAFC]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p className="mt-3 text-xs leading-relaxed text-[#CBD5E1]">
              This permanently removes your encrypted vault and OS keychain entry
              from this PC. Unbacked-up funds cannot be recovered without your
              12-word recovery phrase or WIF key.
            </p>

            <form
              onSubmit={(e) => void handleConfirmReset(e)}
              className="mt-4 space-y-3"
            >
              <div>
                <label className="block text-xs font-semibold text-[#CBD5E1]">
                  Current Passphrase (or type{" "}
                  <span className="font-mono text-red-300">RESET</span>)
                </label>
                <input
                  type="password"
                  value={resetConfirmInput}
                  onChange={(e) => {
                    setResetConfirmInput(e.target.value);
                    if (resetError) setResetError(null);
                  }}
                  placeholder="Enter passphrase or RESET..."
                  className="mt-1.5 h-10 w-full rounded-xl border border-white/10 bg-[#081913] px-3 text-sm text-[#F8FAFC] focus:border-red-400 focus:outline-none"
                />
              </div>

              {resetError && (
                <div className="flex items-center gap-2 rounded-xl border border-red-400/35 bg-red-500/10 px-3 py-2 text-xs text-red-200">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-red-300" />
                  <span>{resetError}</span>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setResetModalOpen(false)}
                  className="cursor-pointer rounded-full border border-white/15 px-4 py-2 text-xs font-semibold text-[#CBD5E1] hover:bg-white/5"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={resetBusy}
                  className="cursor-pointer rounded-full bg-red-500 px-5 py-2 text-xs font-extrabold text-white hover:bg-red-600 disabled:opacity-60"
                >
                  {resetBusy ? "Resetting..." : "Confirm Reset"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
