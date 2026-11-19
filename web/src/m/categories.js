// 手机端：类别树和“我负责的大类”，各页面共用一份。
import { reactive } from 'vue';
import { api } from '@/api';

export const cats = reactive({ tree: [], mine: [], loaded: false });

let loading = null;
export function loadCats(force = false) {
  if (cats.loaded && !force) return Promise.resolve(cats);
  if (!loading) {
    loading = Promise.all([api.get('/api/categories'), api.get('/api/my/categories')])
      .then(([tree, mine]) => {
        cats.tree = tree;
        cats.mine = mine;
        cats.loaded = true;
        return cats;
      })
      .finally(() => (loading = null));
  }
  return loading;
}

export async function saveMine(ids) {
  cats.mine = await api.put('/api/my/categories', { bigIds: ids });
  return cats.mine;
}

export const bigNames = (ids) => ids.map((id) => cats.tree.find((b) => b.id === id)?.name).filter(Boolean);
