import "./buffer-polyfill";
import * as bitcoin from "bitcoinjs-lib";
import * as ecc from "@bitcoinerlab/secp256k1";
import { ECPairFactory } from "ecpair";
import { HDKey } from "@scure/bip32";
import {
  generateMnemonic,
  mnemonicToSeedSync,
  validateMnemonic,
} from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english";
import { DEFAULT_CONFIG } from "./config";

bitcoin.initEccLib(ecc);
export const ECPair = ECPairFactory(ecc);

export const SATOSHIS_PER_COIN = DEFAULT_CONFIG.network.satoshisPerCoin;

export const SEALNET_NETWORK: bitcoin.Network = {
  messagePrefix: "\x18SealNet Signed Message:\n",
  bech32: "slnt",
  bip32: {
    public: 0x0488b21e,
    private: 0x0488ade4,
  },
  pubKeyHash: DEFAULT_CONFIG.network.pubKeyHash, // 63 (0x3f) -> 'S...'
  scriptHash: DEFAULT_CONFIG.network.scriptHash, // 122 (0x7a)
  wif: DEFAULT_CONFIG.network.wif, // 128 (0x80)
};

// Optional alternate WIF prefix (128 + pubKeyHash = 191) accepted on import
const SEALNET_ALT_WIF_NETWORK: bitcoin.Network = {
  ...SEALNET_NETWORK,
  wif: (DEFAULT_CONFIG.network.wif + DEFAULT_CONFIG.network.pubKeyHash) & 0xff,
};

export interface DerivedWallet {
  address: string;
  wif: string;
  publicKeyHex: string;
  derivationPath?: string;
}

export function generateMnemonic12(): string {
  return generateMnemonic(wordlist, 128);
}

const BIP39_WORD_SET = new Set(wordlist);

export interface MnemonicDiagnostic {
  valid: boolean;
  normalized: string;
  error?: string;
}

export function normalizeMnemonic(phrase: string): string {
  return phrase.trim().toLowerCase().replace(/\s+/g, " ");
}

export function diagnoseMnemonicPhrase(phrase: string): MnemonicDiagnostic {
  const normalized = normalizeMnemonic(phrase);
  if (!normalized) {
    return {
      valid: false,
      normalized,
      error: "Enter your 12 or 24 BIP-39 recovery words.",
    };
  }
  const words = normalized.split(" ");
  if (words.length !== 12 && words.length !== 24) {
    return {
      valid: false,
      normalized,
      error: `Recovery phrase must contain 12 or 24 words (found ${words.length}).`,
    };
  }
  const unknownWords = words.filter((w) => !BIP39_WORD_SET.has(w));
  if (unknownWords.length > 0) {
    const sample = unknownWords.slice(0, 3).join(", ");
    return {
      valid: false,
      normalized,
      error: `Unknown recovery word(s): ${sample}. Please check spelling.`,
    };
  }
  if (!validateMnemonic(normalized, wordlist)) {
    return {
      valid: false,
      normalized,
      error:
        "Invalid recovery phrase checksum. One or more words may be out of order or mistyped.",
    };
  }
  return { valid: true, normalized };
}

export function validateMnemonicPhrase(phrase: string): boolean {
  return diagnoseMnemonicPhrase(phrase).valid;
}

export function deriveWalletFromMnemonic(
  mnemonic: string,
  derivationPath = DEFAULT_CONFIG.network.derivationPath
): DerivedWallet {
  const check = diagnoseMnemonicPhrase(mnemonic);
  if (!check.valid) {
    throw new Error(
      check.error || "Invalid BIP39 recovery phrase. Please check all words."
    );
  }
  const normalized = check.normalized;

  const seed = mnemonicToSeedSync(normalized);
  const root = HDKey.fromMasterSeed(seed);
  const child = root.derive(derivationPath);

  if (!child.privateKey) {
    throw new Error("Unable to derive private key from BIP32 path.");
  }

  const keyPair = ECPair.fromPrivateKey(Buffer.from(child.privateKey), {
    network: SEALNET_NETWORK,
    compressed: true,
  });

  const payment = bitcoin.payments.p2pkh({
    pubkey: Buffer.from(keyPair.publicKey),
    network: SEALNET_NETWORK,
  });

  if (!payment.address || !payment.address.startsWith("S")) {
    throw new Error("Derived address does not match SealNet S-prefix.");
  }

  return {
    address: payment.address,
    wif: keyPair.toWIF(),
    publicKeyHex: Buffer.from(keyPair.publicKey).toString("hex"),
    derivationPath,
  };
}

export function deriveWalletFromWif(rawWif: string): DerivedWallet {
  const trimmed = rawWif.trim();
  if (!trimmed) {
    throw new Error("Please enter a WIF private key.");
  }

  let keyPair;
  try {
    keyPair = ECPair.fromWIF(trimmed, [SEALNET_NETWORK, SEALNET_ALT_WIF_NETWORK]);
  } catch {
    throw new Error(
      "Invalid WIF private key for SealNet mainnet (expected Base58Check WIF)."
    );
  }

  // Re-encode WIF using canonical SEALNET_NETWORK
  const canonicalPair = ECPair.fromPrivateKey(
    Buffer.from(keyPair.privateKey!),
    {
      network: SEALNET_NETWORK,
      compressed: keyPair.compressed,
    }
  );

  const payment = bitcoin.payments.p2pkh({
    pubkey: Buffer.from(canonicalPair.publicKey),
    network: SEALNET_NETWORK,
  });

  if (!payment.address || !payment.address.startsWith("S")) {
    throw new Error("Derived address does not start with 'S'.");
  }

  return {
    address: payment.address,
    wif: canonicalPair.toWIF(),
    publicKeyHex: Buffer.from(canonicalPair.publicKey).toString("hex"),
  };
}

export function isValidSealNetAddress(address: string): boolean {
  if (!address || /\s/.test(address)) {
    return false;
  }
  try {
    const decoded = bitcoin.address.fromBase58Check(address);
    return (
      decoded.version === SEALNET_NETWORK.pubKeyHash ||
      decoded.version === SEALNET_NETWORK.scriptHash
    );
  } catch {
    return false;
  }
}

export function pickVerificationIndices(wordCount = 12, pickCount = 3): number[] {
  const indices: number[] = [];
  const random = new Uint32Array(wordCount);
  globalThis.crypto.getRandomValues(random);
  const pool = Array.from({ length: wordCount }, (_, idx) => idx);
  for (let i = pool.length - 1; i > 0; i--) {
    const j = random[i] % (i + 1);
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  for (let i = 0; i < Math.min(pickCount, pool.length); i++) {
    indices.push(pool[i]);
  }
  return indices.sort((a, b) => a - b);
}
