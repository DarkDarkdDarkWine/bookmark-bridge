// 用标题路径查找跨浏览器候选。源内重复必须在同一个实际文件夹中统计。
const exactKey = n => JSON.stringify([n.path, n.title, n.url]);
const titleKey = n => JSON.stringify([n.path, n.title]);

export function supported(url) {
  try {
    const parsed = new URL(url);
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
      !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

function scan(tree) {
  const stats = { bookmarks: 0, folders: 0, emptyFolders: 0, duplicateGroups: 0, duplicateExtras: 0,
    unsupported: 0, sameNameFolders: 0, ambiguousBookmarks: 0 };
  const ancestors = new Set();
  const books = [];
  const urls = new Map();
  function visit(nodes, path, display, ambiguous) {
    if (!Array.isArray(nodes) || ancestors.has(nodes) || path.length > 80) {
      throw new TypeError('书签目录无效或存在循环。');
    }
    ancestors.add(nodes);
    const names = new Map(), ordinals = new Map(), copies = new Map();
    for (const node of nodes) {
      if (!node || typeof node !== 'object' || Array.isArray(node) || typeof node.title !== 'string') {
        throw new TypeError('书签节点或标题无效。');
      }
      if (Array.isArray(node.children)) names.set(node.title, (names.get(node.title) ?? 0) + 1);
    }
    for (const n of names.values()) if (n > 1) stats.sameNameFolders++;
    for (const { title, url, children } of nodes) {
      if (url === undefined && Array.isArray(children)) {
        stats.folders++;
        if (!children.length) stats.emptyFolders++;
        const seq = (ordinals.get(title) ?? 0) + 1;
        ordinals.set(title, seq);
        const siblings = names.get(title);
        const label = siblings > 1 ? title + ' 〔' + seq + '/' + siblings + '〕' : title;
        visit(children, [...path, title], [...display, label], ambiguous || siblings > 1);
        continue;
      }
      if (typeof url !== 'string' || children !== undefined) throw new TypeError('书签网址或文件夹结构无效。');
      stats.bookmarks++;
      const book = { path, title, url: supported(url) ? url : '' };
      if (ambiguous) { book.display = display; stats.ambiguousBookmarks++; }
      books.push(book);
      if (!book.url) { stats.unsupported++; continue; }
      urls.set(url, (urls.get(url) ?? 0) + 1);
      const key = exactKey(book);
      const group = copies.get(key) ?? [];
      group.push(book);
      copies.set(key, group);
    }
    for (const group of copies.values()) {
      if (group.length < 2) continue;
      stats.duplicateGroups++;
      stats.duplicateExtras += group.length - 1;
      for (const book of group) book.copies = group.length;
    }
    ancestors.delete(nodes);
  }
  visit(tree, [], [], false);
  return { stats, books, urls };
}

function addCandidate(index, key, book) {
  if (!index.has(key)) index.set(key, []);
  const group = index.get(key);
  if (group.length < 3) group.push(book);
}

export function compare(source, target) {
  const a = scan(source), b = scan(target);
  const exact = new Map(), byTitle = new Map(), byUrl = new Map();
  for (const book of b.books) {
    if (!book.url) continue;
    const key = exactKey(book);
    const match = exact.get(key) ?? { count: 0, candidates: [] };
    match.count++;
    exact.set(key, match);
    // 各个实际目录各取一个代表，最多展示三个。
    if (match.count === 1 || book.display && !match.candidates.some(c => c.display === book.display)) {
      if (match.candidates.length < 3) match.candidates.push(book);
      addCandidate(byTitle, titleKey(book), book);
      addCandidate(byUrl, book.url, book);
    }
  }

  const rows = a.books.map(book => {
    let kind = 'new', matches = [];
    const match = exact.get(exactKey(book));
    if (!book.url) {
      kind = 'unsupported';
    } else if (match) {
      kind = match.count-- > 0 ? 'same' : 'extra';
      matches = match.candidates;
    } else if (byTitle.has(titleKey(book))) {
      kind = 'changed';
      matches = byTitle.get(titleKey(book));
    } else if (byUrl.has(book.url)) {
      kind = 'elsewhere';
      matches = byUrl.get(book.url);
    }
    const ambiguous = !!book.display || matches.some(n => n.display);
    const single = kind === 'new' && !ambiguous && a.urls.get(book.url) === 1;
    return { ...book, kind, matches, ambiguous, single };
  });
  return { rows, source: a.stats, target: b.stats };
}
