import React, { useEffect, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { disable, enable, isEnabled } from "@tauri-apps/plugin-autostart";
import {
  Bell,
  CheckCircle2,
  Clock,
  Download,
  Gamepad2,
  HardDriveDownload,
  Loader2,
  MonitorDown,
  Power,
  RefreshCw,
  RotateCcw,
  Save,
  Settings,
  Sliders,
  Terminal,
  X,
} from "lucide-react";
import {
  DEFAULT_CONFIG,
  DEFAULT_PREFERENCES,
  resetEndpointOverrides,
  saveEndpointOverrides,
  savePreferences,
  type CloseBehavior,
  type SealNetAppConfig,
  type UserPreferences,
} from "../lib/config";
import {
  exportEncryptedBackupToFile,
  type EncryptedVault,
} from "../lib/crypto-vault";

interface SettingsDrawerProps {
  open: boolean;
  config: SealNetAppConfig;
  preferences: UserPreferences;
  storedVault: EncryptedVault | null;
  appVersion: string;
  availableUpdateVersion?: string | null;
  checkingUpdate?: boolean;
  updateCheckNotice?: string | null;
  onCheckForUpdates: () => void;
  onOpenAvailableUpdate: () => void;
  onClose: () => void;
  onConfigUpdated: (next: SealNetAppConfig) => void;
  onPreferencesUpdated: (next: UserPreferences) => void;
}

type SettingsTab = "general" | "mining" | "backup";

export function SettingsDrawer({
  open,
  config,
  preferences,
  storedVault,
  appVersion,
  availableUpdateVersion,
  checkingUpdate = false,
  updateCheckNotice,
  onCheckForUpdates,
  onOpenAvailableUpdate,
  onClose,
  onConfigUpdated,
  onPreferencesUpdated,
}: SettingsDrawerProps) {
  const [tab, setTab] = useState<SettingsTab>("general");

  const [launchOnStartup, setLaunchOnStartup] = useState(
    preferences.launchOnStartup
  );
  const [closeBehavior, setCloseBehavior] = useState<CloseBehavior>(
    preferences.closeBehavior ?? "ask"
  );
  const [payoutNotifications, setPayoutNotifications] = useState(
    preferences.payoutNotifications
  );
  const [pauseWhileGaming, setPauseWhileGaming] = useState(
    preferences.pauseWhileGaming
  );
  const [scheduleEnabled, setScheduleEnabled] = useState(
    preferences.scheduleEnabled
  );
  const [scheduleStart, setScheduleStart] = useState(preferences.scheduleStart);
  const [scheduleEnd, setScheduleEnd] = useState(preferences.scheduleEnd);

  const [stratumUrl, setStratumUrl] = useState(config.endpoints.stratumUrl);
  const [explorerUrl, setExplorerUrl] = useState(
    config.endpoints.explorerBaseUrl
  );
  const [poolUrl, setPoolUrl] = useState(config.endpoints.poolBaseUrl);
  const [workerName, setWorkerName] = useState(preferences.workerName);
  const [extraCliFlags, setExtraCliFlags] = useState(preferences.extraCliFlags);
  const [showRawLogs, setShowRawLogs] = useState(preferences.showRawLogs);

  const [backupNotice, setBackupNotice] = useState<string | null>(null);
  const [backupError, setBackupError] = useState<string | null>(null);
  const [backupPassword, setBackupPassword] = useState("");
  const [backupExportBusy, setBackupExportBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setCloseBehavior(preferences.closeBehavior ?? "ask");
    setPayoutNotifications(preferences.payoutNotifications);
    setPauseWhileGaming(preferences.pauseWhileGaming);
    setScheduleEnabled(preferences.scheduleEnabled);
    setScheduleStart(preferences.scheduleStart);
    setScheduleEnd(preferences.scheduleEnd);
    setWorkerName(preferences.workerName);
    setExtraCliFlags(preferences.extraCliFlags);
    setShowRawLogs(preferences.showRawLogs);
    setStratumUrl(config.endpoints.stratumUrl);
    setExplorerUrl(config.endpoints.explorerBaseUrl);
    setPoolUrl(config.endpoints.poolBaseUrl);
    setBackupNotice(null);
    setBackupError(null);
    setBackupPassword("");

    if (isTauri()) {
      isEnabled()
        .then((enabled) => setLaunchOnStartup(enabled))
        .catch(() => setLaunchOnStartup(preferences.launchOnStartup));
    } else {
      setLaunchOnStartup(preferences.launchOnStartup);
    }
  }, [open, preferences, config]);

  if (!open) return null;

  async function handleToggleAutostart(nextVal: boolean) {
    setLaunchOnStartup(nextVal);
    if (isTauri()) {
      try {
        if (nextVal) {
          await enable();
        } else {
          await disable();
        }
      } catch {
        // Ignore if OS blocks autostart registry write in dev
      }
    }
  }

  function handleSaveAll(e: React.FormEvent) {
    e.preventDefault();
    const nextConfig = saveEndpointOverrides({
      explorerBaseUrl:
        explorerUrl.trim() || DEFAULT_CONFIG.endpoints.explorerBaseUrl,
      poolBaseUrl: poolUrl.trim() || DEFAULT_CONFIG.endpoints.poolBaseUrl,
      stratumUrl: stratumUrl.trim() || DEFAULT_CONFIG.endpoints.stratumUrl,
    });
    const nextPrefs = savePreferences({
      launchOnStartup,
      closeBehavior,
      minimizeToTray: closeBehavior === "tray",
      payoutNotifications,
      pauseWhileGaming,
      scheduleEnabled,
      scheduleStart,
      scheduleEnd,
      workerName: workerName.trim() || DEFAULT_PREFERENCES.workerName,
      extraCliFlags: extraCliFlags.trim(),
      showRawLogs,
    });
    onConfigUpdated(nextConfig);
    onPreferencesUpdated(nextPrefs);
    onClose();
  }

  function handleResetDefaults() {
    const resetCfg = resetEndpointOverrides();
    setExplorerUrl(resetCfg.endpoints.explorerBaseUrl);
    setPoolUrl(resetCfg.endpoints.poolBaseUrl);
    setStratumUrl(resetCfg.endpoints.stratumUrl);
    setWorkerName(DEFAULT_PREFERENCES.workerName);
    setExtraCliFlags("");
    setScheduleEnabled(false);
    setScheduleStart(DEFAULT_PREFERENCES.scheduleStart);
    setScheduleEnd(DEFAULT_PREFERENCES.scheduleEnd);
    onConfigUpdated(resetCfg);
  }

  async function handleExportUsbBackup() {
    setBackupNotice(null);
    setBackupError(null);
    if (!storedVault) {
      setBackupError("Create or unlock your wallet before exporting a backup.");
      return;
    }
    if (!backupPassword) {
      setBackupError(
        "Enter your current wallet password to re-encrypt and verify the backup file."
      );
      return;
    }
    setBackupExportBusy(true);
    try {
      const res = await exportEncryptedBackupToFile(storedVault, {
        password: backupPassword,
        expectedAddress: storedVault.address,
      });
      if (res.saved) {
        setBackupPassword("");
        setBackupNotice(
          res.path
            ? `Verified & saved encrypted wallet backup to: ${res.path}`
            : "Verified & exported encrypted wallet backup successfully."
        );
      }
    } catch (err) {
      setBackupError(
        err instanceof Error ? err.message : "Could not export backup file."
      );
    } finally {
      setBackupExportBusy(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="SealNet Desktop Settings"
      className="fixed inset-0 z-50 flex justify-end bg-black/75"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-2xl flex-col border-l border-[#D4AF37]/25 bg-[#0A1F17] text-[#F8FAFC] shadow-2xl"
      >
        {/* Drawer Header */}
        <div className="flex items-center justify-between border-b border-white/10 px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#194232] text-[#D4AF37]">
              <Settings className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-semibold tracking-[-0.015em]">Settings</h2>
              <p className="text-sm text-[#94A3B8]">
                Comfort preferences, schedule &amp; cold storage
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close Settings"
            className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-white/10 bg-[#081913] text-[#94A3B8] hover:text-[#F8FAFC]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Category Tabs */}
        <div className="flex gap-1.5 border-b border-white/10 px-6 py-3">
          {(
            [
              { id: "general", label: "General", icon: Sliders },
              { id: "mining", label: "Mining & Pool", icon: Terminal },
              { id: "backup", label: "Cold Backup", icon: HardDriveDownload },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-bold transition-colors ${
                  tab === item.id
                    ? "bg-[#D4AF37] text-[#081913]"
                    : "border border-white/10 bg-[#081913] text-[#94A3B8] hover:text-[#F8FAFC]"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        {/* Body */}
        <form
          onSubmit={handleSaveAll}
          className="flex flex-1 flex-col justify-between overflow-y-auto p-6"
        >
          <div className="space-y-4">
            {tab === "general" && (
              <>
                <label className="flex cursor-pointer items-center justify-between gap-4 rounded-2xl border border-white/10 bg-[#0E261D] p-4">
                  <div className="flex items-start gap-3">
                    <Power className="mt-0.5 h-4 w-4 text-[#D4AF37]" />
                    <div>
                      <div className="text-sm font-semibold text-[#F8FAFC]">
                        Launch SealNet Desktop on Windows startup
                      </div>
                      <p className="mt-0.5 text-xs text-[#94A3B8]">
                        Start quietly when you log in to Windows.
                      </p>
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={launchOnStartup}
                    onChange={(e) =>
                      void handleToggleAutostart(e.target.checked)
                    }
                    className="h-4 w-4 accent-[#D4AF37]"
                  />
                </label>

                <div className="rounded-2xl border border-white/10 bg-[#0E261D] p-4">
                  <div className="flex items-start gap-3">
                    <MonitorDown className="mt-0.5 h-4 w-4 text-[#10B981]" />
                    <div className="flex-1">
                      <div className="text-sm font-semibold text-[#F8FAFC]">
                        When clicking window Close (×)
                      </div>
                      <p className="mt-0.5 text-xs text-[#94A3B8]">
                        Choose whether closing hides to tray, stops and exits, or prompts each time.
                      </p>
                      <div className="mt-3 grid grid-cols-3 gap-2">
                        {(
                          [
                            { id: "ask", label: "Ask Every Time" },
                            { id: "tray", label: "Hide to Tray" },
                            { id: "exit", label: "Full Exit" },
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setCloseBehavior(opt.id)}
                            className={`cursor-pointer rounded-xl border px-2.5 py-2 text-xs font-bold transition-colors ${
                              closeBehavior === opt.id
                                ? "border-[#D4AF37] bg-[#D4AF37] text-[#081913]"
                                : "border-white/10 bg-[#081913] text-[#CBD5E1] hover:text-[#F8FAFC]"
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>

                <label className="flex cursor-pointer items-center justify-between gap-4 rounded-2xl border border-white/10 bg-[#0E261D] p-4">
                  <div className="flex items-start gap-3">
                    <Bell className="mt-0.5 h-4 w-4 text-[#F59E0B]" />
                    <div>
                      <div className="text-sm font-semibold text-[#F8FAFC]">
                        Desktop notifications on pool payouts
                      </div>
                      <p className="mt-0.5 text-xs text-[#94A3B8]">
                        Get an alert whenever confirmed $SLNT lands in your wallet.
                      </p>
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={payoutNotifications}
                    onChange={(e) => setPayoutNotifications(e.target.checked)}
                    className="h-4 w-4 accent-[#F59E0B]"
                  />
                </label>

                <label className="flex cursor-pointer items-center justify-between gap-4 rounded-2xl border border-white/10 bg-[#0E261D] p-4">
                  <div className="flex items-start gap-3">
                    <Gamepad2 className="mt-0.5 h-4 w-4 text-[#10B981]" />
                    <div>
                      <div className="text-sm font-semibold text-[#F8FAFC]">
                        Auto-Pause While Gaming
                      </div>
                      <p className="mt-0.5 text-xs text-[#94A3B8]">
                        Automatically pauses GPU mining when a game launches and resumes when you exit.
                      </p>
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={pauseWhileGaming}
                    onChange={(e) => setPauseWhileGaming(e.target.checked)}
                    className="h-4 w-4 accent-[#10B981]"
                  />
                </label>

                {/* Scheduled Mining Window */}
                <div className="rounded-2xl border border-[#D4AF37]/25 bg-[#0E261D] p-4">
                  <label className="flex cursor-pointer items-center justify-between gap-4">
                    <div className="flex items-start gap-3">
                      <Clock className="mt-0.5 h-4 w-4 text-[#D4AF37]" />
                      <div>
                        <div className="text-sm font-semibold text-[#F8FAFC]">
                          Auto-mine on schedule
                        </div>
                        <p className="mt-0.5 text-xs text-[#94A3B8]">
                          Automatically start &amp; stop mining during your preferred hours.
                        </p>
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={scheduleEnabled}
                      onChange={(e) => setScheduleEnabled(e.target.checked)}
                      className="h-4 w-4 accent-[#D4AF37]"
                    />
                  </label>

                  {scheduleEnabled && (
                    <div className="mt-3 grid grid-cols-2 gap-3 border-t border-white/10 pt-3">
                      <div>
                        <label className="block text-[11px] font-semibold text-[#CBD5E1]">
                          Start Time
                        </label>
                        <input
                          type="time"
                          value={scheduleStart}
                          onChange={(e) => setScheduleStart(e.target.value)}
                          className="mt-1 h-9 w-full rounded-xl border border-white/10 bg-[#081913] px-3 font-mono text-xs text-[#F3E5AB]"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-[#CBD5E1]">
                          Stop Time
                        </label>
                        <input
                          type="time"
                          value={scheduleEnd}
                          onChange={(e) => setScheduleEnd(e.target.value)}
                          className="mt-1 h-9 w-full rounded-xl border border-white/10 bg-[#081913] px-3 font-mono text-xs text-[#F3E5AB]"
                        />
                      </div>
                    </div>
                  )}
                </div>

                {/* App Version & Manual Update Check */}
                <div className="rounded-2xl border border-white/10 bg-[#0E261D] p-4">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold text-[#F8FAFC]">
                          Software Updates
                        </span>
                        <span className="rounded-full border border-[#D4AF37]/30 bg-[#081913] px-2 py-0.5 font-mono text-[11px] font-bold text-[#F3E5AB]">
                          v{appVersion}
                        </span>
                      </div>
                      <p className="mt-0.5 text-xs text-[#94A3B8]">
                        {updateCheckNotice ||
                          "Checks GitHub Releases for signed SealNet Desktop updates."}
                      </p>
                    </div>

                    {availableUpdateVersion ? (
                      <button
                        type="button"
                        onClick={onOpenAvailableUpdate}
                        className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-gradient-to-r from-[#F59E0B] to-[#FBBF24] px-3.5 py-1.5 text-xs font-extrabold text-[#081913] hover:opacity-95"
                      >
                        <Download className="h-3.5 w-3.5" />
                        <span>Install v{availableUpdateVersion}</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={onCheckForUpdates}
                        disabled={checkingUpdate}
                        className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[#D4AF37]/35 bg-[#081913] px-3.5 py-1.5 text-xs font-bold text-[#F3E5AB] transition-colors hover:border-[#D4AF37]/60 disabled:opacity-60"
                      >
                        {checkingUpdate ? (
                          <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin text-[#D4AF37]" />
                            <span>Checking...</span>
                          </>
                        ) : (
                          <>
                            <RefreshCw className="h-3.5 w-3.5 text-[#D4AF37]" />
                            <span>Check for Updates</span>
                          </>
                        )}
                      </button>
                    )}
                  </div>
                </div>
              </>
            )}

            {tab === "mining" && (
              <>
                <div>
                  <label className="block text-xs font-semibold text-[#CBD5E1]">
                    Stratum Pool URL
                  </label>
                  <input
                    type="text"
                    value={stratumUrl}
                    onChange={(e) => setStratumUrl(e.target.value)}
                    className="mt-1.5 h-10 w-full rounded-xl border border-white/10 bg-[#081913] px-3 font-mono text-xs text-[#F3E5AB] focus:border-[#D4AF37] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#CBD5E1]">
                    Worker / PC Name
                  </label>
                  <input
                    type="text"
                    maxLength={24}
                    value={workerName}
                    onChange={(e) => setWorkerName(e.target.value)}
                    className="mt-1.5 h-10 w-full rounded-xl border border-white/10 bg-[#081913] px-3 font-mono text-xs text-[#F8FAFC] focus:border-[#D4AF37] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#CBD5E1]">
                    Extra Miner CLI Flags (Optional)
                  </label>
                  <input
                    type="text"
                    value={extraCliFlags}
                    onChange={(e) => setExtraCliFlags(e.target.value)}
                    placeholder="e.g. --lock-cclock 1450 --mclock 750"
                    className="mt-1.5 h-10 w-full rounded-xl border border-white/10 bg-[#081913] px-3 font-mono text-xs text-[#F8FAFC] focus:border-[#D4AF37] focus:outline-none"
                  />
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-semibold text-[#CBD5E1]">
                      Explorer Endpoint
                    </label>
                    <input
                      type="url"
                      value={explorerUrl}
                      onChange={(e) => setExplorerUrl(e.target.value)}
                      className="mt-1.5 h-10 w-full rounded-xl border border-white/10 bg-[#081913] px-3 font-mono text-xs text-[#F8FAFC]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[#CBD5E1]">
                      Pool Stats Endpoint
                    </label>
                    <input
                      type="url"
                      value={poolUrl}
                      onChange={(e) => setPoolUrl(e.target.value)}
                      className="mt-1.5 h-10 w-full rounded-xl border border-white/10 bg-[#081913] px-3 font-mono text-xs text-[#F8FAFC]"
                    />
                  </div>
                </div>

                <label className="flex cursor-pointer items-center justify-between gap-4 rounded-2xl border border-white/10 bg-[#0E261D] p-4">
                  <div>
                    <div className="text-xs font-bold text-[#F8FAFC]">
                      Show Raw Miner Console on Canvas
                    </div>
                    <p className="mt-0.5 text-[11px] text-[#94A3B8]">
                      Keep raw stdout/stderr log viewer expanded by default.
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={showRawLogs}
                    onChange={(e) => setShowRawLogs(e.target.checked)}
                    className="h-4 w-4 accent-[#D4AF37]"
                  />
                </label>
              </>
            )}

            {tab === "backup" && (
              <div className="space-y-4">
                <div className="rounded-2xl border border-[#D4AF37]/30 bg-[#0E261D] p-5">
                  <h3 className="text-sm font-semibold tracking-[-0.015em] text-[#F3E5AB]">
                    1-Click USB Cold Storage Backup
                  </h3>
                  <p className="mt-1.5 text-xs leading-relaxed text-[#CBD5E1]">
                    Save an encrypted copy of your wallet vault to a USB drive
                    or safe folder. Your recovery words stay encrypted with your
                    wallet password—no unencrypted private keys are written.
                  </p>

                  <ol className="mt-3 space-y-1.5 text-[11px] text-[#94A3B8]">
                    <li>1. Plug in your USB flash drive (optional).</li>
                    <li>
                      2. Click <strong className="text-[#F8FAFC]">Export Encrypted Backup</strong> below.
                    </li>
                    <li>
                      3. Choose your USB drive or backup folder and click Save.
                    </li>
                  </ol>

                  <div className="mt-4">
                    <label
                      htmlFor="settings-backup-password"
                      className="block text-xs font-semibold text-[#CBD5E1]"
                    >
                      Confirm Wallet Password (for post-write verification)
                    </label>
                    <input
                      id="settings-backup-password"
                      type="password"
                      value={backupPassword}
                      onChange={(e) => setBackupPassword(e.target.value)}
                      placeholder="Enter current wallet password..."
                      className="mt-1.5 h-10 w-full rounded-xl border border-white/10 bg-[#081913] px-3 text-xs text-[#F8FAFC] focus:border-[#D4AF37] focus:outline-none"
                    />
                  </div>

                  <button
                    type="button"
                    disabled={backupExportBusy}
                    onClick={() => void handleExportUsbBackup()}
                    className="mt-4 inline-flex h-10 w-full cursor-pointer items-center justify-center gap-2 rounded-full bg-[#D4AF37] px-5 text-xs font-extrabold text-[#081913] hover:bg-[#F59E0B] disabled:opacity-60"
                  >
                    <HardDriveDownload className="h-4 w-4" />
                    <span>
                      {backupExportBusy
                        ? "Exporting & Verifying..."
                        : "Export Encrypted Backup to USB / File"}
                    </span>
                  </button>

                  {backupNotice && (
                    <div className="mt-3 flex items-start gap-2 rounded-xl border border-[#10B981]/35 bg-[#10B981]/10 p-3 text-xs text-[#10B981]">
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                      <span className="break-all">{backupNotice}</span>
                    </div>
                  )}

                  {backupError && (
                    <div className="mt-3 rounded-xl border border-[#F59E0B]/35 bg-[#F59E0B]/10 p-3 text-xs text-[#F3E5AB]">
                      {backupError}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Drawer Footer Actions */}
          <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-4">
            <button
              type="button"
              onClick={handleResetDefaults}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-white/10 bg-[#081913] px-3.5 py-2 text-xs font-medium text-[#94A3B8] hover:text-[#F8FAFC]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Reset Defaults</span>
            </button>

            <button
              type="submit"
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-[#F59E0B] px-5 py-2 text-xs font-extrabold text-[#081913] hover:bg-[#FBBF24]"
            >
              <Save className="h-3.5 w-3.5" />
              <span>Save Settings</span>
            </button>
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-white/5 pt-3 text-[11px] text-[#94A3B8]">
            <span className="font-medium text-[#CBD5E1]/80">
              SealNet Desktop v{appVersion}
            </span>
            <span>&copy; 2026 SealNet Core. All rights reserved.</span>
          </div>
        </form>
      </div>
    </div>
  );
}
