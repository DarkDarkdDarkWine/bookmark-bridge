import { BACKUP, SNAPSHOT, checkCapacity, normalizeNodes, readSnapshot, readBackup, requireThat } from './model.mjs';
import { createRoot, populate, checkTree, readTree, ROOTS, writeNode } from './workspace.mjs';
import { plan } from './plan.mjs';
import { sample } from './sample.mjs';

const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const writable = op => op.kind === 'create' || op.kind === 'update';

// 视图层用同源 Web Lock 串行调用，测试时可注入内存实现。
export function bridge({ bookmarks: api, storage: { local } }) {
  async function status() {
    return (await local.get('state')).state;
  }

  async function bound(role) {
    const state = await status();
    requireThat(state?.role === role && state.root.title === ROOTS[role], '当前配置角色不匹配。请刷新页面。');
    return state;
  }

  async function save(next, extra = {}) {
    await local.set({ ...extra, state: { ...next, stamp: crypto.randomUUID() } });
  }

  async function setup(role) {
    requireThat(['source', 'target'].includes(role) && !await status(), '已初始化或角色无效，请刷新。');
    const root = await createRoot(api, ROOTS[role]);
    if (role === 'source') {
      await populate(api, root, normalizeNodes(sample));
      await save({ role, root, sourceId: crypto.randomUUID(), revision: 0 });
    } else {
      await save({ role, root, links: [], head: null });
    }
  }

  async function sourcePreview() {
    const state = await bound('source');
    const nodes = await readTree(api, state.root);
    return readSnapshot({ format: SNAPSHOT, sourceId: state.sourceId, revision: state.revision + 1, nodes });
  }

  async function publish(preview) {
    const next = await sourcePreview();
    requireThat(equal(next, preview), '来源或版本已变化，请刷新预览。');
    const state = await bound('source');
    await save({ ...state, revision: next.revision });
    return next;
  }

  async function preview(raw) {
    const state = await bound('target');
    requireThat(!state.pending, '上次写入中断。已锁定导入，请导出备份并在新测试配置中恢复副本。');
    const snapshot = readSnapshot(raw);
    const { head } = state;
    if (head) {
      requireThat(head.sourceId === snapshot.sourceId, '来源不同。当前目录只接受首次确认的来源。');
      requireThat(snapshot.revision >= head.revision, '快照早于已确认的版本，拒绝回退。');
      requireThat(snapshot.revision !== head.revision || equal(readSnapshot(head), snapshot),
        '同一版本出现不同内容，请回到发布端核对。');
    }
    const targets = await readTree(api, state.root);
    const actions = plan(snapshot, targets, state);
    const writes = actions.filter(writable);
    checkCapacity(targets, writes);
    return { stamp: state.stamp, snapshot, targets, actions, count: writes.length,
      needsConfirm: !!writes.length || snapshot.revision !== head?.revision };
  }

  async function apply(review) {
    // 不信任 UI 传来的动作和目标 id。锁内重读，重算整份预览。
    const fresh = await preview(review.snapshot);
    requireThat(fresh.stamp === review.stamp && equal(fresh.targets, review.targets) &&
      equal(fresh.actions, review.actions), '预览已过期，请重新选择快照。');
    if (!fresh.needsConfirm) return { count: 0 };
    const state = await bound('target');
    const { snapshot, targets, actions, count } = fresh;
    if (!count) {
      await save({ ...state, head: snapshot });
      return { count: 0 };
    }
    const links = new Map(state.links.map(l => [l.source.id, l]));
    const expected = new Map(targets.map(n => [n.id, n]));
    const backup = { format: BACKUP, id: crypto.randomUUID(), time: Date.now(), nodes: targets };
    // 同次持久化写前内容与中断标记。未成功则不会调用书签写接口。
    await save({ ...state, pending: backup.id }, { ['backup:' + backup.id]: backup });
    for (const op of actions.filter(writable)) {
      const { source, target } = op;
      const parentId = source.parentId === null ? null : links.get(source.parentId).target.id;
      await checkTree(api, state.root, [...expected.values()]);
      const saved = await writeNode(api, state.root, source, parentId, target);
      expected.set(saved.id, saved);
      links.set(source.id, { source, target: saved });
    }
    await checkTree(api, state.root, [...expected.values()]);
    await save({ ...state, head: snapshot, links: [...links.values()] });
    return { count, backup };
  }

  async function backups() {
    return Object.entries(await local.get(null))
      .filter(([key]) => key.startsWith('backup:'))
      .map(([, b]) => readBackup(b)).sort((a, b) => b.time - a.time);
  }

  async function restore(raw) {
    await bound('target');
    const backup = readBackup(raw);
    requireThat(backup.nodes.length, '该备份是空目录，无需还原。');
    const title = '书签桥 · 恢复 ' + backup.id;
    const root = await createRoot(api, title, true);
    await populate(api, root, backup.nodes, true);
    return title;
  }

  return { status, setup, sourcePreview, publish, preview, apply, backups, restore };
}
