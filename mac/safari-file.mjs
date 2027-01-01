// 由 Safari 扩展与本机核验工具共同使用。只生成本地文件，不访问浏览器书签或网络。
import {project} from './packet.mjs';

const escape = text => text.replaceAll('&','&amp;').replaceAll('<','&lt;')
  .replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');

// Safari 原生导入可能把同一目录内同名、不同网址的书签合并。位置包含文件夹，从 1 起算。
export function safariTitleWarnings(nodes) {
  const warnings = [];
  function visit(list, path) {
    const byTitle = new Map();
    const folderCounts = new Map();
    for (const {title, children} of list) {
      if (children) folderCounts.set(title, (folderCounts.get(title) ?? 0) + 1);
    }
    list.forEach(({title, children, url}, index) => {
      if (children) {
        const label = folderCounts.get(title) > 1 ? title + '（第 ' + (index+1) + ' 项）' : title;
        return visit(children, [...path, label]);
      }
      if (!byTitle.has(title)) byTitle.set(title, {urls:new Set(), positions:[]});
      const group = byTitle.get(title);
      group.urls.add(url);
      group.positions.push(index + 1);
    });
    for (const [title, {urls, positions}] of byTitle) {
      if (urls.size > 1)
        warnings.push([...path, title].join(' › ') + '（第 ' + positions.join('、') + ' 项）');
    }
  }
  visit(nodes, []);
  return warnings;
}

export function safariFile(tree) {
  const roots = project(tree);
  if (roots.length !== 1 || roots[0].title !== '书签栏' || !roots[0].children?.length)
    throw new Error('请使用完整的 Edge 收藏夹栏快照。');
  const urls = new Set();
  const lines = ['<!DOCTYPE NETSCAPE-Bookmark-file-1>',
    '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">',
    '<TITLE>Bookmarks</TITLE>', '<H1>Bookmarks</H1>'];

  function list(nodes, indent) {
    lines.push(indent + '<DL><p>');
    for (const {title, children, url} of nodes) {
      if (!title.trim() || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(title))
        throw new Error('标题为空或含控制字符，请先核对。');
      const prefix = indent + '    <DT>';
      if (children) {
        if ((!indent && title === 'com.apple.ReadingList') || /^书签桥\s*·\s*Edge/.test(title))
          throw new Error('检测到保留目录或可能的回流，请先核对。');
        lines.push(prefix + '<H3>' + escape(title) + '</H3>');
        list(children, indent + '    ');
      } else {
        if (!url || !/^https?:\/\/[^/@?#\\]+(?:[/?#]|$)/i.test(url) ||
            /[\s\u0000-\u001f\u007f-\u009f\\<>"]/u.test(url))
          throw new Error('快照含无法完整导入的网址，已停止。');
        const key = new URL(url).href;
        if (urls.has(key)) throw new Error('来源含同址书签，请先核对。没有自动去重。');
        urls.add(key);
        lines.push(prefix + '<A HREF="' + escape(url) + '">' + escape(title) + '</A>');
      }
    }
    lines.push(indent + '</DL><p>');
  }
  list(roots[0].children, '');
  if (!urls.size) throw new Error('来源为空，已停止。');
  return lines.join('\n') + '\n';
}
