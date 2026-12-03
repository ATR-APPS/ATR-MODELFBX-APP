import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

// Every shape returns { pos, uv, idx } with outward faces and UVs inside 0..1 (v grows upwards).
// sides(radius) gives the segments of a full circle for the current triangle budget.

const V = (p) => new THREE.Vector3(p[0], p[1], p[2]);
const clamp = (x, min, max) => Math.min(max, Math.max(min, x));
const num = (value, fallback) => (Number.isFinite(value) ? value : fallback);
const size3 = (value, fallback) => (Array.isArray(value) ? value : new Array(3).fill(num(value, fallback)));

function points(list, dimension, min, name) {
  if (!Array.isArray(list) || list.length < min || list.length > 2000
    || !list.every((p) => Array.isArray(p) && p.length >= dimension && p.slice(0, dimension).every(Number.isFinite))) {
    throw new Error(`"${name}" needs at least ${min} points of ${dimension} numbers`);
  }
  return list;
}

function positive(value, name) {
  if (!(value > 0)) throw new Error(`"${name}" must be greater than 0`);
  return value;
}

function orient(shape) {
  const { pos, idx } = shape;
  const c = [0, 0, 0];
  for (let i = 0; i < pos.length; i++) c[i % 3] += pos[i] / (pos.length / 3);
  let volume = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const [a, b, d] = [0, 1, 2].map((k) => [0, 1, 2].map((axis) => pos[idx[i + k] * 3 + axis] - c[axis]));
    volume += a[0] * (b[1] * d[2] - b[2] * d[1]) - a[1] * (b[0] * d[2] - b[2] * d[0]) + a[2] * (b[0] * d[1] - b[1] * d[0]);
  }
  if (volume < 0) for (let i = 0; i < idx.length; i += 3) [idx[i + 1], idx[i + 2]] = [idx[i + 2], idx[i + 1]];
}

// Triangles collapsed at poles and tips would count against the budget without being visible
function dropCollapsed(shape) {
  const { pos, idx } = shape;
  const same = (a, b) => [0, 1, 2].every((axis) => Math.abs(pos[a * 3 + axis] - pos[b * 3 + axis]) < 1e-7);
  const kept = [];
  for (let i = 0; i < idx.length; i += 3) {
    const [a, b, c] = [idx[i], idx[i + 1], idx[i + 2]];
    if (!same(a, b) && !same(b, c) && !same(a, c)) kept.push(a, b, c);
  }
  shape.idx = kept;
}

function fromGeometry(geometry) {
  const { position, uv } = geometry.attributes;
  return {
    pos: Array.from(position.array),
    uv: Array.from(uv.array),
    idx: geometry.index ? Array.from(geometry.index.array) : Array.from({ length: position.count }, (_, i) => i),
  };
}

// Rows of points with the same length joined by quads
function grid(rows, rowV) {
  const shape = { pos: [], uv: [], idx: [] };
  const width = rows[0].length;
  rows.forEach((row, j) => row.forEach((p, i) => {
    shape.pos.push(p[0], p[1], p[2]);
    shape.uv.push(i / (width - 1), rowV[j]);
  }));
  for (let j = 0; j < rows.length - 1; j++) {
    for (let i = 0; i < width - 1; i++) {
      const a = j * width + i;
      shape.idx.push(a, a + 1, a + width + 1, a, a + width + 1, a + width);
    }
  }
  return shape;
}

// Profile of [radius, y, v] around the Y axis. u = 0.5 faces +Z, so the seam stays at the back.
function revolve(profile, sides, arc = 360) {
  const full = !(arc > 0 && arc < 359.9);
  const turn = full ? 360 : arc;
  const n = Math.max(full ? 3 : 2, Math.ceil((sides * turn) / 360));
  const rows = profile.map(([r, y]) => Array.from({ length: n + 1 }, (_, i) => {
    const a = THREE.MathUtils.degToRad((i / n - 0.5) * turn);
    return [r * Math.sin(a), y, r * Math.cos(a)];
  }));
  const shape = grid(rows, profile.map((p) => p[2]));
  if (full) return shape;

  // Close both cuts of a partial turn
  const contour = profile.map(([r, y]) => new THREE.Vector2(r, y));
  if (contour[0].distanceTo(contour.at(-1)) < 1e-6) contour.pop();
  const contourCcw = THREE.ShapeUtils.area(contour) > 0;
  const faces = THREE.ShapeUtils.triangulateShape(contour, []);
  for (const column of [0, n]) {
    const base = shape.pos.length / 3;
    contour.forEach((_, j) => {
      shape.pos.push(...rows[j][column]);
      shape.uv.push(0.5, profile[j][2]);
    });
    for (const [a, b, c] of faces) {
      const ccw = THREE.ShapeUtils.area([contour[a], contour[b], contour[c]]) > 0;
      const keep = ccw === (contourCcw === (column === 0));
      shape.idx.push(base + a, base + (keep ? b : c), base + (keep ? c : b));
    }
  }
  return shape;
}

function withLength(profile) {
  let total = 0;
  const lengths = profile.map((p, i) => {
    if (i) total += Math.hypot(p[0] - profile[i - 1][0], p[1] - profile[i - 1][1]);
    return total;
  });
  return profile.map((p, i) => [p[0], p[1], lengths[i] / (total || 1)]);
}

function spline2(list, closed, steps) {
  const curve = new THREE.CatmullRomCurve3(list.map((p) => new THREE.Vector3(p[0], p[1], 0)), closed, 'centripetal');
  const result = curve.getPoints(steps).map((p) => [p.x, p.y]);
  if (closed) result.pop();
  return result;
}

const curveSteps = (count, sides) => Math.round(count * clamp(sides / 10, 1, 12));

function outlineOf(list, curved, sides) {
  const outline = points(list, 2, 3, 'outline');
  return (curved ? spline2(outline, true, curveSteps(outline.length, sides)) : outline).map((p) => new THREE.Vector2(p[0], p[1]));
}

const builders = {
  sphere(part, sides) {
    const scale = size3(part.size, 1).map((v) => positive(v, 'size') / 2);
    const [from, to] = Array.isArray(part.cut) ? part.cut.map((v) => clamp(v, 0, 1)) : [0, 1];
    if (!(to > from)) throw new Error('"cut" must be [from, to]');
    const n = sides(Math.max(...scale));
    const start = Math.acos(1 - 2 * from);
    const end = Math.acos(1 - 2 * to);
    const rings = Math.max(2, Math.round((n * 0.55 * (end - start)) / Math.PI));
    const profile = Array.from({ length: rings + 1 }, (_, i) => {
      const a = start + ((end - start) * i) / rings;
      return [Math.sin(a), -Math.cos(a), i / rings];
    });
    if (from > 0) profile.unshift([0, profile[0][1], 0]);
    else profile[0][0] = 0;
    if (to < 1) profile.push([0, profile.at(-1)[1], 1]);
    else profile.at(-1)[0] = 0;
    const shape = revolve(profile, n);
    for (let i = 0; i < shape.pos.length; i++) shape.pos[i] *= scale[i % 3];
    return shape;
  },

  box(part, sides) {
    const [x, y, z] = size3(part.size, 1).map((v) => positive(v, 'size'));
    const bevel = clamp(num(part.bevel, 0), 0, Math.min(x, y, z) * 0.49);
    const shape = fromGeometry(bevel > 0
      ? new RoundedBoxGeometry(x, y, z, clamp(Math.round(sides(bevel) / 8), 1, 8), bevel)
      : new THREE.BoxGeometry(x, y, z));
    if (Array.isArray(part.taper)) {
      for (let i = 0; i < shape.pos.length; i += 3) {
        const k = shape.pos[i + 1] / y + 0.5;
        shape.pos[i] *= 1 + (num(part.taper[0], 1) - 1) * k;
        shape.pos[i + 2] *= 1 + (num(part.taper[1], 1) - 1) * k;
      }
    }
    return shape;
  },

  cylinder(part, sides) {
    const h = positive(part.height, 'height') / 2;
    const bottom = Math.max(0, num(part.radiusBottom, num(part.radius, 0)));
    const top = Math.max(0, num(part.radiusTop, num(part.radius, 0)));
    const widest = positive(Math.max(bottom, top), 'radius');
    const bevel = clamp(num(part.bevel, 0), 0, Math.min(h, bottom || h, top || h) * 0.95);
    const steps = bevel > 0 ? clamp(Math.round(sides(bevel) / 4), 1, 6) : 0;
    const profile = [[0, -h, 0]];
    const rim = (radius, y, from, v) => {
      if (!steps || !radius) {
        profile.push([radius, y, v]);
        return;
      }
      for (let i = 0; i <= steps; i++) {
        const a = from + (Math.PI / 2) * (i / steps);
        profile.push([radius - bevel + bevel * Math.cos(a), y - Math.sign(y) * bevel + bevel * Math.sin(a), v]);
      }
    };
    rim(bottom, -h, -Math.PI / 2, 0);
    rim(top, h, 0, 1);
    profile.push([0, h, 1]);
    return revolve(profile, sides(widest), part.arc);
  },

  lathe(part, sides) {
    let profile = points(part.profile, 2, 2, 'profile').map(([r, y]) => [Math.max(0, r), y]);
    const n = sides(positive(Math.max(...profile.map((p) => p[0])), 'profile radius'));
    const first = profile[0];
    const last = profile.at(-1);
    const loop = profile.length > 3 && Math.hypot(first[0] - last[0], first[1] - last[1]) < 1e-6;
    if (part.curved && profile.length > 2) {
      const curve = spline2(loop ? profile.slice(0, -1) : profile, loop, curveSteps(profile.length, n));
      profile = (loop ? [...curve, curve[0]] : curve).map(([r, y]) => [Math.max(0, r), y]);
    }
    if (!loop) {
      if (profile[0][0] > 0) profile.unshift([0, profile[0][1]]);
      if (profile.at(-1)[0] > 0) profile.push([0, profile.at(-1)[1]]);
    }
    return revolve(withLength(profile), n, part.arc);
  },

  torus(part, sides) {
    const radius = positive(part.radius, 'radius');
    const tube = positive(part.tube, 'tube');
    const n = sides(tube);
    const profile = Array.from({ length: n + 1 }, (_, i) => {
      const a = ((i % n) / n) * Math.PI * 2;
      return [Math.max(0, radius + tube * Math.cos(a)), tube * Math.sin(a), i / n];
    });
    return revolve(profile, sides(radius + tube), part.arc);
  },

  extrude(part, sides) {
    const depth = positive(part.depth, 'depth');
    const outline = outlineOf(part.outline, part.curved, sides(0.5));
    const box = new THREE.Box2().setFromPoints(outline);
    const size = box.getSize(new THREE.Vector2());
    const bevel = clamp(num(part.bevel, 0), 0, Math.min(depth * 0.49, size.x * 0.3, size.y * 0.3));
    const face = new THREE.Shape(outline);
    for (const hole of part.holes || []) face.holes.push(new THREE.Path(outlineOf(hole, part.curvedHoles ?? part.curved, sides(0.2))));
    const geometry = new THREE.ExtrudeGeometry(face, {
      depth: depth - bevel * 2,
      steps: 1,
      curveSegments: 1,
      bevelEnabled: bevel > 0,
      bevelSize: bevel,
      bevelThickness: bevel,
      bevelOffset: -bevel,
      bevelSegments: clamp(Math.round(sides(bevel) / 8), 1, 5),
    });
    geometry.translate(0, 0, bevel - depth / 2);
    const shape = fromGeometry(geometry);
    for (let i = 0; i < shape.pos.length / 3; i++) {
      shape.uv[i * 2] = clamp((shape.pos[i * 3] - box.min.x) / (size.x || 1), 0, 1);
      shape.uv[i * 2 + 1] = clamp((shape.pos[i * 3 + 1] - box.min.y) / (size.y || 1), 0, 1);
    }
    return shape;
  },

  // A round tube, or a flat ribbon when "width" is given
  tube(part, sides) {
    const path = points(part.path, 3, 2, 'path').map(V);
    const closed = Boolean(part.closed) && path.length > 2;
    const ribbon = part.width !== undefined;
    const main = ribbon ? part.width : part.radius ?? 0.1;
    const widest = positive(Math.max(...[main].flat()), ribbon ? 'width' : 'radius');
    const along = (value, t) => {
      if (!Array.isArray(value)) return value;
      if (value.length < 2) return value[0];
      const x = t * (value.length - 1);
      const i = Math.min(value.length - 2, Math.floor(x));
      return value[i] + (value[i + 1] - value[i]) * (x - i);
    };

    const n = ribbon ? 4 : sides(widest);
    const spans = closed ? path.length : path.length - 1;
    const curve = part.curved !== false && path.length > 2 ? new THREE.CatmullRomCurve3(path, closed, 'centripetal') : null;
    const steps = curve ? Math.round(spans * clamp(sides(widest * 2) / 6, 1, 14)) : spans;
    const centers = Array.from({ length: steps + 1 }, (_, i) => (curve ? curve.getPoint(i / steps) : path[i % path.length].clone()));

    const facing = Array.isArray(part.facing) ? V(part.facing) : null;
    const across = (direction, tangent) => direction.clone().addScaledVector(tangent, -direction.dot(tangent));
    const frames = [];
    centers.forEach((center, i) => {
      const before = centers[i ? i - 1 : closed ? steps - 1 : 0];
      const after = centers[i < steps ? i + 1 : closed ? 1 : steps];
      const tangent = after.clone().sub(before).normalize();
      const previous = frames.at(-1);
      if (!tangent.lengthSq()) tangent.copy(previous?.tangent || new THREE.Vector3(0, 1, 0));
      const options = [facing, previous?.normal, new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 1, 0)];
      const normal = options.filter(Boolean).map((option) => across(option, tangent)).find((v) => v.lengthSq() > 0.01).normalize();
      frames.push({ center, tangent, normal, side: new THREE.Vector3().crossVectors(normal, tangent).normalize() });
    });

    const rows = [];
    const rowV = [];
    const ring = ({ center, normal, side }, t, scale = 1, shift = null) => {
      const value = along(main, t) * scale;
      const thickness = ribbon ? (along(part.thickness, t) ?? along(main, t) * 0.15) * scale : 0;
      rows.push(Array.from({ length: n + 1 }, (_, i) => {
        const p = center.clone();
        if (shift) p.add(shift);
        if (ribbon) {
          const [x, y] = [[-1, -1], [1, -1], [1, 1], [-1, 1]][i % 4];
          p.addScaledVector(side, (x * value) / 2).addScaledVector(normal, (y * thickness) / 2);
        } else {
          const a = ((i % n) / n) * Math.PI * 2;
          p.addScaledVector(side, Math.sin(a) * value).addScaledVector(normal, -Math.cos(a) * value);
        }
        return p.toArray();
      }));
      rowV.push(t);
    };
    const cap = (frame, t, sign) => {
      const rings = [];
      if (part.roundEnds && !ribbon) {
        const count = clamp(Math.round(n / 4), 1, 6);
        for (let i = 1; i <= count; i++) {
          const a = (i / count) * (Math.PI / 2);
          rings.push([i === count ? 0 : Math.cos(a), frame.tangent.clone().multiplyScalar(sign * Math.sin(a) * along(main, t))]);
        }
      } else rings.push([0, null]);
      if (sign < 0) rings.reverse();
      for (const [scale, shift] of rings) ring(frame, t, scale, shift);
    };
    if (!closed) cap(frames[0], 0, -1);
    frames.forEach((frame, i) => ring(frame, i / steps));
    if (!closed) cap(frames[steps], 1, 1);
    return grid(rows, rowV);
  },

  mesh(part) {
    const vertices = points(part.vertices, 3, 3, 'vertices');
    if (!Array.isArray(part.faces) || !part.faces.length || part.faces.length > 5000) throw new Error('"faces" is not valid');
    const box = new THREE.Box3().setFromPoints(vertices.map(V));
    const size = box.getSize(new THREE.Vector3());
    const shape = { pos: [], uv: [], idx: [] };
    for (const face of part.faces) {
      if (!Array.isArray(face) || face.length < 3 || !face.every((i) => Number.isInteger(i) && vertices[i])) {
        throw new Error('"faces" must be lists of valid vertex indices');
      }
      const corners = face.map((i) => V(vertices[i]));
      const normal = new THREE.Vector3();
      corners.forEach((p, i) => normal.add(p.clone().cross(corners[(i + 1) % corners.length])));
      const n = normal.toArray().map(Math.abs);
      const [a, b] = [['z', 'y'], ['x', 'z'], ['x', 'y']][n.indexOf(Math.max(...n))];
      const base = shape.pos.length / 3;
      for (const p of corners) {
        shape.pos.push(p.x, p.y, p.z);
        shape.uv.push((p[a] - box.min[a]) / (size[a] || 1), (p[b] - box.min[b]) / (size[b] || 1));
      }
      for (let i = 1; i < corners.length - 1; i++) shape.idx.push(base, base + i, base + i + 1);
    }
    return shape;
  },
};

export function buildShape(part, sides) {
  if (!Object.hasOwn(builders, part.shape)) throw new Error(`unknown shape "${part.shape}"`);
  const shape = builders[part.shape](part, sides);
  if (!shape.pos.every(Number.isFinite)) throw new Error('invalid numbers');
  dropCollapsed(shape);
  orient(shape);
  return shape;
}
