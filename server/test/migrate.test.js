// 迁移 6：货架区库位按“排-层-架”重建。造一份旧规则（排-架-层）建出来的数据，退回版本 5 再迁移。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mir-test-'));
process.env.MIR_DATA = dir;

let db, migrate;
before(async () => {
  ({ db, migrate } = await import('../src/db.js'));
  migrate();
});
after(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('迁移 6：每排几个架、每架几层对调；库位编码和物料挂的库位不变', () => {
  // 旧规则建的 A 区：2 排，“每排 3 个货架、每个货架 2 层”（其实是 3 层、2 个架）；第 2 排单独 1 个“货架”
  const oldLayout = { kind: 'rack', rowFrom: 1, rowTo: 2, shelves: 3, levels: 2, overrides: [{ row: 2, shelves: 1, levels: 2 }], segments: [{ from: 1, to: 2, dir: 'down', start: 'left', rowGap: 'pair' }], obstacles: [] };
  const fid = Number(db.prepare('INSERT INTO floors (name, sort, layout) VALUES (?,?,?)').run('A', 65, JSON.stringify(oldLayout)).lastInsertRowid);
  db.prepare(`INSERT INTO floors (name, sort, layout) VALUES ('F', 70, ?)`).run(JSON.stringify({ kind: 'spot', rowFrom: 1, rowTo: 1 }));
  const insS = db.prepare('INSERT INTO shelves (floor_id, row, idx, code, gx, gy, facing) VALUES (?,?,?,?,?,?,?)');
  const insL = db.prepare('INSERT INTO shelf_levels (shelf_id, level, code) VALUES (?,?,?)');
  const old = [[1, 3], [2, 1]]; // [排, 旧“货架数”]
  for (const [row, n] of old) {
    for (let k = 1; k <= n; k++) {
      const sid = Number(insS.run(fid, String(row).padStart(3, '0'), k, `A00${row}-0${k}`, k, row, 'S').lastInsertRowid);
      for (let lv = 1; lv <= 2; lv++) insL.run(sid, lv, `A00${row}-0${k}-0${lv}`); // 旧：排-架-层
    }
  }
  const sid = db.prepare(`SELECT id FROM shelves WHERE code = 'A001-01'`).get().id;
  const lvId = db.prepare(`SELECT id FROM shelf_levels WHERE code = 'A001-03-02'`).get().id;
  db.prepare(`INSERT INTO materials (code, name, spec, unit, shelf_level_id, remark, deleted, created_at) VALUES ('M1', '轴承', '', '个', ?, '', 0, 0)`).run(lvId);
  assert.ok(sid);
  db.pragma('user_version = 5');

  migrate();
  assert.ok(db.pragma('user_version', { simple: true }) >= 6);
  const lay = JSON.parse(db.prepare('SELECT layout FROM floors WHERE id = ?').get(fid).layout);
  assert.deepEqual([lay.shelves, lay.levels], [2, 3]);
  assert.deepEqual(lay.overrides, [{ row: 2, shelves: 2, levels: 1 }]);
  // A001-03-02：第 001 排、第 03 层、第 02 架
  const m = db.prepare(`SELECT sl.code, sl.level, s.idx, s.code AS shelf FROM materials m JOIN shelf_levels sl ON sl.id = m.shelf_level_id JOIN shelves s ON s.id = sl.shelf_id WHERE m.code = 'M1'`).get();
  assert.deepEqual(m, { code: 'A001-03-02', level: 3, idx: 2, shelf: 'A001/02' });
  // 库位总数不变，旧货架都删掉了，每个新货架的层号连续
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shelf_levels').get().n, 3 * 2 + 1 * 2);
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM shelves WHERE code LIKE '%-%'`).get().n, 0);
  assert.deepEqual(
    db.prepare(`SELECT s.code, GROUP_CONCAT(sl.level) AS lv FROM shelves s JOIN shelf_levels sl ON sl.shelf_id = s.id WHERE s.floor_id = ? GROUP BY s.id ORDER BY s.code`).all(fid).map((r) => `${r.code}:${r.lv}`),
    ['A001/01:1,2,3', 'A001/02:1,2,3', 'A002/01:1', 'A002/02:1'],
  );
  // 有数据时先整库备份
  assert.ok(fs.readdirSync(dir).some((f) => f.startsWith('mir-before-v6-')));
});
