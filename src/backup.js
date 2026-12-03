// A copy of "My models" in a ZIP, to take them to another browser or computer

import JSZip from 'jszip';
import { contentHash, getModel, listModels, restoreModel } from './history.js';

const KINDS = ['item', 'block', 'entity', 'mesh'];
const MARK = 'atr-models.json';

export async function writeBackup(items) {
  const zip = new JSZip();
  const list = [];
  for (const { id } of items) {
    const saved = await getModel(id);
    if (!saved) continue;
    const { glb, ...data } = saved.data;
    const folder = String(list.length + 1);
    if (glb) zip.file(`${folder}/model.glb`, glb);
    zip.file(`${folder}/data.json`, JSON.stringify(data));
    list.push({ folder, item: saved.item });
  }
  zip.file(MARK, JSON.stringify({ version: 1, models: list }));
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
}

function cleanItem(item) {
  if (typeof item?.id !== 'string' || !item.id || !KINDS.includes(item.kind)) return null;
  return {
    id: item.id,
    name: String(item.name || 'model').slice(0, 60),
    kind: item.kind,
    count: Number(item.count) || 0,
    animations: Number(item.animations) || 0,
    particles: Number(item.particles) || 0,
    moving: Boolean(item.moving),
    pack: Boolean(item.pack),
    opened: Boolean(item.opened),
    hash: String(item.hash || ''),
    thumb: /^data:image\/(png|webp|jpeg);base64,/.test(item.thumb) ? item.thumb : '',
    updated: Number(item.updated) || Date.now(),
  };
}

// Resolves to how many models were added. The ones that are already here, or newer, stay as they are
export async function readBackup(file) {
  let zip;
  let models;
  try {
    zip = await JSZip.loadAsync(file);
    ({ models } = JSON.parse(await zip.file(MARK).async('string')));
    if (!Array.isArray(models)) throw new Error('models');
  } catch {
    throw Object.assign(new Error('Not a copy of My models'), { key: 'error.backup' });
  }
  const current = new Map((await listModels()).map((item) => [item.id, item]));
  let count = 0;
  for (const { folder, item: raw } of models) {
    const item = cleanItem(raw);
    const source = zip.file(`${folder}/data.json`);
    if (!item || !source || current.get(item.id)?.updated >= item.updated) continue;
    const data = JSON.parse(await source.async('string'));
    const glb = await zip.file(`${folder}/model.glb`)?.async('blob');
    if (!glb && typeof data.json !== 'string') continue;
    if (data.json) item.hash = contentHash(data.json);
    await restoreModel(item, { ...data, ...(glb ? { glb } : {}) });
    count++;
  }
  return count;
}
