# SealNet Desktop (`sealnet-desktop`)

Open-source, non-custodial **Self-Custody Wallet (`$SLNT` + `SEALGOLD`)** and **1-Click KAWPOW Easy Miner** built with **Tauri v2 + React 19 + TypeScript + Tailwind CSS v4**.

Designed so home PC users can create an `S...` wallet and start mining `$SLNT` on `stratum+tcp://stratum.sealnetchain.tech:3333` in under 60 seconds.

---

## Features

### 1. Self-Custody Wallet (`$SLNT` + `SEALGOLD`)
- **Create New Wallet:** 12-word BIP39 mnemonic (`@scure/bip39`), interactive 3-word backup verification, local password encryption (PBKDF2-SHA256 + AES-256-GCM + OS keychain integration), `S...` receive address (`pubKeyHash: 63`, `wif: 128`), QR code, and 1-click copy.
- **Import Wallet:** Restore from 12/24-word BIP39 mnemonic or WIF private key.
- **Dual-Asset Balances & Transfers:** Fetches UTXOs, `$SLNT` balance, `SEALGOLD` balance, and tx history from configurable public explorer endpoints (`https://explorer.sealnetchain.tech`).
- **100% Local Offline Signing:** Builds and signs transactions locally via `@scure/bip32` + `bitcoinjs-lib` and broadcasts raw hex via `POST /api/tx/broadcast`.

### 2. 1-Click Easy Miner (Auto GPU Detection + Live Telemetry)
- **Auto GPU Detection:** Detects discrete NVIDIA & AMD GPUs (`nvidia-smi`, WMI `Win32_VideoController`, Linux `/sys/class/drm`), showing Brand, Exact Model Name, VRAM (GB), and Driver Version while ignoring integrated GPUs `< 3 GB` VRAM.
- **Optimal KAWPOW Backend Auto-Selection:**
  - **NVIDIA-only:** `rigel -a kawpow -o stratum+tcp://stratum.sealnetchain.tech:3333 -u <WALLET>.<WORKER> -p x`
  - **AMD-only:** `teamredminer -a kawpow -o stratum+tcp://stratum.sealnetchain.tech:3333 -u <WALLET>.<WORKER> -p x`
  - **Mixed NVIDIA + AMD:** `bzminer -a kawpow -w <WALLET>.<WORKER> -p stratum+tcp://stratum.sealnetchain.tech:3333`
- **Live GPU Telemetry (2s polling):** Core Load (%), VRAM Load (%), GPU Temp (°C), Power Draw (W), Fan Speed (%), Live Hashrate (MH/s), and Accepted/Rejected Shares.
- **Intensity Presets & Game Guard:** `Eco / Quiet`, `Balanced`, `Max Performance`, plus **Pause While Gaming** auto-pause/resume.
- **Live Mined `$SLNT` Tracker:** Polls `https://pool.sealnetchain.tech/api/miner/<WALLET>` and `/api/stats` for Estimated Daily Earnings (`SLNT/day`), Unpaid Pool Balance, and Confirmed Payouts.

---

## Configuration (`config.json`)

All endpoints, network bytes, and miner binary paths live in [`config.json`](./config.json) with **zero hardcoded secrets or server credentials**.

## Development

### Prerequisites
- Node.js 20+
- Rust (`rustup`) & Tauri v2 system dependencies (for native desktop builds)

### Commands
```bash
# Install dependencies
npm install

# Run unit tests (wallet crypto, tx builder, miner selector, config)
npm test

# Run frontend in browser dev mode
npm run dev

# Build frontend bundle
npm run build

# Run full Tauri v2 desktop app in dev mode (requires Rust)
npm run tauri dev

# Build distributable Windows/Linux installers (requires Rust)
npm run tauri build
```

## Miner Binaries Placement
Place verified open-source/official KAWPOW miner binaries in the paths configured in `config.json` (or bundle them into `src-tauri/miners/`):
- `miners/rigel/rigel.exe` (or `rigel` on Linux)
- `miners/teamredminer/teamredminer.exe` (or `teamredminer` on Linux)
- `miners/bzminer/bzminer.exe` (or `bzminer` on Linux)

## License

Released under the [MIT License](./LICENSE).
