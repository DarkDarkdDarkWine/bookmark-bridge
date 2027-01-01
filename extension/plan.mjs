import { sameNode } from './model.mjs';

// 输入是已校验的扁平树，父在子前。只生成提案，绝不靠内容接管现有节点。
export function plan(snapshot, targets, state) {
  const byTarget = new Map(targets.map(n => [n.id, n]));
  const links = new Map(state.links.map(l => [l.source.id, l]));
  const planned = new Map();
  const key = (parentId, n) => JSON.stringify([parentId, n.title, n.url ?? null]);
  const counts = new Map();
  for (const n of snapshot.nodes) {
    const k = key(n.parentId, n);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }

  function decide(source, link, target) {
    const parent = planned.get(source.parentId);
    if (source.parentId !== null && (!parent || parent.kind === 'conflict')) {
      return ['conflict', '上级文件夹有冲突，整条分支暂停'];
    }
    if (link) {
      if (!target) return ['conflict', '目标已移出或删除，不自动补建'];
      if (!sameNode(target, link.target)) return ['conflict', '目标已被编辑或移动，保留本地版本'];
      if (link.source.parentId !== source.parentId) return ['conflict', '来源位置变化，需人工核对'];
      if (sameNode(source, link.source)) return ['keep', '与上次写入一致'];
      if (source.url === undefined || link.source.url === undefined) {
        return ['conflict', '文件夹改名或类型变化，需人工核对'];
      }
    }
    if (counts.get(key(source.parentId, source)) > 1) {
      return ['conflict', '来源中有同目录、同名且内容相同的项目，暂缓写入'];
    }
    // 尚未创建的父目录中不可能有本地项目。
    if (parent?.kind !== 'create') {
      const parentId = parent ? parent.target.id : null;
      const twin = targets.find(n => n.id !== target?.id && key(n.parentId, n) === key(parentId, source));
      if (twin) return ['conflict', '该目录已有相同项目，不接管也不新建', twin];
    }
    // 同一次提交可能解开别处的重名冲突。重放同版只能复查，不能触发第二批操作。
    if (state.head?.revision === snapshot.revision) {
      return ['conflict', '此版本已确认，需在新版本中重新评估'];
    }
    if (link) return ['update', '仅来源书签变化，确认后更新'];
    return ['create', source.url === undefined ? '新建文件夹' : '新建书签'];
  }

  for (const source of snapshot.nodes) {
    const link = links.get(source.id);
    const target = link && byTarget.get(link.target.id);
    const [kind, reason, collision] = decide(source, link, target);
    planned.set(source.id, { id: source.id, kind, reason, source, target, collision });
  }
  for (const { source, target } of state.links) {
    if (!planned.has(source.id)) {
      planned.set(source.id, {
        id: source.id, kind: 'missing', reason: '来源不再包含此项，不删除或补建',
        source, target: byTarget.get(target.id),
      });
    }
  }
  return [...planned.values()];
}
