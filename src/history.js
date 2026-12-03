// Models kept in this browser. "items" is light and is listed often; "data" has the recipe, the references and the file

const DB_NAME = 'atr-models';
const STORES = ['items', 'data'];

let database = null;

function connect() {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      for (const name of STORES) request.result.createObjectStore(name, { keyPath: 'id' });
    };
    request.onsuccess = () => {
      // Another tab with a newer version of the page must be able to continue
      request.result.onversionchange = () => {
        request.result.close();
        database = null;
      };
      resolve(request.result);
    };
    request.onerror = () => {
      database = null;
      reject(request.error);
    };
  });
  return database;
}

async function withStores(mode, task) {
  const db = await connect();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORES, mode);
    const request = task(...STORES.map((name) => transaction.objectStore(name)));
    transaction.oncomplete = () => resolve(request?.result);
    transaction.onerror = transaction.onabort = () => reject(transaction.error || new Error('The browser could not save the model'));
  });
}

// Recognizes a file that was already saved
export function contentHash(text) {
  let a = 2166136261;
  let b = 5381;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 16777619);
    b = (Math.imul(b, 33) + code) | 0;
  }
  return `${text.length}-${(a >>> 0).toString(36)}-${(b >>> 0).toString(36)}`;
}

export async function listModels() {
  const items = await withStores('readonly', (store) => store.getAll());
  return items.sort((a, b) => b.updated - a.updated);
}

export async function getModel(id) {
  const [item, data] = await Promise.all([
    withStores('readonly', (items) => items.get(id)),
    withStores('readonly', (_, store) => store.get(id)),
  ]);
  return item && data ? { item, data } : null;
}

export async function findModel(hash) {
  const found = (await listModels()).find((item) => item.hash === hash);
  return found ? getModel(found.id) : null;
}

// item: { name, kind, count, animations, particles, moving, pack, opened, hash, thumb }
// data: { spec, photos, options } and the file: "json" for Blockbench models, "glb" for the others
export async function saveModel(item, data, id = crypto.randomUUID()) {
  await withStores('readwrite', (items, store) => {
    items.put({ ...item, id, updated: Date.now() });
    store.put({ ...data, id });
  });
  // Asks the browser not to delete them when the disk is almost full
  navigator.storage?.persist?.().catch(() => {});
  return id;
}

// Keeps its id and date, so the same copy can be opened twice without repeating models
export const restoreModel = (item, data) => withStores('readwrite', (items, store) => {
  items.put(item);
  store.put({ ...data, id: item.id });
});

export const deleteModel = (id) => withStores('readwrite', (items, store) => {
  items.delete(id);
  store.delete(id);
});

export async function renameModel(id, name) {
  const saved = await getModel(id);
  if (!saved) return;
  const { item, data } = saved;
  await withStores('readwrite', (items, store) => {
    items.put({ ...item, name });
    if (data.spec) store.put({ ...data, spec: { ...data.spec, name } });
  });
}
