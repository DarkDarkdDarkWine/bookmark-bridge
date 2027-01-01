import {apply,preview} from './receiver.mjs';
import {seal,unseal,checkHead,hash,sealBackup} from './packet.mjs';
import {entries, totals} from './native.mjs';
import {readCurrent} from './audit-data.mjs';

const $ = id=>document.getElementById(id);
const storage=chrome.storage.local;
const lock = fn=>navigator.locks.request('mac-bookmark-session',fn);
let checked, review;
function clear() {
  checked=review=null;
  for (const id of ['review','sourceReady','notice']) $(id).hidden=true;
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
async function source() {
  const tree=readCurrent(await chrome.bookmarks.getTree());
  if(entries(tree).some(n=>n.folder && /^书签桥\s*·\s*Edge/.test(n.title))) throw new Error('发现接收目录可能已回流，已暂停发布。请检查其他同步工具。');
  const signature=await hash(JSON.stringify(tree));
  const key=await file('key'), keyId=await hash(key);
  const prior=(await storage.get('macPublisher')).macPublisher;
  if(prior && prior.keyId!==keyId) throw new Error('与原发布密钥不符，已暂停。');
  return {tree,signature,keyId,key,prior};
}
async function receive() {
  const packet=await unseal(await file('packet'),await file('key'));
  checkHead((await storage.get('macHead')).macHead,packet);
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
for(const id of ['key','packet']) $(id).onchange=clear;
$('confirm').onchange=()=>{$('apply').disabled=!$('confirm').checked;};
$('sourceCheck').onchange=()=>{$('publish').disabled=!$('sourceCheck').checked;};

const edge=/\bEdg\//.test(navigator.userAgent);
const chromeMac=/\bChrome\//.test(navigator.userAgent) && !edge && !/\bOPR\//.test(navigator.userAgent);
if(edge) {
  $('title').textContent='发布 Edge 收藏';
  $('intro').textContent='只读取此配置的书签。加密快照保留名称、网址和文件夹结构，供 Chrome 和 Safari 分别核对。';
  $('route').textContent='Edge　→　OneDrive';
  $('source').hidden=false;
  handle('scan',async()=>{
    clear();
    const {tree,signature,keyId,prior}=await source();
    const stats=totals(tree);
    const skipped=entries(tree).filter(n=>n.url==='').length;
    checked={signature,keyId};
    $('sourceSummary').textContent=stats.folders+' 个文件夹，'+(stats.books-skipped)+' 条 HTTP(S) 书签，隐藏 '+skipped+' 条不支持的网址。'+
      (prior?.signature===signature?'与上次下载内容相同，无需再次发布。':'');
    $('sourceReady').hidden=false;
  });
  handle('publish',async()=>{
    const {tree,signature,keyId,key,prior}=await source();
    if(!$('sourceCheck').checked || signature!==checked?.signature || checked.keyId!==keyId) throw new Error('书签或密钥变化，请重新核对。');
    const revision=Date.now();
    if(prior?.revision>=revision) throw new Error('请核对本机时间。');
    const bytes=await seal(tree,key,revision);
    await storage.set({macPublisher:{signature,keyId,revision}});
    download('Edge-'+revision+'.bbx',bytes);
    clear();message('已请求下载加密快照。请确认文件保存在 OneDrive 的书签桥专用目录。');
  });
} else if(chromeMac) {
  $('title').textContent='接收 Edge 收藏';
  $('intro').textContent='逐条核对后再写入独立目录。同一网址已在本机出现、目录有歧义或存在命名冲突时，保留现状。';
  $('route').textContent='OneDrive　→　Chrome';
  $('target').hidden=$('history').hidden=false;
  $('history').ontoggle=()=>{if($('history').open) listBackups().catch(e=>message(e.message,true));};
  handle('scanTarget',async()=>{
    clear();
    const packet=await receive(), plan=await preview(chrome,packet.tree);
    review={digest:packet.digest,token:plan.token};
    render(plan,packet.revision);
  });
  handle('apply',async()=>{
    const {tree,revision,digest,keyId}=await receive();
    if(!$('confirm').checked || !review || digest!==review.digest) throw new Error('请重新核对快照。');
    const plan=await preview(chrome,tree);
    if(plan.token!==review.token) throw new Error('预览已过期，请重新检查差异。');
    await storage.set({macHead:{revision,digest,keyId}});
    const {added}=await apply(chrome,tree,review.token);
    clear();
    message('已备份并新增 '+added+' 条书签。所有原有书签均通过复查。');
    await listBackups();
  });
} else {
  $('title').textContent='请使用 Mac 上的 Edge 或 Chrome';
  $('key').disabled=true;
}
