import * as THREE from 'three';
import { LocalizedError } from '../i18n.js';
import { buildClips, valueAt } from './animation.js';
import { SIDES, buildGroup, placeOnFace } from './minecraft.js';
import { readMolang } from './molang.js';
import { readStoredParticles } from './particles.js';

// Opens .bbmodel files made here or in Blockbench (versions 4 and 5), with their animations, animated textures and particles.
// The file looks north (-Z) and the viewer shows the front on +Z, so everything turns half a circle.

const BAKE_RATE = 30;
const MAX_LENGTH = 120;
const CURVES = { linear: 'linear', step: 'step' };
// Before version 5, files kept the turns in X and Y and the moves in X with the opposite sign
const SIGNS = {
  4: { rotation: [1, -1, -1], position: [1, 1, -1], scale: [1, 1, 1] },
  5: { rotation: [-1, 1, -1], position: [-1, 1, -1], scale: [1, 1, 1] },
};

const list = (value) => (Array.isArray(value) ? value : []);
const triple = (value, fallback = [0, 0, 0]) => (Array.isArray(value) && value.length >= 3 ? value.slice(0, 3).map((v) => Number(v) || 0) : fallback);
const turn = ([x, y, z]) => [-x, y, -z];
const baseName = (path) => String(path || '').split(/[\\/]/).pop().toLowerCase();

export const isVersion5 = (model) => parseFloat(model.meta?.format_version) >= 5;

// Version 5 keeps the data of the groups apart from the tree; version 4 keeps everything in the tree
export function readTree(model) {
  const data = new Map(list(model.groups).map((group) => [group.uuid, group]));
  const read = (items) => list(items).map((item) => (typeof item === 'string' ? item : { ...data.get(item.uuid), ...item, children: read(item.children) }));
  return read(model.outliner);
}

async function loadImage(texture, files) {
  let blob = null;
  if (/^data:image\//.test(texture.source || '')) blob = await (await fetch(texture.source)).blob();
  else {
    const names = [texture.name, texture.path].map(baseName).filter(Boolean);
    const file = files.find(({ name }) => names.includes(baseName(name)));
    if (file) blob = new Blob([file.bytes]);
  }
  return blob ? createImageBitmap(blob).catch(() => null) : null;
}

async function readTexture(texture, resolution, files) {
  const image = await loadImage(texture, files);
  const width = Number(texture.uv_width) || Number(resolution?.width) || image?.width || 16;
  const height = Number(texture.uv_height) || Number(resolution?.height) || image?.height || 16;
  const canvas = document.createElement('canvas');
  canvas.width = image?.width || 16;
  const tall = image ? image.height / ((canvas.width * height) / width) : 1;
  const count = Number.isInteger(tall) ? tall : 1;
  canvas.height = image ? image.height / count : 16;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (image) context.drawImage(image, 0, 0);
  else {
    context.fillStyle = '#b9b4ad';
    context.fillRect(0, 0, canvas.width, canvas.height);
  }

  let frames = null;
  if (count > 1 && canvas.width === canvas.height) {
    const strip = document.createElement('canvas');
    strip.width = image.width;
    strip.height = image.height;
    strip.getContext('2d').drawImage(image, 0, 0);
    const frameTime = Math.max(1, Number(texture.frame_time) || 1);
    frames = { canvas: strip, size: canvas.width, count, frameTime, seconds: (frameTime * count) / 20, sharp: !texture.frame_interpolate };
  }
  const alpha = context.getImageData(0, 0, canvas.width, canvas.height).data;
  // Glass and ghosts have pixels that are neither solid nor empty
  const isClear = (uvs) => {
    const us = uvs.map((uv) => uv[0] * canvas.width);
    const vs = uvs.map((uv) => uv[1] * canvas.height);
    for (let y = Math.max(0, Math.floor(Math.min(...vs) + 0.1)); y < Math.min(canvas.height, Math.max(...vs) - 0.1); y++) {
      for (let x = Math.max(0, Math.floor(Math.min(...us) + 0.1)); x < Math.min(canvas.width, Math.max(...us) - 0.1); x++) {
        const value = alpha[(y * canvas.width + x) * 4 + 3];
        if (value > 20 && value < 235) return true;
      }
    }
    return false;
  };
  return { canvas, frames, width, height, isClear, missing: !image, glow: ['emissive', 'additive'].includes(texture.render_mode) };
}

function readBones(tree, point) {
  const bones = new Map();
  const ids = new Map();
  const owners = new Map();
  const walk = (items, parent) => {
    for (const item of items) {
      if (typeof item === 'string') {
        owners.set(item, parent);
        continue;
      }
      const wanted = String(item.name || 'group');
      let name = wanted;
      for (let i = 2; bones.has(name); i++) name = `${wanted}_${i}`;
      bones.set(name, { name, parent, pivot: point(triple(item.origin)), rotation: turn(triple(item.rotation)) });
      if (item.uuid) ids.set(item.uuid, name);
      walk(item.children, name);
    }
  };
  walk(tree, null);
  return { bones, ids, owners };
}

function cubeFaces(element, cube, findTexture) {
  const faces = [];
  for (const [side, { java, axis }] of Object.entries(SIDES)) {
    const face = element.faces?.[java];
    const texture = face && findTexture(face.texture);
    if (!texture || !Array.isArray(face.uv)) continue;
    if ([0, 1, 2].some((k) => k !== axis && cube.from[k] === cube.to[k])) continue;
    let [u1, v1, u2, v2] = face.uv.map(Number);
    // Seen from above, the half turn also turns the drawing
    if (side === 'top' || side === 'bottom') [u1, v1, u2, v2] = [u2, v2, u1, v1];
    const corners = [[u1, v1], [u2, v1], [u2, v2], [u1, v2]].map(([u, v]) => [u / texture.width, v / texture.height]);
    const steps = ((Math.round((Number(face.rotation) || 0) / 90) % 4) + 4) % 4;
    const place = placeOnFace(cube, side);
    faces.push({
      cube,
      texture,
      uvs: corners.map((_, i) => corners[(i + 4 - steps) % 4]),
      points: [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v]) => place(u, v)),
    });
  }
  return faces;
}

// Corners of a free face come in any order: they are sorted around its center
function sortCorners(keys, vertices) {
  if (keys.length < 4) return keys;
  const points = keys.map((key) => new THREE.Vector3(...vertices[key]));
  const center = points.reduce((sum, p) => sum.add(p), new THREE.Vector3()).divideScalar(points.length);
  const x = points[0].clone().sub(center).normalize();
  const normal = new THREE.Vector3().crossVectors(x, points[1].clone().sub(center));
  if (normal.lengthSq() < 1e-8) normal.crossVectors(x, points[2].clone().sub(center));
  const y = new THREE.Vector3().crossVectors(normal.normalize(), x);
  const angle = (p) => Math.atan2(p.clone().sub(center).dot(y), p.clone().sub(center).dot(x));
  return keys.map((key, i) => [key, angle(points[i])]).sort((a, b) => a[1] - b[1]).map(([key]) => key);
}

function meshFaces(element, cube, findTexture) {
  const vertices = Object.fromEntries(Object.entries(element.vertices || {}).map(([key, value]) => [key, triple(value)]));
  return Object.values(element.faces || {}).flatMap((face) => {
    const texture = findTexture(face.texture);
    const keys = sortCorners(list(face.vertices).filter((key) => vertices[key]), vertices);
    if (!texture || keys.length < 3) return [];
    return [{
      cube,
      texture,
      double: true,
      uvs: keys.map((key) => [(Number(face.uv?.[key]?.[0]) || 0) / texture.width, (Number(face.uv?.[key]?.[1]) || 0) / texture.height]),
      points: keys.map((key) => turn(vertices[key]).map((v, k) => v + cube.origin[k])),
    }];
  });
}

function readKeyframes(frames, channel, length, signs, variables) {
  const rest = channel === 'scale' ? 1 : 0;
  const keys = frames.map((frame) => {
    const data = frame.data_points?.[0] || {};
    const values = ['x', 'y', 'z'].map((axis) => readMolang(data[axis] === undefined || String(data[axis]).trim() === '' ? rest : data[axis], variables));
    return { time: Number(frame.time) || 0, values, curve: CURVES[frame.interpolation] || 'smooth' };
  }).sort((a, b) => a.time - b.time);
  const unknown = keys.some((key) => key.values.includes(null));
  const at = (time) => keys.map((key) => ({
    time: key.time,
    value: key.values.map((value, k) => {
      const number = value ? value(time) : rest;
      return (Number.isFinite(number) ? number : rest) * signs[k];
    }),
  }));
  const { curve } = keys[0];
  const simple = keys.every((key) => key.curve === curve && key.values.every((value) => !value || value(0) === value(0.137)));
  if (simple) return { track: { keys: at(0), curve }, unknown };
  // Formulas and mixed curves are measured many times, and joined with lines
  const count = Math.max(1, Math.round(length * BAKE_RATE));
  const baked = Array.from({ length: count + 1 }, (_, i) => {
    const time = (length * i) / count;
    const before = keys.findLast((key) => key.time <= time) || keys[0];
    return { time, value: valueAt({ keys: at(time), curve: before.curve }, time, false) };
  });
  return { track: { keys: baked, curve: 'linear' }, unknown };
}

function readAnimations(model, ids) {
  const signs = SIGNS[isVersion5(model) ? 5 : 4];
  let unknown = false;
  const variables = new Map();
  for (const line of String(model.variable_placeholders || '').split('\n')) {
    const [name, formula] = line.split('=').map((part) => part.trim().toLowerCase());
    const value = formula && readMolang(formula, variables);
    if (value) variables.set(name, value);
  }
  const animations = [];
  for (const raw of list(model.animations)) {
    const animators = Object.entries(raw.animators || {}).filter(([id, item]) => ids.has(id) && list(item?.keyframes).length);
    const last = Math.max(0, ...animators.flatMap(([, item]) => item.keyframes.map((frame) => Number(frame.time) || 0)));
    const length = Math.min(MAX_LENGTH, Number(raw.length) || last);
    if (!(length > 0)) continue;
    const tracks = new Map();
    for (const [id, item] of animators) {
      const channels = {};
      for (const channel of Object.keys(signs)) {
        const frames = item.keyframes.filter((frame) => frame.channel === channel);
        if (!frames.length) continue;
        const result = readKeyframes(frames, channel, length, signs[channel], variables);
        channels[channel] = result.track;
        unknown ||= result.unknown;
      }
      if (Object.keys(channels).length) tracks.set(ids.get(id), channels);
    }
    if (tracks.size) animations.push({ name: String(raw.name || 'animation'), length, loop: raw.loop === 'loop' || raw.loop === true ? 'loop' : 'once', tracks });
  }
  return { animations, unknown };
}

// files: what was dropped, because old models keep their textures in other files
export async function openBlockbench(file, files) {
  let model;
  try {
    model = JSON.parse(new TextDecoder().decode(file.bytes));
  } catch {
    throw new LocalizedError('error.bbmodel');
  }
  if (!Array.isArray(model?.elements)) throw new LocalizedError('error.bbmodel');
  const java = model.meta?.model_format === 'java_block';
  const shift = java ? 8 : 0;
  const point = ([x, y, z]) => [shift - x, y, shift - z];
  const { bones, ids, owners } = readBones(readTree(model), point);

  const images = await Promise.all(list(model.textures).map((texture) => readTexture(texture, model.resolution, files)));
  const blank = await readTexture({}, model.resolution, []);
  // A face with "null" does not exist, and one without a texture is painted with a plain color
  const findTexture = (id) => {
    if (id === null) return null;
    const index = typeof id === 'string' ? list(model.textures).findIndex((texture) => texture.uuid === id || String(texture.id) === id) : id;
    return images[index] || blank;
  };

  const faces = [];
  let cubes = 0;
  for (const element of model.elements) {
    const type = element.type || 'cube';
    if (element.visibility === false || !['cube', 'mesh'].includes(type)) continue;
    const cube = { bone: owners.get(element.uuid) ?? null, rotation: turn(triple(element.rotation)), origin: point(triple(element.origin)) };
    let added;
    if (type === 'mesh') added = meshFaces(element, cube, findTexture);
    else {
      const grow = Number(element.inflate) || 0;
      const a = point(triple(element.from));
      const b = point(triple(element.to));
      cube.from = a.map((v, k) => Math.min(v, b[k]) - grow);
      cube.to = a.map((v, k) => Math.max(v, b[k]) + grow);
      added = cubeFaces(element, cube, findTexture);
    }
    if (added.length) cubes++;
    for (const face of added) {
      const glow = Number(element.light_emission) > 0 || face.texture.glow;
      faces.push({ ...face, canvas: face.texture.canvas, finish: glow ? 'glow' : face.texture.isClear(face.uvs) ? 'clear' : 'solid' });
    }
  }
  if (!faces.length) throw new LocalizedError('error.bbmodelEmpty');

  const { animations, unknown } = readAnimations(model, ids);
  const name = baseName(file.name).replace(/\.bbmodel$/, '').replace(/[^\w-]+/g, '_') || 'model';
  const { group, nodes } = buildGroup(name, faces, bones, blank.canvas, animations.length > 0);
  const box = new THREE.Box3();
  for (const mesh of group.children) if (mesh.isMesh) box.union(new THREE.Box3().setFromBufferAttribute(mesh.geometry.attributes.position));

  const used = [...new Set(faces.map((face) => face.texture))];
  const warnings = [];
  if (used.some((texture) => texture.missing)) warnings.push({ key: 'warn.bbmodelTexture' });
  if (unknown) warnings.push({ key: 'warn.molang' });
  const kind = java ? (model.textures?.[0]?.folder === 'block' ? 'block' : 'item') : 'entity';
  return {
    group,
    clips: buildClips(animations, bones, nodes),
    warnings,
    native: {
      json: JSON.stringify(model),
      kind,
      cubes,
      // The viewer and the pack only work with one animated texture
      frames: used.length === 1 ? used[0].frames : null,
      emitters: readStoredParticles(model, bones),
      animations: animations.map((item) => item.name),
      box: { min: box.min.toArray().map((v) => v * 16), max: box.max.toArray().map((v) => v * 16) },
      pack: kind === 'entity' || (used.length === 1 && !used[0].missing && Boolean(model.display?.thirdperson_righthand?.scale)),
    },
  };
}
