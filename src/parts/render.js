import * as THREE from 'three';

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
