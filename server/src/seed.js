// 种子数据：三个区域的示例仓库（A、B 货架区，F 堆放区）、约 320 种物料（带类别）、10 个巡检员、近 30 天的模拟巡检（含几条被驳回的样本）。
// 用法：npm run seed            数据库为空时写入
//       npm run seed -- --reset 清空 data/ 后重新写入
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const dataDir = process.env.MIR_DATA || path.join(root, 'data');
if (process.argv.includes('--reset')) {
  fs.rmSync(dataDir, { recursive: true, force: true });
  console.log('已清空', dataDir);
}

const { db, migrate, hashPassword, dayStart } = await import('./db.js');
const { saveFloor } = await import('./warehouse.js');
const { categoryFromText, setUserCategoryIds } = await import('./categories.js');
const { processPhoto } = await import('./photos.js');
const { submitInspection, rejectItems, resubmitItem, VALID } = await import('./service.js');

migrate();
if (db.prepare('SELECT 1 FROM materials LIMIT 1').get()) {
  console.log('数据库里已经有物料了。要重新生成请运行：npm run seed -- --reset');
  process.exit(0);
}

// 固定种子的随机数，保证每次生成的数据一致
let seed = 20261111;
const rnd = () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const ri = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const pick = (arr) => arr[Math.floor(rnd() * arr.length)];

// ---------- 仓库布局 ----------
// A 区：16 排折成 U 型；B 区：8 排一列；F 区：20 个堆放位
saveFloor(0, 'A', {
  kind: 'rack', rowFrom: 1, rowTo: 16, shelves: 4, levels: 4,
  overrides: [{ row: 16, shelves: 3, levels: 4 }],
  segments: [
    { from: 1, to: 8, dir: 'down', start: 'right', rowGap: 'pair' },
    { from: 9, to: 16, dir: 'up', start: 'left', rowGap: 'pair', gapBefore: 2 },
  ],
  obstacles: [
    { type: 'entrance', x: 4, y: 0, w: 2, h: 1, label: '入口' },
    { type: 'pillar', x: 4, y: 6, w: 1, h: 1, label: '柱' },
  ],
});
saveFloor(0, 'B', { kind: 'rack', rowFrom: 1, rowTo: 8, shelves: 5, levels: 3, obstacles: [{ type: 'door', x: 0, y: 12, w: 2, h: 1, label: '门' }] });
saveFloor(0, 'F', { kind: 'spot', rowFrom: 1, rowTo: 20 });

// ---------- 账号 ----------
const NAMES = ['张伟', '王芳', '李强', '刘洋', '陈静', '杨帆', '赵磊', '黄丽', '周涛', '吴敏'];
const insUser = db.prepare('INSERT INTO users (username, password_hash, name, role, created_at) VALUES (?,?,?,?,?)');
const pw = hashPassword('123456');
const users = NAMES.map((name, i) => {
  const username = `insp${String(i + 1).padStart(2, '0')}`;
  const id = Number(insUser.run(username, pw, name, 'inspector', Date.now() - 40 * 86400000).lastInsertRowid);
  return { id, username, name };
});

// ---------- 物料 ----------
// 名称 → 类别（大类_小类）
const CATEGORY = {
  六角螺栓: '紧固件_螺栓', 六角螺母: '紧固件_螺母', 平垫圈: '紧固件_垫圈', 深沟球轴承: '轴承类_深沟球轴承',
  'O 型密封圈': '密封件_O 型圈', 骨架油封: '密封件_油封', 铜芯电缆: '电料类_电缆', 断路器: '电料类_断路器',
  交流接触器: '电料类_接触器', 接近开关: '电料类_传感器', 光电传感器: '电料类_传感器', 液压油: '化工类_油品',
  润滑脂: '化工类_油品', 劳保手套: '劳保类_手套', 防尘口罩: '劳保类_口罩', 电工胶带: '电料类_辅材',
  扎带: '电料类_辅材', 'V 带': '三角带_三角带', 气管接头: '液压件_气动件', 电磁阀: '液压件_气动件',
  切割片: '工具类_耗材', 焊条: '工具类_焊材', 麻花钻头: '工具类_耗材', 内六角扳手: '工具类_手动工具', 安全帽: '劳保类_安全帽',
};
const CATS = [
  ['六角螺栓', ['M6×20', 'M8×30', 'M10×40', 'M12×50', 'M16×60'], '盒'],
  ['六角螺母', ['M6', 'M8', 'M10', 'M12', 'M16'], '盒'],
  ['平垫圈', ['Φ6', 'Φ8', 'Φ10', 'Φ12'], '包'],
  ['深沟球轴承', ['6201', '6203', '6205', '6206', '6308'], '个'],
  ['O 型密封圈', ['20×2.4', '30×3.1', '45×3.5', '60×3.5'], '包'],
  ['骨架油封', ['25×40×7', '35×52×8', '50×72×10'], '个'],
  ['铜芯电缆', ['BV 1.5mm²', 'BV 2.5mm²', 'BV 4mm²', 'RVV 3×1.5'], '卷'],
  ['断路器', ['C10 1P', 'C16 1P', 'C32 2P', 'C63 3P'], '个'],
  ['交流接触器', ['CJX2-0910', 'CJX2-1810', 'CJX2-3210'], '个'],
  ['接近开关', ['M12 NPN', 'M18 NPN', 'M18 PNP'], '个'],
  ['光电传感器', ['漫反射 30cm', '对射 5m'], '个'],
  ['液压油', ['46# 18L', '68# 18L'], '桶'],
  ['润滑脂', ['锂基 2# 1kg', '锂基 3# 1kg'], '罐'],
  ['劳保手套', ['棉纱', '丁腈', '防割 5 级'], '双'],
  ['防尘口罩', ['KN95', '一次性'], '盒'],
  ['电工胶带', ['黑', '红', '黄', '蓝'], '卷'],
  ['扎带', ['3×150', '4×200', '5×300'], '包'],
  ['V 带', ['A-1000', 'A-1200', 'B-1500', 'B-1800'], '条'],
  ['气管接头', ['PC6-01', 'PC8-02', 'PC10-03', 'PU8 直通'], '个'],
  ['电磁阀', ['4V210-08', '4V310-10'], '个'],
  ['切割片', ['Φ100', 'Φ125', 'Φ350'], '片'],
  ['焊条', ['J422 Φ2.5', 'J422 Φ3.2', 'J507 Φ3.2'], '箱'],
  ['麻花钻头', ['Φ3', 'Φ5', 'Φ6', 'Φ8', 'Φ10'], '支'],
  ['内六角扳手', ['公制 9 件套', '加长 9 件套'], '套'],
  ['安全帽', ['白', '黄', '红'], '顶'],
];
const BRANDS = ['', '', '甲供', '国标', '进口', '加厚'];
const levelIds = db.prepare(`SELECT sl.id, sl.code FROM shelf_levels sl ORDER BY sl.code`).all();
const insMat = db.prepare('INSERT INTO materials (code, name, spec, unit, shelf_level_id, category_id, remark, created_at) VALUES (?,?,?,?,?,?,?,?)');
const materials = [];
{
  const specs = [];
  for (const [name, list, unit] of CATS) for (const sp of list) specs.push([name, sp, unit]);
  let n = 0;
  let li = 0;
  while (materials.length < 320) {
    const [name, sp, unit] = specs[n % specs.length];
    const variant = n >= specs.length ? pick(BRANDS.slice(2)) : '';
    n++;
    const code = `M-${String(n).padStart(4, '0')}`;
    // 每个货架层放 1～3 种，偶尔空一层
    if (rnd() < 0.06) li++;
    const lv = levelIds[li % levelIds.length];
    if (rnd() < 0.55) li++;
    const id = Number(insMat.run(code, name, variant ? `${sp} ${variant}` : sp, unit, lv.id, categoryFromText(CATEGORY[name]), '', Date.now()).lastInsertRowid);
    materials.push({ id, code, name, location: lv.code, qty: ri(4, 240) });
  }
}

// 巡检员负责的大类：每人 1～2 个，有两个人不设（不限）
{
  const bigs = db.prepare('SELECT id FROM categories WHERE parent_id IS NULL ORDER BY id').all().map((r) => r.id);
  users.forEach((u, i) => {
    if (i >= 8) return;
    setUserCategoryIds(u.id, [bigs[i % bigs.length], ...(i % 2 ? [bigs[(i + 3) % bigs.length]] : [])]);
  });
}

// ---------- 模拟照片 ----------
// 低分辨率随机色块放大成平滑纹理，再画几个“箱子”
async function fakePhoto() {
  const w = 12, h = 9;
  const raw = Buffer.alloc(w * h * 3);
  const base = [ri(90, 190), ri(90, 180), ri(80, 170)];
  for (let i = 0; i < w * h; i++) {
    const g = ri(-55, 55); // 以明暗变化为主，颜色只轻微抖动，看起来更像仓库照片
    for (let c = 0; c < 3; c++) raw[i * 3 + c] = Math.max(0, Math.min(255, base[c] + g + ri(-14, 14)));
  }
  let boxes = '';
  for (let i = 0; i < ri(2, 5); i++) {
    const bw = ri(60, 150), bh = ri(50, 110), x = ri(0, 480 - bw), y = ri(120, 360 - bh);
    const col = pick(['#c9a26b', '#b98c52', '#d8b98a', '#8d9aa8', '#6f7f8f', '#e0d5c0']);
    boxes += `<rect x="${x}" y="${y}" width="${bw}" height="${bh}" rx="3" fill="${col}" stroke="#00000033"/>` +
      `<rect x="${x + bw * 0.42}" y="${y}" width="${bw * 0.16}" height="${bh}" fill="#ffffff44"/>`;
  }
  const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="480" height="360">${boxes}<rect x="0" y="108" width="480" height="6" fill="#5c5c5a88"/></svg>`);
  return sharp(raw, { raw: { width: w, height: h, channels: 3 } })
    .resize(480, 360, { kernel: 'cubic' })
    .composite([{ input: svg }])
    .jpeg({ quality: 82 })
    .toBuffer();
}

// ---------- 模拟巡检 ----------
const DAYS = 30;
const realNow = Date.now();
const today = dayStart(realNow);
const stale = new Set(materials.filter((m) => m.location.startsWith('B00')).map((m) => m.id)); // 这一排近 10 天没人巡检 → 橙色
let cursor = 0;
let photoCount = 0;
let inspCount = 0;

async function inspect(user, mats, at) {
  const items = [];
  let t = at - mats.length * 90000;
  for (const m of mats) {
    t += 90000;
    const nPhotos = rnd() < 0.2 ? 2 : 1;
    const photoIds = [];
    for (let k = 0; k < nPhotos; k++) {
      const p = await processPhoto(await fakePhoto(), { user, material: m, now: t });
      photoIds.push(p.id);
      photoCount++;
    }
    if (rnd() < 0.62) m.qty = Math.max(0, m.qty + ri(-12, 9));
    items.push({ materialId: m.id, qty: m.qty, photoIds });
  }
  inspCount++;
  return submitInspection(user, { startedAt: at - mats.length * 90000 - 60000, items }, at);
}

function nextMaterials(n, allowStale) {
  const out = [];
  let guard = 0;
  while (out.length < n && guard++ < materials.length * 2) {
    const m = materials[cursor++ % materials.length];
    if (!allowStale && stale.has(m.id)) continue;
    out.push(m);
  }
  return out;
}

console.log('正在生成模拟巡检和照片，大约需要一两分钟……');
for (let d = DAYS; d >= 0; d--) {
  const day = today - d * 86400000;
  const isToday = d === 0;
  // 今天只有一部分人巡检过；时间不能晚于现在
  const who = [...users].sort(() => rnd() - 0.5).slice(0, isToday ? 4 : ri(5, 8));
  for (const [i, u] of who.entries()) {
    let at = day + ri(8 * 60, 17 * 60) * 60000 + ri(0, 59000);
    if (isToday) at = Math.max(day + 60000 * (i + 1), realNow - (who.length - i) * 25 * 60000);
    await inspect(u, nextMaterials(ri(6, 11), d > 10), at);
  }
  if (d % 5 === 0) console.log(`  还剩 ${d} 天 · 已生成 ${photoCount} 张照片`);
}

// ---------- 被驳回的样本：待重交、已重交、已由他人覆盖 各几条 ----------
const admin = db.prepare(`SELECT id FROM users WHERE role = 'admin' LIMIT 1`).get();
const REASONS = ['照片看不清货架标签，请重拍', '照片里不是这种物料，请到现场核对', '数量和照片对不上，请重新清点', '照片太暗，看不出数量'];
// 某个时间段里的有效记录；latest = 该物料之后有没有更晚的有效记录
const sample = (from, to, latest, n) =>
  db
    .prepare(
      `SELECT it.id, it.material_id AS materialId, m.name, ins.user_id AS userId, ins.submitted_at AS at
       FROM inspection_items it JOIN inspections ins ON ins.id = it.inspection_id JOIN materials m ON m.id = it.material_id
       WHERE ${VALID} AND ins.submitted_at >= ? AND ins.submitted_at < ? AND ${latest ? 'NOT' : ''} EXISTS (
         SELECT 1 FROM inspection_items it2 JOIN inspections ins2 ON ins2.id = it2.inspection_id
         WHERE it2.material_id = it.material_id AND ins2.status = 'submitted' AND it2.status = 'normal' AND ins2.submitted_at > ins.submitted_at)
       ORDER BY it.id LIMIT ?`,
    )
    .all(from, to, n * 7)
    .filter((_, i) => i % 7 === 0);

// 已由他人覆盖：驳回时同一物料已经有更晚的有效记录，当场自动结案
for (const [i, r] of sample(today - 9 * 86400000, today - 4 * 86400000, false, 3).entries()) {
  rejectItems(admin, [r.id], REASONS[i % REASONS.length], Math.min(r.at + 86400000, realNow));
}
// 已重交：驳回后本人第二天重新清点、重新拍照
for (const [i, r] of sample(today - 4 * 86400000, today - 86400000, true, 3).entries()) {
  const user = users.find((u) => u.id === r.userId);
  rejectItems(admin, [r.id], REASONS[(i + 1) % REASONS.length], r.at + 2 * 3600000);
  const at = Math.min(r.at + 20 * 3600000, realNow - 3600000);
  const p = await processPhoto(await fakePhoto(), { user, material: { id: r.materialId, name: r.name }, now: at });
  const m = materials.find((x) => x.id === r.materialId);
  resubmitItem(user, r.id, { qty: Math.max(0, m.qty + ri(-3, 3)), photoIds: [p.id] }, at);
  photoCount++;
}
// 待重交：昨天和今天的记录，今天刚被驳回
for (const [i, r] of sample(today - 86400000, realNow + 1, true, 5).entries()) {
  rejectItems(admin, [r.id], REASONS[(i + 2) % REASONS.length], Math.max(r.at + 60000, realNow - (i + 1) * 9 * 60000));
}
db.prepare('DELETE FROM audit_logs').run();

const c = (sql) => db.prepare(sql).get().n;
console.log(`\n完成：${c('SELECT COUNT(*) n FROM materials')} 种物料 · ${users.length} 个巡检员 · ${inspCount} 次巡检 · ${photoCount} 张照片`);
console.log(
  `驳回样本：待重交 ${c(`SELECT COUNT(*) n FROM inspection_items WHERE status = 'rejected'`)} 条，已重交 ${c(`SELECT COUNT(*) n FROM inspection_items WHERE status = 'resubmitted'`)} 条，已由他人覆盖 ${c(`SELECT COUNT(*) n FROM inspection_items WHERE status = 'covered'`)} 条`,
);
console.log('\n账号：管理员 admin / admin123；巡检员 insp01～insp10 / 123456');
