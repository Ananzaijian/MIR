// 库位编码与仓库布局的纯函数，前后端共用。
//
// 库位编码照搬现场标签：
// - 货架区：`A033-04-05` = A 区、第 033 排、第 04 层、第 05 个架（排-层-架；层 01 是最下面一层）
// - 堆放区：`F32` = F 区第 32 号堆放位（没有货架和层，系统里当作 1 个货架、1 层）
// 区域名是 1 个字母。

const pad = (n, w) => String(n).padStart(w, '0');

/** 规范化区域名称：1 个字母 A～Z。格式不对返回 null。 */
export function normalizeAreaName(text) {
  if (text == null) return null;
  const s = String(text).trim().toUpperCase();
  return /^[A-Z]$/.test(s) ? s : null;
}

/** 区域排序：按字母 */
export function areaSort(name) {
  return String(name).charCodeAt(0) || 0;
}

/**
 * 解析库位编码。格式不对返回 null。
 * - `A033-04-05` → { kind:'rack', area:'A', row:33, level:4, shelf:5, shelfCode:'A033/05', code:'A033-04-05' }（排-层-架）
 * - `F32`        → { kind:'spot', area:'F', row:32, shelf:1, level:1, shelfCode:'F32', code:'F32' }
 * 容忍小写、空格、全角横线和不补零（`a109-1-1`）。
 */
export function parseLocation(text) {
  if (text == null) return null;
  const s = String(text).trim().toUpperCase().replace(/[－—–_]/g, '-').replace(/\s+/g, '');
  let m = /^([A-Z])(\d{1,3})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) {
    const [row, level, shelf] = [Number(m[2]), Number(m[3]), Number(m[4])];
    if (row < 1 || shelf < 1 || level < 1) return null;
    return { kind: 'rack', area: m[1], row, shelf, level, shelfCode: rackShelfCode(m[1], row, shelf), code: levelCode('rack', m[1], row, shelf, level) };
  }
  m = /^([A-Z])(\d{1,3})$/.exec(s);
  if (m) {
    const row = Number(m[2]);
    if (row < 1) return null;
    const code = spotCode(m[1], row);
    return { kind: 'spot', area: m[1], row, shelf: 1, level: 1, shelfCode: code, code };
  }
  return null;
}

/**
 * 货架在系统里的唯一键：`A033/05`（A033 排第 05 架）。只在库里区分货架用，不给人看；
 * 给人看的写法用 shelfLabel（“A033 排 05 架”），免得和库位编码 `A033-04-05` 混淆。
 */
export function rackShelfCode(area, row, shelf) {
  return `${area}${pad(row, 3)}/${pad(shelf, 2)}`;
}
/** 拆货架键：`A033/05` → { row: 'A033', shelf: '05' }；堆放位等不是这种写法的返回 null */
function parseShelfKey(code) {
  const m = /^([A-Z]\d{3})\/(\d{2})$/.exec(String(code || ''));
  return m ? { row: m[1], shelf: m[2] } : null;
}
/** 货架的显示名：`A033/05` → `A033 排 05 架`；堆放位原样（`F32`） */
export function shelfLabel(code) {
  const k = parseShelfKey(code);
  return k ? `${k.row} 排 ${k.shelf} 架` : String(code || '');
}
/** 货架在图上格子里的短写法：每排第一个架写排号，其余写架号 */
export function shelfShort(code) {
  const k = parseShelfKey(code);
  return !k ? String(code || '') : k.shelf === '01' ? k.row : k.shelf;
}
/** 库位（或货架）的显示写法：堆放位有名称时是“F38 · 卸货平台”；没有编码返回空串 */
export function locationText(code, name) {
  return code ? (name ? `${code} · ${name}` : code) : '';
}
export function spotCode(area, row) {
  return `${area}${pad(row, 2)}`;
}
/** 货架层的库位编码：排-层-架 */
export function levelCode(kind, area, row, shelf, level) {
  return kind === 'spot' ? spotCode(area, row) : `${area}${pad(row, 3)}-${pad(level, 2)}-${pad(shelf, 2)}`;
}
/** 排号的显示写法：货架区 `A109`，堆放区 `F32` */
export function rowLabel(kind, area, row) {
  return kind === 'spot' ? spotCode(area, row) : `${area}${pad(row, 3)}`;
}

const int = (v, d, min, max) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
};

/**
 * 默认分段：货架区排数多时折成 U 型——前一半一列从上往下，后一半另一列从下往上，
 * 两列的 01 号货架都靠中间通道；排数少就一列。堆放区每 10 个一列。
 */
export function defaultSegments(kind, rowFrom, rowTo) {
  const n = rowTo - rowFrom + 1;
  if (kind === 'spot') {
    const out = [];
    for (let a = rowFrom; a <= rowTo; a += 10) out.push({ from: a, to: Math.min(rowTo, a + 9), dir: 'down', start: 'left', rowGap: 'none', gapBefore: out.length ? 1 : 0, offset: 0 });
    return out;
  }
  if (n <= 12) return [{ from: rowFrom, to: rowTo, dir: 'down', start: 'left', rowGap: 'pair', gapBefore: 0, offset: 0 }];
  const mid = rowFrom + Math.ceil(n / 2) - 1;
  return [
    { from: rowFrom, to: mid, dir: 'down', start: 'right', rowGap: 'pair', gapBefore: 0, offset: 0 },
    { from: mid + 1, to: rowTo, dir: 'up', start: 'left', rowGap: 'pair', gapBefore: 2, offset: 0 },
  ];
}

/** 生成一份默认布局配置 */
export function defaultLayout(kind = 'rack', rowTo = 10, shelves = 4, levels = 4) {
  return normalizeLayout({ kind, rowFrom: 1, rowTo, shelves, levels });
}

/**
 * 规范化布局配置。
 * layout = {
 *   kind: 'rack' | 'spot',            // 货架区 / 堆放区
 *   rowFrom, rowTo,                    // 排号范围（堆放区是堆放位编号范围）
 *   shelves, levels,                   // 每排几个货架、每个货架几层（堆放区固定 1、1）
 *   overrides: [{ row, shelves, levels }],   // 个别排不一样
 *   segments: [{ from, to, dir: 'down'|'up', start: 'left'|'right', rowGap: 'pair'|'each'|'none', gapBefore, offset, shelves?, levels? }],
 *     // 每段一列，从左往右排；dir：排号从上往下还是从下往上；start：01 号货架在左边还是右边；
 *     // shelves / levels：这一列每排几个架、每个架几层（不填用区域的默认值），比如 U 型两列架数不同；
 *     // rowGap：pair 两排背靠背、每两排之间留通道，each 每排之间都留通道，none 不留；gapBefore：和左边一列之间空几格；offset：整列往下挪几格
 *   obstacles: [{ type: 'door'|'pillar'|'aisle'|'entrance', x, y, w, h, label }]   // entrance：看板小人进出这个区域的地方
 * }
 * 不在任何一段里的排，补在最右边一列。
 * 某一排的架数、层数：个别排单独设的 > 所在段设的 > 区域默认。
 */
export function normalizeLayout(raw) {
  const l = raw || {};
  const kind = l.kind === 'spot' ? 'spot' : 'rack';
  const rowFrom = int(l.rowFrom, 1, 1, 999);
  const rowTo = int(l.rowTo, rowFrom, rowFrom, Math.min(999, rowFrom + 299));
  const shelves = kind === 'spot' ? 1 : int(l.shelves, 4, 1, 20);
  const levels = kind === 'spot' ? 1 : int(l.levels, 4, 1, 12);
  const opt = (v, max) => (kind === 'spot' || v == null || v === '' ? null : int(v, null, 1, max));
  const taken = new Set();
  let segments = (Array.isArray(l.segments) && l.segments.length ? l.segments : defaultSegments(kind, rowFrom, rowTo))
    .map((s, i) => {
      let from = int(s.from, rowFrom, rowFrom, rowTo);
      let to = int(s.to, rowTo, rowFrom, rowTo);
      if (from > to) [from, to] = [to, from];
      return {
        from,
        to,
        dir: s.dir === 'up' ? 'up' : 'down',
        start: s.start === 'right' ? 'right' : 'left',
        rowGap: ['pair', 'each', 'none'].includes(s.rowGap) ? s.rowGap : kind === 'spot' ? 'none' : 'pair',
        gapBefore: int(s.gapBefore, i ? 1 : 0, 0, 20),
        offset: int(s.offset, 0, 0, 200),
        shelves: opt(s.shelves, 20),
        levels: opt(s.levels, 12),
      };
    })
    .filter((s) => {
      // 段之间不能重叠：后面的段去掉已经被占的排（只在两头裁剪，中间重叠的整段丢掉）
      while (s.from <= s.to && taken.has(s.from)) s.from++;
      while (s.to >= s.from && taken.has(s.to)) s.to--;
      if (s.from > s.to) return false;
      for (let r = s.from; r <= s.to; r++) if (taken.has(r)) return false;
      for (let r = s.from; r <= s.to; r++) taken.add(r);
      return true;
    });
  // 没被任何段包含的排：每个连续区间补一段，放在最右边
  let a = null;
  for (let r = rowFrom; r <= rowTo + 1; r++) {
    if (r <= rowTo && !taken.has(r)) a ??= r;
    else if (a != null) {
      segments.push({ from: a, to: r - 1, dir: 'down', start: 'left', rowGap: kind === 'spot' ? 'none' : 'pair', gapBefore: segments.length ? 1 : 0, offset: 0, shelves: null, levels: null });
      a = null;
    }
  }
  // 个别排：和所在段（或区域默认）一样的去掉
  const segOf = (row) => segments.find((s) => row >= s.from && row <= s.to);
  const seenRow = new Set();
  const overrides =
    kind === 'spot'
      ? []
      : (l.overrides || [])
          .map((o) => {
            const sg = segOf(int(o.row, 0, 0, 999));
            const [ds, dl] = [sg?.shelves ?? shelves, sg?.levels ?? levels];
            return { row: int(o.row, 0, 0, 999), shelves: int(o.shelves, ds, 1, 20), levels: int(o.levels, dl, 1, 12), ds, dl };
          })
          .filter((o) => o.row >= rowFrom && o.row <= rowTo && !seenRow.has(o.row) && seenRow.add(o.row) && (o.shelves !== o.ds || o.levels !== o.dl))
          .map(({ ds, dl, ...o }) => o)
          .sort((a, b) => a.row - b.row);
  const obstacles = (l.obstacles || []).map((o) => ({
    type: ['door', 'pillar', 'aisle', 'entrance'].includes(o.type) ? o.type : 'pillar',
    x: int(o.x, 0, -2, 400),
    y: int(o.y, 0, -2, 400),
    w: int(o.w, 1, 1, 400),
    h: int(o.h, 1, 1, 400),
    label: String(o.label || '').slice(0, 12),
  }));
  return { kind, rowFrom, rowTo, shelves, levels, overrides, segments, obstacles };
}

/** 某一排的货架数和层数：个别排单独设的 > 所在段设的 > 区域默认 */
export function rowShape(layout, row) {
  const o = layout.overrides.find((x) => x.row === row);
  if (o) return { shelves: o.shelves, levels: o.levels };
  const sg = layout.segments.find((s) => row >= s.from && row <= s.to);
  return { shelves: sg?.shelves ?? layout.shelves, levels: sg?.levels ?? layout.levels };
}

/**
 * 按布局算出所有货架的网格坐标。
 * 返回 [{ row, shelf, code, levels, gx, gy, facing }]，code 是货架的唯一键（货架区 `A109/01`，堆放区 `F32`）。
 */
export function computeShelves(rawLayout, area = 'A') {
  const l = normalizeLayout(rawLayout);
  const out = [];
  let x0 = 0;
  for (const seg of l.segments) {
    x0 += seg.gapBefore;
    const rows = [];
    for (let r = seg.from; r <= seg.to; r++) rows.push(r);
    if (seg.dir === 'up') rows.reverse();
    const width = Math.max(...rows.map((r) => rowShape(l, r).shelves));
    rows.forEach((row, p) => {
      let y, facing;
      if (seg.rowGap === 'pair') {
        y = 1 + p + Math.floor(p / 2); // 通道在每两排之间（最上面也留一条）
        facing = p % 2 === 0 ? 'N' : 'S';
      } else if (seg.rowGap === 'each') {
        y = 1 + 2 * p;
        facing = 'N';
      } else {
        y = p;
        facing = 'S';
      }
      const { shelves, levels } = rowShape(l, row);
      for (let k = 1; k <= shelves; k++) {
        out.push({
          row,
          shelf: k,
          code: l.kind === 'spot' ? spotCode(area, row) : rackShelfCode(area, row, k),
          levels,
          gx: seg.start === 'right' ? x0 + width - k : x0 + k - 1,
          gy: seg.offset + y,
          facing,
        });
      }
    });
    x0 += width;
  }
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

/**
 * 货架取货面那条深色边的矩形（画图用）。cell：一格多大；inset：货架离格子边多远；side：深色边两头缩进；thick：边的粗细（都按像素）。
 * facing：N 上、S 下、W 左、E 右（看板把长条区域横过来画时会出现 W/E）。
 */
export function edgeRect(s, cell, inset, side, thick) {
  const x0 = s.gx * cell, y0 = s.gy * cell;
  switch (s.facing) {
    case 'N': return { x: x0 + side, y: y0 + inset, w: cell - 2 * side, h: thick };
    case 'W': return { x: x0 + inset, y: y0 + side, w: thick, h: cell - 2 * side };
    case 'E': return { x: x0 + cell - inset - thick, y: y0 + side, w: thick, h: cell - 2 * side };
    default: return { x: x0 + side, y: y0 + cell - inset - thick, w: cell - 2 * side, h: thick };
  }
}

/**
 * 把一个区域逆时针转 90°（看板上把竖着的长条区域横过来画）：原来的上边转到左边。
 * shelves：[{ gx, gy, facing }]，obstacles：[{ x, y, w, h }]；返回转好的新数组。
 */
export function rotateArea(shelves, obstacles = []) {
  const b = layoutBounds(shelves, obstacles);
  const F = { N: 'W', W: 'S', S: 'E', E: 'N' };
  return {
    shelves: shelves.map((s) => ({ ...s, gx: s.gy, gy: b.maxX - 1 - s.gx + b.minX, facing: F[s.facing] || 'E' })),
    obstacles: obstacles.map((o) => ({ ...o, x: o.y, y: b.maxX - o.x - o.w + b.minX, w: o.h, h: o.w })),
  };
}

/**
 * 看板上怎么画这个区域：竖着的长条（高超过宽的 1.5 倍，如 A 区 109 排折成两列）逆时针转 90° 横过来画，
 * 原来的上边（入口那头）到左边。看板和后台布局预览共用这条规则。返回 { rotated, shelves, obstacles }。
 */
export function boardView(shelves, obstacles = []) {
  const b = layoutBounds(shelves, obstacles);
  if (b.h <= b.w * 1.5) return { rotated: false, shelves, obstacles };
  return { rotated: true, ...rotateArea(shelves, obstacles) };
}

// ---------- 堆放位名称 ----------
// 只有堆放区的堆放位可以有中文名（如 F38 叫“卸货平台”）。名称是中文，可以夹数字，最多 20 个字。
const NAME_RE = /^[\u4e00-\u9fff0-9]*[\u4e00-\u9fff][\u4e00-\u9fff0-9]*$/;
// 字母 + 数字，后面是（括号里的名称）或者直接跟着以中文开头的名称；名称再用 NAME_RE 检查
const NAMED_SPOT_RE = /^([A-Za-z])(\d{1,3})(?:\s*[（(]\s*([^（()）]+?)\s*[)）]|\s*([\u4e00-\u9fff][\u4e00-\u9fff0-9]*))$/;

/** 规范化堆放位名称：去掉首尾空格；空串表示没有名称；格式不对返回 null */
export function normalizeSpotName(text) {
  const s = String(text ?? '').trim();
  if (!s) return '';
  return s.length <= 20 && NAME_RE.test(s) ? s : null;
}

/**
 * 导入时认“字母 + 数字 + 中文”的堆放位写法，只认这三种（前后空格忽略）：
 *   `F38卸货平台`、`F38（卸货平台）`、`F38(卸货平台)`
 * 不带括号时名称必须以中文开头，并标 bare: true——这种写法分不清数字归谁（`F382号口` 是 F382 还是 F38 的“2号口”），
 * 导入时只认已经存在的堆放位，不拿它来扩区域。返回 parseLocation 的堆放位结果加 name（和 bare）；不是这种写法返回 null。
 * 带“X区_”前缀、短横线、字母后跟英文的都不认。
 */
export function parseNamedSpot(text) {
  if (text == null) return null;
  const s = String(text).trim();
  const m = NAMED_SPOT_RE.exec(s);
  if (!m) return null;
  const loc = parseLocation(`${m[1]}${m[2]}`);
  const name = normalizeSpotName(m[3] ?? m[4]);
  return loc && name ? { ...loc, name, bare: m[4] != null } : null;
}
