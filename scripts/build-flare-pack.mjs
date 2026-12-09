import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const OUT = new URL("../site/public/brand/flare-pack", import.meta.url).pathname;
const W = 1600;
const H = 1000;

const STAR = "M9.23 12C12.73 11.84 16.32 9.17 17.57 6.04C17.1 7.78 17.28 9.26 18.07 10.36C18.78 11.37 19.99 11.96 21.25 12.02C17.73 12.18 14.16 14.85 12.91 17.99C13.38 16.24 13.2 14.76 12.41 13.66C11.7 12.65 10.49 12.07 9.23 12Z";
const TAIL = "M9.23 12H2.75";
const CX = 15.24;
const CY = 12.01;

const LIGHT = { bg: "#ffffff", ink: "#171717" };
const DARK = { bg: "#0a0a0a", ink: "#ededed" };

const STYLE = `<style>
.a { transform-box: fill-box; transform-origin: center; animation-iteration-count: infinite; animation-fill-mode: both; }
.draw path { stroke-dasharray: 1 1; }
.draw { animation-name: none; }
.draw path { animation: draw var(--t, 12s) ease-in-out infinite both; animation-delay: inherit; }
.twinkle { animation-name: twinkle; animation-timing-function: ease-in-out; }
.spin { animation-name: spin; animation-timing-function: linear; }
.spin-rev { animation-name: spin; animation-timing-function: linear; animation-direction: reverse; }
.breathe { animation-name: breathe; animation-timing-function: ease-in-out; }
.drift { animation-name: drift; animation-timing-function: linear; }
.ripple { animation-name: ripple; animation-timing-function: ease-in-out; }
.rise { animation-name: rise; animation-timing-function: ease-in-out; }
.pop { animation-name: pop; animation-timing-function: ease-in-out; }
.echo { animation-name: echo; animation-timing-function: ease-in-out; }
@keyframes draw { 0% { stroke-dashoffset: 1; } 40%, 60% { stroke-dashoffset: 0; } 100% { stroke-dashoffset: -1; } }
@keyframes twinkle { 0%, 100% { opacity: 0.15; transform: scale(0.55) rotate(0deg); } 50% { opacity: 1; transform: scale(1) rotate(45deg); } }
@keyframes spin { to { transform: rotate(360deg); } }
@keyframes breathe { 0%, 100% { transform: scale(0.94) rotate(-3deg); } 50% { transform: scale(1.04) rotate(3deg); } }
@keyframes drift { 0% { transform: translate(-260px, 150px); opacity: 0; } 15%, 85% { opacity: 1; } 100% { transform: translate(260px, -150px); opacity: 0; } }
@keyframes ripple { 0%, 100% { transform: scale(0.4); opacity: 0.3; } 50% { transform: scale(1.3); opacity: 1; } }
@keyframes rise { 0%, 100% { transform: translateY(60px); } 50% { transform: translateY(-10px); } }
@keyframes pop { 0%, 100% { transform: scale(0); opacity: 0; } 30%, 60% { transform: scale(1); opacity: 1; } }
@keyframes echo { 0%, 100% { opacity: 0.1; } 50% { opacity: 1; } }
@media (prefers-reduced-motion: reduce) { .a, .a path { animation: none !important; stroke-dashoffset: 0 !important; } }
</style>`;

function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function star({ x, y, size, rotate = 0, mode = "stroke", opacity = 0.3, width = 2.4, tail = false, anim = "breathe", dur = 12, delay = 0 }) {
  const scale = size / 12;
  const sw = (width / scale).toFixed(3);
  const paint = mode === "fill"
    ? `fill="currentColor" stroke="none"`
    : `fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linejoin="round" stroke-linecap="round" pathLength="1"`;
  const tailPath = tail ? `<path d="${TAIL}" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" pathLength="1"/>` : "";
  const inner = `<g transform="scale(${scale.toFixed(4)}) translate(${-CX} ${-CY})"><path d="${STAR}" ${paint}/>${tailPath}</g>`;
  const motion = `class="a ${anim}" style="--t:${dur}s;animation-duration:${dur}s;animation-delay:${delay.toFixed(2)}s"`;
  return `<g transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${rotate})" opacity="${opacity}"><g ${motion}>${inner}</g></g>`;
}

function frame(theme, body) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" preserveAspectRatio="xMidYMid slice">${STYLE}<rect width="${W}" height="${H}" fill="${theme.bg}"/><g color="${theme.ink}">${body}</g></svg>`;
}

const PATTERNS = [
  {
    id: "01-overblown",
    name: "Overblown",
    note: "Two huge flares draw themselves in and out, out of step.",
    theme: LIGHT,
    body: () =>
      star({ x: 1150, y: 520, size: 1500, opacity: 0.35, width: 3, anim: "draw", dur: 16 }) +
      star({ x: 1150, y: 520, size: 1500, rotate: 45, opacity: 0.18, width: 2, anim: "draw", dur: 16, delay: -8 }),
  },
  {
    id: "02-inside",
    name: "Inside",
    note: "Close on one flare. It breathes and turns a few degrees.",
    theme: LIGHT,
    body: () =>
      star({ x: 1000, y: 500, size: 2100, mode: "fill", opacity: 0.07, anim: "breathe", dur: 20 }) +
      star({ x: 1000, y: 500, size: 2100, opacity: 0.35, width: 3, anim: "breathe", dur: 20 }),
  },
  {
    id: "03-grid",
    name: "Grid",
    note: "A grid of flares. A ripple grows out from the centre.",
    theme: LIGHT,
    body: () => {
      const parts = [];
      for (let y = 50; y < H; y += 100) for (let x = 50; x < W; x += 100) {
        const dist = Math.hypot(x - W / 2, y - H / 2);
        parts.push(star({ x, y, size: 30, mode: "fill", opacity: 0.3, anim: "ripple", dur: 6, delay: -dist / 160 }));
      }
      return parts.join("");
    },
  },
  {
    id: "04-stagger",
    name: "Stagger",
    note: "Offset rows that turn slowly, each row the other way.",
    theme: LIGHT,
    body: () => {
      const parts = [];
      let row = 0;
      for (let y = 60; y < H + 60; y += 120, row++) {
        for (let x = row % 2 ? 100 : 0; x < W + 100; x += 200) {
          parts.push(star({ x, y, size: 56, opacity: 0.4, width: 2, anim: row % 2 ? "spin-rev" : "spin", dur: 18, delay: -x / 120 }));
        }
      }
      return parts.join("");
    },
  },
  {
    id: "05-comets",
    name: "Comets",
    note: "The full icon with its tail, drifting up and across.",
    theme: LIGHT,
    body: () => {
      const rand = seeded(5);
      const parts = [];
      for (let i = 0; i < 22; i++) {
        parts.push(star({ x: rand() * W, y: rand() * H, size: 50 + rand() * 90, rotate: -30, opacity: 0.35, width: 2.2, tail: true, anim: "drift", dur: 14 + rand() * 10, delay: -rand() * 24 }));
      }
      return parts.join("");
    },
  },
  {
    id: "06-contours",
    name: "Contours",
    note: "Eight nested flares that draw in one after another.",
    theme: LIGHT,
    body: () => {
      const parts = [];
      for (let i = 1; i <= 8; i++) parts.push(star({ x: 1250, y: 700, size: i * 300, opacity: 0.3, width: 2, anim: "draw", dur: 14, delay: -i * 0.9 }));
      return parts.join("");
    },
  },
  {
    id: "07-scatter",
    name: "Scatter",
    note: "Random sizes. Each one twinkles on its own clock.",
    theme: LIGHT,
    body: () => {
      const rand = seeded(7);
      const parts = [];
      for (let i = 0; i < 120; i++) {
        const size = 10 + Math.pow(rand(), 3) * 170;
        parts.push(star({ x: rand() * W, y: rand() * H, size, mode: rand() > 0.6 ? "fill" : "stroke", opacity: 0.35, width: 2, anim: "twinkle", dur: 5 + rand() * 7, delay: -rand() * 12 }));
      }
      return parts.join("");
    },
  },
  {
    id: "08-horizon",
    name: "Horizon",
    note: "Whole flares rising and settling on the bottom edge.",
    theme: LIGHT,
    body: () => {
      const parts = [];
      const sizes = [260, 160, 340, 200, 300, 180, 240];
      let x = 120;
      sizes.forEach((size, i) => {
        parts.push(star({ x, y: H - size * 0.35, size, opacity: 0.4, width: 2.4, anim: "rise", dur: 9, delay: -i * 1.3 }));
        x += 230;
      });
      return parts.join("");
    },
  },
  {
    id: "09-burst",
    name: "Burst",
    note: "Comets pop out around a ring while the centre breathes.",
    theme: LIGHT,
    body: () => {
      const parts = [];
      for (let i = 0; i < 16; i++) {
        const angle = (i / 16) * Math.PI * 2;
        parts.push(star({ x: 800 + Math.cos(angle) * 360, y: 500 + Math.sin(angle) * 360, size: 80, rotate: (angle * 180) / Math.PI, opacity: 0.45, width: 2, tail: true, anim: "pop", dur: 8, delay: -i * 0.5 }));
      }
      parts.push(star({ x: 800, y: 500, size: 180, mode: "fill", opacity: 0.35, anim: "breathe", dur: 6 }));
      return parts.join("");
    },
  },
  {
    id: "10-halftone",
    name: "Halftone",
    note: "Flares grow left to right, and a wave rolls through them.",
    theme: LIGHT,
    body: () => {
      const parts = [];
      for (let y = 40; y < H; y += 80) for (let x = 40; x < W; x += 80) {
        const t = x / W;
        parts.push(star({ x, y, size: 8 + t * t * 60, mode: "fill", opacity: 0.3, anim: "ripple", dur: 7, delay: -(x + y * 0.5) / 220 }));
      }
      return parts.join("");
    },
  },
  {
    id: "11-echo",
    name: "Echo",
    note: "One flare repeated along a path. Light runs up the trail.",
    theme: LIGHT,
    body: () => {
      const parts = [];
      for (let i = 0; i < 9; i++) parts.push(star({ x: 260 + i * 140, y: 780 - i * 70, size: 220 + i * 30, opacity: 0.4, width: 2, anim: "echo", dur: 6, delay: -(8 - i) * 0.4 }));
      return parts.join("");
    },
  },
  {
    id: "12-night-overblown",
    name: "Night, overblown",
    note: "Overblown on black. One huge flare draws in slowly.",
    theme: DARK,
    body: () =>
      star({ x: 1200, y: 460, size: 1500, mode: "fill", opacity: 0.05, anim: "breathe", dur: 24 }) +
      star({ x: 1200, y: 460, size: 1500, opacity: 0.45, width: 3, anim: "draw", dur: 18 }),
  },
  {
    id: "13-night-field",
    name: "Night field",
    note: "A star field on black. Every point twinkles on its own.",
    theme: DARK,
    body: () => {
      const rand = seeded(13);
      const parts = [];
      for (let i = 0; i < 200; i++) {
        const bright = rand() > 0.94;
        parts.push(star({ x: rand() * W, y: rand() * H, size: bright ? 30 + rand() * 30 : 4 + rand() * 10, mode: "fill", opacity: bright ? 0.9 : 0.5, anim: "twinkle", dur: 3 + rand() * 6, delay: -rand() * 9 }));
      }
      return parts.join("");
    },
  },
  {
    id: "14-night-contours",
    name: "Night contours",
    note: "Nested flares from the corner, each turning at its own speed.",
    theme: DARK,
    body: () => {
      const parts = [];
      for (let i = 1; i <= 9; i++) parts.push(star({ x: 200, y: 160, size: i * 260, opacity: 0.3, width: 1.8, anim: i % 2 ? "spin" : "spin-rev", dur: 60 + i * 20 }));
      return parts.join("");
    },
  },
];

mkdirSync(join(OUT, "svg"), { recursive: true });
for (const p of PATTERNS) writeFileSync(join(OUT, "svg", `${p.id}.svg`), frame(p.theme, p.body()));
writeFileSync(join(OUT, "patterns.json"), `${JSON.stringify(PATTERNS.map(({ id, name, note, theme }) => ({ id, name, note, dark: theme === DARK })), null, 2)}\n`);
console.log(`wrote ${PATTERNS.length} animated patterns to ${OUT}/svg`);
