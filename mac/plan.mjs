// 只提出新增。导出文件没有稳定 ID，不能靠同址、同名或文本路径认领已有书签。
const validTitle = title => typeof title === 'string' && title.trim() !== '' &&
  !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(title);

function address(raw) {
  let url;
  try { url = new URL(raw); } catch { return {}; }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return {};
  // URL 构造器会容忍部分畸形输入。它们可以阻止同址新增，但本身不得写入。
  const safe = /^https?:\/\/[^/@?#\\]+(?:[/?#]|$)/i.test(raw) &&
    !/[\s\u0000-\u001f\u007f-\u009f\\<>"]/u.test(raw);
  return { key: url.href, safe };
}

// 各层独立索引，目录名里的斜杠不分段。规范化只用于阻止碰撞，不改变输出文本。
function slot(parent, title) {
  const name = title.trim().normalize('NFC');
  if (!parent.has(name)) {
    parent.set(name, { source: 0, target: 0, pastFolder: false, books: 0, children: new Map() });
  }
  return parent.get(name);
}

export function planDelta(source, target, previous = []) {
  const root = new Map(), urls = new Map();
  function record(raw, side) {
    const { key, safe } = address(raw);
    if (key) {
      if (!urls.has(key)) urls.set(key, { source: 0, target: 0, previous: 0 });
      urls.get(key)[side]++;
    }
    return safe;
  }

  function scan(nodes, parent, side, depth) {
    if (!Array.isArray(nodes) || depth > 80) throw new TypeError('书签目录无效或过深。');
    for (const node of nodes) {
      if (!node || Array.isArray(node) || typeof node.title !== 'string') throw new TypeError('无效书签节点。');
      const entry = slot(parent, node.title);
      if (Array.isArray(node.children) && node.url === undefined) {
        entry[side]++;
        scan(node.children, entry.children, side, depth + 1);
      } else if (typeof node.url === 'string' && node.children === undefined) {
        entry.books++;
        record(node.url, side);
      } else {
        throw new TypeError('书签节点类型不明。');
      }
    }
  }
  scan(source, root, 'source', 0);
  scan(target, root, 'target', 0);

  // 历史中的路径隐含每一级目录。即使目标已删除，也不能在原处自动补建或换类型。
  if (!Array.isArray(previous)) throw new TypeError('无效的历史清单。');
  for (const item of previous) {
    if (!Array.isArray(item?.path) || item.path.length > 80 || !validTitle(item.title) ||
        typeof item.url !== 'string' || !record(item.url, 'previous')) {
      throw new TypeError('无效的历史记录。');
    }
    let parent = root;
    for (const name of item.path) {
      if (!validTitle(name)) throw new TypeError('无效的历史路径。');
      const entry = slot(parent, name);
      entry.pastFolder = true;
      parent = entry.children;
    }
    slot(parent, item.title).books++;
  }

  function classify(entry, raw, blocked) {
    const { key, safe } = address(raw);
    if (!safe || blocked === 'unsupported') return 'unsupported';
    const seen = urls.get(key);
    if (seen.target) return 'existing';
    if (seen.previous) return 'previous';
    if (seen.source > 1) return 'ambiguous';
    if (blocked) return blocked;
    if (entry.books > 1 || entry.source || entry.target || entry.pastFolder) return 'conflict';
    return 'add';
  }

  const rows = [], selected = [];
  const counts = { add: 0, existing: 0, conflict: 0, unsupported: 0, ambiguous: 0, previous: 0 };
  function project(nodes, parent, path, blocked) {
    const tree = [];
    for (const { title, children, url } of nodes) {
      const entry = slot(parent, title);
      let reason = validTitle(title) ? blocked : 'unsupported';
      if (children) {
        if (entry.source > 1 || entry.target > 1) reason ??= 'ambiguous';
        if (entry.books) reason ??= 'conflict';
        const nested = project(children, entry.children, [...path, title], reason);
        if (nested.length) tree.push({ title, children: nested });
        continue;
      }
      const kind = classify(entry, url, reason);
      rows.push({ path, title, url: kind === 'unsupported' ? '' : url, kind });
      counts[kind]++;
      if (kind === 'add') {
        selected.push({ path, title, url });
        tree.push({ title, url });
      }
    }
    return tree;
  }
  const tree = project(source, root, [], undefined);
  return { tree, selected, rows, counts };
}

// 只记住“已经见过”的事实，绝不因此接管既有书签。用户随后移走或删除时不再补建。
export function remember(previous, rows) {
  const seen = new Map();
  for (const {path, title, url, kind} of [...previous, ...rows]) {
    if (kind && !['add', 'existing'].includes(kind)) continue;
    const item = {path, title, url};
    seen.set(JSON.stringify(item),item);
  }
  return [...seen.values()];
}
