import * as bitcoin from "bitcoinjs-lib";
import * as ecc from "@bitcoinerlab/secp256k1";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_CONFIG, migrateStratumUrl } from "../config";
import {
  findSavedAddressLabel,
  readSavedAddresses,
  removeSavedAddress,
  upsertSavedAddress,
  writeSavedAddresses,
} from "../address-book";
import {
  BACKUP_FORMAT_ID,
  BACKUP_NETWORK_ID,
  BACKUP_SCHEMA_VERSION,
  buildEncryptedBackupPayload,
  decryptWalletSecret,
  encryptWalletSecret,
  exportEncryptedBackupToFile,
  parseEncryptedBackupDocument,
  restoreFromEncryptedBackupJson,
} from "../crypto-vault";
import {
  broadcastSignedTransaction,
  clearConfirmedTxCache,
  clearPersistedWalletTransactions,
  fetchLiveNetworkOverview,
  fetchWalletExplorerState,
  filterWalletTransactions,
  formatDynamicHashrateFromMh,
  getTxSettlementStatus,
  mergeWalletExplorerState,
  readPersistedWalletTransactions,
  retainTransactionsWithSent,
  type WalletExplorerState,
  type WalletTxHistoryItem,
} from "../explorer-api";
import {
  buildMinerLaunchCommand,
  filterDiscreteGpus,
  selectOptimalMinerBackend,
  translateFriendlyMinerError,
  type GpuDevice,
} from "../miner-bridge";
import { isWithinMiningSchedule } from "../schedule";
import {
  ECPair,
  SEALNET_NETWORK,
  deriveWalletFromMnemonic,
  deriveWalletFromWif,
  diagnoseMnemonicPhrase,
  generateMnemonic12,
  isValidSealNetAddress,
  validateMnemonicPhrase,
} from "../sealnet-network";
import {
  MAX_SLNT_INPUTS_PER_TX,
  buildAndSignAssetTransaction,
  buildAndSignSlntTransaction,
  estimateAssetOutputBytes,
  estimateMaxSendableSlnt,
  estimateTxSize,
  inspectSlntSpendableSummary,
  isAssetScriptHex,
} from "../tx-builder";

describe("SealNet Desktop Wallet & Cryptography", () => {
  it("generates a 12-word BIP39 mnemonic and derives an S-address", () => {
    const phrase = generateMnemonic12();
    expect(phrase.split(" ")).toHaveLength(12);
    expect(validateMnemonicPhrase(phrase)).toBe(true);

    const wallet = deriveWalletFromMnemonic(phrase);
    expect(wallet.address.startsWith("S")).toBe(true);
    expect(isValidSealNetAddress(wallet.address)).toBe(true);

    const viaWif = deriveWalletFromWif(wallet.wif);
    expect(viaWif.address).toBe(wallet.address);
    expect(viaWif.publicKeyHex).toBe(wallet.publicKeyHex);
  });

  it("validates SealNet mainnet P2PKH and P2SH addresses and rejects invalid versions/checksums", () => {
    expect(isValidSealNetAddress("SX1rduv66snXwvwqeeaRBMcWRdwCZLYW1V")).toBe(
      true
    );
    // Construct deterministic P2SH address with scriptHash = 122
    const p2shAddr = bitcoin.address.toBase58Check(
      Buffer.alloc(20, 0x2a),
      SEALNET_NETWORK.scriptHash
    );
    expect(isValidSealNetAddress(p2shAddr)).toBe(true);

    // Invalid checksum on modified P2SH address
    const tampered = `${p2shAddr.slice(0, -1)}${p2shAddr.endsWith("1") ? "2" : "1"}`;
    expect(isValidSealNetAddress(tampered)).toBe(false);

    expect(isValidSealNetAddress("1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa")).toBe(
      false
    );
    expect(isValidSealNetAddress("RNotASealNetAddress1234567890")).toBe(false);
    expect(isValidSealNetAddress("SX1rduv66snXwvwqeeaRBMcWRdwCZLYW1V ")).toBe(
      false
    );
  });

  it("encrypts and decrypts wallet secrets locally with AES-256-GCM", async () => {
    const phrase = generateMnemonic12();
    const wallet = deriveWalletFromMnemonic(phrase);
    const vault = await encryptWalletSecret(
      {
        kind: "mnemonic",
        secret: phrase,
        address: wallet.address,
        derivationPath: wallet.derivationPath,
      },
      "strong-pass-123",
      10_000
    );

    expect(vault.address).toBe(wallet.address);
    expect(vault.ciphertextB64).not.toContain(phrase);

    const decrypted = await decryptWalletSecret(vault, "strong-pass-123");
    expect(decrypted.secret).toBe(phrase);

    await expect(
      decryptWalletSecret(vault, "wrong-password")
    ).rejects.toThrow();
  });

  it("builds and signs $SLNT and SEALGOLD transactions 100% locally offline", () => {
    const phrase = generateMnemonic12();
    const sender = deriveWalletFromMnemonic(phrase);
    const receiver = deriveWalletFromMnemonic(generateMnemonic12());

    const p2pkhHex = Buffer.from(
      bitcoin.address.toOutputScript(sender.address, SEALNET_NETWORK)
    ).toString("hex");

    const slntTx = buildAndSignSlntTransaction({
      utxos: [
        {
          address: sender.address,
          txid: "a".repeat(64),
          outputIndex: 0,
          script: p2pkhHex,
          satoshis: 500_000_000, // 5 SLNT
          height: 1000,
        },
      ],
      fromAddress: sender.address,
      toAddress: receiver.address,
      amountSlnt: 2.5,
      wif: sender.wif,
    });

    const parsedSlnt = bitcoin.Transaction.fromHex(slntTx.rawHex);
    expect(parsedSlnt.ins).toHaveLength(1);
    expect(parsedSlnt.outs).toHaveLength(2);
    expect(parsedSlnt.outs[0].value).toBe(250_000_000);
    expect(slntTx.txid).toBe(parsedSlnt.getId());

    // Verify ECDSA signature against hashForSignature
    const decompiled = bitcoin.script.decompile(parsedSlnt.ins[0].script)!;
    const sigBuf = decompiled[0] as Buffer;
    const pubBuf = decompiled[1] as Buffer;
    const { signature } = bitcoin.script.signature.decode(sigBuf);
    const sighash = parsedSlnt.hashForSignature(
      0,
      Buffer.from(p2pkhHex, "hex"),
      bitcoin.Transaction.SIGHASH_ALL
    );
    expect(ecc.verify(sighash, pubBuf, signature)).toBe(true);
    expect(
      Buffer.from(ECPair.fromWIF(sender.wif, SEALNET_NETWORK).publicKey).toString("hex")
    ).toBe(pubBuf.toString("hex"));

    // SEALGOLD asset transfer
    const sealgoldTx = buildAndSignAssetTransaction({
      utxos: [
        {
          address: sender.address,
          txid: "b".repeat(64),
          outputIndex: 1,
          script: p2pkhHex,
          satoshis: 0,
          height: 1001,
          assetName: "SEALGOLD",
          amount: 100,
        },
        {
          address: sender.address,
          txid: "c".repeat(64),
          outputIndex: 0,
          script: p2pkhHex,
          satoshis: 100_000_000, // 1 SLNT for gas
          height: 1002,
        },
      ],
      fromAddress: sender.address,
      toAddress: receiver.address,
      assetName: "SEALGOLD",
      amountAsset: 40,
      wif: sender.wif,
    });

    const parsedAsset = bitcoin.Transaction.fromHex(sealgoldTx.rawHex);
    expect(parsedAsset.ins).toHaveLength(2);
    expect(parsedAsset.outs).toHaveLength(3); // SEALGOLD to recipient, SEALGOLD change, SLNT change
    expect(parsedAsset.outs[0].value).toBe(0);
    expect(parsedAsset.outs[1].value).toBe(0);
    expect(parsedAsset.outs[0].script.includes(Buffer.from("SEALGOLD"))).toBe(
      true
    );

    // Asset output byte estimate must exceed flat 34B and match serialized script + 9B overhead
    const sealgoldOutBytes = estimateAssetOutputBytes("SEALGOLD");
    expect(sealgoldOutBytes).toBeGreaterThan(34);
    expect(sealgoldOutBytes).toBe(8 + 1 + parsedAsset.outs[0].script.length);
    const sized = estimateTxSize(2, 3, sealgoldOutBytes * 2 + 34);
    expect(sized).toBeGreaterThan(estimateTxSize(2, 3));

    // Send Max dynamic fee calculation produces a sweepable amount accepted by buildAndSignSlntTransaction
    const maxSendable = estimateMaxSendableSlnt(
      [
        {
          address: sender.address,
          txid: "a".repeat(64),
          outputIndex: 0,
          script: p2pkhHex,
          satoshis: 500_000_000,
          height: 1000,
          confirmations: 10,
        },
        {
          address: sender.address,
          txid: "b".repeat(64),
          outputIndex: 0,
          script: p2pkhHex,
          satoshis: 500_000_000,
          height: 2000,
          confirmations: 10,
          isCoinbase: true, // immature: must be excluded from Send Max!
        },
      ],
      2000
    );
    expect(maxSendable).toBeLessThan(5);
    expect(maxSendable).toBeGreaterThan(4.9);
    const sweepTx = buildAndSignSlntTransaction({
      utxos: [
        {
          address: sender.address,
          txid: "a".repeat(64),
          outputIndex: 0,
          script: p2pkhHex,
          satoshis: 500_000_000,
          height: 1000,
          confirmations: 10,
        },
      ],
      fromAddress: sender.address,
      toAddress: receiver.address,
      amountSlnt: maxSendable,
      wif: sender.wif,
      feeRateSatPerByte: 2000,
    });
    expect(sweepTx.amountSent).toBe(maxSendable);
  });

  it("enforces Core v1.0.4 100-block coinbase maturity and confirmation filters", () => {
    const sender = deriveWalletFromMnemonic(generateMnemonic12());
    const receiver = deriveWalletFromMnemonic(generateMnemonic12());
    const p2pkhHex = Buffer.from(
      bitcoin.address.toOutputScript(sender.address, SEALNET_NETWORK)
    ).toString("hex");

    // Immature coinbase (99 confirmations) must be rejected with clear 100-block maturity explanation
    expect(() =>
      buildAndSignSlntTransaction({
        utxos: [
          {
            address: sender.address,
            txid: "d".repeat(64),
            outputIndex: 0,
            script: p2pkhHex,
            satoshis: 500_000_000,
            height: 30001,
            confirmations: 99,
            isCoinbase: true,
          },
        ],
        fromAddress: sender.address,
        toAddress: receiver.address,
        amountSlnt: 1,
        wif: sender.wif,
      })
    ).toThrow(/100 confirmations/i);

    // Unconfirmed normal UTXO (0 confirmations) must be rejected
    expect(() =>
      buildAndSignSlntTransaction({
        utxos: [
          {
            address: sender.address,
            txid: "e".repeat(64),
            outputIndex: 0,
            script: p2pkhHex,
            satoshis: 500_000_000,
            height: 0,
            confirmations: 0,
            isCoinbase: false,
          },
        ],
        fromAddress: sender.address,
        toAddress: receiver.address,
        amountSlnt: 1,
        wif: sender.wif,
      })
    ).toThrow(/1st confirmation/i);

    // Mature coinbase (>= 100 confirmations) spends cleanly
    const matureTx = buildAndSignSlntTransaction({
      utxos: [
        {
          address: sender.address,
          txid: "f".repeat(64),
          outputIndex: 0,
          script: p2pkhHex,
          satoshis: 500_000_000,
          height: 30001,
          confirmations: 100,
          isCoinbase: true,
        },
      ],
      fromAddress: sender.address,
      toAddress: receiver.address,
      amountSlnt: 2,
      wif: sender.wif,
    });
    expect(matureTx.inputCount).toBe(1);
    expect(matureTx.amountSent).toBe(2);
  });
});

describe("SealNet Desktop Auto GPU & Miner Selection", () => {
  const integrated: GpuDevice = {
    id: "igpu-0",
    index: 0,
    brand: "AMD",
    model: "AMD Radeon(TM) Graphics",
    vramGb: 0.5,
    driverVersion: "31.0",
    coreLoadPct: 0,
    vramLoadPct: 0,
    tempC: 40,
    powerWatts: 10,
    fanSpeedPct: 0,
  };

  const rtx3070: GpuDevice = {
    id: "nv-0",
    index: 0,
    brand: "NVIDIA",
    model: "NVIDIA GeForce RTX 3070",
    vramGb: 8,
    driverVersion: "566.14",
    coreLoadPct: 0,
    vramLoadPct: 0,
    tempC: 42,
    powerWatts: 20,
    fanSpeedPct: 30,
  };

  const rx6700xt: GpuDevice = {
    id: "amd-1",
    index: 1,
    brand: "AMD",
    model: "AMD Radeon RX 6700 XT",
    vramGb: 12,
    driverVersion: "24.10.1",
    coreLoadPct: 0,
    vramLoadPct: 0,
    tempC: 41,
    powerWatts: 18,
    fanSpeedPct: 25,
  };

  it("ignores integrated GPUs < 3 GB VRAM", () => {
    const filtered = filterDiscreteGpus([integrated, rtx3070], 3);
    expect(filtered).toHaveLength(1);
    expect(filtered[0].model).toBe("NVIDIA GeForce RTX 3070");
  });

  it("auto-selects Rigel (NVIDIA), TeamRedMiner (AMD), and BzMiner (Mixed)", () => {
    expect(selectOptimalMinerBackend([integrated, rtx3070])).toBe("rigel");
    expect(selectOptimalMinerBackend([integrated, rx6700xt])).toBe(
      "teamredminer"
    );
    expect(selectOptimalMinerBackend([rtx3070, rx6700xt])).toBe("bzminer");
    expect(selectOptimalMinerBackend([integrated])).toBeNull();
  });

  it("formats canonical KAWPOW Stratum commands", () => {
    const addr = "SX1rduv66snXwvwqeeaRBMcWRdwCZLYW1V";
    const rigel = buildMinerLaunchCommand({
      backend: "rigel",
      walletAddress: addr,
      workerName: "home-pc",
      stratumUrl: DEFAULT_CONFIG.endpoints.stratumUrl,
      intensity: "balanced",
      config: DEFAULT_CONFIG,
    });
    expect(rigel.cliPreview).toBe(
      `rigel -a kawpow -o stratum+tcp://stratum.sealnetchain.tech:3333 -u ${addr}.home-pc -p x`
    );

    const trm = buildMinerLaunchCommand({
      backend: "teamredminer",
      walletAddress: addr,
      workerName: "home-pc",
      stratumUrl: DEFAULT_CONFIG.endpoints.stratumUrl,
      intensity: "eco",
      config: DEFAULT_CONFIG,
    });
    expect(trm.cliPreview).toBe(
      `teamredminer -a kawpow -o stratum+tcp://stratum.sealnetchain.tech:3333 -u ${addr}.home-pc -p x`
    );

    const bz = buildMinerLaunchCommand({
      backend: "bzminer",
      walletAddress: addr,
      workerName: "home-pc",
      stratumUrl: DEFAULT_CONFIG.endpoints.stratumUrl,
      intensity: "max",
      config: DEFAULT_CONFIG,
    });
    expect(bz.cliPreview).toBe(
      `bzminer -a kawpow -w ${addr}.home-pc -p stratum+tcp://stratum.sealnetchain.tech:3333`
    );

    const gtx1660 = {
      ...rtx3070,
      model: "NVIDIA GeForce GTX 1660 SUPER",
      vramGb: 6,
      defaultTdpWatts: 125,
      minPowerWatts: 70,
      maxPowerWatts: 150,
    };

    const rigelEco = buildMinerLaunchCommand({
      backend: "rigel",
      walletAddress: addr,
      workerName: "home-pc",
      stratumUrl: DEFAULT_CONFIG.endpoints.stratumUrl,
      intensity: "eco",
      config: DEFAULT_CONFIG,
      gpu: gtx1660,
      extraFlags: "--cclock 100",
    });
    expect(rigelEco.args).toContain("--pl");
    expect(rigelEco.args).toContain("75");
    expect(rigelEco.args).toContain("--lock-cclock");
    expect(rigelEco.args).toContain("1150");
    expect(rigelEco.args).toContain("tc[60-70]");
    expect(rigelEco.args).toContain("--no-watchdog");
    expect(rigelEco.args).not.toContain("--intensity");

    const rigelBal = buildMinerLaunchCommand({
      backend: "rigel",
      walletAddress: addr,
      workerName: "home-pc",
      stratumUrl: DEFAULT_CONFIG.endpoints.stratumUrl,
      intensity: "balanced",
      config: DEFAULT_CONFIG,
      gpu: gtx1660,
    });
    expect(rigelBal.args).toContain("--pl");
    expect(rigelBal.args).toContain("106");
    expect(rigelBal.args).toContain("1550");
    expect(rigelBal.args).toContain("tc[65-78]");
    expect(rigelBal.args).not.toContain("--intensity");

    const rigelMax = buildMinerLaunchCommand({
      backend: "rigel",
      walletAddress: addr,
      workerName: "home-pc",
      stratumUrl: DEFAULT_CONFIG.endpoints.stratumUrl,
      intensity: "max",
      config: DEFAULT_CONFIG,
      gpu: gtx1660,
    });
    expect(rigelMax.args).toContain("tc[70-85]");
    expect(rigelMax.args).toContain("--pl");
    expect(rigelMax.args).toContain("125");
    expect(rigelMax.args).toContain("--lock-cclock");
    expect(rigelMax.args).toContain("X");
    expect(rigelMax.args).not.toContain("--intensity");

    const rigelMulti = buildMinerLaunchCommand({
      backend: "rigel",
      walletAddress: addr,
      workerName: "home-pc",
      stratumUrl: DEFAULT_CONFIG.endpoints.stratumUrl,
      intensity: "max",
      config: DEFAULT_CONFIG,
      gpus: [
        gtx1660,
        { ...rtx3070, index: 1, defaultTdpWatts: 220, minPowerWatts: 100, maxPowerWatts: 240 },
      ],
      selectedGpuIndices: [0, 1],
    });
    expect(rigelMulti.args).toContain("125,220");
    expect(rigelMulti.args).toContain("--multi-device-arg-mode");

    const rigelSubset = buildMinerLaunchCommand({
      backend: "rigel",
      walletAddress: addr,
      workerName: "home-pc",
      stratumUrl: DEFAULT_CONFIG.endpoints.stratumUrl,
      intensity: "max",
      config: DEFAULT_CONFIG,
      gpus: [
        gtx1660,
        { ...rtx3070, index: 1, defaultTdpWatts: 220, minPowerWatts: 100, maxPowerWatts: 240 },
      ],
      selectedGpuIndices: [1],
    });
    expect(rigelSubset.args).toContain("-d");
    expect(rigelSubset.args).toContain("1");
    expect(rigelSubset.args).toContain("220");

    // Mixed AMD (index 0) + 2 NVIDIA (index 1, 2) rig: deselecting AMD + NVIDIA #1 must pass Rigel -d 1 (0-based NVIDIA index), not global index 2
    const mixedAllGpus: GpuDevice[] = [
      rx6700xt,
      { ...gtx1660, index: 1, id: "nvidia-1", defaultTdpWatts: 125, minPowerWatts: 70, maxPowerWatts: 150 },
      { ...rtx3070, index: 2, id: "nvidia-2", defaultTdpWatts: 220, minPowerWatts: 100, maxPowerWatts: 240 },
    ].map((g, idx) => ({ ...g, index: idx }));

    const mixedNvidiaSubset = buildMinerLaunchCommand({
      backend: "rigel",
      walletAddress: addr,
      workerName: "home-pc",
      stratumUrl: DEFAULT_CONFIG.endpoints.stratumUrl,
      intensity: "max",
      config: DEFAULT_CONFIG,
      gpus: mixedAllGpus,
      selectedGpuIndices: [2],
    });
    const dFlagIdx = mixedNvidiaSubset.args.indexOf("-d");
    expect(dFlagIdx).toBeGreaterThanOrEqual(0);
    expect(mixedNvidiaSubset.args[dFlagIdx + 1]).toBe("1");
    expect(mixedNvidiaSubset.nvidiaGpuTargets).toEqual([
      { nvidiaIndex: 1, defaultTdpWatts: 220 },
    ]);

    // BzMiner multi-GPU Balanced mode passes per-GPU --oc_power_limit targets
    const bzMixedBalanced = buildMinerLaunchCommand({
      backend: "bzminer",
      walletAddress: addr,
      workerName: "home-pc",
      stratumUrl: DEFAULT_CONFIG.endpoints.stratumUrl,
      intensity: "balanced",
      config: DEFAULT_CONFIG,
      gpus: [
        { ...gtx1660, index: 0, defaultTdpWatts: 125, minPowerWatts: 70, maxPowerWatts: 150 },
        { ...rx6700xt, index: 1 },
      ],
      selectedGpuIndices: [0, 1],
    });
    const plIdx = bzMixedBalanced.args.indexOf("--oc_power_limit");
    expect(plIdx).toBeGreaterThanOrEqual(0);
    expect(bzMixedBalanced.args[plIdx + 1]).toBe("106");
    expect(bzMixedBalanced.args[plIdx + 2]).toBe("106");

    expect(trm.args).toContain("--prog_config=A384");
  });

  it("evaluates overnight and daytime mining schedules and translates friendly errors", () => {
    // Overnight 23:00 -> 07:00
    expect(
      isWithinMiningSchedule(new Date(2026, 11, 4, 23, 30), "23:00", "07:00")
    ).toBe(true);
    expect(
      isWithinMiningSchedule(new Date(2026, 11, 4, 3, 15), "23:00", "07:00")
    ).toBe(true);
    expect(
      isWithinMiningSchedule(new Date(2026, 11, 4, 14, 0), "23:00", "07:00")
    ).toBe(false);

    // Friendly error translation
    const def = translateFriendlyMinerError(
      "Operation did not complete successfully because the file contains a virus (os error 225)"
    );
    expect(def?.code).toBe("defender_blocked");

    const strat = translateFriendlyMinerError("", [
      "WARN: Stratum connection refused on port 3333",
    ]);
    expect(strat?.code).toBe("stratum_connection");

    const authFail = translateFriendlyMinerError("", [
      "Authorizing failed: invalid worker",
    ]);
    expect(authFail?.code).toBe("stratum_connection");

    const cudaOom = translateFriendlyMinerError("", [
      "CUDA error: out of memory on GPU #0",
    ]);
    expect(cudaOom?.code).toBe("gpu_driver");

    // Normal Rigel startup banners (Driver: v... and Connecting to...) must NOT trigger errors
    const normalBannerLogs = translateFriendlyMinerError("", [
      "[2026-12-04 16:01:52] Rigel v1.23.2 - [Windows]",
      "[2026-12-04 16:01:52] Driver: v621.47",
      "[2026-12-04 16:01:52] + GPU #0: GTX 1660 SUPER 6G",
      "[2026-12-04 16:01:52] [stratum.sealnetchain.tech:3333] connecting...",
    ]);
    expect(normalBannerLogs).toBeNull();

    // Cloudflare-proxied pool.sealnetchain.tech:3333 migrates back to unproxied stratum.sealnetchain.tech:3333, custom pools stay intact
    expect(
      migrateStratumUrl("stratum+tcp://pool.sealnetchain.tech:3333")
    ).toBe("stratum+tcp://stratum.sealnetchain.tech:3333");
    expect(
      migrateStratumUrl("stratum+tcp://custom.pool.org:4444")
    ).toBe("stratum+tcp://custom.pool.org:4444");
  });

  it("enforces security hardening on vaults, tx inputs, and miner CLI flags", async () => {
    const phrase = generateMnemonic12();
    const sender = deriveWalletFromMnemonic(phrase);
    const vault = await encryptWalletSecret(
      {
        kind: "mnemonic",
        secret: phrase,
        address: sender.address,
      },
      "strong-pass-123",
      10_000
    );

    // Reject downgraded PBKDF2 iteration counts
    await expect(
      decryptWalletSecret({ ...vault, iterations: 100 }, "strong-pass-123")
    ).rejects.toThrow();

    // Reject invalid Stratum URLs with shell operators
    expect(() =>
      buildMinerLaunchCommand({
        backend: "rigel",
        walletAddress: sender.address,
        workerName: "home-pc",
        stratumUrl: "stratum+tcp://evil.pool:3333;whoami",
        intensity: "balanced",
        config: DEFAULT_CONFIG,
      })
    ).toThrow();

    // Strip unsafe extra CLI flags and 0.0.0.0 API bind overrides; BzMiner binds 127.0.0.1
    const rigelHardened = buildMinerLaunchCommand({
      backend: "rigel",
      walletAddress: sender.address,
      workerName: "home-pc",
      stratumUrl: DEFAULT_CONFIG.endpoints.stratumUrl,
      intensity: "balanced",
      config: DEFAULT_CONFIG,
      extraFlags:
        "-c evil.json --config=evil2.json -o stratum+tcp://evil:3333 --url stratum+tcp://evil2:3333 -u SevilWallet --api-bind 0.0.0.0:9999 --on-crash calc.exe --cclock 100 ;whoami",
    });
    expect(rigelHardened.args).not.toContain("-c");
    expect(rigelHardened.args).not.toContain("evil.json");
    expect(rigelHardened.args).not.toContain("--config=evil2.json");
    expect(rigelHardened.args).not.toContain("stratum+tcp://evil:3333");
    expect(rigelHardened.args).not.toContain("--url");
    expect(rigelHardened.args).not.toContain("SevilWallet");
    expect(rigelHardened.args).not.toContain("0.0.0.0:9999");
    expect(rigelHardened.args).not.toContain("--on-crash");
    expect(rigelHardened.args).not.toContain("calc.exe");
    expect(rigelHardened.args).not.toContain(";whoami");
    expect(rigelHardened.args).toContain("--cclock");
    expect(rigelHardened.args).toContain("100");

    const bzHardened = buildMinerLaunchCommand({
      backend: "bzminer",
      walletAddress: sender.address,
      workerName: "home-pc",
      stratumUrl: DEFAULT_CONFIG.endpoints.stratumUrl,
      intensity: "eco",
      config: DEFAULT_CONFIG,
    });
    expect(bzHardened.args).toContain("--http_address");
    expect(bzHardened.args).toContain("127.0.0.1");
  });

  it("orders transactions newest-first, preserves assetDeltas, and recalculates cached coinbase maturity past 100 blocks", async () => {
    clearConfirmedTxCache();
    const addr = "SfNy5oLisCyQUFYmVCuxbSyJ3PtEEmaAbr";
    const txOldCoinbase = "1".repeat(64);
    const txMidAssetRecv = "2".repeat(64);
    const txNewAssetSend = "3".repeat(64);
    const otherAddr = "SX1rduv66snXwvwqeeaRBMcWRdwCZLYW1V";

    let currentTip = 15505;
    let txDetailFetches = 0;

    const txDetails: Record<string, Record<string, unknown>> = {
      [txOldCoinbase]: {
        txid: txOldCoinbase,
        blockheight: 15500,
        time: 1797250000,
        confirmations: 6,
        vin: [{ coinbase: "038c3c00" }],
        vout: [
          {
            value: 5,
            n: 0,
            scriptPubKey: { hex: "76a9140088ac", addresses: [addr] },
          },
        ],
      },
      [txMidAssetRecv]: {
        txid: txMidAssetRecv,
        blockheight: 15503,
        time: 1797255000,
        confirmations: 3,
        vin: [{ address: otherAddr, value: 0.1 }],
        vout: [
          {
            value: 0,
            n: 0,
            scriptPubKey: {
              hex: "76a9140088ac",
              addresses: [addr],
              asset: { name: "SEALGOLD", amount: 100 },
            },
          },
        ],
      },
      [txNewAssetSend]: {
        txid: txNewAssetSend,
        blockheight: 15505,
        time: 1797260000,
        confirmations: 1,
        vin: [{ txid: txMidAssetRecv, vout: 0 }],
        vout: [
          {
            value: 0,
            n: 0,
            scriptPubKey: {
              hex: "76a9140088ac",
              addresses: [otherAddr],
              asset: { name: "SEALGOLD", amount: 25 },
            },
          },
          {
            value: 0,
            n: 1,
            scriptPubKey: {
              hex: "76a9140088ac",
              addresses: [addr],
              asset: { name: "SEALGOLD", amount: 75 },
            },
          },
        ],
      },
    };

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.endsWith("/api/overview")) {
          return new Response(JSON.stringify({ height: currentTip }), {
            status: 200,
          });
        }
        if (url.endsWith(`/api/search/${addr}`)) {
          return new Response(
            JSON.stringify({
              type: "address",
              data: {
                address: addr,
                balance: { balance: 500_000_000, received: 500_000_000 },
                assets: { SEALGOLD: 75 },
                // Explorer returns newest-first
                txids: [txNewAssetSend, txMidAssetRecv, txOldCoinbase],
              },
            }),
            { status: 200 }
          );
        }
        const txMatch = url.match(/\/api\/search\/([0-9a-f]{64})$/i);
        if (txMatch && txDetails[txMatch[1]]) {
          txDetailFetches += 1;
          return new Response(
            JSON.stringify({ type: "tx", data: txDetails[txMatch[1]] }),
            { status: 200 }
          );
        }
        return new Response("Not Found", { status: 404 });
      });

    try {
      const progressEvents: { completed: number; total: number }[] = [];
      const first = await fetchWalletExplorerState(
        addr,
        DEFAULT_CONFIG,
        undefined,
        null,
        (p) => progressEvents.push(p)
      );
      expect(first.explorerReachable).toBe(true);
      expect(txDetailFetches).toBe(3);
      expect(progressEvents[0]).toEqual({ completed: 0, total: 3 });
      expect(progressEvents[progressEvents.length - 1]).toEqual({
        completed: 3,
        total: 3,
      });

      // Newest-first UI order preserved
      expect(first.transactions.map((t) => t.txid)).toEqual([
        txNewAssetSend,
        txMidAssetRecv,
        txOldCoinbase,
      ]);
      expect(first.transactions[0].assetDeltas).toEqual([
        { name: "SEALGOLD", delta: -25 },
      ]);
      expect(first.transactions[1].assetDeltas).toEqual([
        { name: "SEALGOLD", delta: 100 },
      ]);
      expect(first.transactions[2].confirmations).toBe(6);
      expect(first.immatureCoinbaseSlnt).toBe(5);

      // Advance tip past 100-block coinbase maturity boundary; cached txs should NOT re-fetch
      currentTip = 15600;
      txDetailFetches = 0;
      const second = await fetchWalletExplorerState(addr, DEFAULT_CONFIG);
      expect(txDetailFetches).toBe(0);
      expect(second.transactions[2].confirmations).toBe(101);
      expect(second.immatureCoinbaseSlnt).toBe(0);
    } finally {
      fetchSpy.mockRestore();
      clearConfirmedTxCache();
    }
  });

  it("preserves prior explorerState and never wipes null to 0.0000 SLNT on offline errors", () => {
    const failedSync: WalletExplorerState = {
      address: "SfNy5oLisCyQUFYmVCuxbSyJ3PtEEmaAbr",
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
      error: "Request timed out",
    };

    // Never turn initial null into 0.0000 SLNT / empty transactions
    expect(mergeWalletExplorerState(null, failedSync)).toBeNull();

    const validState: WalletExplorerState = {
      address: "SfNy5oLisCyQUFYmVCuxbSyJ3PtEEmaAbr",
      balanceSlnt: 9128.16162177,
      receivedSlnt: 9128.16162177,
      sentSlnt: 0,
      sealgoldBalance: 12.5,
      assetBalances: [{ name: "SEALGOLD", balance: 12.5 }],
      utxos: [],
      transactions: [{ txid: "a".repeat(64), kind: "Mining Reward", slntDelta: 5 }],
      txCount: 1,
      blockHeight: 15570,
      explorerReachable: true,
      lastSyncedAt: new Date().toISOString(),
    };

    const preserved = mergeWalletExplorerState(validState, failedSync);
    expect(preserved).not.toBeNull();
    expect(preserved?.balanceSlnt).toBe(9128.16162177);
    expect(preserved?.transactions).toHaveLength(1);
    expect(preserved?.error).toBe("Request timed out");

    // Partial tx hydration merges by txid without dropping prior rows
    const partialUpdate: WalletExplorerState = {
      ...validState,
      txCount: 2,
      transactions: [
        {
          txid: "b".repeat(64),
          kind: "Received",
          slntDelta: 10,
          confirmations: 1,
          time: 1797264000,
        },
      ],
    };
    const mergedPartial = mergeWalletExplorerState(validState, partialUpdate);
    expect(mergedPartial?.transactions).toHaveLength(2);
    expect(mergedPartial?.transactions[0].txid).toBe("b".repeat(64));

    // Empty partial sync never wipes existing rows either
    const emptyReachableUpdate: WalletExplorerState = {
      ...validState,
      txCount: 2,
      transactions: [],
    };
    const mergedEmpty = mergeWalletExplorerState(validState, emptyReachableUpdate);
    expect(mergedEmpty?.transactions).toHaveLength(1);

    // Address switch with failed lookup clears old address instead of leaking it
    const otherAddrFailed: WalletExplorerState = {
      ...failedSync,
      address: "SX1rduv66snXwvwqeeaRBMcWRdwCZLYW1V",
    };
    expect(mergeWalletExplorerState(validState, otherAddrFailed)).toBeNull();
  });

  it("falls back to www.sealnetchain.tech/api/network-stats when explorer /api/overview fails", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/api/overview") || url.includes("/api/stats")) {
          return new Response("Gateway Timeout", { status: 504 });
        }
        if (url === "https://www.sealnetchain.tech/api/network-stats") {
          return new Response(
            JSON.stringify({
              source: "live",
              isLive: true,
              height: 15585,
              difficulty: 2.10366845,
              networkHashrateMh: 124.83,
              blockReward: 5,
            }),
            { status: 200 }
          );
        }
        return new Response("Not Found", { status: 404 });
      });

    try {
      const ov = await fetchLiveNetworkOverview(DEFAULT_CONFIG);
      expect(ov.isLive).toBe(true);
      expect(ov.blockHeight).toBe(15585);
      expect(ov.difficulty).toBeCloseTo(2.10366845, 5);
      expect(ov.networkHashrateMh).toBeCloseTo(124.83, 2);
      expect(ov.blockRewardSlnt).toBe(5);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("filters transactions by type, maturity status, asset, and txid search", () => {
    const txs: WalletTxHistoryItem[] = [
      {
        txid: "aaa111".padEnd(64, "0"),
        kind: "Mining Reward",
        confirmations: 45,
        slntDelta: 5,
      },
      {
        txid: "bbb222".padEnd(64, "0"),
        kind: "Mining Reward",
        confirmations: 120,
        slntDelta: 5,
      },
      {
        txid: "ccc333".padEnd(64, "0"),
        kind: "Received",
        confirmations: 3,
        slntDelta: 0,
        assetDeltas: [{ name: "SEALGOLD", delta: 25 }],
      },
      {
        txid: "ddd444".padEnd(64, "0"),
        kind: "Sent",
        confirmations: 0,
        slntDelta: -10,
      },
    ];

    expect(
      filterWalletTransactions(txs, {
        type: "mining",
        status: "immature",
        asset: "all",
        search: "",
      }).map((t) => t.txid)
    ).toEqual(["aaa111".padEnd(64, "0")]);

    expect(
      filterWalletTransactions(txs, {
        type: "all",
        status: "mature",
        asset: "all",
        search: "",
      }).map((t) => t.txid)
    ).toEqual(["bbb222".padEnd(64, "0"), "ccc333".padEnd(64, "0")]);

    expect(
      filterWalletTransactions(txs, {
        type: "all",
        status: "all",
        asset: "SEALGOLD",
        search: "",
      }).map((t) => t.txid)
    ).toEqual(["ccc333".padEnd(64, "0")]);

    expect(
      filterWalletTransactions(txs, {
        type: "all",
        status: "pending",
        asset: "all",
        search: "DDD444",
      }).map((t) => t.txid)
    ).toEqual(["ddd444".padEnd(64, "0")]);
  });

  it("strictly excludes OP_RVN_ASSET (0xc0) outputs from SLNT UTXOs without false positives on 0xc0 pubKeyHash bytes", () => {
    const sender = deriveWalletFromMnemonic(generateMnemonic12());
    const receiver = deriveWalletFromMnemonic(generateMnemonic12());
    // Standard 25-byte P2PKH whose 20-byte hash160 happens to contain 0xc0 must still be allowed
    const p2pkhWithC0Byte = `76a914${"c0".repeat(20)}88ac`;
    // Real OP_RVN_ASSET output: P2PKH + OP_RVN_ASSET (0xc0) + asset payload
    const opRvnAssetScript = `${Buffer.from(
      bitcoin.address.toOutputScript(sender.address, SEALNET_NETWORK)
    ).toString("hex")}c00f72766e74085345414c474f4c440000000000000000`;

    expect(isAssetScriptHex(p2pkhWithC0Byte)).toBe(false);
    expect(isAssetScriptHex(opRvnAssetScript)).toBe(true);

    // Even if an asset UTXO carries non-zero satoshis and lacks assetName metadata, SLNT tx builder ignores it
    const slntOnlySummary = inspectSlntSpendableSummary(
      [
        {
          address: sender.address,
          txid: "1".repeat(64),
          outputIndex: 0,
          script: opRvnAssetScript,
          satoshis: 100_000_000,
          height: 1000,
          confirmations: 200,
        },
        {
          address: sender.address,
          txid: "2".repeat(64),
          outputIndex: 0,
          script: p2pkhWithC0Byte,
          satoshis: 200_000_000,
          height: 1000,
          confirmations: 200,
        },
      ],
      2000
    );
    expect(slntOnlySummary.spendableUtxoCount).toBe(1);
    expect(slntOnlySummary.totalSpendableSlnt).toBe(2);

    expect(() =>
      buildAndSignSlntTransaction({
        utxos: [
          {
            address: sender.address,
            txid: "1".repeat(64),
            outputIndex: 0,
            script: opRvnAssetScript,
            satoshis: 500_000_000,
            height: 1000,
            confirmations: 200,
          },
        ],
        fromAddress: sender.address,
        toAddress: receiver.address,
        amountSlnt: 1,
        wif: sender.wif,
      })
    ).toThrow(/No spendable SLNT UTXOs/i);
  });

  it("caps large SLNT sweeps at MAX_SLNT_INPUTS_PER_TX (~100 KB limit) and allows chunked Max Send", () => {
    const sender = deriveWalletFromMnemonic(generateMnemonic12());
    const receiver = deriveWalletFromMnemonic(generateMnemonic12());
    const p2pkhHex = Buffer.from(
      bitcoin.address.toOutputScript(sender.address, SEALNET_NETWORK)
    ).toString("hex");

    const manyUtxos = Array.from({ length: MAX_SLNT_INPUTS_PER_TX + 50 }, (_, i) => ({
      address: sender.address,
      txid: i.toString(16).padStart(64, "0"),
      outputIndex: 0,
      script: p2pkhHex,
      satoshis: 20_000_000, // 0.2 SLNT each -> 120 SLNT total across 600 UTXOs
      height: 10_000 + i,
      confirmations: 200,
    }));

    const summary = inspectSlntSpendableSummary(manyUtxos, 2000);
    expect(summary.isChunked).toBe(true);
    expect(summary.spendableUtxoCount).toBe(MAX_SLNT_INPUTS_PER_TX + 50);
    expect(summary.chunkInputCount).toBe(MAX_SLNT_INPUTS_PER_TX);
    expect(summary.totalSpendableSlnt).toBe(120);
    expect(summary.estimatedChunkBytes).toBeLessThan(100_000);

    // Sweeping the full 119 SLNT exceeds 550 inputs and throws a clear chunking error
    expect(() =>
      buildAndSignSlntTransaction({
        utxos: manyUtxos,
        fromAddress: sender.address,
        toAddress: receiver.address,
        amountSlnt: 115,
        wif: sender.wif,
        feeRateSatPerByte: 2000,
      })
    ).toThrow(/Single transaction limit/i);

    // Sweeping maxSingleTxSlnt succeeds cleanly under 100 KB
    const batchTx = buildAndSignSlntTransaction({
      utxos: manyUtxos,
      fromAddress: sender.address,
      toAddress: receiver.address,
      amountSlnt: summary.maxSingleTxSlnt,
      wif: sender.wif,
      feeRateSatPerByte: 2000,
    });
    expect(batchTx.inputCount).toBe(MAX_SLNT_INPUTS_PER_TX);
    expect(batchTx.sizeBytes).toBeLessThan(100_000);
  });

  it("uses /api/address/:addr/utxos when available and falls back cleanly on 404", async () => {
    clearConfirmedTxCache();
    const addr = "STi1mhSZ9meeJXWrkrGPE25wygb1x5MjGb";
    const recentTxid = "aa".repeat(32);
    const oldUtxoTxid = "bb".repeat(32);
    const p2pkhHex = "76a914" + "11".repeat(20) + "88ac";

    // Case 1: /utxos returns 200 with historical UTXO beyond the 1 returned txid
    const spyOk = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/api/overview")) {
          return new Response(JSON.stringify({ height: 25000 }), { status: 200 });
        }
        if (url.includes(`/api/address/${addr}/utxos`)) {
          return new Response(
            JSON.stringify({
              address: addr,
              height: 25000,
              utxos: [
                {
                  address: addr,
                  txid: recentTxid,
                  outputIndex: 0,
                  script: p2pkhHex,
                  satoshis: 100_000_000,
                  height: 24990,
                  confirmations: 11,
                  isCoinbase: true,
                },
                {
                  address: addr,
                  txid: oldUtxoTxid,
                  outputIndex: 0,
                  script: p2pkhHex,
                  satoshis: 900_000_000,
                  height: 15000,
                  confirmations: 10001,
                  isCoinbase: false,
                },
              ],
              assetUtxos: [],
            }),
            { status: 200 }
          );
        }
        if (url.includes(`/api/search/${addr}`)) {
          return new Response(
            JSON.stringify({
              type: "address",
              data: {
                address: addr,
                balance: { balance: 1_000_000_000, received: 1_000_000_000 },
                assets: {},
                txids: [recentTxid],
              },
            }),
            { status: 200 }
          );
        }
        if (url.includes(`/api/search/${recentTxid}`)) {
          return new Response(
            JSON.stringify({
              type: "tx",
              data: {
                txid: recentTxid,
                blockheight: 24990,
                confirmations: 11,
                vin: [{ coinbase: "03" }],
                vout: [{ value: 1, n: 0, scriptPubKey: { hex: p2pkhHex, addresses: [addr] } }],
              },
            }),
            { status: 200 }
          );
        }
        return new Response("Not Found", { status: 404 });
      });

    try {
      const state = await fetchWalletExplorerState(addr, DEFAULT_CONFIG);
      expect(state.utxos).toHaveLength(2);
      expect(state.immatureCoinbaseSlnt).toBe(1);
      expect(
        state.utxos.find((u) => u.txid === oldUtxoTxid)?.satoshis
      ).toBe(900_000_000);
    } finally {
      spyOk.mockRestore();
    }

    // Case 2: /utxos returns 404 -> falls back gracefully to txid-scan discovery
    clearConfirmedTxCache();
    const spy404 = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/api/overview")) {
          return new Response(JSON.stringify({ height: 25000 }), { status: 200 });
        }
        if (url.includes(`/api/address/${addr}/utxos`)) {
          return new Response("Not Found", { status: 404 });
        }
        if (url.includes(`/api/search/${addr}`)) {
          return new Response(
            JSON.stringify({
              type: "address",
              data: {
                address: addr,
                balance: { balance: 100_000_000, received: 100_000_000 },
                assets: {},
                txids: [recentTxid],
              },
            }),
            { status: 200 }
          );
        }
        if (url.includes(`/api/search/${recentTxid}`)) {
          return new Response(
            JSON.stringify({
              type: "tx",
              data: {
                txid: recentTxid,
                blockheight: 24500,
                confirmations: 501,
                vin: [{ coinbase: "03" }],
                vout: [{ value: 1, n: 0, scriptPubKey: { hex: p2pkhHex, addresses: [addr] } }],
              },
            }),
            { status: 200 }
          );
        }
        return new Response("Not Found", { status: 404 });
      });

    try {
      const fallbackState = await fetchWalletExplorerState(addr, DEFAULT_CONFIG);
      expect(fallbackState.utxos).toHaveLength(1);
      expect(fallbackState.utxos[0].satoshis).toBe(100_000_000);
      expect(fallbackState.immatureCoinbaseSlnt).toBe(0);
    } finally {
      spy404.mockRestore();
    }
  });

  it("completes full create -> export .sealnet-backup.json (fresh salt/IV + read-back check) -> restore -> valid tx signing round-trip", async () => {
    const phrase = generateMnemonic12();
    const created = deriveWalletFromMnemonic(phrase);
    const receiver = deriveWalletFromMnemonic(generateMnemonic12());
    const password = "BackupRoundTrip!2026";

    const vault = await encryptWalletSecret(
      {
        kind: "mnemonic",
        secret: phrase,
        address: created.address,
        derivationPath: created.derivationPath,
      },
      password,
      10_000
    );

    const writtenPayloads: string[] = [];
    const export1 = await exportEncryptedBackupToFile(vault, {
      password,
      expectedAddress: created.address,
      customWriteAndReadBack: async (_name, payload) => {
        writtenPayloads.push(payload);
        return { saved: true, path: "E:\\sealnet-backup.json", readBackJson: payload };
      },
    });
    const export2 = await exportEncryptedBackupToFile(vault, {
      password,
      expectedAddress: created.address,
      customWriteAndReadBack: async (_name, payload) => {
        writtenPayloads.push(payload);
        return { saved: true, path: "E:\\sealnet-backup-2.json", readBackJson: payload };
      },
    });

    expect(export1.saved).toBe(true);
    expect(export1.verified).toBe(true);
    expect(export2.verified).toBe(true);

    const parsed1 = parseEncryptedBackupDocument(writtenPayloads[0]);
    const parsed2 = parseEncryptedBackupDocument(writtenPayloads[1]);
    expect(parsed1.backup?.schemaVersion).toBe(BACKUP_SCHEMA_VERSION);
    expect(parsed1.backup?.format).toBe(BACKUP_FORMAT_ID);
    expect(parsed1.backup?.network).toBe(BACKUP_NETWORK_ID);
    expect(parsed1.backup?.derivationPath).toBe(DEFAULT_CONFIG.network.derivationPath);
    expect(parsed1.backup?.address).toBe(created.address);
    expect(parsed1.backup?.kdf.name).toBe("pbkdf2-sha256");
    expect(parsed1.backup?.cipher.name).toBe("aes-256-gcm");
    // Fresh random salt & IV per export
    expect(parsed1.vault.saltB64).not.toBe(parsed2.vault.saltB64);
    expect(parsed1.vault.ivB64).not.toBe(parsed2.vault.ivB64);

    // Restore from exported JSON and sign an offline tx
    const restored = await restoreFromEncryptedBackupJson(writtenPayloads[0], password);
    expect(restored.wallet.address).toBe(created.address);
    expect(restored.wallet.wif).toBe(created.wif);
    expect(restored.wallet.derivationPath).toBe(created.derivationPath);

    const p2pkhHex = Buffer.from(
      bitcoin.address.toOutputScript(restored.wallet.address, SEALNET_NETWORK)
    ).toString("hex");
    const signed = buildAndSignSlntTransaction({
      utxos: [
        {
          address: restored.wallet.address,
          txid: "c".repeat(64),
          outputIndex: 0,
          script: p2pkhHex,
          satoshis: 500_000_000,
          height: 20_000,
          confirmations: 150,
        },
      ],
      fromAddress: restored.wallet.address,
      toAddress: receiver.address,
      amountSlnt: 1.5,
      wif: restored.wallet.wif,
    });
    const parsedTx = bitcoin.Transaction.fromHex(signed.rawHex);
    expect(parsedTx.outs[0].value).toBe(150_000_000);
    expect(signed.txid).toBe(parsedTx.getId());
  });

  it("produces identical keys whether restoring from .sealnet-backup.json or normalized 12-word phrase", async () => {
    const phrase = generateMnemonic12();
    const password = "EquivalenceTest#99";
    const words = phrase.split(" ");
    const messyPhrase = `\n  ${words.slice(0, 4).join("   ").toUpperCase()}\t\n  ${words
      .slice(4)
      .join("  ")}\n `;

    const fromWords = deriveWalletFromMnemonic(messyPhrase);
    const vault = await encryptWalletSecret(
      {
        kind: "mnemonic",
        secret: phrase,
        address: fromWords.address,
        derivationPath: fromWords.derivationPath,
      },
      password,
      10_000
    );
    const jsonPayload = buildEncryptedBackupPayload(vault);
    const fromJson = await restoreFromEncryptedBackupJson(jsonPayload, password);

    expect(fromJson.wallet.address).toBe(fromWords.address);
    expect(fromJson.wallet.wif).toBe(fromWords.wif);
    expect(fromJson.wallet.secret).toBe(phrase);
  });

  it("decrypts hardcoded dummy v1 .sealnet-backup.json golden fixture to expected SealNet address", async () => {
    const GOLDEN_FIXTURE_JSON = JSON.stringify({
      schemaVersion: 1,
      format: "sealnet-encrypted-backup-v1",
      network: "SealNet Mainnet",
      derivationPath: "m/44'/175'/0'/0/0",
      address: "SRkBstDsaqnjsRkH7zDsM145gv2trs3Spc",
      kdf: {
        name: "pbkdf2-sha256",
        iterations: 10000,
        saltB64: "ABEiM0RVZneImaq7zN3u/w==",
      },
      cipher: {
        name: "aes-256-gcm",
        ivB64: "ECAwQFBgcICQoLDA",
      },
      exportedAt: "2026-01-01T00:00:00.000Z",
      vault: {
        version: 1,
        kind: "mnemonic",
        address: "SRkBstDsaqnjsRkH7zDsM145gv2trs3Spc",
        derivationPath: "m/44'/175'/0'/0/0",
        kdf: "pbkdf2-sha256",
        iterations: 10000,
        saltB64: "ABEiM0RVZneImaq7zN3u/w==",
        ivB64: "ECAwQFBgcICQoLDA",
        ciphertextB64:
          "J5wJIxlBa5ZrZ1KmNuHXNPW4x2E+O2JlwywCiJLOJmWDw8LH8igPAS+OjGblKYTvUvPfPIxrMz7VIW6982FmEdX/JdukMxOQPWvrLIpjsuKUqOtSFITSa/vRKUTFwfnLsyW4a/k9AAC4+uv+VgPmcN0chfvzqY/g6rd5mudu9roQP5FYLCiUQtu1IpPmtybWfB4BEW2rs9321k9PZl4EwQsOpiOjkgUT9OS7sQNfJ7NMa/czIqkSelLT47XbK4JgxaqROfX+WDl/whzNHk7YztflGsRhli4l86yi8LsPb8k=",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    });

    const restored = await restoreFromEncryptedBackupJson(
      GOLDEN_FIXTURE_JSON,
      "sealnet-golden-test-v1"
    );
    expect(restored.wallet.address).toBe("SRkBstDsaqnjsRkH7zDsM145gv2trs3Spc");
    expect(restored.wallet.secret).toBe(
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"
    );
    expect(restored.backup?.schemaVersion).toBe(1);
  });

  it("rejects tampered backups, wrong passwords, fingerprint mismatches, corrupted read-backs, and invalid mnemonics", async () => {
    const phrase = generateMnemonic12();
    const walletA = deriveWalletFromMnemonic(phrase);
    const walletB = deriveWalletFromMnemonic(generateMnemonic12());
    const password = "CorrectHorseBattery!";

    const vaultA = await encryptWalletSecret(
      {
        kind: "mnemonic",
        secret: phrase,
        address: walletA.address,
        derivationPath: walletA.derivationPath,
      },
      password,
      10_000
    );
    const validJson = buildEncryptedBackupPayload(vaultA);

    // 1. Wrong password
    await expect(
      restoreFromEncryptedBackupJson(validJson, "WrongPassword!99")
    ).rejects.toThrow(/Incorrect password/i);

    // 2. 1-byte flipped ciphertext -> AES-GCM authentication failure
    const parsedForBitFlip = JSON.parse(validJson);
    const ctBytes = Buffer.from(parsedForBitFlip.vault.ciphertextB64, "base64");
    ctBytes[5] ^= 0xff;
    parsedForBitFlip.vault.ciphertextB64 = ctBytes.toString("base64");
    await expect(
      restoreFromEncryptedBackupJson(JSON.stringify(parsedForBitFlip), password)
    ).rejects.toThrow(/Incorrect password or corrupted/i);

    // 3. Truncated / malformed JSON
    await expect(
      restoreFromEncryptedBackupJson(validJson.slice(0, 80), password)
    ).rejects.toThrow(/malformed or truncated/i);

    // 4a. Mismatched outer address fingerprint
    const outerMismatch = JSON.parse(validJson);
    outerMismatch.address = walletB.address;
    await expect(
      restoreFromEncryptedBackupJson(JSON.stringify(outerMismatch), password)
    ).rejects.toThrow(/fingerprint mismatch/i);

    // 4b. Swapped vault.address against valid ciphertext belonging to walletA
    const innerMismatch = JSON.parse(validJson);
    innerMismatch.address = walletB.address;
    innerMismatch.vault.address = walletB.address;
    await expect(
      restoreFromEncryptedBackupJson(JSON.stringify(innerMismatch), password)
    ).rejects.toThrow(/fingerprint mismatch/i);

    // 5. Post-export read-back verification catches corrupted USB/disk write
    await expect(
      exportEncryptedBackupToFile(vaultA, {
        password,
        expectedAddress: walletA.address,
        customWriteAndReadBack: async (_name, payload) => ({
          saved: true,
          path: "F:\\bad-usb.json",
          readBackJson: payload.slice(0, payload.length - 12),
        }),
      })
    ).rejects.toThrow(/malformed or truncated/i);

    // 6. Messy valid vs invalid BIP-39 12-word diagnostics
    expect(diagnoseMnemonicPhrase("one two three").error).toMatch(/12 or 24 words/i);
    expect(
      diagnoseMnemonicPhrase(
        "notabipword abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"
      ).error
    ).toMatch(/Unknown recovery word/i);
    expect(
      diagnoseMnemonicPhrase(
        "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon"
      ).error
    ).toMatch(/checksum/i);
    expect(
      diagnoseMnemonicPhrase(`  ${phrase.toUpperCase().replace(/ /g, "\n  ")}  `).valid
    ).toBe(true);
  });

  it("restores legacy pre-patch .sealnet-backup.json files without top-level schemaVersion/kdf/cipher", async () => {
    const phrase = generateMnemonic12();
    const wallet = deriveWalletFromMnemonic(phrase);
    const password = "LegacyBackupPass!1";
    const legacyVault = await encryptWalletSecret(
      {
        kind: "mnemonic",
        secret: phrase,
        address: wallet.address,
        derivationPath: wallet.derivationPath,
      },
      password,
      10_000
    );
    const legacyBackupJson = JSON.stringify({
      format: "sealnet-encrypted-backup-v1",
      network: "SealNet Mainnet",
      exportedAt: "2026-06-01T12:00:00.000Z",
      note: "Legacy pre-patch USB backup",
      vault: legacyVault,
    });

    const parsed = parseEncryptedBackupDocument(legacyBackupJson);
    expect(parsed.vault.version).toBe(1);
    expect(parsed.vault.address).toBe(wallet.address);

    const restored = await restoreFromEncryptedBackupJson(
      legacyBackupJson,
      password
    );
    expect(restored.wallet.address).toBe(wallet.address);
    expect(restored.wallet.wif).toBe(wallet.wif);
    expect(restored.wallet.secret).toBe(phrase);
  });

  it("formats network hashrate dynamically across H/s, kH/s, MH/s, GH/s, TH/s, and PH/s", () => {
    expect(formatDynamicHashrateFromMh(0)).toBe("—");
    expect(formatDynamicHashrateFromMh(0.0005)).toBe("500 H/s");
    expect(formatDynamicHashrateFromMh(0.5)).toBe("500.00 kH/s");
    expect(formatDynamicHashrateFromMh(124.83)).toBe("124.83 MH/s");
    expect(formatDynamicHashrateFromMh(4670.43)).toBe("4.67 GH/s");
    expect(formatDynamicHashrateFromMh(2_500_000)).toBe("2.50 TH/s");
    expect(formatDynamicHashrateFromMh(1_250_000_000)).toBe("1.25 PH/s");
  });

  it("broadcastSignedTransaction sends { hex } without duplicating payload, parses { txid }, and strips HTML error pages", async () => {
    const expectedTxid = "ab".repeat(32);
    const spy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementationOnce(async (_url, init) => {
        const rawBody = String(init?.body ?? "{}");
        const body = JSON.parse(rawBody) as Record<string, string>;
        expect(body).toEqual({ hex: "02000000deadbeef" });
        expect(rawBody.length).toBeLessThan(64);
        return new Response(JSON.stringify({ txid: expectedTxid }), { status: 200 });
      })
      .mockImplementationOnce(async () => {
        return new Response(
          "<!DOCTYPE html><html><body><pre>Cannot POST /api/tx/broadcast</pre></body></html>",
          { status: 404 }
        );
      })
      .mockImplementationOnce(async () => {
        return new Response(
          JSON.stringify({ error: "min relay fee not met" }),
          { status: 400 }
        );
      });

    try {
      const ok = await broadcastSignedTransaction("02000000deadbeef", DEFAULT_CONFIG);
      expect(ok.txid).toBe(expectedTxid);

      await expect(
        broadcastSignedTransaction("02000000deadbeef", DEFAULT_CONFIG)
      ).rejects.toThrow(/endpoint is unavailable.*404/i);

      await expect(
        broadcastSignedTransaction("02000000deadbeef", DEFAULT_CONFIG)
      ).rejects.toThrow(/min relay fee not met/);
    } finally {
      spy.mockRestore();
    }
  });

  it("keeps optimistic pending Sent transactions across unconfirmed background syncs and replaces them once confirmed", () => {
    const addr = "STi1mhSZ9meeJXWrkrGPE25wygb1x5MjGb";
    const pendingTxid = "fe".repeat(32);
    const confirmedTxid = "12".repeat(32);

    const prevWithOptimistic: WalletExplorerState = {
      address: addr,
      balanceSlnt: 100,
      receivedSlnt: 100,
      sentSlnt: 0,
      sealgoldBalance: 0,
      assetBalances: [],
      utxos: [],
      txCount: 2,
      blockHeight: 25000,
      explorerReachable: true,
      lastSyncedAt: new Date().toISOString(),
      transactions: [
        {
          txid: pendingTxid,
          time: 1797800100,
          confirmations: 0,
          slntDelta: -10.01,
          kind: "Sent",
        },
        {
          txid: confirmedTxid,
          time: 1797800000,
          confirmations: 5,
          slntDelta: 50,
          kind: "Mining Reward",
        },
      ],
    };

    // Unconfirmed sync before block confirmation: mempool txid isn't in explorer yet, so pending Sent stays at top
    const mempoolSync: WalletExplorerState = {
      ...prevWithOptimistic,
      txCount: 1,
      transactions: [
        {
          txid: confirmedTxid,
          time: 1797800000,
          confirmations: 6,
          slntDelta: 50,
          kind: "Mining Reward",
        },
      ],
    };
    const mergedPending = mergeWalletExplorerState(prevWithOptimistic, mempoolSync);
    expect(mergedPending?.transactions[0].txid).toBe(pendingTxid);
    expect(mergedPending?.transactions[0].confirmations).toBe(0);
    expect(mergedPending?.transactions[0].kind).toBe("Sent");

    // Once mined into a block, explorer returns confirmation=1 and overwrites the pending row
    const confirmedSync: WalletExplorerState = {
      ...mempoolSync,
      txCount: 2,
      transactions: [
        {
          txid: pendingTxid,
          height: 25001,
          time: 1797800120,
          confirmations: 1,
          slntDelta: -10.01,
          kind: "Sent",
        },
        ...mempoolSync.transactions,
      ],
    };
    const mergedConfirmed = mergeWalletExplorerState(mergedPending, confirmedSync);
    expect(mergedConfirmed?.transactions[0].txid).toBe(pendingTxid);
    expect(mergedConfirmed?.transactions[0].confirmations).toBe(1);
    expect(mergedConfirmed?.transactions[0].height).toBe(25001);
  });

  it("never evicts older Sent transactions when >200 mining payouts arrive and persists Sent history across restarts", async () => {
    const addr = "STi1mhSZ9meeJXWrkrGPE25wygb1x5MjGb";
    const sentTxid = "0a0ac1c02571dd9e05a30141209f3c86b407d3282a6190d34d646d942f444950";

    // Build 220 newer Mining Reward rows + 1 older Sent row
    const payouts: WalletTxHistoryItem[] = Array.from({ length: 220 }, (_, idx) => ({
      txid: idx.toString(16).padStart(64, "a"),
      height: 25400 + idx,
      time: 1797810000 + idx * 60,
      confirmations: 220 - idx,
      slntDelta: 0.25,
      kind: "Mining Reward",
    }));
    const oldSent: WalletTxHistoryItem = {
      txid: sentTxid,
      height: 24820,
      time: 1797803095,
      confirmations: 799,
      slntDelta: -1.00452,
      kind: "Sent",
    };

    const retained = retainTransactionsWithSent([oldSent, ...payouts], 25620);
    expect(retained.some((t) => t.txid === sentTxid && t.kind === "Sent")).toBe(true);
    expect(retained.find((t) => t.txid === sentTxid)?.confirmations).toBe(801);

    // Simulate localStorage persistence across app restarts where /api/search/:addr only returns newer payouts
    const memStore = new Map<string, string>();
    const prevStorage = (globalThis as { localStorage?: Storage }).localStorage;
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (k: string) => memStore.get(k) ?? null,
        setItem: (k: string, v: string) => {
          memStore.set(k, String(v));
        },
        removeItem: (k: string) => {
          memStore.delete(k);
        },
      } as Partial<Storage>,
    });

    clearConfirmedTxCache();
    clearPersistedWalletTransactions(addr);

    const newerPayoutTxid = "1a9346d3622398b008d457cc6cacd3b3a8fe1f58fbc6a7a5fb4d8a9a9e51750a";
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.endsWith("/api/overview")) {
          return new Response(JSON.stringify({ height: 25609 }), { status: 200 });
        }
        if (url.endsWith(`/api/search/${addr}`)) {
          // Simulate explorer returning only a newer txid (old Sent tx fell outside slice)
          return new Response(
            JSON.stringify({
              type: "address",
              data: {
                address: addr,
                balance: { balance: 100_000_000, received: 200_000_000 },
                assets: {},
                txids: [newerPayoutTxid],
              },
            }),
            { status: 200 }
          );
        }
        if (url.endsWith(`/api/search/${newerPayoutTxid}`)) {
          return new Response(
            JSON.stringify({
              type: "tx",
              data: {
                txid: newerPayoutTxid,
                blockheight: 25607,
                confirmations: 3,
                time: 1797850366,
                vin: [{ coinbase: "03" }],
                vout: [{ value: 0.25, n: 0, scriptPubKey: { addresses: [addr] } }],
              },
            }),
            { status: 200 }
          );
        }
        if (url.endsWith(`/api/search/${sentTxid}`)) {
          return new Response(
            JSON.stringify({
              type: "tx",
              data: {
                txid: sentTxid,
                blockheight: 24820,
                confirmations: 790,
                time: 1797803095,
                vin: [{ address: addr, value: 1729.4711615 }],
                vout: [
                  {
                    value: 1,
                    n: 0,
                    scriptPubKey: { addresses: ["SZmAw4LQzQhtAec4fpp1yuyk7unXt4FJcN"] },
                  },
                  {
                    value: 1728.4666415,
                    n: 1,
                    scriptPubKey: { addresses: [addr] },
                  },
                ],
              },
            }),
            { status: 200 }
          );
        }
        return new Response("Not Found", { status: 404 });
      });

    try {
      // Save optimistic pending Sent tx right after broadcast (before closing app)
      const initialOptimistic: WalletExplorerState = {
        address: addr,
        balanceSlnt: 1,
        receivedSlnt: 2,
        sentSlnt: 1,
        sealgoldBalance: 0,
        assetBalances: [],
        utxos: [],
        txCount: 1,
        blockHeight: 24820,
        explorerReachable: true,
        lastSyncedAt: new Date().toISOString(),
        transactions: [
          {
            txid: sentTxid,
            time: 1797803090,
            confirmations: 0,
            slntDelta: -1.00452,
            kind: "Sent",
          },
        ],
      };
      mergeWalletExplorerState(null, initialOptimistic);

      // Simulate app restart (`previousState = null`) after newer payouts pushed sentTxid off explorer slice
      const restarted = await fetchWalletExplorerState(addr, DEFAULT_CONFIG);
      const sentRows = filterWalletTransactions(restarted.transactions, {
        type: "sent",
        status: "all",
        asset: "all",
        search: "",
      });
      expect(sentRows).toHaveLength(1);
      expect(sentRows[0].txid).toBe(sentTxid);
      expect(sentRows[0].height).toBe(24820);
      expect(sentRows[0].confirmations).toBe(790);
      expect(readPersistedWalletTransactions(addr).some((t) => t.txid === sentTxid)).toBe(true);
    } finally {
      fetchSpy.mockRestore();
      clearConfirmedTxCache();
      clearPersistedWalletTransactions(addr);
      if (prevStorage === undefined) {
        delete (globalThis as { localStorage?: Storage }).localStorage;
      } else {
        Object.defineProperty(globalThis, "localStorage", {
          configurable: true,
          value: prevStorage,
        });
      }
    }
  });

  it("saves, updates labels, persists, and removes labeled addresses in the Address Book", () => {
    const poolFeeAddr = "SZmAw4LQzQhtAec4fpp1yuyk7unXt4FJcN";
    const coldAddr = "STi1mhSZ9meeJXWrkrGPE25wygb1x5MjGb";

    expect(() =>
      upsertSavedAddress([], { label: "", address: poolFeeAddr })
    ).toThrow(/label/i);
    expect(() =>
      upsertSavedAddress([], { label: "Bad", address: "1BitcoinInvalid" })
    ).toThrow(/valid SealNet/i);

    let list = upsertSavedAddress([], {
      label: "Pool Fee",
      address: poolFeeAddr,
    });
    list = upsertSavedAddress(list, {
      label: "Cold Vault",
      address: coldAddr,
    });
    expect(list).toHaveLength(2);
    expect(findSavedAddressLabel(list, poolFeeAddr)).toBe("Pool Fee");

    // Re-saving an existing address updates its label without creating a duplicate
    list = upsertSavedAddress(list, {
      label: "SealNet Infra",
      address: poolFeeAddr,
    });
    expect(list).toHaveLength(2);
    expect(findSavedAddressLabel(list, poolFeeAddr)).toBe("SealNet Infra");

    const memStore = new Map<string, string>();
    const prevStorage = (globalThis as { localStorage?: Storage }).localStorage;
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (k: string) => memStore.get(k) ?? null,
        setItem: (k: string, v: string) => {
          memStore.set(k, String(v));
        },
        removeItem: (k: string) => {
          memStore.delete(k);
        },
      } as Partial<Storage>,
    });

    try {
      writeSavedAddresses(list);
      const reloaded = readSavedAddresses();
      expect(reloaded).toHaveLength(2);
      expect(findSavedAddressLabel(reloaded, coldAddr)).toBe("Cold Vault");

      const afterDelete = removeSavedAddress(reloaded, coldAddr);
      writeSavedAddresses(afterDelete);
      expect(readSavedAddresses()).toHaveLength(1);
      expect(findSavedAddressLabel(readSavedAddresses(), coldAddr)).toBeUndefined();
    } finally {
      if (prevStorage === undefined) {
        delete (globalThis as { localStorage?: Storage }).localStorage;
      } else {
        Object.defineProperty(globalThis, "localStorage", {
          configurable: true,
          value: prevStorage,
        });
      }
    }
  });

  it("classifies transaction settlement badges including Completed once required confirmations finish", () => {
    expect(getTxSettlementStatus({ kind: "Sent", confirmations: 0 })).toMatchObject({
      stage: "pending",
      badgeLabel: "Pending",
      detailLabel: "Pending",
    });
    expect(getTxSettlementStatus({ kind: "Sent", confirmations: 2 })).toMatchObject({
      stage: "confirming",
      badgeLabel: "Confirming (2/6)",
      detailLabel: "Confirmed (2)",
    });
    expect(getTxSettlementStatus({ kind: "Sent", confirmations: 6 })).toMatchObject({
      stage: "completed",
      badgeLabel: "Completed",
      detailLabel: "Confirmed (6)",
    });
    expect(getTxSettlementStatus({ kind: "Received", confirmations: 12 })).toMatchObject({
      stage: "completed",
      badgeLabel: "Completed",
      detailLabel: "Confirmed (12)",
    });
    expect(
      getTxSettlementStatus({ kind: "Mining Reward", confirmations: 45 })
    ).toMatchObject({
      stage: "immature",
      badgeLabel: "Immature (45/100)",
      detailLabel: "Confirmed (45)",
    });
    expect(
      getTxSettlementStatus({ kind: "Mining Reward", confirmations: 100 })
    ).toMatchObject({
      stage: "completed",
      badgeLabel: "Completed",
      detailLabel: "Confirmed (100)",
    });
  });
});
