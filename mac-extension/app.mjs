import {apply,preview} from './receiver.mjs';
import {seal,unseal,checkHead,checkScope,hash,sealBackup} from './packet.mjs';
import {entries, totals} from './native.mjs';
import {selectLive} from './live-scope.mjs';
import {previewMirror,applyMirror} from './mirror.mjs';
import {proof} from './mirror-proof.mjs';

const $ = id=>document.getElementById(id);
const storage=chrome.storage.local;
const lock = fn=>navigator.locks.request('mac-bookmark-session',fn);
let checked, review;
function clear() {
  checked=review=null;
  for (const id of ['review','sourceReady','notice','mirrorDecision']) $(id).hidden=true;
  $('replaceCheck').checked=false;
  $('phrase').value='';
  $('replace').disabled=true;
  $('confirm').checked=$('sourceCheck').checked=false;
  $('apply').disabled=$('publish').disabled=true;
  $('rows').replaceChildren();
}
function message(text,error=false) {
  $('notice').className=error?'error':'';
  $('notice').textContent=text;
  $('notice').hidden=false;
}
function handle(id,fn) {
  $(id).addEventListener('click',async()=>{
    $('notice').hidden=true;
    document.querySelector('main').inert=true;
    try {await lock(fn);}
    catch(e) {clear();message(e.message,true);}
    finally {document.querySelector('main').inert=false;}
  });
}
function download(name,bytes,type='application/octet-stream') {
  const el=document.createElement('a');
  el.href=URL.createObjectURL(new Blob([bytes],{type}));
  el.download=name;
  el.click();
  setTimeout(()=>URL.revokeObjectURL(el.href),60000);
}
async function file(id) {
  const chosen=$(id).files[0];
  if(!chosen || (id==='key' && chosen.size!==32) || chosen.size > 34*1024*1024) {
    throw new Error(id==='key'?'请选择本机的 Mac.key。':'请选择完整的加密快照。');
  }
  return new Uint8Array(await chosen.arrayBuffer());
}
async function selectedScope() {
  const chosen=$('scopeFile').files[0];
  if(!chosen) return null;
  if (chosen.size>8*1024*1024) throw new Error('范围文件过大。');
  let scope;
  try { scope=JSON.parse(await chosen.text()); } catch { throw new Error('无法读取范围，请选择本机 Edge-scope.json。'); }
  if(scope?.format!=='bookmark-bridge/mac-scope/1') throw new Error('请选择 Edge-scope.json 范围文件。');
  return scope;
}
async function source() {
  const key=await file('key'), keyId=await hash(key);
  const prior=(await storage.get('macPublisher')).macPublisher;
  if(prior && prior.keyId!==keyId) throw new Error('与原发布密钥不符，已暂停。');
  const {tree,binding}=await selectLive(await chrome.bookmarks.getTree(),await selectedScope(),prior?.binding);
  const signature=await hash(JSON.stringify([tree,binding]));
  return {tree,signature,keyId,key,prior,binding};
}
async function receive() {
  const packet=await unseal(await file('packet'),await file('key'));
  const head=(await storage.get('macHead')).macHead;
  const scope=await selectedScope();
  const scopeId=scope?await hash(JSON.stringify(scope)):head?.scopeId;
  if(!scopeId) throw new Error('首次接收请先选择本机的 Edge-scope.json 范围文件。');
  if(head?.scopeId && head.scopeId!==scopeId) throw new Error('收藏范围发生变化，已暂停接收。');
  checkScope(scopeId,packet);
  checkHead(head,packet);
  if(entries(packet.tree).some(n=>n.folder && /^书签桥\s*·\s*Edge/.test(n.title))) throw new Error('发现可能回流的目录，已暂停。');
  return packet;
}
async function listBackups() {
  const data=await storage.get(null);
  const backups=Object.keys(data).filter(k=>k.startsWith('macBackup:')).map(k=>data[k]).sort((a,b)=>b.time-a.time);
  $('backups').replaceChildren();
  if(!backups.length) $('backups').textContent='还没有写入记录。';
  for (const b of backups) {
    const line=document.createElement('div');
    line.className='history-row';
    const button=document.createElement('button');
    button.className='light';
    button.textContent='下载加密备份';
    button.onclick=async()=>{
      try {
        const key=await file('key');
        if(data.macHead?.keyId!==await hash(key)) throw new Error('请使用接收时的本机密钥。');
        download('Chrome-'+b.time+'.bbk',await sealBackup(b,key));
      } catch(e) {message(e.message,true);}
    };
    const name=document.createElement('span');
    name.textContent=new Date(b.time).toLocaleString()+'　'+b.folder;
    line.append(name,button);
    $('backups').append(line);
  }
}
const labels={add:'新增',existing:'已有',ambiguous:'歧义',conflict:'冲突',unsupported:'跳过',previous:'曾同步'};
function render(plan,revision) {
  $('summary').textContent='可新增 '+plan.counts.add+' 条　·　保留 '+(plan.rows.length-plan.counts.add)+' 条';
  $('hint').textContent='来源时间 '+new Date(revision).toLocaleString()+'。'+(plan.selected.length ?
    '写入「其他书签 / '+plan.folder+'」。'+(plan.syncing?'该目录启用了浏览器账号同步，其他设备也可能收到新增内容。':'该目录位于本地。') :
    '没有需要写入的书签。');
  const fragment=document.createDocumentFragment();
  for(const row of [...plan.rows].sort((a,b)=>Number(b.kind==='add')-Number(a.kind==='add'))) {
    const tr=document.createElement('tr');
    if(row.kind==='add') tr.className='create';
    const cell=text=>{const td=document.createElement('td');td.textContent=text;tr.append(td);return td;};
    cell(labels[row.kind]);
    const name=cell(''), bdi=document.createElement('bdi'), url=document.createElement('small');
    bdi.textContent=row.title;url.textContent=row.url;name.append(bdi,url);
    cell(row.path.join(' › '));
    fragment.append(tr);
  }
  $('rows').replaceChildren(fragment);
  $('decision').hidden=!plan.selected.length;
  $('review').hidden=false;
}
async function exported(id) {
  const chosen=$(id).files[0];
  if (!chosen?.size || chosen.size>64*1024*1024) throw new Error('请选择两份完整的浏览器书签 HTML 导出。');
  return new TextDecoder('utf-8',{fatal:true}).decode(await chosen.arrayBuffer());
}
async function verifyFiles(source, raw) {
  return proof(source,raw,await exported('sourceProof'),await exported('targetProof'));
}
function renderMirror(plan) {
  const {before,after,onlyTarget,onlySource,identical,syncing}=plan;
  $('decision').hidden=true;
  $('summary').textContent=identical?'两端书签已完全一致，无需替换。':
    '一次性替换　'+before.books+' 条 → '+after.books+' 条';
  $('hint').textContent='Chrome 独有 '+onlyTarget+' 个网址，Edge 独有 '+onlySource+' 个网址。'+
    '普通文件夹 '+before.folders+' 个 → '+after.folders+' 个。'+
    (syncing?'已启用账号同步，移除和新增操作可能影响其他设备。':'当前书签位置为本地。')+
    (identical?'':'已核对两份原生导出。写入前会在扩展本地另存完整备份。替换会重新创建书签，内部 ID 和创建时间会变化。');
  const fragment=document.createDocumentFragment();
  const list=(tree,action,style)=>{
    for(const n of entries(tree)){
      if(n.folder && !n.path.length) continue;
      const row=document.createElement('tr');
      row.className=style;
      for(const value of [action,n.title,n.path.join(' › ')]){
        const cell=document.createElement('td');
        cell.textContent=value;
        row.append(cell);
      }
      const info=document.createElement('small');
      info.textContent=n.folder?'文件夹':n.url;
      row.children[1].append(info);
      fragment.append(row);
    }
  };
  if(!identical) list(plan.beforeTree,'移除原项','remove');
  list(plan.afterTree,identical?'一致':'按源重建','create');
  $('rows').replaceChildren(fragment);
  $('phraseLabel').textContent='输入「'+review.phrase+'」以确认本次操作';
  $('mirrorDecision').hidden=identical;
  $('review').hidden=false;
}
for(const id of ['key','packet','scopeFile','sourceProof','targetProof']) $(id).onchange=clear;
$('mirror').checked=false;
$('mirror').onchange=()=>{
  clear();
  $('proof').hidden=!$('mirror').checked;
  $('scanTarget').textContent=$('mirror').checked?'预览整库替换':'检查差异';
};
function approved(){
  return $('mirror').checked && review?.mirror && $('replaceCheck').checked &&
    $('phrase').value===review.phrase;
}
$('replaceCheck').onchange=$('phrase').oninput=()=>{$('replace').disabled=!approved();};
$('confirm').onchange=()=>{$('apply').disabled=!$('confirm').checked;};
$('sourceCheck').onchange=()=>{$('publish').disabled=!$('sourceCheck').checked;};

const edge=/\bEdg\//.test(navigator.userAgent);
const chromeMac=/\bChrome\//.test(navigator.userAgent) && !edge && !/\bOPR\//.test(navigator.userAgent);
if(edge || chromeMac) {
  const state=await storage.get(['macPublisher','macHead']);
  if(edge?state.macPublisher?.binding:state.macHead?.scopeId) $('scopeHint').textContent='此配置已绑定收藏范围，无需再次选择。范围不一致时将暂停。';
}
if(edge) {
  $('title').textContent='发布 Edge 收藏';
  $('intro').textContent='仅发布指定的收藏夹栏入口。新增顶层项和其他收藏夹不会加入快照。';
  $('route').textContent='Edge　→　OneDrive';
  $('source').hidden=false;
  handle('scan',async()=>{
    clear();
    const {tree,signature,keyId,prior}=await source();
    const stats=totals(tree);
    const skipped=entries(tree).filter(n=>n.url==='').length;
    checked={signature,keyId};
    $('included').replaceChildren(...tree[0].children.map(n=>{
      const li=document.createElement('li');
      li.textContent=n.title+'　·　'+(n.children?'文件夹，'+totals(n.children).books+' 条':'独立书签');
      return li;
    }));
    $('sourceSummary').textContent=tree[0].children.length+' 个入口，'+(stats.folders-1)+' 个文件夹，'+(stats.books-skipped)+' 条 HTTP(S) 书签，隐藏 '+skipped+' 条不支持的网址。'+
      (prior?.signature===signature?'与上次下载内容相同，无需再次发布。':'');
    $('sourceReady').hidden=false;
  });
  handle('publish',async()=>{
    const {tree,signature,keyId,key,prior,binding}=await source();
    if(!$('sourceCheck').checked || signature!==checked?.signature || checked.keyId!==keyId) throw new Error('书签或密钥变化，请重新核对。');
    const revision=Date.now();
    if(prior?.revision>=revision) throw new Error('请核对本机时间。');
    const bytes=await seal(tree,key,revision,binding.scopeId);
    await storage.set({macPublisher:{signature,keyId,revision,binding}});
    download('Edge-'+revision+'.bbx',bytes);
    clear();message('已请求下载加密快照。请确认文件保存在 OneDrive 的书签桥专用目录。');
  });
} else if(chromeMac) {
  $('title').textContent='接收 Edge 收藏';
  $('intro').textContent='默认仅新增到独立目录。只有单次整库替换会移除现有内容，必须单独预览并确认。';
  $('route').textContent='OneDrive　→　Chrome';
  $('target').hidden=$('history').hidden=false;
  $('history').ontoggle=()=>{if($('history').open) listBackups().catch(e=>message(e.message,true));};
  handle('scanTarget',async()=>{
    clear();
    const packet=await receive();
    if($('mirror').checked) {
      const plan=await previewMirror(chrome,packet.tree);
      const files=plan.identical?null:await verifyFiles(packet.tree,await chrome.bookmarks.getTree());
      review={mirror:true,token:plan.token,digest:packet.digest,files,at:Date.now(),
        phrase:'替换为'+plan.after.books+'条'};
      renderMirror(plan);
      return;
    }
    const plan=await preview(chrome,packet.tree);
    review={digest:packet.digest,token:plan.token};
    render(plan,packet.revision);
  });
  handle('apply',async()=>{
    const {tree,revision,digest,keyId,scopeId}=await receive();
    if($('mirror').checked || review?.mirror || !$('confirm').checked || !review || digest!==review.digest) throw new Error('请重新核对快照。');
    const plan=await preview(chrome,tree);
    if(plan.token!==review.token) throw new Error('预览已过期，请重新检查差异。');
    await storage.set({macHead:{revision,digest,keyId,scopeId}});
    const {added}=await apply(chrome,tree,review.token);
    clear();
    message('已备份并新增 '+added+' 条书签。所有原有书签均通过复查。');
    await listBackups();
  });
  handle('replace',async()=>{
    const {tree,revision,digest,keyId,scopeId}=await receive();
    const current=review, age=Date.now()-current?.at;
    if(!approved() || !current.files || current.digest!==digest || age<0 || age>900000) {
      throw new Error('确认已失效，请重新预览整库替换。');
    }
    const plan=await previewMirror(chrome,tree);
    if(plan.token!==current.token || plan.identical) throw new Error('目标已变化，请重新核对备份并预览。');
    const result=await applyMirror(chrome,tree,current.token,async backup=>{
      if(await verifyFiles(tree,backup.tree)!==current.files) throw new Error('写前备份已变化。');
      // 上面已逐项核验外部 HTML，核心另存完整 API 备份并回读，避免重复占用扩展存储。
      await storage.set({macHead:{revision,digest,keyId,scopeId}});
      const saved=(await storage.get('macHead')).macHead;
      return saved?.digest===digest && saved.revision===revision && saved.keyId===keyId && saved.scopeId===scopeId;
    });
    $('mirror').checked=false;
    $('mirror').onchange();
    message('替换核验通过。Chrome 现有 '+plan.after.books+' 条书签、'+plan.after.folders+' 个文件夹。已备份原来的 '+result.removed+' 条书签。已恢复默认仅新增模式。');
    await listBackups();
  });
} else {
  $('title').textContent='请使用 Mac 上的 Edge 或 Chrome';
  $('key').disabled=true;
}
