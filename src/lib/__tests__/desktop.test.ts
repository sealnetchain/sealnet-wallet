import * as bitcoin from "bitcoinjs-lib";
import * as ecc from "@bitcoinerlab/secp256k1";
import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, migrateStratumUrl } from "../config";
import { decryptWalletSecret, encryptWalletSecret } from "../crypto-vault";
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

  it("validates SealNet mainnet S-addresses and rejects other prefixes", () => {
    expect(isValidSealNetAddress("SX1rduv66snXwvwqeeaRBMcWRdwCZLYW1V")).toBe(
      true
    );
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
      extraFlags: "--api-bind 0.0.0.0:9999 --on-crash calc.exe --cclock 100 ;whoami",
    });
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
});
