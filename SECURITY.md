# Security Policy

## Self-Custody & Key Storage Architecture

**SealNet Desktop** is a 100% non-custodial wallet and local miner controller:

1. **Local Entropy & Key Derivation:**
   - 12-word and 24-word BIP39 mnemonics are generated locally on your device using WebCrypto CSPRNG (`crypto.getRandomValues`) via `@scure/bip39`.
   - Keys are derived offline via `@scure/bip32` and `bitcoinjs-lib` using SealNet mainnet parameters (`pubKeyHash: 63`, `wif: 128`).
2. **Encryption at Rest:**
   - Recovery phrases and WIF private keys are encrypted locally using **AES-256-GCM** with a per-vault random 16-byte salt, random 12-byte IV, and **PBKDF2-SHA256** (600,000 iterations) key derivation from your user password.
   - In the Tauri desktop runtime, encrypted vault blobs are stored in the OS user app-data directory and can optionally store/retrieve an unlock key wrap via the native OS Keychain (`keyring` crate on Windows Credential Manager / Linux Secret Service).
3. **Offline Signing:**
   - All transactions are constructed and signed **100% locally offline**. Only the signed raw transaction hex is transmitted to the configured public broadcast endpoint (`POST /api/tx/broadcast`).
   - Private keys, mnemonics, and passwords are never sent to any external server, analytics service, or telemetry endpoint.
4. **Zero Hardcoded Secrets:**
   - All explorer, pool, and Stratum endpoints live in `config.json` and can be pointed to your own self-hosted SealNet node/explorer.

## Supported Versions

| Version | Supported |
| ------- | --------- |
| 1.0.x   | Yes       |

## Reporting a Vulnerability

If you discover a security vulnerability in SealNet Desktop (cryptography, key storage, IPC boundary, or miner process spawning), please **do not** open a public GitHub issue.

Instead, report it privately via:
- **Email:** `security@sealnetchain.tech` or `support@sealnetchain.tech`
- **Include:** Steps to reproduce, affected version/platform, and potential impact.

We acknowledge valid security reports within 48 hours and coordinate responsible disclosure prior to releasing a patch and updated SHA-256 checksums.
