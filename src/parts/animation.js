import * as THREE from 'three';

// Bone animations. Keys are added to the rest pose, in model units and degrees, with the same curves as Blockbench.

const MAX_ANIMATIONS = 20;
const MAX_IMPORTED = 100;
const MAX_LENGTH = 30;
const RATE = 24;
const BAKE_RATE = 60;
const CHANNELS = { rotation: 0, position: 0, scale: 1 };
const CURVES = ['smooth', 'linear', 'step'];
const GROUND_SAMPLES = 8;

const round = (x) => Math.round(x * 1000) / 1000 || 0;

// {"0":[x,y,z],"0.5":[x,y,z]} -> sorted keys that cover the whole animation
function readKeys(raw, length, rest) {
  const keys = new Map();
  for (const [time, value] of Object.entries(raw && typeof raw === 'object' ? raw : {})) {
    const numbers = Number.isFinite(value) ? [value, value, value] : value;
    if (!Number.isFinite(Number(time)) || !Array.isArray(numbers) || numbers.length < 3 || !numbers.slice(0, 3).every(Number.isFinite)) continue;
    keys.set(round(Math.min(length, Math.max(0, Number(time)))), numbers.slice(0, 3).map((v) => (rest ? Math.max(0.01, v) : v)));
  }
  if (!keys.size) return null;
  const sorted = [...keys].map(([time, value]) => ({ time, value })).sort((a, b) => a.time - b.time);
  if (sorted[0].time > 0) sorted.unshift({ time: 0, value: sorted[0].value });
  return sorted;
}

function closeLoop(keys, length) {
  if (keys.at(-1).time < length) keys.push({ time: length, value: keys[0].value });
}

// Same curve as Blockbench: uniform Catmull-Rom that wraps around in loops
export function valueAt({ keys, curve }, time, loop) {
  const next = keys.findIndex((key) => key.time > time);
  if (next < 0) return keys.at(-1).value;
  if (next === 0) return keys[0].value;
  const before = keys[next - 1];
  const after = keys[next];
  if (curve === 'step') return before.value;
  const t = (time - before.time) / (after.time - before.time);
  if (curve === 'linear') return before.value.map((v, k) => v + (after.value[k] - v) * t);
  const wrap = loop && keys.length >= 3;
  const first = keys[next - 2] || (wrap ? keys.at(-2) : before);
  const last = keys[next + 1] || (wrap ? keys[1] : after);
  return before.value.map((b, k) => {
    const a = after.value[k];
    const v0 = (a - first.value[k]) / 2;
    const v1 = (last.value[k] - b) / 2;
    return (2 * b - 2 * a + v0 + v1) * t ** 3 + (-3 * b + 3 * a - 2 * v0 - v1) * t ** 2 + v0 * t + b;
  });
}

// The other limb of a pair: mirrored, and delayed by a part of the cycle
function mirrorTracks(tracks, shift, length) {
  return Object.fromEntries(Object.entries(tracks).map(([channel, track]) => {
    const flip = ([x, y, z]) => (channel === 'rotation' ? [x, -y, -z] : channel === 'position' ? [-x, y, z] : [x, y, z]);
    const delay = (((shift * length) % length) + length) % length;
    if (!delay) return [channel, { ...track, keys: track.keys.map((key) => ({ time: key.time, value: flip(key.value) })) }];
    const keys = new Map();
    for (const key of track.keys) {
      const time = round((key.time + delay) % length);
      keys.set(time, flip(key.value));
    }
    const edge = flip(valueAt(track, length - delay, true)).map(round);
    keys.set(0, edge);
    keys.set(length, edge);
    return [channel, { ...track, keys: [...keys].map(([time, value]) => ({ time, value })).sort((a, b) => a.time - b.time) }];
  }));
}

export function readAnimations(spec, bones, problems) {
  const names = new Set();
  const animations = [];
  for (const raw of Array.isArray(spec.animations) ? spec.animations.slice(0, spec.imported ? MAX_IMPORTED : MAX_ANIMATIONS) : []) {
    // Animations of other files are already solved, see bbmodel.js
    if (raw?.tracks) {
      const tracks = new Map(raw.tracks.filter(([bone]) => bones.has(bone)));
      if (tracks.size) animations.push({ name: raw.name, length: raw.length, loop: raw.loop, tracks });
      names.add(raw.name);
      continue;
    }
    const name = String(raw?.name || '').replace(/[^\w.-]+/g, '_');
    const length = round(Math.min(MAX_LENGTH, Number(raw?.length) || 0));
    if (!name || names.has(name) || length < 0.05) {
      problems.push(`animation ${name || '?'}: it needs a unique name and a length in seconds`);
      continue;
    }
    names.add(name);
    const loop = raw.loop === true || raw.loop === 'loop' ? 'loop' : raw.loop === 'hold' ? 'hold' : 'once';
    const tracks = new Map();
    const entries = Object.entries(raw.bones && typeof raw.bones === 'object' ? raw.bones : {});
    for (const [bone, value] of entries) {
      if (!bones.has(bone)) {
        problems.push(`animation ${name}: unknown bone "${bone}"`);
        continue;
      }
      if (!value || value.mirrorOf) continue;
      const channels = {};
      for (const [channel, rest] of Object.entries(CHANNELS)) {
        const keys = readKeys(value[channel], length, rest);
        if (!keys) continue;
        if (loop === 'loop') {
          closeLoop(keys, length);
          if (keys[0].value.some((v, k) => Math.abs(v - keys.at(-1).value[k]) % (channel === 'rotation' ? 360 : Infinity) > 0.01)) {
            problems.push(`animation ${name}, bone ${bone}, ${channel}: a loop must end with the same value it starts with`);
          }
        }
        channels[channel] = { keys, curve: CURVES.includes(value.curve) ? value.curve : 'smooth' };
      }
      if (Object.keys(channels).length) tracks.set(bone, channels);
    }
    for (const [bone, value] of entries) {
      if (!value?.mirrorOf || !bones.has(bone)) continue;
      const source = tracks.get(String(value.mirrorOf));
      if (!source) problems.push(`animation ${name}: bone ${bone} copies "${value.mirrorOf}", which has no keys`);
      else tracks.set(bone, mirrorTracks(source, loop === 'loop' ? Number(value.shift) || 0 : 0, length));
    }
    if (tracks.size) animations.push({ name, length, loop, tracks });
    else problems.push(`animation ${name}: no bone moves`);
  }
  return animations;
}

// nodes: bone name -> THREE.Bone. Curves are baked, because other programs interpolate in another way
export function buildClips(animations, bones, nodes) {
  return animations.map(({ name, length, loop, tracks }) => {
    const count = Math.max(1, Math.round(length * BAKE_RATE));
    const times = Array.from({ length: count + 1 }, (_, i) => (length * i) / count);
    const result = [];
    for (const [boneName, channels] of tracks) {
      const bone = bones.get(boneName);
      const node = nodes.get(boneName);
      const sample = (track, convert) => times.flatMap((time) => convert(valueAt(track, time, loop === 'loop')));
      if (channels.rotation) {
        const previous = new THREE.Quaternion();
        result.push(new THREE.QuaternionKeyframeTrack(`${node.uuid}.quaternion`, times, sample(channels.rotation, (value) => {
          const [x, y, z] = value.map((v, k) => THREE.MathUtils.degToRad(v + bone.rotation[k]));
          const turn = new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z, 'ZYX'));
          if (turn.dot(previous) < 0) turn.set(-turn.x, -turn.y, -turn.z, -turn.w);
          return previous.copy(turn).toArray();
        })));
      }
      if (channels.position) {
        const rest = node.position.toArray();
        result.push(new THREE.VectorKeyframeTrack(`${node.uuid}.position`, times, sample(channels.position, (value) => value.map((v, k) => rest[k] + v / 16))));
      }
      if (channels.scale) result.push(new THREE.VectorKeyframeTrack(`${node.uuid}.scale`, times, sample(channels.scale, (value) => value)));
    }
    return new THREE.AnimationClip(name, length, result);
  });
}

// Calls back with the model in the pose of each moment, and leaves it as it was
export function eachPose(group, clip, moments, callback) {
  const nodes = [];
  group.traverse((node) => { if (node.isBone) nodes.push([node, node.position.clone(), node.quaternion.clone(), node.scale.clone()]); });
  const mixer = new THREE.AnimationMixer(group);
  const action = mixer.clipAction(clip);
  action.setLoop(THREE.LoopOnce);
  action.clampWhenFinished = true;
  action.play();
  for (const moment of moments) {
    mixer.setTime(Math.min(moment, clip.duration - 0.0001));
    group.updateMatrixWorld(true);
    callback(moment);
  }
  mixer.stopAllAction();
  mixer.uncacheRoot(group);
  for (const [node, position, quaternion, scale] of nodes) {
    node.position.copy(position);
    node.quaternion.copy(quaternion);
    node.scale.copy(scale);
  }
  group.updateMatrixWorld(true);
}

// Feet that sink into the ground are the most common mistake and are hard to see in a picture
export function checkGround(group, clips, problems) {
  const point = new THREE.Vector3();
  const lowest = () => {
    let min = Infinity;
    for (const mesh of group.children) {
      if (!mesh.isSkinnedMesh) continue;
      const { count } = mesh.geometry.attributes.position;
      for (let i = 0; i < count; i++) min = Math.min(min, mesh.getVertexPosition(i, point).y);
    }
    return min * 16;
  };
  const rest = Math.min(0, lowest());
  for (const clip of clips) {
    let worst = 0;
    let when = 0;
    const moments = Array.from({ length: GROUND_SAMPLES + 1 }, (_, i) => (clip.duration * i) / GROUND_SAMPLES);
    eachPose(group, clip, moments, (moment) => {
      const depth = rest - lowest();
      if (depth > worst) {
        worst = depth;
        when = moment;
      }
    });
    if (worst > 1) problems.push(`animation ${clip.name}: at ${round(when)} s a part is ${Math.round(worst * 10) / 10} units below the ground`);
  }
}

// The file is turned half a circle, and Blockbench stores X and Y turns and X moves with the opposite sign
export function writeAnimations(animations, boneIds) {
  const signs = { rotation: [1, -1, -1], position: [1, 1, -1], scale: [1, 1, 1] };
  const interpolation = { smooth: 'catmullrom', linear: 'linear', step: 'step' };
  return animations.map(({ name, length, loop, tracks }) => ({
    uuid: crypto.randomUUID(),
    name,
    loop,
    override: false,
    length,
    snapping: RATE,
    selected: false,
    anim_time_update: '',
    blend_weight: '',
    start_delay: '',
    loop_delay: '',
    animators: Object.fromEntries([...tracks].filter(([bone]) => boneIds.has(bone)).map(([bone, channels]) => [boneIds.get(bone), {
      name: bone,
      type: 'bone',
      keyframes: Object.entries(channels).flatMap(([channel, { keys, curve }]) => keys.map(({ time, value }) => {
        const [x, y, z] = value.map((v, k) => round(v * signs[channel][k]));
        return { channel, data_points: [{ x, y, z }], uuid: crypto.randomUUID(), time, color: -1, interpolation: interpolation[curve] };
      })),
    }])),
  }));
}
