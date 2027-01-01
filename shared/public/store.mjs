// CryptoKey 以不可导出方式保存在扩展来源自己的 IndexedDB，拒绝降级成明文密钥。
import {filePattern,check,materialize,pack,seed,addition,encrypt,decrypt,digest,seedName} from './engine.mjs';
const apiName='bookmark-bridge-cloud-1';
function db() {
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open(apiName,1);
    req.onupgradeneeded=()=>req.result.createObjectStore('library');
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(new Error('无法打开本机加密缓存。'));
  });
}
async function access(mode,run) {
  const handle=await db();
  try {
    return await new Promise((resolve,reject)=>{
      const tx=handle.transaction('library',mode),r=run(tx.objectStore('library'));
      tx.oncomplete=()=>resolve(r.result);
      tx.onabort=()=>reject(new Error('本机存储失败，请核对磁盘空间与浏览器权限。'));
    });
  } finally { handle.close(); }
}
export const readStore=()=>access('readonly',s=>s.get('state'));
export const writeStore=state=>access('readwrite',s=>s.put(state,'state'));
export const exclusive=fn=>{
  check(globalThis.navigator?.locks,'当前浏览器无法安全协调多页写入，请升级后重试。');
  return navigator.locks.request(apiName,fn);
};

export const empty=()=>({files:{},confirmed:{},lastSuccess:0});
export async function stageLocal(data,key,input) {
  const model=await materialize(key,data.files);
  const event=await addition(model,input);
  const files={...data.files,...await pack(key,event)};
  await materialize(key,files);
  return {...data,files};
}
export async function backupText(key,files) {
  const {revision}=await materialize(key,files);
  const seal=await encrypt(key,{revision},'backup');
  return JSON.stringify({format:'bookmark-bridge/cloud/1',seal,files});
}
export async function readBackup(key,text) {
  const {format,seal,files}=JSON.parse(text);
  check(format==='bookmark-bridge/cloud/1'&&files&&typeof files==='object'&&!Array.isArray(files),'请选择云同步版的 .bbcloud 备份。');
  const {revision}=await decrypt(key,seal,'backup');
  check(revision===(await materialize(key,files)).revision,'备份不完整，请勿覆盖原件。');
  return files;
}
function catalogue(items) {
  const list=new Map();
  for(const item of items) {
    check(filePattern.test(item.name)&&item.id&&!list.has(item.name),'云端出现异常的同名文件，请核对。');
    list.set(item.name,item);
  }
  return list;
}
const confirmedTag=item=>JSON.stringify([item.id,item.etag||'']);
const missing='部分已确认记录未在云端找到。请检查网络、账号和回收站，保留本机数据。';
async function download(remote,item) {
  const text=await remote.get(item.id);
  check(typeof text==='string'&&(item.name===seedName||'bb-'+await digest(text)+'.json'===item.name),'云端记录校验失败，请核对备份。');
  return text;
}
// 不以网盘中的缺失推导删除。新增永远先持久化在本机，然后再提交和回读。
// 如果写入后断线，下一轮同名同内容直接确认。不会重新产生新的文件名。
export async function reconcile(data,key,remote,{joining=false,checkpoint=async()=>{}}={}) {
  let items=catalogue(await remote.list());
  const files={...data.files},confirmed={...data.confirmed};
  if(joining) {
    check(!Object.keys(confirmed).length);
    check(!items.size||!Object.keys(files).length,'OneDrive 已有书签库。请取消选择初始文件，重新连接。');
  }
  // 先确认云端的初始库属于当前客户端，才允许写入其他记录，或在本机留下自动续传队列。
  // 首次上传未确认便断线时，下一次登录必须重新选文件或直接加入已建成的库。
  if(files[seedName]&&!items.has(seedName)&&!confirmed[seedName]) {
    check(!items.size,'云端缺少初始库。请先检查 OneDrive 应用文件夹。');
    await materialize(key,files);
    await remote.put(seedName,files[seedName]);
    items=catalogue(await remote.list());
    check(items.has(seedName),'等待 OneDrive 确认建库，请稍后连接。');
  }
  for(const name of Object.keys(confirmed)) check(files[name]&&items.has(name),missing);
  if(confirmed[seedName])check(JSON.parse(confirmed[seedName])[0]===items.get(seedName)?.id,
    '应用目录的身份已变化，请用原账户重新连接。');
  for(const [name,item] of items) {
    if(!item.etag||confirmed[name]!==confirmedTag(item)||!files[name]) {
      const text=await download(remote,item);
      check(!files[name]||files[name]===text,name===seedName&&!confirmed[name]?
        '另一端已建立初始库，请留空初始文件重新连接。':'同名记录校验失败，禁止覆盖。');
      files[name]=text;
      confirmed[name]=confirmedTag(item);
    }
  }
  await materialize(key,files);
  check(confirmed[seedName],missing);
  const pending=Object.keys(files).filter(n=>!items.has(n));
  if(pending.length) {
    await checkpoint({files,confirmed:{...confirmed}});
    // 按初始库、其后各次新增的本地顺序上传。远端可能在读取后新增其他条目，下一轮再收取。
    for(const name of pending) await remote.put(name,files[name]);
    const after=catalogue(await remote.list());
    for(const name of pending) {
      const item=after.get(name);
      check(item&&await download(remote,item)===files[name],'等待 OneDrive 回读确认。已保留本机副本。');
      confirmed[name]=confirmedTag(item);
    }
    for(const name of Object.keys(confirmed))check(after.has(name),missing);
  }
  return {...data,files,confirmed,lastSuccess:Date.now(),error:''};
}
export async function initialFiles(key,tree) {
  check(Array.isArray(tree)&&tree.length,'导出的收藏为空。');
  return await pack(key,await seed(tree));
}
