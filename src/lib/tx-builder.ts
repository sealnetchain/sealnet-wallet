import "./buffer-polyfill";
import * as bitcoin from "bitcoinjs-lib";
import { DEFAULT_CONFIG } from "./config";
import {
  ECPair,
  SATOSHIS_PER_COIN,
  SEALNET_NETWORK,
  isValidSealNetAddress,
} from "./sealnet-network";

export interface ExplorerUtxo {
  address: string;
  txid: string;
  outputIndex: number;
  script: string;
  satoshis: number;
  height: number;
  assetName?: string;
  amount?: number;
}

export interface SignedTransactionResult {
  rawHex: string;
  txid: string;
  feeSlnt: number;
  feeSat: number;
  sizeBytes: number;
  inputCount: number;
  outputCount: number;
  asset: string;
  amountSent: number;
  toAddress: string;
}

const OP_RVN_ASSET = 0xc0;
const TXID_HEX_RE = /^[0-9a-fA-F]{64}$/;
const MAX_SAFE_SATOSHIS = 21_000_000_000 * SATOSHIS_PER_COIN;

function toSatoshis(amount: number): number {
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error("Amount must be greater than zero.");
  }
  const sat = Math.round(amount * SATOSHIS_PER_COIN);
  if (!Number.isSafeInteger(sat) || sat <= 0 || sat > MAX_SAFE_SATOSHIS) {
    throw new Error("Amount exceeds safe integer bounds.");
  }
  return sat;
}

function assertValidFeeRate(feeRateSatPerByte: number): void {
  if (
    !Number.isFinite(feeRateSatPerByte) ||
    feeRateSatPerByte <= 0 ||
    feeRateSatPerByte > 1_000_000
  ) {
    throw new Error("Invalid fee rate.");
  }
}

function assertValidUtxoRef(utxo: ExplorerUtxo): void {
  if (!TXID_HEX_RE.test(utxo.txid)) {
    throw new Error("Invalid UTXO transaction ID format.");
  }
  if (!Number.isInteger(utxo.outputIndex) || utxo.outputIndex < 0) {
    throw new Error("Invalid UTXO output index.");
  }
}

function estimateTxSize(inputCount: number, outputCount: number): number {
  return inputCount * 148 + outputCount * 34 + 10;
}

function buildP2pkhScript(address: string): Buffer {
  const output = bitcoin.address.toOutputScript(address, SEALNET_NETWORK);
  return Buffer.from(output);
}

/**
 * Encodes a Ravencoin/SealNet OP_RVN_ASSET transfer scriptPubKey:
 * <P2PKH> OP_RVN_ASSET <push("rvn" + "t" + len(name) + name + uint64_le(satoshis))>
 */
function buildAssetTransferScript(
  toAddress: string,
  assetName: string,
  assetSatoshis: number
): Buffer {
  const p2pkh = buildP2pkhScript(toAddress);
  const nameBytes = Buffer.from(assetName, "ascii");
  if (nameBytes.length === 0 || nameBytes.length > 32) {
    throw new Error("Invalid SealNet asset name length.");
  }

  const amountBuf = Buffer.alloc(8);
  let val = BigInt(assetSatoshis);
  for (let i = 0; i < 8; i++) {
    amountBuf[i] = Number(val & 0xffn);
    val >>= 8n;
  }

  const payload = Buffer.concat([
    Buffer.from("rvn", "ascii"),
    Buffer.from("t", "ascii"),
    Buffer.from([nameBytes.length]),
    nameBytes,
    amountBuf,
  ]);

  const pushOp =
    payload.length < 0x4c
      ? Buffer.from([payload.length])
      : Buffer.from([0x4c, payload.length]);

  return Buffer.concat([p2pkh, Buffer.from([OP_RVN_ASSET]), pushOp, payload]);
}

function signLegacyTransactionInputs(
  tx: bitcoin.Transaction,
  selectedUtxos: ExplorerUtxo[],
  fromAddress: string,
  wif: string
): void {
  const keyPair = ECPair.fromWIF(wif, SEALNET_NETWORK);
  const pubkey = Buffer.from(keyPair.publicKey);
  const fallbackScript = buildP2pkhScript(fromAddress);

  for (let i = 0; i < selectedUtxos.length; i++) {
    const utxo = selectedUtxos[i];
    const prevOutScript =
      utxo.script && /^[0-9a-fA-F]+$/.test(utxo.script)
        ? Buffer.from(utxo.script, "hex")
        : fallbackScript;

    // For OP_RVN_ASSET outputs, the locking prefix before OP_RVN_ASSET is standard P2PKH
    const assetOpIdx = prevOutScript.indexOf(OP_RVN_ASSET);
    const signingScript =
      assetOpIdx >= 25 && prevOutScript[0] === 0x76
        ? prevOutScript.subarray(0, assetOpIdx)
        : prevOutScript;

    const sighash = tx.hashForSignature(
      i,
      signingScript,
      bitcoin.Transaction.SIGHASH_ALL
    );
    const rawSig = Buffer.from(keyPair.sign(sighash));
    const sigWithType = bitcoin.script.signature.encode(
      rawSig,
      bitcoin.Transaction.SIGHASH_ALL
    );

    const scriptSig = bitcoin.script.compile([sigWithType, pubkey]);
    tx.setInputScript(i, Buffer.from(scriptSig));
  }
}

export function buildAndSignSlntTransaction(params: {
  utxos: ExplorerUtxo[];
  fromAddress: string;
  toAddress: string;
  amountSlnt: number;
  wif: string;
  feeRateSatPerByte?: number;
}): SignedTransactionResult {
  const {
    utxos,
    fromAddress,
    toAddress,
    amountSlnt,
    wif,
    feeRateSatPerByte = DEFAULT_CONFIG.network.defaultFeeRateSatPerByte,
  } = params;

  if (!isValidSealNetAddress(fromAddress)) {
    throw new Error("Invalid sender S-address.");
  }
  if (!isValidSealNetAddress(toAddress)) {
    throw new Error("Recipient address must be a valid SealNet S-address.");
  }
  assertValidFeeRate(feeRateSatPerByte);

  const targetSat = toSatoshis(amountSlnt);
  const spendableSlnt = utxos
    .filter(
      (u) =>
        !u.assetName &&
        Number.isSafeInteger(u.satoshis) &&
        u.satoshis > 0 &&
        TXID_HEX_RE.test(u.txid) &&
        Number.isInteger(u.outputIndex) &&
        u.outputIndex >= 0
    )
    .sort((a, b) => b.satoshis - a.satoshis);

  if (spendableSlnt.length === 0) {
    throw new Error("No spendable SLNT UTXOs available for this address.");
  }

  const selected: ExplorerUtxo[] = [];
  let totalIn = 0;
  let estimatedFee = estimateTxSize(1, 2) * feeRateSatPerByte;

  for (const u of spendableSlnt) {
    selected.push(u);
    totalIn += u.satoshis;
    estimatedFee = estimateTxSize(selected.length, 2) * feeRateSatPerByte;
    if (totalIn >= targetSat + estimatedFee) {
      break;
    }
  }

  if (totalIn < targetSat + estimatedFee) {
    const maxAvail = Math.max(0, totalIn - estimatedFee) / SATOSHIS_PER_COIN;
    throw new Error(
      `Insufficient SLNT balance including network fee. Max sendable: ${maxAvail.toFixed(8)} SLNT.`
    );
  }

  const changeSat = totalIn - targetSat - estimatedFee;
  const hasChange = changeSat >= DEFAULT_CONFIG.network.dustThresholdSat;
  const finalFeeSat = hasChange ? estimatedFee : totalIn - targetSat;

  const tx = new bitcoin.Transaction();
  tx.version = 2;

  for (const u of selected) {
    assertValidUtxoRef(u);
    const txidBuf = Buffer.from(u.txid, "hex").reverse();
    tx.addInput(txidBuf, u.outputIndex);
  }

  tx.addOutput(buildP2pkhScript(toAddress), targetSat);
  if (hasChange) {
    tx.addOutput(buildP2pkhScript(fromAddress), changeSat);
  }

  signLegacyTransactionInputs(tx, selected, fromAddress, wif);

  const rawHex = tx.toHex();
  return {
    rawHex,
    txid: tx.getId(),
    feeSat: finalFeeSat,
    feeSlnt: finalFeeSat / SATOSHIS_PER_COIN,
    sizeBytes: tx.byteLength(),
    inputCount: selected.length,
    outputCount: tx.outs.length,
    asset: "SLNT",
    amountSent: amountSlnt,
    toAddress,
  };
}

export function buildAndSignAssetTransaction(params: {
  utxos: ExplorerUtxo[];
  fromAddress: string;
  toAddress: string;
  assetName: string;
  amountAsset: number;
  wif: string;
  feeRateSatPerByte?: number;
}): SignedTransactionResult {
  const {
    utxos,
    fromAddress,
    toAddress,
    assetName,
    amountAsset,
    wif,
    feeRateSatPerByte = DEFAULT_CONFIG.network.defaultFeeRateSatPerByte,
  } = params;

  if (!isValidSealNetAddress(fromAddress)) {
    throw new Error("Invalid sender S-address.");
  }
  if (!isValidSealNetAddress(toAddress)) {
    throw new Error("Recipient address must be a valid SealNet S-address.");
  }
  assertValidFeeRate(feeRateSatPerByte);

  const targetAssetSat = toSatoshis(amountAsset);
  const assetUtxos = utxos
    .filter(
      (u) =>
        u.assetName === assetName &&
        (u.amount ?? 0) > 0 &&
        TXID_HEX_RE.test(u.txid) &&
        Number.isInteger(u.outputIndex) &&
        u.outputIndex >= 0
    )
    .sort((a, b) => (b.amount ?? 0) - (a.amount ?? 0));

  if (assetUtxos.length === 0) {
    throw new Error(`No spendable ${assetName} UTXOs found on this address.`);
  }

  const selectedAssets: ExplorerUtxo[] = [];
  let assetInSat = 0;
  for (const u of assetUtxos) {
    selectedAssets.push(u);
    assetInSat += Math.round((u.amount ?? 0) * SATOSHIS_PER_COIN);
    if (assetInSat >= targetAssetSat) break;
  }

  if (assetInSat < targetAssetSat) {
    throw new Error(
      `Insufficient ${assetName} balance (${(assetInSat / SATOSHIS_PER_COIN).toFixed(8)} available).`
    );
  }

  const assetChangeSat = assetInSat - targetAssetSat;
  const outputCount = assetChangeSat > 0 ? 3 : 2; // asset out + optional asset change + SLNT change

  const slntUtxos = utxos
    .filter(
      (u) =>
        !u.assetName &&
        Number.isSafeInteger(u.satoshis) &&
        u.satoshis > 0 &&
        TXID_HEX_RE.test(u.txid) &&
        Number.isInteger(u.outputIndex) &&
        u.outputIndex >= 0
    )
    .sort((a, b) => b.satoshis - a.satoshis);

  const selectedSlnt: ExplorerUtxo[] = [];
  let slntInSat = 0;
  let estimatedFee =
    estimateTxSize(selectedAssets.length + 1, outputCount) * feeRateSatPerByte;

  for (const u of slntUtxos) {
    selectedSlnt.push(u);
    slntInSat += u.satoshis;
    estimatedFee =
      estimateTxSize(selectedAssets.length + selectedSlnt.length, outputCount) *
      feeRateSatPerByte;
    if (slntInSat >= estimatedFee) break;
  }

  if (slntInSat < estimatedFee) {
    throw new Error(
      `Insufficient SLNT gas to pay the network fee (${(estimatedFee / SATOSHIS_PER_COIN).toFixed(6)} SLNT needed).`
    );
  }

  const allInputs = [...selectedAssets, ...selectedSlnt];
  const slntChangeSat = slntInSat - estimatedFee;
  const hasSlntChange = slntChangeSat >= DEFAULT_CONFIG.network.dustThresholdSat;
  const finalFeeSat = hasSlntChange ? estimatedFee : slntInSat;

  const tx = new bitcoin.Transaction();
  tx.version = 2;

  for (const u of allInputs) {
    assertValidUtxoRef(u);
    tx.addInput(Buffer.from(u.txid, "hex").reverse(), u.outputIndex);
  }

  // Asset outputs carry 0 SLNT value in SealNet/Ravencoin UTXO protocol
  tx.addOutput(
    buildAssetTransferScript(toAddress, assetName, targetAssetSat),
    0
  );
  if (assetChangeSat > 0) {
    tx.addOutput(
      buildAssetTransferScript(fromAddress, assetName, assetChangeSat),
      0
    );
  }
  if (hasSlntChange) {
    tx.addOutput(buildP2pkhScript(fromAddress), slntChangeSat);
  }

  signLegacyTransactionInputs(tx, allInputs, fromAddress, wif);

  return {
    rawHex: tx.toHex(),
    txid: tx.getId(),
    feeSat: finalFeeSat,
    feeSlnt: finalFeeSat / SATOSHIS_PER_COIN,
    sizeBytes: tx.byteLength(),
    inputCount: allInputs.length,
    outputCount: tx.outs.length,
    asset: assetName,
    amountSent: amountAsset,
    toAddress,
  };
}
