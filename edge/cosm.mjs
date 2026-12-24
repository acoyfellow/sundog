// COSM/2 telemetry card for Sundog. Field caps keep every wire within MAX_COSM_BYTES.
export const MAX_COSM_BYTES = 220;

const encoder = new TextEncoder();
const UNSAFE_RE = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}<>\s]+/gu;
const BAREWORD_RE = /^[A-Za-z0-9._:/%+-]+$/;

// Encodes one untrusted value as a COSM/2 token of at most maxBytes bytes, including quotes and escapes.
function token(value, maxBytes) {
  const text = String(value ?? "").replace(UNSAFE_RE, " ").trim() || "n/a";
  if (text.length <= maxBytes && BAREWORD_RE.test(text)) return text;
  const parts = [...text].map((ch) => (ch === '"' || ch === "\\" ? `\\${ch}` : ch));
  let bytes = 2;
  let kept = 0;
  while (kept < parts.length) {
    const size = encoder.encode(parts[kept]).length;
    if (bytes + size > maxBytes) break;
    bytes += size;
    kept += 1;
  }
  if (kept === parts.length) return `"${parts.join("")}"`;
  while (bytes + 1 > maxBytes) {
    kept -= 1;
    bytes -= encoder.encode(parts[kept]).length;
  }
  return `"${parts.slice(0, kept).join("")}~"`;
}

function isMeasured(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function count(value) {
  if (!isMeasured(value)) return "n/a";
  return value < 1e6 ? String(Math.floor(value)) : `${(value / 1e6).toFixed(1)}M`;
}

function duration(us) {
  if (!isMeasured(us)) return "n/a";
  return us < 1000 ? `${Math.round(us)}us` : `${Math.round(us / 1000)}ms`;
}

/**
 * @param {{ verdict?: string, pass?: number, block?: number, p50Us?: number, p50Of?: string,
 *   model?: string, layer05?: string, layer15?: string }} [state] Unknown fields render as "n/a".
 */
export function emitSundogCosm(state = {}) {
  const s = state ?? {};
  const latency = isMeasured(s.p50Us) ? `${s.p50Of ?? "guard"} ${duration(s.p50Us)}` : "n/a";
  const model = String(s.model ?? "").split("/").pop();
  return (
    `c[h Sundog;r[m Verdict ${token(s.verdict ?? "idle", 24)};m Pass ${token(count(s.pass), 10)};` +
    `m Block ${token(count(s.block), 10)};m p50 ${token(latency, 18)}];` +
    `r[m Model ${token(model, 28)};m L0.5 ${token(s.layer05, 14)};m L1.5 ${token(s.layer15, 14)}]]`
  );
}

export function emitSundogOsc9999(state) {
  return `\x1b]9999;${emitSundogCosm(state)}\x07`;
}
