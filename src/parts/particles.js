import * as THREE from 'three';

// Particles of a Minecraft model: which vanilla particle comes out of which point, how much and how often

const MAX_EMITTERS = 12;
const MAX_PER_SECOND = 120;
// Where a .bbmodel keeps them
export const PARTICLES_FIELD = 'atr_particles';
const EVENTS = ['always', 'attack', 'hurt', 'death'];

// How each vanilla particle looks in the preview. colors: one is chosen for each particle; life in seconds;
// rise: blocks per second squared; drift: blocks per second when the particle is born; size in blocks
export const PARTICLES = {
  flame: { shape: 'flame', colors: ['#ffd75e', '#ff9a2e', '#ff7a1a'], life: [0.5, 1.4], drift: 0.12, size: 0.22, shrink: true },
  small_flame: { shape: 'flame', colors: ['#ffd75e', '#ff9a2e'], life: [0.5, 1.4], drift: 0.08, size: 0.11, shrink: true },
  soul_fire_flame: { shape: 'flame', colors: ['#a8fbff', '#3fd9e8', '#1fa7c4'], life: [0.5, 1.4], drift: 0.12, size: 0.22, shrink: true },
  smoke: { shape: 'dot', colors: ['#2b2b2b', '#3d3d3d', '#1c1c1c'], life: [0.4, 1.6], rise: 1.2, size: 0.12 },
  large_smoke: { shape: 'dot', colors: ['#2b2b2b', '#3d3d3d', '#1c1c1c'], life: [0.5, 2], rise: 1.2, size: 0.26 },
  campfire_cosy_smoke: { shape: 'dot', colors: ['#b9b4ad', '#8f8a84'], life: [3, 5], drift: 0.6, upward: true, size: 0.45, fade: true },
  cloud: { shape: 'dot', colors: ['#ffffff', '#dfe4ea'], life: [0.5, 1.2], size: 0.2 },
  lava: { shape: 'dot', colors: ['#ff8a1f', '#ffc04d'], life: [0.8, 1.6], drift: 1.6, upward: true, rise: -6, size: 0.14, shrink: true },
  end_rod: { shape: 'spark', colors: ['#ffffff', '#f3e8ff'], life: [2, 3.2], drift: 0.06, size: 0.14, fade: true },
  electric_spark: { shape: 'spark', colors: ['#fff6c2', '#c9f4ff'], life: [0.2, 0.5], drift: 0.6, size: 0.12 },
  firework: { shape: 'spark', colors: ['#ffffff', '#ffe9a8'], life: [1.5, 2.5], rise: -0.6, size: 0.14, fade: true },
  glow: { shape: 'spark', colors: ['#8ff0c0', '#5fd1a8', '#c2ffe0'], life: [0.6, 1.5], size: 0.12 },
  wax_on: { shape: 'spark', colors: ['#ffb02e', '#ffd071'], life: [0.6, 1.5], size: 0.12 },
  enchant: { shape: 'rune', colors: ['#c9b8ff', '#e6dcff', '#a58bff'], life: [1, 1.8], drift: 0.4, size: 0.14 },
  enchanted_hit: { shape: 'spark', colors: ['#4fd8d0', '#2fa8b8'], life: [0.3, 0.6], drift: 0.8, size: 0.14 },
  crit: { shape: 'spark', colors: ['#c9a06a', '#e8cfa0'], life: [0.3, 0.6], drift: 0.8, size: 0.14 },
  portal: { shape: 'dot', colors: ['#b04cff', '#7a1fd1', '#d68cff'], life: [1, 2.2], drift: 0.35, size: 0.1 },
  reverse_portal: { shape: 'dot', colors: ['#b04cff', '#7a1fd1', '#d68cff'], life: [1, 2.2], drift: 0.2, size: 0.1 },
  witch: { shape: 'spark', colors: ['#a020f0', '#7b12b8', '#d070ff'], life: [0.5, 1.6], rise: 0.3, size: 0.12 },
  soul: { shape: 'skull', colors: ['#7fe3e0', '#4fb5b8'], life: [1, 1.8], rise: 0.4, size: 0.26, fade: true },
  sculk_soul: { shape: 'skull', colors: ['#2fd5e0', '#0f9fb5'], life: [1, 1.8], rise: 0.4, size: 0.26, fade: true },
  totem_of_undying: { shape: 'spark', colors: ['#f2e94e', '#7ed957', '#c9f227'], life: [1, 2.4], drift: 1, rise: -1.2, size: 0.16 },
  snowflake: { shape: 'snow', colors: ['#ffffff', '#d7efff'], life: [1, 2], rise: -0.8, size: 0.16 },
  white_ash: { shape: 'dot', colors: ['#d9d9d9', '#ffffff'], life: [1.5, 3], rise: -0.25, size: 0.07 },
  cherry_leaves: { shape: 'leaf', colors: ['#f7b9dc', '#f48fc6', '#fbd8ec'], life: [2, 4], rise: -0.35, drift: 0.3, size: 0.16 },
  spore_blossom_air: { shape: 'dot', colors: ['#7fbf4f', '#a8d977'], life: [3, 6], drift: 0.1, size: 0.07 },
  happy_villager: { shape: 'spark', colors: ['#59d94c', '#2fae2a'], life: [0.4, 1], size: 0.16 },
  heart: { shape: 'heart', colors: ['#ff3b3b'], life: [0.8, 0.8], drift: 0.3, upward: true, size: 0.32 },
  note: { shape: 'note', colors: ['#5fd12f', '#ff5f2f', '#3f7bff', '#d12fc9', '#ffd12f'], life: [0.35, 0.5], drift: 1.2, upward: true, size: 0.3 },
  falling_water: { shape: 'dot', colors: ['#3f76e4', '#6d9bf2'], life: [0.6, 1.2], rise: -6, size: 0.09 },
  falling_lava: { shape: 'dot', colors: ['#ff7a1a', '#ffb347'], life: [0.6, 1.2], rise: -6, size: 0.09 },
  dust: { shape: 'dot', colors: ['#ff0000'], life: [0.4, 1.6], size: 0.16 },
};

const clamp = (x, min, max) => Math.min(max, Math.max(min, x));
const numbers = (value, fallback) => (Array.isArray(value) && value.length >= 3 && value.slice(0, 3).every(Number.isFinite) ? value.slice(0, 3) : fallback);
const numberOf = (value, fallback) => (Number.isFinite(Number(value ?? NaN)) ? Number(value) : fallback);

// Answer with the fields that a task can change, without touching the cubes
export function parseExtras(text, field) {
  const answer = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
  const result = {};
  if (answer[field]) result[field] = answer[field];
  if (Array.isArray(answer.particles)) result.particles = answer.particles;
  if (!Object.keys(result).length) throw new Error('Incomplete answer');
  return result;
}

function cleanEmitter({ type, bone, point, offset, spread, amount, speed, every, when, color, size }) {
  const event = EVENTS.includes(when) ? when : 'always';
  const ticks = clamp(Math.round(numberOf(every, 4)), 1, 200);
  const limit = event === 'always' ? Math.max(1, Math.floor((MAX_PER_SECOND * ticks) / 20)) : 60;
  return {
    type,
    bone,
    point,
    offset,
    spread: spread.map((v) => clamp(Math.abs(v), 0, 3)),
    amount: clamp(Math.round(numberOf(amount, 1)), 1, limit),
    speed: clamp(numberOf(speed, 0.01), 0, 1),
    every: ticks,
    when: event,
    color: /^#[0-9a-f]{6}$/i.test(color) ? color.toLowerCase() : '#ff0000',
    size: clamp(numberOf(size, 1), 0.2, 4),
  };
}

// The ones saved inside a .bbmodel
export function readStoredParticles(model, bones) {
  const stored = model.unhandled_root_fields?.[PARTICLES_FIELD] || model[PARTICLES_FIELD];
  return (Array.isArray(stored) ? stored.slice(0, MAX_EMITTERS) : [])
    .filter((item) => Object.hasOwn(PARTICLES, item?.type) && numbers(item.point, null) && numbers(item.offset, null))
    .map((item) => cleanEmitter({
      ...item,
      bone: bones.has(item.bone) ? item.bone : null,
      point: numbers(item.point),
      offset: numbers(item.offset),
      spread: numbers(item.spread, [0, 0, 0]),
    }));
}

// point and offset are in blocks: from the center of the model, and from the pivot of the bone
export function readParticles(spec, { bones, cubes, box, scale, java, matrixOf, matrixOfCube }, problems) {
  const emitters = [];
  const reach = box.clone().expandByScalar(12);
  for (const raw of Array.isArray(spec.particles) ? spec.particles.slice(0, MAX_EMITTERS) : []) {
    const type = String(raw?.particle || '').replace(/^minecraft:/, '');
    // A cube is a safer anchor than a point, because the rotations of its bones are already solved
    const cube = raw?.cube ? cubes.find((item) => item.name === String(raw.cube)) : null;
    if (raw?.cube && !cube) problems.push(`particles ${type}: unknown cube "${raw.cube}"`);
    const move = numbers(raw?.offset, [0, 0, 0]).map((v) => v * scale);
    const at = cube
      ? new THREE.Vector3(...cube.from).add(new THREE.Vector3(...cube.to)).divideScalar(2).applyMatrix4(matrixOfCube(cube)).toArray().map((v, k) => v + move[k])
      : numbers(raw?.at, null)?.map((v) => v * scale);
    if (!Object.hasOwn(PARTICLES, type)) {
      problems.push(`particles: unknown particle "${raw?.particle}"`);
      continue;
    }
    if (!at) {
      problems.push(`particles ${type}: it needs the name of a "cube"`);
      continue;
    }
    const bone = cube ? cube.bone : bones.has(String(raw.bone)) ? String(raw.bone) : null;
    const place = new THREE.Vector3(...at).applyMatrix4(matrixOf(bone));
    if (!reach.containsPoint(place)) {
      problems.push(`particles ${type}: it is too far from the model`);
      continue;
    }
    emitters.push(cleanEmitter({
      ...raw,
      type,
      bone,
      point: place.divideScalar(16).toArray(),
      offset: at.map((v, k) => (v - (bone ? bones.get(bone).pivot[k] : 0)) / 16),
      spread: (Number.isFinite(raw.spread) ? new Array(3).fill(raw.spread) : numbers(raw.spread, [1, 1, 1])).map((v) => (v * scale) / 16),
      when: java ? 'always' : raw.when,
    }));
  }
  return emitters;
}
