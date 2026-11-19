// 看板接口：只读 token 访问，不暴露任何驳回操作。
import crypto from 'node:crypto';
import { db, getSettings, HttpError, dayStart, fmtDate } from '../db.js';
import { currentRows, VALID } from '../service.js';
import { materialStatus, worstStatus, bigChanges } from '../../../shared/rules.js';
import { normalizeLayout, boardView, shelfLabel, shelfShort } from '../../../shared/layout.js';
import { snapshot, subscribe } from '../presence.js';
import { withName } from '../warehouse.js';

function checkToken(req) {
  const want = Buffer.from(getSettings().board_token);
  const got = Buffer.from(String(req.query.token || ''));
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) throw new HttpError(403, '看板链接无效或已失效，请向管理员索取新链接');
}

/** 货架状态聚合：货架取各层所有物料里最严重的状态 */
export function boardData(now = Date.now()) {
  const s = getSettings();
  const today = dayStart(now);
  const rows = currentRows();
  const byLevel = Map.groupBy(
    rows.filter((r) => r.levelId),
    (r) => r.levelId,
  );
  const levels = Map.groupBy(db.prepare('SELECT id, shelf_id, level, code FROM shelf_levels ORDER BY level').all(), (l) => l.shelf_id);
  const shelves = Map.groupBy(db.prepare('SELECT id, floor_id, code, name, gx, gy, facing FROM shelves ORDER BY row, idx').all(), (x) => x.floor_id);

  const floors = db
    .prepare('SELECT * FROM floors ORDER BY sort, name')
    .all()
    .map((f) => ({
      id: f.id,
      name: f.name,
      kind: normalizeLayout(JSON.parse(f.layout)).kind,
      obstacles: normalizeLayout(JSON.parse(f.layout)).obstacles,
      shelves: (shelves.get(f.id) || []).map((sh) => {
        // 总览只带每层的状态和物料种数；物料明细在悬停、点开货架时再取（1 万多种物料整包推太大）
        const lv = (levels.get(sh.id) || []).map((l) => {
          const mats = byLevel.get(l.id) || [];
          return { level: l.level, code: l.code, status: worstStatus(mats.map((m) => materialStatus(m, now, s.overdue_days))), count: mats.length };
        });
        return { id: sh.id, code: withName(shelfLabel(sh.code), sh.name), short: shelfShort(sh.code), gx: sh.gx, gy: sh.gy, facing: sh.facing, status: worstStatus(lv.map((l) => l.status)), levels: lv };
      }),
    }))
    // 竖着的长条区域在宽屏上横过来画（规则见 boardView，后台布局预览用同一条）
    .map((f) => ({ ...f, ...boardView(f.shelves, f.obstacles) }));

  // 1. 今日进度
  const inspectors = db.prepare(`SELECT COUNT(*) AS n FROM users WHERE role = 'inspector' AND enabled = 1`).get().n;
  const activeToday = db
    .prepare(
      `SELECT COUNT(DISTINCT ins.user_id) AS n FROM inspection_items it JOIN inspections ins ON ins.id = it.inspection_id JOIN users u ON u.id = ins.user_id
       WHERE ${VALID} AND ins.submitted_at >= ? AND u.role = 'inspector'`,
    )
    .get(today).n;
  const doneToday = rows.filter((r) => r.lastAt && r.lastAt >= today).length;

  // 2. 物料覆盖：近 N 天无人巡检
  const cutoff = today - (s.overdue_days - 1) * 86400000;
  const uncovered = rows
    .filter((r) => !r.lastAt || r.lastAt < cutoff)
    .sort((a, b) => (a.lastAt || 0) - (b.lastAt || 0));

  // 3. 近 30 天每日巡检量
  const start = today - 29 * 86400000;
  const perDay = new Map(
    db
      .prepare(
        `SELECT strftime('%Y-%m-%d', ins.submitted_at / 1000, 'unixepoch', 'localtime') AS d, COUNT(*) AS n, COUNT(DISTINCT ins.user_id) AS u
         FROM inspection_items it JOIN inspections ins ON ins.id = it.inspection_id WHERE ${VALID} AND ins.submitted_at >= ? GROUP BY d`,
      )
      .all(start)
      .map((r) => [r.d, r]),
  );
  const trend = [];
  for (let i = 0; i < 30; i++) {
    const d = new Date(start);
    d.setDate(d.getDate() + i);
    const key = fmtDate(d.getTime());
    trend.push({ date: key, items: perDay.get(key)?.n || 0, users: perDay.get(key)?.u || 0 });
  }

  // 4. 今日驳回：今天驳回的条数、其中还没重交的，以及最新几条
  const rej = db
    .prepare(
      `SELECT COUNT(*) AS total, COALESCE(SUM(it.status = 'rejected'), 0) AS pending
       FROM inspection_items it JOIN inspections ins ON ins.id = it.inspection_id WHERE ins.status = 'submitted' AND it.status != 'normal' AND it.rejected_at >= ?`,
    )
    .get(today);
  const rejLatest = db
    .prepare(
      `SELECT m.name, sl.code AS location, u.name AS userName, it.rejected_at AS at, it.reject_reason AS reason, it.status
       FROM inspection_items it JOIN inspections ins ON ins.id = it.inspection_id JOIN users u ON u.id = ins.user_id
       JOIN materials m ON m.id = it.material_id LEFT JOIN shelf_levels sl ON sl.id = m.shelf_level_id
       WHERE ins.status = 'submitted' AND it.status != 'normal' AND it.rejected_at >= ? ORDER BY it.rejected_at DESC, it.id DESC LIMIT 100`,
    )
    .all(today);
  const rejOpen = rows.reduce((a, r) => a + r.rejected, 0); // 全部还没重交的（不限哪天驳回）

  // 5. 数量变化最大的物料：近 7 天内登记的最新一次，按变化比例排，只列达到门槛的
  const top = bigChanges(rows, { since: today - 6 * 86400000, minPct: s.change_pct })
    .slice(0, 50)
    .map((r) => ({ id: r.id, name: r.name, location: r.location, unit: r.unit, qty: r.qty, prevQty: r.prevQty, delta: r.delta, pct: r.pct, lastAt: r.lastAt }));

  return {
    title: s.board_title,
    now,
    overdueDays: s.overdue_days,
    changePct: s.change_pct,
    floors,
    stats: {
      today: { inspectors, activeInspectors: activeToday, materials: rows.length, doneMaterials: doneToday },
      uncovered: {
        count: uncovered.length,
        total: rows.length,
        list: uncovered.slice(0, 500).map((r) => ({ id: r.id, name: r.name, location: r.location, lastAt: r.lastAt })),
      },
      trend,
      rejected: { today: rej.total, todayPending: rej.pending, open: rejOpen, latest: rejLatest },
      top,
    },
  };
}

/** 某个货架上物料的 id，以及每种的当前数量和状态：Map(id → { qty, lastAt, lastUser, status, … }) */
function shelfRows(shelfId, now = Date.now()) {
  const ids = db
    .prepare('SELECT m.id FROM materials m JOIN shelf_levels sl ON sl.id = m.shelf_level_id WHERE sl.shelf_id = ? AND m.deleted = 0')
    .all(shelfId)
    .map((r) => r.id);
  const days = getSettings().overdue_days;
  return new Map(currentRows({ ids }).map((r) => [r.id, { ...r, status: materialStatus(r, now, days) }]));
}

/** 悬停浮层：按层列出物料、数量、最近巡检 */
export function shelfBrief(shelfId) {
  const sh = db.prepare('SELECT id, code FROM shelves WHERE id = ?').get(shelfId);
  if (!sh) throw new HttpError(404, '货架不存在');
  const byLevel = Map.groupBy(shelfRows(shelfId).values(), (r) => r.levelId);
  return {
    id: sh.id,
    levels: db
      .prepare('SELECT id, level FROM shelf_levels WHERE shelf_id = ? ORDER BY level')
      .all(shelfId)
      .map((l) => ({
        level: l.level,
        materials: (byLevel.get(l.id) || []).map((m) => ({ id: m.id, name: m.name, unit: m.unit, qty: m.qty, lastAt: m.lastAt, lastUser: m.lastUser, status: m.status })),
      })),
  };
}

/** 货架抽屉：各层物料的最新照片和近期数量变化 */
export function shelfDetail(shelfId) {
  const sh = db.prepare('SELECT s.id, s.code, s.name, f.name AS floor FROM shelves s JOIN floors f ON f.id = s.floor_id WHERE s.id = ?').get(shelfId);
  if (!sh) throw new HttpError(404, '货架不存在');
  sh.code = withName(shelfLabel(sh.code), sh.name);
  const mats = db
    .prepare(
      `SELECT m.id, m.code, m.name, m.spec, m.unit, sl.level, sl.code AS location
       FROM materials m JOIN shelf_levels sl ON sl.id = m.shelf_level_id WHERE sl.shelf_id = ? AND m.deleted = 0 ORDER BY sl.level, m.code`,
    )
    .all(shelfId);
  const hist = db.prepare(
    `SELECT it.id, it.qty, ins.submitted_at AS at, u.name AS userName
     FROM inspection_items it JOIN inspections ins ON ins.id = it.inspection_id JOIN users u ON u.id = ins.user_id
     WHERE it.material_id = ? AND ${VALID} ORDER BY ins.submitted_at DESC, it.id DESC LIMIT 10`,
  );
  const photos = db.prepare(`SELECT thumb, file FROM photos WHERE item_id = ? AND replaced = 0 AND purged = 0 ORDER BY id LIMIT 3`);
  const cur = shelfRows(shelfId);
  return {
    ...sh,
    materials: mats.map((m) => {
      const history = hist.all(m.id);
      return {
        ...m,
        status: cur.get(m.id)?.status || 'idle',
        history: history.map(({ qty, at, userName }) => ({ qty, at, userName })).reverse(),
        photos: history.length ? photos.all(history[0].id).map((p) => ({ thumb: `/photos/${p.thumb}`, url: `/photos/${p.file}` })) : [],
      };
    }),
  };
}

export default async function board(app) {
  app.addHook('preHandler', async (req) => checkToken(req));
  app.get('/', async () => boardData());
  app.get('/shelf/:id', async (req) => shelfDetail(Number(req.params.id)));
  app.get('/shelf/:id/brief', async (req) => shelfBrief(Number(req.params.id)));

  // 巡检员小人：SSE 推送在线、下线、到达货架。连上先发一份快照。
  app.get('/live', (req, reply) => {
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const send = (ev) => res.write(`data: ${JSON.stringify(ev)}\n\n`);
    res.write('retry: 3000\n\n');
    send({ type: 'snapshot', ...snapshot() });
    const off = subscribe(send);
    const ping = setInterval(() => res.write(': ping\n\n'), 20000);
    req.raw.on('close', () => {
      clearInterval(ping);
      off();
    });
  });
}
