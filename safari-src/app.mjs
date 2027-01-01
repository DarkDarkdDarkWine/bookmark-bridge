import {verifyFiles, importText} from './verify.mjs';

const el = id => document.getElementById(id);
const fields = ['key','scope','packet','original'];
let checked;
function message(text, error=false) {
  el('status').textContent = text;
  el('status').classList.toggle('error', error);
}
const api = globalThis.browser?.bookmarks ?? globalThis.chrome?.bookmarks;
const visible = ['getTree','create','move','remove'].filter(name=>typeof api?.[name] === 'function');
el('capabilities').textContent = (visible.length ? '当前扩展可用的书签接口包括 ' + visible.join('、') :
  '当前扩展未检测到可用的书签接口') + '。此扩展未申请书签权限，检测结果只反映当前扩展环境。';
function clear() {
  checked = null;
  el('preview').hidden = true;
  el('warning').hidden = true;
  el('positions').replaceChildren();
  el('items').replaceChildren();
  el('save').disabled = true;
}
for (const id of fields) {
  el(id).onchange = () => {
    clear();
    message('选择已变更，请重新核对。');
  };
}
el('verify').onclick = async () => {
  clear();
  const files = Object.fromEntries(fields.map(id => [id,el(id).files[0]]));
  for (const id of [...fields,'verify']) el(id).disabled = true;
  message('正在核对加密包、收藏范围与原始导出…');
  try {
    const result = await verifyFiles(files);
    el('count').textContent = result.books+' 条收藏 · '+result.folders+' 个文件夹';
    el('stamp').textContent = 'Edge 快照时间　'+new Date(result.revision).toLocaleString('zh-CN');
    for (const warning of result.warnings) {
      const item = document.createElement('li');
      item.textContent = warning;
      el('positions').append(item);
    }
    el('warning').hidden = !result.warnings.length;
    for (const n of result.tree[0].children) {
      const item = document.createElement('li');
      item.textContent = (n.children ? '文件夹　' : '书签　') + n.title;
      el('items').append(item);
    }
    checked = result;
    el('preview').hidden = false;
    el('save').disabled = false;
    message('核对通过。请确认快照时间、收藏数量和顺序。');
  } catch (e) {
    message(e.constructor === Error ? e.message : '核对失败，请检查文件格式与内容。',true);
  } finally {
    for (const id of [...fields,'verify']) el(id).disabled = false;
  }
};
el('save').onclick = () => {
  if (!checked) return;
  el('save').disabled = true;
  try {
    const text = importText(checked.tree);
    const url = URL.createObjectURL(new Blob([text],{type:'text/html;charset=utf-8'}));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'Safari-Edge-'+checked.revision+'.html';
    document.body.append(link);
    try { link.click(); }
    finally { link.remove(); setTimeout(()=>URL.revokeObjectURL(url),60000); }
    message('已请求下载 '+link.download+'。请核实文件已保存。Safari 书签尚未更改。');
  } catch (e) {
    message(e.constructor === Error ? e.message : '生成失败，请重新核对文件。',true);
  } finally {
    checked = null;
    for (const id of fields) el(id).value = '';
  }
};
