// 手机端：类别树和“我负责的类别（大类/小类）”，各页面共用一份。
// 有网时从服务器取；没网时用离线资料包里的那份。
import { reactive } from 'vue';
import { api } from '@/api';
import { loadBundle, categoriesOf, mineOf, setMine } from './offline/bundle.js';
import { categoryLabels } from '@shared/category.js';

export const cats = reactive({ tree: [], mine: [], loaded: false });

let loading = null;
export function loadCats(force = false) {
  if (cats.loaded && !force) return Promise.resolve(cats);
  if (!loading) {
    loading = Promise.all([api.get('/api/categories', undefined, { timeout: 15000 }), api.get('/api/my/categories', undefined, { timeout: 15000 })])
      .then(([tree, mine]) => {
        cats.tree = tree;
        cats.mine = mine;
        setMine(mine);
        cats.loaded = true;
        return cats;
      })
      .catch(async (e) => {
        await loadBundle();
        if (!categoriesOf().length) throw e;
        cats.tree = categoriesOf();
        cats.mine = mineOf();
        cats.loaded = true;
        return cats;
      })
      .finally(() => (loading = null));
  }
  return loading;
}

/** 改我负责的类别：要联网 */
export async function saveMine(ids) {
  cats.mine = await api.put('/api/my/categories', { categoryIds: ids });
  setMine(cats.mine);
  return cats.mine;
}

export const mineLabels = (ids) => categoryLabels(cats.tree, ids);
