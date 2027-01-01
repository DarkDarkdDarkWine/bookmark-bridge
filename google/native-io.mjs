// 只在实际存在且身份明确的原生目录中执行一步。外层负责备份、日志和冲突决策。
import {titleOf,urlOf} from '../shared/public/engine.mjs';

const roots=new Map([['bookmarks-bar','bar'],['other','other'],['mobile','mobile']]);
const legacy=new Map([['1','bar'],['2','other'],['3','mobile']]);
const invalid='无法唯一识别可写的原生书签目录，请核对浏览器配置和同步范围。';
const changed='原生书签或账号状态已变化，已暂停本次写入。请核对预览和备份。';
const unsafe='原生书签操作超出范围或参数无效，已停止。';
const interrupted='未能核对原生书签写入结果，请先核对本机内容和备份。';
function ensure(ok,message=unsafe) { if(!ok)throw Error(message); }
const validId=id=>typeof id==='string'&&id.length>0&&id.length<=1024&&
  id!=='prototype'&&!Object.hasOwn(Object.prototype,id);
const stable=x=>JSON.stringify(x,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)?
  Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
const kindOf=n=>n.folderType===undefined?legacy.get(n.id):roots.get(n.folderType);
const guard=n=>[n.id,n.dateAdded??null,n.syncing??null];

function select(raw,scope) {
  ensure(Array.isArray(raw)&&raw.length===1&&raw[0]?.id==='0'&&Array.isArray(raw[0].children),invalid);
  // 只把选定区域投影到返回值。全树 ID 用于排除重号及越界认领，不保留其他区域的内容。
  const all=new Map(),queue=[[raw[0],null]];
  for(const [n,parent] of queue) {
    ensure(validId(n?.id)&&!all.has(n.id),invalid);
    all.set(n.id,{n,parent});
    if(Array.isArray(n.children))for(const child of n.children)queue.push([child,n]);
  }
  const selected=new Map();
  if(scope?.kind==='folder') {
    const slot=all.get(scope.id);
    ensure(slot?.parent&&slot.parent!==raw[0]&&slot.n.url===undefined,invalid);
    let cursor=slot;
    while(cursor.parent!==raw[0]) {
      const {n,parent}=cursor;
      ensure(!n.unmodifiable&&n.folderType===undefined&&n.parentId===parent.id,invalid);
      cursor=all.get(parent.id);
    }
    ensure(kindOf(cursor.n)&&!cursor.n.unmodifiable&&cursor.n.parentId==='0',invalid);
    selected.set('folder',slot.n);
  } else {
    for(const n of raw[0].children) {
      const kind=kindOf(n);
      if(!kind||scope&&scope.kind!==kind)continue;
      ensure(!selected.has(kind)&&n.parentId==='0'&&!n.unmodifiable,invalid);
      selected.set(kind,n);
    }
    ensure(selected.has(scope?scope.kind:'bar'),invalid);
  }
  const snapshots={},positions=new Map(),identity=new Map();
  function copy(n,parent,depth,index,root) {
    ensure(depth<=64&&typeof n.title==='string'&&!n.unmodifiable&&
      (n.dateAdded===undefined||Number.isFinite(n.dateAdded))&&
      (n.syncing===undefined||typeof n.syncing==='boolean'),invalid);
    if(parent)ensure(n.parentId===parent.id&&n.folderType===undefined&&
      (n.index===undefined||n.index===index)&&
      (root.syncing===undefined||n.syncing===undefined||n.syncing===root.syncing),invalid);
    const node={id:n.id,title:n.title};
    identity.set(n.id,guard(n));
    positions.set(n.id,{node,parent,root,depth});
    if(n.url===undefined) {
      ensure(Array.isArray(n.children),invalid);
      node.children=n.children.map((child,i)=>copy(child,node,depth+1,i,root));
    } else {
      ensure(parent&&typeof n.url==='string'&&n.children===undefined,invalid);
      node.url=n.url;
    }
    return node;
  }
  for(const [kind,root] of selected) {
    const node=copy(root,null,0,0,root);
    snapshots[kind]={rootId:root.id,tree:node.children};
  }
  function snapshot() {
    for(const s of Object.values(snapshots)) {
      s.guards=[identity.get(s.rootId)];
      function visit(n) {
        s.guards.push(identity.get(n.id));
        if(n.children)n.children.forEach(visit);
      }
      s.tree.forEach(visit);
    }
    return scope?snapshots[scope.kind]:snapshots;
  }
  return {snapshot,positions,identity,all};
}

async function inspect(api,scope) {
  let raw;
  try {raw=await api.getTree();} catch {throw Error('无法读取原生书签，请核对书签权限。');}
  return select(raw,scope);
}
export async function readNative(api,scope) {
  ensure(scope?.kind);
  return (await inspect(api,structuredClone(scope))).snapshot();
}
export async function readForest(api) {return (await inspect(api,null)).snapshot();}

function content(op) {
  const title=titleOf(op.title);
  return op.url===undefined?{title}:{title,url:new URL(urlOf(op.url)).href};
}
function height(node) {
  let h=1;
  for(const child of node.children??[])h=Math.max(h,1+height(child));
  return h;
}

// 原生错误信息可能包含网址。界面只报告当前步骤未能核对，调用方保留待核验日志。
async function write(fn) {
  try {return await fn();} catch {throw Error(interrupted);}
}

async function apply(api,scope,before,op) {
  const expected=stable(before);
  const {snapshot,positions,identity,all}=await inspect(api,scope);
  ensure(stable(snapshot())===expected,changed);
  const {action,id,index,parentId}=op;
  const dest=positions.get(parentId);
  const item=positions.get(id);
  if(action==='create'||action==='move') {
    ensure(dest?.node.children&&Number.isSafeInteger(index)&&index>=0&&
      index<=dest.node.children.length-Number(action==='move'&&dest.node===item?.parent));
  }
  if(action!=='create')ensure(item?.parent); // 永不编辑、移动或删除范围根及系统目录。
  if(action==='create') {
    ensure(dest.depth<64);
    const data=content(op);
    const created=await write(()=>api.create({parentId,index,...data}));
    ensure(validId(created?.id)&&!all.has(created.id)&&created.parentId===parentId&&
      !created.unmodifiable&&created.folderType===undefined&&created.title===data.title&&
      created.url===data.url,interrupted);
    identity.set(created.id,guard(created));
    const node={id:created.id,...data};
    if(!data.url)node.children=[];
    dest.node.children.splice(index,0,node);
  } else if(action==='update') {
    const data=content(op);
    ensure(!data.url||!item.node.children);
    if(data.title!==item.node.title||data.url!==undefined&&data.url!==item.node.url) {
      await write(()=>api.update(id,data));
      Object.assign(item.node,data);
    }
  } else if(action==='move') {
    ensure(dest.root.syncing===item.root.syncing,'不能在浏览器账号同步状态不同的目录之间自动移动。');
    ensure(dest.depth+height(item.node)<=64);
    for(let cursor=dest;cursor;cursor=positions.get(cursor.parent?.id))ensure(cursor!==item);
    const from=item.parent.children.indexOf(item.node),same=item.parent===dest.node;
    if(!same||from!==index) {
      // Chromium 接收移动前的插入槽位，调用方传移动完成后的下标。
      await write(()=>api.move(id,{parentId,index:index+Number(same&&index>from)}));
      item.parent.children.splice(from,1);
      dest.node.children.splice(index,0,item.node);
    }
  } else if(action==='remove') {
    ensure(!item.node.children?.length,'仅可移除书签或已核验的空目录。');
    await write(()=>api.remove(id));
    item.parent.children.splice(item.parent.children.indexOf(item.node),1);
  } else throw Error(unsafe);
  const after=(await inspect(api,scope)).snapshot();
  ensure(stable(after)===stable(snapshot()),interrupted);
  return after;
}
export async function applyNative(api,scope,before,op) {
  ensure(scope?.kind);
  return apply(api,structuredClone(scope),before,structuredClone(op));
}
export async function applyForest(api,before,op) {
  return apply(api,null,before,structuredClone(op));
}
