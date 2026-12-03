// Models made by other people: what Claude sees of them, and how its answer is applied.
// Claude only writes what changes, so the original cubes, textures and animations are never copied by hand.

import { valueAt } from './animation.js';

const MAX_KEYS = 16;
const SAMPLES = 8;
const MAX_ANIMATION_TEXT = 60000;

const round = (value) => (typeof value === 'number' ? Math.round(value * 100) / 100 : value);
const list = (value) => (Array.isArray(value) ? value : []);
const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function describeTrack(track, length, loop) {
  const keys = track.keys.length <= MAX_KEYS
    ? track.keys
    : Array.from({ length: SAMPLES + 1 }, (_, i) => ({ time: (length * i) / SAMPLES, value: valueAt(track, (length * i) / SAMPLES, loop) }));
  return Object.fromEntries(keys.map(({ time, value }) => [round(time), value.map(round)]));
}

function describeAnimation(animation) {
  if (!animation.tracks) return animation;
  const { name, length, loop, tracks } = animation;
  const bones = tracks.map(([bone, channels]) => [bone, {
    ...Object.fromEntries(Object.entries(channels).map(([channel, track]) => [channel, describeTrack(track, length, loop === 'loop')])),
    curve: Object.values(channels)[0].curve,
  }]);
  return { name, length, loop: loop === 'loop' ? true : loop === 'hold' ? 'hold' : false, bones: Object.fromEntries(bones) };
}

// Without textures, and with the animations written like the ones of Claude
export function describeImported(spec) {
  const { sources, display, density, cubes, animations, ...rest } = spec;
  const described = list(animations).map(describeAnimation);
  const short = JSON.stringify(described).length > MAX_ANIMATION_TEXT;
  return {
    ...rest,
    ...(sources.some((source) => source.count > 1) ? { originalTextureMoves: true } : {}),
    cubes: cubes.map(({ skin, light, ...cube }) => ({ ...cube, ...(skin ? { original: true } : {}) })),
    ...(described.length ? { animations: short ? described.map(({ name, length, loop }) => ({ name, length, loop })) : described } : {}),
  };
}

function mergeByName(current, changes, merge = (old, next) => ({ ...old, ...next })) {
  const result = [...list(current)];
  for (const change of list(changes)) {
    if (!change?.name) continue;
    const index = result.findIndex((item) => item.name === String(change.name));
    if (index < 0) result.push(change);
    else result[index] = merge(result[index], change);
  }
  return result;
}

function mergeCube(old, next) {
  const { original, colors, ...change } = next;
  const cube = { ...old, ...change };
  // A cube painted again loses its original drawing
  if (change.material) {
    delete cube.skin;
    delete cube.colors;
  }
  return cube;
}

export function parseChanges(text) {
  const answer = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
  if (!isObject(answer) || !Object.keys(answer).length) throw new Error('Incomplete answer');
  return answer;
}

const FIELDS = ['cubes', 'bones', 'materials', 'palette', 'art', 'remove', 'recolor', 'textureAnimation', 'particles'];

// fields: what the task can change
export function applyChanges(spec, answer, fields = FIELDS) {
  const change = Object.fromEntries(Object.entries(answer).filter(([field]) => fields.includes(field)));
  if (!Object.keys(change).length) throw new Error('Incomplete answer');
  const next = { ...spec };

  const removed = new Set(list(change.remove).map(String));
  if (removed.size) {
    const bones = new Set(list(spec.bones).filter((bone) => removed.has(bone.name)).map((bone) => bone.name));
    for (let size = -1; size !== bones.size;) {
      size = bones.size;
      for (const bone of spec.bones) if (bones.has(bone.parent)) bones.add(bone.name);
    }
    next.bones = list(spec.bones).filter((bone) => !bones.has(bone.name));
    next.cubes = spec.cubes.filter((cube) => !removed.has(cube.name) && !bones.has(cube.bone));
  }
  if (change.bones) next.bones = mergeByName(next.bones, change.bones);
  if (change.cubes) next.cubes = mergeByName(next.cubes, change.cubes, mergeCube);
  if (change.materials) next.materials = mergeByName(next.materials, change.materials);
  for (const field of ['palette', 'art']) if (isObject(change[field])) next[field] = { ...next[field], ...change[field] };
  for (const field of ['recolor', 'textureAnimation', 'particles']) if (field in change) next[field] = change[field];
  if (change.removeAnimations) next.animations = list(next.animations).filter((item) => !change.removeAnimations.includes(item.name));
  if (change.animations) next.animations = mergeByName(next.animations, change.animations, (_, item) => item);
  return next;
}
