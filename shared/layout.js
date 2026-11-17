// 库位编码与仓库布局的纯函数，前后端共用。

/**
 * 规范化区域名称：1～4 位字母或数字，如 A、B、1F、2F、B1。
 * 楼层写法 `02F` 规范成 `2F`，`0F` 不合法。格式不对返回 null。
 */
export function normalizeAreaName(text) {
  if (text == null) return null;
  const s = String(text).trim().toUpperCase();
  if (!/^[A-Z0-9]{1,4}$/.test(s)) return null;
  const f = /^(\d+)F$/.exec(s);
  if (f) return Number(f[1]) < 1 ? null : `${Number(f[1])}F`;
  return s;
}

/** 区域排序：楼层（1F、2F…）按数字在前，其他名称排在后面（同为 1000 时再按名称排） */
export function areaSort(name) {
  const f = /^(\d+)F$/.exec(String(name));
  return f ? Number(f[1]) : 1000;
}

/** 解析库位编码，如 `2F-A03-2` → { floor:'2F', row:'A', idx:3, level:2, shelf:'A03' }，区域也可以是字母，如 `A-B03-2`；格式不对返回 null */
export function parseLocation(text) {
  if (text == null) return null;
  const s = String(text).trim().toUpperCase().replace(/[－—–_]/g, '-').replace(/\s+/g, '');
  const m = /^([A-Z0-9]{1,4})-([A-Z])(\d{1,3})-(\d{1,2})$/.exec(s);
  if (!m) return null;
  const floor = normalizeAreaName(m[1]);
  const idx = Number(m[3]);
  const level = Number(m[4]);
  if (!floor || idx < 1 || level < 1) return null;
  return { floor, row: m[2], idx, level, shelf: shelfCode(m[2], idx) };
}

export function shelfCode(row, idx) {
  return `${row}${String(idx).padStart(2, '0')}`;
}

export function locationCode(floor, row, idx, level) {
  return `${floor}-${shelfCode(row, idx)}-${level}`;
}

export function rowLetter(i) {
  return String.fromCharCode(65 + i);
}

/** 生成一份默认布局配置 */
export function defaultLayout(rows = 4, perRow = 8, levels = 4) {
  return normalizeLayout({ rowCount: rows, perRow, levels, rows: [], colGaps: [], obstacles: [] });
}

/**
 * 规范化布局配置。
 * layout = {
 *   rowCount, perRow, levels,
 *   rows: [{ count, offset, facing: 'N'|'S', gapBefore }],   // 每排可单独设置
 *   colGaps: [4],                                            // 在第 N 个货架之后留一格纵向通道
 *   obstacles: [{ type: 'door'|'pillar'|'aisle'|'entrance', x, y, w, h, label }]   // entrance：看板小人进出这层的地方
 * }
 */
export function normalizeLayout(raw) {
  const l = raw || {};
  const int = (v, d, min, max) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
  };
  const rowCount = int(l.rowCount, 4, 1, 26);
  const perRow = int(l.perRow, 8, 1, 60);
  const levels = int(l.levels, 4, 1, 12);
  const rows = [];
  for (let i = 0; i < rowCount; i++) {
    const r = (l.rows && l.rows[i]) || {};
    rows.push({
      count: int(r.count, perRow, 1, 60),
      offset: int(r.offset, 0, 0, 60),
      facing: r.facing === 'N' ? 'N' : 'S',
      // 默认每两排背靠背，中间留一格通道
      gapBefore: int(r.gapBefore, i > 0 && i % 2 === 0 ? 1 : 0, 0, 10),
    });
  }
  const colGaps = [...new Set((l.colGaps || []).map((n) => int(n, 0, 0, 60)).filter((n) => n > 0))].sort((a, b) => a - b);
  const obstacles = (l.obstacles || [])
    .map((o) => ({
      type: ['door', 'pillar', 'aisle', 'entrance'].includes(o.type) ? o.type : 'pillar',
      x: int(o.x, 0, -2, 80),
      y: int(o.y, 0, -2, 80),
      w: int(o.w, 1, 1, 80),
      h: int(o.h, 1, 1, 80),
      label: String(o.label || '').slice(0, 12),
    }));
  return { rowCount, perRow, levels, rows, colGaps, obstacles };
}

/** 按布局算出所有货架的网格坐标 */
export function computeShelves(rawLayout) {
  const l = normalizeLayout(rawLayout);
  const out = [];
  let gy = 0;
  l.rows.forEach((r, i) => {
    gy += r.gapBefore;
    const row = rowLetter(i);
    for (let n = 1; n <= r.count; n++) {
      const gaps = l.colGaps.filter((g) => g < n).length;
      out.push({ row, idx: n, code: shelfCode(row, n), gx: r.offset + (n - 1) + gaps, gy, facing: r.facing });
    }
    gy += 1;
  });
  return out;
}

/** 布局外框（含障碍物），用于绘图 */
export function layoutBounds(shelves, obstacles = []) {
  let minX = 0, minY = 0, maxX = 1, maxY = 1;
  for (const s of shelves) {
    maxX = Math.max(maxX, s.gx + 1);
    maxY = Math.max(maxY, s.gy + 1);
  }
  for (const o of obstacles) {
    minX = Math.min(minX, o.x);
    minY = Math.min(minY, o.y);
    maxX = Math.max(maxX, o.x + o.w);
    maxY = Math.max(maxY, o.y + o.h);
  }
  return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY };
}
