import * as THREE from 'three';
import { buildClips, checkGround, readAnimations, writeAnimations } from './animation.js';
import { PARTICLES_FIELD, readParticles } from './particles.js';
import { changesKey, colorMatcher, effectsOf, hasTransparency, readRecolor, readSkin } from './skins.js';
import { readTextureMotion } from './texture-motion.js';
import { paintFace, readArt, readPixelMaterial, textSeed } from './pixel-art.js';

// Minecraft models: cubes in bones, measured in pixels (16 = one block), with one pixel-art texture.
// The model is designed facing +Z; the .bbmodel is turned half a circle because Minecraft's front is north (-Z).

const MAX_CUBES = 500;
export const MAX_IMPORTED_CUBES = 1000;
const MAX_STRIP = 8192;
const MAX_TEXTURE = 2048;
const KINDS = ['item', 'block', 'entity'];
// Java item and block models live in a 3x3x3 block space
const JAVA_MIN = [-24, -16, -24];
const JAVA_MAX = [24, 32, 24];
const NUDGE = 0.02;
const UV_INSET = 0.03;

// corner: top-left of the face seen from outside; right and down: its axes
export const SIDES = {
  front: { axis: 2, sign: 1, right: [0, 1], down: [1, -1], java: 'north' },
  back: { axis: 2, sign: -1, right: [0, -1], down: [1, -1], java: 'south' },
  right: { axis: 0, sign: 1, right: [2, -1], down: [1, -1], java: 'west' },
  left: { axis: 0, sign: -1, right: [2, 1], down: [1, -1], java: 'east' },
  top: { axis: 1, sign: 1, right: [0, 1], down: [2, 1], java: 'up' },
  bottom: { axis: 1, sign: -1, right: [0, 1], down: [2, -1], java: 'down' },
};
const SIDE_NAMES = Object.keys(SIDES);
const OPPOSITE = { front: 'back', back: 'front', left: 'right', right: 'left', top: 'bottom', bottom: 'top' };

const round = (x) => Math.round(x * 1000) / 1000 || 0;
const triple = (value, fallback) => (Array.isArray(value) && value.length >= 3 && value.slice(0, 3).every(Number.isFinite) ? value.slice(0, 3) : fallback);
const swapSide = (name) => {
  const swapped = name.replace(/left|right/i, (word) => ({ left: 'right', right: 'left', Left: 'Right', Right: 'Left' })[word] || word);
  return swapped === name ? `${name}_2` : swapped;
};
const mirrorPoint = ([x, y, z]) => [-x, y, z];
const mirrorTurn = ([x, y, z]) => [x, -y, -z];

export const isMinecraft = (spec) => Array.isArray(spec?.cubes);

function readBones(spec, java, problems) {
  const bones = new Map();
  for (const raw of Array.isArray(spec.bones) ? spec.bones.slice(0, spec.imported ? 1000 : 200) : []) {
    if (!raw?.name || bones.has(String(raw.name))) continue;
    let rotation = triple(raw.rotation, [0, 0, 0]);
    if (java && rotation.some(Boolean)) {
      problems.push(`bone ${raw.name}: items and blocks cannot have rotated bones, rotate the cubes instead`);
      rotation = [0, 0, 0];
    }
    bones.set(String(raw.name), { name: String(raw.name), parent: raw.parent ? String(raw.parent) : null, pivot: triple(raw.pivot, [0, 0, 0]), rotation, mirrorAs: raw.mirrorAs ? String(raw.mirrorAs) : null });
  }
  for (const bone of bones.values()) {
    // Unknown parents and loops become root bones
    const seen = new Set([bone.name]);
    for (let parent = bone.parent; parent; parent = bones.get(parent).parent) {
      if (!bones.has(parent) || seen.has(parent)) {
        bone.parent = null;
        break;
      }
      seen.add(parent);
    }
  }
  return bones;
}

// Java models only turn around one axis, in steps of 22.5 degrees up to 45
function javaRotation(rotation, name, problems) {
  const axis = rotation.map(Math.abs).indexOf(Math.max(...rotation.map(Math.abs)));
  const snapped = [0, 0, 0];
  snapped[axis] = Math.min(45, Math.max(-45, Math.round(rotation[axis] / 22.5) * 22.5)) || 0;
  if (snapped.some((angle, i) => Math.abs(angle - rotation[i]) > 0.1)) {
    problems.push(`cube ${name}: rotation [${rotation}] became [${snapped}]; items and blocks only allow one axis with -45, -22.5, 22.5 or 45`);
  }
  return snapped;
}

function readCubes(spec, bones, java, problems) {
  const cubes = [];
  spec.cubes.slice(0, spec.imported ? MAX_IMPORTED_CUBES : MAX_CUBES).forEach((raw, i) => {
    const name = String(raw?.name || `cube_${i + 1}`);
    const a = triple(raw?.from, null);
    const b = triple(raw?.to, null);
    if (!a || !b) {
      problems.push(`cube ${name}: "from" and "to" need 3 numbers`);
      return;
    }
    const from = a.map((v, k) => round(Math.min(v, b[k])));
    const to = a.map((v, k) => round(Math.max(v, b[k])));
    if (from.filter((v, k) => v === to[k]).length > 1) {
      problems.push(`cube ${name}: it has no size`);
      return;
    }
    if (raw.bone && !bones.has(String(raw.bone))) problems.push(`cube ${name}: unknown bone "${raw.bone}"`);
    const rotation = triple(raw.rotation, [0, 0, 0]);
    const cube = {
      name,
      raw,
      from,
      to,
      bone: bones.has(String(raw.bone)) ? String(raw.bone) : null,
      rotation: java && !raw.skin ? javaRotation(rotation, name, problems) : rotation,
      origin: triple(raw.origin, from.map((v, k) => (v + to[k]) / 2)),
      mirrored: false,
      seed: textSeed(name),
    };
    cubes.push(cube);
    if (raw.mirror) cubes.push(mirrorCube(cube, cube.bone));
  });
  return cubes;
}

function mirrorCube(cube, bone) {
  return {
    ...cube,
    name: swapSide(cube.name),
    bone,
    from: [round(-cube.to[0]), cube.from[1], cube.from[2]],
    to: [round(-cube.from[0]), cube.to[1], cube.to[2]],
    rotation: mirrorTurn(cube.rotation),
    origin: mirrorPoint(cube.origin),
    mirrored: !cube.mirrored,
  };
}

// "mirrorAs" copies a whole limb, with its child bones and cubes, to the other side
function mirrorBones(bones, cubes) {
  for (const bone of [...bones.values()].filter((item) => item.mirrorAs)) {
    const names = new Map([[bone.name, bone.mirrorAs]]);
    for (let added = true; added;) {
      added = false;
      for (const child of bones.values()) {
        if (!names.has(child.name) && names.has(child.parent)) {
          names.set(child.name, swapSide(child.name));
          added = true;
        }
      }
    }
    if ([...names.values()].some((name) => bones.has(name))) continue;
    for (const [name, copy] of names) {
      const source = bones.get(name);
      bones.set(copy, { name: copy, parent: names.get(source.parent) ?? source.parent, pivot: mirrorPoint(source.pivot), rotation: mirrorTurn(source.rotation), mirrorAs: null });
    }
    cubes.push(...cubes.filter((cube) => names.has(cube.bone)).map((cube) => mirrorCube(cube, names.get(cube.bone))));
  }
}

function fitJava(cubes, bones, problems) {
  const box = new THREE.Box3();
  for (const cube of cubes) box.expandByPoint(new THREE.Vector3(...cube.from)).expandByPoint(new THREE.Vector3(...cube.to));
  const min = box.min.toArray();
  const max = box.max.toArray();
  let scale = 1;
  for (let k = 0; k < 3; k++) {
    if (max[k] > JAVA_MAX[k]) scale = Math.min(scale, JAVA_MAX[k] / max[k]);
    if (min[k] < JAVA_MIN[k]) scale = Math.min(scale, JAVA_MIN[k] / min[k]);
  }
  if (scale >= 1) return 1;
  problems.push(`The model is too big for an item or block and was scaled to ${Math.round(scale * 100)}%: keep x and z between -24 and 24, and y between -16 and 32`);
  for (const item of [...cubes, ...bones.values()]) {
    for (const key of ['from', 'to', 'origin', 'pivot']) if (item[key]) item[key] = item[key].map((v) => v * scale);
  }
  return scale;
}

// Two faces on the same plane flicker in the game: the smaller cube is pushed out a little
function separateFaces(cubes) {
  const still = cubes.filter((cube) => !cube.rotation.some(Boolean));
  const area = (cube) => {
    const [x, y, z] = cube.to.map((v, k) => v - cube.from[k]);
    return x * y + y * z + x * z;
  };
  const sorted = [...still].sort((a, b) => area(b) - area(a));
  sorted.forEach((cube, i) => {
    if (cube.raw.skin) return;
    for (const { axis, sign } of Object.values(SIDES)) {
      if (cube.from[axis] === cube.to[axis]) continue;
      const key = sign > 0 ? 'to' : 'from';
      for (const other of sorted.slice(0, i)) {
        if (other.bone !== cube.bone || Math.abs(other[key][axis] - cube[key][axis]) > 0.004) continue;
        const overlaps = [0, 1, 2].every((k) => k === axis || (cube.from[k] < other.to[k] - 0.01 && cube.to[k] > other.from[k] + 0.01));
        if (overlaps) cube[key] = cube[key].map((v, k) => (k === axis ? round(v + sign * NUDGE) : v));
      }
    }
  });
}

// Faces buried in another cube of the same bone are never seen, even when the bone moves
function isHidden(cube, { axis, sign }, cubes, opaque) {
  if (cube.raw.skin || cube.rotation.some(Boolean)) return false;
  const plane = sign > 0 ? cube.to[axis] : cube.from[axis];
  return cubes.some((other) => other !== cube && other.bone === cube.bone && !other.rotation.some(Boolean) && opaque(other)
    && (sign > 0 ? other.from[axis] <= plane && other.to[axis] > plane : other.to[axis] >= plane && other.from[axis] < plane)
    && [0, 1, 2].every((k) => k === axis || (other.from[k] <= cube.from[k] && other.to[k] >= cube.to[k])));
}

// Shelf packing in the smallest power-of-two texture
function packRects(rects) {
  const sorted = [...rects].sort((a, b) => b.h - a.h || b.w - a.w);
  for (let size = 16; size <= MAX_TEXTURE; size *= 2) {
    let x = 0;
    let y = 0;
    let shelf = 0;
    const fits = sorted.every((rect) => {
      if (x + rect.w > size) {
        x = 0;
        y += shelf;
        shelf = 0;
      }
      if (rect.w > size || y + rect.h > size) return false;
      Object.assign(rect, { x, y });
      x += rect.w;
      shelf = Math.max(shelf, rect.h);
      return true;
    });
    if (fits) return size;
  }
  throw new Error('The texture is too big: use fewer pixels or a smaller model');
}

function boneMatrices(bones) {
  const matrices = new Map();
  const matrixOf = (name) => {
    if (!name) return new THREE.Matrix4();
    if (!matrices.has(name)) {
      const { parent, pivot, rotation } = bones.get(name);
      matrices.set(name, matrixOf(parent).clone().multiply(turnAround(pivot, rotation)));
    }
    return matrices.get(name);
  };
  return matrixOf;
}

// Blockbench turns around X first, then Y, then Z
function turnAround(pivot, rotation) {
  const [x, y, z] = rotation.map(THREE.MathUtils.degToRad);
  return new THREE.Matrix4().makeTranslation(...pivot)
    .multiply(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(x, y, z, 'ZYX')))
    .multiply(new THREE.Matrix4().makeTranslation(...pivot.map((v) => -v)));
}

// Place in the model of a point of a face, before any rotation
export function placeOnFace(cube, side) {
  const { axis, sign, right, down } = SIDES[side];
  return (u, v) => {
    const point = [0, 0, 0];
    point[axis] = sign > 0 ? cube.to[axis] : cube.from[axis];
    for (const [[k, direction], t] of [[right, u], [down, v]]) point[k] = cube.from[k] + (cube.to[k] - cube.from[k]) * (direction > 0 ? t : 1 - t);
    return point;
  };
}

const CORNERS = [[0, 0], [1, 0], [1, 1], [0, 1]];

function drawnFace({ cube, side, rect, flipU, flipV }, size) {
  // Slightly inside its rectangle, so the borders never show the neighbor
  const inside = (t, length) => Math.min(length - UV_INSET, Math.max(UV_INSET, t * length));
  const place = placeOnFace(cube, side);
  return {
    cube,
    finish: rect.material.finish,
    points: CORNERS.map(([u, v]) => place(u, v)),
    uvs: CORNERS.map(([u, v]) => [(rect.x + inside(flipU ? 1 - u : u, rect.w)) / size, (rect.y + inside(flipV ? 1 - v : v, rect.h)) / size]),
  };
}

// options: { kind: 'auto' | 'item' | 'block' | 'entity', cubes: limit, pixels: 16 | 32 | 64, still: without animated texture, particles: false to leave them out }
export function buildMinecraft(spec, options) {
  const problems = [];
  const kind = KINDS.includes(options.kind) ? options.kind : KINDS.includes(spec.kind) ? spec.kind : 'item';
  const java = kind !== 'entity';
  const bones = readBones(spec, java, problems);
  const cubes = readCubes(spec, bones, java, problems);
  mirrorBones(bones, cubes);
  if (!cubes.length) throw new Error(problems[0] || 'Empty model');
  if (cubes.length > options.cubes) problems.push(`The model has ${cubes.length} cubes (copies included) but the limit is ${options.cubes}`);
  const scale = java ? fitJava(cubes, bones, problems) : 1;
  separateFaces(cubes);

  const density = options.pixels / 16;
  const materials = new Map((Array.isArray(spec.materials) ? spec.materials : []).map((raw) => [raw?.name, readPixelMaterial(raw)]));
  const fallback = readPixelMaterial({});
  const materialOf = (cube, side) => {
    const name = cube.raw.faces?.[side] ?? cube.raw.material;
    if (!materials.has(name)) {
      problems.push(`cube ${cube.name}: unknown material "${name}"`);
      materials.set(name, fallback);
    }
    return materials.get(name);
  };
  // Original drawing of a side, unless it was painted again
  const skins = new Map();
  const skinOf = (cube, side) => {
    const skin = !cube.raw.material && !cube.raw.faces?.[side] && cube.raw.skin?.[side];
    if (!skin) return null;
    if (!skins.has(skin)) {
      const read = readSkin(spec, skin);
      skins.set(skin, { ...read, skin, holes: hasTransparency(read) });
    }
    return skins.get(skin);
  };
  const hasSide = (cube, side) => !cube.raw.skin || Boolean(cube.raw.material || cube.raw.faces?.[side] || cube.raw.skin[side]);
  const recolorOf = readRecolor(spec, problems);
  const colorOf = spec.colors?.length ? ((match) => (color) => spec.colors[match(color)])(colorMatcher(spec.colors)) : null;
  const hasHoles = (cube) => SIDE_NAMES.some((side) => {
    if (cube.raw.skin && (!hasSide(cube, side) || skinOf(cube, side))) return !hasSide(cube, side) || skinOf(cube, side).holes;
    const material = materialOf(cube, side);
    return material.holes || material.finish === 'clear' || readArt(cube.raw.art?.[side], spec)?.rows.some((row) => row.includes('_'));
  });
  const solid = new Map(cubes.map((cube) => [cube, !hasHoles(cube)]));

  // Mirrored cubes reuse the drawing of the original one
  const rects = new Map();
  const faces = [];
  for (const cube of cubes) {
    for (const [side, info] of Object.entries(SIDES)) {
      const { axis } = info;
      const [w, h] = [info.right[0], info.down[0]].map((k) => cube.to[k] - cube.from[k]);
      if (w <= 0 || h <= 0 || !hasSide(cube, cube.mirrored && axis === 0 ? OPPOSITE[side] : side) || isHidden(cube, info, cubes, (other) => solid.get(other))) continue;
      let drawn = cube.mirrored && axis === 0 ? OPPOSITE[side] : side;
      // Both sides of a flat plane show the same drawing, so its holes match
      const { art = {} } = cube.raw;
      const behind = !cube.raw.skin && cube.from[axis] === cube.to[axis] && !art?.[drawn] && (art?.[OPPOSITE[drawn]] || ['back', 'left', 'bottom'].includes(drawn));
      if (behind) drawn = OPPOSITE[drawn];
      const skin = skinOf(cube, drawn);
      const pixels = skin ? [skin.w, skin.h] : [w, h].map((v) => Math.max(1, Math.round((v / scale) * density - 0.1)));
      // Many faces of an original model use the same piece of its texture
      const key = skin && !cube.raw.art?.[drawn]
        ? `${skin.skin.t}|${skin.skin.uv}|${skin.skin.finish}|${changesKey(spec, cube.raw.name)}`
        : `${spec.cubes.indexOf(cube.raw)}|${drawn}`;
      if (!rects.has(key)) {
        rects.set(key, { w: pixels[0], h: pixels[1], side: drawn, name: cube.raw.faces?.[drawn] ?? cube.raw.material, owner: cube.raw.name, skin, recolor: skin && recolorOf(cube.raw.name), colorOf, pointAt: placeOnFace(cube, drawn), material: skin ? { ...fallback, finish: skin.skin.finish || 'solid' } : materialOf(cube, drawn), seed: cube.seed + SIDE_NAMES.indexOf(drawn) * 7, art: readArt(cube.raw.art?.[drawn], spec) });
      }
      faces.push({ cube, side, rect: rects.get(key), flipU: cube.mirrored !== Boolean(behind && axis !== 1), flipV: Boolean(behind && axis === 1) });
    }
  }
  if (!faces.length) throw new Error('Empty model');

  const size = packRects(rects.values());
  const paintAll = (count, motionAt) => {
    const result = document.createElement('canvas');
    result.width = size;
    result.height = size * count;
    const context = result.getContext('2d');
    for (let i = 0; i < count; i++) {
      const image = context.createImageData(size, size);
      for (const rect of rects.values()) paintFace(image.data, size, rect, rect.material, { ...rect, density, motion: motionAt?.(i / count, rect) });
      context.putImageData(image, 0, i * size);
    }
    return result;
  };
  const canvas = paintAll(1);
  const motion = options.still ? null : readTextureMotion(spec, size, problems);
  const moving = [...rects.values()].filter(({ skin }) => skin?.count > 1).map(({ skin }) => spec.sources[skin.skin.t]);
  let frames = null;
  if (motion) {
    const moves = ({ name }) => motion.materials.get(name)?.run;
    const reach = [...rects.values()].filter((rect) => moves(rect) || rect.art || (rect.skin && effectsOf(motion.original, rect.owner).length)).flatMap((rect) => [[0, 0], [1, 0], [0, 1], [1, 1]].map(([u, v]) => {
      const [x, y, z] = rect.pointAt(u, v);
      return x + y + z * 0.5;
    }));
    const sweep = [Math.min(...reach), Math.max(...reach)];
    const strip = paintAll(motion.count, (progress, rect) => ({ material: motion.materials.get(rect.name), palette: motion.palette, original: rect.skin && effectsOf(motion.original, rect.owner), progress, sourceProgress: motion.keep ? progress : 0, sweep }));
    frames = { canvas: strip, size, count: motion.count, frameTime: motion.frameTime, seconds: motion.seconds };
  } else if (moving.length && !options.still) {
    // The original texture was already animated
    const [first] = moving.sort((a, b) => b.count - a.count);
    const count = Math.min(first.count, Math.floor(MAX_STRIP / size));
    const strip = paintAll(count, (progress) => ({ palette: new Map(), progress, sourceProgress: progress, sweep: [0, 0] }));
    if (count > 1) frames = { canvas: strip, size, count, frameTime: first.frameTime, seconds: (first.frameTime * count) / 20, sharp: first.sharp };
  }

  const animations = java ? [] : readAnimations(spec, bones, problems);
  const { group, nodes } = buildGroup(String(spec.name || '').replace(/[^\w-]+/g, '_').slice(0, 60) || 'minecraft_model', faces.map((face) => drawnFace(face, size)), bones, canvas, animations.length > 0);
  const clips = buildClips(animations, bones, nodes);
  checkGround(group, clips, problems);
  const matrixOf = boneMatrices(bones);
  const box = new THREE.Box3();
  for (const cube of new Set(faces.map((face) => face.cube))) {
    const matrix = matrixOf(cube.bone).clone().multiply(turnAround(cube.origin, cube.rotation));
    box.union(new THREE.Box3(new THREE.Vector3(...cube.from), new THREE.Vector3(...cube.to)).applyMatrix4(matrix));
  }
  const emitters = options.particles === false ? [] : readParticles(spec, { bones, cubes, box, scale, java, matrixOf, matrixOfCube: (cube) => turnAround(cube.origin, cube.rotation) }, problems);
  const display = java ? (spec.display || displaySettings(cubes, kind)) : null;
  const data = { name: group.name, keepBones: Boolean(spec.imported), display, kind, java, bones, cubes, faces, canvas, frames, animations, emitters };
  return {
    group,
    clips,
    frames,
    triangles: faces.length * 2,
    cubes: cubes.length,
    problems: [...new Set(problems)],
    kind,
    emitters,
    box: { min: box.min.toArray(), max: box.max.toArray() },
    animations: animations.map(({ name }) => name),
    pack: !java || Boolean(display.thirdperson_righthand?.scale),
    bbmodel: writeModel(data),
  };
}

// Animated models are skinned: every cube follows exactly one bone.
// Each face has "points" (clockwise seen from outside), "uvs" from 0 to 1, "finish" and, if it is not the common one, its "canvas"
export function buildGroup(name, faces, bones, canvas, animated) {
  const maps = new Map();
  const mapOf = (image) => {
    if (!maps.has(image)) {
      const map = new THREE.CanvasTexture(image);
      map.colorSpace = THREE.SRGBColorSpace;
      map.flipY = false;
      map.magFilter = map.minFilter = THREE.NearestFilter;
      map.generateMipmaps = false;
      maps.set(image, { map, index: maps.size });
    }
    return maps.get(image);
  };

  const group = new THREE.Group();
  group.name = name;
  const nodes = new Map();
  if (animated) addSkeleton(group, bones, nodes);
  const order = new Map([...nodes.keys()].map((bone, i) => [bone, i]));
  const skeleton = animated && new THREE.Skeleton([...nodes.values()]);

  const matrixOf = boneMatrices(bones);
  const buffers = new Map();
  for (const { cube, points, uvs, finish, canvas: image = canvas, double = false } of faces) {
    const { map, index } = mapOf(image);
    const label = [index || '', finish, double ? 'mesh' : ''].filter(Boolean).join('_');
    if (!buffers.has(label)) buffers.set(label, { map, finish, double, position: [], normal: [], uv: [], index: [], bone: [] });
    const out = buffers.get(label);
    const matrix = matrixOf(cube.bone).clone().multiply(turnAround(cube.origin, cube.rotation));
    const placed = points.map((p) => new THREE.Vector3(...p).applyMatrix4(matrix).divideScalar(16));
    const normal = new THREE.Vector3().crossVectors(placed[2].clone().sub(placed[0]), placed[1].clone().sub(placed[0])).normalize();
    const base = out.position.length / 3;
    placed.forEach((p, i) => {
      out.position.push(...p.toArray());
      out.normal.push(...normal.toArray());
      out.bone.push(order.get(cube.bone), 0, 0, 0);
      out.uv.push(...uvs[i]);
    });
    for (let i = 2; i < placed.length; i++) out.index.push(base, base + i, base + i - 1);
  }

  for (const [label, data] of buffers) {
    const { map, finish } = data;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(data.position, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(data.normal, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(data.uv, 2));
    geometry.setIndex(data.index);
    const material = new THREE.MeshStandardMaterial({ map, roughness: 1, metalness: 0, name: `${name}_${label}` });
    if (data.double) material.side = THREE.DoubleSide;
    if (finish === 'clear') material.transparent = true;
    else material.alphaTest = 0.5;
    if (finish === 'glow') {
      material.emissive.set('#ffffff');
      material.emissiveMap = map;
    }
    const mesh = animated ? new THREE.SkinnedMesh(geometry, material) : new THREE.Mesh(geometry, material);
    mesh.name = buffers.size > 1 ? material.name : name;
    group.add(mesh);
    if (animated) {
      geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(data.bone, 4));
      geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(data.bone.map((_, i) => (i % 4 ? 0 : 1)), 4));
      mesh.bind(skeleton, new THREE.Matrix4());
      mesh.frustumCulled = false;
    }
  }
  return { group, nodes };
}

function addSkeleton(group, bones, nodes) {
  // Cubes without a bone follow this one
  const base = new THREE.Bone();
  base.name = 'model_base';
  group.add(base);
  nodes.set(null, base);
  const addChildren = (parent) => {
    for (const bone of bones.values()) {
      if (bone.parent !== parent) continue;
      const node = new THREE.Bone();
      node.name = bone.name === group.name ? `${bone.name}_bone` : bone.name;
      const from = bones.get(parent)?.pivot || [0, 0, 0];
      node.position.fromArray(bone.pivot.map((v, k) => (v - from[k]) / 16));
      node.rotation.set(...bone.rotation.map(THREE.MathUtils.degToRad), 'ZYX');
      nodes.get(parent).add(node);
      nodes.set(bone.name, node);
      addChildren(bone.name);
    }
  };
  addChildren(null);
  group.updateMatrixWorld(true);
}

// ---- Blockbench file ----

function displaySettings(cubes, kind) {
  const box = new THREE.Box3();
  for (const cube of cubes) box.expandByPoint(new THREE.Vector3(...cube.from)).expandByPoint(new THREE.Vector3(...cube.to));
  const size = box.getSize(new THREE.Vector3());
  const largest = Math.max(size.x, size.y, size.z, 1);
  // Same turn as the file, measured from the middle of the block
  const center = box.getCenter(new THREE.Vector3()).multiply(new THREE.Vector3(-1, 1, -1)).sub(new THREE.Vector3(0, 8, 0));
  // "anchor" is the point of the model that stays at "place"
  const slot = (rotation, scale, lift = 0, anchor = center, place = [0, lift, 0]) => {
    const [x, y, z] = rotation.map(THREE.MathUtils.degToRad);
    const move = anchor.clone().multiplyScalar(-scale).applyEuler(new THREE.Euler(x, y, z, 'XYZ'));
    return { rotation, translation: move.toArray().map((v, k) => v + place[k]).map((v) => Math.round(Math.min(80, Math.max(-80, v)) * 100) / 100), scale: new Array(3).fill(Math.round(Math.min(4, scale) * 1000) / 1000) };
  };
  const hand = (kind === 'block' ? 6 : 12) / largest;
  // Swords, tools and staffs: held by the handle and drawn in diagonal, with the measures of the game's own ones
  const width = Math.max(size.x, size.z);
  if (kind === 'item' && size.y > width * 1.8) {
    const grip = center.clone().setY(box.min.y - 8 + size.y * 0.16);
    const held = slot([0, -90, 10], Math.min(1.2, 23 / size.y), 0, grip, [0, -1.3, 1.4]);
    const seen = slot([0, 0, 0], 12 / size.y, 2);
    return {
      gui: slot([0, 180, 45], (15.5 * Math.SQRT2) / (size.y + size.x)),
      ground: slot([0, 0, 0], 11 / size.y, 3),
      fixed: slot([0, 180, 45], (17 * Math.SQRT2) / (size.y + size.x)),
      thirdperson_righthand: held,
      thirdperson_lefthand: held,
      firstperson_righthand: seen,
      firstperson_lefthand: seen,
    };
  }
  return {
    gui: slot([30, 225, 0], 10.5 / largest),
    ground: slot([0, 0, 0], 5 / largest, 2),
    fixed: slot([0, 180, 0], 14 / largest),
    thirdperson_righthand: slot([kind === 'block' ? 75 : 0, kind === 'block' ? 45 : 0, 0], hand, 2.5),
    thirdperson_lefthand: slot([kind === 'block' ? 75 : 0, kind === 'block' ? 45 : 0, 0], hand, 2.5),
    firstperson_righthand: slot([0, kind === 'block' ? 45 : 0, 0], hand, 2),
    firstperson_lefthand: slot([0, kind === 'block' ? 225 : 0, 0], hand, 2),
  };
}

const listGroups = (items) => items.flatMap((item) => (item.children ? [[item.uuid, item.name], ...listGroups(item.children)] : []));

function writeModel({ name, keepBones, display, kind, java, bones, cubes, faces, canvas, frames, animations, emitters }) {
  const shift = java ? 8 : 0;
  const point = ([x, y, z]) => [round(shift - x), round(y), round(shift - z)];
  const turn = ([x, y, z]) => [round(-x), round(y), round(-z)];
  const glowing = new Set(faces.filter(({ rect }) => rect.material.finish === 'glow').map(({ cube }) => cube));

  const elements = new Map(cubes.map((cube) => {
    const [x1, y1, z1] = point(cube.from);
    const [x2, y2, z2] = point(cube.to);
    return [cube, {
      name: cube.name,
      box_uv: false,
      rescale: false,
      locked: false,
      light_emission: cube.raw.light ?? (glowing.has(cube) ? 15 : 0),
      render_order: 'default',
      allow_mirror_modeling: true,
      from: [x2, y1, z2],
      to: [x1, y2, z1],
      autouv: 0,
      color: cube.seed % 8,
      rotation: turn(cube.rotation),
      origin: point(cube.origin),
      faces: Object.fromEntries(Object.values(SIDES).map((side) => [side.java, { uv: [0, 0, 0, 0], texture: null }])),
      type: 'cube',
      uuid: crypto.randomUUID(),
    }];
  }));
  for (const { cube, side, rect, flipU, flipV } of faces) {
    let [u1, v1, u2, v2] = [rect.x, rect.y, rect.x + rect.w, rect.y + rect.h];
    if (flipU) [u1, u2] = [u2, u1];
    if (flipV) [v1, v2] = [v2, v1];
    // Seen from above, the half turn also turns the drawing
    if (side === 'top' || side === 'bottom') [u1, v1, u2, v2] = [u2, v2, u1, v1];
    elements.get(cube).faces[SIDES[side].java] = { uv: [u1, v1, u2, v2], texture: 0 };
  }

  const boneIds = new Map();
  const childrenOf = (parent) => [
    ...cubes.filter((cube) => cube.bone === parent).map((cube) => elements.get(cube).uuid),
    ...[...bones.values()].filter((bone) => bone.parent === parent).map((bone) => ({
      name: bone.name,
      origin: point(bone.pivot),
      rotation: turn(bone.rotation),
      color: 0,
      uuid: crypto.randomUUID(),
      export: true,
      mirror_uv: false,
      isOpen: true,
      locked: false,
      visibility: true,
      autouv: 0,
      children: childrenOf(bone.name),
    })).filter((bone) => keepBones || bone.children.length),
  ];

  const outliner = childrenOf(null);
  for (const [id, bone] of listGroups(outliner)) boneIds.set(bone, id);
  const size = canvas.width;
  return JSON.stringify({
    meta: { format_version: '4.5', model_format: java ? 'java_block' : 'free', box_uv: false },
    name,
    model_identifier: '',
    ...(java ? { parent: '', ambientocclusion: true, front_gui_light: kind === 'item' } : { visible_box: [4, 4, 1] }),
    variable_placeholders: '',
    variable_placeholder_buttons: [],
    timeline_setups: [],
    // Blockbench keeps the fields it does not know, so the particles survive its edits
    unhandled_root_fields: emitters.length ? { [PARTICLES_FIELD]: emitters } : {},
    resolution: { width: size, height: size },
    elements: [...elements.values()],
    outliner,
    textures: [{
      path: '',
      name: `${name.toLowerCase()}.png`,
      folder: java ? kind : '',
      namespace: '',
      id: '0',
      width: size,
      height: size * (frames?.count || 1),
      uv_width: size,
      uv_height: size,
      particle: java,
      layers_enabled: false,
      render_mode: 'default',
      render_sides: 'auto',
      frame_time: frames?.frameTime || 1,
      frame_order_type: 'loop',
      frame_order: '',
      frame_interpolate: Boolean(frames && !frames.sharp),
      visible: true,
      internal: true,
      saved: false,
      uuid: crypto.randomUUID(),
      source: (frames?.canvas || canvas).toDataURL('image/png'),
    }],
    ...(display ? { display } : {}),
    ...(animations.length ? { animations: writeAnimations(animations, boneIds) } : {}),
  });
}
