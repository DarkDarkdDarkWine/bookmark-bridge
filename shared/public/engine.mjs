// 相同的加密记录集合必须在三端得到同一棵树。先按已知依赖重放，再校验每笔变更的前提。
import {check,digest,uuid,filePattern,fileName,seedName,decrypt,seed,pack,titleOf,urlOf,norm,codeOrder} from './records.mjs';
export * from './records.mjs';

const json=JSON.stringify;
const fingerprint=value=>digest(json(value));
// 不同请求可能产生完全一样的预览，只有同一笔冲突、同一版预览的决定才互斥。
const decisionKey=c=>json([c.target,c.context]);
const invalid='同步记录不完整或格式错误，请保留备份。';
const missing='有依赖记录尚未到达，已保留本机内容，稍后自动重试。';
const idOK=id=>typeof id==='string'&&(uuid.test(id)||/^s(?:\.\d+){1,64}$/.test(id));
const validParent=id=>id==='root'||idOK(id);
const compare=(a,b)=>a.at-b.at||codeOrder(a.id,b.id);
const field=(obj,k)=>Object.hasOwn(obj,k);
const isURL=n=>typeof n.url==='string';
const rootLabel='顶层';
const folderName=parts=>parts.length?parts.join(' › '):rootLabel;
const caption=n=>n.title+(n.url?'（'+n.url+'）':'');
const entry=(id,title,url)=>url===undefined?{id,title,children:[]}:{id,title,url};
const reject=reason=>({reason});
const positionOK=value=>Number.isSafeInteger(value)&&value>=0&&value<=100000;

function counts(node) {
  let books=0,folders=0,height=0;
  function visit(n,d) {
    height=Math.max(height,d);
    if(isURL(n))books++;
    else {folders++;for(const child of n.children)visit(child,d+1);}
  }
  visit(node,1);
  return {books,folders,height};
}
const quantity=n=>n.books+' 条书签、'+n.folders+' 个文件夹';

// 0.7 的新增记录没有依赖字段，先按父目录构建原始增量；0.8 使用稳定 ID 和前沿依赖。
// 不用客户端时钟推断哪次修改覆盖另一次。相互独立的操作有确定的展示顺序。
function schedule(events,initialIds) {
  const waiting=new Map(),dependents=new Map(),heads=new Set(events.keys());
  const known=new Set(initialIds);
  let ready=[];
  for(const e of events.values()) {
    const deps=e.kind==='add'?(uuid.test(e.parentId)&&!known.has(e.parentId)?[e.parentId]:[]):e.deps;
    check(Array.isArray(deps)&&deps.length<=50000&&new Set(deps).size===deps.length,invalid);
    waiting.set(e.id,deps.length);
    if(!deps.length)ready.push(e);
    for(const id of deps) {
      check(uuid.test(id)&&events.has(id),missing);
      heads.delete(id);
      if(!dependents.has(id))dependents.set(id,[]);
      dependents.get(id).push(e);
    }
  }
  const ordered=[];
  while(ready.length) {
    ready.sort((a,b)=>Number(a.change?.action==='trash')-Number(b.change?.action==='trash')||compare(a,b));
    const next=[];
    for(const e of ready) {
      ordered.push(e);
      for(const child of dependents.get(e.id)??[]) {
        const n=waiting.get(child.id)-1;
        waiting.set(child.id,n);
        if(!n)next.push(child);
      }
    }
    ready=next;
  }
  check(ordered.length===events.size,missing);
  // 兼容旧版的广度优先遍历。即使同名目录折叠，别名下的子项仍按旧版分组。
  const byParent=new Map(),legacy=[],modern=[];
  for(const e of ordered) {
    if(e.kind!=='add'){modern.push(e);continue;}
    if(!byParent.has(e.parentId))byParent.set(e.parentId,[]);
    byParent.get(e.parentId).push(e);
  }
  for(const parent of initialIds) {
    for(const e of (byParent.get(parent)??[]).sort(compare)) {
      legacy.push(e);initialIds.push(e.id);
    }
  }
  check(legacy.length+modern.length===ordered.length,missing);
  return {ordered:[...legacy,...modern],heads:[...heads].sort()};
}

function validate(c) {
  check(c&&typeof c==='object',invalid);
  if(c.action==='create') {
    check(validParent(c.parentId),invalid);
    titleOf(c.title);
    if(c.url!==undefined)urlOf(c.url);
    return;
  }
  check(idOK(c.target),invalid);
  if(c.action==='resolve') {
    check(uuid.test(c.target)&&['apply','keep'].includes(c.choice)&&typeof c.context==='string',invalid);
    return;
  }
  check(typeof c.life==='string',invalid);
  if(c.action==='trash') {
    check(typeof c.snapshot==='string',invalid);
    return;
  }
  check(c.action==='edit'||c.action==='restore',invalid);
  if(c.move)check(validParent(c.move.parentId)&&positionOK(c.move.position)&&
    typeof c.move.order==='string'&&typeof c.move.place==='string'&&typeof c.move.life==='string',invalid);
  if(c.action==='restore')check(c.move&&!c.title&&!c.url,invalid);
  else {
    check(c.move||c.title||c.url,invalid);
    for(const k of ['title','url'])if(field(c,k)) {
      check(Array.isArray(c[k])&&c[k].length===2,invalid);
      c[k].forEach(k==='title'?titleOf:urlOf);
    }
  }
}

class Library {
  constructor(initial) {
    this.records=new Map();
    this.bin=new Map();
    this.pending=new Map();
    this.decisions=new Map();
    this.added=[];
    this.changed=new Set();
    this.root=entry('root','',undefined);
    const load=(parent,items,prefix)=>{
      items.forEach(({title,url,children},i)=>{
        const n=entry(prefix+'.'+i,title,url);
        parent.children.push(n);
        this.register(n,parent.id);
        if(children)load(n,children,n.id);
      });
    };
    load(this.root,initial,'s');
    this.register(this.root,null);
  }
  register(node,parentId) {
    this.records.set(node.id,{node,parentId,life:'',place:'',order:''});
  }
  // 整个回收站子树都不可写。父链同时用于阻止把目录移到其子孙下。
  route(id) {
    const chain=[];
    let r=this.records.get(id);
    while(r&&r.node!==this.root) {
      if(this.bin.has(r.node.id))return null;
      chain.unshift(r.node);
      check(chain.length<=64,invalid);
      r=this.records.get(r.parentId);
    }
    return r?chain:null;
  }
  path(id) {
    const route=this.route(id);
    if(route)return folderName(route.map(n=>n.title));
    const target=this.records.get(id);
    return target?target.node.title+'（回收站）':'目标目录不可用';
  }
  parent(id) {
    const r=this.records.get(id);
    return r?.node.children&&this.route(id)?r:null;
  }
  // 目录删除前核对整棵子树。另一端若刚添加、移动或编辑了后代，原确认不再适用。
  snapshot(r) {
    return fingerprint([r.parentId,r.place,r.node]);
  }
  moveTo(r,parent,position) {
    return {parentId:parent.node.id,position,place:r.place,order:parent.order,life:parent.life};
  }
  // commit=false 为只读试算。force 仅供已预览的冲突决策使用，仍校验层级和目标存在性。
  async attempt(c,id,at,commit=false,force=false) {
    if(c.action==='create') {
      const p=this.parent(c.parentId);
      if(!p)return reject('目标文件夹在回收站或尚不可用，请先恢复目录。');
      if(this.route(p.node.id).length>=64)return reject('目录层级过深。');
      if(commit) {
        // 只能合并同位置、同内容且从未变更过的新建事件。原有或被改名、移动的节点绝不借用 ID。
        const same=p.node.children.find(n=>uuid.test(n.id)&&!this.changed.has(n.id)&&
          !this.records.get(n.id).place&&n.title===c.title&&n.url===c.url);
        if(same) this.records.set(id,this.records.get(same.id));
        else {
          const node=entry(id,c.title,c.url);
          this.register(node,p.node.id);
          p.node.children.push(node);
          p.order=id;
          if(node.url)this.added.push(node.id);
        }
      }
      return {};
    }
    const r=this.records.get(c.target);
    if(!r)return reject('原项目不可用，请先处理关联冲突。');
    const n=r.node,bin=this.bin.get(n.id),restore=c.action==='restore';
    if(c.action==='trash'&&bin)return {noop:true};
    if(restore&&!bin)return reject('项目已经恢复，请在收藏页核对。');
    if(!restore&&!this.route(n.id))return reject('项目已被移入回收站，请先恢复。');
    if(!force&&r.life!==c.life)return reject('项目已被删除或恢复。');
    const old=this.records.get(r.parentId);
    if(c.action==='trash') {
      if(!force&&c.snapshot!==await this.snapshot(r))return reject('项目或其下的内容已被另一端修改。');
      if(commit) {
        const position=old.node.children.indexOf(n);
        check(position!==-1,invalid);
        this.bin.set(n.id,{at,position,parentId:r.parentId,path:this.path(r.parentId)});
        old.node.children.splice(position,1);
        old.order=r.life=id;
      }
      return {};
    }
    if(c.url&&!isURL(n))return reject('文件夹无法修改网址。');
    for(const k of ['title','url']) {
      if(c[k]&&!force&&!c[k].includes(n[k]))return reject(k==='title'?'同一名称被两端修改。':'同一网址被两端修改。');
    }
    let p,position;
    if(c.move) {
      const move=c.move;
      p=this.parent(move.parentId);
      if(!p)return reject('目标文件夹已不可用，请先恢复。');
      const chain=this.route(p.node.id);
      if(chain.includes(n))return reject('不能移动到自身或子目录中。');
      if(chain.length+counts(n).height>64)return reject('移动后目录层级过深。');
      const limit=p.node.children.length-Number(!restore&&old===p);
      if(move.position>limit)return reject('请求的位置已不存在，请保留现状后手动选择新位置。');
      position=move.position;
      if(!force&&(r.place!==move.place||p.order!==move.order||p.life!==move.life)) {
        if(!restore&&old===p&&p.node.children.indexOf(n)===move.position)position=undefined;
        else return reject('另一端已更改项目位置或目标目录顺序。');
      }
    }
    if(commit) {
      if(c.title||c.url||c.move&&r.parentId!==c.move.parentId)this.changed.add(n.id);
      if(position!==undefined) {
        if(restore){this.bin.delete(n.id);r.life=id;}
        else {
          const prior=old.node.children.indexOf(n);
          check(prior>=0,invalid);
          old.node.children.splice(prior,1);
          old.order=id;
        }
        p.node.children.splice(position,0,n);
        r.parentId=p.node.id;
        r.place=p.order=id;
      }
      for(const k of ['title','url']) if(c[k])n[k]=c[k][1];
    }
    return {};
  }
  describe(c) {
    const r=this.records.get(c.target);
    const label=r?caption(r.node):'原项目暂不可用';
    const move=c.move?'移动到「'+this.path(c.move.parentId)+'」第 '+(c.move.position+1)+' 项':'';
    if(c.action==='create')return '新增「'+caption(c)+'」至「'+this.path(c.parentId)+'」。';
    if(c.action==='trash')return '将「'+label+'」移至回收站，影响 '+(r?quantity(counts(r.node)):'原项目')+'。';
    if(c.action==='restore')return '恢复「'+label+'」，'+move+'。';
    const edits=[c.title?'改名为「'+c.title[1]+'」':'',c.url?'改址为 '+c.url[1]:'',move].filter(Boolean);
    return '当前「'+label+'」。请求'+edits.join('，')+'。';
  }
  async dispute(event) {
    const {change:c,reason,id,at}=event;
    const r=this.records.get(c.target);
    const tryAgain=await this.attempt(c,id,at,false,true);
    const canApply=!tryAgain.reason&&!tryAgain.noop;
    const description=reason+' '+this.describe(c)+(tryAgain.reason?' '+tryAgain.reason:'');
    const parent=this.records.get(c.move?.parentId??c.parentId);
    const context=await fingerprint([description,canApply,event.retry,r?.life,r?.place,r?.parentId,
      r?await this.snapshot(r):null,parent?.life,parent?.order]);
    const title=c.action==='create'?c.title:r?.node.title??'待核对项目';
    return {id,title,description,canApply,context};
  }
  async replay(event) {
    const {id,at}=event;
    const c=event.kind==='add'?{action:'create',parentId:event.parentId,title:event.title,url:event.url}:event.change;
    validate(c);
    if(c.action==='resolve') {
      const issue=this.pending.get(c.target);
      if(!issue)return;
      const current=await this.dispute(issue);
      if(current.context!==c.context)return;
      // 对同一份预览给出相反答复时，两份决定都先不应用，保持两种选项可重新选择。
      const votes=this.decisions.get(decisionKey(c));
      if(votes.choices.size>1) {
        this.pending.set(c.target,{...issue,reason:'两端对同一冲突做出了不同选择，请再次核对。',retry:votes.ids});
        return;
      }
      if(c.choice==='apply') {
        if(!current.canApply)return;
        const result=await this.attempt(issue.change,issue.id,issue.at,true,true);
        if(result.reason)return;
      }
      this.pending.delete(c.target);
      return;
    }
    const result=await this.attempt(c,id,at,true);
    if(result.reason)this.pending.set(id,{id,at,change:c,reason:result.reason});
  }
  async result() {
    const tree=this.root.children,index=new Map(),urls=new Map(),issues=new Set();
    // 旧库中本来就有的重名书签不当作新冲突。
    const warn=(n,hit)=>{if(hit&&(uuid.test(n.id)||uuid.test(hit.id)||this.changed.has(n.id)||this.changed.has(hit.id)))
      issues.add(this.path(n.id)+' 与其他收藏同名或网址相同，已分别保留。');};
    const walk=(n,path)=>{
      index.set(n.id,{node:n,path,depth:path.length,parentId:this.records.get(n.id).parentId});
      if(n.url) {
        const key=new URL(n.url).href;
        warn(n,urls.get(key));urls.set(key,n);
      } else {
        const siblings=new Map();
        for(const child of n.children) {
          warn(child,siblings.get(norm(child.title)));siblings.set(norm(child.title),child);
          walk(child,[...path,child.title]);
        }
      }
    };
    walk(this.root,[]);
    const trash=[...this.bin].map(([id,info])=>{
      const {node}=this.records.get(id);
      const {books,folders}=counts(node);
      return {id,title:node.title,url:node.url,...info,books,folders};
    }).reverse();
    const disputes=[];
    for(const event of this.pending.values())disputes.push(await this.dispute(event));
    return {tree,index,urls,trash,disputes,issues:[...issues],recent:this.added.filter(id=>index.has(id)).reverse()};
  }
}

// 快照只保存当前状态及未决请求。保留原节点 ID、历史位置和版本前提，避免用可见树
// 重新建库时更换 ID，或让离线修改绕开删除、移动和并发编辑的检查。
function freezeLibrary(lib) {
  const rows=[],aliases=[];
  function visit(n) {
    const r=lib.records.get(n.id);
    rows.push([n.id,r.parentId,n.title,n.url??null,r.life,r.place,r.order]);
    n.children?.forEach(visit);
  }
  visit(lib.root);
  for(const id of lib.bin.keys())visit(lib.records.get(id).node);
  for(const [id,r] of lib.records)if(id!==r.node.id)aliases.push([id,r.node.id]);
  // 旧的冲突投票已经应用，或由 pending.retry 固定在下一次预览里。
  return {rows,aliases,bin:[...lib.bin],added:lib.added,changed:[...lib.changed],pending:[...lib.pending.values()]};
}

const uid=id=>typeof id==='string'&&uuid.test(id);
const version=id=>id===''||uid(id);
const list=(items,length)=>Array.isArray(items)&&(length===undefined||items.length===length);

function thawLibrary(snapshot) {
  const {rows,aliases,bin,added,changed,pending,at,lib}=snapshot;
  check(snapshot.v===1&&typeof lib==='string'&&/^[0-9a-f]{64}$/.test(lib)&&field(snapshot,'meta')&&
    [rows,aliases,bin,added,changed,pending].every(a=>list(a)),invalid);
  const library=new Library([]),records=library.records;
  const primary=id=>records.get(id)?.node.id===id;
  check(rows.length>0,invalid);
  for(const [i,row] of rows.entries()) {
    check(list(row,7),invalid);
    const [id,parentId,title,url,life,place,order]=row;
    check(version(life)&&version(place)&&version(order),invalid);
    if(i===0) {
      check(id==='root'&&parentId===null&&title===''&&url===null&&!life&&!place,invalid);
      records.get(id).order=order;
      continue;
    }
    check(idOK(id)&&!records.has(id)&&validParent(parentId)&&id!==parentId,invalid);
    if(url!==null)check(order==='',invalid);
    const n=entry(id,titleOf(title),url===null?undefined:urlOf(url));
    records.set(id,{node:n,parentId,life,place,order});
  }
  for(const pair of bin) {
    check(list(pair,2),invalid);
    const [id,info]=pair,r=records.get(id);
    check(r?.life&&info&&info.parentId===r.parentId&&!library.bin.has(id)&&
      Number.isSafeInteger(info.at)&&info.at>0&&info.at<=at&&positionOK(info.position)&&typeof info.path==='string',invalid);
    library.bin.set(id,info);
  }
  // 每条父链必须通向根。回收站的父位置仅用于恢复，单独计算每个保留子树的深度。
  const depths=new Map([['root',0]]);
  for(const [id,r] of records) {
    if(id==='root')continue;
    const path=new Set();
    let cursor=id;
    while(!depths.has(cursor)) {
      check(!path.has(cursor)&&records.has(cursor),invalid);
      path.add(cursor);
      cursor=records.get(cursor).parentId;
    }
    for(const child of [...path].reverse()) {
      const parent=records.get(child).parentId;
      check(records.get(parent).node.children,invalid);
      const depth=library.bin.has(child)?1:depths.get(parent)+1;
      check(depth<=64,invalid);
      depths.set(child,depth);
    }
    if(!library.bin.has(id))records.get(r.parentId).node.children.push(r.node);
  }
  for(const pair of aliases) {
    check(list(pair,2),invalid);
    const [alias,target]=pair;
    check(uid(alias)&&uid(target)&&!records.has(alias)&&primary(target),invalid);
    records.set(alias,records.get(target));
  }
  check(added.every(id=>uid(id)&&primary(id)&&records.get(id).node.url)&&new Set(added).size===added.length,invalid);
  library.added=added;
  for(const id of changed) {
    check(idOK(id)&&primary(id)&&!library.changed.has(id),invalid);
    library.changed.add(id);
  }
  for(const issue of pending) {
    check(issue&&uid(issue.id)&&!records.has(issue.id)&&!library.pending.has(issue.id)&&
      typeof issue.reason==='string'&&issue.reason&&Number.isSafeInteger(issue.at)&&issue.at>0&&issue.at<=at,invalid);
    validate(issue.change);
    check(issue.change.action!=='resolve'&&(!field(issue,'retry')||
      list(issue.retry)&&issue.retry.every(uid)&&new Set(issue.retry).size===issue.retry.length),invalid);
    library.pending.set(issue.id,issue);
  }
  return library;
}

export async function checkpoint(key,files,meta) {
  const model=await materialize(key,files);
  const event={kind:'checkpoint',v:1,at:model.updatedAt,lib:model.lib,
    meta:meta===undefined?model.meta??null:meta,...freezeLibrary(model.library)};
  return pack(key,event);
}

export async function materialize(key,files) {
  const names=Object.keys(files).sort();
  check(names.length>0,'云端尚未建库，请先在一端选择初始书签文件。');
  check(names.length<=50000,'同步记录超过 50,000 条，请先备份。');
  const events=new Map();
  let first,baseName,updatedAt=0;
  for(const name of names) {
    check(filePattern.test(name)&&(name===seedName||await fileName(files[name])===name),'文件校验失败，已暂停。');
    const event=await decrypt(key,files[name]);
    check(event&&Number.isSafeInteger(event.at)&&event.at>0);
    updatedAt=Math.max(updatedAt,event.at);
    if(event.kind==='seed') {
      const initial=await seed(event.tree,event.at);
      check(event.lib===initial.lib);
      check(!first&&name===seedName,'发现不同的初始库，已保留全部副本。请核对云端应用和备份。');
      first=initial;
      baseName=name;
    } else if(event.kind==='checkpoint') {
      check(!first&&name!==seedName,'发现不同的初始库，已保留全部副本。请核对云端应用和备份。');
      first=event;
      baseName=name;
    } else {
      check(name!==seedName&&['add','change'].includes(event.kind)&&uuid.test(event.id),invalid);
      check(!events.has(event.id)||json(events.get(event.id))===json(event),'发现标识相同但内容不同的操作。');
      events.set(event.id,event);
    }
  }
  check(first,'缺少初始库，已暂停。');
  const packed=first.kind==='checkpoint';
  const library=packed?thawLibrary(first):new Library(first.tree);
  if(packed)for(const id of events.keys())check(!library.records.has(id)&&!library.pending.has(id),invalid);
  const {ordered,heads}=schedule(events,[...library.records.keys()]);
  for(const {id,change:c} of ordered)if(c?.action==='resolve') {
    const group=decisionKey(c);
    if(!library.decisions.has(group))library.decisions.set(group,{choices:new Set(),ids:[]});
    const votes=library.decisions.get(group);
    votes.choices.add(c.choice);
    votes.ids.push(id);
  }
  for(const e of ordered) {
    check(e.lib===first.lib,'云端有其他收藏库的记录。');
    await library.replay(e);
  }
  const revision=await fingerprint([await digest(files[baseName]),names]);
  return {...await library.result(),library,revision,lib:first.lib,heads,updatedAt,...(packed?{meta:first.meta}:{})};
}

function safeDestination(model,parentId,title,url,prior) {
  const parent=model.index.get(parentId);
  check(parent?.node.children&&parent.depth<64,'请选择有效的保存目录。');
  if(url&&(!prior||new URL(prior.node.url).href!==new URL(url).href)) {
    const hit=model.urls.get(new URL(url).href);
    check(!hit,'此网址已存在于「'+(hit?model.index.get(hit.id).path.join(' › '):'')+'」，未重复添加。');
  }
  if(!prior||prior.parentId!==parentId||prior.node.title!==title) {
    check(!parent.node.children.some(n=>n.id!==prior?.node.id&&norm(n.title)===norm(title)),
      '此目录中已有同名项目，请核对名称或选择其他目录。');
  }
  return parent;
}
function checkedPosition(parent,r,requested) {
  const size=parent.node.children.length-Number(parent.node.children.includes(r.node));
  check(positionOK(requested)&&requested<=size,'目标位置已变化，请重新选择。');
  return requested;
}
async function prepare(model,input) {
  check(input.revision===model.revision,'收藏已更新，请重新预览。');
  const {library}=model;
  const {action='create',id}=input;
  if(action==='create') {
    const title=titleOf(input.title).trim();
    const url=input.url===undefined?undefined:urlOf(input.url.trim());
    const parent=safeDestination(model,input.parentId,title,url);
    const data={parentId:parent.node.id,title,...(url?{url}:{})};
    return {change:{action,...data},info:{...data,path:folderName(parent.path)}};
  }
  check(idOK(id),'请选择要操作的项目。');
  if(action==='resolve') {
    const d=model.disputes.find(x=>x.id===id);
    check(d&&['keep','apply'].includes(input.choice),'冲突已变化，请重新核对。');
    check(input.choice==='keep'||d.canApply,'当前无法安全应用这次修改，请先核对原项目和目录。');
    const change={action,target:id,context:d.context,choice:input.choice};
    const destructive=input.choice==='apply'&&library.pending.get(id).change.action==='trash';
    return {change,info:{title:d.title,path:'待处理冲突',parentId:'root',destructive,
      description:d.description+(input.choice==='apply'?' 将按此请求更新，结果同步到其他端。':' 将保留当前内容，标记此冲突已处理。')}};
  }
  const r=library.records.get(id);
  check(r&&r.node.id===id,'没有找到对应的项目。');
  const n=r.node,bin=library.bin.get(id);
  check(action==='restore'?bin:model.index.has(id),'项目位置已变化，请重新选择。');
  const {books,folders}=counts(n);
  const change={action,target:id,life:r.life};
  const info={title:n.title,url:n.url,parentId:r.parentId,path:library.path(r.parentId),books,folders};
  if(action==='trash') {
    change.snapshot=await library.snapshot(r);
    info.description='将 '+quantity(info)+' 移入回收站。此操作会同步到所有连接的浏览器，可从回收站恢复。';
  } else if(action==='restore') {
    const original=library.parent(bin.parentId);
    const parent=library.parent(input.parentId??original?.node.id??'root');
    check(parent,'目标目录不可用，请重新选择。');
    const size=parent.node.children.length;
    const position=checkedPosition(parent,r,input.position??(parent===original?Math.min(bin.position,size):size));
    change.move=library.moveTo(r,parent,position);
    info.parentId=parent.node.id;
    info.path=library.path(parent.node.id);
    const clash=parent.node.children.some(s=>norm(s.title)===norm(n.title))||n.url&&model.urls.has(new URL(n.url).href);
    info.description='将 '+quantity(info)+' 恢复到第 '+(position+1)+' 项，并同步到其他端。'+
      (clash?'已有同名或同址项目，恢复后两项都会保留。':'');
    info.position=position;
  } else {
    check(action==='edit','未识别的修改。');
    const title=titleOf(input.title??n.title).trim();
    check(isURL(n)||input.url===undefined,'文件夹不能设置网址。');
    const url=isURL(n)?urlOf((input.url??n.url).trim()):undefined;
    const parentId=input.parentId??r.parentId;
    safeDestination(model,parentId,title,url,model.index.get(id));
    const parent=library.parent(parentId);
    const old=library.parent(r.parentId);
    const oldPosition=old.node.children.indexOf(n);
    const position=checkedPosition(parent,r,input.position??(parent===old?oldPosition:parent.node.children.length));
    if(title!==n.title)change.title=[n.title,title];
    if(url!==n.url)change.url=[n.url,url];
    if(parent!==old||oldPosition!==position)change.move=library.moveTo(r,parent,position);
    check(change.title||change.url||change.move,'内容和位置没有变化。');
    info.parentId=parentId;
    info.path=library.path(parentId);
    info.title=title;
    info.url=url;
    info.position=position;
    info.description='原位置「'+library.path(r.parentId)+'」第 '+(oldPosition+1)+' 项。'+library.describe(change);
  }
  const result=await library.attempt(change);
  check(!result.reason,result.reason);
  return {change,info};
}
export async function plan(model,input) {
  const {change,info}=await prepare(model,input);
  return {...info,token:await fingerprint([model.revision,change])};
}
export async function addition(model,input) {
  const {change}=await prepare(model,input);
  check(input.token===await fingerprint([model.revision,change]),'内容与预览不同，请重新预览。');
  return {kind:'change',lib:model.lib,id:crypto.randomUUID(),at:Date.now(),deps:model.heads,change};
}
