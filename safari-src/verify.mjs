import {unseal, hash, checkScope} from '../mac/packet.mjs';
import {applyScope} from '../mac/scope.mjs';
import {parseBookmarkHtml} from '../extension/audit-html.mjs';
import {safariFile, safariTitleWarnings} from '../mac/safari-file.mjs';

const encode = JSON.stringify;
const utf8 = bytes => new TextDecoder('utf-8', {fatal:true}).decode(bytes);

export async function verifyFiles({key,scope,packet,original}) {
  if (!key || !scope || !packet || !original) throw new Error('请先选择全部四个文件。');
  if (key.size !== 32 || !scope.size || scope.size > 16*1024*1024 ||
      !packet.size || packet.size > 32*1024*1024+128 || !original.size || original.size > 64*1024*1024)
    throw new Error('文件大小不符，请核对四个文件的位置和顺序。');
  let profile;
  try { profile = JSON.parse(utf8(await scope.arrayBuffer())); }
  catch { throw new Error('收藏范围文件无法解析。'); }
  const encrypted = await packet.arrayBuffer();
  const secret = new Uint8Array(await key.arrayBuffer());
  let data;
  try { data = await unseal(encrypted, secret); }
  finally { secret.fill(0); }
  checkScope(await hash(encode(profile)), data);

  const full = parseBookmarkHtml(utf8(await original.arrayBuffer()));
  const selected = await applyScope(full,profile);
  if (encode(full) !== encode(selected) || encode(selected) !== encode(data.tree))
    throw new Error('原始导出、范围与加密包没有完全一致。请检查是否混用了旧文件。');

  let books=0, folders=0;
  const urls = new Set();
  function count(list) {
    for (const node of list) {
      if (node.children) { folders++; count(node.children); }
      else { books++; urls.add(new URL(node.url).href); }
    }
  }
  count(data.tree[0].children);
  if (!books || books !== urls.size) throw new Error('没有书签或来源含同址书签。请先核对。');
  return {books,folders,tree:data.tree,revision:data.revision,warnings:safariTitleWarnings(data.tree[0].children)};
}

export function importText(tree) {
  const output = safariFile(tree);
  const parsed = parseBookmarkHtml(output);
  if (parsed.length !== 1 || encode(parsed[0].children) !== encode(tree[0].children))
    throw new Error('生成的导入文件未通过回读核对。');
  return output;
}
