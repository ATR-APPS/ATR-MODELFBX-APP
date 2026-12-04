import { LocalizedError } from '../i18n.js';

// Models exported by OpenIV as text: the .mesh files have the points, and the .odr says which ones they are

const baseName = (path) => path.split(/[\\/]/).pop().toLowerCase();

// Files of the most detailed version, such as "calvo\\calvo.mesh"
export function listMeshes(odr) {
  const levels = odr.slice(Math.max(0, odr.search(/\bLodGroup\b/)));
  const high = levels.match(/\bHigh\b[^{}]*\{([^}]*)\}/)?.[1] || levels;
  return [...high.matchAll(/^\s*(\S.*?\.mesh)\b/gim)].map((match) => match[1]);
}

// files: an .odr with its .mesh files, or only a .mesh. A folder can have several models: the first whole ped is used.
// Returns { body }, or { odr, folder } if the .odr came without its folder, which the browser cannot open alone
export async function readPed(files) {
  const meshes = files.filter((file) => /\.mesh$/i.test(file.name));
  const odrs = files.filter((file) => /\.odr$/i.test(file.name));
  let missing = null;
  let problem = null;
  const models = [];
  for (const odr of odrs) {
    const paths = listMeshes(await odr.text());
    const found = paths.map((path) => meshes.find((file) => baseName(file.name) === baseName(path)));
    if (paths.length && found.every(Boolean)) models.push(found);
    else if (paths.length) missing ??= { odr, folder: paths[0].split(/[\\/]/).slice(-2, -1)[0] || paths[0] };
  }
  if (!odrs.length) models.push(...meshes.map((file) => [file]));
  for (const model of models) {
    try {
      return { body: readMesh((await Promise.all(model.map((file) => file.text()))).join('\n')) };
    } catch (error) {
      problem ??= error;
    }
  }
  if (problem) throw problem;
  if (missing) return missing;
  throw new LocalizedError('gta.error.mesh');
}

function readMesh(text) {
  const position = [];
  const normal = [];
  const index = [];
  let mode = null;
  let base = 0;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (/^Indices\b/.test(line)) {
      mode = 'indices';
      base = position.length / 3;
    } else if (/^Vertices\b/.test(line)) mode = 'vertices';
    else if (line === '}') mode = null;
    else if (mode && line && line !== '{') {
      if (mode === 'indices') for (const value of line.split(/\s+/)) index.push(Number(value) + base);
      else {
        // Skinned: place / weights / bones / normal... The others: place / normal...
        const parts = line.split('/').map((part) => part.trim().split(/\s+/).map(Number));
        position.push(...parts[0].slice(0, 3));
        normal.push(...(parts.length > 4 && parts[1].length === 4 && parts[3].length === 3 ? parts[3] : parts[1]).slice(0, 3));
      }
    }
  }
  if (!index.length || position.length !== normal.length || ![...position, ...normal].every(Number.isFinite)) throw new LocalizedError('gta.error.mesh');
  const size = [0, 1, 2].map((k) => {
    let [low, high] = [Infinity, -Infinity];
    for (let i = k; i < position.length; i += 3) {
      low = Math.min(low, position[i]);
      high = Math.max(high, position[i]);
    }
    return high - low;
  });
  // A whole person with the arms a little open, not a piece of clothes or a prop
  if (size[2] < 1.5 || size[2] > 2.2 || size[0] < 0.9 || size[0] > 1.5) throw new LocalizedError('gta.error.ped');
  return { position: new Float32Array(position), normal: new Float32Array(normal), index: new Uint32Array(index) };
}

// The figure stays in this browser, it is never sent
const DB = 'atr-gta';
const withStore = (mode, task) => new Promise((resolve, reject) => {
  const open = indexedDB.open(DB, 1);
  open.onupgradeneeded = () => open.result.createObjectStore('ped');
  open.onerror = () => reject(open.error);
  open.onsuccess = () => {
    const transaction = open.result.transaction('ped', mode);
    const request = task(transaction.objectStore('ped'));
    transaction.oncomplete = () => { open.result.close(); resolve(request.result); };
    transaction.onerror = transaction.onabort = () => { open.result.close(); reject(transaction.error); };
  };
});
export const loadPed = () => withStore('readonly', (store) => store.get('body'));
export const savePed = (body) => withStore('readwrite', (store) => (body ? store.put(body, 'body') : store.delete('body')));
