import { normalizeNodes, requireThat, sameNode } from './model.mjs';

export const ROOTS = { source: '书签桥 · 来源测试', target: '书签桥 · 接收测试' };

function toNode(raw, rootId) {
  const { id, parentId, title, url } = raw;
  requireThat(raw.syncing === false && !raw.unmodifiable, '检测到同步、只读或未知状态，已暂停。');
  return { id, parentId: parentId === rootId ? null : parentId, title, ...(url === undefined ? {} : { url }) };
}

// 仅查询系统根的直接子项和保留名称，不读取整棵个人收藏树。
async function localParent(api) {
  const roots = await api.getChildren('0');
  const others = roots.filter(n => n.folderType === 'other' && !n.unmodifiable);
  requireThat(others.length === 1 && roots.every(n => n.syncing === false),
    '请使用新版桌面浏览器的未登录临时配置。无法确认是本地目录，或检测到账号同步。');
  return others[0].id;
}

async function reserved(api, parentId, copyTitle) {
  const names = copyTitle ? [copyTitle] : Object.values(ROOTS);
  const matches = await Promise.all(names.map(title => api.search({ title })));
  // 同名的普通子文件夹是有效内容，只有系统目录直属的文件夹才是候选根。
  return matches.flat().filter(n => n.url === undefined && n.parentId === parentId);
}

export async function createRoot(api, title, isCopy = false) {
  const parentId = await localParent(api);
  const matches = await reserved(api, parentId, isCopy ? title : undefined);
  requireThat(!matches.length, '已有同名测试目录。为防重复或误认领，请保留原目录，在全新配置中测试。');
  const root = await api.create({ parentId, title });
  requireThat(root.parentId === parentId && root.title === title && root.syncing === false, '新目录状态异常，停止写入。');
  return { id: root.id, title, parentId, dateAdded: root.dateAdded };
}

function checkRoot(actual, root) {
  requireThat(actual && sameNode(actual, root) && actual.dateAdded === root.dateAdded &&
    actual.syncing === false && !actual.unmodifiable, '测试根目录已移动、改名或被替换，已暂停。');
}

export async function readTree(api, root, isCopy = false) {
  requireThat(root.parentId === await localParent(api), '系统书签目录已变化，已暂停。');
  const matches = await reserved(api, root.parentId, isCopy ? root.title : undefined);
  requireThat(matches.length === 1, '测试根目录丢失或有多个副本，已暂停。');
  checkRoot(matches[0], root);
  const [tree] = await api.getSubTree(root.id);
  checkRoot(tree, root);
  const result = [];
  function visit(n) {
    result.push(toNode(n, root.id));
    for (const child of n.children ?? []) visit(child);
  }
  for (const child of tree.children ?? []) visit(child);
  return normalizeNodes(result);
}

export async function checkTree(api, root, expected, isCopy = false) {
  const live = await readTree(api, root, isCopy);
  const byId = new Map(expected.map(n => [n.id, n]));
  requireThat(expected.length === live.length && live.every(n => sameNode(n, byId.get(n.id))),
    '书签在预览后发生了变化，写入停止。请核对目录和备份。');
}

export async function writeNode(api, root, source, parentId, current) {
  const data = { title: source.title };
  if (source.url !== undefined) data.url = source.url;
  const changes = current && Object.fromEntries(Object.entries(data).filter(([k, v]) => current[k] !== v));
  const result = current
    ? await api.update(current.id, changes)
    : await api.create({ ...data, parentId: parentId ?? root.id });
  const node = toNode(result, root.id);
  requireThat(sameNode(node, { ...data, parentId, id: current?.id ?? node.id }), '浏览器保存的内容与预览不符，已暂停。');
  return node;
}

// 合成种子和恢复都只能写到刚创建的空目录，所有本地 id 由浏览器分配。
export async function populate(api, root, nodes, isCopy = false) {
  const ids = new Map([[null, null]]);
  const expected = [];
  for (const n of nodes) {
    await checkTree(api, root, expected, isCopy);
    const target = await writeNode(api, root, n, ids.get(n.parentId));
    ids.set(n.id, target.id);
    expected.push(target);
  }
  await checkTree(api, root, expected, isCopy);
}
