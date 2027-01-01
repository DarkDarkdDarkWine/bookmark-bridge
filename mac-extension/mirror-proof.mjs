import {parseBookmarkHtml} from './audit-html.mjs';
import {readCurrent} from './audit-data.mjs';
import {hash} from './packet.mjs';

// Chrome 原生导出不记录浏览器内部 ID，也可能省去空的系统目录。
// 比对每一层顺序、名称和完整网址。非空的移动书签不能从普通 HTML 确认。
function content(nodes) {
  return nodes.map(n => n.children ?
    [n.title,content(n.children)] : [n.title,n.url]);
}
function normalized(roots) {
  return JSON.stringify(content(roots.filter(r=>r.children?.length)));
}
function exact(roots, html, name) {
  const exported=parseBookmarkHtml(html);
  if (normalized(roots)!==normalized(exported)) {
    throw new Error(name+' 原始导出与当前内容不一致。请重新导出、核对后再继续。');
  }
}
export async function proof(edge, chromeTree, sourceText, backupText) {
  exact(edge,sourceText,'Edge');
  exact(readCurrent(chromeTree),backupText,'Chrome');
  return hash(JSON.stringify([await hash(sourceText),await hash(backupText)]));
}
