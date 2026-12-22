import { invoke, isTauri } from "@tauri-apps/api/core";
import type { SealNetAppConfig } from "./config";
import { SATOSHIS_PER_COIN } from "./sealnet-network";
import { isAssetScriptHex, type ExplorerUtxo } from "./tx-builder";

export interface AssetBalanceItem {
  name: string;
  balance: number;
}

export interface WalletTxHistoryItem {
  txid: string;
  height?: number;
  time?: number;
  confirmations?: number;
  slntDelta?: number;
  kind?: string;
  assetDeltas?: { name: string; delta: number }[];
}

export interface OverviewBlockSummary {
  height: number;
  hash: string;
  time: number;
  txCount: number;
  size?: number;
}

export interface LiveNetworkOverview {
  isLive: boolean;
  blockHeight: number;
  difficulty: number;
  networkHashrateMh: number;
  poolHashrateMh: number;
  activeMiners: number;
  activeWorkers: number;
  blockRewardSlnt: number;
  connections?: number;
  latestBlocks?: OverviewBlockSummary[];
  updatedAt: string;
}

export interface WalletExplorerState {
  address: string;
  balanceSlnt: number;
  receivedSlnt: number;
  sentSlnt: number;
  sealgoldBalance: number;
  immatureCoinbaseSlnt?: number;
  assetBalances: AssetBalanceItem[];
  utxos: ExplorerUtxo[];
  transactions: WalletTxHistoryItem[];
  txCount: number;
  blockHeight: number;
  explorerReachable: boolean;
  lastSyncedAt: string;
  error?: string;
}

export interface PoolTrackerState {
  poolReachable: boolean;
  minerReachable?: boolean;
  estimatedDailySlnt: number;
  unpaidBalanceSlnt: number;
  payoutThresholdSlnt: number;
  confirmedPayoutsSlnt: number;
  poolHashrateMh: number;
  networkHashrateMh: number;
  minerHashrateMh: number;
  activeMiners: number;
  activeWorkers: number;
  workersOnline: number;
  blockHeight: number;
  networkDifficulty: number;
  blockRewardSlnt: number;
  lastUpdatedAt: string;
  error?: string;
}

interface HttpResponseOutput {
  status: number;
  ok: boolFlag;
  body: string;
}
type boolFlag = boolean;

function buildUrl(
  baseUrl: string,
  pathTemplate: string,
  vars: Record<string, string>
): string {
  const cleanBase = baseUrl.replace(/\/+$/, "");
  let resolvedPath = pathTemplate;
  for (const [k, v] of Object.entries(vars)) {
    resolvedPath = resolvedPath.replace(`{${k}}`, encodeURIComponent(v));
  }
  return `${cleanBase}${resolvedPath.startsWith("/") ? "" : "/"}${resolvedPath}`;
}

function toBrowserProxyUrl(url: string): string {
  if (typeof window === "undefined") return url;
  const host = window.location.hostname;
  const isLocalDev = host === "localhost" || host === "127.0.0.1";
  if (!isLocalDev) return url;

  if (url.startsWith("https://explorer.sealnetchain.tech")) {
    return url.replace("https://explorer.sealnetchain.tech", "/proxy/explorer");
  }
  if (url.startsWith("https://pool.sealnetchain.tech")) {
    return url.replace("https://pool.sealnetchain.tech", "/proxy/pool");
  }
  if (url.startsWith("https://www.sealnetchain.tech")) {
    return url.replace("https://www.sealnetchain.tech", "/proxy/website");
  }
  return url;
}

async function smartHttp(
  url: string,
  options?: { method?: "GET" | "POST"; body?: string }
): Promise<HttpResponseOutput> {
  const method = options?.method ?? "GET";

  if (isTauri()) {
    return invoke<HttpResponseOutput>("http_request", {
      input: {
        url,
        method,
        body: options?.body ?? null,
      },
    });
  }

  const targetUrl = toBrowserProxyUrl(url);
  const controller = new AbortController();
  const timeoutId = globalThis.setTimeout(() => controller.abort(), 12_000);
  try {
    const res = await fetch(targetUrl, {
      method,
      cache: "no-store",
      signal: controller.signal,
      headers:
        method === "POST" ? { "Content-Type": "application/json" } : undefined,
      body: options?.body,
    });
    const body = await res.text();
    return { status: res.status, ok: res.ok, body };
  } finally {
    globalThis.clearTimeout(timeoutId);
  }
}

function deriveKawpowNetHashMh(difficulty: number, blockTimeSec = 60): number {
  if (!Number.isFinite(difficulty) || difficulty <= 0) return 0;
  return (difficulty * 4294967296) / blockTimeSec / 1_000_000;
}

export function formatDynamicHashrateFromMh(mh: number): string {
  if (!Number.isFinite(mh) || mh <= 0) return "—";
  if (mh >= 1_000_000_000) return `${(mh / 1_000_000_000).toFixed(2)} PH/s`;
  if (mh >= 1_000_000) return `${(mh / 1_000_000).toFixed(2)} TH/s`;
  if (mh >= 1_000) return `${(mh / 1_000).toFixed(2)} GH/s`;
  if (mh >= 1) return `${mh.toFixed(2)} MH/s`;
  if (mh >= 0.001) return `${(mh * 1_000).toFixed(2)} kH/s`;
  return `${Math.round(mh * 1_000_000)} H/s`;
}

const WEBSITE_NETWORK_STATS_URL = "https://www.sealnetchain.tech/api/network-stats";

export interface SharedNetworkSnapshots {
  overviewRes: HttpResponseOutput | null;
  explorerStatsRes: HttpResponseOutput | null;
  poolStatsRes: HttpResponseOutput | null;
  websiteStatsRes?: HttpResponseOutput | null;
}

export interface TxHydrationProgress {
  completed: number;
  total: number;
}

export function countUncachedWalletTxIds(txidsNewestFirst: string[]): number {
  let count = 0;
  for (const txid of txidsNewestFirst) {
    if (!confirmedTxCache.has(txid)) count += 1;
  }
  return count;
}

export async function fetchFastWebsiteNetworkOverview(): Promise<LiveNetworkOverview | null> {
  try {
    const res = await smartHttp(WEBSITE_NETWORK_STATS_URL).catch(() => null);
    if (!res?.ok) return null;
    const ws = JSON.parse(res.body) as Record<string, unknown>;
    const blockHeight = Number(ws.height ?? ws.blocks ?? 0) || 0;
    const difficulty = Number(ws.difficulty ?? 0) || 0;
    const directMh = Number(ws.networkHashrateMh ?? 0);
    const rawHs = Number(ws.networkHashrateHs ?? ws.networkHashrate ?? 0);
    let networkHashrateMh =
      directMh > 0
        ? directMh
        : rawHs > 0
          ? rawHs > 10_000
            ? rawHs / 1_000_000
            : rawHs
          : 0;
    if (networkHashrateMh <= 0 && difficulty > 0) {
      networkHashrateMh = deriveKawpowNetHashMh(difficulty);
    }
    const blockRewardSlnt = Number(ws.blockReward ?? 5) || 5;
    const connections = Number(ws.connections ?? 0) || 0;
    if (blockHeight <= 0 && difficulty <= 0 && networkHashrateMh <= 0) {
      return null;
    }
    return {
      isLive: true,
      blockHeight,
      difficulty,
      networkHashrateMh,
      poolHashrateMh: 0,
      activeMiners: 0,
      activeWorkers: 0,
      blockRewardSlnt,
      connections: connections > 0 ? connections : undefined,
      updatedAt: new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export async function fetchSharedNetworkSnapshots(
  config: SealNetAppConfig
): Promise<SharedNetworkSnapshots> {
  const overviewUrl = buildUrl(
    config.endpoints.explorerBaseUrl,
    "/api/overview",
    {}
  );
  const explorerStatsUrl = buildUrl(
    config.endpoints.explorerBaseUrl,
    "/api/stats",
    {}
  );
  const statsUrl = buildUrl(
    config.endpoints.poolBaseUrl,
    config.endpoints.poolStatsPath,
    {}
  );

  const [overviewRes, explorerStatsRes, poolStatsRes, websiteStatsRes] =
    await Promise.all([
      smartHttp(overviewUrl).catch(() => null),
      smartHttp(explorerStatsUrl).catch(() => null),
      smartHttp(statsUrl).catch(() => null),
      smartHttp(WEBSITE_NETWORK_STATS_URL).catch(() => null),
    ]);

  return { overviewRes, explorerStatsRes, poolStatsRes, websiteStatsRes };
}

export async function fetchLiveNetworkOverview(
  config: SealNetAppConfig,
  shared?: SharedNetworkSnapshots
): Promise<LiveNetworkOverview> {
  let overviewRes = shared?.overviewRes ?? null;
  let explorerStatsRes = shared?.explorerStatsRes ?? null;
  let statsRes = shared?.poolStatsRes ?? null;
  let websiteStatsRes = shared?.websiteStatsRes ?? null;

  if (!shared) {
    const snapshots = await fetchSharedNetworkSnapshots(config);
    overviewRes = snapshots.overviewRes;
    explorerStatsRes = snapshots.explorerStatsRes;
    statsRes = snapshots.poolStatsRes;
    websiteStatsRes = snapshots.websiteStatsRes ?? null;
  }

  let blockHeight = 0;
  let difficulty = 0;
  let networkHashrateMh = 0;
  let poolHashrateMh = 0;
  let activeMiners = 0;
  let activeWorkers = 0;
  let blockRewardSlnt = 5;
  let connections = 0;
  let latestBlocks: OverviewBlockSummary[] = [];
  let isLive = false;

  if (overviewRes?.ok) {
    try {
      const ov = JSON.parse(overviewRes.body) as Record<string, unknown>;
      blockHeight =
        Number(ov.blockHeight ?? ov.height ?? ov.blocks ?? 0) || 0;
      difficulty = Number(ov.difficulty ?? 0) || 0;
      connections = Number(ov.connections ?? 0) || 0;
      if (Array.isArray(ov.latestBlocks)) {
        latestBlocks = ov.latestBlocks
          .map((item): OverviewBlockSummary | null => {
            const b = item as Record<string, unknown>;
            const h = Number(b.height ?? 0) || 0;
            const time = Number(b.time ?? 0) || 0;
            const hash = typeof b.hash === "string" ? b.hash : "";
            const txCount = Number(b.txCount ?? 0) || 0;
            const size = Number(b.size ?? 0) || undefined;
            return h > 0 ? { height: h, hash, time, txCount, size } : null;
          })
          .filter((b): b is OverviewBlockSummary => b !== null)
          .sort((a, b) => b.height - a.height);
      }
      const rawOvNet = Number(
        ov.networkHashrateMh ?? ov.networkHashrate ?? ov.networkhashps ?? 0
      );
      if (rawOvNet > 0) {
        networkHashrateMh =
          ov.networkHashrateMh !== undefined
            ? rawOvNet
            : rawOvNet > 10_000
              ? rawOvNet / 1_000_000
              : rawOvNet;
      }
      isLive = blockHeight > 0 || difficulty > 0 || networkHashrateMh > 0;
    } catch {
      // Ignore parse error
    }
  }

  // Tier 2 fallback: SealNet website live RPC stats if /api/overview failed or any core chain metric is missing
  if (!overviewRes?.ok || blockHeight <= 0 || difficulty <= 0 || networkHashrateMh <= 0) {
    if (!websiteStatsRes) {
      websiteStatsRes = await smartHttp(WEBSITE_NETWORK_STATS_URL).catch(
        () => null
      );
    }
    if (websiteStatsRes?.ok) {
      try {
        const ws = JSON.parse(websiteStatsRes.body) as Record<string, unknown>;
        if (!blockHeight) {
          blockHeight =
            Number(ws.blockHeight ?? ws.height ?? ws.blocks ?? 0) || 0;
        }
        if (!difficulty) difficulty = Number(ws.difficulty ?? 0) || 0;
        if (!connections) connections = Number(ws.connections ?? 0) || 0;
        if (networkHashrateMh <= 0) {
          const directMh = Number(ws.networkHashrateMh ?? 0);
          const rawHs = Number(ws.networkHashrateHs ?? ws.networkHashrate ?? 0);
          if (directMh > 0) {
            networkHashrateMh = directMh;
          } else if (rawHs > 0) {
            networkHashrateMh = rawHs > 10_000 ? rawHs / 1_000_000 : rawHs;
          }
        }
        const rawReward = Number(ws.blockReward ?? 0);
        if (rawReward > 0) blockRewardSlnt = rawReward;
        if (blockHeight > 0 || difficulty > 0 || networkHashrateMh > 0) {
          isLive = true;
        }
      } catch {
        // Ignore parse error
      }
    }
  }

  // Tier 3 fallback & live pool miner/worker enrichment: pool.sealnetchain.tech/api/stats
  if (statsRes?.ok) {
    try {
      const st = JSON.parse(statsRes.body) as Record<string, unknown>;
      isLive = true;
      if (!blockHeight) {
        blockHeight =
          Number(st.blockHeight ?? st.height ?? st.blocks ?? 0) || 0;
      }
      if (!difficulty) difficulty = Number(st.difficulty ?? 0) || 0;
      if (!connections) connections = Number(st.connections ?? 0) || 0;
      const rawNet = Number(
        st.networkHashrateMh ?? st.networkHashrate ?? 0
      );
      const rawPool = Number(st.poolHashrate ?? st.hashrate ?? 0);
      if (networkHashrateMh <= 0 && rawNet > 0) {
        networkHashrateMh =
          st.networkHashrateMh !== undefined
            ? rawNet
            : rawNet > 10_000
              ? rawNet / 1_000_000
              : rawNet;
      }
      poolHashrateMh = rawPool > 10_000 ? rawPool / 1_000_000 : rawPool;
      activeMiners = Number(st.miners ?? 0) || 0;
      activeWorkers = Number(st.workers ?? 0) || 0;
    } catch {
      // Ignore parse error
    }
  }

  if (explorerStatsRes?.ok) {
    try {
      const es = JSON.parse(explorerStatsRes.body) as Record<string, unknown>;
      if (!blockHeight) {
        blockHeight =
          Number(es.blockHeight ?? es.height ?? es.blocks ?? 0) || 0;
      }
      if (!difficulty) difficulty = Number(es.difficulty ?? 0) || 0;
      if (!connections) connections = Number(es.connections ?? 0) || 0;
      const rawExpNet = Number(
        es.networkHashrateMh ?? es.networkHashrate ?? es.networkhashps ?? 0
      );
      if (networkHashrateMh <= 0 && rawExpNet > 0) {
        networkHashrateMh =
          es.networkHashrateMh !== undefined
            ? rawExpNet
            : rawExpNet > 10_000
              ? rawExpNet / 1_000_000
              : rawExpNet;
      }
      if (blockHeight > 0 || difficulty > 0 || networkHashrateMh > 0) {
        isLive = true;
      }
    } catch {
      // Ignore parse error
    }
  }

  if (networkHashrateMh <= 0 && difficulty > 0) {
    networkHashrateMh = deriveKawpowNetHashMh(difficulty);
  }

  return {
    isLive,
    blockHeight,
    difficulty,
    networkHashrateMh,
    poolHashrateMh,
    activeMiners,
    activeWorkers,
    blockRewardSlnt,
    connections: connections > 0 ? connections : undefined,
    latestBlocks: latestBlocks.length > 0 ? latestBlocks : undefined,
    updatedAt: new Date().toISOString(),
  };
}

interface SearchTxDetail {
  txid?: string;
  height?: number;
  blockheight?: number;
  time?: number;
  blocktime?: number;
  confirmations?: number;
  vin?: {
    coinbase?: string;
    txid?: string;
    vout?: number;
    address?: string;
    value?: number;
    valueSat?: number;
    asset?: { name?: string; amount?: number };
    scriptPubKey?: { asset?: { name?: string; amount?: number } };
  }[];
  vout?: {
    value?: number;
    n?: number;
    scriptPubKey?: {
      hex?: string;
      addresses?: string[];
      asset?: { name?: string; amount?: number };
    };
  }[];
}

interface SearchTxPayload {
  type?: string;
  data?: SearchTxDetail;
}

interface CachedTxEntry {
  detail: SearchTxDetail;
  fetchedAtTip: number;
  baseConfirmations: number;
}

export type TxTypeFilter = "all" | "mining" | "received" | "sent";
export type TxStatusFilter =
  | "all"
  | "confirmed"
  | "mature"
  | "immature"
  | "pending";
export type TxAssetFilter = "all" | "SLNT" | "SEALGOLD";

export interface TxFilterCriteria {
  type: TxTypeFilter;
  status: TxStatusFilter;
  asset: TxAssetFilter;
  search: string;
}

export function filterWalletTransactions(
  transactions: WalletTxHistoryItem[],
  criteria: TxFilterCriteria
): WalletTxHistoryItem[] {
  const q = criteria.search.trim().toLowerCase();
  return transactions.filter((tx) => {
    if (criteria.type === "mining" && tx.kind !== "Mining Reward") {
      return false;
    }
    if (criteria.type === "received" && tx.kind !== "Received") {
      return false;
    }
    if (criteria.type === "sent" && tx.kind !== "Sent") {
      return false;
    }

    const conf = tx.confirmations ?? 0;
    if (criteria.status === "confirmed" && conf <= 0) {
      return false;
    }
    if (criteria.status === "pending" && conf !== 0) {
      return false;
    }
    if (
      criteria.status === "immature" &&
      !(tx.kind === "Mining Reward" && conf > 0 && conf < 100)
    ) {
      return false;
    }
    if (
      criteria.status === "mature" &&
      !(conf >= 100 || (tx.kind !== "Mining Reward" && conf > 0))
    ) {
      return false;
    }

    if (criteria.asset === "SLNT" && Math.abs(tx.slntDelta ?? 0) <= 1e-9) {
      return false;
    }
    if (
      criteria.asset === "SEALGOLD" &&
      !tx.assetDeltas?.some((a) => a.name.toUpperCase() === "SEALGOLD")
    ) {
      return false;
    }

    if (q && !tx.txid.toLowerCase().includes(q)) {
      return false;
    }

    return true;
  });
}

export const TX_STANDARD_CONFIRMATIONS = 6;
export const TX_COINBASE_MATURITY_CONFIRMATIONS = 100;

export type TxSettlementStage =
  | "pending"
  | "immature"
  | "confirming"
  | "completed";

export interface TxSettlementStatus {
  stage: TxSettlementStage;
  badgeLabel: string;
  detailLabel: string;
  confirmations: number;
  requiredConfirmations: number;
}

export function getTxSettlementStatus(
  tx: Pick<WalletTxHistoryItem, "kind" | "confirmations">
): TxSettlementStatus {
  const conf = Math.max(0, Math.floor(Number(tx.confirmations ?? 0) || 0));
  const isMining = tx.kind === "Mining Reward";
  const required = isMining
    ? TX_COINBASE_MATURITY_CONFIRMATIONS
    : TX_STANDARD_CONFIRMATIONS;

  if (conf <= 0) {
    return {
      stage: "pending",
      badgeLabel: "Pending",
      detailLabel: "Pending",
      confirmations: 0,
      requiredConfirmations: required,
    };
  }

  if (isMining && conf < required) {
    return {
      stage: "immature",
      badgeLabel: `Immature (${conf}/${required})`,
      detailLabel: `Confirmed (${conf})`,
      confirmations: conf,
      requiredConfirmations: required,
    };
  }

  if (!isMining && conf < required) {
    return {
      stage: "confirming",
      badgeLabel: `Confirming (${conf}/${required})`,
      detailLabel: `Confirmed (${conf})`,
      confirmations: conf,
      requiredConfirmations: required,
    };
  }

  return {
    stage: "completed",
    badgeLabel: "Completed",
    detailLabel: `Confirmed (${conf})`,
    confirmations: conf,
    requiredConfirmations: required,
  };
}

const MAX_CACHED_TXS = 2000;
const TX_BATCH_SIZE = 3;
const TX_BATCH_SPACING_MS = 180;
const MAX_UNCACHED_TXS_PER_CYCLE = 50;
const MAX_DISPLAY_TRANSACTIONS = 200;
const MAX_RETAINED_SENT_TXS = 200;
const TX_HISTORY_STORAGE_PREFIX = "sealnet_wallet_tx_history_v1:";
const confirmedTxCache = new Map<string, CachedTxEntry>();

export function clearConfirmedTxCache(): void {
  confirmedTxCache.clear();
}

function getSafeLocalStorage(): Storage | null {
  try {
    if (
      typeof globalThis !== "undefined" &&
      "localStorage" in globalThis &&
      globalThis.localStorage
    ) {
      return globalThis.localStorage;
    }
  } catch {
    // Ignore storage access errors in restricted/SSR contexts
  }
  return null;
}

export function readPersistedWalletTransactions(
  address: string
): WalletTxHistoryItem[] {
  if (!address) return [];
  const storage = getSafeLocalStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(`${TX_HISTORY_STORAGE_PREFIX}${address}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: WalletTxHistoryItem[] = [];
    for (const item of parsed) {
      if (
        item &&
        typeof item === "object" &&
        typeof (item as WalletTxHistoryItem).txid === "string" &&
        (item as WalletTxHistoryItem).txid.length > 0
      ) {
        out.push(item as WalletTxHistoryItem);
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function writePersistedWalletTransactions(
  address: string,
  transactions: WalletTxHistoryItem[]
): void {
  if (!address) return;
  const storage = getSafeLocalStorage();
  if (!storage) return;
  try {
    const retained = retainTransactionsWithSent(transactions, 0);
    storage.setItem(
      `${TX_HISTORY_STORAGE_PREFIX}${address}`,
      JSON.stringify(retained)
    );
  } catch {
    // Ignore quota or serialization errors
  }
}

export function clearPersistedWalletTransactions(address: string): void {
  if (!address) return;
  const storage = getSafeLocalStorage();
  if (!storage) return;
  try {
    storage.removeItem(`${TX_HISTORY_STORAGE_PREFIX}${address}`);
  } catch {
    // Ignore storage errors
  }
}

export function retainTransactionsWithSent(
  transactions: WalletTxHistoryItem[],
  blockHeight = 0
): WalletTxHistoryItem[] {
  const deduped = new Map<string, WalletTxHistoryItem>();
  for (const item of transactions) {
    if (!item?.txid) continue;
    const recomputedConf =
      item.height && item.height > 0 && blockHeight >= item.height
        ? Math.max(0, blockHeight - item.height + 1)
        : item.confirmations;
    deduped.set(item.txid, {
      ...item,
      confirmations: recomputedConf,
    });
  }

  const sorted = Array.from(deduped.values()).sort((a, b) => {
    if (
      typeof a.confirmations === "number" &&
      typeof b.confirmations === "number" &&
      a.confirmations !== b.confirmations
    ) {
      return a.confirmations - b.confirmations;
    }
    return (b.time ?? 0) - (a.time ?? 0);
  });

  if (sorted.length <= MAX_DISPLAY_TRANSACTIONS) {
    return sorted;
  }

  const kept = sorted.slice(0, MAX_DISPLAY_TRANSACTIONS);
  const keptIds = new Set(kept.map((t) => t.txid));
  let extraSent = 0;
  for (let i = MAX_DISPLAY_TRANSACTIONS; i < sorted.length; i++) {
    const item = sorted[i];
    if (
      item.kind === "Sent" &&
      !keptIds.has(item.txid) &&
      extraSent < MAX_RETAINED_SENT_TXS
    ) {
      kept.push(item);
      keptIds.add(item.txid);
      extraSent += 1;
    }
  }
  return kept;
}

export function mergeWalletExplorerState(
  prev: WalletExplorerState | null,
  next: WalletExplorerState
): WalletExplorerState | null {
  if (prev && prev.address !== next.address) {
    if (!next.explorerReachable) return null;
    const persisted = readPersistedWalletTransactions(next.address);
    const mergedNewAddr = retainTransactionsWithSent(
      [...persisted, ...next.transactions],
      next.blockHeight
    );
    if (mergedNewAddr.length > 0) {
      writePersistedWalletTransactions(next.address, mergedNewAddr);
    }
    return { ...next, transactions: mergedNewAddr, error: undefined };
  }
  if (!next.explorerReachable) {
    return prev ? { ...prev, error: next.error } : null;
  }

  const resolvedTip =
    next.blockHeight > 0 ? next.blockHeight : (prev?.blockHeight ?? 0);
  const persisted = readPersistedWalletTransactions(next.address);
  const combinedSource = [
    ...persisted,
    ...(prev?.transactions ?? []),
    ...next.transactions,
  ];
  const mergedTransactions =
    combinedSource.length > 0
      ? retainTransactionsWithSent(combinedSource, resolvedTip)
      : next.transactions;

  if (mergedTransactions.length > 0) {
    writePersistedWalletTransactions(next.address, mergedTransactions);
  }

  const preservePrevUtxos =
    Boolean(prev) &&
    next.transactions.length === 0 &&
    next.utxos.length === 0 &&
    next.txCount > 0 &&
    (prev?.utxos.length ?? 0) > 0;

  return {
    ...next,
    transactions: mergedTransactions,
    utxos: preservePrevUtxos ? prev!.utxos : next.utxos,
    immatureCoinbaseSlnt: preservePrevUtxos
      ? prev!.immatureCoinbaseSlnt
      : next.immatureCoinbaseSlnt,
    blockHeight: resolvedTip,
    error: next.error,
  };
}

function extractBestBlockHeight(shared?: SharedNetworkSnapshots): number {
  const candidates = [
    shared?.overviewRes,
    shared?.explorerStatsRes,
    shared?.poolStatsRes,
    shared?.websiteStatsRes,
  ];
  for (const res of candidates) {
    if (!res?.ok) continue;
    try {
      const obj = JSON.parse(res.body) as Record<string, unknown>;
      const h = Number(obj.height ?? obj.blocks ?? 0) || 0;
      if (h > 0) return h;
    } catch {
      // Ignore malformed JSON
    }
  }
  return 0;
}

function computeEffectiveConfirmations(
  entry: CachedTxEntry,
  currentBlockHeight: number
): number {
  const explicitHeight =
    Number(entry.detail.blockheight ?? entry.detail.height ?? 0) || 0;
  const inferredHeight =
    explicitHeight > 0
      ? explicitHeight
      : entry.fetchedAtTip > 0 && entry.baseConfirmations > 0
        ? Math.max(1, entry.fetchedAtTip - entry.baseConfirmations + 1)
        : 0;
  if (inferredHeight > 0 && currentBlockHeight >= inferredHeight) {
    return Math.max(0, currentBlockHeight - inferredHeight + 1);
  }
  if (currentBlockHeight > 0 && entry.fetchedAtTip > 0) {
    return Math.max(
      0,
      entry.baseConfirmations + Math.max(0, currentBlockHeight - entry.fetchedAtTip)
    );
  }
  return entry.baseConfirmations;
}

export interface WalletAddressSnapshot {
  explorerReachable: boolean;
  address: string;
  balanceSlnt: number;
  receivedSlnt: number;
  sentSlnt: number;
  sealgoldBalance: number;
  assetBalances: AssetBalanceItem[];
  txidsNewestFirst: string[];
  directUtxos?: ExplorerUtxo[];
  utxoEndpointAvailable?: boolean;
  blockHeight: number;
  lastSyncedAt: string;
  error?: string;
}

export function buildWalletExplorerStateFromTxs(params: {
  address: string;
  balanceSlnt: number;
  receivedSlnt: number;
  sentSlnt: number;
  sealgoldBalance: number;
  assetBalances: AssetBalanceItem[];
  blockHeight: number;
  txCount: number;
  txidsNewestFirst: string[];
  resolvedTxMap: Map<string, CachedTxEntry>;
  previousTransactions?: WalletTxHistoryItem[];
  directUtxos?: ExplorerUtxo[];
  utxoEndpointAvailable?: boolean;
}): WalletExplorerState {
  const {
    address,
    balanceSlnt,
    receivedSlnt,
    sentSlnt,
    sealgoldBalance,
    assetBalances,
    blockHeight,
    txCount,
    txidsNewestFirst,
    resolvedTxMap,
    previousTransactions = [],
    directUtxos,
    utxoEndpointAvailable = false,
  } = params;

  const previousTxMap = new Map<string, WalletTxHistoryItem>();
  for (const item of previousTransactions) {
    if (item?.txid) {
      previousTxMap.set(item.txid, item);
    }
  }

  const originalIndexMap = new Map<string, number>();
  txidsNewestFirst.forEach((id, idx) => {
    originalIndexMap.set(id, idx);
  });

  // Pass 1: index all spent outpoints & owned outputs across resolved txs
  // so vin asset-delta attribution and UTXO spent filtering remain exact.
  const spentKeys = new Set<string>();
  const ownedOutputsByKey = new Map<
    string,
    { assetName?: string; assetAmount?: number }
  >();

  for (const txid of txidsNewestFirst) {
    const entry = resolvedTxMap.get(txid);
    if (!entry) continue;
    const detail = entry.detail;
    for (const vin of detail.vin ?? []) {
      if (vin.txid !== undefined && vin.vout !== undefined) {
        spentKeys.add(`${vin.txid}:${vin.vout}`);
      }
    }
    for (const vout of detail.vout ?? []) {
      const addrs = vout.scriptPubKey?.addresses ?? [];
      if (addrs.includes(address)) {
        const outIdx = Number(vout.n ?? 0);
        ownedOutputsByKey.set(`${txid}:${outIdx}`, {
          assetName: vout.scriptPubKey?.asset?.name,
          assetAmount: vout.scriptPubKey?.asset?.amount,
        });
      }
    }
  }

  const candidateUtxos: ExplorerUtxo[] = [];
  const rawTransactions: { item: WalletTxHistoryItem; origIdx: number }[] = [];

  const summarizeTxEntry = (
    txid: string,
    entry: CachedTxEntry
  ): {
    item: WalletTxHistoryItem;
    outputsToAddress: ExplorerUtxo[];
  } => {
    const detail = entry.detail;
    const effectiveConfirmations = computeEffectiveConfirmations(
      entry,
      blockHeight
    );
    const txHeightField =
      Number(detail.blockheight ?? detail.height ?? 0) || 0;
    const utxoHeight =
      txHeightField > 0
        ? txHeightField
        : effectiveConfirmations > 0 && blockHeight > 0
          ? Math.max(1, blockHeight - effectiveConfirmations + 1)
          : 0;

    let inSlnt = 0;
    let outSlnt = 0;
    const assetDeltaMap = new Map<string, number>();
    const isCoinbase = Boolean(detail.vin?.[0]?.coinbase);
    const outputsToAddress: ExplorerUtxo[] = [];

    for (const vin of detail.vin ?? []) {
      const outKey =
        vin.txid !== undefined && vin.vout !== undefined
          ? `${vin.txid}:${vin.vout}`
          : null;
      const ownedPrev = outKey ? ownedOutputsByKey.get(outKey) : undefined;
      const spentByAddress = vin.address === address || ownedPrev !== undefined;

      if (vin.address === address) {
        inSlnt +=
          vin.value ??
          (vin.valueSat ? vin.valueSat / SATOSHIS_PER_COIN : 0);
      }

      if (spentByAddress) {
        const directAsset = vin.asset ?? vin.scriptPubKey?.asset;
        const spentAssetName = directAsset?.name ?? ownedPrev?.assetName;
        const spentAssetAmt = Number(
          directAsset?.amount ?? ownedPrev?.assetAmount ?? 0
        );
        if (spentAssetName && Number.isFinite(spentAssetAmt) && spentAssetAmt > 0) {
          assetDeltaMap.set(
            spentAssetName,
            (assetDeltaMap.get(spentAssetName) ?? 0) - spentAssetAmt
          );
        }
      }
    }

    for (const vout of detail.vout ?? []) {
      const addrs = vout.scriptPubKey?.addresses ?? [];
      if (addrs.includes(address)) {
        const val = Number(vout.value ?? 0);
        outSlnt += val;
        const assetName = vout.scriptPubKey?.asset?.name;
        const assetAmount = vout.scriptPubKey?.asset?.amount;
        if (
          assetName &&
          typeof assetAmount === "number" &&
          Number.isFinite(assetAmount) &&
          assetAmount > 0
        ) {
          assetDeltaMap.set(
            assetName,
            (assetDeltaMap.get(assetName) ?? 0) + assetAmount
          );
        }
        outputsToAddress.push({
          address,
          txid,
          outputIndex: Number(vout.n ?? 0),
          script: vout.scriptPubKey?.hex ?? "",
          satoshis: Math.round(val * SATOSHIS_PER_COIN),
          height: utxoHeight,
          confirmations: effectiveConfirmations,
          isCoinbase,
          assetName,
          amount: assetAmount,
        });
      }
    }

    const assetDeltas = Array.from(assetDeltaMap.entries())
      .map(([name, delta]) => ({
        name,
        delta: Number(delta.toFixed(8)),
      }))
      .filter((a) => Math.abs(a.delta) > 1e-9);

    const slntDelta = Number((outSlnt - inSlnt).toFixed(8));
    const primaryAssetDelta = assetDeltas[0]?.delta;
    const kind = isCoinbase
      ? "Mining Reward"
      : primaryAssetDelta !== undefined && primaryAssetDelta > 0 && slntDelta <= 0
        ? "Received"
        : slntDelta >= 0 && (primaryAssetDelta === undefined || primaryAssetDelta >= 0)
          ? "Received"
          : "Sent";

    return {
      item: {
        txid,
        height: utxoHeight || undefined,
        time: detail.time ?? detail.blocktime ?? 0,
        confirmations: effectiveConfirmations,
        slntDelta,
        assetDeltas: assetDeltas.length > 0 ? assetDeltas : undefined,
        kind,
      },
      outputsToAddress,
    };
  };

  // Pass 2: process chronologically (oldest -> newest) for UTXO discovery & deltas
  for (let idx = txidsNewestFirst.length - 1; idx >= 0; idx--) {
    const txid = txidsNewestFirst[idx];
    const origIdx = originalIndexMap.get(txid) ?? idx;
    const entry = resolvedTxMap.get(txid);
    if (!entry) {
      const prevRow = previousTxMap.get(txid);
      if (prevRow) {
        const recomputedPrevConf =
          prevRow.height && prevRow.height > 0 && blockHeight >= prevRow.height
            ? Math.max(0, blockHeight - prevRow.height + 1)
            : prevRow.confirmations;
        rawTransactions.push({
          item: { ...prevRow, confirmations: recomputedPrevConf },
          origIdx,
        });
      }
      continue;
    }

    const summarized = summarizeTxEntry(txid, entry);
    candidateUtxos.push(...summarized.outputsToAddress);
    rawTransactions.push({
      item: summarized.item,
      origIdx,
    });
  }

  // Also preserve persisted / prior transactions (especially Sent txs) that may have fallen
  // outside the explorer's latest txids window, updating confirmations or hydrated details.
  for (const prevRow of previousTransactions) {
    if (!prevRow?.txid || originalIndexMap.has(prevRow.txid)) continue;
    const resolvedExtra = resolvedTxMap.get(prevRow.txid);
    if (resolvedExtra) {
      rawTransactions.push({
        item: summarizeTxEntry(prevRow.txid, resolvedExtra).item,
        origIdx: Number.MAX_SAFE_INTEGER,
      });
      continue;
    }
    const recomputedPrevConf =
      prevRow.height && prevRow.height > 0 && blockHeight >= prevRow.height
        ? Math.max(0, blockHeight - prevRow.height + 1)
        : prevRow.confirmations;
    rawTransactions.push({
      item: { ...prevRow, confirmations: recomputedPrevConf },
      origIdx: Number.MAX_SAFE_INTEGER,
    });
  }

  // Sort newest-first: confirmations ascending -> time descending -> original txids index ascending.
  rawTransactions.sort((a, b) => {
    const confA = a.item.confirmations;
    const confB = b.item.confirmations;
    if (
      typeof confA === "number" &&
      typeof confB === "number" &&
      confA !== confB
    ) {
      return confA - confB;
    }
    const timeA = a.item.time ?? 0;
    const timeB = b.item.time ?? 0;
    if (timeA !== timeB) {
      return timeB - timeA;
    }
    return a.origIdx - b.origIdx;
  });

  const transactions = retainTransactionsWithSent(
    rawTransactions.map((entry) => entry.item),
    blockHeight
  );

  const hydratedUnspentUtxos = candidateUtxos.filter(
    (u) =>
      !spentKeys.has(`${u.txid}:${u.outputIndex}`) &&
      (Boolean(u.assetName) || !isAssetScriptHex(u.script))
  );

  let utxos: ExplorerUtxo[];
  if (utxoEndpointAvailable && Array.isArray(directUtxos)) {
    const directAssetKeys = new Set<string>();
    utxos = [];
    for (const u of directUtxos) {
      if (!u.assetName && isAssetScriptHex(u.script)) {
        continue;
      }
      const recomputedConf =
        u.height > 0 && blockHeight >= u.height
          ? Math.max(0, blockHeight - u.height + 1)
          : u.confirmations ?? 0;
      let isCoinbase = u.isCoinbase;
      if (!u.assetName && typeof isCoinbase !== "boolean") {
        const cachedEntry = resolvedTxMap.get(u.txid);
        if (cachedEntry) {
          isCoinbase = Boolean(cachedEntry.detail.vin?.[0]?.coinbase);
        }
      }
      if (u.assetName) {
        directAssetKeys.add(`${u.txid}:${u.outputIndex}`);
      }
      utxos.push({
        ...u,
        confirmations: recomputedConf,
        isCoinbase: Boolean(isCoinbase),
      });
    }
    if (directAssetKeys.size === 0) {
      for (const assetUtxo of hydratedUnspentUtxos) {
        if (assetUtxo.assetName) {
          utxos.push(assetUtxo);
        }
      }
    }
  } else {
    utxos = hydratedUnspentUtxos;
  }

  const immatureCoinbaseSlnt = Number(
    utxos
      .filter(
        (u) =>
          !u.assetName &&
          u.isCoinbase &&
          (u.confirmations ?? 0) < 100
      )
      .reduce((sum, u) => sum + u.satoshis / SATOSHIS_PER_COIN, 0)
      .toFixed(8)
  );

  return {
    address,
    balanceSlnt,
    receivedSlnt,
    sentSlnt,
    sealgoldBalance,
    immatureCoinbaseSlnt: immatureCoinbaseSlnt > 0 ? immatureCoinbaseSlnt : 0,
    assetBalances,
    utxos,
    transactions,
    txCount,
    blockHeight,
    explorerReachable: true,
    lastSyncedAt: new Date().toISOString(),
  };
}

async function smartHttpWithError(
  url: string,
  options?: { method?: "GET" | "POST"; body?: string }
): Promise<{ res: HttpResponseOutput | null; error?: string }> {
  try {
    const res = await smartHttp(url, options);
    return { res };
  } catch (err) {
    return {
      res: null,
      error:
        typeof err === "string"
          ? err
          : err instanceof Error
            ? err.message
            : "Network request failed",
    };
  }
}

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => globalThis.setTimeout(resolve, ms));
}

export async function fetchWalletAddressSnapshot(
  address: string,
  config: SealNetAppConfig,
  shared?: SharedNetworkSnapshots
): Promise<WalletAddressSnapshot> {
  const searchUrl = buildUrl(
    config.endpoints.explorerBaseUrl,
    "/api/search/{address}",
    { address }
  );
  const utxosUrl = buildUrl(
    config.endpoints.explorerBaseUrl,
    "/api/address/{address}/utxos",
    { address }
  );
  const overviewUrl = buildUrl(
    config.endpoints.explorerBaseUrl,
    "/api/overview",
    {}
  );

  try {
    const overviewPromise = shared
      ? Promise.resolve(shared.overviewRes)
      : Promise.race<HttpResponseOutput | null>([
          smartHttp(overviewUrl).catch(() => null),
          waitMs(3500).then(() => null),
        ]);

    const fetchSearchWithRetry = async () => {
      const first = await smartHttpWithError(searchUrl);
      if (first.res?.ok) return first;
      // Retry once after a short backoff if explorer timed out, errored, or hit 5xx/429
      if (!first.res || first.res.status >= 500 || first.res.status === 429) {
        await waitMs(550);
        return smartHttpWithError(searchUrl);
      }
      return first;
    };

    const [searchAttempt, utxosRes, overviewRes] = await Promise.all([
      fetchSearchWithRetry(),
      smartHttp(utxosUrl).catch(() => null),
      overviewPromise,
    ]);
    const searchRes = searchAttempt.res;

    let blockHeight = extractBestBlockHeight(shared);
    if (!blockHeight && overviewRes?.ok) {
      try {
        const ov = JSON.parse(overviewRes.body) as Record<string, unknown>;
        blockHeight = Number(ov.height ?? ov.blocks ?? 0) || 0;
      } catch {
        // Ignore
      }
    }

    let directUtxos: ExplorerUtxo[] | undefined;
    let utxoEndpointAvailable = false;
    if (utxosRes?.ok) {
      try {
        const utxoJson = JSON.parse(utxosRes.body) as {
          height?: number;
          utxos?: Array<{
            address?: string;
            txid?: string;
            outputIndex?: number;
            script?: string;
            satoshis?: number;
            height?: number;
            confirmations?: number;
            isCoinbase?: boolean;
            assetName?: string;
            amount?: number;
          }>;
          assetUtxos?: Array<{
            address?: string;
            txid?: string;
            outputIndex?: number;
            script?: string;
            satoshis?: number;
            height?: number;
            confirmations?: number;
            isCoinbase?: boolean;
            assetName?: string;
            amount?: number;
          }>;
        };

        const utxoTip = Number(utxoJson.height ?? 0) || 0;
        if (utxoTip > blockHeight) {
          blockHeight = utxoTip;
        }

        if (Array.isArray(utxoJson.utxos)) {
          const parsedUtxos: ExplorerUtxo[] = [];
          for (const item of utxoJson.utxos) {
            const txid = typeof item.txid === "string" ? item.txid : "";
            const script = typeof item.script === "string" ? item.script : "";
            const outputIndex = Number(item.outputIndex ?? -1);
            const satoshis = Math.round(Number(item.satoshis ?? 0));
            const height = Number(item.height ?? 0) || 0;
            const confirmations =
              height > 0 && blockHeight >= height
                ? Math.max(0, blockHeight - height + 1)
                : Number(item.confirmations ?? 0) || 0;
            if (
              !txid ||
              !Number.isInteger(outputIndex) ||
              outputIndex < 0 ||
              item.assetName ||
              isAssetScriptHex(script) ||
              !Number.isSafeInteger(satoshis) ||
              satoshis <= 0
            ) {
              continue;
            }
            parsedUtxos.push({
              address: item.address || address,
              txid,
              outputIndex,
              script,
              satoshis,
              height,
              confirmations,
              isCoinbase:
                typeof item.isCoinbase === "boolean"
                  ? item.isCoinbase
                  : undefined,
            });
          }

          if (Array.isArray(utxoJson.assetUtxos)) {
            for (const item of utxoJson.assetUtxos) {
              const txid = typeof item.txid === "string" ? item.txid : "";
              const assetName =
                typeof item.assetName === "string" ? item.assetName : "";
              const outputIndex = Number(item.outputIndex ?? -1);
              const amount = Number(item.amount ?? 0);
              const height = Number(item.height ?? 0) || 0;
              const confirmations =
                height > 0 && blockHeight >= height
                  ? Math.max(0, blockHeight - height + 1)
                  : Number(item.confirmations ?? 0) || 0;
              if (
                !txid ||
                !assetName ||
                !Number.isInteger(outputIndex) ||
                outputIndex < 0 ||
                !Number.isFinite(amount) ||
                amount <= 0
              ) {
                continue;
              }
              parsedUtxos.push({
                address: item.address || address,
                txid,
                outputIndex,
                script: typeof item.script === "string" ? item.script : "",
                satoshis: 0,
                height,
                confirmations,
                isCoinbase: false,
                assetName,
                amount,
              });
            }
          }

          directUtxos = parsedUtxos;
          utxoEndpointAvailable = true;
        }
      } catch {
        // Fall back to existing txid-scan UTXO discovery if payload is malformed
      }
    }

    if (searchRes?.ok) {
      const parsed = JSON.parse(searchRes.body) as {
        type?: string;
        data?: {
          address?: string;
          balance?: { balance?: number; received?: number };
          assets?: Record<string, number>;
          txids?: string[];
        };
      };

      const addrData = parsed.data;
      const balanceSat = Number(addrData?.balance?.balance ?? 0);
      const receivedSat = Number(addrData?.balance?.received ?? 0);
      const balanceSlnt = balanceSat / SATOSHIS_PER_COIN;
      const receivedSlnt = receivedSat / SATOSHIS_PER_COIN;
      const sentSlnt = Math.max(0, receivedSlnt - balanceSlnt);

      const assetsMap = addrData?.assets ?? {};
      const assetBalances: AssetBalanceItem[] = Object.entries(assetsMap).map(
        ([name, balance]) => ({ name, balance: Number(balance) || 0 })
      );
      const sealgoldEntry = assetBalances.find(
        (a) =>
          a.name.toUpperCase() === config.network.secondaryAsset.toUpperCase()
      );

      // /api/search/:address returns txids already ordered newest-first.
      const rawTxids = Array.isArray(addrData?.txids) ? addrData.txids : [];
      const seenTxIds = new Set<string>();
      const txidsNewestFirst: string[] = [];
      for (const id of rawTxids) {
        if (typeof id === "string" && id && !seenTxIds.has(id)) {
          seenTxIds.add(id);
          txidsNewestFirst.push(id);
        }
      }

      return {
        explorerReachable: true,
        address,
        balanceSlnt,
        receivedSlnt,
        sentSlnt,
        sealgoldBalance: Number(sealgoldEntry?.balance ?? 0),
        assetBalances,
        txidsNewestFirst,
        directUtxos,
        utxoEndpointAvailable,
        blockHeight,
        lastSyncedAt: new Date().toISOString(),
      };
    }

    return {
      explorerReachable: false,
      address,
      balanceSlnt: 0,
      receivedSlnt: 0,
      sentSlnt: 0,
      sealgoldBalance: 0,
      assetBalances: [],
      txidsNewestFirst: [],
      blockHeight,
      lastSyncedAt: new Date().toISOString(),
      error: searchRes
        ? `Explorer returned HTTP ${searchRes.status}`
        : searchAttempt.error || "Address endpoint temporarily unavailable",
    };
  } catch (err) {
    return {
      explorerReachable: false,
      address,
      balanceSlnt: 0,
      receivedSlnt: 0,
      sentSlnt: 0,
      sealgoldBalance: 0,
      assetBalances: [],
      txidsNewestFirst: [],
      blockHeight: 0,
      lastSyncedAt: new Date().toISOString(),
      error: err instanceof Error ? err.message : "Unable to sync right now",
    };
  }
}

export async function hydrateWalletTransactions(
  snapshot: WalletAddressSnapshot,
  config: SealNetAppConfig,
  previousState?: WalletExplorerState | null,
  onProgress?: (progress: TxHydrationProgress) => void
): Promise<WalletExplorerState> {
  if (!snapshot.explorerReachable) {
    return {
      address: snapshot.address,
      balanceSlnt: 0,
      receivedSlnt: 0,
      sentSlnt: 0,
      sealgoldBalance: 0,
      assetBalances: [],
      utxos: [],
      transactions: [],
      txCount: 0,
      blockHeight: snapshot.blockHeight,
      explorerReachable: false,
      lastSyncedAt: snapshot.lastSyncedAt,
      error: snapshot.error ?? "Explorer unavailable",
    };
  }

  const effectiveTip =
    snapshot.blockHeight > 0
      ? snapshot.blockHeight
      : previousState?.address === snapshot.address
        ? previousState.blockHeight
        : 0;

  const persistedPrevTxs = readPersistedWalletTransactions(snapshot.address);
  const inMemoryPrevTxs =
    previousState?.address === snapshot.address
      ? previousState.transactions
      : [];
  const prevByTxid = new Map<string, WalletTxHistoryItem>();
  for (const item of persistedPrevTxs) {
    if (item?.txid) prevByTxid.set(item.txid, item);
  }
  for (const item of inMemoryPrevTxs) {
    if (item?.txid) prevByTxid.set(item.txid, item);
  }
  const prevTxs = Array.from(prevByTxid.values());

  const snapshotTxidSet = new Set(snapshot.txidsNewestFirst);
  const resolvedTxMap = new Map<string, CachedTxEntry>();
  const uncachedTxIds: string[] = [];
  for (const txid of snapshot.txidsNewestFirst) {
    const cached = confirmedTxCache.get(txid);
    if (cached) {
      resolvedTxMap.set(txid, cached);
    } else {
      uncachedTxIds.push(txid);
    }
  }

  // Also hydrate up to 10 persisted pending/unanchored txs that fell outside the explorer window
  const extraPendingIds: string[] = [];
  for (const prevRow of prevTxs) {
    if (extraPendingIds.length >= 10) break;
    if (!prevRow?.txid || snapshotTxidSet.has(prevRow.txid)) continue;
    const needsLookup =
      !prevRow.height || (prevRow.confirmations ?? 0) === 0;
    if (!needsLookup) continue;
    const cached = confirmedTxCache.get(prevRow.txid);
    if (cached) {
      resolvedTxMap.set(prevRow.txid, cached);
    } else {
      extraPendingIds.push(prevRow.txid);
    }
  }

  const uncachedToFetch = [
    ...extraPendingIds,
    ...uncachedTxIds.slice(
      0,
      Math.max(10, MAX_UNCACHED_TXS_PER_CYCLE - extraPendingIds.length)
    ),
  ];
  const totalTxs = Math.min(
    snapshot.txidsNewestFirst.length + extraPendingIds.length,
    resolvedTxMap.size + uncachedToFetch.length
  );
  let completedTxs = resolvedTxMap.size;
  if (totalTxs > 0) {
    onProgress?.({ completed: completedTxs, total: totalTxs });
  }

  const fetchTxBatchPass = async (
    idsToFetch: string[],
    advanceProgress: boolean
  ): Promise<string[]> => {
    const failedIds: string[] = [];
    for (let start = 0; start < idsToFetch.length; start += TX_BATCH_SIZE) {
      if (start > 0) {
        await waitMs(TX_BATCH_SPACING_MS);
      }
      const batch = idsToFetch.slice(start, start + TX_BATCH_SIZE);
      const batchResults = await Promise.all(
        batch.map(async (txid) => {
          const txUrl = buildUrl(
            config.endpoints.explorerBaseUrl,
            "/api/search/{txid}",
            { txid }
          );
          try {
            const r = await smartHttp(txUrl).catch(() => null);
            if (!r?.ok) return null;
            const payload = JSON.parse(r.body) as SearchTxPayload;
            return payload.data ?? null;
          } catch {
            return null;
          } finally {
            if (advanceProgress && totalTxs > 0) {
              completedTxs = Math.min(totalTxs, completedTxs + 1);
              onProgress?.({ completed: completedTxs, total: totalTxs });
            }
          }
        })
      );

      for (let j = 0; j < batch.length; j++) {
        const txid = batch[j];
        const detail = batchResults[j];
        if (!detail) {
          failedIds.push(txid);
          continue;
        }
        const baseConfirmations = Math.max(0, Number(detail.confirmations ?? 0) || 0);
        const entry: CachedTxEntry = {
          detail,
          fetchedAtTip: effectiveTip,
          baseConfirmations,
        };
        resolvedTxMap.set(txid, entry);

        const hasHeightAnchor =
          (Number(detail.blockheight ?? detail.height ?? 0) || 0) > 0 ||
          effectiveTip > 0;
        if (baseConfirmations >= 1 && (hasHeightAnchor || baseConfirmations >= 100)) {
          if (confirmedTxCache.size >= MAX_CACHED_TXS) {
            const oldestKey = confirmedTxCache.keys().next().value;
            if (oldestKey) confirmedTxCache.delete(oldestKey);
          }
          confirmedTxCache.set(txid, entry);
        }
      }
    }
    return failedIds;
  };

  const failedFirstPass = await fetchTxBatchPass(uncachedToFetch, true);
  if (failedFirstPass.length > 0 && failedFirstPass.length <= 12) {
    await waitMs(350);
    await fetchTxBatchPass(failedFirstPass, false);
  }

  const hydrated = buildWalletExplorerStateFromTxs({
    address: snapshot.address,
    balanceSlnt: snapshot.balanceSlnt,
    receivedSlnt: snapshot.receivedSlnt,
    sentSlnt: snapshot.sentSlnt,
    sealgoldBalance: snapshot.sealgoldBalance,
    assetBalances: snapshot.assetBalances,
    blockHeight: effectiveTip,
    txCount: snapshot.txidsNewestFirst.length,
    txidsNewestFirst: snapshot.txidsNewestFirst,
    resolvedTxMap,
    previousTransactions: prevTxs,
    directUtxos: snapshot.directUtxos,
    utxoEndpointAvailable: snapshot.utxoEndpointAvailable,
  });

  if (hydrated.transactions.length > 0) {
    writePersistedWalletTransactions(snapshot.address, hydrated.transactions);
  }

  if (snapshot.txidsNewestFirst.length > 0 && hydrated.transactions.length === 0) {
    return {
      ...hydrated,
      error: "Could not load recent transaction details — Retry",
    };
  }

  return hydrated;
}

export async function fetchWalletExplorerState(
  address: string,
  config: SealNetAppConfig,
  shared?: SharedNetworkSnapshots,
  previousState?: WalletExplorerState | null,
  onProgress?: (progress: TxHydrationProgress) => void
): Promise<WalletExplorerState> {
  const snapshot = await fetchWalletAddressSnapshot(address, config, shared);
  return hydrateWalletTransactions(snapshot, config, previousState, onProgress);
}

export async function broadcastSignedTransaction(
  rawHex: string,
  config: SealNetAppConfig
): Promise<{ txid: string }> {
  const url = buildUrl(
    config.endpoints.explorerBaseUrl,
    config.endpoints.txBroadcastPath,
    {}
  );

  const res = await smartHttp(url, {
    method: "POST",
    body: JSON.stringify({ hex: rawHex }),
  });

  if (!res.ok) {
    let msg = `Broadcast failed (HTTP ${res.status})`;
    let parsedJsonError: string | null = null;
    try {
      const parsed = JSON.parse(res.body) as { error?: string; message?: string };
      if (parsed.error || parsed.message) {
        parsedJsonError = String(parsed.error || parsed.message);
      }
    } catch {
      // Non-JSON response
    }

    if (parsedJsonError) {
      msg = parsedJsonError;
    } else {
      const trimmedBody = (res.body || "").trim();
      const looksLikeHtml =
        trimmedBody.startsWith("<") ||
        /<(?:!doctype|html|head|body|title|h1|pre)\b/i.test(trimmedBody);

      if (looksLikeHtml || !trimmedBody) {
        if (res.status === 404) {
          msg =
            "Transaction broadcast endpoint is unavailable on the explorer (HTTP 404). Please try again shortly.";
        } else if (res.status === 429) {
          msg =
            "Too many broadcast requests. Please wait a minute and try again.";
        } else if (res.status >= 500) {
          msg = `Explorer server returned HTTP ${res.status} while broadcasting. Please try again shortly.`;
        }
      } else {
        msg = trimmedBody.replace(/\s+/g, " ").slice(0, 180);
      }
    }
    throw new Error(msg);
  }

  try {
    const parsed = JSON.parse(res.body) as {
      txid?: string;
      result?: string;
      data?: { txid?: string };
    };
    const txid = parsed.txid || parsed.result || parsed.data?.txid;
    if (txid) return { txid };
  } catch {
    const trimmed = res.body.trim();
    if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
      return { txid: trimmed };
    }
  }

  throw new Error("Transaction broadcast did not return a confirmation ID.");
}

export async function openExternalUrl(url: string): Promise<void> {
  if (!/^https?:\/\//i.test(url)) return;
  if (isTauri()) {
    try {
      await invoke("open_external_url", { url });
      return;
    } catch {
      // Fall back to window.open if invoke fails
    }
  }
  if (typeof window !== "undefined") {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

export async function fetchPoolTrackerState(
  walletAddress: string,
  localHashrateMh: number,
  config: SealNetAppConfig,
  shared?: SharedNetworkSnapshots
): Promise<PoolTrackerState> {
  const statsUrl = buildUrl(
    config.endpoints.poolBaseUrl,
    config.endpoints.poolStatsPath,
    {}
  );
  const minerUrl = walletAddress
    ? buildUrl(config.endpoints.poolBaseUrl, config.endpoints.poolMinerPath, {
        address: walletAddress,
      })
    : null;

  try {
    const [statsRes, minerRes] = await Promise.all([
      shared
        ? Promise.resolve(shared.poolStatsRes)
        : smartHttp(statsUrl).catch(() => null),
      minerUrl ? smartHttp(minerUrl).catch(() => null) : Promise.resolve(null),
    ]);

    let poolHashrateMh = 0;
    let networkHashrateMh = 0;
    let networkDifficulty = 0;
    let blockRewardSlnt = 5;
    let blockHeight = 0;
    let activeMiners = 0;
    let activeWorkers = 0;
    let poolReachable = false;
    let minerReachable = false;
    let payoutThresholdSlnt = config.miner.payoutThresholdSlnt ?? 5;

    if (statsRes?.ok) {
      try {
        const s = JSON.parse(statsRes.body) as Record<string, unknown>;
        poolReachable = true;
        const rawPoolHash = Number(
          s.poolHashrate ?? s.hashrate ?? s.pool_hashrate_mh ?? 0
        );
        const rawNetHash = Number(s.networkHashrate ?? 0);
        poolHashrateMh =
          rawPoolHash > 10_000 ? rawPoolHash / 1_000_000 : rawPoolHash;
        networkHashrateMh =
          rawNetHash > 10_000 ? rawNetHash / 1_000_000 : rawNetHash;
        networkDifficulty = Number(s.difficulty ?? s.networkDifficulty ?? 0);
        blockRewardSlnt = Number(s.blockReward ?? 5) || 5;
        blockHeight = Number(s.height ?? 0) || 0;
        activeMiners = Number(s.miners ?? 0) || 0;
        activeWorkers = Number(s.workers ?? 0) || 0;
        const rawThreshold = Number(
          s.payoutThreshold ?? s.minPayout ?? s.payout_threshold ?? 0
        );
        if (Number.isFinite(rawThreshold) && rawThreshold > 0) {
          payoutThresholdSlnt = rawThreshold;
        }
      } catch {
        // Ignore malformed stats JSON
      }
    }

    let unpaidBalanceSlnt = 0;
    let confirmedPayoutsSlnt = 0;
    let minerHashrateMh = 0;
    let workersOnline = 0;
    let apiDailySlnt = 0;

    if (minerRes?.ok) {
      try {
        const m = JSON.parse(minerRes.body) as Record<string, unknown>;
        poolReachable = true;
        minerReachable = true;
        unpaidBalanceSlnt = Number(
          m.unpaid ?? m.balance ?? m.unpaidBalance ?? m.pending ?? 0
        );
        confirmedPayoutsSlnt = Number(
          m.paid ?? m.totalPaid ?? m.confirmedPayouts ?? m.payouts ?? 0
        );
        const rawMinerThreshold = Number(
          m.payoutThreshold ?? m.minPayout ?? m.threshold ?? 0
        );
        if (Number.isFinite(rawMinerThreshold) && rawMinerThreshold > 0) {
          payoutThresholdSlnt = rawMinerThreshold;
        }
        const rawMinerHash = Number(
          m.hashrate ?? m.hashrateMh ?? m.currentHashrate ?? 0
        );
        minerHashrateMh =
          rawMinerHash > 10_000 ? rawMinerHash / 1_000_000 : rawMinerHash;
        workersOnline = Number(m.workersOnline ?? m.workers ?? 0);
        apiDailySlnt = Number(m.estimatedDailySlnt ?? m.dailyEarnings ?? 0);
      } catch {
        // Ignore malformed miner JSON
      }
    } else if (poolReachable && minerRes?.status === 404) {
      // Address has not submitted pool shares yet — valid empty miner state while pool is online
      minerReachable = true;
    }

    if (networkHashrateMh <= 0 && networkDifficulty > 0) {
      networkHashrateMh = deriveKawpowNetHashMh(networkDifficulty);
    }

    const effectiveHashMh =
      localHashrateMh > 0 ? localHashrateMh : minerHashrateMh;
    let estimatedDailySlnt = apiDailySlnt;
    if (estimatedDailySlnt <= 0 && effectiveHashMh > 0 && networkHashrateMh > 0) {
      const blocksPerDay = 1440;
      estimatedDailySlnt =
        (effectiveHashMh / networkHashrateMh) * blocksPerDay * blockRewardSlnt;
    }

    return {
      poolReachable,
      minerReachable,
      estimatedDailySlnt: Number.isFinite(estimatedDailySlnt)
        ? estimatedDailySlnt
        : 0,
      unpaidBalanceSlnt: Number.isFinite(unpaidBalanceSlnt)
        ? unpaidBalanceSlnt
        : 0,
      payoutThresholdSlnt,
      confirmedPayoutsSlnt: Number.isFinite(confirmedPayoutsSlnt)
        ? confirmedPayoutsSlnt
        : 0,
      poolHashrateMh: Number.isFinite(poolHashrateMh) ? poolHashrateMh : 0,
      networkHashrateMh: Number.isFinite(networkHashrateMh)
        ? networkHashrateMh
        : 0,
      minerHashrateMh: Number.isFinite(minerHashrateMh) ? minerHashrateMh : 0,
      activeMiners,
      activeWorkers,
      workersOnline,
      blockHeight,
      networkDifficulty,
      blockRewardSlnt,
      lastUpdatedAt: new Date().toISOString(),
    };
  } catch (err) {
    return {
      poolReachable: false,
      minerReachable: false,
      estimatedDailySlnt: 0,
      unpaidBalanceSlnt: 0,
      payoutThresholdSlnt: config.miner.payoutThresholdSlnt ?? 5,
      confirmedPayoutsSlnt: 0,
      poolHashrateMh: 0,
      networkHashrateMh: 0,
      minerHashrateMh: 0,
      activeMiners: 0,
      activeWorkers: 0,
      workersOnline: 0,
      blockHeight: 0,
      networkDifficulty: 0,
      blockRewardSlnt: 5,
      lastUpdatedAt: new Date().toISOString(),
      error: err instanceof Error ? err.message : "Pool stats unavailable",
    };
  }
}
