import { planDelta, remember } from './plan.mjs';
import { hash } from './packet.mjs';

// 调用方用同一个 Web Lock 串行执行。这里始终只创建新节点。
const labels = new Map([['other', '其他书签'], ['bookmarks-bar', '书签栏'], ['mobile', '移动书签']]);
const prefix = '书签桥 · Edge ';
const interrupted = '上次写入中断，请先核对备份与已写入目录，已暂停后续导入。';
const changed = '书签或同步状态已变化。请核对写前备份及新增目录。';
function check(condition, message = changed) {
  if (!condition) throw new Error(message);
}

// 保留节点 ID、顺序和同步状态进行整树复查。主动忽略会随访问、创建子项改变的时间戳。
function inspect(raw) {
  const ids = new Set();
  function visit(n, parentId, depth) {
    check(depth <= 82 && typeof n?.id === 'string' && n.id && !ids.has(n.id) &&
      n.parentId === parentId && typeof n.title === 'string');
    ids.add(n.id);
    const { id, title, url, folderType, unmodifiable, syncing } = n;
    const item = { id, parentId, title, url, folderType, unmodifiable, syncing };
    if (url === undefined) {
      check(Array.isArray(n.children));
      item.children = n.children.map(child => visit(child, id, depth + 1));
    } else check(typeof url === 'string' && n.children === undefined);
    return item;
  }
  check(Array.isArray(raw) && raw.length === 1);
  const root = visit(raw[0], undefined, 0);
  check(root.id === '0' && root.children);
  const others = root.children.filter(n => n.folderType === 'other');
  const [other] = others;
  check(others.length === 1 && other.children && !other.unmodifiable && typeof other.syncing === 'boolean',
    '无法确定唯一可写的「其他书签」及其同步状态，已暂停。');
  const target = root.children.map(n => ({ ...n, title: labels.get(n.folderType) ?? n.title }));
  return { root, other, target, ids };
}

async function review({ bookmarks, storage: { local } }, source) {
  const input = structuredClone(source);
  const { macReceiver: state } = await local.get('macReceiver');
  check(!state?.pending, interrupted);
  const raw = await bookmarks.getTree();
  const { root, other, target, ids } = inspect(raw);
  const { id, syncing } = other;
  if (state === undefined) {
    function legacy(items) {
      return items.some(n => n.children && (n.title.startsWith(prefix) || legacy(n.children)));
    }
    check(!legacy(target) &&
      !Object.keys(await local.get(null)).some(k => k.startsWith('macBackup:')),
      '找到了旧批次，但缺少同步记录。请先核对原始配置，勿重复导入。');
  } else {
    check(state?.version === 1 && state.id === id && state.syncing === syncing && Array.isArray(state.previous),
      '本地记录或目标系统目录已变化，已停止写入。');
  }
  const previous = state?.previous ?? [];
  const plan = planDelta(input, target, previous);
  check(plan.selected.every(n => n.path.length + 2 <= 80),
    '新增后目录过深，请缩小来源范围。');
  const token = await hash(JSON.stringify([input, root, previous, plan.selected]));
  const folder = prefix + token.slice(0, 12);
  check(!other.children.some(n => n.title === folder), '目标已有同名批次，已停止。');
  return { raw, root, other, ids, previous, result: { ...plan, token, folder, syncing } };
}

export async function preview(api, source) {
  return (await review(api, source)).result;
}

export async function apply(api, source, token) {
  const { bookmarks, storage: { local } } = api;
  const { raw, root, other, ids, previous, result } = await review(api, source);
  check(result.token === token, '预览已过期，请重新检查来源与目标。');
  const { selected, folder, tree, syncing } = result;
  if (!selected.length) return { added: 0 };

  const key = 'macBackup:' + token;
  check(!(await local.get(key))[key], '已有相同批次的备份，请先核对原始配置。');
  const backup = { format: 'bookmark-bridge/mac-backup/1', time: Date.now(), tree: raw, selected, folder };
  const state = { version: 1, id: other.id, syncing, previous };
  await local.set({ [key]: backup, macReceiver: { ...state, pending: token } });
  check((await local.get(key))[key]?.folder === folder, '无法确认写前备份，已停止。');

  async function verify() {
    check((await local.get('macReceiver')).macReceiver?.pending === token, interrupted);
    const live = inspect(await bookmarks.getTree());
    check(JSON.stringify(live.root) === JSON.stringify(root));
  }
  async function append(parent, { title, url, children }) {
    await verify();
    const parentId = parent.id;
    const data = { parentId, title, index: parent.children.length };
    if (url !== undefined) data.url = url;
    const created = await bookmarks.create(data);
    const { id } = created;
    check(typeof id === 'string' && id && !ids.has(id) && created.parentId === parentId &&
      created.title === title && created.syncing === syncing && !created.unmodifiable && !created.folderType);
    ids.add(id);
    // Chrome 可能规范化主机名、默认端口及根路径。仅允许 URL.href 等价。
    const stored = created.url;
    check(url === undefined ? stored === undefined :
      typeof stored === 'string' && new URL(stored).href === new URL(url).href);
    const node = { id, parentId, title, url: stored, syncing };
    parent.children.push(node);
    if (children) {
      node.children = [];
      for (const child of children) await append(node, child);
    }
  }
  await append(other, { title: folder, children: tree });
  await verify();
  await local.set({ macReceiver: { ...state, previous: remember(previous,result.rows), pending: null } });
  return { added: selected.length };
}
