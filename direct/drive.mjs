// 一个 OAuth 会话只服务一个账号。恢复密钥与快照同在应用私有目录，能访问该目录即可解密。
import {check,digest,importKey,maxBytes} from '../shared/public/records.mjs';
import {downloadSnapshot} from '../google/compact.mjs';

const api='https://www.googleapis.com/drive/v3/files';
const upload='https://www.googleapis.com/upload/drive/v3/files';
const space='appDataFolder',mime='application/json',prefix='bookmark-bridge-v1-';
const fields='id,name,mimeType,spaces,ownedByMe,trashed,size,sha256Checksum,appProperties';
const invalid='Google Drive 书签库不完整或校验失败。请保留本机数据，稍后重试。';
const conflict='云端书签库已变化，请重新同步。';
const identity='账号或书签库身份发生变化，已停止同步。';
const duplicate='Google Drive 中存在多个书签库，请先核对，未合并或覆盖。';
const zero={revision:0,id:'',hash:''};
const keep=8;
const nameOf=n=>prefix+(n?n+'.bbcloud':'key.json');
const idOK=id=>typeof id==='string'&&/^[a-zA-Z0-9_-]{10,110}$/.test(id);
const hashOK=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const equal=(x,y)=>x?.id===y?.id&&x?.hash===y?.hash&&x?.revision===y?.revision;
const head=f=>f.revision?{id:f.id,hash:f.hash,revision:f.revision}:{...zero};
const bytes=text=>new TextEncoder().encode(text).length;
const encode=key=>btoa(String.fromCharCode(...key));
function json(text) {
  try {return JSON.parse(text);} catch {throw Error(invalid);}
}

// 每个文件指定唯一的下一版 ID，所有写入都是 multipart create，没有可被覆盖的头指针。
function parse(file) {
  const p=file?.appProperties;
  const revision=Number(p?.bbRevision),size=Number(file?.size);
  // Drive 的 sha256Checksum 只在可用时返回。另存上传前的摘要，媒体回读仍逐字节核对。
  const hash=file?.sha256Checksum??p?.bbHash;
  check(idOK(file?.id)&&file.ownedByMe===true&&file.trashed===false&&
    Array.isArray(file.spaces)&&file.spaces.length===1&&file.spaces[0]===space&&file.mimeType===mime&&
    Number.isSafeInteger(size)&&size>0&&size<maxBytes&&hashOK(hash)&&
    (p?.bbHash===undefined||p.bbHash===hash)&&
    Number.isSafeInteger(revision)&&revision>=0&&String(revision)===p?.bbRevision&&file.name===nameOf(revision)&&
    idOK(p.bbVault)&&idOK(p.bbNext)&&p.bbNext!==file.id&&p.bbNext!==p.bbVault,invalid);
  if(revision) {
    check(file.id!==p.bbVault&&idOK(p.bbPrevious)&&p.bbPrevious!==file.id&&p.bbPrevious!==p.bbNext&&
      (revision===1)===(p.bbPrevious===p.bbVault)&&hashOK(p.bbPreviousHash),invalid);
  } else check(p.bbVault===file.id&&size<=1024,invalid);
  return {id:file.id,revision,size,hash,vault:p.bbVault,next:p.bbNext,
    previous:p.bbPrevious,previousHash:p.bbPreviousHash};
}
const sameFile=(a,b)=>equal(a,b)&&a.size===b.size&&a.next===b.next&&a.vault===b.vault&&
  a.previous===b.previous&&a.previousHash===b.previousHash;
function linked(before,after) {
  check(after.revision===before.revision+1&&before.next===after.id&&before.id===after.previous&&
    before.hash===after.previousHash&&before.vault===after.vault,invalid);
}
async function read(response,limit) {
  const reader=response.body?.getReader();
  check(reader,invalid);
  let length=0,text='';
  const decoder=new TextDecoder('utf-8',{fatal:true});
  for(;;) {
    const {value,done}=await reader.read();
    if(done)return text+decoder.decode();
    length+=value.length;
    if(length>limit) {
      await reader.cancel();
      throw Error(invalid);
    }
    text+=decoder.decode(value,{stream:true});
  }
}

export function createAppDrive({request,sandbox=false,knownId}) {
  let vault,key,latest,entries,reservation,previewed=false;
  async function call(url,params={},init={},optional=false) {
    const response=await request(url+'?'+new URLSearchParams(params),{cache:'no-store',redirect:'error',...init});
    if(optional&&response.status===404)return null;
    if(response.status===409)throw Object.assign(Error(conflict),{code:'changed'});
    check(response.ok&&!response.redirected,'Google Drive 请求失败（'+response.status+'），请检查授权或稍后重试。');
    return response;
  }
  async function generate(count) {
    const data=json(await read(await call(api+'/generateIds',{space,count}),8192));
    check(data?.space===space&&Array.isArray(data.ids)&&data.ids.length===count&&
      data.ids.every(idOK)&&new Set(data.ids).size===count,invalid);
    return data.ids;
  }
  async function metadata(id,optional=false) {
    check(idOK(id),invalid);
    const response=await call(api+'/'+id,{fields},{},optional);
    if(!response)return null;
    const file=parse(json(await read(response,8192)));
    check(file.id===id,invalid);
    return file;
  }
  async function media(file) {
    const text=await read(await call(api+'/'+file.id,{alt:'media'}),file.size);
    check(bytes(text)===file.size&&await digest(text)===file.hash,invalid);
    return text;
  }
  async function insert(id,next,text,base) {
    const revision=base?base.revision+1:0;
    const hash=await digest(text);
    const appProperties={bbVault:base?.vault??id,bbRevision:String(revision),bbNext:next,bbHash:hash};
    if(base)Object.assign(appProperties,{bbPrevious:base.id,bbPreviousHash:base.hash});
    const info={id,name:nameOf(revision),mimeType:mime,parents:[space],appProperties};
    const boundary='bb-'+crypto.randomUUID();
    const part='--'+boundary+'\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n';
    const body=part+JSON.stringify(info)+'\r\n'+part+text+'\r\n--'+boundary+'--\r\n';
    const response=await call(upload,{uploadType:'multipart',fields},{
      method:'POST',headers:{'Content-Type':'multipart/related; boundary='+boundary},body
    });
    const file=parse(json(await read(response,8192)));
    check(file.id===id&&file.next===next&&file.revision===revision&&file.size===bytes(text)&&file.hash===hash,invalid);
    if(base)linked(base,file);
    check(await media(file)===text,invalid);
    return file;
  }
  async function list() {
    const map=new Map(),ids=new Set(),pages=new Set();
    const params={spaces:space,pageSize:100,fields:'nextPageToken,incompleteSearch,files('+fields+')'};
    for(;;) {
      const data=json(await read(await call(api,params),1024*1024));
      check(Array.isArray(data?.files)&&!data.incompleteSearch,invalid);
      for(const item of data.files) {
        check(typeof item?.name==='string'&&idOK(item.id),invalid);
        if(!item.name.startsWith(prefix)&&!item.appProperties?.bbVault)continue;
        const f=parse(item);
        check(!map.has(f.revision)&&!ids.has(f.id),duplicate);
        ids.add(f.id);
        map.set(f.revision,f);
      }
      const token=data.nextPageToken;
      if(token===undefined)break;
      check(typeof token==='string'&&token.length&&token.length<=4096&&!pages.has(token)&&pages.size<100,invalid);
      pages.add(token);
      params.pageToken=token;
    }
    // 建库请求可能成功但未收到回应。列表尚未显示时，按原 ID 查证，绝不分配第二个库。
    const expectedId=knownId??reservation?.id;
    if(expectedId!==undefined) {
      const root=map.get(0)??await metadata(expectedId,true);
      check(!knownId||root,identity);
      if(root) {
        check(!root.revision&&root.id===expectedId&&(!reservation||root.next===reservation.next),identity);
        map.set(0,root);
      }
    }
    const root=map.get(0);
    for(const f of map.values()) {
      check(f.vault===root?.id,identity);
      const previous=map.get(f.revision-1);
      if(previous)linked(previous,f);
    }
    return map;
  }
  function requireOpen() {
    check(vault&&key,'请先连接 Google Drive 书签库。');
  }
  function checkRoot(map) {
    check(map.has(0)&&sameFile(vault,map.get(0)),identity);
  }
  async function bind(map) {
    const root=map.get(0);
    const data=json(await media(root));
    check(data?.format==='bookmark-bridge/key/1'&&data.id===root.id&&data.next===root.next&&
      data.sandbox===sandbox&&typeof data.key==='string'&&/^[A-Za-z0-9+/]{43}=$/.test(data.key),invalid);
    const raw=Uint8Array.from(atob(data.key),c=>c.charCodeAt(0));
    check(encode(raw)===data.key,invalid);
    if(latest&&map.has(latest.revision))check(sameFile(latest,map.get(latest.revision)),conflict);
    key=await importKey(raw);
    vault=root;
    entries=undefined;
    const observed=map.get(Math.max(...map.keys()));
    if(!latest||observed.revision>latest.revision)latest=observed;
    return {id:root.id,key:raw};
  }
  async function open(pending) {
    previewed=false;
    if(pending!==undefined) {
      check(!vault&&idOK(pending?.id)&&idOK(pending.next)&&pending.id!==pending.next,invalid);
      check(!reservation||reservation.id===pending.id&&reservation.next===pending.next,identity);
      reservation={id:pending.id,next:pending.next};
    }
    const map=await list();
    if(vault)checkRoot(map);
    if(map.size)return bind(map);
    previewed=true;
    return null;
  }
  async function create(raw,persist=async()=>{}) {
    check(previewed&&!vault,'请先确认 Google Drive 中没有现有书签库。');
    previewed=false;
    check(raw instanceof Uint8Array&&raw.length===32,invalid);
    const secret=encode(raw);
    if(!reservation) {
      const [id,next]=await generate(2);
      reservation={id,next};
    }
    const {id,next}=reservation;
    // 首次建库没有共享 ID，跨端同时初始化需停下核对，不能按重名替换或删除。
    check(!(await list()).size,conflict);
    await persist({id,next});
    const text=JSON.stringify({format:'bookmark-bridge/key/1',id,next,sandbox,key:secret});
    const file=await insert(id,next,text);
    const map=await list();
    check(map.has(0)&&sameFile(file,map.get(0))&&map.size===1,conflict);
    return bind(map);
  }
  async function catalogue() {
    requireOpen();
    const map=await list();
    checkRoot(map);
    if(latest&&map.has(latest.revision))check(sameFile(latest,map.get(latest.revision)),conflict);
    let current=map.get(Math.max(...map.keys()));
    // 列表可能落后于文件读取。沿预分配 ID 追到第一处 404，拒绝已观察到的版本回退。
    for(let hops=0;;hops++) {
      check(hops<32,conflict);
      const next=await metadata(current.next,true);
      if(!next)break;
      linked(current,next);
      map.set(next.revision,next);
      current=next;
    }
    check(!latest||current.revision>latest.revision||sameFile(latest,current),conflict);
    // 轮换可移除更早的文件。保留范围内有缺页时按前一个 ID 补查，缺失则停止。
    let tail=current;
    for(let n=1;n<keep&&tail.revision>1;n++) {
      const before=map.get(tail.revision-1)??await metadata(tail.previous);
      linked(before,tail);
      map.set(before.revision,before);
      tail=before;
    }
    if(tail.revision===1)linked(vault,tail);
    entries=map;
    latest=current;
    return {items:[],snapshot:head(current)};
  }
  async function snapshot(revision) {
    requireOpen();
    if(!entries)await catalogue();
    const file=entries.get(revision);
    check(file&&revision>0&&revision>latest.revision-keep,conflict);
    return media(file);
  }
  async function inspect(file,text) {
    const result=await downloadSnapshot({snapshot:async()=>text},key,head(file),sandbox);
    const {meta,lib}=result.model;
    check(!meta.legacy.length&&!meta.seedId,invalid);
    return [lib,meta.epoch,meta.origin].join('/');
  }
  async function prune(file,lineage) {
    if(file.revision<=keep)return;
    const map=await list();
    checkRoot(map);
    check(map.has(file.revision)&&sameFile(file,map.get(file.revision)),invalid);
    const chain=[file];
    while(map.has(chain.at(-1).revision-1)) {
      const previous=map.get(chain.at(-1).revision-1);
      linked(previous,chain.at(-1));
      chain.push(previous);
    }
    // appDataFolder 无回收站。只清理已连续关联、回读解密、再次核对元数据的历史快照。
    for(const old of chain.slice(keep).reverse()) {
      if(!old.revision)continue;
      check(await inspect(old,await media(old))===lineage,invalid);
      check(sameFile(old,await metadata(old.id)),invalid);
      await call(api+'/'+old.id,{},{method:'DELETE'});
      entries.delete(old.revision);
    }
  }
  async function commit(base,text,legacy=[]) {
    requireOpen();
    check(Array.isArray(legacy)&&!legacy.length&&typeof text==='string'&&text.length&&bytes(text)<maxBytes,invalid);
    const {snapshot:current}=await catalogue();
    check(equal(current,base),conflict);
    const before=latest;
    const revision=before.revision+1,hash=await digest(text);
    check(Number.isSafeInteger(revision),invalid);
    if(before.revision&&before.hash===hash)return current;
    const lineage=await inspect({id:before.next,revision,hash},text);
    if(before.revision)check(await inspect(before,await media(before))===lineage,invalid);
    const [next]=await generate(1);
    check(next!==before.next&&next!==before.id&&next!==vault.id,invalid);
    check(sameFile(before,await metadata(before.id)),identity);
    const file=await insert(before.next,next,text,before);
    entries.set(revision,file);
    latest=file;
    // 已回读的提交独立于轮换。断网或无法证明归属时保留多余副本，下一次提交再试。
    try {await prune(file,lineage);} catch {}
    return head(file);
  }
  return {open,create,catalogue,snapshot,commit};
}
