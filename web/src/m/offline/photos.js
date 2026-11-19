// 现场照片先存在手机上：拍完压到长边 1600（每张约 300 KB），有网时随巡检一起上传，传完删掉本地副本。
// 照片对象有两种：本地的 { localId, takenAt }；服务器上的 { id, thumb, url }（撤回后修改重交时带出来的旧照片）。
import { reactive } from 'vue';
import { session } from '@/api';
import { photoStore } from './idb.js';

const urls = reactive({}); // localId → 本地预览地址（object URL）

async function decode(file) {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    // 老浏览器：用 <img> 解码（现代浏览器 <img> 会按 EXIF 方向摆正）
    const url = URL.createObjectURL(file);
    try {
      return await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('无法识别的图片'));
        img.src = url;
      });
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }
}

/** 压到长边 1600 的 JPEG；解码失败就原样存 */
async function compress(file) {
  let src;
  try {
    src = await decode(file);
  } catch {
    return file;
  }
  const k = Math.min(1, 1600 / Math.max(src.width, src.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(src.width * k);
  canvas.height = Math.round(src.height * k);
  canvas.getContext('2d').drawImage(src, 0, 0, canvas.width, canvas.height);
  src.close?.();
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b || file), 'image/jpeg', 0.85));
}

/** 拍到一张照片：压缩、存到手机上，返回本地照片对象 */
export async function savePhoto(file, materialId) {
  const blob = await compress(file);
  const localId = `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const takenAt = Date.now();
  await photoStore.set(localId, { blob, takenAt, materialId, userId: session.user?.id || 0 });
  urls[localId] = URL.createObjectURL(blob);
  return { localId, takenAt };
}

/** 缩略图地址：服务器照片用 thumb，本地照片用预览地址（第一次用时从手机里读出来） */
export function photoSrc(p) {
  if (!p) return '';
  if (!p.localId) return p.thumb || '';
  if (!(p.localId in urls)) {
    urls[p.localId] = '';
    photoStore
      .get(p.localId)
      .then((r) => {
        if (r) urls[p.localId] = URL.createObjectURL(r.blob);
      })
      .catch(() => {});
  }
  return urls[p.localId];
}

/** 看大图的地址 */
export const photoFull = (p) => (p?.localId ? photoSrc(p) : p?.url || p?.thumb || '');

/** 删掉本地照片（服务器照片不在这里删） */
export async function dropPhoto(p) {
  if (!p?.localId) return;
  await photoStore.del(p.localId).catch(() => {});
  if (urls[p.localId]) URL.revokeObjectURL(urls[p.localId]);
  delete urls[p.localId];
}

/** 本地照片的文件，上传用 */
export async function photoBlob(p) {
  return (await photoStore.get(p.localId))?.blob || null;
}
