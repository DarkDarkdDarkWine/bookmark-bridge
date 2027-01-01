import { supported } from './compare.mjs';

export const AUDIT = 'bookmark-bridge/read-only/1';
export const MAX_FILE_SIZE = 64 * 1024 * 1024;
const labels = { 'bookmarks-bar': '书签栏', other: '其他书签', mobile: '移动书签' };

// 只投影结构、标题和可对比的网址。丢弃浏览器 ID、时间、历史和账号字段。
export function cleanTree(nodes) {
  let count = 0;
  function visit(items, depth) {
    if (!Array.isArray(items) || depth > 80) throw new Error('目录无效或超过 80 层。');
    return items.map(n => {
      if (++count > 100000) throw new Error('单份书签超过 10 万项。');
      if (typeof n?.title !== 'string') throw new Error('书签标题缺失。');
      const { title, url, children } = n;
      if (typeof url === 'string' && children === undefined) {
        return { title, url: supported(url) ? url : '' };
      }
      if (url === undefined && Array.isArray(children)) {
        return { title, children: visit(children, depth + 1) };
      }
      throw new Error('书签格式错误，请重新导出。');
    });
  }
  return visit(nodes, 0);
}

export function readCurrent(roots) {
  if (!Array.isArray(roots) || roots.length !== 1 || !Array.isArray(roots[0].children)) {
    throw new Error('浏览器未返回完整的书签树。');
  }
  const all = roots[0].children;
  return cleanTree(all.map((r, i) => {
    const base = Object.hasOwn(labels, r.folderType) ? labels[r.folderType] : r.title;
    // Chrome 可能同时显示本机和账号两棵目录，保留边界，不静默混合。
    const twins = all.filter(x => x.folderType === r.folderType);
    if (twins.length === 1 || !r.folderType) return { ...r, title: base };
    const location = r.syncing === true ? '账号' : r.syncing === false ? '本地' : '未知';
    return { ...r, title: base + '（' + location + ' ' + (i + 1) + '）' };
  }));
}

export function snapshot(tree, side) {
  if (!['edge', 'chrome'].includes(side)) throw new Error('来源无效。');
  return { format: AUDIT, side, tree: cleanTree(tree) };
}

export function readAudit(value, side) {
  if (value?.format !== AUDIT || value.side !== side) {
    throw new Error('方向或文件类型不符。请选择对应浏览器的只读清单或书签 HTML。');
  }
  return cleanTree(value.tree);
}

export function folders(tree) {
  const list = [{ name: '全部目录', items: tree }];
  function walk(nodes, path) {
    for (const n of nodes) {
      if (!n.children) continue;
      const next = [...path, n.title || '（未命名）'];
      list.push({ name: next.join(' / '), items: n.children });
      walk(n.children, next);
    }
  }
  walk(tree, []);
  return list;
}

export const kinds = {
  new: '未见匹配', same: '完全匹配', elsewhere: '同址异名或异位',
  changed: '同名异址', extra: '来源多出份数', unsupported: '跳过',
};

export const signals = {
  single: '优先核对', ambiguous: '同名目录待核对', copies: '同一目录内重复',
};

export function flagged(report) {
  return Object.fromEntries(Object.keys(signals).map(k =>
    [k, report.rows.filter(row => row[k]).length]));
}

export function counts(report) {
  const summary = Object.fromEntries(Object.keys(kinds).map(k => [k, 0]));
  for (const row of report.rows) summary[row.kind]++;
  return summary;
}

// 报告仅含数量，不含目录、标题、网址或文件名。
export function summary(report, reverse) {
  return {
    format: 'bookmark-bridge/summary/1',
    edge: report.source, chrome: report.target,
    edgeToChrome: counts(report), chromeToEdge: counts(reverse),
    edgeReview: flagged(report), chromeReview: flagged(reverse),
  };
}
