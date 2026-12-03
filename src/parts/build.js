import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { buildShape } from './shapes.js';
import { buildAtlas, finishSettings, readMaterial } from './atlas.js';

const MAX_PARTS = 400;
const MAX_MATERIALS = 64;
const MAX_COPIES = 64;
const MAX_TRIANGLES = 300000;
const CREASE = Math.cos(THREE.MathUtils.degToRad(50));

function vec(value, fallback) {
  const valid = Array.isArray(value) && value.length >= 3 && value.slice(0, 3).every(Number.isFinite);
  return new THREE.Vector3(...(valid ? value : fallback));
}

function transformOf(item) {
  const [x, y, z] = vec(item.rotation, [0, 0, 0]).multiplyScalar(Math.PI / 180).toArray();
  const scale = Number.isFinite(item.scale) ? new Array(3).fill(item.scale) : item.scale;
  return new THREE.Matrix4().compose(
    vec(item.position, [0, 0, 0]),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z)),
    vec(scale, [1, 1, 1]),
  );
}

// Reads the JSON object inside Claude's answer
export function parseSpec(text) {
  const spec = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
  if (!(spec.parts || spec.cubes)?.length || !Array.isArray(spec.materials)) throw new Error('Incomplete model');
  return spec;
}

function copyMatrices(copies) {
  const count = Math.min(MAX_COPIES, Math.max(1, Math.round(copies?.count) || 1));
  return Array.from({ length: count }, (_, i) => {
    const matrix = new THREE.Matrix4();
    if (['x', 'y', 'z'].includes(copies?.around)) {
      const total = Number.isFinite(copies.angle) ? copies.angle : 360;
      const step = total / (Math.abs(total) >= 360 ? count : Math.max(1, count - 1));
      const axis = new THREE.Vector3(+(copies.around === 'x'), +(copies.around === 'y'), +(copies.around === 'z'));
      return matrix.makeRotationAxis(axis, THREE.MathUtils.degToRad(step * i));
    }
    return matrix.setPosition(vec(copies?.offset, [0, 0, 0]).multiplyScalar(i));
  });
}

// Every part with the final matrix of each of its copies
function placeParts(spec) {
  const groups = new Map((Array.isArray(spec.groups) ? spec.groups : []).filter(Boolean).map((group) => [group.name, group]));
  const groupMatrix = (name, depth = 0) => {
    const group = groups.get(name);
    if (!group || depth > 16) return new THREE.Matrix4();
    return groupMatrix(group.parent, depth + 1).multiply(transformOf(group));
  };
  const flip = new THREE.Matrix4().makeScale(-1, 1, 1);
  return spec.parts.slice(0, MAX_PARTS).filter((part) => part && typeof part === 'object').map((part) => {
    const parent = groupMatrix(part.group);
    const local = transformOf(part);
    const matrices = copyMatrices(part.copies).map((copy) => parent.clone().multiply(copy).multiply(local));
    if (part.mirror) matrices.push(...matrices.map((matrix) => flip.clone().multiply(matrix)));
    return { part, matrices, scale: matrices[0].getMaxScaleOnAxis() };
  });
}

function buildShapes(placed, density, modelRadius) {
  const problems = [];
  const shapes = [];
  let triangles = 0;
  for (const item of placed) {
    const { part, scale, matrices } = item;
    const detail = Math.min(3, Math.max(0.3, Number(part.detail) || 1));
    const sides = (radius) => {
      if (part.sides >= 3) return Math.min(64, Math.round(part.sides));
      const relative = Math.min(1, (radius * scale) / modelRadius);
      return Math.min(160, Math.max(5, Math.round(density * detail * 32 * Math.sqrt(relative))));
    };
    try {
      const shape = buildShape(part, sides);
      triangles += (shape.idx.length / 3) * matrices.length;
      shapes.push({ ...item, shape });
    } catch (error) {
      problems.push(`${part.name || part.shape}: ${error.message}`);
    }
    if (triangles > MAX_TRIANGLES) break;
  }
  return { shapes, triangles, problems };
}

function radiusOf(shapes) {
  const box = new THREE.Box3();
  const p = new THREE.Vector3();
  for (const { shape, matrices } of shapes) {
    for (const matrix of matrices) {
      for (let i = 0; i < shape.pos.length; i += 3) box.expandByPoint(p.fromArray(shape.pos, i).applyMatrix4(matrix));
    }
  }
  return box.getSize(p).length() / 2 || 1;
}

// Finds the segment density that gets closest to the requested triangles without passing it
function searchDensity(placed, target, radius) {
  let low = 0.1;
  let high = 12;
  let best = buildShapes(placed, low, radius);
  if (best.triangles > target) return best;
  for (let i = 0; i < 12; i++) {
    const middle = Math.sqrt(low * high);
    const attempt = buildShapes(placed, middle, radius);
    if (attempt.triangles <= target) {
      low = middle;
      if (attempt.triangles >= best.triangles) best = attempt;
    } else high = middle;
  }
  return best;
}

function fitTriangles(placed, target) {
  const draft = buildShapes(placed, 0.5, 1);
  if (!draft.shapes.length) throw new Error(draft.problems[0] || 'Empty model');
  const radius = radiusOf(draft.shapes);
  let best = searchDensity(placed, target, radius);
  // Rounded edges are the least visible detail, so they go first when the budget is too tight
  if (best.triangles > target) best = searchDensity(placed.map((item) => ({ ...item, part: { ...item.part, bevel: 0 } })), target, radius);
  if (best.triangles > target) {
    best.problems.push(`The model needs at least ${best.triangles} triangles but the limit is ${target}: use fewer parts, copies and mesh faces`);
  }
  return best;
}

// Adds one placed part to the buffers with flat normals, or smooth ones that keep hard edges
function appendPart(out, shape, matrix, flat, mapUV) {
  const p = [];
  for (let i = 0; i < shape.pos.length; i += 3) p.push(new THREE.Vector3().fromArray(shape.pos, i).applyMatrix4(matrix));
  const unit = new THREE.Box3().setFromPoints(p).getSize(new THREE.Vector3()).length() * 1e-5 || 1e-6;
  const keys = p.map((q) => `${Math.round(q.x / unit)},${Math.round(q.y / unit)},${Math.round(q.z / unit)}`);
  const flipped = matrix.determinant() < 0;

  const faces = [];
  const around = new Map();
  for (let i = 0; i < shape.idx.length; i += 3) {
    const a = shape.idx[i];
    const b = shape.idx[i + (flipped ? 2 : 1)];
    const c = shape.idx[i + (flipped ? 1 : 2)];
    const area = p[b].clone().sub(p[a]).cross(p[c].clone().sub(p[a]));
    if (area.length() < unit * unit) continue;
    const face = { corners: [a, b, c], area, normal: area.clone().normalize() };
    faces.push(face);
    for (const corner of face.corners) {
      if (!around.has(keys[corner])) around.set(keys[corner], []);
      around.get(keys[corner]).push(face);
    }
  }

  const indices = new Map();
  for (const face of faces) {
    for (const corner of face.corners) {
      let { normal } = face;
      if (!flat) {
        normal = new THREE.Vector3();
        for (const other of around.get(keys[corner])) if (other.normal.dot(face.normal) > CREASE) normal.add(other.area);
        normal.normalize();
      }
      const key = `${corner}|${normal.x.toFixed(3)},${normal.y.toFixed(3)},${normal.z.toFixed(3)}`;
      if (!indices.has(key)) {
        indices.set(key, out.position.length / 3);
        out.position.push(p[corner].x, p[corner].y, p[corner].z);
        out.normal.push(normal.x, normal.y, normal.z);
        out.uv.push(...mapUV(shape.uv[corner * 2], shape.uv[corner * 2 + 1]));
      }
      out.index.push(indices.get(key));
    }
  }
}

// Parts whose UVs cover each face, with a real edge on the four sides of the texture
const FACE_SHAPES = new Set(['box', 'extrude', 'mesh']);

// options: { triangles, textureSize, detailed, shading: 'auto' | 'flat' | 'smooth', photos: ImageData[] }
export function buildModel(spec, options) {
  const { shapes, problems } = fitTriangles(placeParts(spec), options.triangles);

  const rawMaterials = spec.materials.length ? spec.materials.slice(0, MAX_MATERIALS) : [{}];
  const names = new Map(rawMaterials.map((raw, i) => [raw?.name, i]));
  // Only what the parts use gets space in the texture; worn materials age differently on flat and round parts
  const variants = new Map();
  const variantOf = (part) => {
    const index = names.get(part.material) ?? 0;
    const faces = FACE_SHAPES.has(part.shape);
    const material = readMaterial(rawMaterials[index] || {}, index, options.detailed, options.photos);
    const key = material.wear ? `${index}|${faces}` : String(index);
    if (!variants.has(key)) variants.set(key, { ...material, faces });
    return key;
  };
  const keys = shapes.map(({ part }) => variantOf(part));
  const { canvas, normalCanvas, maps } = buildAtlas([...variants.values()], options.textureSize);
  const mapOf = new Map([...variants.keys()].map((key, i) => [key, maps[i]]));
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.flipY = false;
  map.anisotropy = 4;
  const normalMap = normalCanvas ? new THREE.CanvasTexture(normalCanvas) : null;
  if (normalMap) {
    normalMap.flipY = false;
    normalMap.anisotropy = 4;
  }

  const buffers = new Map();
  for (const [i, { part, matrices, shape }] of shapes.entries()) {
    if (!names.has(part.material)) problems.push(`${part.name || part.shape}: unknown material "${part.material}"`);
    const { finish } = variants.get(keys[i]);
    if (!buffers.has(finish)) buffers.set(finish, { position: [], normal: [], uv: [], index: [] });
    const shading = options.shading === 'auto' ? part.shading : options.shading;
    for (const matrix of matrices) appendPart(buffers.get(finish), shape, matrix, shading === 'flat', mapOf.get(keys[i]));
  }

  const group = new THREE.Group();
  group.name = String(spec.name || '').replace(/[^\w-]+/g, '_').slice(0, 60) || 'model';
  let triangles = 0;
  for (const [finish, data] of buffers) {
    if (!data.index.length) continue;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(data.position, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(data.normal, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(data.uv, 2));
    geometry.setIndex(data.index);
    const { opacity = 1, glow, ...settings } = finishSettings(finish);
    const material = new THREE.MeshStandardMaterial({ map, ...settings, opacity, transparent: opacity < 1 });
    if (normalMap) {
      material.normalMap = normalMap;
      // Same convention as GLB files, whose V axis points down
      material.normalScale.set(1, -1);
    }
    if (glow) {
      material.emissive.set('#ffffff');
      material.emissiveMap = map;
    }
    material.name = `${group.name}_${finish}`;
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = buffers.size > 1 ? material.name : group.name;
    group.add(mesh);
    triangles += data.index.length / 3;
  }

  // Centered and standing on the ground
  const box = new THREE.Box3().setFromObject(group);
  const center = box.getCenter(new THREE.Vector3());
  for (const mesh of group.children) mesh.geometry.translate(-center.x, -box.min.y, -center.z);
  return { group, triangles, problems };
}

export function disposeModel(group) {
  for (const { geometry, material, skeleton } of group.children) {
    if (!geometry) continue;
    skeleton?.dispose();
    geometry.dispose();
    material.map.dispose();
    material.normalMap?.dispose();
    material.dispose();
  }
}

export async function exportModel(group, animations = []) {
  const data = await new GLTFExporter().parseAsync(group, { binary: true, animations });
  return new File([data], `${group.name}.glb`, { type: 'model/gltf-binary' });
}
