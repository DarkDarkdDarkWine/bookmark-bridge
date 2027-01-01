import { hash, project } from './packet.mjs';

const format = 'bookmark-bridge/mac-scope/1';
const bar = '书签栏';
const nameOf = n => n.title.trim().normalize('NFC');
const digest = value => hash(JSON.stringify(value));

function requireScope(ok, message = '发布范围或书签身份发生变化，请重新核对选择。') {
  if (!ok) throw new Error(message);
}

function toolbar(tree) {
  const roots = project(tree).filter(n => nameOf(n) === bar);
  requireScope(roots.length === 1 && roots[0].title === bar && roots[0].children,
    '无法确定唯一的书签栏，已暂停发布。');
  return roots[0].children;
}

async function describe(nodes, indexes) {
  requireScope(Array.isArray(indexes) && indexes.length > 0 && indexes.length <= nodes.length,
    '请明确选择书签栏中的项目。');
  const order = [...indexes];
  requireScope(new Set(order).size === order.length &&
    order.every(i => Number.isSafeInteger(i) && i >= 0 && i < nodes.length),
    '选择下标重复或超出书签栏范围。');
  order.sort((a, b) => a - b);

  // 同名按组核对原位置及完整内容。普通文件夹只绑定标题及类型，允许子树增量。
  const peers = new Map();
  for (const [i, node] of nodes.entries()) {
    const name = nameOf(node);
    if (!peers.has(name)) peers.set(name, []);
    peers.get(name).push([i, node]);
  }
  const groups = new Map();
  const selections = [];
  for (const index of order) {
    const node = nodes[index];
    const type = node.children ? 'folder' : 'bookmark';
    requireScope(node.children || node.url, '选中书签缺少可核对的完整网址。');
    const name = nameOf(node), group = peers.get(name);
    let identity = node.children ? node.title : node;
    if (group.length > 1) {
      if (!groups.has(name)) {
        const counts = new Map();
        for (const [, sibling] of group) {
          const text = JSON.stringify(sibling);
          counts.set(text, (counts.get(text) ?? 0) + 1);
        }
        groups.set(name, { counts, signature: await digest(group) });
      }
      const { counts, signature } = groups.get(name);
      requireScope(counts.get(JSON.stringify(node)) === 1, '同名项目内容完全相同，无法确认选择。');
      identity = { signature };
    }
    const fingerprint = await digest([format, bar, index, type, identity]);
    selections.push({ index, type, fingerprint });
  }
  return { format, selections, fingerprint: await digest(selections) };
}

export async function makeScope(tree, indexes) {
  return describe(toolbar(tree), indexes);
}

function fields(item, keys) {
  return item && typeof item === 'object' && !Array.isArray(item) &&
    Object.keys(item).length === keys.length && keys.every(k => Object.hasOwn(item, k));
}

export async function applyScope(tree, scope) {
  const nodes = toolbar(tree);
  const saved = structuredClone(scope);
  requireScope(fields(saved, ['format', 'selections', 'fingerprint']) &&
    saved.format === format && Array.isArray(saved.selections));
  const indexes = saved.selections.map(item => {
    requireScope(fields(item, ['index', 'type', 'fingerprint']));
    return item.index;
  });
  const current = await describe(nodes, indexes);
  requireScope(current.fingerprint === saved.fingerprint &&
    current.selections.every(({ index, type, fingerprint }, i) => {
      const expected = saved.selections[i];
      return index === expected.index && type === expected.type && fingerprint === expected.fingerprint;
    }));
  return [{ title: bar, children: indexes.map(i => nodes[i]) }];
}
