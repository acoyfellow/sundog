import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
export const SPOCK_VERSION = "v0.13.0";
const CACHE_DIR = path.join(REPO, ".cache", "spock-local");
const LOCAL_BIN = path.join(CACHE_DIR, process.platform === "win32" ? "spock.exe" : "spock");

function isExecutable(cmd) {
  const res = spawnSync(cmd, ["--version"], { stdio: "ignore", timeout: 5000 });
  return res.status === 0;
}

function resolveAsset() {
  const p = process.platform;
  const a = process.arch;
  if (p === "darwin" && a === "arm64") return "spock-aarch64-apple-darwin.tar.gz";
  if (p === "darwin" && a === "x64") return "spock-x86_64-apple-darwin.tar.gz";
  if (p === "linux" && a === "arm64") return "spock-aarch64-unknown-linux-musl.tar.gz";
  if (p === "linux" && a === "x64") return "spock-x86_64-unknown-linux-musl.tar.gz";
  throw new Error(`Unsupported platform for spock ${SPOCK_VERSION}: ${p}/${a}`);
}

export function ensureSpockBin() {
  const candidates = [process.env.SPOCK_BIN, LOCAL_BIN, "spock"].filter(Boolean);
  for (const c of candidates) {
    if (c.includes("/") && !fs.existsSync(c)) continue;
    if (isExecutable(c)) return c;
  }
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const asset = resolveAsset();
  const url = ["https:", "", "github.com", "leostera", "spock", "releases", "download", SPOCK_VERSION, asset].join("/");
  const archive = path.join(CACHE_DIR, asset);
  const dl = spawnSync("curl", ["-fsSL", url, "-o", archive], { stdio: "inherit" });
  if (dl.status !== 0) {
    throw new Error(`Failed to download spock ${SPOCK_VERSION} from ${url}`);
  }
  const ex = spawnSync("tar", ["-xzf", archive, "-C", CACHE_DIR], { stdio: "inherit" });
  if (ex.status !== 0) {
    throw new Error(`Failed to extract ${archive}`);
  }
  fs.rmSync(archive, { force: true });
  fs.chmodSync(LOCAL_BIN, 0o755);
  return LOCAL_BIN;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const bin = ensureSpockBin();
  const args = process.argv.slice(2);
  if (args.length === 0) {
    console.log(bin);
    process.exit(0);
  }
  const run = spawnSync(bin, args, { stdio: "inherit" });
  process.exit(run.status ?? 1);
}
