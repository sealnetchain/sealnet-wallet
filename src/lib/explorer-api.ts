import { invoke, isTauri } from "@tauri-apps/api/core";
import type { SealNetAppConfig } from "./config";
import { SATOSHIS_PER_COIN } from "./sealnet-network";
import type { ExplorerUtxo } from "./tx-builder";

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

export interface LiveNetworkOverview {
  isLive: boolean;
  blockHeight: number;
  difficulty: number;
  networkHashrateMh: number;
  poolHashrateMh: number;
  activeMiners: number;
  activeWorkers: number;
  blockRewardSlnt: number;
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

export interface SharedNetworkSnapshots {
  overviewRes: HttpResponseOutput | null;
  explorerStatsRes: HttpResponseOutput | null;
  poolStatsRes: HttpResponseOutput | null;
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

  const [overviewRes, explorerStatsRes, poolStatsRes] = await Promise.all([
    smartHttp(overviewUrl).catch(() => null),
    smartHttp(explorerStatsUrl).catch(() => null),
    smartHttp(statsUrl).catch(() => null),
  ]);

  return { overviewRes, explorerStatsRes, poolStatsRes };
}

export async function fetchLiveNetworkOverview(
  config: SealNetAppConfig,
  shared?: SharedNetworkSnapshots
): Promise<LiveNetworkOverview> {
  let overviewRes = shared?.overviewRes ?? null;
  let explorerStatsRes = shared?.explorerStatsRes ?? null;
  let statsRes = shared?.poolStatsRes ?? null;

  if (!shared) {
    const snapshots = await fetchSharedNetworkSnapshots(config);
    overviewRes = snapshots.overviewRes;
    explorerStatsRes = snapshots.explorerStatsRes;
    statsRes = snapshots.poolStatsRes;
  }

  let blockHeight = 0;
  let difficulty = 0;
  let networkHashrateMh = 0;
  let poolHashrateMh = 0;
  let activeMiners = 0;
  let activeWorkers = 0;
  let isLive = false;

  if (overviewRes?.ok) {
    try {
      const ov = JSON.parse(overviewRes.body) as Record<string, unknown>;
      blockHeight = Number(ov.height ?? ov.blocks ?? 0) || 0;
      difficulty = Number(ov.difficulty ?? 0) || 0;
      isLive = blockHeight > 0 || difficulty > 0;
    } catch {
      // Ignore parse error
    }
  }

  if (explorerStatsRes?.ok) {
    try {
      const es = JSON.parse(explorerStatsRes.body) as Record<string, unknown>;
      if (!blockHeight) blockHeight = Number(es.height ?? es.blocks ?? 0) || 0;
      if (!difficulty) difficulty = Number(es.difficulty ?? 0) || 0;
      const rawExpNet = Number(es.networkHashrate ?? es.networkhashps ?? 0);
      if (rawExpNet > 0) {
        networkHashrateMh =
          rawExpNet > 10_000 ? rawExpNet / 1_000_000 : rawExpNet;
      }
      if (blockHeight > 0 || difficulty > 0 || networkHashrateMh > 0) {
        isLive = true;
      }
    } catch {
      // Ignore parse error
    }
  }

  if (statsRes?.ok) {
    try {
      const st = JSON.parse(statsRes.body) as Record<string, unknown>;
      isLive = true;
      if (!blockHeight) blockHeight = Number(st.height ?? 0) || 0;
      if (!difficulty) difficulty = Number(st.difficulty ?? 0) || 0;
      const rawNet = Number(st.networkHashrate ?? 0);
      const rawPool = Number(st.poolHashrate ?? st.hashrate ?? 0);
      if (networkHashrateMh <= 0 && rawNet > 0) {
        networkHashrateMh = rawNet > 10_000 ? rawNet / 1_000_000 : rawNet;
      }
      poolHashrateMh = rawPool > 10_000 ? rawPool / 1_000_000 : rawPool;
      activeMiners = Number(st.miners ?? 0) || 0;
      activeWorkers = Number(st.workers ?? 0) || 0;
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
    blockRewardSlnt: 5,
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

const MAX_CACHED_TXS = 2000;
const TX_BATCH_SIZE = 10;
const MAX_DISPLAY_TRANSACTIONS = 25;
const confirmedTxCache = new Map<string, CachedTxEntry>();

function computeEffectiveConfirmations(
  entry: CachedTxEntry,
  currentBlockHeight: number
): number {
  const txHeightField =
    Number(entry.detail.blockheight ?? entry.detail.height ?? 0) || 0;
  if (txHeightField > 0 && currentBlockHeight > 0) {
    return Math.max(0, currentBlockHeight - txHeightField + 1);
  }
  if (currentBlockHeight > 0 && entry.fetchedAtTip > 0) {
    return Math.max(
      0,
      entry.baseConfirmations + Math.max(0, currentBlockHeight - entry.fetchedAtTip)
    );
  }
  return entry.baseConfirmations;
}

export async function fetchWalletExplorerState(
  address: string,
  config: SealNetAppConfig,
  shared?: SharedNetworkSnapshots
): Promise<WalletExplorerState> {
  const searchUrl = buildUrl(
    config.endpoints.explorerBaseUrl,
    "/api/search/{address}",
    { address }
  );
  const overviewUrl = buildUrl(
    config.endpoints.explorerBaseUrl,
    "/api/overview",
    {}
  );

  try {
    const [searchRes, overviewRes] = await Promise.all([
      smartHttp(searchUrl).catch(() => null),
      shared
        ? Promise.resolve(shared.overviewRes)
        : smartHttp(overviewUrl).catch(() => null),
    ]);

    let blockHeight = 0;
    if (overviewRes?.ok) {
      try {
        const ov = JSON.parse(overviewRes.body) as Record<string, unknown>;
        blockHeight = Number(ov.height ?? ov.blocks ?? 0) || 0;
      } catch {
        // Ignore
      }
    }

    // Query live explorer /api/search/:address directly (avoids 404 on /api/v1/address/:address)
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

      const txids = Array.isArray(addrData?.txids) ? addrData.txids : [];
      // Scan ALL unique transactions (newest first) for complete UTXO discovery,
      // using an in-memory confirmed-tx cache to keep 15s polling fast.
      const seenTxIds = new Set<string>();
      const allTxIdsNewestFirst: string[] = [];
      for (let idx = txids.length - 1; idx >= 0; idx--) {
        const id = txids[idx];
        if (typeof id === "string" && id && !seenTxIds.has(id)) {
          seenTxIds.add(id);
          allTxIdsNewestFirst.push(id);
        }
      }

      const resolvedTxMap = new Map<string, CachedTxEntry>();
      const uncachedTxIds: string[] = [];
      for (const txid of allTxIdsNewestFirst) {
        const cached = confirmedTxCache.get(txid);
        if (cached) {
          resolvedTxMap.set(txid, cached);
        } else {
          uncachedTxIds.push(txid);
        }
      }

      for (let start = 0; start < uncachedTxIds.length; start += TX_BATCH_SIZE) {
        const batch = uncachedTxIds.slice(start, start + TX_BATCH_SIZE);
        const batchResults = await Promise.all(
          batch.map(async (txid) => {
            const txUrl = buildUrl(
              config.endpoints.explorerBaseUrl,
              "/api/search/{txid}",
              { txid }
            );
            const r = await smartHttp(txUrl).catch(() => null);
            if (!r?.ok) return null;
            try {
              const payload = JSON.parse(r.body) as SearchTxPayload;
              return payload.data ?? null;
            } catch {
              return null;
            }
          })
        );

        for (let j = 0; j < batch.length; j++) {
          const txid = batch[j];
          const detail = batchResults[j];
          if (!detail) continue;
          const baseConfirmations = Math.max(0, Number(detail.confirmations ?? 0) || 0);
          const entry: CachedTxEntry = {
            detail,
            fetchedAtTip: blockHeight,
            baseConfirmations,
          };
          resolvedTxMap.set(txid, entry);

          const hasHeightAnchor =
            (Number(detail.blockheight ?? detail.height ?? 0) || 0) > 0 ||
            blockHeight > 0;
          if (baseConfirmations >= 6 && (hasHeightAnchor || baseConfirmations >= 100)) {
            if (confirmedTxCache.size >= MAX_CACHED_TXS) {
              const oldestKey = confirmedTxCache.keys().next().value;
              if (oldestKey) confirmedTxCache.delete(oldestKey);
            }
            confirmedTxCache.set(txid, entry);
          }
        }
      }

      // First pass across all txs: collect spent outpoints & owned outputs for vin asset delta attribution
      const spentKeys = new Set<string>();
      const ownedOutputsByKey = new Map<
        string,
        { assetName?: string; assetAmount?: number }
      >();

      for (const txid of allTxIdsNewestFirst) {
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
      const transactions: WalletTxHistoryItem[] = [];

      for (const txid of allTxIdsNewestFirst) {
        const entry = resolvedTxMap.get(txid);
        if (!entry) {
          if (transactions.length < MAX_DISPLAY_TRANSACTIONS) {
            transactions.push({ txid, kind: "Transaction" });
          }
          continue;
        }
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
            candidateUtxos.push({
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

        if (transactions.length < MAX_DISPLAY_TRANSACTIONS) {
          const slntDelta = Number((outSlnt - inSlnt).toFixed(8));
          const primaryAssetDelta = assetDeltas[0]?.delta;
          const kind = isCoinbase
            ? "Mining Reward"
            : primaryAssetDelta !== undefined && primaryAssetDelta > 0 && slntDelta <= 0
              ? "Received"
              : slntDelta >= 0 && (primaryAssetDelta === undefined || primaryAssetDelta >= 0)
                ? "Received"
                : "Sent";

          transactions.push({
            txid,
            height: utxoHeight || undefined,
            time: detail.time ?? detail.blocktime ?? 0,
            confirmations: effectiveConfirmations,
            slntDelta,
            assetDeltas: assetDeltas.length > 0 ? assetDeltas : undefined,
            kind,
          });
        }
      }

      const utxos = candidateUtxos.filter(
        (u) => !spentKeys.has(`${u.txid}:${u.outputIndex}`)
      );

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
        sealgoldBalance: Number(sealgoldEntry?.balance ?? 0),
        immatureCoinbaseSlnt: immatureCoinbaseSlnt > 0 ? immatureCoinbaseSlnt : 0,
        assetBalances,
        utxos,
        transactions,
        txCount: txids.length,
        blockHeight,
        explorerReachable: true,
        lastSyncedAt: new Date().toISOString(),
      };
    }

    // Only treat as reachable if an address endpoint actually succeeded;
    // otherwise signal failure so caller preserves last-known-good balances.
    return {
      address,
      balanceSlnt: 0,
      receivedSlnt: 0,
      sentSlnt: 0,
      sealgoldBalance: 0,
      assetBalances: [],
      utxos: [],
      transactions: [],
      txCount: 0,
      blockHeight,
      explorerReachable: false,
      lastSyncedAt: new Date().toISOString(),
      error: "Address endpoint temporarily unavailable",
    };
  } catch (err) {
    return {
      address,
      balanceSlnt: 0,
      receivedSlnt: 0,
      sentSlnt: 0,
      sealgoldBalance: 0,
      assetBalances: [],
      utxos: [],
      transactions: [],
      txCount: 0,
      blockHeight: 0,
      explorerReachable: false,
      lastSyncedAt: new Date().toISOString(),
      error: err instanceof Error ? err.message : "Unable to sync right now",
    };
  }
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
    body: JSON.stringify({ rawtx: rawHex, hex: rawHex }),
  });

  if (!res.ok) {
    let msg = `Broadcast failed (HTTP ${res.status})`;
    try {
      const parsed = JSON.parse(res.body) as { error?: string; message?: string };
      msg = parsed.error || parsed.message || msg;
    } catch {
      if (res.body) msg = res.body.slice(0, 180);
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
