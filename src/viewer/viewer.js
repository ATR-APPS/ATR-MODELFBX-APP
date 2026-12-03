import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { ParticlePreview } from './particle-preview.js';

const wireMaterial = new THREE.MeshBasicMaterial({
  color: 0x6a6a6a,
  wireframe: true,
  depthWrite: false,
  polygonOffset: true,
  polygonOffsetFactor: -1,
  polygonOffsetUnits: -1,
});

const highlightMaterial = new THREE.MeshBasicMaterial({
  color: 0xff4d4d,
  transparent: true,
  opacity: 0.28,
  depthWrite: false,
  polygonOffset: true,
  polygonOffsetFactor: -2,
  polygonOffsetUnits: -2,
});

function isVisibleInHierarchy(obj) {
  let cur = obj;
  while (cur) {
    if (!cur.visible) return false;
    cur = cur.parent;
  }
  return true;
}

function disposeObject(object) {
  object.traverse((child) => {
    child.geometry?.dispose();
    for (const material of [].concat(child.material || [])) {
      for (const value of Object.values(material)) if (value?.isTexture) value.dispose();
      material.dispose();
    }
  });
}

export function meshesToGroup(meshes, materials, scale) {
  const group = new THREE.Group();
  const fallback = new THREE.MeshStandardMaterial({ color: 0xbbbbbb });
  const palette = materials.map((m) => m || fallback);
  const inverse = 1 / scale;

  for (const mesh of meshes) {
    const geometry = new THREE.BufferGeometry();
    const positions = new Float32Array(mesh.positions.length);
    for (let i = 0; i < positions.length; i++) positions[i] = mesh.positions[i] * inverse;

    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    if (mesh.normals) geometry.setAttribute('normal', new THREE.BufferAttribute(mesh.normals, 3));
    if (mesh.uvs) geometry.setAttribute('uv', new THREE.BufferAttribute(mesh.uvs, 2));
    geometry.setIndex(new THREE.BufferAttribute(mesh.indices, 1));

    const ids = mesh.triMaterials;
    let start = 0;
    for (let t = 1; t <= ids.length; t++) {
      if (t === ids.length || ids[t] !== ids[start]) {
        geometry.addGroup(start * 3, (t - start) * 3, ids[start]);
        start = t;
      }
    }

    const object = new THREE.Mesh(geometry, palette);
    object.name = mesh.name;
    object.userData.meshId = mesh.id;
    if (mesh.triPartIds) object.userData.triPartIds = mesh.triPartIds;
    group.add(object);
  }
  return group;
}

function cloneAsUnlit(mat) {
  if (!mat) return mat;
  if (mat.userData?._origMat) return mat;
  const basic = new THREE.MeshBasicMaterial({
    color: mat.color ? mat.color.clone() : new THREE.Color(0xffffff),
    map: mat.map || null,
    vertexColors: Boolean(mat.vertexColors),
    transparent: Boolean(mat.transparent),
    opacity: mat.opacity ?? 1,
    alphaTest: mat.alphaTest ?? 0,
    side: mat.side ?? THREE.FrontSide,
  });
  basic.userData._origMat = mat;
  return basic;
}

const LIGHTING_PRESETS = {
  studio: {
    key: [0xffffff, 1.3],
    fill: [0xdbe8ff, 0.5],
    rim: [0xffffff, 0.4],
    hemi: [0xffffff, 0x444455, 0.45],
    ambient: 0,
    env: true,
    exposure: 1.05,
    shadows: true,
    unlit: false,
  },
  unlit: {
    key: [0xffffff, 0],
    fill: [0xffffff, 0],
    rim: [0xffffff, 0],
    hemi: [0xffffff, 0xffffff, 0],
    ambient: 0,
    env: false,
    exposure: 1.0,
    shadows: false,
    unlit: true,
  },
  soft: {
    key: [0xffffff, 0],
    fill: [0xffffff, 0],
    rim: [0xffffff, 0],
    hemi: [0xffffff, 0xe8e8e8, 0.95],
    ambient: 1.1,
    env: true,
    exposure: 1.0,
    shadows: false,
    unlit: false,
  },
  daylight: {
    key: [0xfff4e0, 2.0],
    fill: [0xd8ecff, 0.4],
    rim: [0xffffff, 0.25],
    hemi: [0x87ceeb, 0x554433, 0.85],
    ambient: 0.15,
    env: true,
    exposure: 1.1,
    shadows: true,
    unlit: false,
  },
  dramatic: {
    key: [0xffffff, 2.4],
    fill: [0x8899bb, 0.1],
    rim: [0xd8e8ff, 1.1],
    hemi: [0xffffff, 0x222233, 0.15],
    ambient: 0.05,
    env: false,
    exposure: 1.1,
    shadows: true,
    unlit: false,
  },
};

export class Viewer {
  constructor(canvas) {
    this.canvas = canvas;
    this.model = null;
    this.preview = null;
    this.grid = null;
    this.wireframe = false;
    this.lighting = 'studio';
    this.shadows = true;
    this._center = new THREE.Vector3();
    this._size = 1;
    this.highlightedMeshId = null;
    this.highlightOverlays = [];
    this.raycaster = new THREE.Raycaster();

    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.scene = new THREE.Scene();
    this.envTexture = new THREE.PMREMGenerator(this.renderer).fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environment = this.envTexture;

    this.keyLight = new THREE.DirectionalLight(0xffffff, 1.3);
    this.keyLight.position.set(1, 2, 1.5);
    this.keyLight.castShadow = true;
    this.keyLight.shadow.mapSize.set(2048, 2048);
    this.keyLight.shadow.bias = -0.0005;
    this.keyLight.shadow.normalBias = 0.02;

    this.fillLight = new THREE.DirectionalLight(0xdbe8ff, 0.5);
    this.fillLight.position.set(-1.5, 0.8, 1);

    this.rimLight = new THREE.DirectionalLight(0xffffff, 0.4);
    this.rimLight.position.set(0, 1.2, -1.8);

    this.hemiLight = new THREE.HemisphereLight(0xffffff, 0x444455, 0.45);
    this.ambientLight = new THREE.AmbientLight(0xffffff, 0);

    this.shadowPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.ShadowMaterial({ opacity: 0.35 }),
    );
    this.shadowPlane.rotation.x = -Math.PI / 2;
    this.shadowPlane.receiveShadow = true;
    this.shadowPlane.userData.helper = true;
    this.shadowPlane.visible = false;

    this.scene.add(
      this.keyLight,
      this.keyLight.target,
      this.fillLight,
      this.fillLight.target,
      this.rimLight,
      this.rimLight.target,
      this.hemiLight,
      this.ambientLight,
      this.shadowPlane,
    );

    this.camera = new THREE.PerspectiveCamera(40, 1, 0.01, 1000);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;

    new ResizeObserver(() => this.resize()).observe(canvas.parentElement);
    this.mixer = null;
    this.clip = null;
    this.frames = null;
    this.particles = null;
    this.paused = false;
    const clock = new THREE.Clock();
    this.renderer.setAnimationLoop(() => {
      const delta = Math.min(0.1, clock.getDelta());
      const before = this.mixer?.time ?? 0;
      if (this.mixer && !this.paused) this.mixer.update(delta);
      if (this.frames && !this.paused) this._drawFrame(delta);
      if (this.particles && !this.paused) {
        const turns = (time) => Math.floor(time / (this.clip?.duration || 1));
        this.particles.update(delta, this.clip, Boolean(this.mixer) && (before === 0 || turns(before) !== turns(this.mixer.time)));
      }
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
    });
  }

  resize() {
    const { width, height } = this.canvas.parentElement.getBoundingClientRect();
    if (!width || !height) return;
    const pixelRatio = Math.min(devicePixelRatio, 2);
    if (this.renderer.getPixelRatio() !== pixelRatio) this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(width, height, false);

    const previousFit = Math.min(1, this.camera.aspect);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    if (this.model) {
      // Keep the model framed when the viewer gets narrower or wider (e.g. device rotation).
      const ratio = previousFit / Math.min(1, this.camera.aspect);
      this.camera.position.sub(this.controls.target).multiplyScalar(ratio).add(this.controls.target);
    }
  }

  // Plays a clip of the model, or returns it to its rest pose
  play(clip) {
    this.clip = clip;
    if (this.mixer) {
      this.mixer.stopAllAction();
      this.mixer.uncacheRoot(this.model);
      this.mixer = null;
    }
    if (!clip || !this.model) return;
    // The bounds of a skinned mesh are only known for its rest pose
    this.model.traverse((object) => { if (object.isSkinnedMesh) object.frustumCulled = false; });
    this.mixer = new THREE.AnimationMixer(this.model);
    this.mixer.clipAction(clip).play();
  }

  // Shows an animated texture over the model: { canvas: vertical strip, size, count, seconds }. Without frames, the original one returns
  playTexture(frames) {
    if (this.frames) {
      for (const [material, map, emissiveMap] of this.frames.originals) Object.assign(material, { map, emissiveMap });
      this.frames.texture.dispose();
      this.frames = null;
    }
    if (frames && this.model) {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = frames.size;
      const texture = new THREE.CanvasTexture(canvas);
      Object.assign(texture, { colorSpace: THREE.SRGBColorSpace, flipY: false, magFilter: THREE.NearestFilter, minFilter: THREE.NearestFilter, generateMipmaps: false });
      const originals = new Map();
      this.model.traverse((object) => {
        for (const material of [].concat(object.userData._origMat || object.material || [])) {
          if (material.map && !originals.has(material)) originals.set(material, [material, material.map, material.emissiveMap]);
        }
      });
      for (const [material, , emissiveMap] of originals.values()) {
        material.map = texture;
        if (emissiveMap) material.emissiveMap = texture;
      }
      this.frames = { ...frames, texture, context: canvas.getContext('2d'), originals: [...originals.values()], time: 0 };
      this._drawFrame(0);
    }
    this.syncUnlitMaterials();
  }

  // emitters: the ones of buildMinecraft. Without them, the particles disappear
  playParticles(emitters) {
    this.particles?.dispose();
    this.particles = null;
    if (!emitters.length || !this.model) return;
    this.particles = new ParticlePreview(this.model, emitters);
    this.scene.add(this.particles.points);
  }

  _drawFrame(delta) {
    const { canvas, size, count, seconds, sharp, context, texture } = this.frames;
    this.frames.time = (this.frames.time + delta) % seconds;
    const position = (this.frames.time / seconds) * count;
    const draw = (frame) => context.drawImage(canvas, 0, (frame % count) * size, size, size, 0, 0, size, size);
    // Mixes two frames, as the game does with "interpolate"
    context.globalAlpha = 1;
    context.clearRect(0, 0, size, size);
    draw(Math.floor(position));
    texture.needsUpdate = true;
    if (sharp) return;
    context.globalAlpha = position % 1;
    draw(Math.floor(position) + 1);
  }

  show(model) {
    this.play(null);
    this.playTexture(null);
    this.playParticles([]);
    if (this.model) {
      this.scene.remove(this.model);
      disposeObject(this.model);
    }
    this.setPreview(null);
    this.model = model;
    this.scene.add(model);
    this.fit();
    this.setLighting(this.lighting);
  }

  setPreview(group) {
    if (this.preview) {
      this.scene.remove(this.preview);
      this.preview.traverse((child) => child.geometry?.dispose());
    }
    this.preview = group;
    if (group) this.scene.add(group);
    if (this.model) this.model.visible = !group;
    this.setWireframe(this.wireframe);
    this.setLighting(this.lighting);
  }

  _applyUnlitMaterials(useUnlit) {
    for (const root of [this.model, this.preview]) {
      if (!root) continue;
      root.traverse((obj) => {
        if (!obj.isMesh || obj.userData.wireOverlay || obj.userData.helper) return;
        if (useUnlit) {
          if (!obj.userData._origMat) obj.userData._origMat = obj.material;
          const orig = obj.userData._origMat;
          obj.material = Array.isArray(orig) ? orig.map(cloneAsUnlit) : cloneAsUnlit(orig);
        } else if (obj.userData._origMat) {
          if (Array.isArray(obj.material)) {
            for (const m of obj.material) {
              if (m?.userData?._origMat) m.dispose();
            }
          } else if (obj.material?.userData?._origMat) {
            obj.material.dispose();
          }
          obj.material = obj.userData._origMat;
          delete obj.userData._origMat;
        }
      });
    }
  }

  syncUnlitMaterials() {
    if (this.lighting !== 'unlit') return;
    this._applyUnlitMaterials(false);
    this._applyUnlitMaterials(true);
  }

  setLighting(preset) {
    const cfg = LIGHTING_PRESETS[preset] || LIGHTING_PRESETS.studio;
    this.lighting = LIGHTING_PRESETS[preset] ? preset : 'studio';

    this.keyLight.color.setHex(cfg.key[0]);
    this.keyLight.intensity = cfg.key[1];
    this.fillLight.color.setHex(cfg.fill[0]);
    this.fillLight.intensity = cfg.fill[1];
    this.rimLight.color.setHex(cfg.rim[0]);
    this.rimLight.intensity = cfg.rim[1];
    this.hemiLight.color.setHex(cfg.hemi[0]);
    this.hemiLight.groundColor.setHex(cfg.hemi[1]);
    this.hemiLight.intensity = cfg.hemi[2];
    this.ambientLight.intensity = cfg.ambient;

    this.scene.environment = cfg.env ? this.envTexture : null;
    this.renderer.toneMapping = cfg.unlit ? THREE.NoToneMapping : THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = cfg.exposure;

    this._applyUnlitMaterials(cfg.unlit);
    this._syncShadows();
  }

  setShadows(enabled) {
    this.shadows = Boolean(enabled);
    this._syncShadows();
  }

  _syncShadows() {
    const cfg = LIGHTING_PRESETS[this.lighting] || LIGHTING_PRESETS.studio;
    const active = this.shadows && cfg.shadows;
    this.keyLight.castShadow = active;
    this.shadowPlane.visible = active && Boolean(this.preview || this.model);
    for (const root of [this.model, this.preview]) {
      if (!root) continue;
      root.traverse((obj) => {
        if (!obj.isMesh || obj.userData.wireOverlay || obj.userData.helper) return;
        obj.castShadow = active;
        obj.receiveShadow = active;
      });
    }
  }

  fit() {
    const target = this.preview || this.model;
    if (!target) return;
    const box = new THREE.Box3().setFromObject(target);
    if (box.isEmpty()) return;

    const dimensions = box.getSize(new THREE.Vector3());
    const size = dimensions.length() || 1;
    const center = box.getCenter(new THREE.Vector3());
    this._center.copy(center);
    this._size = size;
    const fitAspect = Math.min(1, this.camera.aspect);
    const distance = (size / 2 / Math.tan((this.camera.fov * Math.PI) / 360) / fitAspect) * 1.05;

    this.camera.near = size / 1000;
    this.camera.far = size * 100;
    this.camera.updateProjectionMatrix();
    this.camera.position.copy(center).add(new THREE.Vector3(0.7, 0.45, 1).normalize().multiplyScalar(distance));
    this.controls.target.copy(center);
    this.controls.minDistance = size / 50;
    this.controls.maxDistance = size * 20;
    this.controls.update();

    this.keyLight.position.copy(center).add(new THREE.Vector3(1, 2, 1.5).multiplyScalar(size));
    this.keyLight.target.position.copy(center);
    this.keyLight.target.updateMatrixWorld();
    this.keyLight.shadow.camera.left = -size;
    this.keyLight.shadow.camera.right = size;
    this.keyLight.shadow.camera.top = size;
    this.keyLight.shadow.camera.bottom = -size;
    this.keyLight.shadow.camera.near = size * 0.1;
    this.keyLight.shadow.camera.far = size * 6;
    this.keyLight.shadow.camera.updateProjectionMatrix();

    this.fillLight.position.copy(center).add(new THREE.Vector3(-1.5, 0.8, 1).multiplyScalar(size));
    this.fillLight.target.position.copy(center);
    this.fillLight.target.updateMatrixWorld();

    this.rimLight.position.copy(center).add(new THREE.Vector3(0, 1.2, -1.8).multiplyScalar(size));
    this.rimLight.target.position.copy(center);
    this.rimLight.target.updateMatrixWorld();

    if (this.grid) {
      this.scene.remove(this.grid);
      this.grid.geometry.dispose();
      this.grid.material.dispose();
    }
    const span = Math.max(dimensions.x, dimensions.z) * 2.5 || size;
    this.grid = new THREE.GridHelper(span, 20, 0x2a2a2a, 0x161616);
    this.grid.position.set(center.x, box.min.y, center.z);
    this.scene.add(this.grid);

    this.shadowPlane.scale.set(span * 2, span * 2, 1);
    this.shadowPlane.position.set(center.x, box.min.y - size * 0.001, center.z);
  }

  setWireframe(enabled) {
    this.wireframe = enabled;
    this.scene.traverse((object) => {
      if (object.userData.wireOverlay) {
        object.visible = enabled;
        return;
      }
      if (!enabled || !object.isMesh || object.userData.hasWire) return;

      let overlay;
      if (object.isSkinnedMesh) {
        overlay = new THREE.SkinnedMesh(object.geometry, wireMaterial);
        overlay.bind(object.skeleton, object.bindMatrix);
      } else {
        overlay = new THREE.Mesh(object.geometry, wireMaterial);
      }
      overlay.morphTargetInfluences = object.morphTargetInfluences;
      overlay.userData.wireOverlay = true;
      overlay.renderOrder = 1;
      object.userData.hasWire = true;
      object.add(overlay);
    });
  }

  getActiveTarget() {
    return this.preview || this.model;
  }

  setControlsEnabled(enabled) {
    this.controls.enabled = enabled;
  }

  raycast(clientX, clientY) {
    const target = this.getActiveTarget();
    if (!target) return null;
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.camera);
    const hits = this.raycaster.intersectObject(target, true);
    for (const hit of hits) {
      const obj = hit.object;
      if (!obj?.isMesh) continue;
      if (obj.userData.wireOverlay || obj.userData.helper) continue;
      if (!isVisibleInHierarchy(obj)) continue;
      return hit;
    }
    return null;
  }

  _disposeHighlights() {
    for (const overlay of this.highlightOverlays) {
      if (overlay.userData.ownGeo) overlay.geometry?.dispose();
      overlay.removeFromParent();
    }
    this.highlightOverlays = [];
    this.highlightedMeshId = null;
    this.highlightedPartKey = null;
  }

  setHighlight(meshId) {
    if (this.highlightedMeshId === meshId && !this.highlightedPartKey) return;
    this._disposeHighlights();
    this.highlightedMeshId = meshId ?? null;
    if (meshId == null) return;

    const target = this.getActiveTarget();
    if (!target) return;
    target.traverse((object) => {
      if (!object.isMesh || object.userData.wireOverlay || object.userData.helper) return;
      if (object.userData.meshId !== meshId || !isVisibleInHierarchy(object)) return;
      let overlay;
      if (object.isSkinnedMesh) {
        overlay = new THREE.SkinnedMesh(object.geometry, highlightMaterial);
        overlay.bind(object.skeleton, object.bindMatrix);
      } else {
        overlay = new THREE.Mesh(object.geometry, highlightMaterial);
      }
      overlay.morphTargetInfluences = object.morphTargetInfluences;
      overlay.userData.helper = true;
      overlay.renderOrder = 2;
      object.add(overlay);
      this.highlightOverlays.push(overlay);
    });
  }

  setHighlightGeometry(geometry, partKey) {
    if (this.highlightedPartKey === partKey) {
      geometry?.dispose();
      return;
    }
    this._disposeHighlights();
    this.highlightedPartKey = partKey ?? null;
    if (!geometry) return;
    const overlay = new THREE.Mesh(geometry, highlightMaterial);
    overlay.userData.helper = true;
    overlay.userData.ownGeo = true;
    overlay.renderOrder = 2;
    this.scene.add(overlay);
    this.highlightOverlays.push(overlay);
  }

  clearHighlight() {
    this._disposeHighlights();
  }

  async exportGLB({ name, scale, animations, maxTextureSize }) {
    const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js');
    this.clearHighlight();
    // The file must contain the rest pose, not the current moment
    const playing = this.clip;
    this.play(null);
    const { frames } = this;
    this.playTexture(null);
    const wasUnlit = this.lighting === 'unlit';
    if (wasUnlit) this._applyUnlitMaterials(false);
    const target = this.preview || this.model;
    const overlays = [];
    target.traverse((object) => {
      if (object.userData.wireOverlay || object.userData.helper) overlays.push(object);
      object.userData.hasWire = false;
    });
    for (const overlay of overlays) overlay.removeFromParent();

    const root = new THREE.Group();
    root.name = name;
    root.scale.setScalar(scale);
    this.scene.remove(target);
    root.add(target);

    try {
      return await new GLTFExporter().parseAsync(root, {
        binary: true,
        onlyVisible: true,
        animations: this.preview ? [] : animations,
        maxTextureSize,
      });
    } finally {
      root.remove(target);
      this.play(playing);
      this.playTexture(frames);
      this.scene.add(target);
      if (wasUnlit) this._applyUnlitMaterials(true);
      this.setWireframe(this.wireframe);
    }
  }
}
