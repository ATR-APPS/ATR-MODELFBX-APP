// Original textures of models made by other people. Their cubes are described like the ones of this app,
// but each face copies its pixels from "sources" instead of being painted with a material.

const MAX_COLORS = 14;
const MIN_DISTANCE = 46;

const toHex = (color) => `#${color.map((c) => c.toString(16).padStart(2, '0')).join('')}`;
const toRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

// Pixels of the textures of the current model, ready before building because painting is synchronous
const loaded = new Map();

export async function loadSources(spec) {
  const images = (spec?.sources || []).map((source) => source.image);
  for (const image of loaded.keys()) if (!images.includes(image)) loaded.delete(image);
  await Promise.all(images.filter((image) => !loaded.has(image)).map(async (image) => {
    const bitmap = await createImageBitmap(await (await fetch(image)).blob());
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    loaded.set(image, context.getImageData(0, 0, canvas.width, canvas.height));
  }));
}

// Size in pixels of a face, and how to read them as they are seen from outside.
// skin: { t: number of its source, uv: top-left, top-right and bottom-left corners }
export function readSkin(spec, skin) {
  const source = spec.sources[skin.t];
  const { data, width, height } = loaded.get(source.image);
  const frame = height / source.count;
  const [ax, ay, bx, by, cx, cy] = skin.uv.map((v, i) => (i % 2 ? (v * frame) / source.height : (v * width) / source.width));
  const w = Math.max(1, Math.round(Math.abs(bx - ax) + Math.abs(by - ay)));
  const h = Math.max(1, Math.round(Math.abs(cx - ax) + Math.abs(cy - ay)));
  const clamp = (v, size) => Math.min(size - 1, Math.max(0, Math.floor(v)));
  return {
    w,
    h,
    count: source.count,
    pixelAt(x, y, progress = 0) {
      const u = (x + 0.5) / w;
      const v = (y + 0.5) / h;
      const px = clamp(ax + (bx - ax) * u + (cx - ax) * v, width);
      const py = clamp(ay + (by - ay) * u + (cy - ay) * v, frame) + Math.floor(progress * source.count) * frame;
      const o = (py * width + px) * 4;
      return [data[o], data[o + 1], data[o + 2], data[o + 3]];
    },
  };
}

export function hasTransparency({ w, h, pixelAt }) {
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (pixelAt(x, y)[3] < 250) return true;
  return false;
}

// Index of the most similar main color
export function colorMatcher(colors) {
  const list = colors.map(toRgb);
  const known = new Map();
  return (color) => {
    const key = (color[0] << 16) | (color[1] << 8) | color[2];
    if (!known.has(key)) {
      let best = 0;
      for (let i = 1; i < list.length; i++) if (distance(color, list[i]) < distance(color, list[best])) best = i;
      known.set(key, best);
    }
    return known.get(key);
  };
}

// The main colors of the model in "spec.colors", and the ones of each cube in "colors": Claude uses them to point to pixels
export function findColors(spec) {
  const counts = new Map();
  const faces = spec.cubes.map((cube) => Object.values(cube.skin).map((skin) => readSkin(spec, skin)));
  const eachPixel = (list, callback) => list.forEach(({ w, h, pixelAt }) => {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const pixel = pixelAt(x, y);
        if (pixel[3] > 100) callback(pixel);
      }
    }
  });
  for (const list of faces) {
    eachPixel(list, ([r, g, b]) => {
      const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
      const entry = counts.get(key) || [0, 0, 0, 0];
      counts.set(key, [entry[0] + r, entry[1] + g, entry[2] + b, entry[3] + 1]);
    });
  }
  const groups = [...counts.values()].sort((a, b) => b[3] - a[3]).map(([r, g, b, n]) => [r, g, b].map((v) => Math.round(v / n)));
  const chosen = [];
  for (const color of groups) {
    if (chosen.length < MAX_COLORS && chosen.every((other) => distance(color, other) > MIN_DISTANCE)) chosen.push(color);
  }
  spec.colors = chosen.map(toHex);
  if (!chosen.length) return;
  const match = colorMatcher(spec.colors);
  spec.cubes.forEach((cube, i) => {
    const share = new Array(chosen.length).fill(0);
    eachPixel(faces[i], (pixel) => { share[match(pixel)]++; });
    const total = share.reduce((sum, n) => sum + n, 0);
    cube.colors = share.map((n, k) => [n, k]).filter(([n]) => n > total * 0.08).sort((a, b) => b[0] - a[0]).slice(0, 4).map(([, k]) => spec.colors[k]);
  });
}

const reaches = (entry, cube) => !Array.isArray(entry?.cubes) || entry.cubes.includes(cube);

// Faces that share the same pixels can only share their painted copy if the same changes reach them
export function changesKey(spec, cube) {
  const lists = [spec.recolor, spec.textureAnimation?.original];
  return lists.map((list) => (Array.isArray(list) ? list : []).map((entry) => Number(reaches(entry, cube))).join('')).join('|');
}

// Moves a main color to another one, keeping the light and dark details around it
export function readRecolor(spec, problems) {
  const match = colorMatcher(spec.colors || []);
  const changes = (Array.isArray(spec.recolor) ? spec.recolor : []).flatMap((entry) => {
    const index = (spec.colors || []).indexOf(String(entry?.from).toLowerCase());
    if (index >= 0 && /^#[0-9a-f]{6}$/i.test(entry.to)) {
      const from = toRgb(spec.colors[index]);
      return [{ entry, index, move: toRgb(entry.to.toLowerCase()).map((v, k) => v - from[k]) }];
    }
    problems.push(`recolor: "from" must be one of the "colors" of the model and "to" a color like "#3a7bd5" (${JSON.stringify(entry)})`);
    return [];
  });
  return (cube) => {
    const mine = changes.filter(({ entry }) => reaches(entry, cube));
    if (!mine.length) return null;
    return (color) => {
      const index = match(color);
      const change = mine.find((item) => item.index === index);
      return change ? color.map((v, k) => Math.min(255, Math.max(0, v + change.move[k]))) : color;
    };
  };
}

// The effects of the animated texture that reach a cube
export function effectsOf(effects, cube) {
  return effects.filter((effect) => !effect.cubes || effect.cubes.has(cube));
}
