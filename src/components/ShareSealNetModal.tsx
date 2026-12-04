import { useEffect, useState } from "react";
import { Check, Copy, ExternalLink, Share2, Sparkles, X } from "lucide-react";
import { openExternalUrl } from "../lib/explorer-api";

interface ShareSealNetModalProps {
  open: boolean;
  onClose: () => void;
}

const SEALNET_WEBSITE_URL = "https://sealnetchain.tech";
const SEALNET_INVITE_BLURB =
  "Mining $SLNT on SealNet Desktop — 1-click GPU mining with a built-in non-custodial wallet. Download it at https://sealnetchain.tech";

function encodeShareParam(value: string): string {
  return encodeURIComponent(value).replace(/'/g, "%27");
}

export function ShareSealNetModal({ open, onClose }: ShareSealNetModalProps) {
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [copiedBlurb, setCopiedBlurb] = useState(false);

  useEffect(() => {
    if (!open) return;
    setCopiedUrl(false);
    setCopiedBlurb(false);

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
    setter: (value: boolean) => void
  ) {
    try {
      await navigator.clipboard.writeText(text);
      setter(true);
      window.setTimeout(() => setter(false), 2000);
    } catch {
      // Ignore clipboard permission errors
    }
  }

  const encodedUrl = encodeShareParam(SEALNET_WEBSITE_URL);
  const encodedBlurb = encodeShareParam(SEALNET_INVITE_BLURB);
  const encodedBlurbSummary = encodeShareParam(
    "Mining $SLNT on SealNet Desktop — 1-click GPU mining with a built-in non-custodial wallet."
  );

  const socialChannels = [
    {
      id: "x",
      label: "X (Twitter)",
      href: `https://twitter.com/intent/tweet?text=${encodedBlurb}`,
    },
    {
      id: "telegram",
      label: "Telegram",
      href: `https://t.me/share/url?url=${encodedUrl}&text=${encodedBlurbSummary}`,
    },
    {
      id: "whatsapp",
      label: "WhatsApp",
      href: `https://wa.me/?text=${encodedBlurb}`,
    },
    {
      id: "reddit",
      label: "Reddit",
      href: `https://www.reddit.com/submit?url=${encodedUrl}&title=${encodeShareParam(
        "Mining $SLNT on SealNet Desktop — 1-Click GPU Miner & Wallet"
      )}`,
    },
  ];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="share-sealnet-title"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative w-full max-w-md overflow-hidden rounded-3xl border border-[#D4AF37]/35 bg-gradient-to-br from-[#123125] via-[#0B1F17] to-[#07140F] p-6 text-[#F8FAFC] shadow-[0_24px_70px_rgba(0,0,0,0.72)]"
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Close Share SealNet"
          className="absolute top-4 right-4 flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-white/10 bg-[#081913]/80 text-[#94A3B8] transition-colors hover:border-[#D4AF37]/40 hover:text-[#F8FAFC]"
        >
          <X className="h-4 w-4" />
        </button>

        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-2xl border border-[#D4AF37]/30 bg-[#194232] text-[#D4AF37]">
            <Share2 className="h-4 w-4" />
          </div>
          <div>
            <h2
              id="share-sealnet-title"
              className="text-lg font-semibold tracking-[-0.015em] text-[#F8FAFC]"
            >
              Share SealNet
            </h2>
            <p className="text-xs text-[#94A3B8]">
              Invite friends to mine $SLNT with SealNet Desktop
            </p>
          </div>
        </div>

        {/* Website URL Box */}
        <div className="mt-5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#D4AF37]/90">
            Official Download Link
          </div>
          <div className="mt-1.5 flex items-center justify-between gap-2 rounded-2xl border border-[#D4AF37]/25 bg-[#081913] px-3.5 py-2.5">
            <span className="truncate font-mono text-xs text-[#F3E5AB]">
              {SEALNET_WEBSITE_URL}
            </span>
            <button
              type="button"
              onClick={() =>
                void copyToClipboard(SEALNET_WEBSITE_URL, setCopiedUrl)
              }
              className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-[#D4AF37] px-3.5 py-1 text-[11px] font-semibold text-[#081913] transition-colors hover:bg-[#F59E0B]"
            >
              {copiedUrl ? (
                <>
                  <Check className="h-3 w-3" />
                  <span>Copied!</span>
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3" />
                  <span>Copy Link</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Pre-written Invite Blurb */}
        <div className="mt-4">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8]">
              <Sparkles className="h-3 w-3 text-[#10B981]" />
              <span>Ready-to-Share Invite</span>
            </span>
            <button
              type="button"
              onClick={() =>
                void copyToClipboard(SEALNET_INVITE_BLURB, setCopiedBlurb)
              }
              className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-white/10 bg-[#081913] px-2.5 py-1 text-[11px] font-semibold text-[#F3E5AB] transition-colors hover:border-[#D4AF37]/40"
            >
              {copiedBlurb ? (
                <>
                  <Check className="h-3 w-3 text-[#10B981]" />
                  <span>Copied!</span>
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3 text-[#D4AF37]" />
                  <span>Copy Message</span>
                </>
              )}
            </button>
          </div>
          <div className="mt-1.5 rounded-2xl border border-white/10 bg-[#081913]/90 p-3 text-xs leading-relaxed text-[#CBD5E1]">
            {SEALNET_INVITE_BLURB}
          </div>
        </div>

        {/* 1-Click Social Share Buttons */}
        <div className="mt-5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8]">
            Share Directly
          </div>
          <div className="mt-2 grid grid-cols-2 gap-2.5">
            {socialChannels.map((channel) => (
              <button
                key={channel.id}
                type="button"
                onClick={() => void openExternalUrl(channel.href)}
                className="inline-flex h-10 cursor-pointer items-center justify-between rounded-2xl border border-[#D4AF37]/25 bg-[#194232]/70 px-3.5 text-xs font-semibold text-[#F8FAFC] transition-colors hover:border-[#D4AF37]/55 hover:bg-[#194232]"
              >
                <span>{channel.label}</span>
                <ExternalLink className="h-3.5 w-3.5 text-[#D4AF37]" />
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
