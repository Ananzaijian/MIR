import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '../..');
export const DATA_DIR = process.env.MIR_DATA || path.join(ROOT, 'data');
export const PHOTO_DIR = path.join(DATA_DIR, 'photos');
fs.mkdirSync(PHOTO_DIR, { recursive: true });

export const db = new Database(path.join(DATA_DIR, 'mir.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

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
];

export function migrate() {
  const v = db.pragma('user_version', { simple: true });
  // 重建表时要先关掉外键，否则 DROP TABLE 会触发 ON DELETE（照片会和记录脱钩）
  db.pragma('foreign_keys = OFF');
  try {
    for (let i = v; i < MIGRATIONS.length; i++) {
      db.transaction(() => {
        db.exec(MIGRATIONS[i]);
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

// ---------- 配置 ----------
export const DEFAULT_SETTINGS = {
  overdue_days: 7, // 看板：超过 N 天未巡检标橙（手机端同）
  photo_retain_days: 365, // 照片保留天数
  change_pct: 30, // 看板“数量变化最大”：变化比例达到这么多（%）才列出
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
