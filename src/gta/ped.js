import * as THREE from 'three';
import SKELETON from './skeleton.json';

// The player of GTA V: the measures of its bones are the real ones, because props are placed from them.
// The space of the game has Z up and this figure looks to -Y; the scene has Y up and looks to +Z

export const BONES = { right: ['PH_R_Hand', 28422], left: ['PH_L_Hand', 60309], head: ['SKEL_Head', 31086], back: ['SKEL_Spine3', 24818] };
export const TO_GAME = new THREE.Matrix4().makeRotationX(Math.PI / 2);
const FEET = 1.0;
// From the wrist to the point that holds things
const GRIP = 0.0544;

// Hands for the right side, seen from the front: +X is the left side of the player. In meters from the ground.
// item: how an object is usually held: its largest side, and where its front and its top look
export const POSES = {
  stand: { hold: { at: [-0.29, 0.9, 0.02], fingers: [0, -1, 0.08], palm: [1, 0, 0], curl: 0.35 }, item: { size: 0.25, front: [-1, 0, 0], up: [0, 1, 0] } },
  tablet: {
    hold: { at: [-0.12, 1.17, 0.3], fingers: [0.75, 0.2, 0.62], palm: [0.1, 0.75, -0.65], curl: 0.3 },
    other: { at: [0.14, 1.27, 0.27], fingers: [-0.62, -0.1, 0.75], palm: [-0.1, -0.85, 0.3], curl: 0.45 },
    look: 0.45,
    item: { size: 0.25, front: [0, 0.75, -0.66], up: [0, 0.66, 0.75] },
  },
  phone: { hold: { at: [-0.1, 1.3, 0.3], fingers: [0.3, 0.85, 0.35], palm: [0.15, 0.35, -0.92], curl: 0.45 }, look: 0.3, item: { size: 0.15, front: [0, 0.35, -0.94], up: [0, 0.94, 0.35] } },
  grip: { hold: { at: [-0.24, 1.08, 0.3], fingers: [0.15, 0, 1], palm: [1, 0, -0.15], curl: 1 }, item: { size: 0.6, front: [0, 0, 1], up: [0, 1, 0], low: true } },
  box: {
    hold: { at: [-0.19, 1.1, 0.34], fingers: [0.1, 0, 1], palm: [1, 0.15, 0], curl: 0.1 },
    other: { at: [0.19, 1.1, 0.34], fingers: [-0.1, 0, 1], palm: [-1, 0.15, 0], curl: 0.1 },
    item: { size: 0.36, front: [0, 0, 1], up: [0, 1, 0], between: true },
  },
};

const vector = (values, mirror) => new THREE.Vector3(mirror ? -values[0] : values[0], values[1], values[2]);
const basis = (x, z) => new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, new THREE.Vector3().crossVectors(z, x), z));

// [bone, the next one, radius]: the body, for the mannequin and to know which bone moves each point of a model
function bodyParts() {
  const parts = [
    ['SKEL_Pelvis', 'SKEL_Spine1', 0.15], ['SKEL_Spine1', 'SKEL_Spine2', 0.145], ['SKEL_Spine2', 'SKEL_Spine3', 0.15], ['SKEL_Spine3', 'SKEL_Neck_1', 0.12],
    ['SKEL_Neck_1', 'SKEL_Head', 0.055], ['SKEL_Head', null, 0.09],
  ];
  for (const side of ['L', 'R']) {
    const bone = (name) => `SKEL_${side}_${name}`;
    parts.push(
      [bone('Clavicle'), bone('UpperArm'), 0.07], [bone('UpperArm'), bone('Forearm'), 0.05], [bone('Forearm'), bone('Hand'), 0.04], [bone('Hand'), bone('Finger20'), 0.03],
      [bone('Thigh'), bone('Calf'), 0.08], [bone('Calf'), bone('Foot'), 0.055], [bone('Foot'), bone('Toe0'), 0.045], [bone('Toe0'), null, 0.04],
    );
    for (let finger = 0; finger < 5; finger++) {
      for (let k = 0; k < 3; k++) parts.push([bone(`Finger${finger}${k}`), k < 2 ? bone(`Finger${finger}${k + 1}`) : null, finger ? 0.0095 : 0.012]);
    }
  }
  return parts;
}
const ENDS = { SKEL_Head: 0.1, SKEL_L_Toe0: 0.06, SKEL_R_Toe0: 0.06 };
const FINGER_END = 0.02;

export class Ped {
  constructor() {
    this.root = new THREE.Group();
    this.root.rotation.x = -Math.PI / 2;
    this.root.position.y = FEET;
    this.list = SKELETON.map(([name, , , position, rotation]) => {
      const bone = new THREE.Bone();
      bone.name = name;
      bone.position.fromArray(position);
      bone.quaternion.fromArray(rotation).normalize();
      bone.userData.rest = bone.quaternion.clone();
      return bone;
    });
    SKELETON.forEach(([, parent], i) => (parent < 0 ? this.root : this.list[parent]).add(this.list[i]));
    this.bones = Object.fromEntries(this.list.map((bone) => [bone.name, bone]));
    this.root.updateMatrixWorld(true);
    this.skin = new THREE.MeshStandardMaterial({ color: '#a9a39c', roughness: 0.85 });
    this.parts = bodyParts().map(([name, next, radius]) => {
      const start = this.bones[name];
      const end = next ? start.worldToLocal(this.bones[next].getWorldPosition(new THREE.Vector3())) : new THREE.Vector3(ENDS[name] || FINGER_END, 0, 0);
      return { bone: start, end, radius };
    });
    this.body = this.createMannequin();
  }

  createMannequin() {
    const meshes = this.parts.map(({ bone, end, radius }) => {
      const mesh = new THREE.Mesh(new THREE.CapsuleGeometry(radius, end.length(), 6, 16), this.skin);
      mesh.position.copy(end).multiplyScalar(0.5);
      mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), end.clone().normalize());
      // The trunk is wider than deep. Its bones have the front on Y and the sides on Z
      if (/Pelvis|Spine/.test(bone.name)) {
        const local = new THREE.Vector3(0, 0, 1).applyQuaternion(mesh.quaternion.clone().invert());
        mesh.scale.set(Math.abs(local.x) > 0.7 ? 1.1 : 0.72, 1, Math.abs(local.x) > 0.7 ? 0.72 : 1.1);
      }
      bone.add(mesh);
      return mesh;
    });
    return { dispose: () => meshes.forEach((mesh) => { mesh.removeFromParent(); mesh.geometry.dispose(); }) };
  }

  // { position, normal, index } of a figure in the same resting pose. Each point follows the nearest bones
  setBody(data) {
    this.reset();
    this.root.updateMatrixWorld(true);
    const inverse = this.root.matrixWorld.clone().invert();
    const segments = this.parts.map(({ bone, end, radius }) => {
      const matrix = inverse.clone().multiply(bone.matrixWorld);
      return { index: this.list.indexOf(bone), line: new THREE.Line3(new THREE.Vector3().applyMatrix4(matrix), end.clone().applyMatrix4(matrix)), radius };
    });
    const count = data.position.length / 3;
    const skinIndex = new Uint16Array(count * 4);
    const skinWeight = new Float32Array(count * 4);
    const point = new THREE.Vector3();
    const near = new THREE.Vector3();
    for (let i = 0; i < count; i++) {
      point.fromArray(data.position, i * 3);
      const best = segments.map(({ index, line, radius }) => ({ index, weight: (line.closestPointToPoint(point, true, near).distanceTo(point) / radius + 0.05) ** -6 }))
        .sort((a, b) => b.weight - a.weight).slice(0, 4);
      const total = best.reduce((sum, { weight }) => sum + weight, 0);
      best.forEach(({ index, weight }, k) => {
        skinIndex[i * 4 + k] = index;
        skinWeight[i * 4 + k] = weight / total;
      });
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(data.position, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(data.normal, 3));
    geometry.setAttribute('skinIndex', new THREE.BufferAttribute(skinIndex, 4));
    geometry.setAttribute('skinWeight', new THREE.BufferAttribute(skinWeight, 4));
    geometry.setIndex(new THREE.BufferAttribute(data.index, 1));
    const mesh = new THREE.SkinnedMesh(geometry, this.skin);
    mesh.frustumCulled = false;
    this.root.add(mesh);
    mesh.updateMatrixWorld(true);
    mesh.bind(new THREE.Skeleton(this.list));
    this.body.dispose();
    this.body = { dispose: () => { mesh.removeFromParent(); mesh.skeleton.dispose(); geometry.dispose(); } };
  }

  clearBody() {
    this.reset();
    this.body.dispose();
    this.body = this.createMannequin();
  }

  reset() {
    for (const bone of this.list) bone.quaternion.copy(bone.userData.rest);
  }

  // turn: in the scene
  turnBone(bone, turn) {
    bone.quaternion.copy(bone.parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(turn));
    bone.updateMatrixWorld(true);
  }

  // values: for the right side, reflected for the left one
  placeHand(side, values, mirror) {
    const bone = (name) => this.bones[`SKEL_${side}_${name}`];
    const out = side === 'R' ? -1 : 1;
    const fingers = vector(values.fingers, mirror).normalize();
    const palm = vector(values.palm, mirror);
    palm.addScaledVector(fingers, -palm.dot(fingers)).normalize();
    const back = palm.multiplyScalar(out);
    const shoulder = bone('UpperArm').getWorldPosition(new THREE.Vector3());
    const [upper, lower] = [bone('Forearm').position.length(), bone('Hand').position.length()];
    const reach = vector(values.at, mirror).addScaledVector(fingers, -GRIP).sub(shoulder);
    const distance = Math.min(reach.length(), upper + lower - 0.002);
    const direction = reach.normalize();
    // The elbow goes down, a little out and back
    const pole = new THREE.Vector3(out * 0.45, -1, -0.5);
    pole.addScaledVector(direction, -pole.dot(direction)).normalize();
    const along = (upper ** 2 - lower ** 2 + distance ** 2) / (2 * distance);
    const elbow = direction.clone().multiplyScalar(along).addScaledVector(pole, Math.sqrt(Math.max(0, upper ** 2 - along ** 2)));
    const first = elbow.clone().normalize();
    const second = direction.clone().multiplyScalar(distance).sub(elbow).normalize();
    const hinge = new THREE.Vector3().crossVectors(first, second).normalize();
    this.turnBone(bone('UpperArm'), basis(first, hinge));
    // The forearm shares the turn of the hand, like the real one
    const flat = back.clone().addScaledVector(second, -back.dot(second)).normalize();
    const twist = Math.atan2(new THREE.Vector3().crossVectors(hinge, flat).dot(second), hinge.dot(flat));
    this.turnBone(bone('Forearm'), basis(second, hinge.clone().applyAxisAngle(second, twist * 0.6)));
    this.turnBone(bone('Hand'), basis(fingers, back));
    for (let finger = 0; finger < 5; finger++) {
      for (let k = 0; k < 3; k++) {
        const angle = (finger ? [1.1, 1.35, 0.9][k] : [0.1, 0.35, 0.5][k]) * values.curl;
        const joint = bone(`Finger${finger}${k}`);
        joint.quaternion.copy(joint.userData.rest).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -out * angle));
      }
    }
  }

  setPose(name, left) {
    const { hold, other = POSES.stand.hold, look = 0 } = POSES[name];
    this.reset();
    this.root.updateMatrixWorld(true);
    this.placeHand(left ? 'L' : 'R', hold, left);
    // What is written for the other hand is already on its side
    this.placeHand(left ? 'R' : 'L', other, other === POSES.stand.hold ? !left : left);
    const head = this.bones.SKEL_Head;
    this.turnBone(head, new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), look).multiply(head.getWorldQuaternion(new THREE.Quaternion())));
    this.root.updateMatrixWorld(true);
  }

  dispose() {
    this.body.dispose();
    this.skin.dispose();
  }
}
