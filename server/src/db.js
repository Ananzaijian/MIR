import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { normalizeLayout, computeShelves, parseLocation } from '../../shared/layout.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '../..');
export const DATA_DIR = process.env.MIR_DATA || path.join(ROOT, 'data');
export const PHOTO_DIR = path.join(DATA_DIR, 'photos');
fs.mkdirSync(PHOTO_DIR, { recursive: true });

export const db = new Database(path.join(DATA_DIR, 'mir.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
// 巡检记录多了以后（几十万条），算“每种物料最新数量”要整表排序：默认 2 MB 缓存会溢出到磁盘，慢 3～4 倍
db.pragma('cache_size = -65536'); // 64 MB
db.pragma('temp_store = MEMORY');

// ---------- 迁移 ----------
const MIGRATIONS = [
  `
  CREATE TABLE users (
    id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
    name TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('inspector','admin')),
    enabled INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL
  );
  CREATE TABLE sessions (
    token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, created_at INTEGER NOT NULL
  );
  CREATE TABLE floors (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, sort INTEGER NOT NULL DEFAULT 0, layout TEXT NOT NULL
  );
  CREATE TABLE shelves (
    id INTEGER PRIMARY KEY, floor_id INTEGER NOT NULL REFERENCES floors(id) ON DELETE CASCADE,
    row TEXT NOT NULL, idx INTEGER NOT NULL, code TEXT NOT NULL, gx INTEGER NOT NULL, gy INTEGER NOT NULL,
    facing TEXT NOT NULL DEFAULT 'S', UNIQUE (floor_id, code)
  );
  CREATE TABLE shelf_levels (
    id INTEGER PRIMARY KEY, shelf_id INTEGER NOT NULL REFERENCES shelves(id) ON DELETE CASCADE,
    level INTEGER NOT NULL, code TEXT NOT NULL UNIQUE, UNIQUE (shelf_id, level)
  );
  CREATE TABLE materials (
    id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, spec TEXT NOT NULL DEFAULT '',
    unit TEXT NOT NULL DEFAULT '', shelf_level_id INTEGER REFERENCES shelf_levels(id),
    remark TEXT NOT NULL DEFAULT '', deleted INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
  );
  CREATE INDEX idx_materials_level ON materials(shelf_level_id);
  CREATE TABLE inspections (
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
    started_at INTEGER NOT NULL, submitted_at INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','withdrawn')),
    copy_flag INTEGER NOT NULL DEFAULT 0, copy_same INTEGER NOT NULL DEFAULT 0,
    copy_review TEXT, copy_reason TEXT
  );
  CREATE INDEX idx_inspections_user ON inspections(user_id, submitted_at);
  CREATE INDEX idx_inspections_time ON inspections(submitted_at);
  CREATE TABLE inspection_items (
    id INTEGER PRIMARY KEY, inspection_id INTEGER NOT NULL REFERENCES inspections(id) ON DELETE CASCADE,
    material_id INTEGER NOT NULL REFERENCES materials(id), qty REAL NOT NULL, prev_qty REAL,
    review_status TEXT NOT NULL DEFAULT 'normal' CHECK (review_status IN ('normal','suspect','rejected','approved')),
    flag_dup INTEGER NOT NULL DEFAULT 0, flag_offsite INTEGER NOT NULL DEFAULT 0,
    reject_reason TEXT, reviewed_by INTEGER, reviewed_at INTEGER, updated_at INTEGER NOT NULL
  );
  CREATE INDEX idx_items_inspection ON inspection_items(inspection_id);
  CREATE INDEX idx_items_material ON inspection_items(material_id);
  CREATE INDEX idx_items_review ON inspection_items(review_status);
  CREATE TABLE photos (
    id INTEGER PRIMARY KEY, item_id INTEGER REFERENCES inspection_items(id) ON DELETE SET NULL,
    user_id INTEGER NOT NULL, material_id INTEGER, file TEXT, thumb TEXT, phash TEXT NOT NULL,
    exif_time INTEGER, uploaded_at INTEGER NOT NULL,
    similar_photo_id INTEGER, similar_dist INTEGER, offsite INTEGER NOT NULL DEFAULT 0,
    replaced INTEGER NOT NULL DEFAULT 0, purged INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX idx_photos_item ON photos(item_id);
  CREATE TABLE audit_logs (
    id INTEGER PRIMARY KEY, user_id INTEGER, action TEXT NOT NULL, entity TEXT NOT NULL,
    entity_id INTEGER, detail TEXT, at INTEGER NOT NULL
  );
  CREATE INDEX idx_audit_at ON audit_logs(at);
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `,
  // 2：去掉自动检测（查重、非现场、照抄），改为管理员手动驳回。
  // 记录状态：normal 正常 / rejected 驳回待重交 / resubmitted 已重交 / covered 已由他人覆盖
  `
  CREATE TABLE inspection_items_new (
    id INTEGER PRIMARY KEY, inspection_id INTEGER NOT NULL REFERENCES inspections(id) ON DELETE CASCADE,
    material_id INTEGER NOT NULL REFERENCES materials(id), qty REAL NOT NULL, prev_qty REAL,
    status TEXT NOT NULL DEFAULT 'normal' CHECK (status IN ('normal','rejected','resubmitted','covered')),
    reject_reason TEXT, rejected_by INTEGER, rejected_at INTEGER,
    resubmit_item_id INTEGER, closed_at INTEGER, updated_at INTEGER NOT NULL
  );
  INSERT INTO inspection_items_new (id, inspection_id, material_id, qty, prev_qty, status, reject_reason, rejected_by, rejected_at, updated_at)
    SELECT id, inspection_id, material_id, qty, prev_qty,
      CASE WHEN review_status = 'rejected' THEN 'rejected' ELSE 'normal' END,
      CASE WHEN review_status = 'rejected' THEN reject_reason END,
      CASE WHEN review_status = 'rejected' THEN reviewed_by END,
      CASE WHEN review_status = 'rejected' THEN COALESCE(reviewed_at, updated_at) END,
      updated_at
    FROM inspection_items;
  DROP TABLE inspection_items;
  ALTER TABLE inspection_items_new RENAME TO inspection_items;
  CREATE INDEX idx_items_inspection ON inspection_items(inspection_id);
  CREATE INDEX idx_items_material ON inspection_items(material_id);
  CREATE INDEX idx_items_status ON inspection_items(status);
  -- 已有更晚有效记录的驳回记录，直接结案
  UPDATE inspection_items SET status = 'covered', closed_at = rejected_at
    WHERE status = 'rejected' AND EXISTS (
      SELECT 1 FROM inspection_items it JOIN inspections ins ON ins.id = it.inspection_id
      WHERE it.material_id = inspection_items.material_id AND ins.status = 'submitted' AND it.status = 'normal'
        AND ins.submitted_at > (SELECT o.submitted_at FROM inspections o WHERE o.id = inspection_items.inspection_id));
  ALTER TABLE inspections DROP COLUMN copy_flag;
  ALTER TABLE inspections DROP COLUMN copy_same;
  ALTER TABLE inspections DROP COLUMN copy_review;
  ALTER TABLE inspections DROP COLUMN copy_reason;
  ALTER TABLE photos DROP COLUMN phash;
  ALTER TABLE photos DROP COLUMN exif_time;
  ALTER TABLE photos DROP COLUMN similar_photo_id;
  ALTER TABLE photos DROP COLUMN similar_dist;
  ALTER TABLE photos DROP COLUMN offsite;
  DELETE FROM settings WHERE key IN ('phash_threshold', 'offsite_minutes', 'copy_ratio', 'copy_min_items');
  `,
  // 3：按“重交后的新记录”反查原记录要用到
  `CREATE INDEX idx_items_resubmit ON inspection_items(resubmit_item_id);`,
  // 4：物料类别（两层：parent_id 为空的是大类，否则是小类）；物料挂小类；巡检员负责若干大类
  `
  CREATE TABLE categories (
    id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES categories(id) ON DELETE CASCADE, name TEXT NOT NULL
  );
  CREATE UNIQUE INDEX idx_categories_name ON categories(IFNULL(parent_id, 0), name);
  ALTER TABLE materials ADD COLUMN category_id INTEGER REFERENCES categories(id);
  CREATE INDEX idx_materials_category ON materials(category_id);
  CREATE TABLE user_categories (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
    PRIMARY KEY (user_id, category_id)
  );
  `,
  // 5：库位编码改成现场的写法（A109-01-01、F32），旧布局作废：原库位写进备注，清空所有区域、货架和货架层
  `
  UPDATE materials SET remark = TRIM(remark || ' 原库位 ' || (SELECT code FROM shelf_levels WHERE id = materials.shelf_level_id))
    WHERE shelf_level_id IS NOT NULL;
  UPDATE materials SET shelf_level_id = NULL;
  DELETE FROM shelf_levels;
  DELETE FROM shelves;
  DELETE FROM floors;
  `,
  // 6：货架区库位其实是“排-层-架”（A033-04-05 = 第 033 排、第 04 层、第 05 架），以前当成了“排-架-层”。
  //    库位编码字符串和物料挂的库位都不变；只是把每个区域的“每排几个货架 / 每个货架几层”对调，按新规则重建货架，
  //    再把每个货架层按编码挂到新货架上。
  (db) => {
    const floors = db.prepare('SELECT * FROM floors').all();
    for (const f of floors) {
      const old = normalizeLayout(JSON.parse(f.layout));
      if (old.kind !== 'rack') continue;
      const layout = normalizeLayout({
        ...old,
        shelves: old.levels,
        levels: old.shelves,
        overrides: old.overrides.map((o) => ({ row: o.row, shelves: o.levels, levels: o.shelves })),
        segments: old.segments.map((sg) => ({ ...sg, shelves: sg.levels, levels: sg.shelves })),
      });
      db.prepare('UPDATE floors SET layout = ? WHERE id = ?').run(JSON.stringify(layout), f.id);
      const oldShelves = db.prepare('SELECT id FROM shelves WHERE floor_id = ?').all(f.id).map((r) => r.id);
      const ins = db.prepare('INSERT INTO shelves (floor_id, row, idx, code, gx, gy, facing) VALUES (?,?,?,?,?,?,?)');
      const newId = new Map();
      for (const sh of computeShelves(layout, f.name)) {
        newId.set(`${sh.row}/${sh.shelf}`, Number(ins.run(f.id, String(sh.row).padStart(3, '0'), sh.shelf, sh.code, sh.gx, sh.gy, sh.facing).lastInsertRowid));
      }
      const move = db.prepare('UPDATE shelf_levels SET shelf_id = ?, level = ? WHERE id = ?');
      const levels = db.prepare(`SELECT sl.id, sl.code FROM shelf_levels sl JOIN shelves s ON s.id = sl.shelf_id WHERE s.floor_id = ?`).all(f.id);
      for (const lv of levels) {
        const loc = parseLocation(lv.code);
        const sid = loc && newId.get(`${loc.row}/${loc.shelf}`);
        if (!sid) throw new Error(`迁移 6：库位 ${lv.code} 在新布局里找不到货架`);
        move.run(sid, loc.level, lv.id);
      }
      const del = db.prepare('DELETE FROM shelves WHERE id = ?');
      for (const id of oldShelves) del.run(id);
    }
  },
  // 7：堆放位可以有中文名称（如 F38 叫“卸货平台”）。堆放区一个堆放位就是一个货架，名称存在货架上；货架区不用
  (db) => {
    if (!db.prepare('PRAGMA table_info(shelves)').all().some((c) => c.name === 'name')) db.exec(`ALTER TABLE shelves ADD COLUMN name TEXT NOT NULL DEFAULT ''`);
  },
  // 8：离线巡检。巡检时间（submitted_at）改用手机上的时间（按手机钟偏差校正过），服务器收到的时间另记 received_at；
  // client_id 防止断网重试时重复入库；clock_skew 是上传时手机钟比服务器快多少毫秒；offline 是收到时离巡检已经过了 2 分钟以上。
  // 每条记录记登记时间（at），照片记拍照时间（taken_at）。users 记最近用的浏览器（last_ua）。
  (db) => {
    const add = (table, col, def) => {
      if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
    };
    add('inspections', 'received_at', 'INTEGER');
    add('inspections', 'client_id', 'TEXT');
    add('inspections', 'clock_skew', 'INTEGER NOT NULL DEFAULT 0');
    add('inspections', 'offline', 'INTEGER NOT NULL DEFAULT 0');
    add('inspection_items', 'at', 'INTEGER');
    add('photos', 'taken_at', 'INTEGER');
    add('photos', 'client_id', 'TEXT');
    add('users', 'last_ua', 'TEXT');
    add('users', 'last_ua_at', 'INTEGER');
    db.exec(`
      UPDATE inspections SET received_at = submitted_at WHERE received_at IS NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_ins_client ON inspections(user_id, client_id) WHERE client_id IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_photo_client ON photos(user_id, client_id) WHERE client_id IS NOT NULL;
    `);
  },
  // 9：初始密码强制修改标记（巡检员密码仍为 123456 时标记为 1，登录后必须先改密码）
  (db) => {
    if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'must_change_password')) {
      db.exec(`ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0`);
    }
    const upd = db.prepare('UPDATE users SET must_change_password = 1 WHERE id = ?');
    for (const u of db.prepare(`SELECT id, password_hash FROM users WHERE role = 'inspector'`).all()) {
      if (verifyPassword(DEFAULT_INSPECTOR_PWD, u.password_hash)) upd.run(u.id);
    }
  },
];

// 这些迁移会大改数据（5：清空旧布局和库位；6：货架按“排-层-架”重建），库里已有内容时先整库备份一份到 data/ 下
const BACKUP_BEFORE = new Set([5, 6]);
function backupBefore(ver) {
  if (!db.prepare('SELECT 1 FROM floors LIMIT 1').get()) return;
  const d = new Date();
  const stamp = [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join('');
  const file = path.join(DATA_DIR, `mir-before-v${ver}-${stamp}.db`);
  db.prepare('VACUUM INTO ?').run(file);
  console.log(`[迁移 ${ver}] 会改动仓库布局和库位，已先备份到 ${file}`);
}

export function migrate() {
  const v = db.pragma('user_version', { simple: true });
  // 重建表时要先关掉外键，否则 DROP TABLE 会触发 ON DELETE（照片会和记录脱钩）
  db.pragma('foreign_keys = OFF');
  try {
    for (let i = v; i < MIGRATIONS.length; i++) {
      if (BACKUP_BEFORE.has(i + 1)) backupBefore(i + 1);
      db.transaction(() => {
        if (typeof MIGRATIONS[i] === 'function') MIGRATIONS[i](db);
        else db.exec(MIGRATIONS[i]);
        db.pragma(`user_version = ${i + 1}`);
      })();
    }
  } finally {
    db.pragma('foreign_keys = ON');
  }
  for (const [k, val] of Object.entries(DEFAULT_SETTINGS)) {
    db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)').run(k, String(val));
  }
  db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)').run('board_token', crypto.randomBytes(12).toString('hex'));
  if (!db.prepare('SELECT 1 FROM users LIMIT 1').get()) {
    db.prepare('INSERT INTO users (username, password_hash, name, role, created_at) VALUES (?,?,?,?,?)')
      .run('admin', hashPassword('admin123'), '管理员', 'admin', Date.now());
  }
}

/** 收到时离巡检（或拍照）已经过了这么久，算离线补传：巡检标“离线”，照片水印加“离线” */
export const OFFLINE_AFTER = 2 * 60000;

// ---------- 配置 ----------
export const DEFAULT_SETTINGS = {
  overdue_days: 7, // 看板：超过 N 天未巡检标橙（手机端同）
  photo_retain_days: 365, // 照片保留天数
  change_pct: 30, // 看板“数量变化最大”：变化比例达到这么多（%）才列出（看板已不用，保留兼容）
  clock_skew_minutes: 10, // 上传时手机钟和服务器钟差超过这么多分钟，后台标“手机时间可疑”
  board_title: '仓库物料巡检看板',
};

export function getSettings() {
  const out = {};
  for (const r of db.prepare('SELECT key, value FROM settings').all()) {
    out[r.key] = typeof DEFAULT_SETTINGS[r.key] === 'number' ? Number(r.value) : r.value;
  }
  return out;
}

export function setSetting(key, value) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value));
}

// ---------- 密码 ----------
export const DEFAULT_INSPECTOR_PWD = '123456';

export function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `${salt}:${crypto.scryptSync(String(pw), salt, 32).toString('hex')}`;
}

export function verifyPassword(pw, stored) {
  const [salt, hash] = String(stored).split(':');
  if (!salt || !hash) return false;
  const got = crypto.scryptSync(String(pw), salt, 32);
  const want = Buffer.from(hash, 'hex');
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

// ---------- 留痕 ----------
export function audit(userId, action, entity, entityId, detail) {
  db.prepare('INSERT INTO audit_logs (user_id, action, entity, entity_id, detail, at) VALUES (?,?,?,?,?,?)')
    .run(userId ?? null, action, entity, entityId ?? null, detail == null ? null : JSON.stringify(detail), Date.now());
}

// ---------- 小工具 ----------
export function dayStart(ts = Date.now()) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function fmtDate(ts) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function fmtTime(ts) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${fmtDate(ts)} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 解析 YYYY-MM-DD 为当地时间零点 */
export function parseDay(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
}

export class HttpError extends Error {
  constructor(status, message, extra) {
    super(message);
    this.statusCode = status;
    this.extra = extra;
  }
}
export const bad = (msg, extra) => new HttpError(400, msg, extra);
