// 物料类别：两层，写法 `大类_小类`，如 `电料类_断路器`。前后端共用。

/** 类别名：去掉首尾空白和多余空格；不能含 `_`（用作两层之间的分隔） */
export function cleanCategoryName(s) {
  return String(s ?? '').trim().replace(/\s+/g, ' ');
}

/**
 * 解析导入表里的类别文字 → { big, small }，没有类别返回 null。
 * - `大类_小类`：按第一个 `_` 拆开
 * - `专机件-锂业项目` 这种用短横线的：按第一个 `-` 拆开
 * - 只有一层的：小类补成“其他”
 * - Excel 的错误值（#N/A、#REF! 等）和空白：当成没有类别
 */
export function parseCategory(text) {
  const s = cleanCategoryName(text);
  if (!s || /^#[A-Z/0-9]+[!?]?$/i.test(s) || s === '[object Object]') return null;
  const sep = s.includes('_') ? '_' : s.includes('-') ? '-' : null;
  let big = s;
  let small = '其他';
  if (sep) {
    const i = s.indexOf(sep);
    big = cleanCategoryName(s.slice(0, i));
    small = cleanCategoryName(s.slice(i + 1).replace(/_/g, '-'));
  }
  if (!big) return null;
  return { big, small: small || '其他' };
}

export function categoryText(big, small) {
  return big && small ? `${big}_${small}` : '';
}

/** 把混有大类/小类 id 的负责范围转成展示文案：大类写大类名，小类写 `大类_小类` */
export function categoryLabels(tree, ids) {
  if (!tree?.length || !ids?.length) return [];
  const labelOf = new Map();
  for (const b of tree) {
    labelOf.set(b.id, b.name);
    for (const s of b.children || []) labelOf.set(s.id, `${b.name}_${s.name}`);
  }
  return ids.map((id) => labelOf.get(id)).filter(Boolean);
}
