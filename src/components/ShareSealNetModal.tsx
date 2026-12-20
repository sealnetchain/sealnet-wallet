import { useEffect, useState } from "react";
import {
  Check,
  Copy,
  ExternalLink,
  RotateCcw,
  Share2,
  Sparkles,
  X,
} from "lucide-react";
import { openExternalUrl } from "../lib/explorer-api";

interface ShareSealNetModalProps {
  open: boolean;
  isMining: boolean;
  hashrateMh: number;
  gpuNames: string[];
  onClose: () => void;
}

const SEALNET_WEBSITE_URL = "https://sealnetchain.tech";
const SEALNET_EXPLORER_URL = "https://explorer.sealnetchain.tech";
const SEALNET_DISCORD_URL = "https://discord.gg/DnXQ2NhKxv";
const DEFAULT_INVITE_MESSAGE =
  "Mining $SLNT (SealNet) on my GPU — ASIC-resistant KAWPOW, 5 SLNT block rewards, and zero .bat config files. 1-click mining + built-in non-custodial wallet in one app: https://sealnetchain.tech";

function encodeShareParam(value: string): string {
  return encodeURIComponent(value).replace(/'/g, "%27");
}

export function ShareSealNetModal({
  open,
  onClose,
}: ShareSealNetModalProps) {
  const [customMessage, setCustomMessage] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<
    "website" | "explorer" | "discord" | "message" | null
  >(null);

  const message = customMessage ?? DEFAULT_INVITE_MESSAGE;
  const isEdited =
    customMessage !== null && customMessage !== DEFAULT_INVITE_MESSAGE;

  useEffect(() => {
    if (!open) return;
    setCustomMessage(null);
    setCopiedKey(null);

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  async function copyToClipboard(
    text: string,
    key: "website" | "explorer" | "discord" | "message"
  ) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((cur) => (cur === key ? null : cur));
      }, 2000);
    } catch {
      // Ignore clipboard permission errors
    }
  }

  const encodedUrl = encodeShareParam(SEALNET_WEBSITE_URL);
  const encodedMessage = encodeShareParam(message);

  const socialChannels = [
    {
      id: "x",
      label: "X (Twitter)",
      href: `https://twitter.com/intent/tweet?text=${encodedMessage}`,
    },
    {
      id: "telegram",
      label: "Telegram",
      href: `https://t.me/share/url?url=${encodedUrl}&text=${encodedMessage}`,
    },
    {
      id: "whatsapp",
      label: "WhatsApp",
      href: `https://wa.me/?text=${encodedMessage}`,
    },
    {
      id: "reddit",
      label: "Reddit",
      href: `https://www.reddit.com/submit?url=${encodedUrl}&title=${encodedMessage}`,
    },
  ];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="share-sealnet-title"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative w-full max-w-[480px] overflow-hidden rounded-3xl border border-[#D4AF37]/35 bg-gradient-to-br from-[#0F2B20] via-[#0B1F17] to-[#07140F] p-5 text-[#F8FAFC] shadow-[0_24px_70px_rgba(0,0,0,0.72)]"
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Close Share SealNet"
          className="absolute top-4 right-4 flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-white/10 bg-[#081913] text-[#94A3B8] transition-colors hover:border-[#D4AF37]/40 hover:text-[#F8FAFC]"
        >
          <X className="h-4 w-4" />
        </button>

        {/* Header */}
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-2xl border border-[#F59E0B]/35 bg-[#194232] text-[#FBBF24]">
            <Share2 className="h-4 w-4" />
          </div>
          <div>
            <h2
              id="share-sealnet-title"
              className="text-lg font-semibold tracking-[-0.015em] text-[#F8FAFC]"
            >
              Share SealNet
            </h2>
            <p className="text-[13px] text-[#94A3B8]">
              Invite friends to mine $SLNT with SealNet Desktop
            </p>
          </div>
        </div>

        {/* Official Download Link + Quick-Copy Ecosystem Pills */}
        <div className="mt-4">
          <div className="text-xs font-semibold uppercase tracking-wider text-[#FBBF24]">
            Official Download Link
          </div>
          <div className="mt-1.5 flex items-center justify-between gap-2 rounded-2xl border border-[#D4AF37]/30 bg-[#081913] px-3.5 py-2.5">
            <span className="truncate font-mono text-[13px] text-[#F3E5AB]">
              {SEALNET_WEBSITE_URL}
            </span>
            <button
              type="button"
              onClick={() => void copyToClipboard(SEALNET_WEBSITE_URL, "website")}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-gradient-to-r from-[#F59E0B] to-[#FBBF24] px-3.5 py-1 text-xs font-extrabold text-[#081913] transition-opacity hover:opacity-95"
            >
              {copiedKey === "website" ? (
                <>
                  <Check className="h-3.5 w-3.5" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  <span>Copy Link</span>
                </>
              )}
            </button>
          </div>

          {/* Ecosystem Quick-Copy Pills */}
          <div className="mt-2 grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() =>
                void copyToClipboard(SEALNET_EXPLORER_URL, "explorer")
              }
              title={SEALNET_EXPLORER_URL}
              className="flex cursor-pointer items-center justify-between gap-2 rounded-xl border border-white/10 bg-[#081913] px-3 py-1.5 text-left transition-colors hover:border-[#D4AF37]/40"
            >
              <span className="truncate text-xs font-medium text-[#CBD5E1]">
                <strong className="text-[#F8FAFC]">Explorer:</strong>{" "}
                <span className="font-mono text-[11px] text-[#94A3B8]">
                  explorer.sealnetchain.tech
                </span>
              </span>
              {copiedKey === "explorer" ? (
                <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-bold text-[#10B981]">
                  <Check className="h-3 w-3" />
                  <span>Copied</span>
                </span>
              ) : (
                <Copy className="h-3.5 w-3.5 shrink-0 text-[#F59E0B]" />
              )}
            </button>

            <button
              type="button"
              onClick={() =>
                void copyToClipboard(SEALNET_DISCORD_URL, "discord")
              }
              title={SEALNET_DISCORD_URL}
              className="flex cursor-pointer items-center justify-between gap-2 rounded-xl border border-white/10 bg-[#081913] px-3 py-1.5 text-left transition-colors hover:border-[#D4AF37]/40"
            >
              <span className="truncate text-xs font-medium text-[#CBD5E1]">
                <strong className="text-[#F8FAFC]">Discord:</strong>{" "}
                <span className="font-mono text-[11px] text-[#94A3B8]">
                  discord.gg/DnXQ2NhKxv
                </span>
              </span>
              {copiedKey === "discord" ? (
                <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-bold text-[#10B981]">
                  <Check className="h-3 w-3" />
                  <span>Copied</span>
                </span>
              ) : (
                <Copy className="h-3.5 w-3.5 shrink-0 text-[#F59E0B]" />
              )}
            </button>
          </div>
        </div>

        {/* Editable Message Box */}
        <div className="mt-4">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[#94A3B8]">
              <Sparkles className="h-3.5 w-3.5 text-[#10B981]" />
              <span>Ready-to-Share Invite</span>
            </span>
            {isEdited && (
              <button
                type="button"
                onClick={() => setCustomMessage(null)}
                className="inline-flex cursor-pointer items-center gap-1 text-xs font-semibold text-[#FBBF24] hover:underline"
              >
                <RotateCcw className="h-3 w-3" />
                <span>Reset</span>
              </button>
            )}
          </div>

          {/* Editable Textarea */}
          <textarea
            rows={3}
            value={message}
            onChange={(e) => setCustomMessage(e.target.value)}
            aria-label="Invite message text"
            className="mt-2 w-full resize-none rounded-2xl border border-white/10 bg-[#081913] p-3 text-[13px] leading-relaxed text-[#E2E8F0] focus:border-[#F59E0B]/60 focus:outline-none"
          />

          <div className="mt-2 flex justify-end">
            <button
              type="button"
              onClick={() => void copyToClipboard(message, "message")}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-gradient-to-r from-[#F59E0B] to-[#FBBF24] px-4 py-1.5 text-[13px] font-extrabold text-[#081913] transition-opacity hover:opacity-95"
            >
              {copiedKey === "message" ? (
                <>
                  <Check className="h-3.5 w-3.5" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  <span>Copy Message</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* 2x2 Direct-Share Buttons */}
        <div className="mt-4">
          <div className="text-xs font-semibold uppercase tracking-wider text-[#94A3B8]">
            Share Directly
          </div>
          <div className="mt-2 grid grid-cols-2 gap-2.5">
            {socialChannels.map((channel) => (
              <button
                key={channel.id}
                type="button"
                onClick={() => void openExternalUrl(channel.href)}
                className="inline-flex h-10 cursor-pointer items-center justify-between rounded-2xl border border-[#D4AF37]/25 bg-[#194232]/75 px-3.5 text-[13px] font-semibold text-[#F8FAFC] transition-colors hover:border-[#F59E0B]/60 hover:bg-[#194232]"
              >
                <span>{channel.label}</span>
                <ExternalLink className="h-3.5 w-3.5 text-[#FBBF24]" />
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
