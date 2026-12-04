import * as THREE from 'three';
import { LocalizedError } from '../i18n.js';
import { readTexture, readTree, triple } from './bbmodel.js';
import { automaticDisplay, readDesign } from './display.js';

// Only Java models keep how they are held. This makes a Java copy of the other Blockbench models (generic, Bedrock, entities...):
// without bones or animations, with only one texture, and inside the space that the game allows

const { degToRad, radToDeg } = THREE.MathUtils;
const MIN = -16;
const MAX = 32;
// Degrees that a cube can be straightened without being noticed too much
const TOLERANCE = 12;
const round = (value) => Math.round(value * 10000) / 10000 || 0;

const turnAround = (origin, rotation) => new THREE.Matrix4().makeTranslation(...origin)
  .multiply(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...rotation.map(degToRad), 'ZYX')))
  .multiply(new THREE.Matrix4().makeTranslation(...origin.map((v) => -v)));

// Java cubes turn around one axis, in steps of 22.5 degrees up to 45
function allowedTurn(quaternion) {
  let best = { error: Infinity };
  for (let axis = 0; axis < 3; axis++) {
    for (const angle of [0, -45, -22.5, 22.5, 45]) {
      const rotation = [0, 0, 0];
      rotation[axis] = angle;
      const error = radToDeg(quaternion.angleTo(new THREE.Quaternion().setFromEuler(new THREE.Euler(...rotation.map(degToRad)))));
      if (error < best.error - 1e-4) best = { rotation, error };
    }
  }
  return best;
}

// All the drawings in one square picture
function joinTextures(textures) {
  const width = Math.max(...textures.map(({ canvas }) => canvas.width));
  const height = Math.max(...textures.map(({ canvas }) => canvas.height));
  const columns = Math.ceil(Math.sqrt(textures.length));
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = THREE.MathUtils.ceilPowerOfTwo(Math.max(columns * width, Math.ceil(textures.length / columns) * height));
  const context = canvas.getContext('2d');
  const places = new Map(textures.map((texture, i) => {
    const place = [(i % columns) * width, Math.floor(i / columns) * height];
    context.drawImage(texture.canvas, ...place);
    return [texture, place];
  }));
  return { canvas, places };
}

export async function convertToItem(json, name) {
  const model = JSON.parse(json);
  const list = model.textures || [];
  const images = await Promise.all(list.map((texture) => readTexture(texture, model.resolution, [])));
  const blank = await readTexture({}, model.resolution, []);
  const findTexture = (id) => images[typeof id === 'string' ? list.findIndex((texture) => texture.uuid === id || String(texture.id) === id) : id] || blank;

  const owners = new Map();
  const walk = (items, matrix) => {
    for (const item of items) {
      if (typeof item === 'string') owners.set(item, matrix);
      else walk(item.children, matrix.clone().multiply(turnAround(triple(item.origin), triple(item.rotation))));
    }
  };
  walk(readTree(model), new THREE.Matrix4());

  let tilted = 0;
  const cubes = model.elements.filter((element) => (element.type || 'cube') === 'cube' && element.visibility !== false).map((element) => {
    const pivot = triple(element.origin);
    const matrix = (owners.get(element.uuid) || new THREE.Matrix4()).clone().multiply(turnAround(pivot, triple(element.rotation)));
    const { rotation, error } = allowedTurn(new THREE.Quaternion().setFromRotationMatrix(matrix));
    if (error > TOLERANCE) tilted++;
    const grow = Number(element.inflate) || 0;
    const ends = [triple(element.from), triple(element.to)];
    const low = ends[0].map((v, k) => Math.min(v, ends[1][k]) - grow);
    const high = ends[0].map((v, k) => Math.max(v, ends[1][k]) + grow);
    // The middle of the cube is the point that stays in its place, also when it is straightened
    const middle = low.map((v, k) => (v + high[k]) / 2);
    const center = new THREE.Vector3(...middle).applyMatrix4(matrix).toArray();
    return { element, rotation, center, half: high.map((v, k) => v - middle[k]) };
  });
  if (!cubes.length) throw new LocalizedError('error.bbmodelEmpty');
  if (tilted) throw new LocalizedError('error.itemTurns', { count: tilted });

  // These files have the middle on 0 and the Java ones on 8
  const low = [0, 1, 2].map((k) => Math.min(...cubes.map(({ center, half }) => center[k] - half[k])));
  const high = [0, 1, 2].map((k) => Math.max(...cubes.map(({ center, half }) => center[k] + half[k])));
  const start = [8, 0, 8];
  const fits = low.every((v, k) => v + start[k] >= MIN && high[k] + start[k] <= MAX);
  const scale = fits ? 1 : Math.min(1, (MAX - MIN) / Math.max(...high.map((v, k) => v - low[k])));
  const base = fits ? [0, 0, 0] : [(low[0] + high[0]) / 2, low[1], (low[2] + high[2]) / 2];
  if (!fits) start[1] = (high[1] - low[1]) * scale > MAX ? MIN : 0;

  const used = new Set();
  for (const { element } of cubes) for (const face of Object.values(element.faces || {})) if (face.texture !== null && face.uv) used.add(findTexture(face.texture));
  if (!used.size) used.add(blank);
  const only = used.size === 1 ? [...used][0] : null;
  // An animated drawing is kept as it is
  const { canvas, places } = only?.frames ? { canvas: only.canvas, places: new Map([[only, [0, 0]]]) } : joinTextures([...used]);
  const size = canvas.width;

  const elements = cubes.map(({ element, rotation, center, half }) => {
    const place = center.map((v, k) => (v - base[k]) * scale + start[k]);
    const glows = Object.values(element.faces || {}).some((face) => face.texture !== null && findTexture(face.texture).glow);
    return {
      name: String(element.name || 'cube'),
      box_uv: false,
      rescale: false,
      locked: false,
      light_emission: Number(element.light_emission) || (glows ? 15 : 0),
      from: place.map((v, k) => round(v - half[k] * scale)),
      to: place.map((v, k) => round(v + half[k] * scale)),
      autouv: 0,
      color: element.color || 0,
      rotation,
      origin: place.map(round),
      faces: Object.fromEntries(Object.entries(element.faces || {}).map(([side, face]) => {
        if (face.texture === null || !face.uv) return [side, { uv: [0, 0, 0, 0], texture: null }];
        const texture = findTexture(face.texture);
        const [x, y] = places.get(texture);
        const uv = face.uv.map((v, i) => round((i % 2 ? y + (v / texture.height) * texture.canvas.height : x + (v / texture.width) * texture.canvas.width)));
        return [side, { uv, texture: 0, ...(face.rotation ? { rotation: face.rotation } : {}) }];
      })),
      type: 'cube',
      uuid: crypto.randomUUID(),
    };
  });

  const result = {
    meta: { format_version: '4.5', model_format: 'java_block', box_uv: false },
    name,
    parent: '',
    ambientocclusion: true,
    front_gui_light: true,
    resolution: { width: size, height: size },
    elements,
    outliner: elements.map(({ uuid }) => uuid),
    textures: [{
      path: '',
      name: `${name.toLowerCase()}.png`,
      folder: 'item',
      namespace: '',
      id: '0',
      width: size,
      height: size * (only?.count || 1),
      uv_width: size,
      uv_height: size,
      particle: true,
      render_mode: 'default',
      frame_time: only?.frameTime || 1,
      frame_interpolate: Boolean(only?.frames && !only.frames.sharp),
      visible: true,
      internal: true,
      saved: false,
      uuid: crypto.randomUUID(),
      source: (only?.frames?.canvas || canvas).toDataURL('image/png'),
    }],
  };
  return JSON.stringify({ ...result, display: automaticDisplay(readDesign(result), 'item') });
}
