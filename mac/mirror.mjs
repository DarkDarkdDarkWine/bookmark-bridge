// 仅供用户明确确认的一次性整库替换。调用方与增量写入共用同一 Web Lock。
// 树相等时不写。书签 API 没有事务，失败后保留备份和 pending，禁止自动重试。
import {hash, project} from './packet.mjs';
import {entries, totals} from './native.mjs';
import {planDelta, remember} from './plan.mjs';

const labels = new Map([['bookmarks-bar', '书签栏'], ['other', '其他书签'], ['mobile', '移动书签']]);
const changed = '书签或账号同步状态发生变化，已停止。请检查本次备份及现场。';
const interrupted = '上次写入中断，请先核对本机记录与备份。';
const invalidRoot = '无法确定唯一、可写且同步状态一致的 Chrome 系统目录。';
const prefix = /^书签桥\s*·\s*Edge/;
const packed = JSON.stringify;

function check(ok, message = changed) {
  if (!ok) throw new Error(message);
}

// Chrome storage.local 回读时可能改变对象字段顺序。数组顺序必须完全保留。
const stable = value => packed(value, (_, item) =>
  item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(k => [k, item[k]]))
    : item);

function inspect(raw) {
  check(Array.isArray(raw) && raw.length === 1 && raw[0]?.id === '0', invalidRoot);
  const ids = new Set(), system = new Map();
  function visit(node, parentId, depth, index) {
    check(depth <= 81 && typeof node?.id === 'string' && node.id && !ids.has(node.id) &&
      typeof node.title === 'string' && node.parentId === parentId);
    const {id, title, url, syncing, folderType, dateAdded} = node;
    ids.add(id);
    check(node.unmodifiable === undefined, 'Chrome 中有受管理的书签，已暂停整库替换。');
    if (depth === 1) {
      check(labels.has(folderType) && !system.has(folderType), invalidRoot);
    } else check(folderType === undefined, invalidRoot);
    if (depth > 0) check(typeof syncing === 'boolean', invalidRoot);
    if (depth > 1 && node.index !== undefined) check(index === node.index);
    const copy = {id, parentId, title, url, syncing, folderType, dateAdded};
    if (url === undefined) {
      check(Array.isArray(node.children));
      copy.children = node.children.map((child, i) => visit(child, id, depth + 1, i));
    } else check(depth > 1 && typeof url === 'string' && node.children === undefined);
    if (depth === 1) system.set(folderType, copy);
    return copy;
  }
  const root = visit(raw[0], undefined, 0);
  const bar = system.get('bookmarks-bar'), other = system.get('other');
  check(bar && other, invalidRoot);
  const roots = [...labels.keys()].map(type => system.get(type)).filter(Boolean);
  function checkSync(node) {
    check(node.syncing === bar.syncing, invalidRoot);
    node.children?.forEach(checkSync);
  }
  roots.forEach(checkSync);
  return {root, roots, bar, other, ids};
}

function view(roots) {
  return project(roots.map(node => ({title: labels.get(node.folderType), children: node.children})));
}

function validate(tree, incoming, previous = []) {
  const all = entries(tree);
  check(!all.some(n => /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(n.title) ||
    (incoming && !n.title.trim())), '书签或目录标题无法安全复制。');
  // 复用增量检查中的网址安全规则和历史校验，不按增量结论筛选整库副本。
  const {counts} = planDelta(tree, [], previous);
  check(counts.unsupported === 0, '有无法安全复制或恢复的条目，已停止整库替换。');
  const books = all.filter(n => !n.folder);
  const urls = new Set(books.map(n => n.url));
  if (incoming) {
    check(books.length && urls.size === books.length, 'Edge 中没有可用书签或存在重复网址。');
    check(!all.some(n => n.folder && prefix.test(n.title)), 'Edge 中出现接收目录，可能发生回流。');
  }
  const stats = totals(tree);
  stats.folders -= tree.length;
  return {urls, stats, books};
}

async function review({bookmarks, storage: {local}}, source) {
  const input = project(source);
  check(input.length === 1 && input[0]?.title === '书签栏' && input[0].children?.length,
    '整库替换需要一份完整的 Edge 书签栏快照。');
  const incoming = validate(input, true);
  const {macReceiver: state} = await local.get('macReceiver');
  check(!state?.pending, interrupted);
  const raw = structuredClone(await bookmarks.getTree());
  const live = inspect(raw);
  const {root, roots, bar, other} = live;
  const beforeTree = view(roots);
  if (state === undefined) {
    check(!entries(beforeTree).some(n => n.folder && prefix.test(n.title)) &&
      !Object.keys(await local.get(null)).some(k => k.startsWith('macBackup:')),
      '发现旧批次但缺少接收记录。请核对原配置和备份。');
  } else {
    check(state?.version === 1 && state.id === other.id && state.syncing === other.syncing &&
      Array.isArray(state.previous), '接收记录或系统目录发生变化。');
  }
  const current = validate(beforeTree, false, state?.previous);
  const afterTree = [input[0], ...beforeTree.slice(1).map(n => ({title: n.title, children: []}))];
  const token = await hash(stable(['chrome-mirror/1', root, input, state]));
  const missing = (a, b) => [...a].filter(url => !b.has(url)).length;
  const result = {
    token, syncing: bar.syncing, identical: packed(beforeTree) === packed(afterTree),
    before: current.stats, after: incoming.stats,
    onlyTarget: missing(current.urls, incoming.urls), onlySource: missing(incoming.urls, current.urls),
    beforeTree, afterTree,
  };
  return {raw, live, state, result, books: incoming.books};
}

export async function previewMirror(api, source) {
  return (await review(api, source)).result;
}

// backup 必须核验外部备份并明确返回 true。调用方另行核验选中的快照、预览时效及用户确认。
export async function applyMirror(api, source, token, backup) {
  const {bookmarks, storage: {local}} = api;
  const {raw, live, state, result, books} = await review(api, source);
  const {root, roots, bar, other, ids} = live;
  const {identical, before, after, afterTree, syncing} = result;
  check(token === result.token, '整库预览已过期，请重新核对来源和目标。');
  if (identical) return {added: 0, removed: 0, identical};
  const key = 'macBackup:' + token;
  const archive = {format: 'bookmark-bridge/mac-backup/1', time: Date.now(),
    tree: raw, folder: 'Chrome 整库替换前', token};
  const pending = {version: 1, id: other.id, syncing, previous: state?.previous ?? [], pending: token};
  check(typeof backup === 'function' && (await backup(structuredClone(archive))) === true,
    '未能核验独立备份，未开始替换。');
  check((await local.get(key))[key] === undefined, '该批次已有备份，请先核对历史。');
  check(stable((await local.get('macReceiver')).macReceiver) === stable(state), changed);
  check(packed(inspect(await bookmarks.getTree()).root) === packed(root));
  const saved = stable(archive), lock = stable(pending);
  await local.set({[key]: archive, macReceiver: pending});
  async function verify() {
    check(stable((await local.get(key))[key]) === saved, '写前备份校验失败，操作已暂停。');
    check(stable((await local.get('macReceiver')).macReceiver) === lock, interrupted);
    const current = inspect(await bookmarks.getTree());
    check(packed(current.root) === packed(root));
    return current;
  }

  // 先把完整新树追加到书签栏末尾。保留旧树及其每一个原始 ID，直至全部新内容核验通过。
  const oldCounts = roots.map(parent => parent.children.length);
  async function append(parent, item) {
    await verify();
    const {title, url, children} = item;
    const data = {parentId: parent.id, title, index: parent.children.length};
    if (url !== undefined) data.url = url;
    const created = await bookmarks.create(data);
    check(typeof created?.id === 'string' && created.id && !ids.has(created.id) &&
      created.parentId === parent.id && created.syncing === syncing && created.title === title &&
      created.url === url && created.folderType === undefined && created.unmodifiable === undefined);
    const {id, parentId, dateAdded} = created;
    ids.add(id);
    const node = {id, parentId, title, url, syncing, folderType: undefined, dateAdded};
    parent.children.push(node);
    if (children) {
      node.children = [];
      for (const child of children) await append(node, child);
    }
  }
  for (const node of afterTree[0].children) await append(bar, node);
  const staged = (await verify()).bar.children.slice(oldCounts[0]);
  check(packed(project(staged)) === packed(afterTree[0].children), '新书签核对失败，旧书签全部保留。');

  // 仅删除原树中明确识别的书签及已空目录。并发添加的子节点会阻止向上删除。
  async function drop(parent, index) {
    const node = parent.children[index];
    if (node.children) {
      for (let i = node.children.length - 1; i >= 0; i--) await drop(node, i);
    }
    await verify();
    await bookmarks.remove(node.id);
    parent.children.splice(index, 1);
  }
  for (const [j, parent] of roots.entries()) {
    for (let i = oldCounts[j] - 1; i >= 0; i--) await drop(parent, i);
  }
  check(packed(view((await verify()).roots)) === packed(afterTree), '整库替换完成后核对失败，请保留现场。');
  const completed = {...pending, previous: remember(pending.previous, books), pending: null};
  const finalState = stable(completed);
  await local.set({macReceiver: completed});
  check(stable((await local.get('macReceiver')).macReceiver) === finalState, '接收记录核验失败。');
  return {added: after.books, removed: before.books, identical};
}
