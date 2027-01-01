// 将一次原生快照差异编成云端事件。所有工作只在内存进行，调用者在持久化后才上传。
import {check,materialize,pack,titleOf,urlOf} from '../shared/public/engine.mjs';

const stale='原生书签与云端基线或 ID 映射不一致，请重新核对连接范围。';
const invalid='原生书签结构或标识异常，已暂停同步。';
const conflict='原生变更未能按原样重放，请先核对书签和冲突。';
const validId=id=>typeof id==='string'&&id.length>0&&id.length<=1024&&id!=='prototype'&&!Object.hasOwn(Object.prototype,id);
const sameUrl=(local,remote)=>local===remote||!!(local&&remote&&local===new URL(remote).href);
const signature=n=>JSON.stringify([n.title,n.url?new URL(n.url).href:null]);

// 保留原生 ID 作为唯一身份。重名或同址的项目不能替代另一个项目。
function flatten(snapshot) {
  check(validId(snapshot?.rootId),invalid);
  const nodes=new Map();
  function walk(tree,parent,depth) {
    check(Array.isArray(tree)&&depth<=64,invalid);
    for(const [index,n] of tree.entries()) {
      check(validId(n?.id)&&n.id!==snapshot.rootId&&!nodes.has(n.id)&&nodes.size<50000,invalid);
      titleOf(n.title);
      nodes.set(n.id,{n,parent,index});
      if(n.children!==undefined) {
        check(n.url===undefined,invalid);
        walk(n.children,n.id,depth+1);
      } else urlOf(n.url);
    }
  }
  walk(snapshot.tree,snapshot.rootId,0);
  return nodes;
}

function verify(native,remote,ids,reason) {
  check(native.length===remote.length,reason);
  for(const [i,n] of native.entries()) {
    const cloud=remote[i];
    check(ids.get(n.id)===cloud.id&&n.title===cloud.title&&sameUrl(n.url,cloud.url)&&
      !!n.children===!!cloud.children,reason);
    if(n.children)verify(n.children,cloud.children,ids,reason);
  }
}

// 找出不必移动的最长有序子列。拖动第一项到末尾只发一次移动。
function stationary(current,desired) {
  const rank=new Map(current.map((n,i)=>[n.id,i]));
  const tails=[],previous=[];
  for(const id of desired) {
    const value=rank.get(id);
    check(value!==undefined,conflict);
    let lo=0,hi=tails.length;
    while(lo<hi) {
      const mid=(lo+hi)>>1;
      if(rank.get(tails[mid])<value)lo=mid+1;
      else hi=mid;
    }
    previous[value]=tails[lo-1];
    tails[lo]=id;
  }
  const keep=new Set();
  for(let id=tails.at(-1);id!==undefined;id=previous[rank.get(id)]) keep.add(id);
  return keep;
}

export async function capture(key,files,before,after,mapping) {
  const old=flatten(before),live=flatten(after);
  check(before.rootId===after.rootId,'同步范围的根目录已变化，请重新核对。');
  check(mapping&&typeof mapping==='object'&&!Array.isArray(mapping)&&
    [null,Object.prototype].includes(Object.getPrototypeOf(mapping)),stale);
  const ids=new Map(Object.entries(mapping));
  check(ids.size===old.size,stale);
  const model=await materialize(key,files);
  verify(before.tree,model.tree,ids,stale);
  const summary={created:0,updated:0,moved:0,removed:0};
  const gone=new Set();
  for(const [id,{n}] of old)if(!live.has(id)) {
    gone.add(signature(n));
    summary.removed++;
  }
  for(const [id,{n}] of live) {
    const prior=old.get(id)?.n;
    if(prior)check(!!prior.children===!!n.children,'同一原生标识的项目类型发生变化，请核对。');
    else check(!gone.has(signature(n)),'检测到书签标识可能已重建，请核对后重新连接。');
  }

  const {library}=model,output={...files},moved=new Set();
  const cloudId=id=>id===before.rootId?'root':ids.get(id);
  const record=id=>library.records.get(cloudId(id));
  let deps=model.heads;
  // 直接用既有条件事件格式。页面的手工新增表单会拒绝同名或同址，不能将其用于原生差异。
  async function emit(change) {
    const id=crypto.randomUUID();
    const event={kind:'change',lib:model.lib,id,at:Date.now(),deps,change};
    await library.replay(event);
    check(!library.pending.has(id),conflict);
    Object.assign(output,await pack(key,event));
    deps=[id];
    return id;
  }

  // 按新树的先父后子顺序创建和迁移。在回收旧目录之前先把仍存在的后代移出去。
  for(const [id,{n,parent,index}] of live) {
    const p=record(parent);
    if(!old.has(id)) {
      const created=await emit({action:'create',parentId:p.node.id,title:n.title,...(n.url?{url:n.url}:{})});
      check(library.records.get(created)?.node.id===created,'新建项目与其他项目完全相同，合并会丢失独立标识，请先核对。');
      ids.set(id,created);
      summary.created++;
      continue;
    }
    const r=record(id);
    const change={action:'edit',target:r.node.id,life:r.life};
    if(n.title!==r.node.title)change.title=[r.node.title,n.title];
    if(n.url!==old.get(id).n.url&&n.url!==r.node.url)change.url=[r.node.url,n.url];
    if(change.title||change.url)summary.updated++;
    if(r.parentId!==p.node.id) {
      // 尽可能把跨目录移动和位置变更合在同一笔事件中。
      change.move=library.moveTo(r,p,Math.min(index,p.node.children.length));
      moved.add(id);
    }
    if(change.title||change.url||change.move)await emit(change);
  }

  for(const [id,{parent}] of old)if(!live.has(id)) {
    if(parent===before.rootId||live.has(parent)) {
      const r=record(id);
      await emit({action:'trash',target:r.node.id,life:r.life,snapshot:await library.snapshot(r)});
    }
    ids.delete(id);
  }

  async function align(parent,children) {
    const p=record(parent),list=p.node.children;
    check(list.length===children.length,conflict);
    const desired=children.map(n=>cloudId(n.id));
    if(desired.every((id,i)=>list[i].id===id))return;
    // 新项和已跨目录的项目可能仍需定位，不要为了它们再移动未动过的旧书签。
    const fixed=children.filter(n=>old.has(n.id)&&!moved.has(n.id));
    const keep=stationary(list,fixed.map(n=>cloudId(n.id)));
    let next;
    for(let i=children.length-1;i>=0;i--) {
      const {id}=children[i],r=record(id);
      if(!keep.has(r.node.id)) {
        const from=list.indexOf(r.node),anchor=next?list.indexOf(next):list.length;
        const position=anchor-Number(from<anchor);
        if(from!==position) {
          await emit({action:'edit',target:r.node.id,life:r.life,move:library.moveTo(r,p,position)});
          if(old.has(id))moved.add(id);
        }
      }
      next=r.node;
    }
  }
  await align(after.rootId,after.tree);
  for(const [id,{n}] of live)if(n.children)await align(id,n.children);
  summary.moved=moved.size;

  // 独立解密重放，防止单步模拟与云端按依赖重排的最终结果有差异。
  const replay=deps===model.heads?model:await materialize(key,output);
  check(replay.disputes.length===model.disputes.length&&ids.size===live.size,conflict);
  verify(after.tree,replay.tree,ids,conflict);
  return {files:output,mapping:Object.fromEntries(ids),summary};
}
