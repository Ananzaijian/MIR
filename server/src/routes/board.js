// 看板接口：只读 token 访问，不暴露任何驳回操作。
import crypto from 'node:crypto';
import { db, getSettings, HttpError } from '../db.js';
import { isPublicRequest } from './api.js';
import { currentRows, VALID } from '../service.js';
import { materialStatus, levelStatus, visitedStatus } from '../../../shared/rules.js';
import { inspectorCards, inspectionCalendar } from '../inspectors.js';
import { normalizeLayout, boardView, shelfLabel, shelfShort, locationText } from '../../../shared/layout.js';
import { snapshot, subscribe } from '../presence.js';

function checkToken(req) {
  const want = Buffer.from(getSettings().board_token);
  const got = Buffer.from(String(req.query.token || ''));
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) throw new HttpError(403, '看板链接无效或已失效，请向管理员索取新链接');
}

/** 货架状态聚合：货架取各层所有物料里最严重的状态 */
export function boardData(now = Date.now()) {
  const s = getSettings();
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
          return { level: l.level, code: l.code, status: levelStatus(mats, now, s.overdue_days), count: mats.length };
        });
        return { id: sh.id, code: locationText(shelfLabel(sh.code), sh.name), short: shelfShort(sh.code), gx: sh.gx, gy: sh.gy, facing: sh.facing, status: visitedStatus(lv.map((l) => l.status)), levels: lv };
      }),
    }))
    // 竖着的长条区域在宽屏上横过来画（规则见 boardView，后台布局预览用同一条）
    .map((f) => ({ ...f, ...boardView(f.shelves, f.obstacles) }));

  return {
    title: s.board_title,
    now,
    overdueDays: s.overdue_days,
    floors,
    ...peopleData(now),
  };
}

/** 右侧：巡检员卡片和巡检日历（有人提交巡检时看板单独重取这一块） */
export function peopleData(now = Date.now()) {
  return { cards: inspectorCards(now), calendar: inspectionCalendar(now) };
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
  sh.code = locationText(shelfLabel(sh.code), sh.name);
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
  app.addHook('preHandler', async (req) => {
    if (isPublicRequest(req)) throw new HttpError(403, '看板仅限公司局域网访问');
    checkToken(req);
  });
  app.get('/', async () => boardData());
  app.get('/people', async () => peopleData());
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
