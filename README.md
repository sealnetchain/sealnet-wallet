# SealNet Wallet & Cockpit

[![Latest Release](https://img.shields.io/github/v/release/sealnetchain/sealnet-wallet?style=flat-square&color=194232)](https://github.com/sealnetchain/sealnet-wallet/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-D4AF37.svg?style=flat-square)](LICENSE)
[![Platform](https://img.shields.io/badge/Platform-Windows%20x64-0078D6?style=flat-square)](https://github.com/sealnetchain/sealnet-wallet/releases/latest/download/SealNet.Desktop_1.0.0_x64-setup.exe)

Official **100% non-custodial wallet** and **1-click KAWPOW GPU mining cockpit** for **SealNet (`$SLNT`)** and **SealGold (`SEALGOLD`)**.

Built with Tauri v2, Rust, and React, SealNet Cockpit enables everyday PC and gaming GPU owners to secure their keys locally, monitor live blockchain telemetry, and mine `$SLNT` on the official SealNet Mainnet without command-line configuration.

![SealNet Wallet & Cockpit](public/miner-screen.png)

---

## Download (Windows 10/11 64-bit)

* **Direct Installer:** [SealNet.Desktop_1.0.0_x64-setup.exe (18.03 MB)](https://github.com/sealnetchain/sealnet-wallet/releases/latest/download/SealNet.Desktop_1.0.0_x64-setup.exe)
* **All Releases & Checksums:** [GitHub Releases](https://github.com/sealnetchain/sealnet-wallet/releases)

### SHA-256 Checksum Verification
Verify the installer integrity in PowerShell before running:

```powershell
Get-FileHash .\SealNet.Desktop_1.0.0_x64-setup.exe -Algorithm SHA256
```

Expected `v1.0.0` SHA-256 hash:
```text
c7d35bcc21877761185cc184af2826095a8455a6c9eee3627f956ae91c966c1b
```

> **Windows SmartScreen Notice:** Because `v1.0.0` is an initial community release, Windows Defender SmartScreen may display an *"Unknown publisher"* prompt on first run. Verify the SHA-256 hash above, click **More info**, and select **Run anyway**.

---

## Key Features

* **100% Non-Custodial S-Wallet:** Private keys and recovery phrases are generated locally and encrypted at rest using **PBKDF2-SHA256** (600,000 iterations) + **AES-256-GCM** alongside native OS Keychain integration. Keys never leave your machine.
* **1-Click KAWPOW GPU Mining:** Automatic GPU detection with integrated support for **NVIDIA (`Rigel`)** and **AMD (`TeamRedMiner` / `BzMiner`)**, featuring **Eco**, **Balanced**, and **Max** power profiles.
* **Live Network & Pool Telemetry:** Real-time Chain Tip synchronization, pool payout progress tracking (`pool.sealnetchain.tech`), hardware temperature/power monitoring, and Console Focus Mode.
* **Offline Transaction Signing & Cold Backup:** Sign `$SLNT` transactions locally, receive via QR code, and export password-encrypted `.sealbackup` files for USB cold storage.
* **Hardened Security Architecture:** Strict Content Security Policy (CSP), scoped Tauri v2 window capabilities, SSRF-protected network requests, and argument-validated sidecar execution.

---

## Official Ecosystem Links

* **Website:** [sealnetchain.tech](https://sealnetchain.tech)
* **Block Explorer:** [explorer.sealnetchain.tech](https://explorer.sealnetchain.tech)
* **Official Mining Pool:** `stratum+tcp://pool.sealnetchain.tech:3333`
* **Core Blockchain Node (`sealnetd`):** [sealnetchain/sealnet-core](https://github.com/sealnetchain/sealnet-core)

---

## Build from Source

### Prerequisites
* **Node.js** `v20+` and `npm`
* **Rust** (`rustup` stable toolchain)
* **Windows:** Microsoft C++ Build Tools & WebView2 Runtime

### Development & Production Build

```bash
# 1. Clone the repository
git clone https://github.com/sealnetchain/sealnet-wallet.git
cd sealnet-wallet

# 2. Install frontend dependencies
npm install

# 3. Run in development mode
npm run tauri dev

# 4. Build production Windows NSIS installer
npm run tauri build
```

The compiled installer will be generated at `src-tauri/target/release/bundle/nsis/`.

---

## Roadmap

* **v1.0.0 (Current):** Windows x64 Desktop Wallet & 1-Click KAWPOW Mining Cockpit
* **v1.1.0:** Multi-wallet account switcher & safe wallet de-link workflow
* **v1.2.0+:** macOS, Linux (`AppImage` / `.deb`), Android, and iOS companion wallet builds

---

## License

Released under the [MIT License](LICENSE).
