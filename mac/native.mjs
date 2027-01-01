import {project} from './packet.mjs';

const escape = text => text.replaceAll('&','&amp;').replaceAll('<','&lt;')
  .replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');

export function nativeFile(tree, folder) {
  if (!folder || !tree.length) throw new Error('无可导入内容。');
  const lines = ['<!DOCTYPE NETSCAPE-Bookmark-file-1>',
    '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">',
    '<TITLE>Bookmarks</TITLE>', '<H1>Bookmarks</H1>'];
  function list(nodes, indent) {
    lines.push(indent + '<DL><p>');
    for (const node of nodes) {
      const prefix = indent + '    <DT>';
      if (/[\u0000-\u001f\u007f]/.test(node.title)) throw new Error('标题含控制字符。');
      const title = escape(node.title);
      if (node.children) {
        lines.push(prefix + '<H3>' + title + '</H3>');
        list(node.children, indent + '    ');
      } else {
        if (!node.url || /[\s"<>]/.test(node.url)) throw new Error('无法安全生成书签链接。');
        lines.push(prefix + '<A HREF="' + escape(node.url) + '">' + title + '</A>');
      }
    }
    lines.push(indent + '</DL><p>');
  }
  list([{title:folder,children:project(tree)}], '');
  return lines.join('\n') + '\n';
}

function normal(url) {
  if (!url) return '';
  try { return new URL(url).href; } catch { return url; }
}
export function entries(tree, path = []) {
  const all = [];
  for (const {title,children,url} of tree) {
    all.push(children ? {path,title,folder:true} : {path,title,url:normal(url)});
    if (children) all.push(...entries(children, [...path, title]));
  }
  return all;
}
export function totals(tree) {
  const items = entries(tree), books = items.filter(n => !n.folder);
  return {books:books.length, urls:new Set(books.map(n=>n.url).filter(Boolean)).size, folders:items.length-books.length};
}
function bag(items) {
  const counts = new Map();
  for (const item of items) {
    const key = JSON.stringify(item);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return counts;
}
function missing(old, current) {
  const index = bag(current);
  let n = 0;
  for (const [key, value] of bag(old)) n += Math.max(0, value - (index.get(key) || 0));
  return n;
}

// 重新导出后检查整批。允许浏览器在最外层额外加一个「已导入」目录。
export function verifyNative(before, after, delta, folder) {
  const roots = [];
  function find(nodes) {
    for (const n of nodes) if (n.children) {
      if (n.title === folder) roots.push(n.children);
      find(n.children);
    }
  }
  find(after);
  const original = entries(before), actual = entries(after), planned = entries(delta);
  const imported = roots.length === 1 ? entries(roots[0]) : [];
  const originalBooks = original.filter(n=>!n.folder);
  const expectedBooks = planned.filter(n=>!n.folder);
  const actualBooks = actual.filter(n=>!n.folder);
  const urls = bag(actualBooks.map(n=>n.url));
  const lost = missing(original, actual);
  const absent = missing(planned, imported);
  const unexpected = missing(imported, planned);
  const repeated = expectedBooks.filter(n => (urls.get(JSON.stringify(n.url)) || 0) > 1).length;
  const difference = actualBooks.length - originalBooks.length - expectedBooks.length;
  const ok = !lost && !absent && !unexpected && !repeated && !difference && roots.length === 1;
  return {ok, roots:roots.length, lost, absent, unexpected, repeated, difference, added:actualBooks.length-originalBooks.length};
}

export function previewPage({date, before, counts, rows, browser, folder}) {
  const safe = v=>escape(String(v));
  const labels = {add:'新增', existing:'目标已存在', previous:'曾同步，保留本地选择', conflict:'命名冲突', unsupported:'不支持', ambiguous:'来源或目录有歧义'};
  const candidate = rows.filter(row => row.kind === 'add');
  const table = (items) => '<table><thead><tr><th>决定</th><th>Edge 文件夹</th><th>书签</th></tr></thead><tbody>' +
    items.map(row => '<tr><td>' + safe(labels[row.kind]) + '</td><td>' + safe(row.path.join(' › ')) +
    '</td><td><bdi>' + safe(row.title) + '</bdi><details><summary>查看网址</summary><bdi>' +
    safe(row.url) + '</bdi></details></td></tr>').join('') + '</tbody></table>';
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>书签桥 · ${safe(browser)} 增量预览</title>
<style>body{max-width:1040px;margin:4rem auto;padding:0 5%;font:16px/1.65 -apple-system,BlinkMacSystemFont,sans-serif;color:#192f34;background:#fafaf7}h1{font-size:clamp(26px,4vw,42px);letter-spacing:-1px;margin:.4em 0}header,summary{color:#126456}summary{cursor:pointer}p{margin:6px 0}section{padding:18px 0 22px;border-bottom:1px solid #c6d9d3}table{width:100%;border-collapse:collapse;table-layout:fixed;text-align:left;font-size:15px}th,td{border-bottom:1px solid #d9e1df;padding:13px 8px;vertical-align:top;overflow-wrap:anywhere}th:first-child{width:18%}th:nth-child(2){width:30%}tr:hover{background:#f0f6f3}td details{font-size:13px;color:#46625c}body>details{margin-block:24px}</style>
<header>书签桥　/　Mac 本地预览　·　${safe(date)}</header>
<h1>Edge → ${safe(browser)}　新增 ${candidate.length} 条</h1>
<section><p>目标原有 ${before.books} 条。保留所有已有书签，更新 0 条，删除 0 条。</p>
<p>${candidate.length ? '计划单独存放在「' + safe(folder) + '」' : '没有可安全新增的书签。'}</p>
<p>${Object.keys(labels).filter(k=>k!=='add').map(k=>labels[k]+' '+(counts[k]||0)).join('　·　')}</p></section>
${candidate.length ? table(candidate) : ''}
<details><summary>核对未写入的 ${rows.length - candidate.length} 条</summary>${table(rows.filter(row=>row.kind!=='add'))}</details>
<p>私人文件，未加载外部资源。此页仅作预览，不能用来导入书签。</p></html>`;
}
