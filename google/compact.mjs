// 快照协议。Drive 只接收密文。服务器锁内比较版本，客户端按设备回执核对未确认的提交。
import {check,checkpoint,materialize,decrypt,pack,digest,seedName,uuid,filePattern} from '../shared/public/engine.mjs';
import {backupText,readBackup,reconcile} from '../shared/public/store.mjs';

const mismatch='快照与本机收藏不属于同一条版本链。已保留所有本地数据，未覆盖云端。';
const changed='快照版本或内容已变化。已保留本机副本，稍后重试。';
const older='云端脚本尚未升级或快照索引丢失。请检查原部署，勿重新建库。';
const format='bookmark-bridge/snapshot/1';
const json=JSON.stringify;
const sorted=files=>Object.keys(files).sort();
const equal=(a,b)=>json(a)===json(b);
const hex=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const sameHead=(a,b)=>a?.revision===b?.revision&&a?.id===b?.id&&a?.hash===b?.hash;
const withItems=(drive,items)=>({...drive,list:(()=>{let first=true;return async()=>{
  if(first){first=false;return items;}
  return drive.list();
};})()});

function validateMeta(m,revision,sandbox) {
  check(m?.format===format&&m.revision===revision&&m.sandbox===sandbox&&
    typeof m.epoch==='string'&&uuid.test(m.epoch)&&hex(m.origin)&&
    typeof m.seedId==='string'&&Array.isArray(m.legacy)&&m.legacy.every(n=>filePattern.test(n))&&
    m.writers&&typeof m.writers==='object'&&!Array.isArray(m.writers)&&
    Object.entries(m.writers).every(([k,v])=>uuid.test(k)&&hex(v)),mismatch);
}
function verified(data,head,files) {
  const keys=sorted(files);
  check(keys.length===1&&keys[0]!==seedName,changed);
  return {files,confirmed:{[keys[0]]:head.hash},head,device:data.device||crypto.randomUUID(),
    lastSuccess:Date.now(),error:''};
}
export async function downloadSnapshot(remote,key,head,sandbox) {
  const text=await remote.snapshot(head.revision);
  check(await digest(text)===head.hash,changed);
  const files=await readBackup(key,text);
  check(sorted(files).length===1&&!files[seedName],changed);
  const model=await materialize(key,files);
  validateMeta(model.meta,head.revision,sandbox);
  return {text,files,model};
}
export function sameLibrary(a,b) {
  // 序列化的快照还必须保留可恢复子树和后续操作依赖的身份、版本及别名。
  const signature=m=>{
    const l=m.library;
    return [m.lib,m.tree,m.trash,m.recent,m.disputes,m.issues,m.updatedAt,[...l.bin],
      [...l.records].map(([id,r])=>[id,r.node.id,r.parentId,r.life,r.place,r.order,r.node.title,
        r.node.url,r.node.children?.map(n=>n.id)]).sort(([a],[b])=>a<b?-1:a>b?1:0),
      [...l.changed].sort(),l.added,[...l.pending]];
  };
  return equal(signature(a),signature(b));
}
export async function snapshotText(key,files,meta) {
  const before=await materialize(key,files);
  const compacted=await checkpoint(key,files,meta);
  const text=await backupText(key,compacted);
  const after=await materialize(key,await readBackup(key,text));
  check(sameLibrary(before,after)&&equal(meta,after.meta),'快照试读内容不一致，已中止。');
  return text;
}
// 迁移前校验目录所有条目。旧协议已确认的操作在首次迁移中只保留固定的摘要清单，
// 不再追加历史操作。离线设备据此区分已入库但没收到应答的旧操作和本机待上传操作。
export async function prepareFirst(key,files,sandbox,legacy=[]) {
  const keys=sorted(files);
  const seed=legacy.find(f=>f.name===seedName);
  if(legacy.length)check(seed&&equal(keys,legacy.map(f=>f.name).sort()),mismatch);
  const origin=await digest(files[seedName]??json(keys));
  const meta={format,revision:1,epoch:crypto.randomUUID(),sandbox,origin,seedId:seed?.id||'',
    legacy:legacy.length?keys:[],writers:{}};
  return snapshotText(key,files,meta);
}
export async function firstCommit(remote,key,catalogue,files,sandbox,prepared) {
  check(catalogue.snapshot?.revision===0,changed);
  const text=prepared??await prepareFirst(key,files,sandbox,catalogue.items);
  const expected=await materialize(key,files);
  const trial=await materialize(key,await readBackup(key,text));
  validateMeta(trial.meta,1,sandbox);
  const legacy=catalogue.items.map(i=>i.name).sort();
  check(equal(legacy,trial.meta.legacy)&&(!legacy.length||equal(legacy,sorted(files)))&&
    trial.meta.seedId===(catalogue.items.find(i=>i.name===seedName)?.id??'')&&
    trial.meta.origin===await digest(files[seedName]??json(sorted(files))),mismatch);
  check(sameLibrary(trial,expected),changed);
  const head=await remote.commit(catalogue.snapshot,text,catalogue.items);
  const current=await downloadSnapshot(remote,key,head,sandbox);
  check(current.text===text&&sameLibrary(expected,current.model),changed);
  return {head,...current};
}

// 只消去已折入基线的依赖。原事件的身份、修改前提、离线分支的依赖关系全部保留。
export async function rebase(key,base,local,pending) {
  const out={...base};
  if(!pending.length)return out;
  await materialize(key,local);
  const events=await Promise.all(pending.map(name=>decrypt(key,local[name])));
  const ids=new Set(events.map(e=>e.id));
  for(const e of events) {
    check(e.kind==='change'&&Array.isArray(e.deps),mismatch);
    const deps=e.deps.filter(id=>ids.has(id));
    Object.assign(out,await pack(key,{...e,deps}));
  }
  await materialize(key,out);
  return out;
}
function checkLineage(data,local,remote,head) {
  const m=remote.meta;
  check(local.lib===remote.lib,mismatch);
  if(data.head) {
    check(local.meta?.epoch===m.epoch&&local.meta.origin===m.origin&&
      local.meta.seedId===m.seedId&&equal(local.meta.legacy,m.legacy)&&local.meta.sandbox===m.sandbox&&
      local.meta.revision===data.head.revision&&m.revision>=data.head.revision,mismatch);
    if(m.revision===data.head.revision)check(sameHead(head,data.head),changed);
  } else {
    check(data.files[seedName]&&data.confirmed[seedName]&&m.seedId&&
      JSON.parse(data.confirmed[seedName])[0]===m.seedId,mismatch);
    const known=new Set(m.legacy);
    check(Object.keys(data.confirmed).every(n=>known.has(n)),mismatch);
  }
}
async function exchange(data,key,remote,head,sandbox,persist) {
  const keys=sorted(data.files);
  if(data.head) {
    check(head.revision>=data.head.revision,changed);
    if(head.revision===data.head.revision)check(sameHead(data.head,head),changed);
    const known=Object.keys(data.confirmed);
    check(known.length===1&&data.files[known[0]]&&data.confirmed[known[0]]===data.head.hash,mismatch);
    if(sameHead(data.head,head)&&keys.length===1) {
      const cached=await materialize(key,data.files);
      validateMeta(cached.meta,head.revision,sandbox);
      check(!data.intent&&!data.ack,mismatch);
      return {...data,lastSuccess:Date.now(),error:''};
    }
  }
  const {files,model}=await downloadSnapshot(remote,key,head,sandbox);
  if(!keys.length)return verified(data,head,files);
  const local=await materialize(key,data.files);
  checkLineage(data,local,model,head);
  const m=model.meta,device=data.device||crypto.randomUUID();
  check(uuid.test(device),mismatch);
  if(!data.head)check(m.origin===await digest(data.files[seedName]),mismatch);
  const seen=new Set(data.head?[]:m.legacy);
  const receipt=m.writers[device];
  // 上次请求返回中断后，只有云端回执与持久化提交标识完全对应，才跳过那一批。
  const ack=data.intent&&receipt===data.intent.proof?data.intent:data.ack;
  if(ack) {
    check(receipt===ack.proof&&Number.isSafeInteger(ack.base)&&ack.base<head.revision&&
      receipt===await digest(json([m.epoch,device,ack.base,ack.prior,ack.names])),mismatch);
    for(const name of [...ack.prior,...ack.names]) {
      check(data.files[name]&&!data.confirmed[name],mismatch);
      seen.add(name);
    }
  }else check(receipt===local.meta?.writers?.[device],mismatch);
  const pending=keys.filter(n=>!data.confirmed[n]&&!seen.has(n));
  if(!pending.length)return verified({...data,device},head,files);
  const combined=await rebase(key,files,data.files,pending);
  // 同一基线期间如连续丢失响应，累计已确认的名称。成功换基线后即丢弃这份临时清单。
  const prior=ack?[...ack.prior,...ack.names]:[];
  const proof=await digest(json([m.epoch,device,head.revision,prior,pending]));
  const next={...m,revision:head.revision+1,writers:{...m.writers,[device]:proof}};
  const text=await snapshotText(key,combined,next);
  // 只有本地持久化成功，才把本次提交发往云端。响应丢失时，新增的离线操作仍可区分。
  data.device=device;
  if(ack)data.ack=ack;
  data.intent={proof,base:head.revision,prior,names:pending};
  await persist(data);
  const committed=await remote.commit(head,text);
  const after=await downloadSnapshot(remote,key,committed,sandbox);
  check(after.text===text,changed);
  return verified(data,committed,after.files);
}
export async function syncDrive(data,key,remote,{sandbox=false,joining=false,persist=async()=>{},
  checkpoint=async()=>{},catalogue}={}) {
  const cat=catalogue??await remote.catalogue();
  const head=cat.snapshot;
  if(head?.revision) {
    check(!joining||!sorted(data.files).length,'云端已有书签库。请取消选择初始文件，重新连接。');
    return exchange(data,key,remote,head,sandbox,persist);
  }
  check(!data.head&&!data.intent&&!data.ack,older);
  if(head&&!cat.items.length&&joining&&sorted(data.files).length) {
    const first=await firstCommit(remote,key,cat,data.files,sandbox);
    return verified(data,first.head,first.files);
  }
  check(!sorted(data.files).length||!!data.files[seedName],older);
  // 老服务或尚未迁移的库仍可按原协议同步。迁移属于独立的显式操作。
  return reconcile(data,key,withItems(remote,cat.items),{joining,checkpoint});
}
