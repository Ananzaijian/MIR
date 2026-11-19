// 手机端离线资料包：巡检员有网时在后台下载，进了没网的库区后，找物料、按库位找、看“今天巡过没”都用它。
// 全部物料约 1.7 万种，物料按列表（数组）给，省掉每条重复的字段名。
import { getSettings } from './db.js';
import { currentRows } from './service.js';
import { listFloors, areaLevels } from './warehouse.js';
import { categoryTree, userBigIds } from './categories.js';
import { rowLabel, shelfLabel, locationText } from '../../shared/layout.js';

/** materials 每一行的列，顺序和 MATERIAL_ROW 一致（手机端按这个解开） */
export const MATERIAL_ROW = ['id', 'code', 'name', 'spec', 'unit', 'remark', 'levelId', 'categoryId', 'lastAt', 'lastUserId', 'lastUser', 'myRejected'];

export function offlineBundle(userId, now = Date.now()) {
  // 区域 → 排 → 货架 → 层（不带状态，状态在手机上按物料算）
  const floors = listFloors().map((f) => {
    const kind = f.layout.kind;
    const rows = [...Map.groupBy(areaLevels(f.id), (l) => l.row)].map(([row, lv]) => ({
      row,
      label: rowLabel(kind, f.name, row),
      name: lv[0].shelfName || '',
      shelves: [...Map.groupBy(lv, (l) => l.shelfId)].map(([id, ls]) => ({
        id,
        shelf: ls[0].shelf,
        code: kind === 'spot' ? locationText(ls[0].code, ls[0].shelfName) : shelfLabel(ls[0].shelfCode),
        name: ls[0].shelfName || '',
        levels: ls.map((l) => ({ id: l.id, level: l.level, code: l.code })),
      })),
    }));
    return { id: f.id, name: f.name, kind, rows };
  });
  // 红色（待重交）只算本人的，和在线时一致
  const materials = currentRows({ rejectedOf: userId }).map((m) => [m.id, m.code, m.name, m.spec, m.unit, m.remark, m.levelId, m.categoryId, m.lastAt, m.lastUserId, m.lastUser, m.rejected]);
  return {
    at: now,
    overdueDays: getSettings().overdue_days,
    categories: categoryTree().map(({ users, ...b }) => b),
    mine: userBigIds(userId),
    floors,
    columns: MATERIAL_ROW,
    materials,
  };
}
