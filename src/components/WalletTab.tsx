import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import {
  AlertTriangle,
  ArrowUpRight,
  Bookmark,
  BookUser,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Coins,
  Copy,
  Eye,
  EyeOff,
  HardDriveDownload,
  History,
  Info,
  KeyRound,
  Lock,
  Pencil,
  PlusCircle,
  QrCode,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Trash2,
  Unlock,
  Upload,
  X,
} from "lucide-react";
import {
  findSavedAddressLabel,
  readSavedAddresses,
  removeSavedAddress,
  upsertSavedAddress,
  writeSavedAddresses,
  type SavedAddressEntry,
} from "../lib/address-book";
import type { SealNetAppConfig } from "../lib/config";
import {
  clearEncryptedVault,
  decryptWalletSecret,
  encryptWalletSecret,
  exportEncryptedBackupToFile,
  parseEncryptedBackupDocument,
  persistEncryptedVault,
  readEncryptedVault,
  restoreFromEncryptedBackupJson,
  tryKeychainPassword,
  type EncryptedVault,
} from "../lib/crypto-vault";
import {
  broadcastSignedTransaction,
  fetchWalletExplorerState,
  filterWalletTransactions,
  getTxSettlementStatus,
  mergeWalletExplorerState,
  openExternalUrl,
  type TxAssetFilter,
  type TxHydrationProgress,
  type TxStatusFilter,
  type TxTypeFilter,
  type WalletExplorerState,
} from "../lib/explorer-api";
import {
  deriveWalletFromMnemonic,
  deriveWalletFromWif,
  diagnoseMnemonicPhrase,
  generateMnemonic12,
  isValidSealNetAddress,
  normalizeMnemonic,
  pickVerificationIndices,
  validateMnemonicPhrase,
  type DerivedWallet,
} from "../lib/sealnet-network";
import {
  MAX_SLNT_INPUTS_PER_TX,
  buildAndSignAssetTransaction,
  buildAndSignSlntTransaction,
  estimateMaxSendableSlnt,
  inspectSlntSpendableSummary,
} from "../lib/tx-builder";

export interface ActiveWalletSession {
  address: string;
  wif: string;
  kind: "mnemonic" | "wif";
  secret: string;
  derivationPath?: string;
}

export type WalletSubTab = "activity" | "send-receive" | "backup";

interface WalletTabProps {
  config: SealNetAppConfig;
  activeWallet: ActiveWalletSession | null;
  manuallyLocked?: boolean;
  focusSection?: "all" | "send" | "receive" | "activity" | "backup";
  restoreJsonRequestNonce?: number;
  exportBackupRequestNonce?: number;
  sharedExplorerState?: WalletExplorerState | null;
  sharedExplorerError?: string | null;
  hydratingExplorer?: boolean;
  txHydrationProgress?: TxHydrationProgress | null;
  onRefreshExplorer?: () => Promise<void>;
  onSubTabChanged?: (tab: WalletSubTab) => void;
  onWalletUnlocked: (wallet: ActiveWalletSession | null) => void;
  onLockWallet?: () => void;
  onVaultChanged?: (vault: EncryptedVault | null) => void;
  onExplorerStateChanged?: (state: WalletExplorerState | null) => void;
}

type OnboardingView = "choose" | "create-show" | "create-verify" | "import";
type ImportMode = "mnemonic" | "wif" | "json";
type FeeTier = "low" | "normal" | "fast";

function truncateAddressMiddle(address: string, head = 6, tail = 6): string {
  if (address.length <= head + tail + 3) return address;
  return `${address.slice(0, head)}...${address.slice(-tail)}`;
}

const FEE_TIERS: { id: FeeTier; label: string; satPerByte: number }[] = [
  { id: "low", label: "Low", satPerByte: 1000 },
  { id: "normal", label: "Normal (Recommended)", satPerByte: 2000 },
  { id: "fast", label: "Fast", satPerByte: 5000 },
];

export function WalletTab({
  config,
  activeWallet,
  manuallyLocked = false,
  focusSection = "all",
  restoreJsonRequestNonce = 0,
  exportBackupRequestNonce = 0,
  sharedExplorerState = null,
  sharedExplorerError = null,
  hydratingExplorer = false,
  txHydrationProgress = null,
  onRefreshExplorer,
  onSubTabChanged,
  onWalletUnlocked,
  onLockWallet,
  onVaultChanged,
  onExplorerStateChanged,
}: WalletTabProps) {
  const [storedVault, setStoredVault] = useState<EncryptedVault | null>(null);
  const [checkingVault, setCheckingVault] = useState(true);

  // Onboarding state
  const [view, setView] = useState<OnboardingView>("choose");
  const [draftMnemonic, setDraftMnemonic] = useState<string>("");
  const [verifyIndices, setVerifyIndices] = useState<number[]>([]);
  const [verifyInputs, setVerifyInputs] = useState<Record<number, string>>({});
  const [createPassword, setCreatePassword] = useState("");
  const [createPasswordConfirm, setCreatePasswordConfirm] = useState("");
  const [rememberKeychain, setRememberKeychain] = useState(false);
  const [copiedMnemonic, setCopiedMnemonic] = useState(false);

  // Import state
  const [importMode, setImportMode] = useState<ImportMode>("mnemonic");
  const [importSecret, setImportSecret] = useState("");
  const [importPassword, setImportPassword] = useState("");
  const [importPasswordConfirm, setImportPasswordConfirm] = useState("");
  const [backupJsonContent, setBackupJsonContent] = useState("");
  const [backupFileName, setBackupFileName] = useState<string | null>(null);
  const [backupUnlockPassword, setBackupUnlockPassword] = useState("");

  // Unlock state
  const [unlockPassword, setUnlockPassword] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  // Dashboard state
  const [walletTab, setWalletTab] = useState<WalletSubTab>(() =>
    focusSection === "send" || focusSection === "receive"
      ? "send-receive"
      : focusSection === "backup"
        ? "backup"
        : "activity"
  );
  const [explorerState, setExplorerState] = useState<WalletExplorerState | null>(
    () =>
      sharedExplorerState && sharedExplorerState.address === activeWallet?.address
        ? sharedExplorerState
        : null
  );
  const [localExplorerError, setLocalExplorerError] = useState<string | null>(
    null
  );
  const [loadingExplorer, setLoadingExplorer] = useState(false);
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const [localProgress, setLocalProgress] =
    useState<TxHydrationProgress | null>(null);
  const [copiedAddress, setCopiedAddress] = useState(false);
  const [copiedTxId, setCopiedTxId] = useState<string | null>(null);
  const [txTypeFilter, setTxTypeFilter] = useState<TxTypeFilter>("all");
  const [txStatusFilter, setTxStatusFilter] = useState<TxStatusFilter>("all");
  const [txAssetFilter, setTxAssetFilter] = useState<TxAssetFilter>("all");
  const [txSearchQuery, setTxSearchQuery] = useState("");
  const [txPage, setTxPage] = useState(1);
  const explorerStateRef = useRef<WalletExplorerState | null>(explorerState);
  explorerStateRef.current = explorerState;
  const onWalletUnlockedRef = useRef(onWalletUnlocked);
  onWalletUnlockedRef.current = onWalletUnlocked;
  const onVaultChangedRef = useRef(onVaultChanged);
  onVaultChangedRef.current = onVaultChanged;
  const onRefreshExplorerRef = useRef(onRefreshExplorer);
  onRefreshExplorerRef.current = onRefreshExplorer;
  const onExplorerStateChangedRef = useRef(onExplorerStateChanged);
  onExplorerStateChangedRef.current = onExplorerStateChanged;
  const sharedExplorerStateRef = useRef(sharedExplorerState);
  sharedExplorerStateRef.current = sharedExplorerState;
  const hydratingExplorerRef = useRef(hydratingExplorer);
  hydratingExplorerRef.current = hydratingExplorer;
  const txHydrationProgressRef = useRef(txHydrationProgress);
  txHydrationProgressRef.current = txHydrationProgress;
  const lastNotifiedVaultKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!activeWallet) {
      setExplorerState(null);
      setLocalExplorerError(null);
      setIsMaxSelected(false);
      setPendingTransfer(null);
      setTransferPassword("");
      setShowTransferPassword(false);
      setTransferModalError(null);
      return;
    }
    if (sharedExplorerState && sharedExplorerState.address === activeWallet.address) {
      setExplorerState(sharedExplorerState);
      if (sharedExplorerState.explorerReachable && !sharedExplorerError) {
        setLocalExplorerError(null);
      }
    } else if (
      explorerStateRef.current &&
      explorerStateRef.current.address !== activeWallet.address
    ) {
      setExplorerState(null);
      setLocalExplorerError(null);
    }
  }, [activeWallet, sharedExplorerState, sharedExplorerError]);

  useEffect(() => {
    if (focusSection === "send" || focusSection === "receive") {
      setWalletTab("send-receive");
    } else if (focusSection === "activity") {
      setWalletTab("activity");
    } else if (focusSection === "backup") {
      setWalletTab("backup");
    }
  }, [focusSection]);

  // Send Coins state
  const [sendAsset, setSendAsset] = useState<"SLNT" | "SEALGOLD">("SLNT");
  const [recipient, setRecipient] = useState("");
  const [amountInput, setAmountInput] = useState("");
  const [isMaxSelected, setIsMaxSelected] = useState(false);
  const [feeTier, setFeeTier] = useState<FeeTier>("normal");
  const [pendingTransfer, setPendingTransfer] = useState<{
    asset: string;
    toAddress: string;
    amountSent: number;
    feeRate: number;
    feeSlnt: number;
    inputCount: number;
    sizeBytes: number;
  } | null>(null);
  const [transferPassword, setTransferPassword] = useState("");
  const [showTransferPassword, setShowTransferPassword] = useState(false);
  const [transferModalError, setTransferModalError] = useState<string | null>(null);
  const [broadcastReceipt, setBroadcastReceipt] = useState<{
    txid: string;
    asset: string;
    amountSent: number;
    toAddress: string;
    feeSlnt: number;
  } | null>(null);
  const [copiedBroadcastTxId, setCopiedBroadcastTxId] = useState(false);
  const [txError, setTxError] = useState<string | null>(null);
  const [broadcastBusy, setBroadcastBusy] = useState(false);
  const [broadcastResult, setBroadcastResult] = useState<string | null>(null);
  const [savedAddresses, setSavedAddresses] = useState<SavedAddressEntry[]>(() =>
    readSavedAddresses()
  );
  const [addressBookOpen, setAddressBookOpen] = useState(false);
  const [addressBookSearch, setAddressBookSearch] = useState("");
  const [addressBookLabelInput, setAddressBookLabelInput] = useState("");
  const [addressBookAddressInput, setAddressBookAddressInput] = useState("");
  const [addressBookError, setAddressBookError] = useState<string | null>(null);
  const [inlineSaveOpen, setInlineSaveOpen] = useState(false);
  const [inlineSaveLabel, setInlineSaveLabel] = useState("");
  const [inlineSaveError, setInlineSaveError] = useState<string | null>(null);

  // Backup & security re-authentication modals
  const [revealSecret, setRevealSecret] = useState(false);
  const [revealedSecretText, setRevealedSecretText] = useState<string | null>(null);
  const [revealDialogOpen, setRevealDialogOpen] = useState(false);
  const [revealPasswordInput, setRevealPasswordInput] = useState("");
  const [revealError, setRevealError] = useState<string | null>(null);
  const [revealBusy, setRevealBusy] = useState(false);
  const [resetDialogMode, setResetDialogMode] = useState<"switch" | "remove" | null>(null);
  const [resetPasswordInput, setResetPasswordInput] = useState("");
  const [resetError, setResetError] = useState<string | null>(null);
  const [resetBusy, setResetBusy] = useState(false);
  const [usbExportMsg, setUsbExportMsg] = useState<string | null>(null);
  const [exportDialogOpen, setExportDialogOpen] = useState(false);
  const [exportPasswordInput, setExportPasswordInput] = useState("");
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportBusy, setExportBusy] = useState(false);
  const [restoreBackupDialogOpen, setRestoreBackupDialogOpen] = useState(false);
  const [restoreBackupJson, setRestoreBackupJson] = useState("");
  const [restoreBackupFileName, setRestoreBackupFileName] = useState<string | null>(null);
  const [restoreBackupPassword, setRestoreBackupPassword] = useState("");
  const [restoreBackupError, setRestoreBackupError] = useState<string | null>(null);
  const [restoreBackupBusy, setRestoreBackupBusy] = useState(false);
  const lastRestoreNonceRef = useRef(restoreJsonRequestNonce);
  const lastExportNonceRef = useRef(exportBackupRequestNonce);
  const hasAttemptedAutoUnlockRef = useRef(false);

  useEffect(() => {
    if (restoreJsonRequestNonce > lastRestoreNonceRef.current) {
      lastRestoreNonceRef.current = restoreJsonRequestNonce;
      setAuthError(null);
      setImportMode("json");
      setView("import");
    }
  }, [restoreJsonRequestNonce]);

  useEffect(() => {
    if (exportBackupRequestNonce > lastExportNonceRef.current) {
      lastExportNonceRef.current = exportBackupRequestNonce;
      if (activeWallet) {
        setWalletTab("backup");
        setExportPasswordInput("");
        setExportError(null);
        setExportDialogOpen(true);
      }
    }
  }, [exportBackupRequestNonce, activeWallet]);

  // Automatically re-hide revealed recovery secrets on lock or tab switch
  useEffect(() => {
    if (!activeWallet || walletTab !== "backup") {
      setRevealSecret(false);
      setRevealedSecretText(null);
      setRevealDialogOpen(false);
      setRevealPasswordInput("");
      setRevealError(null);
    }
  }, [activeWallet, walletTab]);

  useEffect(() => {
    let active = true;
    (async () => {
      const vault = await readEncryptedVault();
      if (!active) return;
      setStoredVault(vault);
      const vaultKey = vault ? `${vault.address}:${vault.createdAt}` : "none";
      if (lastNotifiedVaultKeyRef.current !== vaultKey) {
        lastNotifiedVaultKeyRef.current = vaultKey;
        onVaultChangedRef.current?.(vault);
      }
      if (
        vault &&
        !activeWallet &&
        !manuallyLocked &&
        !hasAttemptedAutoUnlockRef.current
      ) {
        hasAttemptedAutoUnlockRef.current = true;
        const keychainSecret = await tryKeychainPassword(vault.address);
        if (keychainSecret && active) {
          try {
            const plain = await decryptWalletSecret(vault, keychainSecret);
            const derived =
              plain.kind === "mnemonic"
                ? deriveWalletFromMnemonic(plain.secret, plain.derivationPath)
                : deriveWalletFromWif(plain.secret);
            onWalletUnlockedRef.current({
              address: derived.address,
              wif: derived.wif,
              kind: plain.kind,
              secret: plain.secret,
              derivationPath: derived.derivationPath,
            });
          } catch {
            // Require manual password unlock
          }
        }
      }
      setCheckingVault(false);
    })();
    return () => {
      active = false;
    };
  }, [activeWallet?.address, manuallyLocked]);

  const refreshExplorer = useCallback(async (isManual = false) => {
    if (!activeWallet) return;
    setLoadingExplorer(true);
    if (isManual) setManualRefreshing(true);
    try {
      if (onRefreshExplorerRef.current) {
        setLocalExplorerError(null);
        await onRefreshExplorerRef.current();
        return;
      }
      const data = await fetchWalletExplorerState(
        activeWallet.address,
        config,
        undefined,
        explorerStateRef.current,
        setLocalProgress
      );
      if (data.explorerReachable) {
        setLocalExplorerError(null);
      } else {
        setLocalExplorerError(data.error || "Unable to reach SealNet Explorer");
      }
      setExplorerState((prev) => mergeWalletExplorerState(prev, data));
      onExplorerStateChangedRef.current?.(data);
    } finally {
      setLoadingExplorer(false);
      setManualRefreshing(false);
      setLocalProgress(null);
    }
  }, [activeWallet?.address, config]);

  useEffect(() => {
    if (!activeWallet) return;
    if (hydratingExplorerRef.current) return;
    const curShared = sharedExplorerStateRef.current;
    const alreadySyncedOrPending =
      curShared &&
      curShared.address === activeWallet.address &&
      curShared.explorerReachable &&
      (curShared.txCount === 0 ||
        curShared.transactions.length > 0 ||
        txHydrationProgressRef.current !== null);
    if (alreadySyncedOrPending) return;
    void refreshExplorer();
  }, [activeWallet?.address, refreshExplorer]);

  const draftWords = useMemo(
    () => (draftMnemonic ? draftMnemonic.split(" ") : []),
    [draftMnemonic]
  );

  const importMnemonicDiagnostic = useMemo(() => {
    if (importMode !== "mnemonic" || !importSecret.trim()) return null;
    return diagnoseMnemonicPhrase(importSecret);
  }, [importMode, importSecret]);

  const onboardingBackupPreview = useMemo(() => {
    if (!backupJsonContent.trim()) return null;
    try {
      const parsed = parseEncryptedBackupDocument(backupJsonContent);
      return {
        valid: true as const,
        address: parsed.vault.address,
        network: parsed.backup?.network ?? "SealNet Mainnet",
        schemaVersion: parsed.backup?.schemaVersion ?? parsed.vault.version,
      };
    } catch (err) {
      return {
        valid: false as const,
        error: err instanceof Error ? err.message : "Invalid backup file.",
      };
    }
  }, [backupJsonContent]);

  const modalBackupPreview = useMemo(() => {
    if (!restoreBackupJson.trim()) return null;
    try {
      const parsed = parseEncryptedBackupDocument(restoreBackupJson);
      return {
        valid: true as const,
        address: parsed.vault.address,
        network: parsed.backup?.network ?? "SealNet Mainnet",
        schemaVersion: parsed.backup?.schemaVersion ?? parsed.vault.version,
      };
    } catch (err) {
      return {
        valid: false as const,
        error: err instanceof Error ? err.message : "Invalid backup file.",
      };
    }
  }, [restoreBackupJson]);

  const importPreviewWallet = useMemo<DerivedWallet | null>(() => {
    const trimmed = importSecret.trim();
    if (!trimmed || importMode === "json") return null;
    try {
      if (importMode === "mnemonic") {
        if (!validateMnemonicPhrase(trimmed)) return null;
        return deriveWalletFromMnemonic(trimmed, config.network.derivationPath);
      }
      return deriveWalletFromWif(trimmed);
    } catch {
      return null;
    }
  }, [importMode, importSecret, config.network.derivationPath]);

  const allTransactions = explorerState?.transactions ?? [];
  const filteredTransactions = useMemo(
    () =>
      filterWalletTransactions(allTransactions, {
        type: txTypeFilter,
        status: txStatusFilter,
        asset: txAssetFilter,
        search: txSearchQuery,
      }),
    [allTransactions, txTypeFilter, txStatusFilter, txAssetFilter, txSearchQuery]
  );
  const TX_PAGE_SIZE = 10;
  const totalTxPages = Math.max(
    1,
    Math.ceil(filteredTransactions.length / TX_PAGE_SIZE)
  );
  const safeTxPage = Math.min(txPage, totalTxPages);
  const paginatedTransactions = useMemo(() => {
    const start = (safeTxPage - 1) * TX_PAGE_SIZE;
    return filteredTransactions.slice(start, start + TX_PAGE_SIZE);
  }, [filteredTransactions, safeTxPage]);
  const hasActiveTxFilter =
    txTypeFilter !== "all" ||
    txStatusFilter !== "all" ||
    txAssetFilter !== "all" ||
    txSearchQuery.trim() !== "";

  useEffect(() => {
    setTxPage(1);
  }, [txTypeFilter, txStatusFilter, txAssetFilter, txSearchQuery, activeWallet?.address]);

  const matchedRecipientLabel = useMemo(
    () => findSavedAddressLabel(savedAddresses, recipient),
    [savedAddresses, recipient]
  );

  const matchedPendingTransferLabel = useMemo(
    () =>
      pendingTransfer
        ? findSavedAddressLabel(savedAddresses, pendingTransfer.toAddress)
        : undefined,
    [savedAddresses, pendingTransfer]
  );

  const filteredSavedAddresses = useMemo(() => {
    const q = addressBookSearch.trim().toLowerCase();
    if (!q) return savedAddresses;
    return savedAddresses.filter(
      (entry) =>
        entry.label.toLowerCase().includes(q) ||
        entry.address.toLowerCase().includes(q)
    );
  }, [savedAddresses, addressBookSearch]);

  useEffect(() => {
    if (!isMaxSelected) return;
    if (sendAsset === "SLNT") {
      const feeRate =
        FEE_TIERS.find((f) => f.id === feeTier)?.satPerByte ??
        config.network.defaultFeeRateSatPerByte;
      const utxos = explorerState?.utxos ?? [];
      const maxSend =
        utxos.length > 0
          ? estimateMaxSendableSlnt(utxos, feeRate)
          : Math.max(0, Number(((explorerState?.balanceSlnt ?? 0) - 0.001).toFixed(8)));
      setAmountInput(maxSend.toFixed(8));
    } else {
      setAmountInput(String(explorerState?.sealgoldBalance ?? 0));
    }
  }, [
    isMaxSelected,
    sendAsset,
    feeTier,
    config.network.defaultFeeRateSatPerByte,
    explorerState?.utxos,
    explorerState?.balanceSlnt,
    explorerState?.sealgoldBalance,
  ]);

  function startNewWalletFlow() {
    setAuthError(null);
    const phrase = generateMnemonic12();
    setDraftMnemonic(phrase);
    setVerifyIndices(pickVerificationIndices(12, 3));
    setVerifyInputs({});
    setCreatePassword("");
    setCreatePasswordConfirm("");
    setCopiedMnemonic(false);
    setView("create-show");
  }

  async function handleFinishCreateWallet(e: React.FormEvent) {
    e.preventDefault();
    setAuthError(null);

    for (const idx of verifyIndices) {
      const typed = (verifyInputs[idx] || "").trim().toLowerCase();
      if (typed !== draftWords[idx]) {
        setAuthError(
          `Word #${idx + 1} does not match your backup words. Please double-check.`
        );
        return;
      }
    }

    if (createPassword.length < 6) {
      setAuthError("Password must be at least 6 characters.");
      return;
    }
    if (createPassword !== createPasswordConfirm) {
      setAuthError("Passwords do not match.");
      return;
    }

    setAuthBusy(true);
    try {
      const derived = deriveWalletFromMnemonic(
        draftMnemonic,
        config.network.derivationPath
      );
      const vault = await encryptWalletSecret(
        {
          kind: "mnemonic",
          secret: draftMnemonic,
          address: derived.address,
          derivationPath: derived.derivationPath,
        },
        createPassword
      );
      await persistEncryptedVault(vault, rememberKeychain, createPassword);
      setStoredVault(vault);
      onVaultChanged?.(vault);
      onWalletUnlocked({
        address: derived.address,
        wif: derived.wif,
        kind: "mnemonic",
        secret: draftMnemonic,
        derivationPath: derived.derivationPath,
      });
      setDraftMnemonic("");
      setView("choose");
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : "Could not create wallet."
      );
    } finally {
      setAuthBusy(false);
    }
  }

  async function readBackupFileSelection(
    file: File | undefined,
    onLoaded: (content: string, name: string) => void,
    onFail: (msg: string) => void
  ) {
    if (!file) return;
    if (file.size > 256 * 1024) {
      onFail("Backup file exceeds maximum supported size (256 KB).");
      return;
    }
    try {
      const text = await file.text();
      onLoaded(text, file.name);
    } catch {
      onFail("Could not read selected backup file.");
    }
  }

  async function handleImportWallet(e: React.FormEvent) {
    e.preventDefault();
    setAuthError(null);

    if (importMode === "json") {
      if (!backupJsonContent.trim()) {
        setAuthError("Select a .sealnet-backup.json file first.");
        return;
      }
      if (!backupUnlockPassword) {
        setAuthError("Enter the password that protects this backup file.");
        return;
      }

      setAuthBusy(true);
      try {
        // Non-destructive: parse, decrypt, and verify address completely in memory before touching local state
        const restored = await restoreFromEncryptedBackupJson(
          backupJsonContent,
          backupUnlockPassword
        );
        const freshLocalVault = await encryptWalletSecret(
          {
            kind: restored.wallet.kind,
            secret: restored.wallet.secret,
            address: restored.wallet.address,
            derivationPath: restored.wallet.derivationPath,
          },
          backupUnlockPassword
        );
        await persistEncryptedVault(
          freshLocalVault,
          rememberKeychain,
          backupUnlockPassword
        );
        setStoredVault(freshLocalVault);
        onVaultChanged?.(freshLocalVault);
        onWalletUnlocked({
          address: restored.wallet.address,
          wif: restored.wallet.wif,
          kind: restored.wallet.kind,
          secret: restored.wallet.secret,
          derivationPath: restored.wallet.derivationPath,
        });
        setBackupJsonContent("");
        setBackupFileName(null);
        setBackupUnlockPassword("");
        setView("choose");
      } catch (err) {
        setAuthError(
          err instanceof Error
            ? err.message
            : "Could not decrypt or verify encrypted backup file."
        );
      } finally {
        setAuthBusy(false);
      }
      return;
    }

    if (importPassword.length < 6) {
      setAuthError("Password must be at least 6 characters.");
      return;
    }
    if (importPassword !== importPasswordConfirm) {
      setAuthError("Passwords do not match.");
      return;
    }

    setAuthBusy(true);
    try {
      const normalized =
        importMode === "mnemonic"
          ? normalizeMnemonic(importSecret)
          : importSecret.trim();
      const derived =
        importMode === "mnemonic"
          ? deriveWalletFromMnemonic(normalized, config.network.derivationPath)
          : deriveWalletFromWif(normalized);

      const vault = await encryptWalletSecret(
        {
          kind: importMode,
          secret: normalized,
          address: derived.address,
          derivationPath: derived.derivationPath,
        },
        importPassword
      );
      await persistEncryptedVault(vault, rememberKeychain, importPassword);
      setStoredVault(vault);
      onVaultChanged?.(vault);
      onWalletUnlocked({
        address: derived.address,
        wif: derived.wif,
        kind: importMode,
        secret: normalized,
        derivationPath: derived.derivationPath,
      });
      setImportSecret("");
      setImportPassword("");
      setImportPasswordConfirm("");
      setView("choose");
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : "Could not import wallet."
      );
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleUnlockVault(e: React.FormEvent) {
    e.preventDefault();
    if (!storedVault) return;
    setAuthError(null);
    setAuthBusy(true);
    try {
      const plain = await decryptWalletSecret(storedVault, unlockPassword);
      const derived =
        plain.kind === "mnemonic"
          ? deriveWalletFromMnemonic(plain.secret, plain.derivationPath)
          : deriveWalletFromWif(plain.secret);
      onWalletUnlocked({
        address: derived.address,
        wif: derived.wif,
        kind: plain.kind,
        secret: plain.secret,
        derivationPath: derived.derivationPath,
      });
      setUnlockPassword("");
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Incorrect password.");
    } finally {
      setAuthBusy(false);
    }
  }

  function openResetDialog(mode: "switch" | "remove") {
    setResetDialogMode(mode);
    setResetPasswordInput("");
    setResetError(null);
  }

  async function handleConfirmResetVault(e: React.FormEvent) {
    e.preventDefault();
    if (!resetDialogMode) return;
    setResetError(null);
    const input = resetPasswordInput;
    const vaultToCheck = storedVault || (await readEncryptedVault());

    setResetBusy(true);
    try {
      if (vaultToCheck) {
        const allowKeywordReset =
          resetDialogMode === "switch" && input.trim() === "RESET";
        if (!allowKeywordReset) {
          if (!input) {
            setResetError(
              resetDialogMode === "switch"
                ? "Enter your wallet password, or type RESET to wipe this vault."
                : "Enter your current wallet password to confirm removal."
            );
            return;
          }
          try {
            await decryptWalletSecret(vaultToCheck, input);
          } catch {
            setResetError(
              resetDialogMode === "switch"
                ? "Incorrect password. Enter your wallet password or type RESET."
                : "Incorrect wallet password."
            );
            return;
          }
        }
      } else if (input.trim() !== "DELETE" && input.trim() !== "RESET") {
        setResetError("Type DELETE to confirm removing local wallet data.");
        return;
      }

      await clearEncryptedVault(vaultToCheck?.address || activeWallet?.address);
      hasAttemptedAutoUnlockRef.current = false;
      setStoredVault(null);
      setRevealSecret(false);
      setRevealedSecretText(null);
      setUnlockPassword("");
      setAuthError(null);
      onVaultChanged?.(null);
      onWalletUnlocked(null);
      setExplorerState(null);
      onExplorerStateChanged?.(null);
      setResetDialogMode(null);
      setResetPasswordInput("");
      setView("choose");
    } finally {
      setResetBusy(false);
    }
  }

  function handleLockWalletClick() {
    hasAttemptedAutoUnlockRef.current = true;
    setRevealSecret(false);
    setRevealedSecretText(null);
    setRevealDialogOpen(false);
    setRevealPasswordInput("");
    setRevealError(null);
    if (onLockWallet) {
      onLockWallet();
    } else {
      onWalletUnlocked(null);
    }
  }

  async function handleConfirmRevealSecret(e: React.FormEvent) {
    e.preventDefault();
    setRevealError(null);
    if (!revealPasswordInput) {
      setRevealError("Enter your current wallet password to reveal.");
      return;
    }
    setRevealBusy(true);
    try {
      const vaultToDecrypt = storedVault || (await readEncryptedVault());
      if (!vaultToDecrypt) {
        setRevealError("Encrypted vault file not found on disk.");
        return;
      }
      const plain = await decryptWalletSecret(vaultToDecrypt, revealPasswordInput);
      setRevealedSecretText(plain.secret);
      setRevealSecret(true);
      setRevealDialogOpen(false);
      setRevealPasswordInput("");
    } catch {
      setRevealError("Incorrect wallet password.");
    } finally {
      setRevealBusy(false);
    }
  }

  function openVerifiedBackupExport() {
    setExportError(null);
    setExportPasswordInput("");
    setExportDialogOpen(true);
  }

  async function handleConfirmExportBackup(e: React.FormEvent) {
    e.preventDefault();
    setExportError(null);
    if (!activeWallet) return;
    if (!exportPasswordInput) {
      setExportError("Enter your current wallet password to encrypt & verify.");
      return;
    }
    const vaultToExport = storedVault || (await readEncryptedVault());
    if (!vaultToExport) {
      setExportError("Local encrypted vault could not be loaded.");
      return;
    }

    setExportBusy(true);
    try {
      const res = await exportEncryptedBackupToFile(vaultToExport, {
        password: exportPasswordInput,
        expectedAddress: activeWallet.address,
      });
      if (res.saved) {
        setUsbExportMsg(
          res.path
            ? `Verified & saved encrypted backup to: ${res.path}`
            : "Verified & exported encrypted backup successfully."
        );
        setExportDialogOpen(false);
        setExportPasswordInput("");
      }
    } catch (err) {
      setExportError(
        err instanceof Error ? err.message : "Backup export verification failed."
      );
    } finally {
      setExportBusy(false);
    }
  }

  async function handleConfirmRestoreFromBackupModal(e: React.FormEvent) {
    e.preventDefault();
    setRestoreBackupError(null);
    if (!restoreBackupJson.trim()) {
      setRestoreBackupError("Select a .sealnet-backup.json file first.");
      return;
    }
    if (!restoreBackupPassword) {
      setRestoreBackupError("Enter the password for this backup file.");
      return;
    }

    setRestoreBackupBusy(true);
    try {
      // Non-destructive: validate schema, decrypt, and verify re-derived address BEFORE altering local vault
      const restored = await restoreFromEncryptedBackupJson(
        restoreBackupJson,
        restoreBackupPassword
      );
      const freshVault = await encryptWalletSecret(
        {
          kind: restored.wallet.kind,
          secret: restored.wallet.secret,
          address: restored.wallet.address,
          derivationPath: restored.wallet.derivationPath,
        },
        restoreBackupPassword
      );
      await persistEncryptedVault(
        freshVault,
        rememberKeychain,
        restoreBackupPassword
      );
      setStoredVault(freshVault);
      onVaultChanged?.(freshVault);
      setExplorerState(null);
      onExplorerStateChanged?.(null);
      onWalletUnlocked({
        address: restored.wallet.address,
        wif: restored.wallet.wif,
        kind: restored.wallet.kind,
        secret: restored.wallet.secret,
        derivationPath: restored.wallet.derivationPath,
      });
      setRestoreBackupDialogOpen(false);
      setRestoreBackupJson("");
      setRestoreBackupFileName(null);
      setRestoreBackupPassword("");
      setUsbExportMsg(
        `Restored and verified wallet ${truncateAddressMiddle(restored.wallet.address)} from backup.`
      );
    } catch (err) {
      setRestoreBackupError(
        err instanceof Error
          ? err.message
          : "Backup verification failed. Your existing wallet was left untouched."
      );
    } finally {
      setRestoreBackupBusy(false);
    }
  }

  function clearPendingTransferModal() {
    setPendingTransfer(null);
    setBroadcastReceipt(null);
    setCopiedBroadcastTxId(false);
    setTransferPassword("");
    setShowTransferPassword(false);
    setTransferModalError(null);
  }

  function handleSaveInlineAddress() {
    setInlineSaveError(null);
    try {
      const next = upsertSavedAddress(savedAddresses, {
        label: inlineSaveLabel,
        address: recipient,
      });
      writeSavedAddresses(next);
      setSavedAddresses(next);
      setInlineSaveOpen(false);
      setInlineSaveLabel("");
    } catch (err) {
      setInlineSaveError(
        err instanceof Error ? err.message : "Could not save address."
      );
    }
  }

  function handleSaveModalAddress(e: React.FormEvent) {
    e.preventDefault();
    setAddressBookError(null);
    try {
      const next = upsertSavedAddress(savedAddresses, {
        label: addressBookLabelInput,
        address: addressBookAddressInput,
      });
      writeSavedAddresses(next);
      setSavedAddresses(next);
      setAddressBookLabelInput("");
      setAddressBookAddressInput("");
    } catch (err) {
      setAddressBookError(
        err instanceof Error ? err.message : "Could not save address."
      );
    }
  }

  function handleDeleteSavedAddress(idOrAddress: string) {
    const next = removeSavedAddress(savedAddresses, idOrAddress);
    writeSavedAddresses(next);
    setSavedAddresses(next);
  }

  function handlePickSavedAddress(entry: SavedAddressEntry) {
    setRecipient(entry.address);
    clearPendingTransferModal();
    setTxError(null);
    setInlineSaveOpen(false);
    setInlineSaveError(null);
    setAddressBookOpen(false);
  }

  function handlePrepareSend(e: React.FormEvent) {
    e.preventDefault();
    if (!activeWallet) return;
    setTxError(null);
    setBroadcastResult(null);
    clearPendingTransferModal();

    try {
      const amount = Number(amountInput);
      const feeRate =
        FEE_TIERS.find((f) => f.id === feeTier)?.satPerByte ??
        config.network.defaultFeeRateSatPerByte;
      const utxos = explorerState?.utxos ?? [];

      const maxSendValue =
        sendAsset === "SLNT"
          ? utxos.length > 0
            ? estimateMaxSendableSlnt(utxos, feeRate)
            : Math.max(0, Number((slntBal - 0.001).toFixed(8)))
          : sealgoldBal;
      if (
        sendAsset === "SLNT" &&
        slntSpendableSummary.spendableUtxoCount > MAX_SLNT_INPUTS_PER_TX &&
        Number.isFinite(amount) &&
        amount > maxSendValue
      ) {
        setTxError(
          `Max for one transfer right now is ${maxSendValue.toFixed(8)} SLNT.`
        );
        return;
      }

      const built =
        sendAsset === "SLNT"
          ? buildAndSignSlntTransaction({
              utxos,
              fromAddress: activeWallet.address,
              toAddress: recipient.trim(),
              amountSlnt: amount,
              wif: activeWallet.wif,
              feeRateSatPerByte: feeRate,
            })
          : buildAndSignAssetTransaction({
              utxos,
              fromAddress: activeWallet.address,
              toAddress: recipient.trim(),
              assetName: config.network.secondaryAsset,
              amountAsset: amount,
              wif: activeWallet.wif,
              feeRateSatPerByte: feeRate,
            });
      setPendingTransfer({
        asset: built.asset,
        toAddress: built.toAddress,
        amountSent: built.amountSent,
        feeRate,
        feeSlnt: built.feeSlnt,
        inputCount: built.inputCount,
        sizeBytes: built.sizeBytes,
      });
    } catch (err) {
      const rawMsg =
        err instanceof Error ? err.message : "Could not prepare transfer.";
      if (
        rawMsg.toLowerCase().includes("no spendable") &&
        !rawMsg.toLowerCase().includes("immature") &&
        !rawMsg.toLowerCase().includes("confirmation")
      ) {
        setTxError(
          `You don't have enough ${
            sendAsset === "SLNT" ? "SLNT" : "SealGold"
          } to send yet. Mine or receive coins first!`
        );
      } else {
        setTxError(rawMsg);
      }
    }
  }

  async function handleConfirmBroadcast(e: React.FormEvent) {
    e.preventDefault();
    if (!pendingTransfer || !activeWallet) return;
    setTransferModalError(null);

    if (!transferPassword) {
      setTransferModalError("Enter your wallet password to authorize this transfer.");
      return;
    }

    setBroadcastBusy(true);
    try {
      const vaultToVerify = storedVault || (await readEncryptedVault());
      if (!vaultToVerify) {
        setTransferModalError("Encrypted wallet vault not found on this device.");
        return;
      }

      let plain;
      try {
        plain = await decryptWalletSecret(vaultToVerify, transferPassword);
      } catch {
        setTransferModalError("Incorrect wallet password. Please try again.");
        return;
      }

      const derived =
        plain.kind === "mnemonic"
          ? deriveWalletFromMnemonic(plain.secret, plain.derivationPath)
          : deriveWalletFromWif(plain.secret);

      if (derived.address !== activeWallet.address) {
        setTransferModalError(
          "Verified vault address does not match the active wallet."
        );
        return;
      }

      const utxos = explorerState?.utxos ?? [];
      const signed =
        pendingTransfer.asset === "SLNT"
          ? buildAndSignSlntTransaction({
              utxos,
              fromAddress: derived.address,
              toAddress: pendingTransfer.toAddress,
              amountSlnt: pendingTransfer.amountSent,
              wif: derived.wif,
              feeRateSatPerByte: pendingTransfer.feeRate,
            })
          : buildAndSignAssetTransaction({
              utxos,
              fromAddress: derived.address,
              toAddress: pendingTransfer.toAddress,
              assetName: config.network.secondaryAsset,
              amountAsset: pendingTransfer.amountSent,
              wif: derived.wif,
              feeRateSatPerByte: pendingTransfer.feeRate,
            });

      const res = await broadcastSignedTransaction(signed.rawHex, config);
      const receipt = {
        txid: res.txid,
        asset: pendingTransfer.asset,
        amountSent: pendingTransfer.amountSent,
        toAddress: pendingTransfer.toAddress,
        feeSlnt: pendingTransfer.feeSlnt,
      };

      const optimisticTx = {
        txid: res.txid,
        time: Math.floor(Date.now() / 1000),
        confirmations: 0,
        slntDelta:
          pendingTransfer.asset === "SLNT"
            ? Number(
                (-(pendingTransfer.amountSent + pendingTransfer.feeSlnt)).toFixed(
                  8
                )
              )
            : Number((-pendingTransfer.feeSlnt).toFixed(8)),
        assetDeltas:
          pendingTransfer.asset !== "SLNT"
            ? [
                {
                  name: config.network.secondaryAsset,
                  delta: -pendingTransfer.amountSent,
                },
              ]
            : undefined,
        kind: "Sent",
      };

      const baseState = explorerState ?? {
        address: activeWallet.address,
        balanceSlnt: 0,
        receivedSlnt: 0,
        sentSlnt: 0,
        sealgoldBalance: 0,
        assetBalances: [],
        utxos: [],
        transactions: [],
        txCount: 0,
        blockHeight: 0,
        explorerReachable: true,
        lastSyncedAt: new Date().toISOString(),
      };
      const optimisticState: WalletExplorerState = {
        ...baseState,
        txCount: Math.max(baseState.txCount, baseState.transactions.length) + 1,
        transactions: [
          optimisticTx,
          ...baseState.transactions.filter((t) => t.txid !== res.txid),
        ],
      };
      setExplorerState((prev) => mergeWalletExplorerState(prev, optimisticState));
      onExplorerStateChanged?.(optimisticState);

      setBroadcastResult(res.txid);
      setPendingTransfer(null);
      setTransferPassword("");
      setShowTransferPassword(false);
      setTransferModalError(null);
      setBroadcastReceipt(receipt);
      setAmountInput("");
      setIsMaxSelected(false);
      setRecipient("");
      void refreshExplorer();
    } catch (err) {
      setTransferModalError(
        err instanceof Error ? err.message : "Could not send right now."
      );
    } finally {
      setBroadcastBusy(false);
    }
  }

  async function copyText(text: string, setFlag: (v: boolean) => void) {
    try {
      await navigator.clipboard.writeText(text);
      setFlag(true);
      window.setTimeout(() => setFlag(false), 1800);
    } catch {
      // Clipboard blocked
    }
  }

  if (checkingVault) {
    return (
      <div className="rounded-3xl border border-white/10 bg-[#0E261D]/80 p-10 text-center text-sm text-[#CBD5E1]">
        Opening your wallet...
      </div>
    );
  }

  // 1. LOCKED VAULT SCREEN
  if (!activeWallet && storedVault) {
    return (
      <div className="mx-auto max-w-xl rounded-3xl border border-[#D4AF37]/30 bg-[#0E261D]/[0.96] p-6 sm:p-8">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[#194232] text-[#D4AF37]">
            <Lock className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-xl font-semibold tracking-[-0.015em] text-[#F8FAFC]">
              Unlock Your Wallet
            </h2>
            <p className="font-mono text-xs text-[#F3E5AB]">
              {storedVault.address}
            </p>
          </div>
        </div>

        <form onSubmit={handleUnlockVault} className="mt-6 space-y-4">
          <div>
            <label className="block text-xs font-semibold text-[#CBD5E1]">
              Wallet Password
            </label>
            <input
              type="password"
              required
              value={unlockPassword}
              onChange={(e) => setUnlockPassword(e.target.value)}
              placeholder="Enter your password..."
              className="mt-1.5 h-11 w-full rounded-xl border border-white/10 bg-[#081913] px-3.5 text-sm text-[#F8FAFC] focus:border-[#D4AF37] focus:outline-none"
            />
          </div>

          {authError && (
            <div className="flex items-center gap-2 rounded-xl border border-red-400/30 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-200">
              <AlertTriangle className="h-4 w-4 shrink-0 text-red-300" />
              <span>{authError}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <button
              type="button"
              onClick={() => openResetDialog("switch")}
              className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-[#94A3B8] hover:text-red-300"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Switch / Reset Wallet</span>
            </button>

            <button
              type="submit"
              disabled={authBusy}
              className="inline-flex cursor-pointer items-center gap-2 rounded-full bg-[#D4AF37] px-6 py-2.5 text-xs font-extrabold text-[#081913] hover:bg-[#F59E0B] disabled:opacity-60"
            >
              <Unlock className="h-3.5 w-3.5" />
              <span>{authBusy ? "Unlocking..." : "Unlock Wallet"}</span>
            </button>
          </div>
        </form>
      </div>
    );
  }

  // 2. ONBOARDING (CREATE OR IMPORT)
  if (!activeWallet) {
    return (
      <div className="space-y-6">
        {view === "choose" && (
          <div className="space-y-5">
            {/* Compact Reassurance Banner */}
            <div className="rounded-3xl border border-[#D4AF37]/25 bg-gradient-to-r from-[#194232]/85 via-[#0E261D] to-[#081913] px-6 py-4">
              <div className="inline-flex items-center gap-1.5 rounded-full border border-[#10B981]/35 bg-[#10B981]/10 px-3 py-1 text-[11px] font-bold uppercase tracking-wider text-[#10B981]">
                <ShieldCheck className="h-3.5 w-3.5" />
                <span>Private &amp; Password-Protected</span>
              </div>
              <h2 className="mt-2 text-xl font-semibold tracking-[-0.015em] text-[#F8FAFC]">
                Ready to Mine $SLNT &amp; Collect SEALGOLD
              </h2>
              <p className="mt-1 text-sm leading-relaxed text-[#CBD5E1]/90">
                Create a new wallet in 30 seconds or bring back an existing one.
                Your recovery words stay locked with your password on this PC.
              </p>
            </div>

            {/* Two Balanced Setup Cards */}
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
              {/* Create New Wallet */}
              <div className="flex flex-col justify-between rounded-3xl border border-[#D4AF37]/35 bg-gradient-to-b from-[#194232]/80 to-[#0E261D] p-6">
                <div>
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-[#D4AF37]/40 bg-[#194232] px-3 py-1 text-xs font-semibold text-[#F3E5AB]">
                    <PlusCircle className="h-3.5 w-3.5 text-[#D4AF37]" />
                    <span>New to SealNet · 30 Seconds</span>
                  </span>
                  <h3 className="mt-3.5 text-2xl font-semibold tracking-[-0.015em] text-[#F8FAFC]">
                    Create a New Wallet
                  </h3>
                  <p className="mt-2 text-sm leading-relaxed text-[#CBD5E1]">
                    Get your own personal SealNet wallet address for 1-click
                    mining payouts and{" "}
                    <strong className="text-[#F59E0B]">SEALGOLD</strong>{" "}
                    rewards.
                  </p>

                  <ul className="mt-4 space-y-2.5 text-sm text-[#CBD5E1]">
                    <li className="flex items-start gap-2.5">
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#10B981]" />
                      <span>
                        12 secret recovery words with a quick 3-word check
                      </span>
                    </li>
                    <li className="flex items-start gap-2.5">
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#10B981]" />
                      <span>
                        Protected by your own wallet password on this PC
                      </span>
                    </li>
                    <li className="flex items-start gap-2.5">
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#10B981]" />
                      <span>
                        1-click USB backup file support for safekeeping
                      </span>
                    </li>
                  </ul>
                </div>

                <button
                  type="button"
                  onClick={startNewWalletFlow}
                  className="mt-6 inline-flex h-12 w-full cursor-pointer items-center justify-center gap-2 rounded-full bg-gradient-to-r from-[#D4AF37] to-[#F59E0B] px-6 text-sm font-extrabold text-[#081913] shadow-[0_0_24px_rgba(245,158,11,0.28)] transition-all hover:brightness-105"
                >
                  <PlusCircle className="h-4 w-4" />
                  <span>Create My Wallet →</span>
                </button>
              </div>

              {/* Restore Existing Wallet */}
              <div className="flex flex-col justify-between rounded-3xl border border-white/10 bg-[#0E261D]/90 p-6">
                <div>
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-[#081913] px-3 py-1 text-xs font-semibold text-[#94A3B8]">
                    <KeyRound className="h-3.5 w-3.5 text-[#10B981]" />
                    <span>Already Have a Wallet?</span>
                  </span>
                  <h3 className="mt-3.5 text-2xl font-semibold tracking-[-0.015em] text-[#F8FAFC]">
                    Restore Existing Wallet
                  </h3>
                  <p className="mt-2 text-sm leading-relaxed text-[#94A3B8]">
                    Choose how you want to bring back your{" "}
                    <strong className="text-[#F8FAFC]">SLNT</strong> balance and{" "}
                    <strong className="text-[#F59E0B]">SEALGOLD</strong>{" "}
                    rewards.
                  </p>

                  <div className="mt-4 space-y-2.5">
                    <button
                      type="button"
                      onClick={() => {
                        setAuthError(null);
                        setImportMode("json");
                        setView("import");
                      }}
                      className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-2xl border border-[#D4AF37]/40 bg-[#194232]/85 px-4 py-3 text-left transition-colors hover:border-[#D4AF37] hover:bg-[#194232]"
                    >
                      <div className="flex items-center gap-3">
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#D4AF37]/35 bg-[#081913] text-[#D4AF37]">
                          <HardDriveDownload className="h-4 w-4" />
                        </div>
                        <div>
                          <div className="text-sm font-bold text-[#F3E5AB]">
                            Encrypted Backup File (.json)
                          </div>
                          <div className="text-xs text-[#CBD5E1]/85">
                            Load a saved backup file from your PC or USB drive
                          </div>
                        </div>
                      </div>
                      <ArrowUpRight className="h-4 w-4 shrink-0 text-[#D4AF37]" />
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setAuthError(null);
                        setImportMode("mnemonic");
                        setView("import");
                      }}
                      className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-2xl border border-[#10B981]/30 bg-[#081913]/90 px-4 py-3 text-left transition-colors hover:border-[#10B981]/60 hover:bg-[#194232]/50"
                    >
                      <div className="flex items-center gap-3">
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#10B981]/35 bg-[#0E261D] text-[#10B981]">
                          <Upload className="h-4 w-4" />
                        </div>
                        <div>
                          <div className="text-sm font-bold text-[#F8FAFC]">
                            12 or 24 Recovery Words
                          </div>
                          <div className="text-xs text-[#94A3B8]">
                            Restore using your written secret recovery words
                          </div>
                        </div>
                      </div>
                      <ArrowUpRight className="h-4 w-4 shrink-0 text-[#10B981]" />
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setAuthError(null);
                        setImportMode("wif");
                        setView("import");
                      }}
                      className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-2xl border border-white/10 bg-[#081913]/75 px-4 py-3 text-left transition-colors hover:border-white/25 hover:bg-[#194232]/35"
                    >
                      <div className="flex items-center gap-3">
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-white/15 bg-[#0E261D] text-[#CBD5E1]">
                          <KeyRound className="h-4 w-4" />
                        </div>
                        <div>
                          <div className="text-sm font-bold text-[#F8FAFC]">
                            Private Key
                          </div>
                          <div className="text-xs text-[#94A3B8]">
                            Restore using an exported SealNet secret key
                          </div>
                        </div>
                      </div>
                      <ArrowUpRight className="h-4 w-4 shrink-0 text-[#94A3B8]" />
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {/* Bottom 3-Step Flow Strip */}
            <div className="grid grid-cols-1 gap-3 rounded-2xl border border-white/10 bg-[#081913]/85 p-3.5 sm:grid-cols-3">
              <div className="flex items-center gap-3 px-2">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[#D4AF37]/40 bg-[#194232] font-mono text-xs font-extrabold text-[#F3E5AB]">
                  1
                </span>
                <div>
                  <div className="text-xs font-bold text-[#F8FAFC]">
                    Create or Restore Wallet
                  </div>
                  <div className="text-[11px] text-[#94A3B8]">
                    Save 12 words or load a backup file
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-3 px-2">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[#10B981]/40 bg-[#194232]/70 font-mono text-xs font-extrabold text-[#10B981]">
                  2
                </span>
                <div>
                  <div className="text-xs font-bold text-[#F8FAFC]">
                    Set Your Password
                  </div>
                  <div className="text-[11px] text-[#94A3B8]">
                    Used to unlock and confirm transfers
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-3 px-2">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[#F59E0B]/40 bg-[#194232]/70 font-mono text-xs font-extrabold text-[#F59E0B]">
                  3
                </span>
                <div>
                  <div className="text-xs font-bold text-[#F8FAFC]">
                    Start 1-Click Mining
                  </div>
                  <div className="text-[11px] text-[#94A3B8]">
                    Rewards go straight to your wallet
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {view === "create-show" && (
          <div className="mx-auto max-w-2xl rounded-3xl border border-[#D4AF37]/30 bg-[#0E261D]/95 p-6 sm:p-8">
            <div className="flex items-center justify-between gap-3">
              <div>
                <span className="text-xs font-bold uppercase tracking-wider text-[#D4AF37]">
                  Step 1 of 2 · Save Your 12 Backup Words
                </span>
                <h2 className="mt-1 text-xl font-semibold tracking-[-0.015em] text-[#F8FAFC]">
                  Write Down These 12 Words
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setView("choose")}
                className="cursor-pointer text-xs text-[#94A3B8] hover:text-[#F8FAFC]"
              >
                Cancel
              </button>
            </div>

            <p className="mt-2 text-xs leading-relaxed text-[#94A3B8]">
              These 12 words let you recover your{" "}
              <strong className="text-[#10B981]">$SLNT</strong> and{" "}
              <strong className="text-[#F59E0B]">SEALGOLD</strong> if you ever
              switch PCs. Keep them somewhere safe and private.
            </p>

            <div className="mt-5 grid grid-cols-2 gap-2.5 sm:grid-cols-3">
              {draftWords.map((word, idx) => (
                <div
                  key={`${idx}-${word}`}
                  className="flex items-center gap-2 rounded-xl border border-white/10 bg-[#081913] px-3 py-2.5 font-mono text-xs"
                >
                  <span className="w-5 text-[#94A3B8]">{idx + 1}.</span>
                  <span className="font-semibold text-[#F3E5AB]">{word}</span>
                </div>
              ))}
            </div>

            <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => copyText(draftMnemonic, setCopiedMnemonic)}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-white/15 bg-[#081913] px-4 py-2 text-xs font-semibold text-[#CBD5E1] hover:text-[#F8FAFC]"
              >
                {copiedMnemonic ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-[#10B981]" />
                    <span>Copied Words</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    <span>Copy Words</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  setAuthError(null);
                  setView("create-verify");
                }}
                className="inline-flex cursor-pointer items-center gap-2 rounded-full bg-[#D4AF37] px-6 py-2.5 text-xs font-extrabold text-[#081913] hover:bg-[#F59E0B]"
              >
                <span>I Saved Them — Next →</span>
              </button>
            </div>
          </div>
        )}

        {view === "create-verify" && (
          <form
            onSubmit={handleFinishCreateWallet}
            className="mx-auto max-w-2xl rounded-3xl border border-[#D4AF37]/30 bg-[#0E261D]/95 p-6 sm:p-8"
          >
            <div className="flex items-center justify-between gap-3">
              <div>
                <span className="text-sm font-bold uppercase tracking-wider text-[#10B981]">
                  Step 2 of 2 · Confirm Backup &amp; Set Password
                </span>
                <h2 className="mt-1 text-2xl font-semibold tracking-[-0.015em] text-[#F8FAFC]">
                  Quick Check (3 Words)
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setView("create-show")}
                className="cursor-pointer text-sm text-[#94A3B8] hover:text-[#F8FAFC]"
              >
                ← Back
              </button>
            </div>

            <div className="mt-5 grid grid-cols-1 gap-3.5 sm:grid-cols-3">
              {verifyIndices.map((idx) => (
                <div key={idx}>
                  <label className="block font-mono text-sm font-semibold text-[#F3E5AB]">
                    Word #{idx + 1}
                  </label>
                  <input
                    type="text"
                    required
                    autoComplete="off"
                    spellCheck={false}
                    value={verifyInputs[idx] || ""}
                    onChange={(e) =>
                      setVerifyInputs((prev) => ({
                        ...prev,
                        [idx]: e.target.value,
                      }))
                    }
                    placeholder={`Word #${idx + 1}`}
                    className="mt-1.5 h-11 w-full rounded-xl border border-white/10 bg-[#081913] px-3.5 font-mono text-sm text-[#F8FAFC] focus:border-[#D4AF37] focus:outline-none"
                  />
                </div>
              ))}
            </div>

            <div className="mt-5 grid grid-cols-1 gap-4 border-t border-white/10 pt-5 sm:grid-cols-2">
              <div>
                <label className="block text-sm font-semibold text-[#CBD5E1]">
                  Create a Wallet Password (min 6 chars)
                </label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={createPassword}
                  onChange={(e) => setCreatePassword(e.target.value)}
                  placeholder="Protects your wallet on this PC"
                  className="mt-1.5 h-11 w-full rounded-xl border border-white/10 bg-[#081913] px-3.5 text-sm text-[#F8FAFC] focus:border-[#D4AF37] focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-sm font-semibold text-[#CBD5E1]">
                  Confirm Password
                </label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={createPasswordConfirm}
                  onChange={(e) => setCreatePasswordConfirm(e.target.value)}
                  placeholder="Re-enter password"
                  className="mt-1.5 h-11 w-full rounded-xl border border-white/10 bg-[#081913] px-3.5 text-sm text-[#F8FAFC] focus:border-[#D4AF37] focus:outline-none"
                />
              </div>
            </div>

            <label className="mt-4 flex cursor-pointer items-center gap-2.5 text-sm text-[#CBD5E1]">
              <input
                type="checkbox"
                checked={rememberKeychain}
                onChange={(e) => setRememberKeychain(e.target.checked)}
                className="h-4 w-4 accent-[#10B981]"
              />
              <span>Keep me signed in on this Windows/Linux user account</span>
            </label>

            {authError && (
              <div className="mt-4 flex items-center gap-2 rounded-xl border border-red-400/30 bg-red-500/10 px-4 py-3 text-sm text-red-200">
                <AlertTriangle className="h-4 w-4 shrink-0 text-red-300" />
                <span>{authError}</span>
              </div>
            )}

            <div className="mt-6 flex justify-end">
              <button
                type="submit"
                disabled={authBusy}
                className="inline-flex cursor-pointer items-center gap-2 rounded-full bg-[#10B981] px-7 py-3 text-sm font-extrabold text-[#081913] hover:bg-[#34D399] disabled:opacity-60"
              >
                <ShieldCheck className="h-4 w-4" />
                <span>
                  {authBusy ? "Saving Wallet..." : "Finish & Open My Wallet"}
                </span>
              </button>
            </div>
          </form>
        )}

        {view === "import" && (
          <form
            onSubmit={handleImportWallet}
            className="mx-auto max-w-2xl rounded-3xl border border-white/15 bg-[#0E261D]/95 p-6 sm:p-8"
          >
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-xl font-semibold tracking-[-0.015em] text-[#F8FAFC]">
                Restore Existing Wallet
              </h2>
              <button
                type="button"
                onClick={() => setView("choose")}
                className="cursor-pointer text-xs text-[#94A3B8] hover:text-[#F8FAFC]"
              >
                ← Back
              </button>
            </div>

            <div className="mt-4 inline-flex flex-wrap rounded-full border border-white/10 bg-[#081913] p-1">
              <button
                type="button"
                onClick={() => {
                  setAuthError(null);
                  setImportMode("mnemonic");
                  setImportSecret("");
                }}
                className={`cursor-pointer rounded-full px-4 py-1.5 text-xs font-semibold ${
                  importMode === "mnemonic"
                    ? "bg-[#194232] text-[#F3E5AB]"
                    : "text-[#94A3B8]"
                }`}
              >
                12 / 24 Backup Words
              </button>
              <button
                type="button"
                onClick={() => {
                  setAuthError(null);
                  setImportMode("wif");
                  setImportSecret("");
                }}
                className={`cursor-pointer rounded-full px-4 py-1.5 text-xs font-semibold ${
                  importMode === "wif"
                    ? "bg-[#194232] text-[#F3E5AB]"
                    : "text-[#94A3B8]"
                }`}
              >
                Private Key (WIF)
              </button>
              <button
                type="button"
                onClick={() => {
                  setAuthError(null);
                  setImportMode("json");
                }}
                className={`cursor-pointer rounded-full px-4 py-1.5 text-xs font-semibold ${
                  importMode === "json"
                    ? "bg-[#194232] text-[#F3E5AB]"
                    : "text-[#94A3B8]"
                }`}
              >
                Encrypted Backup (.json)
              </button>
            </div>

            {importMode === "json" ? (
              <div className="mt-4 space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-[#CBD5E1]">
                    Select your `.sealnet-backup.json` file
                  </label>
                  <input
                    type="file"
                    accept=".json,.sealnet-backup.json,application/json"
                    onChange={(e) => {
                      setAuthError(null);
                      void readBackupFileSelection(
                        e.target.files?.[0],
                        (text, name) => {
                          setBackupJsonContent(text);
                          setBackupFileName(name);
                        },
                        (msg) => setAuthError(msg)
                      );
                    }}
                    className="mt-1.5 block w-full cursor-pointer rounded-xl border border-dashed border-[#D4AF37]/40 bg-[#081913] px-3.5 py-3 text-xs text-[#F3E5AB] file:mr-3 file:cursor-pointer file:rounded-full file:border-0 file:bg-[#194232] file:px-3.5 file:py-1.5 file:text-xs file:font-semibold file:text-[#F3E5AB]"
                  />
                  {backupFileName && (
                    <p className="mt-1.5 font-mono text-[11px] text-[#94A3B8]">
                      Selected: {backupFileName}
                    </p>
                  )}
                </div>

                {onboardingBackupPreview && (
                  <div
                    className={`flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-xs ${
                      onboardingBackupPreview.valid
                        ? "border-[#10B981]/30 bg-[#10B981]/10 text-[#10B981]"
                        : "border-red-400/30 bg-red-500/10 text-red-200"
                    }`}
                  >
                    {onboardingBackupPreview.valid ? (
                      <>
                        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                        <span>
                          Backup verified (Schema v
                          {onboardingBackupPreview.schemaVersion} ·{" "}
                          {onboardingBackupPreview.network}):{" "}
                          <code className="font-mono font-bold">
                            {onboardingBackupPreview.address}
                          </code>
                        </span>
                      </>
                    ) : (
                      <>
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-300" />
                        <span>{onboardingBackupPreview.error}</span>
                      </>
                    )}
                  </div>
                )}

                <div>
                  <label className="block text-xs font-semibold text-[#CBD5E1]">
                    Backup Password
                  </label>
                  <input
                    type="password"
                    required
                    value={backupUnlockPassword}
                    onChange={(e) => setBackupUnlockPassword(e.target.value)}
                    placeholder="Enter the password used when exporting this backup"
                    className="mt-1.5 h-10 w-full rounded-xl border border-white/10 bg-[#081913] px-3 text-xs text-[#F8FAFC] focus:border-[#D4AF37] focus:outline-none"
                  />
                </div>
              </div>
            ) : (
              <>
                <div className="mt-4">
                  <label className="block text-xs font-semibold text-[#CBD5E1]">
                    {importMode === "mnemonic"
                      ? "Enter your 12 or 24 backup words separated by spaces"
                      : "Paste your SealNet private key (WIF)"}
                  </label>
                  <textarea
                    rows={importMode === "mnemonic" ? 3 : 2}
                    required
                    spellCheck={false}
                    value={importSecret}
                    onChange={(e) => setImportSecret(e.target.value)}
                    placeholder={
                      importMode === "mnemonic"
                        ? "word1 word2 word3 ... word12"
                        : "L... or K..."
                    }
                    className="mt-1.5 w-full rounded-xl border border-white/10 bg-[#081913] p-3 font-mono text-xs text-[#F3E5AB] focus:border-[#D4AF37] focus:outline-none"
                  />
                </div>

                {importMnemonicDiagnostic && !importMnemonicDiagnostic.valid && (
                  <div className="mt-2.5 flex items-center gap-2 rounded-xl border border-[#F59E0B]/30 bg-[#F59E0B]/10 px-3.5 py-2 text-xs text-[#F3E5AB]">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-[#F59E0B]" />
                    <span>{importMnemonicDiagnostic.error}</span>
                  </div>
                )}

                {importPreviewWallet && (
                  <div className="mt-3 flex items-center gap-2 rounded-xl border border-[#10B981]/30 bg-[#10B981]/10 px-3.5 py-2 text-xs text-[#10B981]">
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                    <span>
                      Wallet found:{" "}
                      <code className="font-mono font-bold">
                        {importPreviewWallet.address}
                      </code>
                    </span>
                  </div>
                )}

                <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-semibold text-[#CBD5E1]">
                      Wallet Password
                    </label>
                    <input
                      type="password"
                      required
                      minLength={6}
                      value={importPassword}
                      onChange={(e) => setImportPassword(e.target.value)}
                      className="mt-1.5 h-10 w-full rounded-xl border border-white/10 bg-[#081913] px-3 text-xs text-[#F8FAFC] focus:border-[#D4AF37] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[#CBD5E1]">
                      Confirm Password
                    </label>
                    <input
                      type="password"
                      required
                      minLength={6}
                      value={importPasswordConfirm}
                      onChange={(e) => setImportPasswordConfirm(e.target.value)}
                      className="mt-1.5 h-10 w-full rounded-xl border border-white/10 bg-[#081913] px-3 text-xs text-[#F8FAFC] focus:border-[#D4AF37] focus:outline-none"
                    />
                  </div>
                </div>
              </>
            )}

            <label className="mt-4 flex cursor-pointer items-center gap-2.5 text-xs text-[#CBD5E1]">
              <input
                type="checkbox"
                checked={rememberKeychain}
                onChange={(e) => setRememberKeychain(e.target.checked)}
                className="h-4 w-4 accent-[#10B981]"
              />
              <span>Keep me signed in on this Windows/Linux user account</span>
            </label>

            {authError && (
              <div className="mt-4 flex items-center gap-2 rounded-xl border border-red-400/30 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-200">
                <AlertTriangle className="h-4 w-4 shrink-0 text-red-300" />
                <span>{authError}</span>
              </div>
            )}

            <div className="mt-6 flex justify-end">
              <button
                type="submit"
                disabled={authBusy}
                className="inline-flex cursor-pointer items-center gap-2 rounded-full bg-[#D4AF37] px-6 py-2.5 text-xs font-extrabold text-[#081913] hover:bg-[#F59E0B] disabled:opacity-60"
              >
                <Upload className="h-3.5 w-3.5" />
                <span>{authBusy ? "Restoring..." : "Restore Wallet"}</span>
              </button>
            </div>
          </form>
        )}
      </div>
    );
  }

  // 3. UNLOCKED WALLET VIEW (Top Summary Strip + Clean 3-Tab Switcher)
  const slntBal = explorerState?.balanceSlnt ?? 0;
  const sealgoldBal = explorerState?.sealgoldBalance ?? 0;
  const effectiveExplorerError = onRefreshExplorer
    ? (sharedExplorerError ?? explorerState?.error ?? null)
    : (localExplorerError ?? sharedExplorerError ?? explorerState?.error ?? null);
  const activeProgress = txHydrationProgress ?? localProgress;
  const hasLoadedTransactions = allTransactions.length > 0;
  const isSyncingAny = loadingExplorer || hydratingExplorer;
  const hasInitialSyncFailure =
    !explorerState && Boolean(effectiveExplorerError) && !isSyncingAny;
  const hasTxDetailFailure = Boolean(
    explorerState &&
      explorerState.txCount > 0 &&
      !hasLoadedTransactions &&
      !isSyncingAny &&
      activeProgress === null
  );
  const showInitialLoadingProgress =
    !hasInitialSyncFailure &&
    (explorerState === null ||
      (explorerState.transactions.length === 0 &&
        (hydratingExplorer || loadingExplorer || activeProgress !== null)));
  const progressPercent =
    activeProgress && activeProgress.total > 0
      ? Math.min(
          100,
          Math.max(
            6,
            Math.round((activeProgress.completed / activeProgress.total) * 100)
          )
        )
      : 12;
  const explorerRootUrl = config.endpoints.explorerBaseUrl.replace(/\/+$/, "");
  const activeFeeRate =
    FEE_TIERS.find((f) => f.id === feeTier)?.satPerByte ??
    config.network.defaultFeeRateSatPerByte;
  const slntSpendableSummary = inspectSlntSpendableSummary(
    explorerState?.utxos ?? [],
    activeFeeRate
  );

  const buildExplorerTxUrl = (txid: string) =>
    `${explorerRootUrl}/tx/${encodeURIComponent(txid)}`;

  async function handleCopyTxId(txid: string) {
    try {
      await navigator.clipboard.writeText(txid);
      setCopiedTxId(txid);
      window.setTimeout(() => {
        setCopiedTxId((cur) => (cur === txid ? null : cur));
      }, 2000);
    } catch {
      // Clipboard blocked
    }
  }

  return (
    <div className="space-y-4">
      {/* Top Compact Treasury Summary Strip */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-3xl border border-[#D4AF37]/25 bg-gradient-to-r from-[#194232]/75 via-[#0E261D] to-[#0B1D16] px-5 py-4">
        <div className="flex flex-wrap items-center gap-6">
          <div>
            <div className="text-[11px] font-bold uppercase tracking-wider text-[#94A3B8]">
              SLNT Balance
            </div>
            <div className="font-mono text-2xl font-black text-[#F8FAFC] tabular-nums">
              {hasInitialSyncFailure
                ? "—"
                : slntBal.toLocaleString("en-US", {
                    minimumFractionDigits: 4,
                    maximumFractionDigits: 8,
                  })}{" "}
              <span className="text-xs font-bold text-[#10B981]">SLNT</span>
            </div>
          </div>

          <div className="hidden h-9 w-px bg-white/10 sm:block" />

          <div>
            <div className="text-[11px] font-bold uppercase tracking-wider text-[#94A3B8]">
              SealGold Rewards
            </div>
            <div className="font-mono text-2xl font-black text-[#F3E5AB] tabular-nums">
              {hasInitialSyncFailure
                ? "—"
                : sealgoldBal.toLocaleString("en-US", {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 8,
                  })}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {hasInitialSyncFailure ? (
            <div className="inline-flex items-center gap-1.5 rounded-full border border-[#F59E0B]/40 bg-[#2A1D0B] px-3 py-1 text-[11px] font-semibold text-[#FDE68A]">
              <span className="h-1.5 w-1.5 rounded-full bg-[#F59E0B]" />
              <span>Explorer Unavailable</span>
            </div>
          ) : effectiveExplorerError && !manualRefreshing && !showInitialLoadingProgress ? (
            <div className="inline-flex items-center gap-1.5 rounded-full border border-[#F59E0B]/45 bg-[#2A1D0B] px-3 py-1 text-[11px] font-semibold text-[#FDE68A]">
              <span className="h-1.5 w-1.5 rounded-full bg-[#F59E0B]" />
              <span>Cached Balance · Reconnecting</span>
            </div>
          ) : showInitialLoadingProgress || manualRefreshing ? (
            <div className="inline-flex items-center gap-1.5 rounded-full border border-[#10B981]/25 bg-[#10B981]/10 px-3 py-1 text-[11px] font-medium text-[#10B981]">
              <span className="h-1.5 w-1.5 rounded-full bg-[#10B981]" />
              <span>
                {activeProgress && activeProgress.total > 0
                  ? `Syncing transactions (${activeProgress.completed}/${activeProgress.total})...`
                  : "Loading transactions..."}
              </span>
            </div>
          ) : (
            <div className="inline-flex items-center gap-1.5 rounded-full border border-[#10B981]/25 bg-[#10B981]/10 px-3 py-1 text-[11px] font-medium text-[#10B981]">
              <span className="h-1.5 w-1.5 rounded-full bg-[#10B981]" />
              <span>Wallet Ready · Live Sync Active</span>
            </div>
          )}

          <button
            type="button"
            onClick={() => copyText(activeWallet.address, setCopiedAddress)}
            title={activeWallet.address}
            className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-[#D4AF37]/35 bg-[#081913] px-3.5 py-1.5 font-mono text-xs font-bold text-[#F3E5AB] transition-colors hover:border-[#D4AF37]"
          >
            <span>
              {copiedAddress
                ? "Copied!"
                : truncateAddressMiddle(activeWallet.address)}
            </span>
            {copiedAddress ? (
              <Check className="h-3.5 w-3.5 text-[#10B981]" />
            ) : (
              <Copy className="h-3.5 w-3.5 text-[#D4AF37]" />
            )}
          </button>

          <button
            type="button"
            onClick={() => void refreshExplorer(true)}
            disabled={isSyncingAny}
            title="Refresh live balance & activity"
            className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-white/10 bg-[#081913] text-[#CBD5E1] transition-colors hover:border-[#10B981]/50 hover:text-[#10B981] disabled:opacity-60"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${manualRefreshing ? "animate-spin" : ""}`}
            />
          </button>
        </div>
      </div>

      {/* Clean 3-Tab Switcher */}
      <div
        role="tablist"
        aria-label="Wallet Sections"
        className="inline-flex flex-wrap items-center gap-1.5 rounded-2xl border border-white/10 bg-[#081913]/90 p-1.5"
      >
        {(
          [
            { id: "activity", label: "Activity", icon: History },
            { id: "send-receive", label: "Send & Receive", icon: Send },
            { id: "backup", label: "Backup & Security", icon: ShieldCheck },
          ] as const
        ).map((tabItem) => {
          const Icon = tabItem.icon;
          const active = walletTab === tabItem.id;
          return (
            <button
              key={tabItem.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => {
                setWalletTab(tabItem.id);
                onSubTabChanged?.(tabItem.id);
              }}
              className={`inline-flex cursor-pointer items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold transition-colors ${
                active
                  ? "bg-[#D4AF37] text-[#081913]"
                  : "text-[#CBD5E1] hover:bg-[#194232]/50 hover:text-[#F8FAFC]"
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{tabItem.label}</span>
            </button>
          );
        })}
      </div>

      {/* TAB 1: ACTIVITY (Default) */}
      {walletTab === "activity" && (
        <div className="rounded-3xl border border-white/10 bg-[#0E261D]/90 p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Coins className="h-4 w-4 text-[#10B981]" />
              <h3 className="text-base font-semibold tracking-[-0.015em] text-[#F8FAFC]">
                Recent Transactions &amp; Explorer
              </h3>
              {hasLoadedTransactions && (
                <span className="rounded-full border border-white/10 bg-[#081913] px-2.5 py-0.5 font-mono text-[11px] font-semibold text-[#CBD5E1] tabular-nums">
                  {filteredTransactions.length}
                  {hasActiveTxFilter ? ` / ${allTransactions.length}` : ""}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void refreshExplorer(true)}
                disabled={isSyncingAny}
                title="Refresh activity and fetch latest confirmation status"
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-white/10 bg-[#081913] px-3.5 py-1.5 text-xs font-bold text-[#CBD5E1] transition-colors hover:border-[#10B981]/50 hover:text-[#10B981] disabled:cursor-not-allowed disabled:opacity-60"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${isSyncingAny ? "animate-spin text-[#10B981]" : ""}`}
                />
                <span>{isSyncingAny ? "Refreshing..." : "Refresh"}</span>
              </button>

              <button
                type="button"
                onClick={() => void openExternalUrl(explorerRootUrl)}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[#D4AF37]/40 bg-[#194232]/70 px-4 py-1.5 text-xs font-bold text-[#F3E5AB] transition-colors hover:bg-[#194232]"
              >
                <span>Open Block Explorer</span>
                <ArrowUpRight className="h-3.5 w-3.5 text-[#D4AF37]" />
              </button>
            </div>
          </div>

          {hasLoadedTransactions && (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-white/10 bg-[#081913] p-3">
              {/* Type Filter Pills */}
              <div className="flex flex-wrap items-center gap-1">
                {(
                  [
                    { id: "all", label: "All" },
                    { id: "mining", label: "Mining" },
                    { id: "received", label: "Received" },
                    { id: "sent", label: "Sent" },
                  ] as const
                ).map((item) => {
                  const active = txTypeFilter === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setTxTypeFilter(item.id)}
                      className={`cursor-pointer rounded-lg px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                        active
                          ? "bg-[#D4AF37] text-[#081913]"
                          : "text-[#CBD5E1] hover:bg-[#194232]/60 hover:text-[#F8FAFC]"
                      }`}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>

              {/* Status, Asset & TxID Search */}
              <div className="flex flex-1 flex-wrap items-center justify-end gap-2">
                <select
                  aria-label="Filter by transaction status"
                  value={txStatusFilter}
                  onChange={(e) =>
                    setTxStatusFilter(e.target.value as TxStatusFilter)
                  }
                  className="h-8 cursor-pointer rounded-lg border border-white/10 bg-[#0E261D] px-2.5 text-[11px] font-semibold text-[#CBD5E1] focus:border-[#D4AF37] focus:outline-none"
                >
                  <option value="all">All Status</option>
                  <option value="confirmed">Confirmed</option>
                  <option value="mature">Spendable (100+ conf)</option>
                  <option value="immature">Immature (&lt;100 conf)</option>
                  <option value="pending">Pending</option>
                </select>

                <select
                  aria-label="Filter by asset"
                  value={txAssetFilter}
                  onChange={(e) =>
                    setTxAssetFilter(e.target.value as TxAssetFilter)
                  }
                  className="h-8 cursor-pointer rounded-lg border border-white/10 bg-[#0E261D] px-2.5 text-[11px] font-semibold text-[#CBD5E1] focus:border-[#D4AF37] focus:outline-none"
                >
                  <option value="all">All Assets</option>
                  <option value="SLNT">SLNT</option>
                  <option value="SEALGOLD">SEALGOLD</option>
                </select>

                <div className="relative min-w-[160px] flex-1 sm:max-w-[220px]">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[#94A3B8]" />
                  <input
                    type="text"
                    value={txSearchQuery}
                    onChange={(e) => setTxSearchQuery(e.target.value)}
                    placeholder="Search txid..."
                    aria-label="Search transactions by txid"
                    className="h-8 w-full rounded-lg border border-white/10 bg-[#0E261D] pr-7 pl-8 font-mono text-[11px] text-[#F8FAFC] placeholder-[#64748B] focus:border-[#D4AF37] focus:outline-none"
                  />
                  {txSearchQuery && (
                    <button
                      type="button"
                      aria-label="Clear search"
                      onClick={() => setTxSearchQuery("")}
                      className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer text-[#94A3B8] hover:text-[#F8FAFC]"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>

                {hasActiveTxFilter && (
                  <button
                    type="button"
                    onClick={() => {
                      setTxTypeFilter("all");
                      setTxStatusFilter("all");
                      setTxAssetFilter("all");
                      setTxSearchQuery("");
                    }}
                    className="cursor-pointer rounded-lg border border-white/10 px-2.5 py-1 text-[11px] font-semibold text-[#F3E5AB] hover:border-[#D4AF37]/50"
                  >
                    Reset
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="mt-4 space-y-2.5">
            {hasInitialSyncFailure ? (
              <div className="flex flex-col items-center gap-3 rounded-2xl border border-[#F59E0B]/35 bg-[#2A1D0B]/70 p-8 text-center text-xs text-[#FDE68A]">
                <div className="flex items-center gap-2 font-semibold">
                  <AlertTriangle className="h-4 w-4 text-[#F59E0B]" />
                  <span>Unable to reach SealNet Explorer — Retry</span>
                </div>
                {effectiveExplorerError && (
                  <p className="text-[11px] text-[#FDE68A]/80">
                    {effectiveExplorerError}
                  </p>
                )}
                <button
                  type="button"
                  onClick={() => void refreshExplorer(true)}
                  disabled={isSyncingAny}
                  className="inline-flex cursor-pointer items-center gap-2 rounded-full bg-[#D4AF37] px-5 py-2 text-xs font-extrabold text-[#081913] transition-colors hover:bg-[#F59E0B] disabled:opacity-60"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${manualRefreshing ? "animate-spin" : ""}`}
                  />
                  <span>Retry</span>
                </button>
              </div>
            ) : showInitialLoadingProgress ? (
              <div className="rounded-2xl border border-white/10 bg-[#081913] p-8">
                <div className="mx-auto max-w-md space-y-3 text-center">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-[#F8FAFC]">
                      Loading recent transactions...
                    </span>
                    <span className="font-mono text-[#F3E5AB] tabular-nums">
                      {activeProgress && activeProgress.total > 0
                        ? `${activeProgress.completed} / ${activeProgress.total} (${progressPercent}%)`
                        : "Connecting..."}
                    </span>
                  </div>
                  <div
                    role="progressbar"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={progressPercent}
                    className="h-2.5 w-full overflow-hidden rounded-full border border-white/10 bg-[#06130e]"
                  >
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-[#10B981] to-[#D4AF37] transition-[width] duration-300 ease-out"
                      style={{ width: `${progressPercent}%` }}
                    />
                  </div>
                  <p className="text-[11px] text-[#94A3B8]">
                    Fetching confirmed transfers and validating coinbase maturity...
                  </p>
                </div>
              </div>
            ) : hasTxDetailFailure ? (
              <div className="flex flex-col items-center gap-3 rounded-2xl border border-[#F59E0B]/35 bg-[#2A1D0B]/70 p-8 text-center text-xs text-[#FDE68A]">
                <div className="flex items-center gap-2 font-semibold">
                  <AlertTriangle className="h-4 w-4 text-[#F59E0B]" />
                  <span>Could not load recent transactions — Retry</span>
                </div>
                {effectiveExplorerError && (
                  <p className="text-[11px] text-[#FDE68A]/80">
                    {effectiveExplorerError}
                  </p>
                )}
                <button
                  type="button"
                  onClick={() => void refreshExplorer(true)}
                  disabled={isSyncingAny}
                  className="inline-flex cursor-pointer items-center gap-2 rounded-full bg-[#D4AF37] px-5 py-2 text-xs font-extrabold text-[#081913] transition-colors hover:bg-[#F59E0B] disabled:opacity-60"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${manualRefreshing ? "animate-spin" : ""}`}
                  />
                  <span>Retry</span>
                </button>
              </div>
            ) : !explorerState || explorerState.transactions.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-white/10 bg-[#081913] p-8 text-center text-xs text-[#94A3B8]">
                No transfers yet. Start mining on your Dashboard to earn your first SLNT coins!
              </div>
            ) : filteredTransactions.length === 0 ? (
              <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-white/10 bg-[#081913] p-8 text-center text-xs text-[#94A3B8]">
                <span>No transactions match your current filters.</span>
                <button
                  type="button"
                  onClick={() => {
                    setTxTypeFilter("all");
                    setTxStatusFilter("all");
                    setTxAssetFilter("all");
                    setTxSearchQuery("");
                  }}
                  className="cursor-pointer rounded-full border border-[#D4AF37]/40 bg-[#194232]/70 px-4 py-1.5 text-xs font-bold text-[#F3E5AB] hover:bg-[#194232]"
                >
                  Clear Filters
                </button>
              </div>
            ) : (
              <>
                {paginatedTransactions.map((tx) => {
                const txUrl = buildExplorerTxUrl(tx.txid);
                const formattedTime = tx.time
                  ? new Date(tx.time * 1000).toLocaleString()
                  : "Recent";
                const settlement = getTxSettlementStatus(tx);
                const badgeClass =
                  settlement.stage === "completed"
                    ? "border-[#10B981]/35 bg-[#10B981]/15 text-[#10B981]"
                    : settlement.stage === "confirming"
                      ? "border-[#D4AF37]/35 bg-[#D4AF37]/10 text-[#F3E5AB]"
                      : "border-[#F59E0B]/35 bg-[#F59E0B]/10 text-[#FDE68A]";
                return (
                  <div
                    key={tx.txid}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/[0.07] bg-[#081913] px-4 py-3 text-xs transition-colors hover:border-[#D4AF37]/30"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-bold text-[#F8FAFC]">
                          {tx.kind || "Transfer"}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold ${badgeClass}`}
                        >
                          {settlement.stage === "completed" && (
                            <CheckCircle2 className="h-2.5 w-2.5" />
                          )}
                          <span>{settlement.badgeLabel}</span>
                        </span>
                        <span className="text-[11px] text-[#94A3B8]">
                          {formattedTime}
                        </span>
                      </div>

                      <div className="mt-1 flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void openExternalUrl(txUrl)}
                          title="View transaction in SealNet Block Explorer"
                          className="inline-flex min-w-0 cursor-pointer items-center gap-1 font-mono text-[11px] text-[#CBD5E1] hover:text-[#D4AF37] hover:underline"
                        >
                          <span className="truncate">{tx.txid}</span>
                          <ArrowUpRight className="h-3 w-3 shrink-0 text-[#D4AF37]" />
                        </button>

                        <button
                          type="button"
                          onClick={() => void handleCopyTxId(tx.txid)}
                          title="Copy transaction hash"
                          className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-white/10 bg-[#0E261D] px-2 py-0.5 text-[10px] font-semibold text-[#94A3B8] hover:text-[#F8FAFC]"
                        >
                          {copiedTxId === tx.txid ? (
                            <>
                              <Check className="h-2.5 w-2.5 text-[#10B981]" />
                              <span>Copied</span>
                            </>
                          ) : (
                            <>
                              <Copy className="h-2.5 w-2.5" />
                              <span>Copy</span>
                            </>
                          )}
                        </button>
                      </div>
                    </div>

                    <div className="shrink-0 text-right font-mono">
                      {tx.assetDeltas &&
                        tx.assetDeltas.map((ad) => (
                          <div
                            key={ad.name}
                            className={`text-sm font-extrabold ${
                              ad.delta >= 0 ? "text-[#D4AF37]" : "text-[#F59E0B]"
                            }`}
                          >
                            {ad.delta >= 0 ? "+" : ""}
                            {ad.delta.toFixed(4)} {ad.name}
                          </div>
                        ))}
                      {tx.slntDelta !== undefined && (
                        <div
                          className={`${
                            tx.assetDeltas && tx.assetDeltas.length > 0
                              ? "text-[11px] font-semibold"
                              : "text-sm font-extrabold"
                          } ${
                            tx.slntDelta >= 0
                              ? "text-[#10B981]"
                              : "text-[#F59E0B]"
                          }`}
                        >
                          {tx.slntDelta >= 0 ? "+" : ""}
                          {tx.slntDelta.toFixed(4)} SLNT
                        </div>
                      )}
                      <div
                        className={`text-[11px] ${
                          settlement.stage === "completed"
                            ? "font-semibold text-[#10B981]"
                            : "text-[#94A3B8]"
                        }`}
                      >
                        {settlement.detailLabel}
                      </div>
                    </div>
                  </div>
                );
              })}

                <div className="flex flex-wrap items-center justify-between gap-3 pt-2 text-xs text-[#94A3B8]">
                  <span className="font-mono text-[11px] tabular-nums">
                    Showing{" "}
                    <strong className="text-[#F8FAFC]">
                      {(safeTxPage - 1) * TX_PAGE_SIZE + 1}–
                      {Math.min(
                        safeTxPage * TX_PAGE_SIZE,
                        filteredTransactions.length
                      )}
                    </strong>{" "}
                    of{" "}
                    <strong className="text-[#F8FAFC]">
                      {filteredTransactions.length}
                    </strong>{" "}
                    transactions
                  </span>

                  {totalTxPages > 1 && (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setTxPage((p) => Math.max(1, p - 1))}
                        disabled={safeTxPage <= 1}
                        className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg border border-white/10 bg-[#081913] px-2.5 text-[11px] font-semibold text-[#CBD5E1] transition-colors hover:border-[#D4AF37]/50 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        <ChevronLeft className="h-3.5 w-3.5" />
                        <span>Prev</span>
                      </button>

                      {Array.from({ length: totalTxPages }, (_, i) => i + 1).map(
                        (pageNum) => (
                          <button
                            key={pageNum}
                            type="button"
                            onClick={() => setTxPage(pageNum)}
                            className={`inline-flex h-8 min-w-[32px] cursor-pointer items-center justify-center rounded-lg px-2 font-mono text-[11px] font-bold transition-colors ${
                              pageNum === safeTxPage
                                ? "bg-[#D4AF37] text-[#081913]"
                                : "border border-white/10 bg-[#081913] text-[#CBD5E1] hover:border-[#D4AF37]/40"
                            }`}
                          >
                            {pageNum}
                          </button>
                        )
                      )}

                      <button
                        type="button"
                        onClick={() =>
                          setTxPage((p) => Math.min(totalTxPages, p + 1))
                        }
                        disabled={safeTxPage >= totalTxPages}
                        className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg border border-white/10 bg-[#081913] px-2.5 text-[11px] font-semibold text-[#CBD5E1] transition-colors hover:border-[#D4AF37]/50 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        <span>Next</span>
                        <ChevronRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: SEND & RECEIVE (Side-by-Side) */}
      {walletTab === "send-receive" && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Left: Send Coins */}
          <div className="rounded-3xl border border-white/10 bg-[#0E261D]/90 p-6 lg:col-span-6">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Send className="h-4 w-4 text-[#F59E0B]" />
                <h3 className="text-lg font-semibold tracking-[-0.015em] text-[#F8FAFC]">
                  Send Coins
                </h3>
              </div>
              <div className="inline-flex rounded-full border border-white/10 bg-[#081913] p-0.5 text-xs">
                {(["SLNT", "SEALGOLD"] as const).map((asset) => (
                  <button
                    key={asset}
                    type="button"
                    onClick={() => {
                      setSendAsset(asset);
                      setIsMaxSelected(false);
                      clearPendingTransferModal();
                      setTxError(null);
                    }}
                    className={`cursor-pointer rounded-full px-3.5 py-1.5 font-semibold ${
                      sendAsset === asset
                        ? asset === "SLNT"
                          ? "bg-[#10B981] text-[#081913]"
                          : "bg-[#F59E0B] text-[#081913]"
                        : "text-[#94A3B8]"
                    }`}
                  >
                    {asset === "SLNT" ? "SLNT" : "SealGold"}
                  </button>
                ))}
              </div>
            </div>

            {(explorerState?.immatureCoinbaseSlnt ?? 0) > 0 && (
              <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-[#F59E0B]/30 bg-[#F59E0B]/10 px-4 py-3 text-[13px] leading-snug text-[#F3E5AB]">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#F59E0B]" />
                <span>
                  {(explorerState?.immatureCoinbaseSlnt ?? 0).toFixed(4)} SLNT
                  is newly mined and will unlock after 100 blocks
                  (~confirmations).
                </span>
              </div>
            )}

            <form onSubmit={handlePrepareSend} className="mt-4 space-y-4">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <label className="text-sm font-semibold text-[#CBD5E1]">
                    Send To (SealNet Address)
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setAddressBookError(null);
                      setAddressBookSearch("");
                      if (
                        isValidSealNetAddress(recipient) &&
                        !findSavedAddressLabel(savedAddresses, recipient)
                      ) {
                        setAddressBookAddressInput(recipient.trim());
                        setAddressBookLabelInput("");
                      } else {
                        setAddressBookAddressInput("");
                        setAddressBookLabelInput("");
                      }
                      setAddressBookOpen(true);
                    }}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[#D4AF37]/35 bg-[#081913] px-3 py-1 text-xs font-semibold text-[#F3E5AB] transition-colors hover:border-[#D4AF37] hover:text-[#F8FAFC]"
                  >
                    <BookUser className="h-3.5 w-3.5 text-[#D4AF37]" />
                    <span>Saved ({savedAddresses.length})</span>
                  </button>
                </div>
                <input
                  type="text"
                  required
                  spellCheck={false}
                  value={recipient}
                  onChange={(e) => {
                    setRecipient(e.target.value);
                    clearPendingTransferModal();
                    setTxError(null);
                    setInlineSaveOpen(false);
                    setInlineSaveError(null);
                  }}
                  placeholder="Paste S... wallet address or pick from Saved"
                  className="mt-1.5 h-11 w-full rounded-xl border border-white/10 bg-[#081913] px-3.5 font-mono text-sm text-[#F8FAFC] focus:border-[#D4AF37] focus:outline-none"
                />
                {recipient.trim() && (
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                    {isValidSealNetAddress(recipient) ? (
                      matchedRecipientLabel ? (
                        <div className="inline-flex items-center gap-1.5 rounded-full border border-[#10B981]/35 bg-[#10B981]/10 px-3 py-0.5 text-xs font-semibold text-[#10B981]">
                          <Bookmark className="h-3.5 w-3.5" />
                          <span>Saved: {matchedRecipientLabel}</span>
                        </div>
                      ) : (
                        <span className="text-xs font-medium text-[#10B981]">
                          Valid address
                        </span>
                      )
                    ) : (
                      <span className="text-xs font-medium text-[#F59E0B]">
                        Invalid SealNet address
                      </span>
                    )}

                    {isValidSealNetAddress(recipient) && !inlineSaveOpen && (
                      <button
                        type="button"
                        onClick={() => {
                          setInlineSaveLabel(matchedRecipientLabel ?? "");
                          setInlineSaveError(null);
                          setInlineSaveOpen(true);
                        }}
                        className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-[#F3E5AB] hover:text-[#F59E0B] hover:underline"
                      >
                        {matchedRecipientLabel ? (
                          <>
                            <Pencil className="h-3.5 w-3.5" />
                            <span>Rename Label</span>
                          </>
                        ) : (
                          <>
                            <Bookmark className="h-3.5 w-3.5" />
                            <span>Save Address</span>
                          </>
                        )}
                      </button>
                    )}
                  </div>
                )}

                {inlineSaveOpen && isValidSealNetAddress(recipient) && (
                  <div className="mt-2 rounded-xl border border-[#D4AF37]/30 bg-[#081913] p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        maxLength={48}
                        value={inlineSaveLabel}
                        onChange={(e) => {
                          setInlineSaveLabel(e.target.value);
                          if (inlineSaveError) setInlineSaveError(null);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            handleSaveInlineAddress();
                          } else if (e.key === "Escape") {
                            setInlineSaveOpen(false);
                          }
                        }}
                        placeholder="Label (e.g. Cold Wallet, Pool Fee)..."
                        aria-label="Label for saved address"
                        className="h-9 min-w-[160px] flex-1 rounded-lg border border-white/15 bg-[#0E261D] px-3 text-xs text-[#F8FAFC] placeholder-[#64748B] focus:border-[#D4AF37] focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={handleSaveInlineAddress}
                        className="inline-flex h-9 cursor-pointer items-center gap-1 rounded-lg bg-[#10B981] px-3.5 text-xs font-extrabold text-[#081913] hover:bg-[#34D399]"
                      >
                        <Check className="h-3.5 w-3.5" />
                        <span>Save</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setInlineSaveOpen(false);
                          setInlineSaveError(null);
                        }}
                        className="inline-flex h-9 cursor-pointer items-center rounded-lg border border-white/10 px-3 text-xs font-semibold text-[#94A3B8] hover:text-[#F8FAFC]"
                      >
                        Cancel
                      </button>
                    </div>
                    {inlineSaveError && (
                      <p className="mt-1.5 text-xs text-red-300">
                        {inlineSaveError}
                      </p>
                    )}
                  </div>
                )}
              </div>

              <div>
                <div className="flex items-center justify-between">
                  <label className="text-sm font-semibold text-[#CBD5E1]">
                    Amount ({sendAsset === "SLNT" ? "SLNT" : "SealGold"})
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      if (sendAsset === "SLNT") {
                        const utxos = explorerState?.utxos ?? [];
                        const maxSend =
                          utxos.length > 0
                            ? estimateMaxSendableSlnt(utxos, activeFeeRate)
                            : Math.max(0, Number((slntBal - 0.001).toFixed(8)));
                        setAmountInput(maxSend.toFixed(8));
                      } else {
                        setAmountInput(String(sealgoldBal));
                      }
                      setIsMaxSelected(true);
                      clearPendingTransferModal();
                      setTxError(null);
                    }}
                    className="cursor-pointer text-xs font-bold text-[#10B981] hover:underline"
                  >
                    Max
                  </button>
                </div>
                <input
                  type="number"
                  step="0.00000001"
                  min="0.00000001"
                  required
                  value={amountInput}
                  onWheel={(e) => e.currentTarget.blur()}
                  onChange={(e) => {
                    setAmountInput(e.target.value);
                    setIsMaxSelected(false);
                    clearPendingTransferModal();
                    setTxError(null);
                  }}
                  placeholder="0.00"
                  className="sealnet-no-spinner mt-1.5 h-11 w-full rounded-xl border border-white/10 bg-[#081913] px-3.5 font-mono text-sm text-[#F8FAFC] focus:border-[#D4AF37] focus:outline-none"
                />
                {sendAsset === "SLNT" &&
                  slntSpendableSummary.spendableUtxoCount >
                    MAX_SLNT_INPUTS_PER_TX &&
                  amountInput.trim() !== "" &&
                  Number.isFinite(Number(amountInput)) &&
                  Number(amountInput) > slntSpendableSummary.maxSingleTxSlnt && (
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#F59E0B]/35 bg-[#F59E0B]/10 px-3.5 py-2.5 text-xs text-[#FDE68A]">
                      <span>
                        Max for one transfer right now is{" "}
                        <strong className="font-mono text-[#F8FAFC]">
                          {slntSpendableSummary.maxSingleTxSlnt.toFixed(8)} SLNT
                        </strong>
                        .
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setAmountInput(
                            slntSpendableSummary.maxSingleTxSlnt.toFixed(8)
                          );
                          setIsMaxSelected(true);
                          clearPendingTransferModal();
                          setTxError(null);
                        }}
                        className="cursor-pointer font-bold text-[#10B981] hover:underline"
                      >
                        Use Max
                      </button>
                    </div>
                  )}

                {sendAsset === "SLNT" &&
                  explorerState &&
                  (slntSpendableSummary.spendableUtxoCount >
                  MAX_SLNT_INPUTS_PER_TX ? (
                    <div className="mt-2.5 space-y-1 leading-relaxed">
                      <div className="flex flex-wrap items-center gap-1.5 text-[13px] text-[#CBD5E1]">
                        <span>
                          Max this send:{" "}
                          <strong className="font-mono text-[#10B981]">
                            {slntSpendableSummary.maxSingleTxSlnt.toFixed(8)}{" "}
                            SLNT
                          </strong>{" "}
                          (fee ~
                          <span className="font-mono text-[#F3E5AB]">
                            {slntSpendableSummary.estimatedChunkFeeSlnt.toFixed(
                              6
                            )}{" "}
                            SLNT
                          </span>
                          )
                        </span>
                        <span className="group relative inline-flex items-center">
                          <button
                            type="button"
                            aria-label="Technical transaction limit details"
                            title={`${slntSpendableSummary.spendableUtxoCount.toLocaleString()} unspent payouts (UTXOs) · max ${MAX_SLNT_INPUTS_PER_TX} inputs (~100 KB) per transaction · Total available: ${slntSpendableSummary.totalSpendableSlnt.toLocaleString(
                              "en-US",
                              {
                                minimumFractionDigits: 4,
                                maximumFractionDigits: 8,
                              }
                            )} SLNT`}
                            className="inline-flex h-4 w-4 cursor-help items-center justify-center rounded-full text-[#94A3B8] transition-colors hover:text-[#F8FAFC] focus:text-[#F8FAFC] focus:outline-none"
                          >
                            <Info className="h-3.5 w-3.5" />
                          </button>
                          <span
                            role="tooltip"
                            className="pointer-events-none absolute bottom-full left-1/2 z-30 mb-1.5 hidden w-72 -translate-x-1/2 rounded-xl border border-white/15 bg-[#081913] px-3 py-2 text-xs leading-snug text-[#CBD5E1] shadow-xl group-hover:block group-focus-within:block"
                          >
                            {slntSpendableSummary.spendableUtxoCount.toLocaleString()}{" "}
                            unspent payouts (UTXOs) · max{" "}
                            {MAX_SLNT_INPUTS_PER_TX} inputs (~100 KB) per
                            transaction · Total available:{" "}
                            {slntSpendableSummary.totalSpendableSlnt.toLocaleString(
                              "en-US",
                              {
                                minimumFractionDigits: 4,
                                maximumFractionDigits: 8,
                              }
                            )}{" "}
                            SLNT
                          </span>
                        </span>
                      </div>
                      <p className="text-xs leading-relaxed text-[#94A3B8]">
                        Why not all{" "}
                        <span className="font-mono text-[#CBD5E1]">
                          {slntSpendableSummary.totalSpendableSlnt.toLocaleString(
                            "en-US",
                            {
                              minimumFractionDigits: 4,
                              maximumFractionDigits: 8,
                            }
                          )}{" "}
                          SLNT
                        </span>{" "}
                        at once? Network rules cap each transaction&apos;s data
                        size (~100 KB), so a balance built from{" "}
                        {slntSpendableSummary.spendableUtxoCount.toLocaleString()}{" "}
                        small mining payouts takes about{" "}
                        {Math.ceil(
                          slntSpendableSummary.spendableUtxoCount /
                            MAX_SLNT_INPUTS_PER_TX
                        )}{" "}
                        transfers to send in full.
                      </p>
                    </div>
                  ) : (
                    <p className="mt-2 text-xs text-[#94A3B8]">
                      Available:{" "}
                      <span className="font-mono text-[#CBD5E1]">
                        {slntSpendableSummary.totalSpendableSlnt.toLocaleString(
                          "en-US",
                          {
                            minimumFractionDigits: 4,
                            maximumFractionDigits: 8,
                          }
                        )}{" "}
                        SLNT
                      </span>
                    </p>
                  ))}
              </div>

              <div>
                <span className="block text-sm font-semibold text-[#CBD5E1]">
                  Network Fee
                </span>
                <div className="mt-1.5 grid grid-cols-3 gap-2">
                  {FEE_TIERS.map((tier) => (
                    <button
                      key={tier.id}
                      type="button"
                      onClick={() => {
                        setFeeTier(tier.id);
                        clearPendingTransferModal();
                        setTxError(null);
                      }}
                      className={`cursor-pointer rounded-xl border px-3 py-2.5 text-center text-xs font-semibold transition-colors ${
                        feeTier === tier.id
                          ? "border-[#10B981] bg-[#10B981]/15 text-[#10B981]"
                          : "border-white/10 bg-[#081913] text-[#94A3B8] hover:text-[#F8FAFC]"
                      }`}
                    >
                      {tier.label}
                    </button>
                  ))}
                </div>
              </div>

              <button
                type="submit"
                className="inline-flex h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-full bg-[#D4AF37] px-5 text-sm font-extrabold text-[#081913] transition-colors hover:bg-[#F59E0B]"
              >
                <Send className="h-4 w-4" />
                <span>
                  {sendAsset === "SLNT" ? "Send SLNT" : "Send SealGold"}
                </span>
              </button>
            </form>

            {txError && (
              <div className="mt-4 flex items-center gap-2 rounded-xl border border-[#F59E0B]/30 bg-[#F59E0B]/10 px-4 py-3 text-[13px] text-[#F3E5AB]">
                <AlertTriangle className="h-4 w-4 shrink-0 text-[#F59E0B]" />
                <span>{txError}</span>
              </div>
            )}

            {broadcastResult && (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#10B981]/35 bg-[#10B981]/10 px-4 py-3 text-[13px] text-[#10B981]">
                <span className="truncate font-mono font-medium">
                  Broadcasted: {broadcastResult.slice(0, 14)}...
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      void copyText(broadcastResult, setCopiedBroadcastTxId);
                    }}
                    className="inline-flex shrink-0 cursor-pointer items-center gap-1 font-semibold text-[#F3E5AB] hover:underline"
                  >
                    {copiedBroadcastTxId ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-[#10B981]" />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        <span>Copy TXID</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void openExternalUrl(buildExplorerTxUrl(broadcastResult))
                    }
                    className="inline-flex shrink-0 cursor-pointer items-center gap-1 font-semibold hover:underline"
                  >
                    <span>View in Explorer</span>
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Right: Receive QR Code & Full Address */}
          <div className="flex flex-col justify-between rounded-3xl border border-[#D4AF37]/25 bg-gradient-to-br from-[#194232]/70 via-[#0E261D] to-[#0B1D16] p-6 lg:col-span-6">
            <div>
              <div className="flex items-center gap-2">
                <QrCode className="h-4 w-4 text-[#D4AF37]" />
                <h3 className="text-lg font-semibold tracking-[-0.015em] text-[#F8FAFC]">
                  Receive SLNT &amp; SealGold
                </h3>
              </div>
              <p className="mt-1.5 text-sm leading-relaxed text-[#CBD5E1]/85">
                Scan this QR code or share your SealNet S-address below to receive coins or pool mining payouts.
              </p>

              <div className="mt-6 flex justify-center">
                <div className="rounded-3xl border border-[#D4AF37]/35 bg-white p-4 shadow-xl">
                  <QRCodeSVG
                    value={`sealnet:${activeWallet.address}`}
                    size={168}
                    bgColor="#FFFFFF"
                    fgColor="#081913"
                  />
                </div>
              </div>
            </div>

            <div className="mt-6 space-y-3">
              <div className="rounded-xl border border-white/10 bg-[#081913] p-4">
                <div className="text-xs font-semibold text-[#94A3B8]">
                  Full SealNet Address
                </div>
                <div className="mt-1 break-all font-mono text-sm font-semibold text-[#F3E5AB]">
                  {activeWallet.address}
                </div>
              </div>

              <button
                type="button"
                onClick={() => copyText(activeWallet.address, setCopiedAddress)}
                className="inline-flex h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-full bg-[#D4AF37] px-5 text-sm font-extrabold text-[#081913] transition-colors hover:bg-[#F59E0B]"
              >
                {copiedAddress ? (
                  <>
                    <Check className="h-4 w-4" />
                    <span>Address Copied!</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-4 w-4" />
                    <span>Copy Full Address</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: BACKUP & SECURITY */}
      {walletTab === "backup" && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Encrypted USB / File Cold Backup */}
          <div className="flex flex-col justify-between rounded-3xl border border-[#D4AF37]/25 bg-[#0E261D]/90 p-6 lg:col-span-6">
            <div>
              <div className="flex items-center gap-2">
                <HardDriveDownload className="h-4 w-4 text-[#D4AF37]" />
                <h3 className="text-base font-semibold tracking-[-0.015em] text-[#F8FAFC]">
                  Encrypted Cold Backup
                </h3>
              </div>
              <p className="mt-2 text-xs leading-relaxed text-[#CBD5E1]/90">
                Save your password-encrypted SealNet vault file directly onto a USB drive or external backup folder. Even if this PC stops working, you can restore your funds cleanly with your password.
              </p>

              {usbExportMsg && (
                <div className="mt-4 flex items-center gap-2 rounded-xl border border-[#10B981]/35 bg-[#10B981]/10 px-3.5 py-2.5 text-xs text-[#10B981]">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span className="break-all">{usbExportMsg}</span>
                </div>
              )}
            </div>

            <div className="mt-6 space-y-2.5">
              <button
                type="button"
                onClick={openVerifiedBackupExport}
                className="inline-flex h-10 w-full cursor-pointer items-center justify-center gap-2 rounded-full border border-[#D4AF37]/45 bg-[#194232] px-5 text-xs font-extrabold text-[#F3E5AB] transition-colors hover:bg-[#1f523e]"
              >
                <HardDriveDownload className="h-4 w-4 text-[#D4AF37]" />
                <span>Export Encrypted Backup to USB / File</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setRestoreBackupError(null);
                  setRestoreBackupPassword("");
                  setRestoreBackupJson("");
                  setRestoreBackupFileName(null);
                  setRestoreBackupDialogOpen(true);
                }}
                className="inline-flex h-9 w-full cursor-pointer items-center justify-center gap-2 rounded-full border border-[#10B981]/35 bg-[#081913] px-5 text-xs font-semibold text-[#CBD5E1] transition-colors hover:border-[#10B981]/60 hover:text-[#10B981]"
              >
                <Upload className="h-3.5 w-3.5 text-[#10B981]" />
                <span>Restore from Encrypted Backup (.json)</span>
              </button>
            </div>
          </div>

          {/* Recovery Words & Wallet Lock */}
          <div className="flex flex-col justify-between rounded-3xl border border-white/10 bg-[#0E261D]/90 p-6 lg:col-span-6">
            <div>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <KeyRound className="h-4 w-4 text-[#D4AF37]" />
                  <h3 className="text-base font-semibold tracking-[-0.015em] text-[#F8FAFC]">
                    Recovery{" "}
                    {activeWallet.kind === "mnemonic"
                      ? "12 Words"
                      : "Private Key"}
                  </h3>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    if (revealSecret) {
                      setRevealSecret(false);
                      setRevealedSecretText(null);
                    } else {
                      setRevealPasswordInput("");
                      setRevealError(null);
                      setRevealDialogOpen(true);
                    }
                  }}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[#10B981]/35 bg-[#10B981]/10 px-3 py-1 text-xs font-semibold text-[#10B981] hover:bg-[#10B981]/20"
                >
                  {revealSecret ? (
                    <>
                      <EyeOff className="h-3.5 w-3.5" />
                      <span>Hide</span>
                    </>
                  ) : (
                    <>
                      <Eye className="h-3.5 w-3.5" />
                      <span>Reveal</span>
                    </>
                  )}
                </button>
              </div>

              <p className="mt-2 text-xs leading-relaxed text-[#CBD5E1]/85">
                Never share your recovery secret with anyone or type it into websites.
              </p>

              <div className="mt-4 rounded-2xl border border-white/10 bg-[#081913] p-4 font-mono text-xs text-[#F3E5AB]">
                {revealSecret && revealedSecretText ? (
                  <span className="break-all leading-relaxed">
                    {revealedSecretText}
                  </span>
                ) : (
                  <span className="text-[#94A3B8]">
                    •••• •••• •••• •••• (Hidden for privacy — password required to reveal)
                  </span>
                )}
              </div>
            </div>

            <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-4">
              <button
                type="button"
                onClick={handleLockWalletClick}
                className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-full border border-white/15 bg-[#081913] px-4 text-xs font-bold text-[#F8FAFC] transition-colors hover:border-[#D4AF37]/40"
              >
                <Lock className="h-3.5 w-3.5 text-[#D4AF37]" />
                <span>Lock Wallet</span>
              </button>

              <button
                type="button"
                onClick={() => openResetDialog("remove")}
                className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full border border-red-400/25 bg-red-500/10 px-4 text-xs font-semibold text-red-300 transition-colors hover:bg-red-500/20"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Remove From PC</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Password-Confirmed Transfer Authorization & Broadcast Receipt Modal */}
      {(pendingTransfer || broadcastReceipt) && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-transfer-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
        >
          {broadcastReceipt ? (
            <div className="w-full max-w-md rounded-2xl border border-[#10B981]/40 bg-[#0E261D] p-6 shadow-2xl">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <CheckCircle2 className="h-5 w-5 text-[#10B981]" />
                  <h3
                    id="confirm-transfer-title"
                    className="text-base font-semibold text-[#F8FAFC]"
                  >
                    Transaction Broadcasted
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={clearPendingTransferModal}
                  aria-label="Close transaction receipt"
                  className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border border-white/10 text-[#94A3B8] hover:text-[#F8FAFC]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>

              <p className="mt-2 text-xs leading-relaxed text-[#CBD5E1]">
                Sent{" "}
                <strong className="font-mono text-[#F8FAFC]">
                  {broadcastReceipt.amountSent}{" "}
                  {broadcastReceipt.asset === "SLNT" ? "SLNT" : "SealGold"}
                </strong>{" "}
                to{" "}
                <span className="font-mono text-[#F3E5AB]">
                  {truncateAddressMiddle(broadcastReceipt.toAddress, 8, 6)}
                </span>{" "}
                (Fee: {broadcastReceipt.feeSlnt.toFixed(6)} SLNT). Added to{" "}
                <strong className="text-[#10B981]">Activity → Sent</strong> as
                Pending.
              </p>

              <div className="mt-4 rounded-xl border border-white/10 bg-[#081913] p-3.5">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8]">
                  Transaction ID (TXID)
                </div>
                <div className="mt-1 break-all font-mono text-xs font-semibold text-[#F3E5AB]">
                  {broadcastReceipt.txid}
                </div>
              </div>

              <div className="mt-5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      void copyText(
                        broadcastReceipt.txid,
                        setCopiedBroadcastTxId
                      )
                    }
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-white/15 bg-[#081913] px-4 py-2 text-xs font-semibold text-[#F8FAFC] hover:border-[#D4AF37]/50"
                  >
                    {copiedBroadcastTxId ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-[#10B981]" />
                        <span>Copied!</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5 text-[#D4AF37]" />
                        <span>Copy TXID</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      void openExternalUrl(
                        buildExplorerTxUrl(broadcastReceipt.txid)
                      )
                    }
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[#D4AF37]/45 bg-[#194232] px-4 py-2 text-xs font-bold text-[#F3E5AB] hover:bg-[#1f523e]"
                  >
                    <span>View in Explorer</span>
                    <ArrowUpRight className="h-3.5 w-3.5 text-[#D4AF37]" />
                  </button>
                </div>

                <button
                  type="button"
                  onClick={clearPendingTransferModal}
                  className="cursor-pointer rounded-full bg-[#10B981] px-5 py-2 text-xs font-extrabold text-[#081913] hover:bg-[#34D399]"
                >
                  Done
                </button>
              </div>
            </div>
          ) : pendingTransfer ? (
            <form
              onSubmit={handleConfirmBroadcast}
              className="w-full max-w-md rounded-2xl border border-[#10B981]/35 bg-[#0E261D] p-6 shadow-2xl"
            >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <Send className="h-5 w-5 text-[#D4AF37]" />
                <h3
                  id="confirm-transfer-title"
                  className="text-base font-semibold text-[#F8FAFC]"
                >
                  Confirm Transfer
                </h3>
              </div>
              <button
                type="button"
                disabled={broadcastBusy}
                onClick={clearPendingTransferModal}
                aria-label="Cancel transfer"
                className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border border-white/10 text-[#94A3B8] hover:text-[#F8FAFC] disabled:opacity-50"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="mt-4 space-y-2.5 rounded-xl border border-white/10 bg-[#081913] p-4 text-xs">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8]">
                    Send To
                  </div>
                  {matchedPendingTransferLabel && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-[#10B981]/35 bg-[#10B981]/10 px-2 py-0.5 text-[10px] font-bold text-[#10B981]">
                      <Bookmark className="h-2.5 w-2.5" />
                      <span>{matchedPendingTransferLabel}</span>
                    </span>
                  )}
                </div>
                <div className="mt-1 break-all font-mono text-xs font-semibold text-[#F3E5AB]">
                  {pendingTransfer.toAddress}
                </div>
              </div>

              <div className="flex items-center justify-between gap-3 border-t border-white/[0.07] pt-2.5">
                <span className="text-[#94A3B8]">Amount</span>
                <span className="font-mono font-bold text-[#F8FAFC]">
                  {pendingTransfer.amountSent}{" "}
                  {pendingTransfer.asset === "SLNT" ? "SLNT" : "SealGold"}
                </span>
              </div>

              <div className="flex items-center justify-between gap-3">
                <span className="text-[#94A3B8]">Network Fee</span>
                <span className="font-mono text-[11px] font-semibold text-[#F3E5AB]">
                  Fee: {pendingTransfer.feeSlnt.toFixed(6)} SLNT (
                  {pendingTransfer.inputCount} input
                  {pendingTransfer.inputCount === 1 ? "" : "s"} ·{" "}
                  {(pendingTransfer.sizeBytes / 1024).toFixed(1)} KB)
                </span>
              </div>

              <div className="flex items-center justify-between gap-3 border-t border-white/[0.07] pt-2.5">
                <span className="font-semibold text-[#CBD5E1]">
                  Total Deducted
                </span>
                <span className="font-mono font-extrabold text-[#10B981]">
                  {pendingTransfer.asset === "SLNT"
                    ? `${Number(
                        (
                          pendingTransfer.amountSent + pendingTransfer.feeSlnt
                        ).toFixed(8)
                      ).toLocaleString("en-US", {
                        minimumFractionDigits: 4,
                        maximumFractionDigits: 8,
                      })} SLNT`
                    : `${pendingTransfer.amountSent} SealGold + ${pendingTransfer.feeSlnt.toFixed(6)} SLNT fee`}
                </span>
              </div>
            </div>

            <div className="mt-4">
              <label
                htmlFor="confirm-transfer-password"
                className="block text-xs font-semibold text-[#CBD5E1]"
              >
                Wallet Password
              </label>
              <div className="relative mt-1.5">
                <input
                  id="confirm-transfer-password"
                  type={showTransferPassword ? "text" : "password"}
                  required
                  autoFocus
                  disabled={broadcastBusy}
                  value={transferPassword}
                  onChange={(e) => {
                    setTransferPassword(e.target.value);
                    if (transferModalError) setTransferModalError(null);
                  }}
                  placeholder="Enter wallet password to sign & send..."
                  className="sealnet-no-native-reveal h-10 w-full rounded-xl border border-white/15 bg-[#081913] pr-10 pl-3 text-sm text-[#F8FAFC] focus:border-[#D4AF37] focus:outline-none disabled:opacity-60"
                />
                <button
                  type="button"
                  disabled={broadcastBusy}
                  onClick={() => setShowTransferPassword((s) => !s)}
                  aria-label={
                    showTransferPassword ? "Hide password" : "Show password"
                  }
                  className="absolute top-1/2 right-2.5 -translate-y-1/2 cursor-pointer text-[#94A3B8] hover:text-[#F8FAFC] disabled:opacity-50"
                >
                  {showTransferPassword ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </button>
              </div>
            </div>

            {transferModalError && (
              <div className="mt-3 flex items-center gap-2 rounded-xl border border-red-400/30 bg-red-500/10 px-3 py-2 text-xs text-red-200">
                <AlertTriangle className="h-4 w-4 shrink-0 text-red-300" />
                <span>{transferModalError}</span>
              </div>
            )}

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={broadcastBusy}
                onClick={clearPendingTransferModal}
                className="cursor-pointer rounded-full border border-white/15 px-4 py-2 text-xs font-semibold text-[#CBD5E1] hover:text-[#F8FAFC] disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={broadcastBusy}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-[#10B981] px-5 py-2 text-xs font-extrabold text-[#081913] hover:bg-[#34D399] disabled:opacity-60"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                <span>
                  {broadcastBusy ? "Verifying & Sending..." : "Confirm & Send"}
                </span>
              </button>
            </div>
          </form>
          ) : null}
        </div>
      )}

      {/* Saved Addresses (Address Book) Modal */}
      {addressBookOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="saved-addresses-title"
          onClick={() => setAddressBookOpen(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-2xl border border-[#10B981]/35 bg-[#0E261D] p-6 shadow-2xl"
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <BookUser className="h-5 w-5 text-[#D4AF37]" />
                <div>
                  <h3
                    id="saved-addresses-title"
                    className="text-base font-semibold text-[#F8FAFC]"
                  >
                    Saved Addresses
                  </h3>
                  <p className="text-[11px] text-[#94A3B8]">
                    Pick a labeled address for transfers or save a new recipient.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setAddressBookOpen(false)}
                aria-label="Close Saved Addresses"
                className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border border-white/10 text-[#94A3B8] hover:text-[#F8FAFC]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            {/* Add / Update Address Form */}
            <form
              onSubmit={handleSaveModalAddress}
              className="mt-4 space-y-2.5 rounded-xl border border-white/10 bg-[#081913] p-3.5"
            >
              <div className="text-[11px] font-bold uppercase tracking-wider text-[#F3E5AB]">
                Save New or Update Label
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                <input
                  type="text"
                  maxLength={48}
                  value={addressBookLabelInput}
                  onChange={(e) => {
                    setAddressBookLabelInput(e.target.value);
                    if (addressBookError) setAddressBookError(null);
                  }}
                  placeholder="Label (e.g. Cold Wallet)"
                  aria-label="New saved address label"
                  className="h-9 rounded-lg border border-white/15 bg-[#0E261D] px-3 text-xs text-[#F8FAFC] placeholder-[#64748B] focus:border-[#D4AF37] focus:outline-none sm:col-span-4"
                />
                <input
                  type="text"
                  spellCheck={false}
                  value={addressBookAddressInput}
                  onChange={(e) => {
                    setAddressBookAddressInput(e.target.value);
                    if (addressBookError) setAddressBookError(null);
                  }}
                  placeholder="SealNet S-address..."
                  aria-label="New saved SealNet address"
                  className="h-9 rounded-lg border border-white/15 bg-[#0E261D] px-3 font-mono text-xs text-[#F8FAFC] placeholder-[#64748B] focus:border-[#D4AF37] focus:outline-none sm:col-span-6"
                />
                <button
                  type="submit"
                  className="inline-flex h-9 cursor-pointer items-center justify-center gap-1 rounded-lg bg-[#D4AF37] px-3 text-xs font-extrabold text-[#081913] hover:bg-[#F59E0B] sm:col-span-2"
                >
                  <PlusCircle className="h-3.5 w-3.5" />
                  <span>Save</span>
                </button>
              </div>
              {addressBookError && (
                <p className="text-[11px] text-red-300">{addressBookError}</p>
              )}
            </form>

            {/* Search bar when more than 3 saved */}
            {savedAddresses.length > 3 && (
              <div className="relative mt-3">
                <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[#94A3B8]" />
                <input
                  type="text"
                  value={addressBookSearch}
                  onChange={(e) => setAddressBookSearch(e.target.value)}
                  placeholder="Search by label or S-address..."
                  aria-label="Search saved addresses"
                  className="h-9 w-full rounded-xl border border-white/10 bg-[#081913] pr-3 pl-8 text-xs text-[#F8FAFC] placeholder-[#64748B] focus:border-[#D4AF37] focus:outline-none"
                />
              </div>
            )}

            {/* Saved List */}
            <div className="mt-3 max-h-64 space-y-2 overflow-y-auto pr-1">
              {filteredSavedAddresses.length === 0 ? (
                <div className="rounded-xl border border-dashed border-white/10 bg-[#081913] p-6 text-center text-xs text-[#94A3B8]">
                  {savedAddresses.length === 0
                    ? "No saved addresses yet. Add a labeled address above or click Save Address after pasting a recipient."
                    : "No saved addresses match your search."}
                </div>
              ) : (
                filteredSavedAddresses.map((entry) => (
                  <div
                    key={entry.id}
                    className="flex items-center justify-between gap-2 rounded-xl border border-white/10 bg-[#081913] px-3.5 py-2.5 transition-colors hover:border-[#D4AF37]/40"
                  >
                    <button
                      type="button"
                      onClick={() => handlePickSavedAddress(entry)}
                      className="min-w-0 flex-1 cursor-pointer text-left"
                    >
                      <div className="flex items-center gap-2">
                        <span className="truncate text-xs font-bold text-[#F8FAFC]">
                          {entry.label}
                        </span>
                        {recipient.trim() === entry.address && (
                          <span className="rounded-full bg-[#10B981]/15 px-2 py-0.5 text-[10px] font-bold text-[#10B981]">
                            Selected
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[11px] text-[#F3E5AB]/90">
                        {entry.address}
                      </div>
                    </button>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handlePickSavedAddress(entry)}
                        className="cursor-pointer rounded-full bg-[#10B981]/15 px-2.5 py-1 text-[11px] font-bold text-[#10B981] hover:bg-[#10B981]/25"
                      >
                        Use
                      </button>
                      <button
                        type="button"
                        title="Edit label"
                        aria-label={`Edit ${entry.label}`}
                        onClick={() => {
                          setAddressBookLabelInput(entry.label);
                          setAddressBookAddressInput(entry.address);
                          setAddressBookError(null);
                        }}
                        className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg border border-white/10 text-[#CBD5E1] hover:border-[#D4AF37]/40 hover:text-[#F3E5AB]"
                      >
                        <Pencil className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        title="Remove saved address"
                        aria-label={`Remove ${entry.label}`}
                        onClick={() => handleDeleteSavedAddress(entry.id)}
                        className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg border border-white/10 text-[#94A3B8] hover:border-red-400/40 hover:text-red-300"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Password-Verified Encrypted USB / File Export Modal */}
      {exportDialogOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="export-backup-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
        >
          <form
            onSubmit={handleConfirmExportBackup}
            className="w-full max-w-md rounded-2xl border border-[#D4AF37]/35 bg-[#0E261D] p-6 shadow-2xl"
          >
            <div className="flex items-center gap-2.5">
              <HardDriveDownload className="h-5 w-5 text-[#D4AF37]" />
              <h3
                id="export-backup-title"
                className="text-base font-semibold text-[#F8FAFC]"
              >
                Verify Password &amp; Export Encrypted Backup
              </h3>
            </div>
            <p className="mt-2 text-xs leading-relaxed text-[#CBD5E1]">
              We re-encrypt with a fresh salt &amp; IV, flush to disk/USB, and
              read back the file to decrypt and verify your SealNet address
              before confirming success.
            </p>
            <div className="mt-4">
              <label
                htmlFor="export-password-input"
                className="block text-xs font-semibold text-[#CBD5E1]"
              >
                Current Wallet Password
              </label>
              <input
                id="export-password-input"
                type="password"
                autoFocus
                value={exportPasswordInput}
                onChange={(e) => setExportPasswordInput(e.target.value)}
                placeholder="Enter wallet password..."
                className="mt-1.5 h-10 w-full rounded-xl border border-white/15 bg-[#081913] px-3 text-sm text-[#F8FAFC] focus:border-[#D4AF37] focus:outline-none"
              />
            </div>
            {exportError && (
              <div className="mt-3 flex items-center gap-2 rounded-xl border border-red-400/30 bg-red-500/10 px-3 py-2 text-xs text-red-200">
                <AlertTriangle className="h-4 w-4 shrink-0 text-red-300" />
                <span>{exportError}</span>
              </div>
            )}
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setExportDialogOpen(false);
                  setExportPasswordInput("");
                  setExportError(null);
                }}
                className="cursor-pointer rounded-full border border-white/15 px-4 py-2 text-xs font-semibold text-[#CBD5E1] hover:text-white"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={exportBusy}
                className="cursor-pointer rounded-full bg-[#D4AF37] px-5 py-2 text-xs font-extrabold text-[#081913] hover:bg-[#F59E0B] disabled:opacity-60"
              >
                {exportBusy ? "Exporting & Verifying..." : "Export & Verify"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Non-Destructive Restore from Encrypted Backup (.json) Modal */}
      {restoreBackupDialogOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="restore-backup-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
        >
          <form
            onSubmit={handleConfirmRestoreFromBackupModal}
            className="w-full max-w-md rounded-2xl border border-[#10B981]/35 bg-[#0E261D] p-6 shadow-2xl"
          >
            <div className="flex items-center gap-2.5">
              <Upload className="h-5 w-5 text-[#10B981]" />
              <h3
                id="restore-backup-modal-title"
                className="text-base font-semibold text-[#F8FAFC]"
              >
                Restore from Encrypted Backup (.json)
              </h3>
            </div>
            <p className="mt-2 text-xs leading-relaxed text-[#CBD5E1]">
              The selected backup is parsed, decrypted, and verified against its
              SealNet address in memory before modifying your local wallet.
            </p>
            <div className="mt-4">
              <label className="block text-xs font-semibold text-[#CBD5E1]">
                Backup File (.sealnet-backup.json)
              </label>
              <input
                type="file"
                accept=".json,.sealnet-backup.json,application/json"
                onChange={(e) => {
                  setRestoreBackupError(null);
                  void readBackupFileSelection(
                    e.target.files?.[0],
                    (text, name) => {
                      setRestoreBackupJson(text);
                      setRestoreBackupFileName(name);
                    },
                    (msg) => setRestoreBackupError(msg)
                  );
                }}
                className="mt-1.5 block w-full cursor-pointer rounded-xl border border-dashed border-[#D4AF37]/40 bg-[#081913] px-3 py-2.5 text-xs text-[#F3E5AB] file:mr-3 file:cursor-pointer file:rounded-full file:border-0 file:bg-[#194232] file:px-3 file:py-1 file:text-xs file:font-semibold file:text-[#F3E5AB]"
              />
              {restoreBackupFileName && (
                <p className="mt-1 font-mono text-[11px] text-[#94A3B8]">
                  Selected: {restoreBackupFileName}
                </p>
              )}
            </div>

            {modalBackupPreview && (
              <div
                className={`mt-3 flex items-start gap-2 rounded-xl border px-3 py-2 text-xs ${
                  modalBackupPreview.valid
                    ? "border-[#10B981]/30 bg-[#10B981]/10 text-[#10B981]"
                    : "border-red-400/30 bg-red-500/10 text-red-200"
                }`}
              >
                {modalBackupPreview.valid ? (
                  <>
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                    <span className="break-all">
                      Valid v{modalBackupPreview.schemaVersion} backup for{" "}
                      <code className="font-mono font-bold">
                        {modalBackupPreview.address}
                      </code>
                    </span>
                  </>
                ) : (
                  <>
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-300" />
                    <span>{modalBackupPreview.error}</span>
                  </>
                )}
              </div>
            )}

            <div className="mt-4">
              <label
                htmlFor="restore-backup-password"
                className="block text-xs font-semibold text-[#CBD5E1]"
              >
                Backup File Password
              </label>
              <input
                id="restore-backup-password"
                type="password"
                value={restoreBackupPassword}
                onChange={(e) => setRestoreBackupPassword(e.target.value)}
                placeholder="Enter password protecting this backup..."
                className="mt-1.5 h-10 w-full rounded-xl border border-white/15 bg-[#081913] px-3 text-sm text-[#F8FAFC] focus:border-[#D4AF37] focus:outline-none"
              />
            </div>

            {restoreBackupError && (
              <div className="mt-3 flex items-center gap-2 rounded-xl border border-red-400/30 bg-red-500/10 px-3 py-2 text-xs text-red-200">
                <AlertTriangle className="h-4 w-4 shrink-0 text-red-300" />
                <span>{restoreBackupError}</span>
              </div>
            )}

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setRestoreBackupDialogOpen(false);
                  setRestoreBackupPassword("");
                  setRestoreBackupError(null);
                }}
                className="cursor-pointer rounded-full border border-white/15 px-4 py-2 text-xs font-semibold text-[#CBD5E1] hover:text-white"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={restoreBackupBusy}
                className="cursor-pointer rounded-full bg-[#10B981] px-5 py-2 text-xs font-extrabold text-[#081913] hover:bg-[#34D399] disabled:opacity-60"
              >
                {restoreBackupBusy
                  ? "Verifying & Restoring..."
                  : "Verify & Restore Wallet"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Password Re-Auth Modal for Secret Reveal */}
      {revealDialogOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="reveal-secret-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
        >
          <form
            onSubmit={handleConfirmRevealSecret}
            className="w-full max-w-md rounded-2xl border border-[#D4AF37]/35 bg-[#0E261D] p-6 shadow-2xl"
          >
            <div className="flex items-center gap-2.5">
              <KeyRound className="h-5 w-5 text-[#D4AF37]" />
              <h3
                id="reveal-secret-title"
                className="text-base font-semibold text-[#F8FAFC]"
              >
                Verify Password to Reveal Recovery Secret
              </h3>
            </div>
            <p className="mt-2 text-xs leading-relaxed text-[#CBD5E1]">
              Make sure nobody is watching your screen or recording your desktop
              before revealing your secret recovery phrase.
            </p>
            <div className="mt-4">
              <label
                htmlFor="reveal-password-input"
                className="block text-xs font-semibold text-[#CBD5E1]"
              >
                Current Wallet Password
              </label>
              <input
                id="reveal-password-input"
                type="password"
                autoFocus
                value={revealPasswordInput}
                onChange={(e) => setRevealPasswordInput(e.target.value)}
                placeholder="Enter wallet password..."
                className="mt-1.5 h-10 w-full rounded-xl border border-white/15 bg-[#081913] px-3 text-sm text-[#F8FAFC] focus:border-[#D4AF37] focus:outline-none"
              />
            </div>
            {revealError && (
              <div className="mt-3 flex items-center gap-2 rounded-xl border border-red-400/30 bg-red-500/10 px-3 py-2 text-xs text-red-200">
                <AlertTriangle className="h-4 w-4 shrink-0 text-red-300" />
                <span>{revealError}</span>
              </div>
            )}
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setRevealDialogOpen(false);
                  setRevealPasswordInput("");
                  setRevealError(null);
                }}
                className="cursor-pointer rounded-full border border-white/15 px-4 py-2 text-xs font-semibold text-[#CBD5E1] hover:text-white"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={revealBusy}
                className="cursor-pointer rounded-full bg-[#D4AF37] px-5 py-2 text-xs font-extrabold text-[#081913] hover:bg-[#F59E0B] disabled:opacity-60"
              >
                {revealBusy ? "Verifying..." : "Unlock & Reveal"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Confirmation & Password Modal for Switch / Reset Wallet and Remove From PC */}
      {resetDialogMode && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="reset-vault-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
        >
          <form
            onSubmit={handleConfirmResetVault}
            className="w-full max-w-md rounded-2xl border border-red-400/40 bg-[#0E261D] p-6 shadow-2xl"
          >
            <div className="flex items-center gap-2.5 text-red-300">
              <AlertTriangle className="h-5 w-5 shrink-0" />
              <h3
                id="reset-vault-title"
                className="text-base font-semibold text-[#F8FAFC]"
              >
                {resetDialogMode === "switch"
                  ? "Switch / Reset Local Wallet?"
                  : "Remove Wallet From This PC?"}
              </h3>
            </div>
            <p className="mt-2.5 text-xs leading-relaxed text-[#CBD5E1]">
              This permanently deletes your encrypted wallet vault and clears
              saved OS keychain credentials from this device.{" "}
              <strong className="text-red-200">
                Any unbacked-up funds will be permanently lost.
              </strong>
            </p>
            <div className="mt-4">
              <label
                htmlFor="reset-password-input"
                className="block text-xs font-semibold text-[#CBD5E1]"
              >
                {storedVault
                  ? resetDialogMode === "switch"
                    ? "Enter wallet password (or type RESET if forgotten)"
                    : "Enter current wallet password to confirm"
                  : "Type DELETE to confirm"}
              </label>
              <input
                id="reset-password-input"
                type={
                  storedVault && resetDialogMode === "remove"
                    ? "password"
                    : "text"
                }
                autoFocus
                value={resetPasswordInput}
                onChange={(e) => setResetPasswordInput(e.target.value)}
                placeholder={
                  storedVault
                    ? resetDialogMode === "switch"
                      ? "Password or RESET"
                      : "Enter current password..."
                    : "Type DELETE"
                }
                className="mt-1.5 h-10 w-full rounded-xl border border-white/15 bg-[#081913] px-3 text-sm text-[#F8FAFC] focus:border-red-400 focus:outline-none"
              />
            </div>
            {resetError && (
              <div className="mt-3 flex items-center gap-2 rounded-xl border border-red-400/30 bg-red-500/10 px-3 py-2 text-xs text-red-200">
                <AlertTriangle className="h-4 w-4 shrink-0 text-red-300" />
                <span>{resetError}</span>
              </div>
            )}
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setResetDialogMode(null);
                  setResetPasswordInput("");
                  setResetError(null);
                }}
                className="cursor-pointer rounded-full border border-white/15 px-4 py-2 text-xs font-semibold text-[#CBD5E1] hover:text-white"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={resetBusy}
                className="cursor-pointer rounded-full bg-red-500 px-5 py-2 text-xs font-extrabold text-white hover:bg-red-600 disabled:opacity-60"
              >
                {resetBusy
                  ? "Removing..."
                  : resetDialogMode === "switch"
                    ? "Confirm Reset Wallet"
                    : "Remove Wallet"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
