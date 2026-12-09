#!/usr/bin/env node
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");

const tauriConfPath = path.join(repoRoot, "src-tauri", "tauri.conf.json");
const nsisDir = path.join(
  repoRoot,
  "src-tauri",
  "target",
  "release",
  "bundle",
  "nsis"
);

function parseArg(prefix) {
  const match = process.argv.find((a) => a.startsWith(`${prefix}=`));
  return match ? match.slice(prefix.length + 1) : null;
}

function resolveGitHubSlug(tauriConf) {
  const endpoint = tauriConf?.plugins?.updater?.endpoints?.[0];
  if (typeof endpoint === "string") {
    const m = endpoint.match(/https:\/\/github\.com\/([^/]+\/[^/]+)\//i);
    if (m?.[1]) return m[1];
  }
  try {
    const remoteUrl = execSync("git remote get-url origin", {
      cwd: repoRoot,
      encoding: "utf8",
    }).trim();
    const m = remoteUrl.match(/github\.com[:/]([^/]+\/[^/.]+)(?:\.git)?$/i);
    if (m?.[1]) return m[1];
  } catch {
    // Fallback below
  }
  return "sealnetchain/sealnet-wallet";
}

function findNewestBundlePair(dir) {
  if (!fs.existsSync(dir)) {
    throw new Error(`NSIS bundle directory not found: ${dir}`);
  }
  const entries = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => {
      const fullPath = path.join(dir, d.name);
      return {
        name: d.name,
        fullPath,
        mtimeMs: fs.statSync(fullPath).mtimeMs,
      };
    });

  const exeFiles = entries
    .filter((f) => f.name.toLowerCase().endsWith(".exe"))
    .sort((a, b) => b.mtimeMs - a.mtimeMs);

  if (exeFiles.length === 0) {
    throw new Error(`No .exe installer found in ${dir}. Run "npm run tauri build" first.`);
  }

  // Prefer the newest .exe that has a matching .exe.sig alongside it
  for (const exe of exeFiles) {
    const matchingSig = entries.find((f) => f.name === `${exe.name}.sig`);
    if (matchingSig) {
      return { exe, sig: matchingSig };
    }
  }

  const sigFiles = entries
    .filter((f) => f.name.toLowerCase().endsWith(".exe.sig"))
    .sort((a, b) => b.mtimeMs - a.mtimeMs);

  if (sigFiles.length === 0) {
    throw new Error(
      `No .exe.sig signature file found in ${dir}. Ensure TAURI_SIGNING_PRIVATE_KEY is set when running "npm run tauri build".`
    );
  }

  return { exe: exeFiles[0], sig: sigFiles[0] };
}

function main() {
  const tauriConf = JSON.parse(fs.readFileSync(tauriConfPath, "utf8"));
  const version = String(tauriConf.version || "").trim();
  if (!version) {
    throw new Error(`Missing version in ${tauriConfPath}`);
  }

  const { exe, sig } = findNewestBundlePair(nsisDir);
  const signature = fs.readFileSync(sig.fullPath, "utf8").trim();
  if (!signature) {
    throw new Error(`Signature file is empty: ${sig.fullPath}`);
  }

  const slug = resolveGitHubSlug(tauriConf);
  const tag = parseArg("--tag") || `v${version}`;
  const notes =
    parseArg("--notes") ||
    process.env.RELEASE_NOTES ||
    `SealNet Desktop ${tag} release.`;

  // GitHub Releases normalizes spaces in uploaded asset filenames to dots
  const githubAssetName =
    parseArg("--asset-name") || exe.name.replace(/\s+/g, ".");
  const url =
    parseArg("--url") ||
    `https://github.com/${slug}/releases/download/${tag}/${githubAssetName}`;

  const manifest = {
    version,
    notes,
    pub_date: new Date().toISOString(),
    platforms: {
      "windows-x86_64": {
        signature,
        url,
      },
    },
  };

  const outPath = path.join(nsisDir, "latest.json");
  fs.writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

  console.log(`Generated ${outPath}`);
  console.log(`  version:   ${version}`);
  console.log(`  installer: ${exe.name}`);
  console.log(`  signature: ${sig.name} (${signature.length} chars)`);
  console.log(`  url:       ${url}`);
}

main();
