import * as THREE from 'three';
import { PARTICLES } from '../parts/particles.js';

// Shows the particles of a Minecraft model close to how the game does: flat pixel drawings that always face the camera

const MAX_POINTS = 1500;
const TICKS = 20;
const CELL = 8;
const SHAPES = {
  dot: ['........', '..####..', '.######.', '.######.', '.######.', '.######.', '..####..', '........'],
  flame: ['...#....', '...##...', '..###...', '..####..', '.#####..', '.######.', '.######.', '..####..'],
  spark: ['...##...', '...##...', '...##...', '########', '########', '...##...', '...##...', '...##...'],
  snow: ['#..##..#', '.#.##.#.', '..####..', '########', '########', '..####..', '.#.##.#.', '#..##..#'],
  heart: ['........', '.##..##.', '########', '########', '.######.', '..####..', '...##...', '........'],
  note: ['...####.', '...#..#.', '...#..#.', '...#..#.', '.###.###', '####.###', '.##...#.', '........'],
  rune: ['.######.', '.....#..', '..####..', '..#..#..', '.##..#..', '.#...##.', '.#....#.', '........'],
  skull: ['..####..', '.######.', '.#.##.#.', '.######.', '..####..', '..#..#..', '.#...#..', '..#.....'],
  leaf: ['........', '....##..', '..#####.', '.######.', '.#####..', '.####...', '..#.....', '........'],
};
const ORDER = Object.keys(SHAPES);

function drawShapes() {
  const canvas = document.createElement('canvas');
  canvas.width = CELL * ORDER.length;
  canvas.height = CELL;
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  ORDER.forEach((name, i) => SHAPES[name].forEach((row, y) => [...row].forEach((pixel, x) => {
    if (pixel === '#') context.fillRect(i * CELL + x, y, 1, 1);
  })));
  const texture = new THREE.CanvasTexture(canvas);
  Object.assign(texture, { flipY: false, magFilter: THREE.NearestFilter, minFilter: THREE.NearestFilter, generateMipmaps: false });
  return texture;
}

const vertexShader = `
  attribute vec4 tint;
  attribute vec2 look;
  uniform float height;
  varying vec4 vTint;
  varying float vShape;
  void main() {
    vec4 place = modelViewMatrix * vec4(position, 1.0);
    vTint = tint;
    vShape = look.y;
    gl_Position = projectionMatrix * place;
    gl_PointSize = look.x * length(modelMatrix[1].xyz) * projectionMatrix[1][1] * height * 0.5 / -place.z;
  }`;
const fragmentShader = `
  uniform sampler2D shapes;
  varying vec4 vTint;
  varying float vShape;
  void main() {
    if (texture2D(shapes, vec2((vShape + clamp(gl_PointCoord.x, 0.01, 0.99)) / ${ORDER.length}.0, gl_PointCoord.y)).a < 0.5) discard;
    gl_FragColor = vTint;
    #include <colorspace_fragment>
  }`;

const between = ([min, max]) => min + Math.random() * (max - min);
const gauss = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(Math.random() * Math.PI * 2);

export class ParticlePreview {
  constructor(model, emitters) {
    this.model = model;
    this.live = [];
    this.emitters = emitters.map((emitter) => {
      const node = emitter.bone && model.getObjectByName(THREE.PropertyBinding.sanitizeNodeName(emitter.bone));
      return { ...emitter, look: PARTICLES[emitter.type], node: node?.isBone ? node : null, wait: 0 };
    });

    const geometry = new THREE.BufferGeometry();
    const attribute = (size) => new THREE.BufferAttribute(new Float32Array(MAX_POINTS * size), size).setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('position', attribute(3));
    geometry.setAttribute('tint', attribute(4));
    geometry.setAttribute('look', attribute(2));
    geometry.setDrawRange(0, 0);
    this.points = new THREE.Points(geometry, new THREE.ShaderMaterial({
      uniforms: { shapes: { value: drawShapes() }, height: { value: 1 } },
      vertexShader,
      fragmentShader,
      transparent: true,
      depthWrite: false,
    }));
    this.points.frustumCulled = false;
    // Same space as the model, without being part of it: exports and edits never see the particles
    this.points.matrixAutoUpdate = false;
    this.points.onBeforeRender = (renderer) => { this.points.material.uniforms.height.value = renderer.domElement.height; };
  }

  _emit(emitter) {
    const { look, node, type } = emitter;
    const origin = node
      ? node.localToWorld(new THREE.Vector3(...emitter.offset)).applyMatrix4(this.inverse)
      : new THREE.Vector3(...emitter.point);
    for (let i = 0; i < emitter.amount && this.live.length < MAX_POINTS; i++) {
      const drift = look.drift || 0;
      const velocity = [0, 1, 2].map(() => gauss() * emitter.speed * TICKS + (Math.random() - 0.5) * drift);
      if (look.upward) velocity[1] = Math.abs(velocity[1]) + drift * 0.5;
      this.live.push({
        look,
        position: origin.toArray().map((v, k) => v + gauss() * emitter.spread[k]),
        velocity,
        color: new THREE.Color(type === 'dust' ? emitter.color : look.colors[Math.floor(Math.random() * look.colors.length)]).multiplyScalar(type === 'dust' ? 0.7 + Math.random() * 0.3 : 1),
        size: look.size * (type === 'dust' ? emitter.size : 1) * (0.75 + Math.random() * 0.5),
        life: between(look.life),
        age: 0,
      });
    }
  }

  // clip: animation that is playing; restarted: it begins now, so its bursts come out
  update(delta, clip, restarted) {
    this.model.updateWorldMatrix(true, true);
    this.inverse = this.model.matrixWorld.clone().invert();
    this.points.matrix.copy(this.model.matrixWorld);
    this.points.matrixWorldNeedsUpdate = true;
    for (const emitter of this.emitters) {
      if (emitter.when !== 'always') {
        if (restarted && clip?.name.toLowerCase().includes(emitter.when)) this._emit(emitter);
        continue;
      }
      emitter.wait -= delta * TICKS;
      while (emitter.wait <= 0) {
        this._emit(emitter);
        emitter.wait += emitter.every;
      }
    }

    this.live = this.live.filter((item) => (item.age += delta) < item.life);
    const { position, tint, look } = this.points.geometry.attributes;
    this.live.forEach((item, i) => {
      item.velocity[1] += (item.look.rise || 0) * delta;
      for (let k = 0; k < 3; k++) {
        item.velocity[k] *= 1 - Math.min(1, delta * 0.8);
        item.position[k] += item.velocity[k] * delta;
      }
      const progress = item.age / item.life;
      position.setXYZ(i, ...item.position);
      tint.setXYZW(i, ...item.color.toArray(), item.look.fade ? Math.min(1, 2 - progress * 2) : 1);
      look.setXY(i, item.size * (item.look.shrink ? 1 - progress ** 2 * 0.5 : 1), ORDER.indexOf(item.look.shape));
    });
    for (const attribute of [position, tint, look]) attribute.needsUpdate = true;
    this.points.geometry.setDrawRange(0, this.live.length);
  }

  dispose() {
    this.points.removeFromParent();
    this.points.geometry.dispose();
    this.points.material.uniforms.shapes.value.dispose();
    this.points.material.dispose();
  }
}
