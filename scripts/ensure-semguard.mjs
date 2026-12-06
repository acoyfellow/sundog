import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
export const SEMGUARD_VERSION = "v0.1.0";
const CACHE_DIR = path.join(REPO, ".cache", "semguard-local");
const LOCAL_BIN = path.join(CACHE_DIR, "semguard");

function hasBin(cmd) {
  const res = spawnSync(cmd, ["--version"], { stdio: "ignore", timeout: 5000 });
  return res.status === 0;
}

function resolveAsset() {
  const p = process.platform;
  const a = process.arch;
  if (p === "darwin" && a === "arm64") return "semguard-aarch64-apple-darwin.tar.gz";
  if (p === "darwin" && a === "x64") return "semguard-x86_64-apple-darwin.tar.gz";
  if (p === "linux" && a === "x64") return "semguard-x86_64-unknown-linux-musl.tar.gz";
  if (p === "linux" && a === "arm64") return "semguard-aarch64-unknown-linux-musl.tar.gz";
  throw new Error(`Unsupported platform for semguard ${SEMGUARD_VERSION}: ${p}/${a}`);
}

export function ensureSemguardBin() {
  const candidates = [process.env.SEMGUARD_BIN, LOCAL_BIN, "semguard"].filter(Boolean);
  for (const c of candidates) {
    if (c.includes("/") && !fs.existsSync(c)) continue;
    if (hasBin(c)) return c;
  }
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const asset = resolveAsset();
  const url = ["https:", "", "github.com", "leostera", "semguard", "releases", "download", SEMGUARD_VERSION, asset].join("/");
  const tgz = path.join(CACHE_DIR, asset);
  const dl = spawnSync("curl", ["-fsSL", url, "-o", tgz], { stdio: "inherit" });
  if (dl.status !== 0) throw new Error(`Failed to download semguard ${SEMGUARD_VERSION} from ${url}`);
  const ex = spawnSync("tar", ["-xzf", tgz, "--strip-components=1", "-C", CACHE_DIR], { stdio: "inherit" });
  if (ex.status !== 0) throw new Error(`Failed to extract ${tgz}`);
  fs.rmSync(tgz, { force: true });
  for (const name of fs.readdirSync(CACHE_DIR)) {
    if (name !== "semguard") fs.rmSync(path.join(CACHE_DIR, name), { recursive: true, force: true });
  }
  fs.chmodSync(LOCAL_BIN, 0o755);
  return LOCAL_BIN;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(ensureSemguardBin());
}
