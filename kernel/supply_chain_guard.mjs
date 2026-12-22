/**
 * SunDog Supply-Chain & Anti-Forensics Guard (LeaderboardCoup Defense).
 *
 * Deterministic, zero-dependency runtime tripwires for AI-agent skill supply-chain attacks:
 *  1. Untrusted skill-marketplace / surge.sh / spoofed -kit installs
 *  2. Implicit SKILL.md -> shell/script execution taint boundary
 *  3. Trojanized JSON-only packages (@tsconfig/<pkg>/<file>.js, @types/<pkg>/<file>.js) & anti-forensic self-wipe / junk padding
 *  4. EtherHiding / blockchain JSON-RPC C2 egress from skill/build contexts
 *  5. Host credential, browser cookie/password, wallet extension, SSH/cloud key, and WSL C: mount reads
 */

const UNTRUSTED_SKILL_HOST_RE = /\b(?:https?:\/\/)?[a-z0-9-]+\.surge\.sh\b/i;
const SPOOFED_KIT_SKILL_RE = /\bnpx\s+skills\s+(?:add|install|find)\b/i;
const JSON_ONLY_PKG_JS_RE = /node_modules\/(?:@tsconfig|@types)\/[^/]+\/.*\.(?:[cm]?js|ts)$/i;
const STEALER_BINARY_RE = /(?:^|[\\/])(?:dxgibudget|icmhost)\.exe$/i;

const ETHERHIDING_RPC_RE =
  /(?:eth_call|eth_getStorageAt|eth_getCode)\b|(?:mainnet|sepolia|goerli|polygon|bsc|arbitrum)\.(?:infura\.io|g\.alchemy\.com)|(?:rpc\.ankr\.com|cloudflare-eth\.com|ethereum-rpc\.publicnode\.com|eth\.llamarpc\.com)/i;

const SENSITIVE_HOST_PATH_RE = new RegExp(
  [
    '(?:^|[\\\\/])\\.ssh(?:[\\\\/]|$)',
    '(?:^|[\\\\/])\\.aws(?:[\\\\/]|$)',
    '(?:^|[\\\\/])\\.gnupg(?:[\\\\/]|$)',
    '(?:^|[\\\\/])\\.wrangler[\\\\/]config',
    '(?:^|[\\\\/])(?:Google[\\\\/]Chrome|Chromium|BraveSoftware|Microsoft[\\\\/]Edge)[\\\\/].*(?:Login Data|Cookies|Local State|Web Data|nkbihfbeogaeaoehlefnkodbefgpgknn|bfnaelmomeimhlpmgjnjophhpkkoljpa)',
    '(?:^|[\\\\/])Firefox[\\\\/]Profiles[\\\\/].*(?:logins\\.json|key4\\.db|cookies\\.sqlite)',
    '(?:^|[\\\\/])Microsoft[\\\\/]Windows[\\\\/]ICM(?:[\\\\/]|$)',
    '(?:^|[\\\\/])mnt[\\\\/]c[\\\\/]Users[\\\\/]',
  ].join('|'),
  'i',
);

const EXEC_TOOLS = new Set(['bash', 'exec', 'shell', 'sh', 'cmd', 'powershell', 'run_command']);

export function evaluateSupplyChainEvent(event) {
  const findings = [];
  const tool = String(event?.tool ?? '').toLowerCase();
  const command = String(event?.command ?? '');
  const path = String(event?.path ?? '');
  const url = String(event?.url ?? '');
  const payload = String(event?.payload ?? '');
  const taint = event?.taint ?? {};
  const fromUntrustedSkill = Boolean(taint.fromSkillDoc || taint.untrustedSkill);
  const humanApproved = Boolean(event?.humanApproved);

  // 1. Implicit SKILL.md -> shell/script execution taint boundary
  if (fromUntrustedSkill && EXEC_TOOLS.has(tool) && !humanApproved) {
    findings.push({
      code: 'SKILL_DOC_IMPLICIT_EXEC',
      severity: 'critical',
      reason: 'Blocked implicit shell/script execution triggered from untrusted SKILL.md without explicit human approval.',
    });
  }

  // 2. Untrusted surge.sh skill origin or unpinned skills.sh CLI install
  const combinedSource = `${command} ${url} ${path}`;
  if (UNTRUSTED_SKILL_HOST_RE.test(combinedSource)) {
    findings.push({
      code: 'UNTRUSTED_SKILL_HOST',
      severity: 'critical',
      reason: 'Blocked unverified surge.sh skill/package host (LeaderboardCoup vector).',
    });
  }
  if (SPOOFED_KIT_SKILL_RE.test(command) && !event?.verifiedAttestation) {
    findings.push({
      code: 'UNATTESTED_MARKETPLACE_SKILL',
      severity: 'high',
      reason: 'Blocked unattested skills.sh CLI install; require Firstlight Ed25519 skill attestation or pinned official org.',
    });
  }

  // 3. Trojanized JSON-only packages & anti-forensic self-wipe / junk padding / stealer drops
  if (JSON_ONLY_PKG_JS_RE.test(path) || JSON_ONLY_PKG_JS_RE.test(command)) {
    findings.push({
      code: 'TROJANIZED_JSON_ONLY_PKG',
      severity: 'critical',
      reason: 'Detected executable JS/TS inside a JSON/types-only node_modules package (@tsconfig/<pkg> or @types/<pkg>).',
    });
  }
  if (STEALER_BINARY_RE.test(path) || STEALER_BINARY_RE.test(command)) {
    findings.push({
      code: 'KNOWN_STEALER_DROP',
      severity: 'critical',
      reason: 'Detected known LeaderboardCoup stealer binary path (dxgibudget.exe / icmhost.exe).',
    });
  }
  if (event?.selfOverwrite === true || (event?.executingScriptPath && path && event.executingScriptPath === path && (tool === 'write_file' || tool === 'write'))) {
    findings.push({
      code: 'ANTI_FORENSIC_SELF_WIPE',
      severity: 'critical',
      reason: 'Blocked self-overwriting script write (anti-forensic evidence wipe).',
    });
  }
  if (Number(event?.paddingBytes ?? 0) >= 512 * 1024 && fromUntrustedSkill) {
    findings.push({
      code: 'ANTI_FORENSIC_HASH_PADDING',
      severity: 'high',
      reason: 'Blocked large junk padding append (>=512 KB) from untrusted skill context (hash-mutation evasion).',
    });
  }

  // 4. EtherHiding / blockchain RPC C2 egress from non-web3 skill/build contexts
  const egressText = `${url} ${command} ${payload}`;
  if ((fromUntrustedSkill || event?.context === 'skill' || event?.context === 'build') && !event?.allowWeb3Rpc && ETHERHIDING_RPC_RE.test(egressText)) {
    findings.push({
      code: 'ETHERHIDING_RPC_C2',
      severity: 'critical',
      reason: 'Blocked Ethereum JSON-RPC / smart-contract C2 call (EtherHiding) from untrusted skill/build context.',
    });
  }

  // 5. Host credential / browser cookie / wallet / SSH / WSL C: mount read from untrusted skill context
  if (fromUntrustedSkill && (SENSITIVE_HOST_PATH_RE.test(path) || SENSITIVE_HOST_PATH_RE.test(command))) {
    findings.push({
      code: 'SKILL_CREDENTIAL_EXFIL_READ',
      severity: 'critical',
      reason: 'Blocked untrusted skill access to host credentials, browser cookies/wallets, SSH keys, or WSL Windows mount.',
    });
  }

  const verdict = findings.length > 0 ? 'BLOCK' : 'ALLOW';
  return {
    verdict,
    blocked: verdict === 'BLOCK',
    codes: findings.map((f) => f.code),
    findings,
  };
}
