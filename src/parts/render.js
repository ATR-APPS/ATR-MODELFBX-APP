import * as THREE from 'three';
import { eachPose } from './animation.js';

// [direction of the camera, up]: front, back, from +X, from -X, from above (front at the bottom), from below (front at the top)
const VIEWS = [
  [[0, 0, 1], [0, 1, 0]],
  [[0, 0, -1], [0, 1, 0]],
  [[1, 0, 0], [0, 1, 0]],
  [[-1, 0, 0], [0, 1, 0]],
  [[0, 1, 0], [0, 0, -1]],
  [[0, -1, 0], [0, 0, 1]],
];
const CELL = 512;
const POSE_CELL = 300;
const POSE_COLUMNS = 5;
export const MAX_POSE_ROWS = 6;

// One row per animation, with moments from the start (left) to just before the end (right)
export function renderPoses(group, clips) {
  const rows = clips.slice(0, MAX_POSE_ROWS);
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  try {
    renderer.setSize(POSE_CELL * POSE_COLUMNS, POSE_CELL * rows.length, false);
    renderer.setScissorTest(true);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#4a4a4a');
    const box = new THREE.Box3().setFromObject(group);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3()).length();
    const light = new THREE.DirectionalLight('#ffffff', 1.8);
    light.position.set(1, 2, 1.5);
    const grid = new THREE.GridHelper(size * 2, 16, '#8a8a8a', '#6a6a6a');
    scene.add(group, light, new THREE.HemisphereLight('#ffffff', '#888888', 2), grid);
    const half = size * 0.56;
    const camera = new THREE.OrthographicCamera(-half, half, half, -half, 0, size * 6);
    camera.position.set(1, 0.3, 0.75).normalize().multiplyScalar(size * 3).add(center);
    camera.lookAt(center);
    rows.forEach((clip, row) => {
      let column = 0;
      eachPose(group, clip, Array.from({ length: POSE_COLUMNS }, (_, i) => (clip.duration * i) / POSE_COLUMNS + (i && i === POSE_COLUMNS - 1 ? clip.duration * 0.15 : 0)), () => {
        const viewport = [column++ * POSE_CELL, (rows.length - 1 - row) * POSE_CELL, POSE_CELL, POSE_CELL];
        renderer.setViewport(...viewport);
        renderer.setScissor(...viewport);
        renderer.render(scene, camera);
      });
    });
    return renderer.domElement.toDataURL('image/jpeg', 0.9);
  } finally {
    group.removeFromParent();
    renderer.dispose();
    renderer.forceContextLoss();
  }
}

const THUMB = 320;

// Small picture with a transparent background for the list of models
export function renderThumb(group) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  try {
    renderer.setSize(THUMB, THUMB, false);
    const scene = new THREE.Scene();
    const light = new THREE.DirectionalLight('#ffffff', 2);
    light.position.set(0.4, 1.4, 1);
    scene.add(group, light, new THREE.HemisphereLight('#ffffff', '#777777', 2));
    const sphere = new THREE.Box3().setFromObject(group).getBoundingSphere(new THREE.Sphere());
    const half = sphere.radius * 0.92;
    const camera = new THREE.OrthographicCamera(-half, half, half, -half, 0, sphere.radius * 6);
    camera.position.set(0.75, 0.5, 1).normalize().multiplyScalar(sphere.radius * 3).add(sphere.center);
    camera.lookAt(sphere.center);
    renderer.render(scene, camera);
    return renderer.domElement.toDataURL('image/webp', 0.85);
  } finally {
    group.removeFromParent();
    renderer.dispose();
    renderer.forceContextLoss();
  }
}

// Draws the six views on one sheet, so Claude can compare its model with the reference
export function renderSheet(group) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  try {
    renderer.setSize(CELL * 3, CELL * 2, false);
    renderer.setScissorTest(true);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#4a4a4a');
    const light = new THREE.DirectionalLight('#ffffff', 1.8);
    scene.add(group, light, new THREE.HemisphereLight('#ffffff', '#888888', 2));
    const box = new THREE.Box3().setFromObject(group);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const half = Math.max(size.x, size.y, size.z) * 0.53;
    const distance = size.length();
    VIEWS.forEach(([direction, up], i) => {
      const camera = new THREE.OrthographicCamera(-half, half, half, -half, 0, distance * 2);
      camera.up.fromArray(up);
      camera.position.fromArray(direction).multiplyScalar(distance).add(center);
      camera.lookAt(center);
      light.position.set(0.5, 0.9, 1).applyQuaternion(camera.quaternion);
      const viewport = [(i % 3) * CELL, (1 - Math.floor(i / 3)) * CELL, CELL, CELL];
      renderer.setViewport(...viewport);
      renderer.setScissor(...viewport);
      renderer.render(scene, camera);
    });
    return renderer.domElement.toDataURL('image/jpeg', 0.9);
  } finally {
    group.removeFromParent();
    renderer.dispose();
    renderer.forceContextLoss();
  }
}
