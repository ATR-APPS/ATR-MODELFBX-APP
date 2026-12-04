import * as THREE from 'three';

// How an item or a block is placed in each view of the game: the "display" of its model.
// The numbers of the hands, the head and the frame are the ones the game uses (read from 26.2)

export const VIEWS = ['firstperson', 'thirdperson', 'head', 'gui', 'ground', 'fixed'];
export const LIMITS = { translation: 80, scale: 4 };
export const PLAYER_SCALE = 0.9375;
// The arm that holds something hangs a little forward
export const ARM_TURN = -Math.PI / 10;
// Half of the height that is seen in first person at the distance of the hand
export const HAND_DEPTH = 0.72;
export const VIEW_ANGLE = 70;

// Middle of the closed hand in third person, from the point that the game uses. In pixels
export const FIST = [0, -2, 2];

const PARTS = { rotation: [0, 0, 0], translation: [0, 0, 0], scale: [1, 1, 1] };
const { degToRad, radToDeg, clamp } = THREE.MathUtils;
const round = (value, steps = 100) => Math.round(value * steps) / steps || 0;
const triple = (value) => (Array.isArray(value) && value.length >= 3 && value.slice(0, 3).every(Number.isFinite) ? value.slice(0, 3) : null);

export const slotOf = (view, left = false) => (['firstperson', 'thirdperson'].includes(view) ? `${view}_${left ? 'left' : 'right'}hand` : view);
export const isLeft = (slot) => slot.endsWith('_lefthand');
const rightOf = (slot) => slot.replace('_lefthand', '_righthand');
export const leftOf = (slot) => slot.replace('_righthand', '_lefthand');
export const SLOTS = [...VIEWS.map((view) => slotOf(view)), 'firstperson_lefthand', 'thirdperson_lefthand'];

// The left hand uses the values of the right one when it has none, like in the game
export function readSlot(display, slot) {
  const raw = display?.[slot] || display?.[rightOf(slot)] || {};
  return Object.fromEntries(Object.entries(PARTS).map(([part, rest]) => [part, triple(raw[part]) || [...rest]]));
}

// From -180 (not included) to 180
const wrap = (angle) => 180 - ((((180 - angle) % 360) + 360) % 360);

// Every turn can be written in two ways: the one with the smaller numbers is easier to adjust by hand
export function readTurn(quaternion) {
  const { x, y, z } = new THREE.Euler().setFromQuaternion(quaternion, 'XYZ');
  const first = [x, y, z].map((v) => wrap(round(radToDeg(v))));
  const second = [first[0] + 180, 180 - first[1], first[2] + 180].map(wrap);
  const total = (turn) => Math.abs(turn[0]) + Math.abs(turn[2]);
  return total(second) < total(first) - 0.1 ? second : first;
}

export function cleanSlot({ rotation, translation, scale }) {
  return {
    rotation: rotation.map((v) => round(wrap(v))),
    translation: translation.map((v) => round(clamp(v, -LIMITS.translation, LIMITS.translation))),
    // An object without size cannot be recovered with the mouse
    scale: scale.map((v) => round(clamp(Math.abs(v) < 0.01 ? 0.01 : v, -LIMITS.scale, LIMITS.scale), 1000)),
  };
}

export const sameHands = (display, view) => JSON.stringify(readSlot(display, slotOf(view, true))) === JSON.stringify(readSlot(display, slotOf(view)));

// The game mirrors the values of the left hand. Doing it twice gives the original ones
export const mirrorSlot = ({ rotation: [rx, ry, rz], translation: [x, y, z], scale }) => ({ rotation: [rx, -ry, -rz], translation: [-x, y, z], scale });

const move = (x, y, z) => new THREE.Matrix4().makeTranslation(x, y, z);
const grow = (x, y = x, z = x) => new THREE.Matrix4().makeScale(x, y, z);
const turnX = (angle) => new THREE.Matrix4().makeRotationX(angle);
const turnY = (angle) => new THREE.Matrix4().makeRotationY(angle);
const join = (...matrices) => matrices.reduce((result, matrix) => result.multiply(matrix), new THREE.Matrix4());

// From the space of the game's player, which is upside down, to the scene: feet on 0 and looking to +Z. In blocks
export const playerMatrix = () => join(turnY(Math.PI), grow(PLAYER_SCALE), grow(-1, -1, 1), move(0, -1.501, 0));
export const armMatrix = (left, holds) => join(move((left ? 5 : -5) / 16, 2 / 16, 0), turnX(holds ? ARM_TURN : 0));

// Place of the scene where the game puts the middle of the model, before its "display"
export function mountMatrix(slot) {
  const side = isLeft(slot) ? -1 : 1;
  if (slot.startsWith('firstperson')) return move(side * 0.56, -0.52, -HAND_DEPTH);
  if (slot.startsWith('thirdperson')) return join(playerMatrix(), armMatrix(side < 0, true), turnX(-Math.PI / 2), turnY(Math.PI), move(side / 16, 2 / 16, -10 / 16));
  if (slot === 'head') return join(playerMatrix(), move(0, -0.25, 0), turnY(Math.PI), grow(0.625, -0.625, -0.625));
  if (slot === 'fixed') return join(turnY(Math.PI), move(0, 0, 0.4375), grow(0.5));
  return new THREE.Matrix4();
}

export function slotMatrix({ rotation, translation, scale }) {
  return new THREE.Matrix4().compose(
    new THREE.Vector3(...translation).divideScalar(16),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(...rotation.map(degToRad), 'XYZ')),
    new THREE.Vector3(...scale),
  );
}

// From the space where the models are designed (front on +Z, 0 on the ground) to the one of the game (front on -Z, 0 in the middle)
export const designMatrix = () => join(move(0, -0.5, 0), turnY(Math.PI));

// Cubes of the file in the space where the models are designed, in pixels
export const readDesign = (model) => model.elements.filter((cube) => triple(cube.from) && triple(cube.to) && cube.visibility !== false).map((cube) => {
  const [a, b] = [cube.from, cube.to].map(([x, y, z]) => [8 - x, y, 8 - z]);
  const [x, y, z] = triple(cube.rotation) || [0, 0, 0];
  return {
    name: String(cube.name || 'cube'),
    from: a.map((v, k) => round(Math.min(v, b[k]))),
    to: a.map((v, k) => round(Math.max(v, b[k]))),
    ...(x || y || z ? { rotation: [-x, y, -z].map((v) => round(v)) } : {}),
  };
});

// ---- Automatic places ----

export function automaticDisplay(cubes, kind) {
  const box = new THREE.Box3();
  for (const cube of cubes) box.expandByPoint(new THREE.Vector3(...cube.from)).expandByPoint(new THREE.Vector3(...cube.to));
  const size = box.getSize(new THREE.Vector3());
  const largest = Math.max(size.x, size.y, size.z, 1);
  // Same turn as the file, measured from the middle of the block
  const center = box.getCenter(new THREE.Vector3()).multiply(new THREE.Vector3(-1, 1, -1)).sub(new THREE.Vector3(0, 8, 0));
  // "anchor" is the point of the model that stays at "place"
  const slot = (rotation, scale, lift = 0, anchor = center, place = [0, lift, 0]) => {
    const [x, y, z] = rotation.map(degToRad);
    const shift = anchor.clone().multiplyScalar(-scale).applyEuler(new THREE.Euler(x, y, z, 'XYZ'));
    return { rotation, translation: shift.toArray().map((v, k) => round(clamp(v + place[k], -LIMITS.translation, LIMITS.translation))), scale: new Array(3).fill(round(Math.min(LIMITS.scale, scale), 1000)) };
  };
  const hand = (kind === 'block' ? 6 : 12) / largest;
  // On top of the head, as wide as it
  const head = slot([0, 0, 0], Math.min(12.8 / Math.max(size.x, size.z, 1), 24 / size.y), 0, center.clone().setY(box.min.y - 8), [0, 6.4, 0]);
  // Swords, tools and staffs: held by the handle and drawn in diagonal, with the measures of the game's own ones
  const width = Math.max(size.x, size.z);
  if (kind === 'item' && size.y > width * 1.8) {
    const grip = center.clone().setY(box.min.y - 8 + size.y * 0.16);
    const held = slot([0, -90, 10], Math.min(1.2, 23 / size.y), 0, grip, [0, -1.3, 1.4]);
    const seen = slot([0, 0, 0], 12 / size.y, 2);
    return {
      gui: slot([0, 180, 45], (15.5 * Math.SQRT2) / (size.y + size.x)),
      ground: slot([0, 0, 0], 11 / size.y, 3),
      fixed: slot([0, 0, 45], (17 * Math.SQRT2) / (size.y + size.x)),
      head,
      thirdperson_righthand: held,
      thirdperson_lefthand: held,
      firstperson_righthand: seen,
      firstperson_lefthand: seen,
    };
  }
  const block = kind === 'block';
  return {
    gui: slot([30, 225, 0], 10.5 / largest),
    ground: slot([0, 0, 0], 5 / largest, 2),
    // The item frame is seen from the north, which is the front of the model
    fixed: slot([0, 0, 0], 14 / largest),
    head,
    thirdperson_righthand: slot([block ? 75 : 0, block ? 45 : 0, 0], hand, 2.5),
    thirdperson_lefthand: slot([block ? 75 : 0, block ? 45 : 0, 0], hand, 2.5),
    firstperson_righthand: slot([0, block ? 45 : 0, 0], hand, 2),
    firstperson_lefthand: slot([0, block ? 225 : 0, 0], hand, 2),
  };
}

// ---- Places written by Claude ----
// It does not write the numbers of the game, whose axes change in every view. It says where a point of the model goes and
// where its top and its front look, always with +X right, +Y up and +Z towards the viewer (or the front of the player)

function baseMatrix(slot) {
  if (slot.startsWith('firstperson')) return move(0, 0, -HAND_DEPTH);
  const mount = mountMatrix(slot);
  // The middle of the fist
  if (slot.startsWith('thirdperson')) return join(new THREE.Matrix4().setPosition(new THREE.Vector3(...FIST).divideScalar(16).applyMatrix4(mount)), grow(PLAYER_SCALE));
  const base = new THREE.Matrix4().copyPosition(mount);
  return slot === 'head' ? base.multiply(grow(PLAYER_SCALE)) : base;
}

// From the model, as it was designed, to the axes of Claude
const placedMatrix = (slot, values) => join(baseMatrix(slot).invert(), mountMatrix(slot), slotMatrix(values), designMatrix());

export function describeSlot(display, slot, center) {
  const matrix = placedMatrix(rightOf(slot), readSlot(display, slot));
  const [right, up, front] = [0, 1, 2].map((k) => new THREE.Vector3().setFromMatrixColumn(matrix, k));
  return {
    up: up.clone().normalize().toArray().map((v) => round(v, 1000)),
    front: front.clone().normalize().toArray().map((v) => round(v, 1000)),
    scale: round((right.length() + up.length() + front.length()) / 3),
    anchor: center.map((v) => round(v)),
    at: new THREE.Vector3(...center).divideScalar(16).applyMatrix4(matrix).multiplyScalar(16).toArray().map((v) => round(v)),
  };
}

export function placeSlot(slot, { up, front, scale, anchor, at }) {
  const y = new THREE.Vector3(...up).normalize();
  const z = new THREE.Vector3(...front);
  z.addScaledVector(y, -z.dot(y));
  if (z.lengthSq() < 1e-6 || y.lengthSq() < 0.5) return null;
  z.normalize();
  const turn = new THREE.Matrix4().makeBasis(new THREE.Vector3().crossVectors(y, z), y, z);
  const placed = join(move(...at.map((v) => v / 16)), turn, grow(scale), move(...anchor.map((v) => -v / 16)));
  const matrix = join(mountMatrix(slot).invert(), baseMatrix(slot), placed, designMatrix().invert());
  const [position, quaternion, size] = [new THREE.Vector3(), new THREE.Quaternion(), new THREE.Vector3()];
  matrix.decompose(position, quaternion, size);
  return cleanSlot({ rotation: readTurn(quaternion), translation: position.multiplyScalar(16).toArray(), scale: size.toArray() });
}

// What Claude does not mention stays as it was
export function applyPlaces(display, answer, center) {
  const places = answer?.display || answer;
  const next = { ...display };
  let changed = false;
  for (const slot of SLOTS) {
    const raw = places?.[slot];
    if (!raw || typeof raw !== 'object') continue;
    const now = describeSlot(display, slot, center);
    const scale = Number(raw.scale ?? now.scale);
    const anchor = triple(raw.anchor) || center;
    const at = triple(raw.at) || now.at;
    const values = scale > 0 ? placeSlot(rightOf(slot), { up: triple(raw.up) || now.up, front: triple(raw.front) || now.front, scale, anchor, at }) : null;
    if (!values) continue;
    // Both hands stay equal if they were
    const left = leftOf(slot);
    if (left !== slot && !places[left] && sameHands(display, slot.split('_')[0])) next[left] = values;
    next[slot] = values;
    changed = true;
  }
  if (!changed) throw new Error('Incomplete answer');
  return next;
}
