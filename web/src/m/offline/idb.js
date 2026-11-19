// 手机本地存储（IndexedDB）：离线资料包、待上传的巡检、照片。
// localStorage 只有 5MB 左右，也存不了照片，所以这些放 IndexedDB；草稿还在 localStorage（见 draft.js）。
const NAME = 'mir-offline';
const VERSION = 1;

let opening = null;
function open() {
  if (!opening) {
    opening = new Promise((resolve, reject) => {
      const req = indexedDB.open(NAME, VERSION);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv');
        if (!d.objectStoreNames.contains('photos')) d.createObjectStore('photos');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        opening = null;
        reject(req.error);
      };
    });
  }
  return opening;
}

async function run(store, mode, fn) {
  const d = await open();
  return new Promise((resolve, reject) => {
    const tx = d.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

const storeOf = (name) => ({
  get: (key) => run(name, 'readonly', (s) => s.get(key)),
  set: (key, value) => run(name, 'readwrite', (s) => s.put(value, key)),
  del: (key) => run(name, 'readwrite', (s) => s.delete(key)),
});

/** 键值：bundle_<用户>、queue_<用户>、local_<用户> */
export const kv = storeOf('kv');
/** 照片：localId → { blob, takenAt, materialId, userId } */
export const photoStore = storeOf('photos');
