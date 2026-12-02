import * as THREE from 'three';
import { decodeImage, encodeCanvas } from '../textures/image-tools.js';
import { extractUVIslands, getIslandMask } from './uv-islands.js';

const MAX_UNDO = 20;

const ROLE_TO_THREE_PROP = {
  diffuse: 'map',
  normal: 'normalMap',
  bump: 'bumpMap',
  emissive: 'emissiveMap',
  specular: 'specularMap',
  opacity: 'alphaMap',
};

function linearToSrgbByte(c) {
  const clamped = Number.isFinite(c) ? Math.min(1, Math.max(0, c)) : 0;
  const s = clamped <= 0.0031308 ? clamped * 12.92 : 1.055 * clamped ** (1 / 2.4) - 0.055;
  return Math.round(s * 255);
}

function isDegenerateUV(uvAttr) {
  if (!uvAttr || uvAttr.count === 0) return true;
  const u0 = uvAttr.getX(0);
  const v0 = uvAttr.getY(0);
  for (let i = 1; i < uvAttr.count; i++) {
    if (Math.abs(uvAttr.getX(i) - u0) > 1e-4 || Math.abs(uvAttr.getY(i) - v0) > 1e-4) return false;
  }
  return true;
}

function isDegenerateUVArray(uvs) {
  if (!uvs || uvs.length < 2) return true;
  const u0 = uvs[0];
  const v0 = uvs[1];
  for (let i = 2; i < uvs.length; i += 2) {
    if (Math.abs(uvs[i] - u0) > 1e-4 || Math.abs(uvs[i + 1] - v0) > 1e-4) return false;
  }
  return true;
}

function computeBoxProjectionUVs(positions, normals) {
  const count = positions.length / 3;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < count; i++) {
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const span = Math.max(maxX - minX, maxY - minY, maxZ - minZ, 1e-5);
  const uvs = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) {
    const x = (positions[i * 3] - minX) / span;
    const y = (positions[i * 3 + 1] - minY) / span;
    const z = (positions[i * 3 + 2] - minZ) / span;
    const nx = normals ? Math.abs(normals[i * 3]) : 0;
    const ny = normals ? Math.abs(normals[i * 3 + 1]) : 0;
    const nz = normals ? Math.abs(normals[i * 3 + 2]) : 1;
    if (nx >= ny && nx >= nz) {
      uvs[i * 2] = z;
      uvs[i * 2 + 1] = y;
    } else if (ny >= nx && ny >= nz) {
      uvs[i * 2] = x;
      uvs[i * 2 + 1] = z;
    } else {
      uvs[i * 2] = x;
      uvs[i * 2 + 1] = y;
    }
  }
  return uvs;
}

function applyBoxUVsToGeometry(geometry) {
  const pos = geometry.attributes.position;
  if (!pos) return;
  if (!geometry.attributes.normal) geometry.computeVertexNormals();
  const nrm = geometry.attributes.normal;
  const uvs = computeBoxProjectionUVs(pos.array, nrm?.array);
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.attributes.uv.needsUpdate = true;
}

function makeCanvas(width, height, source = null) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (source) ctx.drawImage(source, 0, 0, width, height);
  return { canvas, ctx };
}

export class TextureStore {
  constructor({ onImageCommitted } = {}) {
    this.onImageCommitted = onImageCommitted;
    this.entries = new WeakMap();
    this.createdTextures = [];
  }

  reset() {
    for (const tex of this.createdTextures) tex.dispose();
    this.createdTextures = [];
    this.entries = new WeakMap();
  }

  getMaterialIndex(result, threeMat) {
    return result?.threeMaterials?.indexOf(threeMat) ?? -1;
  }

  getMaterialFromHit(hit) {
    const mat = hit?.object?.material;
    if (!mat) return null;
    const unwrap = (m) => m?.userData?._origMat || m;
    if (!Array.isArray(mat)) return unwrap(mat);
    const groups = hit.object.geometry?.groups || [];
    const idx = (hit.faceIndex ?? 0) * 3;
    for (const g of groups) {
      if (idx >= g.start && idx < g.start + g.count) return unwrap(mat[g.materialIndex ?? 0] || mat[0]);
    }
    return unwrap(mat[0]);
  }

  findImageForMaterial(result, threeMat) {
    const matIdx = this.getMaterialIndex(result, threeMat);
    if (matIdx < 0) return null;
    const matData = result.data.materials[matIdx];
    const slot = matData?.maps?.diffuse;
    if (slot == null) return null;
    const tex = result.data.textures[slot];
    if (!tex) return null;
    return result.images.find((im) => im.name === tex.name) || null;
  }

  ensureMeshUVs(result, hitObject) {
    const geo = hitObject?.geometry;
    let changed = false;
    if (geo && isDegenerateUV(geo.attributes.uv)) {
      applyBoxUVsToGeometry(geo);
      changed = true;
    }
    const meshId = hitObject?.userData?.meshId;
    if (!meshId || !result?.data?.meshes) return;
    const mesh = result.data.meshes.find((m) => m.id === meshId);
    if (mesh && isDegenerateUVArray(mesh.uvs)) {
      mesh.uvs = computeBoxProjectionUVs(mesh.positions, mesh.normals);
      changed = true;
      for (const src of mesh.sourceObjects || []) {
        if (src !== hitObject && isDegenerateUV(src.geometry?.attributes?.uv)) {
          applyBoxUVsToGeometry(src.geometry);
        }
      }
    }
    if (changed) {
      for (const im of result.images) {
        const entry = this.entries.get(im);
        if (entry) entry.islands = null;
      }
    }
  }

  async ensurePaintableMaterial(result, threeMat, hitObject) {
    this.ensureMeshUVs(result, hitObject);
    let image = this.findImageForMaterial(result, threeMat);
    let created = false;
    let entry;

    if (!image) {
      const matIdx = this.getMaterialIndex(result, threeMat);
      const size = 512;
      const { canvas, ctx } = makeCanvas(size, size);
      const c = threeMat?.color;
      const rgb = c ? [linearToSrgbByte(c.r), linearToSrgbByte(c.g), linearToSrgbByte(c.b)] : [204, 204, 204];
      ctx.fillStyle = `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
      ctx.fillRect(0, 0, size, size);

      const bytes = await encodeCanvas(canvas, 'image/png');
      const used = new Set(result.images.map((im) => im.name.toLowerCase()));
      let idx = result.images.length + 1;
      let name = `paint_tex_${idx}`;
      while (used.has(name.toLowerCase())) name = `paint_tex_${++idx}`;

      image = {
        name,
        file: `${name}.png`,
        bytes,
        mime: 'image/png',
        roles: ['baseColor'],
        width: size,
        height: size,
        edited: true,
        editVersion: 1,
      };
      result.images.push(image);
      result.data.textures.push({ name, file: `textures/${image.file}` });
      const texSlot = result.data.textures.length - 1;
      if (matIdx >= 0 && result.data.materials[matIdx]) {
        result.data.materials[matIdx].maps.diffuse = texSlot;
        result.data.materials[matIdx].color = [1, 1, 1];
      }
      threeMat?.color?.setRGB(1, 1, 1);
      result.stats.textures = result.images.length;
      created = true;
      entry = await this.ensureEditableCanvas(image, result, canvas);
    } else {
      entry = await this.ensureEditableCanvas(image, result);
    }

    return { image, entry, created };
  }

  async ensureEditableCanvas(image, result, initialCanvas = null) {
    if (this.entries.has(image)) return this.entries.get(image);

    let width;
    let height;
    let source;

    if (initialCanvas) {
      width = initialCanvas.width;
      height = initialCanvas.height;
      source = initialCanvas;
    } else {
      const bitmap = await decodeImage(image.bytes, image.mime);
      width = bitmap.width;
      height = bitmap.height;
      if (image.generated && Math.max(width, height) <= 64) {
        width = 512;
        height = 512;
      }
      source = bitmap;
    }

    const { canvas, ctx } = makeCanvas(width, height, source);
    const { canvas: originalCanvas } = makeCanvas(width, height, source);
    if (!initialCanvas) source.close?.();

    const bindings = [];
    let templateTex = null;
    const texIndices = new Set();
    result.data.textures.forEach((t, i) => {
      if (t.name === image.name) texIndices.add(i);
    });

    result.data.materials.forEach((matData, matIdx) => {
      const threeMat = result.threeMaterials[matIdx];
      if (!threeMat) return;
      for (const [role, prop] of Object.entries(ROLE_TO_THREE_PROP)) {
        const slot = matData.maps?.[role];
        if (slot != null && texIndices.has(slot)) {
          if (!templateTex && threeMat[prop]?.isTexture) templateTex = threeMat[prop];
          bindings.push({ threeMat, prop, role });
        }
      }
    });

    const flipY = templateTex ? templateTex.flipY : !result.data.meshes[0]?.flipV;
    const texture = new THREE.CanvasTexture(canvas);
    texture.flipY = flipY;
    texture.wrapS = templateTex?.wrapS ?? THREE.RepeatWrapping;
    texture.wrapT = templateTex?.wrapT ?? THREE.RepeatWrapping;
    if (templateTex) {
      texture.repeat.copy(templateTex.repeat);
      texture.offset.copy(templateTex.offset);
      texture.rotation = templateTex.rotation;
    }
    const isColor = image.roles.includes('baseColor') || image.roles.includes('emissive') ||
      bindings.some((b) => b.role === 'diffuse' || b.role === 'emissive');
    texture.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    texture.name = image.name;
    texture.needsUpdate = true;
    this.createdTextures.push(texture);

    for (const { threeMat, prop } of bindings) {
      threeMat[prop] = texture;
      threeMat.needsUpdate = true;
    }

    const entry = {
      canvas,
      ctx,
      originalCanvas,
      texture,
      flipY,
      islands: null,
      undoStack: [],
    };
    this.entries.set(image, entry);
    return entry;
  }

  getIslands(image, result) {
    const entry = this.entries.get(image);
    if (!entry) return [];
    if (!entry.islands) entry.islands = extractUVIslands(result, image);
    return entry.islands;
  }

  uvToCanvas(uv, width, height, flipY) {
    const u = ((uv.x % 1) + 1) % 1;
    const v = ((uv.y % 1) + 1) % 1;
    return {
      x: Math.max(0, Math.min(width - 1, Math.floor(u * width))),
      y: Math.max(0, Math.min(height - 1, Math.floor((flipY ? 1 - v : v) * height))),
    };
  }

  async fillRegion(image, uv, island, hexColor, tolerance = 48) {
    const entry = this.entries.get(image);
    if (!entry || !uv) return false;
    const { width: w, height: h } = entry.canvas;
    const { x: sx, y: sy } = this.uvToCanvas(uv, w, h, entry.flipY);

    let maskData = null;
    if (island) {
      const mask = getIslandMask(island, w, h, entry.flipY, 2);
      if (mask) maskData = mask.getContext('2d').getImageData(0, 0, w, h).data;
    }

    const img = entry.ctx.getImageData(0, 0, w, h);
    const data = img.data;
    const startPos = sy * w + sx;
    if (maskData && maskData[startPos * 4 + 3] === 0) maskData = null;

    const startIdx = startPos * 4;
    const sr = data[startIdx], sg = data[startIdx + 1], sb = data[startIdx + 2], sa = data[startIdx + 3];
    const clean = String(hexColor || '#ffffff').replace('#', '');
    const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
    const num = parseInt(full, 16) || 0;
    const fr = (num >> 16) & 255, fg = (num >> 8) & 255, fb = num & 255;

    const tolSq = tolerance * tolerance * 3;
    if ((sr - fr) ** 2 + (sg - fg) ** 2 + (sb - fb) ** 2 <= 4) return false;

    const visited = new Uint8Array(w * h);
    const stack = [sx, sy];
    const match = (pos) => {
      if (maskData && maskData[pos * 4 + 3] === 0) return false;
      const i = pos * 4;
      const dr = data[i] - sr, dg = data[i + 1] - sg, db = data[i + 2] - sb;
      return dr * dr + dg * dg + db * db <= tolSq && Math.abs(data[i + 3] - sa) <= 64;
    };

    while (stack.length) {
      const y = stack.pop();
      const x = stack.pop();
      let lx = x;
      while (lx >= 0 && !visited[y * w + lx] && match(y * w + lx)) lx--;
      lx++;
      let rx = x;
      while (rx < w && !visited[y * w + rx] && match(y * w + rx)) rx++;
      rx--;

      let spanUp = false;
      let spanDown = false;
      for (let cx = lx; cx <= rx; cx++) {
        const pos = y * w + cx;
        visited[pos] = 1;
        const i = pos * 4;
        data[i] = fr;
        data[i + 1] = fg;
        data[i + 2] = fb;

        if (y > 0) {
          const up = (y - 1) * w + cx;
          const ok = !visited[up] && match(up);
          if (!spanUp && ok) { stack.push(cx, y - 1); spanUp = true; }
          else if (spanUp && !ok) spanUp = false;
        }
        if (y < h - 1) {
          const dn = (y + 1) * w + cx;
          const ok = !visited[dn] && match(dn);
          if (!spanDown && ok) { stack.push(cx, y + 1); spanDown = true; }
          else if (spanDown && !ok) spanDown = false;
        }
      }
    }

    entry.ctx.putImageData(img, 0, 0);
    await this.commitImage(image);
    return true;
  }

  async fillPart(image, island, color) {
    const entry = this.entries.get(image);
    if (!entry || !island) return false;
    const { width, height } = entry.canvas;
    const mask = getIslandMask(island, width, height, entry.flipY, 2);
    if (!mask) return false;

    const { canvas: temp, ctx: tctx } = makeCanvas(width, height);
    tctx.fillStyle = color;
    tctx.fillRect(0, 0, width, height);
    tctx.globalCompositeOperation = 'destination-in';
    tctx.drawImage(mask, 0, 0);

    entry.ctx.drawImage(temp, 0, 0);
    await this.commitImage(image);
    return true;
  }

  async fillSolid(image, color) {
    const entry = this.entries.get(image);
    if (!entry) return false;
    entry.ctx.fillStyle = color;
    entry.ctx.fillRect(0, 0, entry.canvas.width, entry.canvas.height);
    await this.commitImage(image);
    return true;
  }

  pushUndo(image) {
    const entry = this.entries.get(image);
    if (!entry) return;
    entry.undoStack.push(entry.ctx.getImageData(0, 0, entry.canvas.width, entry.canvas.height));
    if (entry.undoStack.length > MAX_UNDO) entry.undoStack.shift();
  }

  canUndo(image) {
    return (this.entries.get(image)?.undoStack.length || 0) > 0;
  }

  async undo(image) {
    const entry = this.entries.get(image);
    if (!entry || !entry.undoStack.length) return false;
    entry.ctx.putImageData(entry.undoStack.pop(), 0, 0);
    await this.commitImage(image);
    return true;
  }

  async resetOriginal(image) {
    const entry = this.entries.get(image);
    if (!entry) return;
    this.pushUndo(image);
    entry.ctx.clearRect(0, 0, entry.canvas.width, entry.canvas.height);
    entry.ctx.drawImage(entry.originalCanvas, 0, 0);
    await this.commitImage(image);
  }

  async commitImage(image) {
    const entry = this.entries.get(image);
    if (!entry) return;
    entry.texture.needsUpdate = true;
    image.bytes = await encodeCanvas(entry.canvas, 'image/png');
    image.mime = 'image/png';
    image.width = entry.canvas.width;
    image.height = entry.canvas.height;
    image.edited = true;
    image.editVersion = (image.editVersion || 0) + 1;
    await this.onImageCommitted?.(image);
  }
}
