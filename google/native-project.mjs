// 输入来自已验证的云端模型与原生快照。只用映射认领节点，不按标题、网址或所在位置认领。
function requireSafe(ok,message='原生收藏结构异常，已暂停写入。') {
  if(!ok)throw Error(message);
}
const validId=id=>typeof id==='string'&&id.length>0&&id.length<=1024&&
  id!=='prototype'&&!Object.hasOwn(Object.prototype,id);
const folder=n=>Array.isArray(n.children);
const canInsert=(list,index)=>Number.isSafeInteger(index)&&index>=0&&index<=list.length;
function browserURL(raw) {
  requireSafe(typeof raw==='string'&&/^https?:\/\//i.test(raw)&&!/[\s\x00-\x1f\x7f\\<>"]/.test(raw));
  let value;
  try {value=new URL(raw);} catch {}
  requireSafe(value&&!value.username&&!value.password);
  return value.href;
}

// Map 的插入顺序是先父后子的遍历顺序，根不参与映射。
function indexTree(rootId,tree,cloud=false) {
  requireSafe(validId(rootId)&&Array.isArray(tree));
  const entries=new Map();
  function visit(parent,depth) {
    requireSafe(depth<=128);
    for(const [index,node] of parent.children.entries()) {
      requireSafe(node&&validId(node.id)&&node.id!==rootId&&!entries.has(node.id));
      requireSafe(typeof node.title==='string');
      if(folder(node))requireSafe(node.url===undefined);
      else requireSafe(node.children===undefined&&typeof node.url==='string');
      const url=cloud&&!folder(node)?browserURL(node.url):undefined;
      entries.set(node.id,{node,parent,index,url});
      if(folder(node))visit(node,depth+1);
    }
  }
  visit({id:rootId,children:tree},0);
  return entries;
}

export function nextNative(local,tree,mapping) {
  const here=indexTree(local.rootId,local.tree);
  const there=indexTree('root',tree,true);
  const issue='原生收藏的身份映射不完整或重复，请重新核对。';
  requireSafe(mapping&&[Object.prototype,null].includes(Object.getPrototypeOf(mapping)),issue);
  requireSafe(Object.keys(mapping).length===here.size,issue);
  const byCloud=new Map();
  for(const [id,entry] of here) {
    const cloudId=mapping[id];
    requireSafe(Object.hasOwn(mapping,id)&&validId(cloudId)&&cloudId!=='root'&&!byCloud.has(cloudId),issue);
    const target=there.get(cloudId);
    requireSafe(!target||folder(target.node)===folder(entry.node),'原生收藏类型已变化，不能覆盖。');
    byCloud.set(cloudId,entry);
  }

  // 先确定每个目标父链。即使父子关系反转，也会先把新的父节点移出原子树。
  for(const [cloudId,{node,parent,index,url}] of there) {
    const parentId=parent.id==='root'?local.rootId:byCloud.get(parent.id).node.id;
    const prior=byCloud.get(cloudId);
    if(!prior)return {cloudId,op:{action:'create',parentId,index,title:node.title,...(url?{url}:{})}};
    const {id}=prior.node;
    if(prior.parent.id!==parentId)return {cloudId,op:{action:'move',id,parentId,index}};
    const changeURL=prior.node.url!==node.url&&prior.node.url!==url;
    if(prior.node.title!==node.title||changeURL)
      return {cloudId,op:{action:'update',id,title:node.title,...(changeURL?{url}:{})}};
  }

  // 所有要保留的子项已移出待删目录。只逐个移除叶子，最后排序，避免删首项导致整列重排。
  for(const [id,{node}] of here) {
    const cloudId=mapping[id];
    if(!there.has(cloudId)&&!node.children?.length)return {cloudId,op:{action:'remove',id}};
  }
  for(const [cloudId,{index}] of there) {
    const prior=byCloud.get(cloudId);
    if(prior.index===index)continue;
    requireSafe(prior.index>index);
    return {cloudId,op:{action:'move',id:prior.node.id,parentId:prior.parent.id,index}};
  }
  return null;
}

// 一次操作的预期结果用于中断恢复。新建节点的日期与同步标志只能在浏览器回读后确定。
export function expectedAfter(local,op,createdId) {
  const result=structuredClone(local);
  const {rootId,tree}=result;
  const here=indexTree(rootId,tree);
  const {action,id,parentId,index,title,url}=op;
  const parent=parentId===rootId?{children:tree}:here.get(parentId)?.node;
  const item=here.get(id);
  requireSafe(action==='create'||item);
  if(action==='move'||action==='create')requireSafe(parent&&folder(parent));
  if(action==='create'||action==='update')requireSafe(typeof title==='string');
  if(action==='create') {
    requireSafe(validId(createdId)&&createdId!==rootId&&!here.has(createdId)&&canInsert(parent.children,index));
    const node=url===undefined?{id:createdId,title,children:[]}:{id:createdId,title,url:browserURL(url)};
    parent.children.splice(index,0,node);
  } else if(action==='update') {
    item.node.title=title;
    if(url!==undefined) {
      requireSafe(!folder(item.node));
      item.node.url=browserURL(url);
    }
  } else if(action==='move') {
    for(let p=parentId;p!==rootId;p=here.get(p).parent.id)requireSafe(p!==id);
    item.parent.children.splice(item.index,1);
    requireSafe(canInsert(parent.children,index));
    parent.children.splice(index,0,item.node);
  } else {
    requireSafe(action==='remove'&&!item.node.children?.length);
    item.parent.children.splice(item.index,1);
  }
  if(result.guards) {
    const guards=new Map(result.guards.map(row=>[row[0],row]));
    if(action==='create')guards.set(createdId,[createdId,null,null]);
    result.guards=[rootId,...indexTree(rootId,tree).keys()].map(key=>{
      requireSafe(guards.has(key));
      return guards.get(key);
    });
  }
  return result;
}
