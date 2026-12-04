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
  const res = await fetch(targetUrl, {
    method,
    cache: "no-store",
    headers:
      method === "POST" ? { "Content-Type": "application/json" } : undefined,
    body: options?.body,
  });
  const body = await res.text();
  return { status: res.status, ok: res.ok, body };
}

function deriveKawpowNetHashMh(difficulty: number, blockTimeSec = 60): number {
  if (!Number.isFinite(difficulty) || difficulty <= 0) return 0;
  return (difficulty * 4294967296) / blockTimeSec / 1_000_000;
}

export async function fetchLiveNetworkOverview(
  config: SealNetAppConfig
): Promise<LiveNetworkOverview> {
  const overviewUrl = buildUrl(
    config.endpoints.explorerBaseUrl,
    "/api/overview",
    {}
  );
  const statsUrl = buildUrl(
    config.endpoints.poolBaseUrl,
    config.endpoints.poolStatsPath,
    {}
  );

  const [overviewRes, statsRes] = await Promise.all([
    smartHttp(overviewUrl).catch(() => null),
    smartHttp(statsUrl).catch(() => null),
  ]);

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

  if (statsRes?.ok) {
    try {
      const st = JSON.parse(statsRes.body) as Record<string, unknown>;
      isLive = true;
      if (!blockHeight) blockHeight = Number(st.height ?? 0) || 0;
      if (!difficulty) difficulty = Number(st.difficulty ?? 0) || 0;
      const rawNet = Number(st.networkHashrate ?? 0);
      const rawPool = Number(st.poolHashrate ?? st.hashrate ?? 0);
      networkHashrateMh = rawNet > 10_000 ? rawNet / 1_000_000 : rawNet;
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

interface SearchTxPayload {
  type?: string;
  data?: {
    txid?: string;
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
  };
}

export async function fetchWalletExplorerState(
  address: string,
  config: SealNetAppConfig
): Promise<WalletExplorerState> {
  const v1Url = buildUrl(
    config.endpoints.explorerBaseUrl,
    config.endpoints.addressInfoPath,
    { address }
  );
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
    const [v1Res, overviewRes] = await Promise.all([
      smartHttp(v1Url).catch(() => null),
      smartHttp(overviewUrl).catch(() => null),
    ]);

    let blockHeight = 0;
    let explorerReachable = Boolean(overviewRes?.ok);
    if (overviewRes?.ok) {
      try {
        const ov = JSON.parse(overviewRes.body) as Record<string, unknown>;
        blockHeight = Number(ov.height ?? ov.blocks ?? 0) || 0;
      } catch {
        // Ignore
      }
    }

    // Path A: Full /api/v1/address/:address endpoint
    if (v1Res?.ok) {
      explorerReachable = true;
      const data = JSON.parse(v1Res.body) as {
        balance_slnt?: number;
        received_slnt?: number;
        sent_slnt?: number;
        asset_balances?: AssetBalanceItem[];
        utxos?: ExplorerUtxo[];
        transactions?: WalletTxHistoryItem[];
        tx_count?: number;
      };
      const assetBalances = Array.isArray(data.asset_balances)
        ? data.asset_balances
        : [];
      const sealgoldEntry = assetBalances.find(
        (a) =>
          a.name.toUpperCase() === config.network.secondaryAsset.toUpperCase()
      );
      return {
        address,
        balanceSlnt: Number(data.balance_slnt ?? 0),
        receivedSlnt: Number(data.received_slnt ?? 0),
        sentSlnt: Number(data.sent_slnt ?? 0),
        sealgoldBalance: Number(sealgoldEntry?.balance ?? 0),
        assetBalances,
        utxos: Array.isArray(data.utxos) ? data.utxos : [],
        transactions: Array.isArray(data.transactions) ? data.transactions : [],
        txCount: Number(data.tx_count ?? 0),
        blockHeight,
        explorerReachable: true,
        lastSyncedAt: new Date().toISOString(),
      };
    }

    // Path B: Live explorer /api/search/:address endpoint
    const searchRes = await smartHttp(searchUrl).catch(() => null);
    if (searchRes?.ok) {
      explorerReachable = true;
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
      const recentTxIds = [...txids].reverse().slice(0, 8);

      const txDetails = await Promise.all(
        recentTxIds.map(async (txid) => {
          const txUrl = buildUrl(
            config.endpoints.explorerBaseUrl,
            "/api/search/{txid}",
            { txid }
          );
          const r = await smartHttp(txUrl).catch(() => null);
          if (!r?.ok) return null;
          try {
            return JSON.parse(r.body) as SearchTxPayload;
          } catch {
            return null;
          }
        })
      );

      const spentKeys = new Set<string>();
      const candidateUtxos: ExplorerUtxo[] = [];
      const transactions: WalletTxHistoryItem[] = [];

      for (let i = 0; i < recentTxIds.length; i++) {
        const txid = recentTxIds[i];
        const detail = txDetails[i]?.data;
        if (!detail) {
          transactions.push({ txid, kind: "Transaction" });
          continue;
        }

        let inSlnt = 0;
        let outSlnt = 0;
        const isCoinbase = Boolean(detail.vin?.[0]?.coinbase);

        for (const vin of detail.vin ?? []) {
          if (vin.txid !== undefined && vin.vout !== undefined) {
            spentKeys.add(`${vin.txid}:${vin.vout}`);
          }
          if (vin.address === address) {
            inSlnt +=
              vin.value ??
              (vin.valueSat ? vin.valueSat / SATOSHIS_PER_COIN : 0);
          }
        }

        for (const vout of detail.vout ?? []) {
          const addrs = vout.scriptPubKey?.addresses ?? [];
          if (addrs.includes(address)) {
            const val = Number(vout.value ?? 0);
            outSlnt += val;
            candidateUtxos.push({
              address,
              txid,
              outputIndex: Number(vout.n ?? 0),
              script: vout.scriptPubKey?.hex ?? "",
              satoshis: Math.round(val * SATOSHIS_PER_COIN),
              height: blockHeight,
              assetName: vout.scriptPubKey?.asset?.name,
              amount: vout.scriptPubKey?.asset?.amount,
            });
          }
        }

        const slntDelta = Number((outSlnt - inSlnt).toFixed(8));
        transactions.push({
          txid,
          time: detail.time ?? detail.blocktime ?? 0,
          confirmations: detail.confirmations ?? 0,
          slntDelta,
          kind: isCoinbase
            ? "Mining Reward"
            : slntDelta >= 0
              ? "Received"
              : "Sent",
        });
      }

      const utxos = candidateUtxos.filter(
        (u) => !spentKeys.has(`${u.txid}:${u.outputIndex}`)
      );

      return {
        address,
        balanceSlnt,
        receivedSlnt,
        sentSlnt,
        sealgoldBalance: Number(sealgoldEntry?.balance ?? 0),
        assetBalances,
        utxos,
        transactions,
        txCount: txids.length,
        blockHeight,
        explorerReachable: true,
        lastSyncedAt: new Date().toISOString(),
      };
    }

    // If overview succeeded and address returned 404 (brand-new unused address), it's still online!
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
      explorerReachable,
      lastSyncedAt: new Date().toISOString(),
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
  config: SealNetAppConfig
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
      smartHttp(statsUrl).catch(() => null),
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

    if (statsRes?.ok) {
      poolReachable = true;
      const s = JSON.parse(statsRes.body) as Record<string, unknown>;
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
    }

    let unpaidBalanceSlnt = 0;
    let confirmedPayoutsSlnt = 0;
    let payoutThresholdSlnt = config.miner.payoutThresholdSlnt ?? 5;
    let minerHashrateMh = 0;
    let workersOnline = 0;
    let apiDailySlnt = 0;

    if (statsRes?.ok) {
      try {
        const s = JSON.parse(statsRes.body) as Record<string, unknown>;
        const rawThreshold = Number(
          s.payoutThreshold ?? s.minPayout ?? s.payout_threshold ?? 0
        );
        if (Number.isFinite(rawThreshold) && rawThreshold > 0) {
          payoutThresholdSlnt = rawThreshold;
        }
      } catch {
        // Ignore threshold parse failure
      }
    }

    if (minerRes?.ok) {
      poolReachable = true;
      const m = JSON.parse(minerRes.body) as Record<string, unknown>;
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
    }

    if (networkHashrateMh <= 0 && networkDifficulty > 0) {
      networkHashrateMh = deriveKawpowNetHashMh(networkDifficulty);
    }

    const effectiveHashMh =
      minerHashrateMh > 0 ? minerHashrateMh : localHashrateMh;
    let estimatedDailySlnt = apiDailySlnt;
    if (estimatedDailySlnt <= 0 && effectiveHashMh > 0) {
      const blocksPerDay = 1440;
      if (networkHashrateMh > 0) {
        estimatedDailySlnt =
          (effectiveHashMh / (networkHashrateMh + effectiveHashMh)) *
          blocksPerDay *
          blockRewardSlnt;
      } else if (poolHashrateMh > 0) {
        estimatedDailySlnt =
          (effectiveHashMh / (poolHashrateMh + effectiveHashMh)) *
          blocksPerDay *
          blockRewardSlnt;
      }
    }

    return {
      poolReachable,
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
