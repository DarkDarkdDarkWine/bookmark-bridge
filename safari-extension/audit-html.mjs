// 只解析 Chrome / Edge 导出的书签语法，不创建外来文档，不加载图标，不解析相对链接。
const entities = new Map([
  ['amp', '&'], ['lt', '<'], ['gt', '>'], ['quot', '"'], ['apos', "'"], ['nbsp', '\u00a0'],
]);

function decode(text) {
  return text.replace(/&(#(?:x[\da-f]+|\d+)|[a-z][\da-z]*);/gi, (original, name) => {
    if (name[0] !== '#') return entities.get(name) ?? entities.get(name.toLowerCase()) ?? original;
    const code = Number(name.slice(1).replace(/^x/i, '0x'));
    if (!code || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
      throw new Error('书签 HTML 含无效字符编码。');
    }
    return String.fromCodePoint(code);
  });
}

function invalid() {
  throw new Error('无法识别完整的书签目录。请选择 Edge 或 Chrome 直接导出的书签 HTML。');
}

// 严格区分 HREF 和其他属性。ICON、时间戳等均忽略。
function attributes(text) {
  const attrs = new Map();
  const pattern = /\s+([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+))/y;
  let offset = 0;
  while (offset < text.length) {
    pattern.lastIndex = offset;
    const match = pattern.exec(text);
    if (!match) invalid();
    const name = match[1].toLowerCase();
    if (attrs.has(name)) invalid();
    attrs.set(name, match[2] ?? match[3] ?? match[4]);
    offset = pattern.lastIndex;
  }
  return attrs;
}

export function parseBookmarkHtml(text) {
  if (typeof text !== 'string' || text.includes('\0')) invalid();
  let offset = 0;
  let toolbar;

  // 所有匹配从游标开始。遇到未知标签或半截文件就停止，避免悄悄漏掉一批书签。
  function take(pattern) {
    pattern.lastIndex = offset;
    const match = pattern.exec(text);
    if (match) offset = pattern.lastIndex;
    return match;
  }

  if (!take(/\s*<!doctype\s+NETSCAPE-Bookmark-file-1\s*>\s*/iy)) invalid();
  while (take(/(?:<!--[\s\S]*?-->|<meta\s+[^<>]*>|<title>[^<]*<\/title>|<h1>[^<]*<\/h1>)\s*/iy)) {
    // 文件头中的本地化标题、注释与编码声明不属于书签目录。
  }

  function readList(depth) {
    if (depth > 256 || !take(/<dl>\s*(?:<p>\s*)?/iy)) invalid();
    const children = [];
    while (!take(/<\/dl>\s*(?:<p>\s*)?/iy)) {
      const entry = take(/<dt>\s*<(a|h3)\b([^<>]*)>([^<]*)<\/\1>\s*/iy);
      if (!entry) invalid();
      const attrs = attributes(entry[2].trimEnd());
      const title = decode(entry[3]);
      if (entry[1].toLowerCase() === 'a') {
        const href = attrs.get('href');
        if (!href?.trim()) invalid();
        children.push({ title, url: decode(href) });
      } else {
        const nested = readList(depth + 1);
        if (depth === 0 && attrs.get('personal_toolbar_folder')?.toLowerCase() === 'true') {
          if (toolbar) invalid();
          toolbar = { title: '书签栏', children: nested };
        } else {
          children.push({ title, children: nested });
        }
      }
    }
    return children;
  }

  const other = readList(0);
  if (offset !== text.length || (!toolbar && !other.length)) invalid();
  const roots = toolbar ? [toolbar] : [];
  if (other.length) roots.push({ title: '其他书签', children: other });
  return roots;
}
