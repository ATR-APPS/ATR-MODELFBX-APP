import * as THREE from 'three';

function findRoot(parent, i) {
  while (parent[i] !== i) {
    parent[i] = parent[parent[i]];
    i = parent[i];
  }
  return i;
}

function union(parent, a, b) {
  const ra = findRoot(parent, a);
  const rb = findRoot(parent, b);
  if (ra !== rb) parent[rb] = ra;
}

const posKey = (x, y, z) => `${Math.round(x * 1000)}_${Math.round(y * 1000)}_${Math.round(z * 1000)}`;

export function getMeshParts(mesh) {
  if (mesh._parts) return mesh._parts;
  const { positions, uvs, indices, triMaterials } = mesh;
  const triCount = indices.length / 3;
  const parent = new Int32Array(triCount);
  for (let i = 0; i < triCount; i++) parent[i] = i;

  const vertBuckets = new Map();
  for (let t = 0; t < triCount; t++) {
    const mat = triMaterials ? triMaterials[t] : 0;
    for (let k = 0; k < 3; k++) {
      const vi = indices[t * 3 + k];
      const pk = posKey(positions[vi * 3], positions[vi * 3 + 1], positions[vi * 3 + 2]);
      const uk = uvs ? `_${Math.round(uvs[vi * 2] * 2000)}_${Math.round(uvs[vi * 2 + 1] * 2000)}` : '';
      const key = `${mat}_${pk}${uk}`;
      const prev = vertBuckets.get(key);
      if (prev === undefined) vertBuckets.set(key, t);
      else union(parent, prev, t);
    }
  }

  const rootToId = new Map();
  const triPartIds = new Int32Array(triCount);
  const groupTris = [];
  for (let t = 0; t < triCount; t++) {
    const r = findRoot(parent, t);
    let pid = rootToId.get(r);
    if (pid === undefined) {
      pid = groupTris.length;
      rootToId.set(r, pid);
      groupTris.push([]);
    }
    triPartIds[t] = pid;
    groupTris[pid].push(t);
  }

  const triCentroidToPart = new Map();
  const parts = groupTris.map((tris, id) => {
    let sx = 0, sy = 0, sz = 0;
    for (const t of tris) {
      let cx = 0, cy = 0, cz = 0;
      for (let k = 0; k < 3; k++) {
        const vi = indices[t * 3 + k];
        const x = positions[vi * 3], y = positions[vi * 3 + 1], z = positions[vi * 3 + 2];
        sx += x; sy += y; sz += z;
        cx += x; cy += y; cz += z;
      }
      triCentroidToPart.set(posKey(cx / 3, cy / 3, cz / 3), id);
    }
    const denom = tris.length * 3 || 1;
    return {
      id,
      triIndices: Uint32Array.from(tris),
      triCount: tris.length,
      center: [sx / denom, sy / denom, sz / denom],
    };
  });

  mesh._parts = { triPartIds, parts, triCentroidToPart };
  return mesh._parts;
}

const _va = new THREE.Vector3();
const _vb = new THREE.Vector3();
const _vc = new THREE.Vector3();

export function findPartFromHit(hit, mesh, factor) {
  if (!hit || !mesh) return null;
  if (hit.object?.userData?.triPartIds && hit.faceIndex != null) {
    return hit.object.userData.triPartIds[hit.faceIndex] ?? null;
  }

  const { triCentroidToPart, parts } = getMeshParts(mesh);
  if (hit.face && hit.object?.geometry?.attributes?.position) {
    const obj = hit.object;
    const posAttr = obj.geometry.attributes.position;
    const hasMorph = obj.morphTargetInfluences?.some((x) => x !== 0);
    const readVert = (idx, out) => {
      if (obj.isSkinnedMesh || hasMorph) obj.getVertexPosition(idx, out);
      else out.fromBufferAttribute(posAttr, idx);
      out.applyMatrix4(obj.matrixWorld).multiplyScalar(factor);
    };
    readVert(hit.face.a, _va);
    readVert(hit.face.b, _vb);
    readVert(hit.face.c, _vc);
    const cx = (_va.x + _vb.x + _vc.x) / 3;
    const cy = (_va.y + _vb.y + _vc.y) / 3;
    const cz = (_va.z + _vb.z + _vc.z) / 3;
    const pid = triCentroidToPart.get(posKey(cx, cy, cz));
    if (pid !== undefined) return pid;
  }

  if (hit.point && parts.length) {
    const px = hit.point.x * factor, py = hit.point.y * factor, pz = hit.point.z * factor;
    let bestId = 0, bestDist = Infinity;
    for (const p of parts) {
      const d = (p.center[0] - px) ** 2 + (p.center[1] - py) ** 2 + (p.center[2] - pz) ** 2;
      if (d < bestDist) { bestDist = d; bestId = p.id; }
    }
    return bestId;
  }
  return null;
}

export function buildPartHighlightGeometry(mesh, partId, factor) {
  const { parts } = getMeshParts(mesh);
  const part = parts[partId];
  if (!part) return null;

  const inv = 1 / factor;
  const { positions, indices } = mesh;
  const out = new Float32Array(part.triIndices.length * 9);
  for (let i = 0; i < part.triIndices.length; i++) {
    const t = part.triIndices[i];
    for (let k = 0; k < 3; k++) {
      const vi = indices[t * 3 + k];
      const o = i * 9 + k * 3;
      out[o] = positions[vi * 3] * inv;
      out[o + 1] = positions[vi * 3 + 1] * inv;
      out[o + 2] = positions[vi * 3 + 2] * inv;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(out, 3));
  return geo;
}

export function filterMeshByRemovedParts(mesh, removedParts) {
  if (!removedParts?.size) return mesh;
  const { triPartIds, parts } = getMeshParts(mesh);

  let anyRemoved = false;
  for (const p of parts) {
    if (removedParts.has(`${mesh.id}:${p.id}`)) {
      anyRemoved = true;
      break;
    }
  }
  if (!anyRemoved) return mesh;

  const totalTris = mesh.indices.length / 3;
  let kept = 0;
  for (let t = 0; t < totalTris; t++) {
    if (!removedParts.has(`${mesh.id}:${triPartIds[t]}`)) kept++;
  }
  if (kept === 0) return null;

  const indices = new Uint32Array(kept * 3);
  const triMaterials = new Int32Array(kept);
  const outPartIds = new Int32Array(kept);
  let k = 0;
  for (let t = 0; t < totalTris; t++) {
    const pid = triPartIds[t];
    if (removedParts.has(`${mesh.id}:${pid}`)) continue;
    indices[k * 3] = mesh.indices[t * 3];
    indices[k * 3 + 1] = mesh.indices[t * 3 + 1];
    indices[k * 3 + 2] = mesh.indices[t * 3 + 2];
    triMaterials[k] = mesh.triMaterials[t];
    outPartIds[k] = pid;
    k++;
  }

  return {
    ...mesh,
    indices,
    triMaterials,
    triPartIds: outPartIds,
  };
}
