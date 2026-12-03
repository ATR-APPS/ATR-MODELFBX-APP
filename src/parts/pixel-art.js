// Paints every cube face pixel by pixel with a short color ramp, the way Minecraft textures are drawn.

import { motionTone } from './texture-motion.js';

const clamp = (x, min, max) => Math.min(max, Math.max(min, x));

function hash(x, y, seed) {
  let h = Math.imul(x + 4096, 374761393) ^ Math.imul(y + 4096, 668265263) ^ Math.imul(seed + 1, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function textSeed(text) {
  let h = 2166136261;
  for (const char of String(text)) h = Math.imul(h ^ char.codePointAt(0), 16777619);
  return h >>> 8;
}

export function parseHex(value) {
  const hex = /^#?([0-9a-f]{6})$/i.exec(String(value ?? ''))?.[1];
  return hex ? [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)) : null;
}

// Five tones around one color: shadows turn slightly blue and lights slightly yellow
function rampFrom(color) {
  return [0.58, 0.78, 1, 1.14, 1.3].map((k, i) => {
    const warm = (i - 2) * 3;
    return [color[0] * k + warm, color[1] * k + warm * 0.5, color[2] * k - warm].map((c) => Math.round(clamp(c, 0, 255)));
  });
}

// Each pattern returns how much lighter or darker a pixel is. p: pixels per Minecraft pixel; tall: the face is taller than wide
const PATTERNS = {
  smooth: ({ x, y, seed }) => (hash(x, y, seed) - 0.5) * 0.12,
  noise: ({ x, y, p, seed }) => (hash(x, y, seed) - 0.5) * 0.3 + (hash(Math.floor(x / (2 * p)), Math.floor(y / (2 * p)), seed + 1) - 0.5) * 0.22,
  stone: ({ x, y, p, seed }) => {
    const cluster = hash(Math.floor((x + (Math.floor(y / (2 * p)) % 2) * p) / (3 * p)), Math.floor(y / (2 * p)), seed + 1);
    return (cluster - 0.5) * 0.42 + (hash(x, y, seed) - 0.5) * 0.18 - (hash(x, y, seed + 2) > 0.95 ? 0.25 : 0);
  },
  wood: ({ x, y, p, seed, tall }) => {
    const across = tall ? x : y;
    const along = tall ? y : x;
    const streak = hash(across, Math.floor((along + hash(across, 0, seed) * 9 * p) / (5 * p)), seed + 1);
    return (hash(across, 0, seed + 2) - 0.5) * 0.3 + (streak - 0.5) * 0.3;
  },
  planks: ({ x, y, p, seed, tall }) => {
    const across = tall ? x : y;
    const along = tall ? y : x;
    const board = Math.floor(across / (4 * p));
    const joint = Math.floor(hash(board, 0, seed) * 12 * p);
    if (across % (4 * p) === 4 * p - 1 || (along + joint) % (14 * p) === 0) return -0.42;
    return (hash(board, 1, seed) - 0.5) * 0.16 + (hash(across, Math.floor(along / (4 * p)), seed + 1) - 0.5) * 0.26;
  },
  bricks: ({ x, y, p, seed }) => {
    const row = Math.floor(y / (4 * p));
    const shifted = x + (row % 2) * 4 * p;
    if (y % (4 * p) === 4 * p - 1 || shifted % (8 * p) === 8 * p - 1) return -0.45;
    return (hash(Math.floor(shifted / (8 * p)), row, seed) - 0.5) * 0.25 + (hash(x, y, seed + 1) - 0.5) * 0.15 + (y % (4 * p) === 0 ? 0.12 : 0);
  },
  metal: ({ x, y, w, h, p, seed }) => {
    const sheen = ((x + y) / (w + h)) * 3 + hash(0, 0, seed) * 2;
    const band = sheen - Math.floor(sheen);
    return (band < 0.22 ? 0.2 : band < 0.36 ? 0.08 : -0.06) + (hash(Math.floor(x / p), Math.floor(y / p), seed + 1) - 0.5) * 0.08;
  },
  fabric: ({ x, y, seed }) => ((x + y) % 2 ? 0.07 : -0.07) + (hash(x >> 1, y >> 1, seed) - 0.5) * 0.2,
  fur: ({ x, y, p, seed }) => {
    const start = Math.floor(hash(x, 0, seed) * 5 * p);
    const tuft = Math.floor((y + start) / (3 * p));
    return (hash(x, tuft, seed + 1) - 0.5) * 0.5 - ((y + start) % (3 * p) === 3 * p - 1 ? 0.08 : 0);
  },
  leaves: ({ x, y, p, seed }) => (hash(x, y, seed) - 0.5) * 0.45 + (hash(Math.floor(x / (2 * p)), Math.floor(y / (2 * p)), seed + 1) - 0.5) * 0.4,
  scales: ({ x, y, p, seed }) => {
    const row = Math.floor(y / (2 * p));
    const shifted = x + (row % 2) * p * 2;
    if (y % (2 * p) === 2 * p - 1) return shifted % (4 * p) < p ? -0.3 : -0.12;
    return (hash(Math.floor(shifted / (4 * p)), row, seed) - 0.5) * 0.25 + (shifted % (4 * p) === p ? 0.12 : 0);
  },
  crystal: ({ x, y, w, h, p, seed }) => {
    const facet = Math.floor((x * 1.5 + y + hash(0, 0, seed) * 8 * p) / (3 * p));
    const other = Math.floor((x - y * 0.7 + w + h) / (4 * p));
    return (hash(facet, 0, seed) - 0.5) * 0.5 + (hash(other, 1, seed) - 0.5) * 0.35;
  },
};

export function readPixelMaterial(raw) {
  const ramp = (Array.isArray(raw?.ramp) ? raw.ramp : []).map(parseHex).filter(Boolean).slice(0, 8);
  const finish = raw?.finish === 'glow' ? 'glow' : Number(raw?.opacity) < 1 && Number(raw.opacity) > 0 ? 'clear' : 'solid';
  return {
    ramp: ramp.length > 1 ? ramp : rampFrom(ramp[0] || parseHex(raw?.color) || [160, 160, 160]),
    pattern: Object.hasOwn(PATTERNS, raw?.texture) ? raw.texture : 'noise',
    contrast: clamp(Number(raw?.contrast ?? 1) || 0, 0, 2),
    holes: clamp(Number(raw?.holes) || 0, 0, 0.7),
    edges: raw?.edges !== false,
    alpha: finish === 'clear' ? Math.round(clamp(Number(raw.opacity), 0.1, 1) * 255) : 255,
    finish,
  };
}

// A drawing made of text rows: "." keeps the material, "_" is a hole, other characters come from the palette
export function readArt(value, spec) {
  const source = typeof value === 'string' ? spec.art?.[value] : value;
  const rows = (Array.isArray(source) ? source : source?.rows)?.filter((row) => typeof row === 'string' && row.length);
  if (!rows?.length || rows.length > 128) return null;
  const colors = new Map();
  for (const [key, color] of Object.entries({ ...spec.palette, ...source?.palette })) colors.set(key, parseHex(color));
  return { rows, colors };
}

// Steps, as if it had its own short ramp
function lighten(color, effect, motion, place) {
  const light = Math.round(motionTone(effect, motion.progress, place) * 10) / 10;
  return color.map((c) => Math.round(light > 0 ? c + (255 - c) * light : c * (1 + light * 1.4)));
}

// skin: original drawing of the face, see skins.js. side: "front", "back", "left", "right", "top" or "bottom". motion: { material, palette, original, progress, sweep } in animated textures
export function paintFace(data, stride, rect, material, { side, density, seed, art, pointAt, motion, skin, recolor, colorOf }) {
  const { x: left, y: top, w, h } = rect;
  const { ramp, contrast } = material;
  const pattern = PATTERNS[material.pattern];
  const p = density;
  const framed = material.edges && w >= 3 * p && h >= 3 * p;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = ((top + y) * stride + left + x) * 4;
      const place = motion && {
        point: pointAt((x + 0.5) / w, (y + 0.5) / h),
        random: [hash(x, y, seed + 51), hash(x, y, seed + 52)],
        sweep: motion.sweep,
      };
      let color;
      let alpha;
      if (skin) {
        const pixel = skin.pixelAt(x, y, motion?.sourceProgress);
        alpha = pixel.pop();
        color = recolor ? recolor(pixel) : pixel;
        if (alpha) for (const effect of motion?.original || []) if (!effect.colors || effect.colors.has(colorOf(pixel))) color = lighten(color, effect, motion, place);
      } else {
        let tone = 0.5 + pattern({ x, y, w, h, p, seed, tall: h >= w }) * contrast;
        // Light comes from above, as in the game's own textures
        if (side === 'top') tone += 0.08;
        else if (side === 'bottom') tone -= 0.2;
        else if (h > 1) tone += 0.1 - 0.2 * (y / (h - 1));
        if (framed) {
          if (y < p) tone += 0.15;
          else if (y >= h - p) tone -= 0.15;
          if (x < p) tone += 0.06;
          else if (x >= w - p) tone -= 0.08;
        }
        if (motion?.material) tone += motionTone(motion.material, motion.progress, place);
        color = ramp[clamp(Math.floor(tone * ramp.length), 0, ramp.length - 1)];
        alpha = material.holes && hash(x, y, seed + 31) < material.holes ? 0 : material.alpha;
      }
      if (art) {
        const row = art.rows[Math.floor((y * art.rows.length) / h)];
        const char = row[Math.floor((x * row.length) / w)];
        if (char === '_') alpha = 0;
        else if (art.colors.get(char)) {
          color = art.colors.get(char);
          const effect = motion?.palette.get(char);
          if (effect) color = lighten(color, effect, motion, place);
          alpha = material.alpha;
        }
      }
      data[o] = color[0];
      data[o + 1] = color[1];
      data[o + 2] = color[2];
      data[o + 3] = alpha;
    }
  }
}
