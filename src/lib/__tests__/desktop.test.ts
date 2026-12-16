import * as bitcoin from "bitcoinjs-lib";
import * as ecc from "@bitcoinerlab/secp256k1";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_CONFIG, migrateStratumUrl } from "../config";
import { decryptWalletSecret, encryptWalletSecret } from "../crypto-vault";
import {
  clearConfirmedTxCache,
  fetchLiveNetworkOverview,
  fetchWalletExplorerState,
  filterWalletTransactions,
  mergeWalletExplorerState,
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
  generateMnemonic12,
  isValidSealNetAddress,
  validateMnemonicPhrase,
} from "../sealnet-network";
import {
  buildAndSignAssetTransaction,
  buildAndSignSlntTransaction,
  estimateAssetOutputBytes,
  estimateMaxSendableSlnt,
  estimateTxSize,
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

  it("enforces Core v1.0.3 100-block coinbase maturity and confirmation filters", () => {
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
});
