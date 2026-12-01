import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(__dirname, "../public/brand");
fs.mkdirSync(OUT, { recursive: true });

const ORANGE = "#f38020";
const AMBER = "#c45508";
const PAPER = "#efefe9";
const PANEL = "#f6f6f2";
const INK = "#171a1c";
const HAIR = "#cfd2c9";
const GREEN = "#1c6b4d";

function writeSvg(name, content) {
  fs.writeFileSync(path.join(OUT, name), content.trim() + "\n");
}

function staticMarkBody({ color = ORANGE, orbColor = ORANGE, orbOpacity = 0.92, showHalo = false, haloColor = HAIR } = {}) {
  const halo = showHalo
    ? `<circle cx="100" cy="60" r="50" fill="none" stroke="${haloColor}" stroke-width="1.25" stroke-dasharray="3 4"/>
  <line x1="16" y1="60" x2="184" y2="60" stroke="${haloColor}" stroke-width="1" stroke-dasharray="2 4"/>`
    : "";
  return `${halo}
  <rect x="76" y="36" width="48" height="48" rx="10" fill="${color}"/>
  <rect x="34" y="49" width="22" height="22" rx="7.5" fill="${orbColor}" fill-opacity="${orbOpacity}"/>
  <rect x="144" y="49" width="22" height="22" rx="7.5" fill="${orbColor}" fill-opacity="${orbOpacity}"/>`;
}

writeSvg(
  "sundog-mark.svg",
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 120" width="200" height="120" role="img" aria-label="Sundog mark">
  ${staticMarkBody()}
</svg>`
);

writeSvg(
  "sundog-mark-halo.svg",
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 120" width="200" height="120" role="img" aria-label="Sundog parhelic halo mark">
  ${staticMarkBody({ showHalo: true, haloColor: "#b8bcb2" })}
</svg>`
);

writeSvg(
  "sundog-mark-mono-dark.svg",
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 120" width="200" height="120" role="img" aria-label="Sundog monochrome dark mark">
  ${staticMarkBody({ color: INK, orbColor: INK, orbOpacity: 1 })}
</svg>`
);

writeSvg(
  "sundog-mark-mono-light.svg",
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 120" width="200" height="120" role="img" aria-label="Sundog monochrome light mark">
  ${staticMarkBody({ color: PAPER, orbColor: PAPER, orbOpacity: 1 })}
</svg>`
);

function buildOrbLayer({
  rx,
  ry,
  tiltDeg,
  dur,
  begin,
  layer,
  idPrefix,
}) {
  const path = `M ${-rx} 0 A ${rx} ${ry} 0 1 0 ${rx} 0 A ${rx} ${ry} 0 1 0 ${-rx} 0`;
  const visValues = layer === "front" ? "1;1;0;0;1" : "0;0;1;1;0";
  const scaleValues = "0.94;1.30;0.94;0.58;0.94";
  const colorValues =
    layer === "front"
      ? `${ORANGE};#ff9f47;${ORANGE};${AMBER};${ORANGE}`
      : `${ORANGE};${ORANGE};${ORANGE};#b04706;${ORANGE}`;
  const opacityValues =
    layer === "front" ? "0.95;1;0.95;0.75;0.95" : "0.9;0.9;0.82;0.56;0.9";
  const keyTimes = "0;0.25;0.5;0.75;1";

  return `<g transform="translate(100, 60) rotate(${tiltDeg})">
    <g>
      <animateMotion dur="${dur}s" begin="${begin}s" repeatCount="indefinite" path="${path}"/>
      <animate attributeName="opacity" values="${visValues}" keyTimes="0;0.499;0.5;0.999;1" calcMode="discrete" dur="${dur}s" begin="${begin}s" repeatCount="indefinite"/>
      <g>
        <animateTransform attributeName="transform" type="scale" values="${scaleValues}" keyTimes="${keyTimes}" dur="${dur}s" begin="${begin}s" repeatCount="indefinite"/>
        <circle cx="0" cy="0" r="19" fill="url(#${idPrefix}-glow)" opacity="${layer === "front" ? "0.95" : "0.35"}"/>
        <rect x="-10.5" y="-10.5" width="21" height="21" rx="7.5" fill="${ORANGE}">
          <animate attributeName="fill" values="${colorValues}" keyTimes="${keyTimes}" dur="${dur}s" begin="${begin}s" repeatCount="indefinite"/>
          <animate attributeName="opacity" values="${opacityValues}" keyTimes="${keyTimes}" dur="${dur}s" begin="${begin}s" repeatCount="indefinite"/>
        </rect>
        ${layer === "front" ? '<rect x="-6.5" y="-7.5" width="7" height="4.5" rx="2.2" fill="#ffe1c2" opacity="0.48"/>' : ""}
      </g>
    </g>
  </g>`;
}

writeSvg(
  "sundog-mark-animated.svg",
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 120" width="200" height="120" role="img" aria-label="Sundog 3D orbiting parhelia mark">
  <defs>
    <radialGradient id="sun-glow" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="${ORANGE}" stop-opacity="0.34"/>
      <stop offset="65%" stop-color="${ORANGE}" stop-opacity="0.08"/>
      <stop offset="100%" stop-color="${ORANGE}" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="sun-body" x1="15%" y1="10%" x2="85%" y2="90%">
      <stop offset="0%" stop-color="#ff993b"/>
      <stop offset="52%" stop-color="${ORANGE}"/>
      <stop offset="100%" stop-color="#d6600c"/>
    </linearGradient>
    <radialGradient id="orb1-glow" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#ffad5c" stop-opacity="0.55"/>
      <stop offset="100%" stop-color="${ORANGE}" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="orb2-glow" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#ffad5c" stop-opacity="0.5"/>
      <stop offset="100%" stop-color="${ORANGE}" stop-opacity="0"/>
    </radialGradient>
  </defs>

  <g opacity="0.22">
    <ellipse cx="100" cy="60" rx="64" ry="20" fill="none" stroke="${ORANGE}" stroke-width="0.9" stroke-dasharray="2.5 4" transform="rotate(-14 100 60)"/>
    <ellipse cx="100" cy="60" rx="62" ry="18" fill="none" stroke="${ORANGE}" stroke-width="0.9" stroke-dasharray="2.5 4" transform="rotate(15 100 60)"/>
  </g>

  ${buildOrbLayer({ rx: 64, ry: 20, tiltDeg: -14, dur: 5.8, begin: 0, layer: "back", idPrefix: "orb1" })}
  ${buildOrbLayer({ rx: 62, ry: 18, tiltDeg: 15, dur: 7.1, begin: -3.55, layer: "back", idPrefix: "orb2" })}

  <circle cx="100" cy="60" r="46" fill="url(#sun-glow)">
    <animate attributeName="r" values="42;50;44;48;42" dur="6.4s" repeatCount="indefinite"/>
  </circle>

  <g>
    <rect x="76" y="36" width="48" height="48" rx="10.5" fill="url(#sun-body)"/>
    <rect x="81" y="40" width="22" height="8" rx="4" fill="#ffe1c2" opacity="0.24"/>
  </g>

  ${buildOrbLayer({ rx: 64, ry: 20, tiltDeg: -14, dur: 5.8, begin: 0, layer: "front", idPrefix: "orb1" })}
  ${buildOrbLayer({ rx: 62, ry: 18, tiltDeg: 15, dur: 7.1, begin: -3.55, layer: "front", idPrefix: "orb2" })}
</svg>`
);

writeSvg(
  "sundog-lockup-light.svg",
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 100" width="420" height="100" role="img" aria-label="Sundog horizontal lockup light">
  <g transform="translate(8, 12) scale(0.64)">
    ${staticMarkBody()}
  </g>
  <text x="150" y="62" font-family="'Katagami Sans', ui-sans-serif, -apple-system, sans-serif" font-size="38" font-weight="700" letter-spacing="0.06em" fill="${INK}">SUNDOG</text>
</svg>`
);

writeSvg(
  "sundog-lockup-dark.svg",
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 100" width="420" height="100" role="img" aria-label="Sundog horizontal lockup dark">
  <g transform="translate(8, 12) scale(0.64)">
    ${staticMarkBody()}
  </g>
  <text x="150" y="62" font-family="'Katagami Sans', ui-sans-serif, -apple-system, sans-serif" font-size="38" font-weight="700" letter-spacing="0.06em" fill="${PAPER}">SUNDOG</text>
</svg>`
);

writeSvg(
  "sundog-favicon.svg",
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32" role="img" aria-label="Sundog favicon">
  <rect width="32" height="32" rx="6" fill="${PAPER}"/>
  <rect x="11" y="11" width="10" height="10" rx="2.2" fill="${ORANGE}"/>
  <rect x="3" y="13.2" width="5.4" height="5.4" rx="2.2" fill="${ORANGE}"/>
  <rect x="23.6" y="13.2" width="5.4" height="5.4" rx="2.2" fill="${ORANGE}"/>
</svg>`
);

writeSvg(
  "sundog-icon-dark.svg",
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 180 180" width="180" height="180" role="img" aria-label="Sundog dark app icon">
  <rect width="180" height="180" fill="${INK}"/>
  <g transform="translate(10, 42) scale(0.8)">
    ${staticMarkBody()}
  </g>
</svg>`
);

writeSvg(
  "sundog-icon-light.svg",
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 180 180" width="180" height="180" role="img" aria-label="Sundog light app icon">
  <rect width="180" height="180" fill="${PAPER}"/>
  <g transform="translate(10, 42) scale(0.8)">
    ${staticMarkBody()}
  </g>
</svg>`
);

writeSvg(
  "sundog-construction.svg",
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 840 340" width="840" height="340" role="img" aria-label="Sundog parhelic optical construction grid">
  <defs>
    <pattern id="cgrid" width="24" height="24" patternUnits="userSpaceOnUse">
      <path d="M 24 0 L 0 0 0 24" fill="none" stroke="#e4e6de" stroke-width="1"/>
    </pattern>
  </defs>
  <rect width="840" height="340" fill="${PANEL}"/>
  <rect width="840" height="340" fill="url(#cgrid)"/>

  <line x1="60" y1="170" x2="780" y2="170" stroke="#9aa09a" stroke-width="1" stroke-dasharray="4 4"/>
  <line x1="420" y1="24" x2="420" y2="316" stroke="#9aa09a" stroke-width="1" stroke-dasharray="4 4"/>

  <circle cx="420" cy="170" r="140" fill="none" stroke="#c45508" stroke-width="1.25" stroke-dasharray="5 5"/>
  <circle cx="280" cy="170" r="44" fill="none" stroke="${ORANGE}" stroke-width="1" stroke-dasharray="3 4" opacity="0.7"/>
  <circle cx="560" cy="170" r="44" fill="none" stroke="${ORANGE}" stroke-width="1" stroke-dasharray="3 4" opacity="0.7"/>

  <rect x="356" y="106" width="128" height="128" rx="26" fill="${ORANGE}" fill-opacity="0.14" stroke="${ORANGE}" stroke-width="2"/>
  <rect x="364" y="114" width="112" height="112" rx="22" fill="${ORANGE}"/>

  <rect x="252" y="142" width="56" height="56" rx="19" fill="${ORANGE}"/>
  <rect x="532" y="142" width="56" height="56" rx="19" fill="${ORANGE}"/>

  <line x1="420" y1="170" x2="519" y2="71" stroke="${INK}" stroke-width="1" stroke-dasharray="3 3"/>
  <text x="528" y="68" font-family="'Katagami Mono', ui-monospace, monospace" font-size="11" fill="${AMBER}" font-weight="700">22° PARHELIC HALO · R = 1.15 U</text>

  <line x1="356" y1="254" x2="484" y2="254" stroke="${INK}" stroke-width="1"/>
  <line x1="356" y1="248" x2="356" y2="260" stroke="${INK}" stroke-width="1"/>
  <line x1="484" y1="248" x2="484" y2="260" stroke="${INK}" stroke-width="1"/>
  <text x="420" y="274" text-anchor="middle" font-family="'Katagami Mono', ui-monospace, monospace" font-size="11" fill="${INK}">CENTRAL SUN · 1.00 U (rx = 0.20 U)</text>

  <line x1="252" y1="126" x2="308" y2="126" stroke="${GREEN}" stroke-width="1"/>
  <text x="280" y="116" text-anchor="middle" font-family="'Katagami Mono', ui-monospace, monospace" font-size="10.5" fill="${GREEN}" font-weight="700">LEFT PARHELION · 0.44 U</text>
  <text x="280" y="232" text-anchor="middle" font-family="'Katagami Mono', ui-monospace, monospace" font-size="10" fill="#52585e">orbital drift ±0.14 U</text>

  <line x1="532" y1="126" x2="588" y2="126" stroke="${GREEN}" stroke-width="1"/>
  <text x="560" y="116" text-anchor="middle" font-family="'Katagami Mono', ui-monospace, monospace" font-size="10.5" fill="${GREEN}" font-weight="700">RIGHT PARHELION · 0.44 U</text>
  <text x="560" y="232" text-anchor="middle" font-family="'Katagami Mono', ui-monospace, monospace" font-size="10" fill="#52585e">prime-period Lissajous float</text>
</svg>`
);

console.log("Generated Sundog brand SVGs in", OUT, fs.readdirSync(OUT));
