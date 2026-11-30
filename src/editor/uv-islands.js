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

function pointInTri(px, py, ax, ay, bx, by, cx, cy) {
  const v0x = cx - ax, v0y = cy - ay;
  const v1x = bx - ax, v1y = by - ay;
  const v2x = px - ax, v2y = py - ay;
  const dot00 = v0x * v0x + v0y * v0y;
  const dot01 = v0x * v1x + v0y * v1y;
  const dot02 = v0x * v2x + v0y * v2y;
  const dot11 = v1x * v1x + v1y * v1y;
  const dot12 = v1x * v2x + v1y * v2y;
  const denom = dot00 * dot11 - dot01 * dot01;
  if (Math.abs(denom) < 1e-12) return false;
  const inv = 1 / denom;
  const u = (dot11 * dot02 - dot01 * dot12) * inv;
  const v = (dot00 * dot12 - dot01 * dot02) * inv;
  return u >= -1e-4 && v >= -1e-4 && u + v <= 1.0002;
}

export function extractUVIslands(result, image) {
  if (!result?.data || !image) return [];

  const texIndices = new Set();
  result.data.textures.forEach((t, i) => {
    if (t.name === image.name) texIndices.add(i);
  });
  const matIndices = new Set();
  result.data.materials.forEach((m, i) => {
    if (Object.values(m.maps || {}).some((slot) => texIndices.has(slot))) matIndices.add(i);
  });
  if (!matIndices.size) return [];

  const islands = [];

  for (const mesh of result.data.meshes) {
    if (!mesh.uvs || !mesh.indices?.length) continue;
    const { uvs, indices, triMaterials } = mesh;
    const totalTris = indices.length / 3;
    const matched = [];
    for (let t = 0; t < totalTris; t++) {
      if (matIndices.has(triMaterials[t])) matched.push(t);
    }
    if (!matched.length) continue;

    const n = matched.length;
    const parent = new Int32Array(n);
    for (let i = 0; i < n; i++) parent[i] = i;

    const uvBuckets = new Map();
    for (let i = 0; i < n; i++) {
      const t = matched[i];
      for (let k = 0; k < 3; k++) {
        const vi = indices[t * 3 + k];
        const key = `${Math.round(uvs[vi * 2] * 2000)}_${Math.round(uvs[vi * 2 + 1] * 2000)}`;
        const prev = uvBuckets.get(key);
        if (prev === undefined) uvBuckets.set(key, i);
        else union(parent, prev, i);
      }
    }

    const groups = new Map();
    for (let i = 0; i < n; i++) {
      const r = findRoot(parent, i);
      let list = groups.get(r);
      if (!list) {
        list = [];
        groups.set(r, list);
      }
      list.push(matched[i]);
    }

    for (const triList of groups.values()) {
      const tris = new Float32Array(triList.length * 6);
      let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
      for (let i = 0; i < triList.length; i++) {
        const t = triList[i];
        const a = indices[t * 3], b = indices[t * 3 + 1], c = indices[t * 3 + 2];
        const u0 = uvs[a * 2], v0 = uvs[a * 2 + 1];
        const u1 = uvs[b * 2], v1 = uvs[b * 2 + 1];
        const u2 = uvs[c * 2], v2 = uvs[c * 2 + 1];
        const su = Math.floor((u0 + u1 + u2) / 3);
        const sv = Math.floor((v0 + v1 + v2) / 3);

        const wu0 = u0 - su, wv0 = v0 - sv;
        const wu1 = u1 - su, wv1 = v1 - sv;
        const wu2 = u2 - su, wv2 = v2 - sv;

        const o = i * 6;
        tris[o] = wu0; tris[o + 1] = wv0;
        tris[o + 2] = wu1; tris[o + 3] = wv1;
        tris[o + 4] = wu2; tris[o + 5] = wv2;

        minU = Math.min(minU, wu0, wu1, wu2);
        maxU = Math.max(maxU, wu0, wu1, wu2);
        minV = Math.min(minV, wv0, wv1, wv2);
        maxV = Math.max(maxV, wv0, wv1, wv2);
      }
      islands.push({
        id: `isl_${islands.length}`,
        meshId: mesh.id,
        tris,
        minU,
        maxU,
        minV,
        maxV,
      });
    }
  }

  return islands;
}

export function findIslandAtUV(islands, u, v) {
  if (!islands?.length) return null;
  const wu = ((u % 1) + 1) % 1;
  const wv = ((v % 1) + 1) % 1;

  for (const isl of islands) {
    if (wu < isl.minU - 1e-4 || wu > isl.maxU + 1e-4 || wv < isl.minV - 1e-4 || wv > isl.maxV + 1e-4) continue;
    const tris = isl.tris;
    for (let i = 0; i < tris.length; i += 6) {
      if (pointInTri(wu, wv, tris[i], tris[i + 1], tris[i + 2], tris[i + 3], tris[i + 4], tris[i + 5])) {
        return isl;
      }
    }
  }
  return null;
}

export function getIslandMask(island, width, height, flipY, bleedPx = 2) {
  if (!island) return null;
  if (!island._masks) island._masks = new Map();
  const key = `${width}x${height}_${flipY ? 1 : 0}_${bleedPx}`;
  if (island._masks.has(key)) return island._masks.get(key);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = bleedPx * 2;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  const tris = island.tris;
  for (let i = 0; i < tris.length; i += 6) {
    const x0 = tris[i] * width, y0 = (flipY ? 1 - tris[i + 1] : tris[i + 1]) * height;
    const x1 = tris[i + 2] * width, y1 = (flipY ? 1 - tris[i + 3] : tris[i + 3]) * height;
    const x2 = tris[i + 4] * width, y2 = (flipY ? 1 - tris[i + 5] : tris[i + 5]) * height;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.closePath();
    ctx.fill();
    if (bleedPx > 0) ctx.stroke();
  }

  island._masks.set(key, canvas);
  return canvas;
}

export function drawIslandHighlight(ctx, island, width, height, flipY) {
  if (!island) return;
  const tris = island.tris;
  ctx.save();
  ctx.beginPath();
  for (let i = 0; i < tris.length; i += 6) {
    const x0 = tris[i] * width, y0 = (flipY ? 1 - tris[i + 1] : tris[i + 1]) * height;
    const x1 = tris[i + 2] * width, y1 = (flipY ? 1 - tris[i + 3] : tris[i + 3]) * height;
    const x2 = tris[i + 4] * width, y2 = (flipY ? 1 - tris[i + 5] : tris[i + 5]) * height;
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.closePath();
  }
  ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.restore();
}
