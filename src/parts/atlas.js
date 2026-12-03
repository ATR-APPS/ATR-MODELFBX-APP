// One texture for the whole model: plain colors share a thin strip, each pattern or photo gets its own cell.

const FINISHES = {
  matte: { roughness: 0.9, metalness: 0 },
  satin: { roughness: 0.55, metalness: 0 },
  glossy: { roughness: 0.2, metalness: 0 },
  metal: { roughness: 0.35, metalness: 0.75 },
  glass: { roughness: 0.08, metalness: 0, opacity: 0.4 },
  glow: { roughness: 0.6, metalness: 0, glow: true },
};
const PLAIN_PER_ROW = 16;

export const finishSettings = (name) => FINISHES[name];

const fract = (x) => x - Math.floor(x);
const mod = (x, n) => ((x % n) + n) % n;
const clamp = (x, min, max) => Math.min(max, Math.max(min, x));
const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

function parseColor(value, fallback) {
  const hex = /^#?([0-9a-f]{6})$/i.exec(String(value ?? ''))?.[1];
  return hex ? [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)) : fallback;
}

function hash(x, y, seed) {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(seed, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

// Value noise that repeats every (px, py) cells, so round parts show no seam
function noise(u, v, px, py, seed) {
  const x = u * px;
  const y = v * py;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = smooth(0, 1, x - x0);
  const fy = smooth(0, 1, y - y0);
  const at = (i, j) => hash(mod(i, px), mod(j, py), seed);
  const a = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * fx;
  const b = at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * fx;
  return a + (b - a) * fy;
}

const layered = (u, v, px, py, seed) => noise(u, v, px, py, seed) * 0.5
  + noise(u, v, px * 2, py * 2, seed + 1) * 0.3
  + noise(u, v, px * 4, py * 4, seed + 2) * 0.2;

// Amount of the second color (0..1) at a point of the surface
const PATTERNS = {
  stripes: (u, v, m) => (fract(u * m.ru + v * m.rv) < m.ratio ? 0 : 1),
  checker: (u, v, m) => mod(Math.floor(u * m.ru * 2) + Math.floor(v * m.rv * 2), 2),
  dots: (u, v, m) => (Math.hypot(fract(u * m.ru) - 0.5, fract(v * m.rv) - 0.5) < m.ratio / 2 ? 1 : 0),
  gradient: (u, v) => clamp(v, 0, 1),
  noise: (u, v, m) => smooth(0.35, 0.65, layered(u, v, m.ru * 3, m.rv * 3, m.seed)),
  wood: (u, v, m) => {
    const wave = layered(u, v, m.ru * 2, m.rv * 2, m.seed);
    const line = Math.abs(fract(u * m.ru * 4 + wave * 2.2) * 2 - 1) ** 1.6;
    return 0.1 + 0.8 * line * (0.6 + 0.4 * noise(u, v, m.ru * 24, m.rv * 3, m.seed));
  },
  planks: (u, v, m) => {
    const x = u * m.ru;
    if (Math.abs(fract(x) - 0.5) > 0.47) return 1;
    return 0.1 + 0.3 * hash(mod(Math.floor(x), m.ru), 0, m.seed) + 0.25 * noise(u, v, m.ru * 12, m.rv * 3, m.seed);
  },
  bricks: (u, v, m) => {
    const y = v * m.rv * 2;
    const x = u * m.ru + (mod(Math.floor(y), 2) ? 0.5 : 0);
    if (fract(x) < 0.05 || fract(y) < 0.1) return 1;
    return 0.22 * hash(mod(Math.floor(x), m.ru), Math.floor(y), m.seed);
  },
  fabric: (u, v, m) => {
    const x = u * m.ru * 8;
    const y = v * m.rv * 8;
    const thread = mod(Math.floor(x) + Math.floor(y), 2) ? fract(x) : fract(y);
    return 0.1 + Math.abs(thread - 0.5);
  },
  scales: (u, v, m) => {
    const y = v * m.rv * 2;
    const x = u * m.ru + (mod(Math.floor(y), 2) ? 0.5 : 0);
    return smooth(0.25, 0.75, Math.hypot(fract(x) - 0.5, (fract(y) - 1) * 0.7));
  },
  rust: (u, v, m) => {
    const spots = layered(u, v, m.ru * 3, m.rv * 3, m.seed) * 0.7 + noise(u, v, m.ru * 40, m.rv * 40, m.seed + 4) * 0.3;
    return smooth(0.48, 0.62, spots);
  },
  concrete: (u, v, m) => {
    const hole = noise(u, v, m.ru * 30, m.rv * 30, m.seed + 4) > 0.93 ? 0.6 : 0;
    return clamp(layered(u, v, m.ru * 4, m.rv * 4, m.seed) * 0.5 + noise(u, v, m.ru * 60, m.rv * 60, m.seed + 6) * 0.25 + hole, 0, 1);
  },
  leather: (u, v, m) => {
    const a = noise(u, v, m.ru * 14, m.rv * 14, m.seed);
    const b = noise(u, v, m.ru * 22, m.rv * 22, m.seed + 4);
    return (1 - smooth(0, 0.16, Math.abs(a - b))) * 0.7 + layered(u, v, m.ru * 2, m.rv * 2, m.seed + 7) * 0.25;
  },
  // Plates of different sizes separated by thin grooves
  panels: (u, v, m) => {
    const y = v * m.rv;
    const row = Math.floor(y);
    const x = u * m.ru + (mod(row, 2) ? 0.5 : 0);
    const column = mod(Math.floor(x), m.ru);
    const split = hash(column, row, m.seed);
    let gap = Math.min(fract(x), 1 - fract(x), fract(y), 1 - fract(y));
    if (split > 0.55) gap = Math.min(gap, Math.abs((split > 0.78 ? fract(x) : fract(y)) - 0.35));
    return gap < 0.018 ? 1 : 0.12 * hash(column, row, m.seed + 1);
  },
  brushed: (u, v, m) => noise(u, v, m.ru * 2, m.rv * 90, m.seed) * 0.35 + noise(u, v, m.ru * 4, m.rv * 45, m.seed + 4) * 0.2,
};

// A piece of a reference image: [left, top, right, bottom] from 0 to 1
function readPhoto(raw, photos) {
  const image = photos?.[(Number(raw.image) || 1) - 1];
  if (raw.pattern !== 'photo' || !image || !Array.isArray(raw.rect) || raw.rect.length < 4) return null;
  const [x0, y0, x1, y1] = raw.rect.map((v) => clamp(Number(v) || 0, 0, 1));
  if (x1 - x0 < 0.004 || y1 - y0 < 0.004) return null;
  return { image, x0, y0, x1, y1 };
}

const bounce = (x) => {
  const t = mod(x, 2);
  return t > 1 ? 2 - t : t;
};

// Repeats are mirrored, so the piece has no visible cuts between them
function samplePhoto({ image, x0, y0, x1, y1 }, u, v, m, color) {
  const x = clamp((x0 + (x1 - x0) * bounce(u * m.ru)) * image.width - 0.5, 0, image.width - 1);
  const y = clamp((y0 + (y1 - y0) * bounce((1 - v) * m.rv)) * image.height - 0.5, 0, image.height - 1);
  const left = Math.floor(x);
  const top = Math.floor(y);
  const right = Math.min(left + 1, image.width - 1);
  const bottom = Math.min(top + 1, image.height - 1);
  for (let c = 0; c < 3; c++) {
    const at = (i, j) => image.data[(j * image.width + i) * 4 + c];
    const a = at(left, top) + (at(right, top) - at(left, top)) * (x - left);
    const b = at(left, bottom) + (at(right, bottom) - at(left, bottom)) * (x - left);
    color[c] = a + (b - a) * (y - top);
  }
}

export function readMaterial(raw, index, detailed, photos) {
  const photo = detailed ? readPhoto(raw, photos) : null;
  const color = parseColor(raw.color, [200, 200, 200]);
  const pattern = Object.hasOwn(PATTERNS, raw.pattern) ? raw.pattern : 'solid';
  const repeat = (Array.isArray(raw.repeat) ? raw.repeat : raw.pattern === 'photo' ? [1, 1] : [4, 4]).map((v) => clamp(Number(v) || 0, -64, 64));
  const stripes = pattern === 'stripes';
  const whole = (v) => Math.max(1, Math.abs(Math.round(v)));
  return {
    color,
    color2: parseColor(raw.color2, color.map((c) => c * 0.65)),
    pattern,
    photo,
    ru: stripes ? Math.round(repeat[0]) : whole(repeat[0]),
    rv: stripes ? repeat[1] ?? 0 : whole(repeat[1] ?? 1),
    ratio: clamp(Number(raw.ratio) || 0.5, 0.05, 0.95),
    grain: detailed ? clamp(Number(raw.grain ?? 0.25) || 0, 0, 1) : 0,
    wear: detailed ? clamp(Number(raw.wear) || 0, 0, 1) : 0,
    relief: detailed ? clamp(Number(raw.relief ?? 0.5) || 0, 0, 1) : 0,
    seed: index * 17 + 3,
    finish: Object.hasOwn(FINISHES, raw.finish) ? raw.finish : 'matte',
  };
}

// Printed or painted designs: they change the color but not the surface
const FLAT_PATTERNS = new Set(['solid', 'stripes', 'checker', 'dots', 'gradient']);
const SAMPLES = [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]];

const GRIME = [58, 49, 39];

// Dirt gathers near the edges and in patches; thin chips let a lighter layer show through.
// "faces" parts (boxes, plates) have an edge on their four sides, round ones only at both ends.
function applyWear(color, u, v, m) {
  const ends = Math.min(v, 1 - v);
  const edge = Math.max(0, m.faces ? Math.min(u, 1 - u, ends) : ends);
  const patches = layered(u, v, 4, 4, m.seed + 11);
  const fine = noise(u, v, 48, 48, m.seed + 15);
  const dirt = m.wear * clamp((1 - smooth(0, 0.16, edge)) * (0.25 + patches * 0.6) + smooth(0.5, 0.8, patches) * 0.45, 0, 0.8);
  const chip = m.wear * (1 - smooth(0.004, 0.022, edge)) * smooth(0.45, 0.7, fine * 0.6 + patches * 0.4) * 0.5;
  for (let c = 0; c < 3; c++) {
    color[c] += (GRIME[c] - color[c]) * dirt * (0.75 + fine * 0.25);
    color[c] += (Math.min(235, color[c] * 1.5 + 45) - color[c]) * chip;
  }
  return -chip * 0.6;
}

// The pattern continues into the padding, which avoids seams when the texture is scaled down.
// Returns the height of every pixel when the material has relief.
function paint(data, size, cell, m) {
  const pattern = m.photo ? null : PATTERNS[m.pattern];
  const { pad } = cell;
  const w = cell.w - pad * 2;
  const h = cell.h - pad * 2;
  const heights = m.relief ? new Float32Array(cell.w * cell.h) : null;
  const color = [0, 0, 0];
  for (let y = 0; y < cell.h; y++) {
    for (let x = 0; x < cell.w; x++) {
      const u = (x - pad + 0.5) / w;
      const v = 1 - (y - pad + 0.5) / h;
      let height = 0;
      if (m.photo) {
        samplePhoto(m.photo, u, v, m, color);
        height = (color[0] + color[1] + color[2]) / 765;
      } else {
        let k = 0;
        if (pattern) for (const [sx, sy] of SAMPLES) k += pattern((x - pad + sx) / w, 1 - (y - pad + sy) / h, m) / 4;
        for (let c = 0; c < 3; c++) color[c] = m.color[c] + (m.color2[c] - m.color[c]) * k;
        if (!FLAT_PATTERNS.has(m.pattern)) height = -k;
      }
      let light = 1;
      if (m.grain) {
        const fine = noise(u, v, 96, 96, m.seed + 9) - 0.5;
        light += m.grain * ((layered(u, v, 5, 5, m.seed + 5) - 0.5) * 0.45 + fine * 0.16);
        height += fine * m.grain * 0.25;
      }
      if (m.wear) height += applyWear(color, u, v, m);
      if (heights) heights[y * cell.w + x] = height;
      const o = ((cell.y + y) * size + cell.x + x) * 4;
      for (let c = 0; c < 3; c++) data[o + c] = clamp(color[c] * light, 0, 255);
    }
  }
  return heights;
}

function paintNormals(data, size, cell, heights, relief) {
  const strength = relief * (size / 512);
  for (let y = 0; y < cell.h; y++) {
    for (let x = 0; x < cell.w; x++) {
      const at = (i, j) => heights[clamp(j, 0, cell.h - 1) * cell.w + clamp(i, 0, cell.w - 1)];
      const nx = (at(x - 1, y) - at(x + 1, y)) * strength;
      const ny = (at(x, y + 1) - at(x, y - 1)) * strength;
      const length = Math.hypot(nx, ny, 1);
      const o = ((cell.y + y) * size + cell.x + x) * 4;
      data[o] = (nx / length) * 127.5 + 127.5;
      data[o + 1] = (ny / length) * 127.5 + 127.5;
      data[o + 2] = 127.5 / length + 127.5;
    }
  }
}

const isPlain = (m) => !m.photo && m.pattern === 'solid' && !m.grain && !m.wear;

function layout(materials, size) {
  const cells = new Map();
  const patterned = materials.filter((m) => !isPlain(m));
  const plain = materials.filter(isPlain);
  const place = (list, columns, w, h, top) => list.forEach((m, i) => {
    const pad = Math.min(Math.max(1, Math.round(size / 64)), Math.floor(Math.min(w, h) / 4));
    cells.set(m, { x: (i % columns) * w, y: top + Math.floor(i / columns) * h, w, h, pad });
  });

  if (!patterned.length) {
    const columns = Math.ceil(Math.sqrt(plain.length));
    const cell = Math.floor(size / columns);
    place(plain, columns, cell, cell, 0);
    return cells;
  }
  const small = Math.floor(size / PLAIN_PER_ROW);
  const strip = Math.ceil(plain.length / PLAIN_PER_ROW) * small;
  place(plain, PLAIN_PER_ROW, small, small, 0);
  const columns = Math.ceil(Math.sqrt(patterned.length));
  const rows = Math.ceil(patterned.length / columns);
  place(patterned, columns, Math.floor(size / columns), Math.floor((size - strip) / rows), strip);
  return cells;
}

function createLayer(size, color) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const context = canvas.getContext('2d');
  context.fillStyle = color;
  context.fillRect(0, 0, size, size);
  return { canvas, context, image: context.getImageData(0, 0, size, size) };
}

// Returns the color texture, the normal map (null when nothing has relief)
// and, for each material, a function that maps its 0..1 UVs to the texture
export function buildAtlas(materials, size) {
  const base = createLayer(size, '#000000');
  const normals = materials.some((m) => m.relief && !isPlain(m)) ? createLayer(size, '#8080ff') : null;

  const cells = layout(materials, size);
  const maps = materials.map((m) => {
    const { x, y, w, h, pad } = cells.get(m);
    const heights = paint(base.image.data, size, cells.get(m), m);
    if (heights && normals && !isPlain(m)) paintNormals(normals.image.data, size, cells.get(m), heights, m.relief);
    return (u, v) => [(x + pad + u * (w - pad * 2)) / size, (y + pad + (1 - v) * (h - pad * 2)) / size];
  });
  for (const layer of [base, normals]) layer?.context.putImageData(layer.image, 0, 0);
  return { canvas: base.canvas, normalCanvas: normals?.canvas ?? null, maps };
}
