import * as THREE from 'three';
import { VIEW_ANGLE, armMatrix, designMatrix, isLeft, mirrorSlot, mountMatrix, playerMatrix, readSlot, slotMatrix } from '../parts/display.js';

// The world around an item in each view of the game: a player, a wall with a frame, the ground or the inventory

const EYES = 1.62;
const SKY = '#8fb4e8';
// The game leaves dropped items floating over the ground, whatever their height is
const FLOATING = 0.0625 + 0.1;

const SKIN = { skin: '#b98a6a', hair: '#3f2c1f', shirt: '#4f8f94', trousers: '#4a4f86', shoes: '#4b4b4f' };

// Deterministic, so the picture does not change each time
function noiseTexture(color, size, strength, repeat = 1) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const context = canvas.getContext('2d');
  const base = new THREE.Color(color);
  let seed = 7;
  for (let i = 0; i < size * size; i++) {
    seed = (seed * 16807) % 2147483647;
    const light = 1 - strength / 2 + (seed / 2147483647) * strength;
    context.fillStyle = `#${base.clone().multiplyScalar(light).getHexString()}`;
    context.fillRect(i % size, Math.floor(i / size), 1, 1);
  }
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.magFilter = THREE.NearestFilter;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(repeat, repeat);
  return map;
}

function faceTexture() {
  const rows = ['hhhhhhhh', 'hhhhhhhh', 'hssssssh', 'ssssssss', 'swbssbws', 'sssnnsss', 'ssmmmmss', 'ssssssss'];
  const colors = { h: SKIN.hair, s: SKIN.skin, w: '#f4f4f4', b: '#3d4a8c', n: '#96694c', m: '#7d4f3b' };
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 8;
  const context = canvas.getContext('2d');
  rows.forEach((row, y) => [...row].forEach((key, x) => {
    context.fillStyle = colors[key];
    context.fillRect(x, y, 1, 1);
  }));
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.magFilter = THREE.NearestFilter;
  return map;
}

const paint = (color, strength = 0.1) => new THREE.MeshLambertMaterial({ map: noiseTexture(color, 8, strength) });

// From the corner and size of the game's boxes, in pixels
function box(parent, [x, y, z], [w, h, d], material) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w / 16, h / 16, d / 16), material);
  mesh.position.set((x + w / 2) / 16, (y + h / 2) / 16, (z + d / 2) / 16);
  parent.add(mesh);
  return mesh;
}

function fixedNode(parent, matrix) {
  const node = new THREE.Group();
  node.matrixAutoUpdate = false;
  node.matrix.copy(matrix);
  parent.add(node);
  return node;
}

function createPlayer() {
  const player = new THREE.Group();
  const root = fixedNode(player, playerMatrix());
  const skin = paint(SKIN.skin);
  const shirt = paint(SKIN.shirt);
  const hair = paint(SKIN.hair, 0.2);
  const trousers = paint(SKIN.trousers);
  const face = new THREE.MeshLambertMaterial({ map: faceTexture() });
  // The space of the game is turned: its -Y is up and its -Z is the front
  face.map.center.set(0.5, 0.5);
  face.map.rotation = Math.PI;
  // Sides of a box: +X, -X, +Y, -Y, +Z, -Z
  box(root, [-4, -8, -4], [8, 8, 8], [skin, skin, skin, hair, hair, face]);
  for (const side of [4, -4.02]) box(root, [side, -8, -4], [0.02, 3, 8], hair);
  box(root, [-4, 0, -2], [8, 12, 4], shirt);
  for (const x of [-3.9, -0.1]) {
    box(root, [x, 12, -2], [4, 9.5, 4], trousers);
    box(root, [x, 21.5, -2], [4, 2.5, 4], paint(SKIN.shoes));
  }
  const arms = [false, true].map((left) => {
    const arm = fixedNode(root, armMatrix(left, false));
    const x = left ? -1 : -3;
    box(arm, [x, -2, -2], [4, 4.5, 4], shirt);
    box(arm, [x, 2.5, -2], [4, 7.5, 4], skin);
    return arm;
  });
  return {
    player,
    hold(left) {
      arms.forEach((arm, i) => arm.matrix.copy(armMatrix(i === 1, left !== null && (i === 1) === left)));
    },
  };
}

function createGround() {
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(96, 96), new THREE.MeshLambertMaterial({ map: noiseTexture('#79a94f', 16, 0.28, 96) }));
  ground.rotation.x = -Math.PI / 2;
  return ground;
}

function createFrame() {
  const frame = new THREE.Group();
  const wood = paint('#9a7447', 0.2);
  box(frame, [-5, -5, -8], [10, 10, 0.5], paint('#c79b6d', 0.12));
  box(frame, [-6, -6, -8], [12, 1, 1], wood);
  box(frame, [-6, 5, -8], [12, 1, 1], wood);
  box(frame, [-6, -5, -8], [1, 10, 1], wood);
  box(frame, [5, -5, -8], [1, 10, 1], wood);
  const wall = new THREE.Mesh(new THREE.PlaneGeometry(7, 7), new THREE.MeshLambertMaterial({ map: noiseTexture('#8d8d8d', 16, 0.16, 7) }));
  wall.position.z = -0.5;
  frame.add(wall);
  return frame;
}

function createInventory() {
  const inventory = new THREE.Group();
  const plane = (width, height, color, x = 0, y = 0, z = -6) => {
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width / 16, height / 16), new THREE.MeshBasicMaterial({ color }));
    mesh.position.set(x / 16, y / 16, z);
    inventory.add(mesh);
  };
  plane(400, 400, '#c6c6c6', 0, 0, -6.4);
  for (let column = -5; column <= 5; column++) {
    for (let row = -2; row <= 2; row++) {
      plane(18, 18, '#373737', column * 18, row * 18, -6.3);
      plane(17, 17, '#ffffff', column * 18 + 0.5, row * 18 - 0.5, -6.2);
      plane(16, 16, '#8b8b8b', column * 18, row * 18, -6.1);
    }
  }
  return inventory;
}

const disposeTree = (root) => root.traverse((node) => {
  node.geometry?.dispose();
  for (const material of [].concat(node.material || [])) {
    material.map?.dispose();
    material.dispose();
  }
});

// group: the model as it was designed, in blocks. It is not disposed here
export class DisplayStage {
  constructor(group) {
    this.group = group;
    this.box = new THREE.Box3().setFromObject(group);
    this.scene = new THREE.Scene();
    this.sky = new THREE.Color(SKY);
    this.scene.fog = new THREE.Fog(SKY, 14, 46);
    this.sun = new THREE.DirectionalLight('#ffffff', 1.9);
    this.scene.add(this.sun, this.sun.target, new THREE.HemisphereLight('#ffffff', '#b0b0b0', 2));

    this.figure = createPlayer();
    this.props = { player: this.figure.player, ground: createGround(), frame: createFrame(), inventory: createInventory() };
    this.scene.add(...Object.values(this.props));
    this.mount = fixedNode(this.scene, new THREE.Matrix4());
    this.item = fixedNode(this.mount, new THREE.Matrix4());
    fixedNode(this.item, designMatrix()).add(group);
    this.slot = '';
  }

  setSlot(slot) {
    this.slot = slot;
    const first = slot.startsWith('firstperson');
    const { player, ground, frame, inventory } = this.props;
    player.visible = slot.startsWith('thirdperson') || slot === 'head';
    this.figure.hold(slot.startsWith('thirdperson') ? isLeft(slot) : null);
    frame.visible = slot === 'fixed';
    inventory.visible = slot === 'gui';
    ground.visible = !frame.visible && !inventory.visible;
    ground.position.y = first ? -EYES : 0;
    this.scene.background = this.sky;
    this.sun.position.set(...(slot === 'gui' ? [-0.4, 1, 1.4] : first ? [0.3, 1, 0.8] : [-0.5, 1.3, 1]));
    this.mount.matrix.copy(mountMatrix(slot));
    this.mount.updateMatrixWorld(true);
  }

  // values: the ones of the file, which the game mirrors in the left hand
  setValues(values) {
    this.item.matrix.copy(slotMatrix(isLeft(this.slot) ? mirrorSlot(values) : values));
    this.rest();
  }

  rest() {
    if (this.slot === 'ground') {
      this.mount.matrix.identity();
      this.mount.updateMatrixWorld(true);
      const { min } = new THREE.Box3().setFromObject(this.group, true);
      this.mount.matrix.makeTranslation(0, FLOATING - min.y, 0);
    }
    this.mount.updateMatrixWorld(true);
  }

  // Where the orbit starts: [position, target]. The first person and the inventory have their own cameras
  view(side = false) {
    if (this.slot === 'fixed') return [[0.75, 0.3, 1.9], [0, 0, -0.4]];
    if (this.slot === 'ground') return [[0.9, 1, 1.5], [0, 0.35, 0]];
    if (this.slot === 'head') return [[-1.2, 2.1, 2.5], [0, 1.65, 0]];
    const away = isLeft(this.slot) ? 1 : -1;
    if (side) return [[away * 3.6, 1.15, 0.45], [0, 1.05, 0.45]];
    return [[away * 1.9, 1.6, 3.1], [0, 1, 0.2]];
  }

  camera(aspect, side) {
    if (this.slot === 'gui') {
      const half = 14 / 16;
      const camera = new THREE.OrthographicCamera(-half * aspect, half * aspect, half, -half, 0, 20);
      camera.position.z = 10;
      return camera;
    }
    const first = this.slot.startsWith('firstperson');
    const camera = new THREE.PerspectiveCamera(first ? VIEW_ANGLE : 42, aspect, 0.05, 80);
    if (!first) {
      const [position, target] = this.view(side);
      camera.position.fromArray(position);
      camera.lookAt(...target);
    }
    return camera;
  }

  dispose() {
    this.group.removeFromParent();
    for (const prop of Object.values(this.props)) disposeTree(prop);
    this.sun.dispose();
  }
}

// What Claude sees: [slot, seen from the side, title, x, y, width, height]
const SHEET = [1550, 930];
const CELLS = [
  ['firstperson_righthand', false, 'FIRST PERSON', 0, 0, 992, 558],
  ['gui', false, 'INVENTORY', 992, 0, 558, 558],
  ['thirdperson_righthand', false, 'THIRD PERSON, FRONT', 0, 558, 388, 372],
  ['thirdperson_righthand', true, 'THIRD PERSON, SIDE', 388, 558, 387, 372],
  ['head', false, 'HEAD', 775, 558, 388, 372],
  ['fixed', false, 'ITEM FRAME', 1163, 558, 387, 372],
];

export function renderDisplays(group, display) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  const stage = new DisplayStage(group);
  try {
    const sheet = document.createElement('canvas');
    [sheet.width, sheet.height] = SHEET;
    const context = sheet.getContext('2d');
    context.font = '600 17px sans-serif';
    for (const [slot, side, title, x, y, width, height] of CELLS) {
      renderer.setSize(width, height, false);
      stage.setSlot(slot);
      stage.setValues(readSlot(display, slot));
      renderer.render(stage.scene, stage.camera(width / height, side));
      context.drawImage(renderer.domElement, x, y);
      context.fillStyle = '#000000';
      context.fillRect(x, y, context.measureText(title).width + 16, 26);
      context.fillStyle = '#ffffff';
      context.fillText(title, x + 8, y + 19);
    }
    return sheet.toDataURL('image/jpeg', 0.9);
  } finally {
    stage.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  }
}
