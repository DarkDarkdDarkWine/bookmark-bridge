// 只在 Web Lock 内运行。每一端独立保存原生 ID、已确认基线和未完成写入的意图。
import {check,digest,encrypt,decrypt,materialize} from '../shared/public/engine.mjs';
import {rebase} from './compact.mjs';
import {readForest,applyForest} from './native-io.mjs';
import {capture} from './native-diff.mjs';
import {nextNative,expectedAfter} from './native-project.mjs';

const labels={other:'[书签桥] 其他书签',mobile:'[书签桥] 移动收藏'};
const slots=Object.keys(labels);
const json=JSON.stringify, equal=(a,b)=>json(a)===json(b);
const changed='书签或同步范围已变化，请重新预览。';
const scopeError='浏览器目录或账号身份变化。已保留原内容，请检查账号和同步设置。';
const reserved='系统目录的对应文件夹不能改名、删除或移入其他目录，请恢复原位置。';
const busy='上次原生写入未能核对。请先核对浏览器和写前备份，避免重复创建。';
const binding=s=>'native/1/'+s.urlDigest;
const names=s=>Object.keys(s.data.files).sort();
const subset=(s,list)=>Object.fromEntries(list.map(k=>{
  const src=Object.hasOwn(s.data.files,k)?s.data.files:s.nativeKeep;
  check(src&&Object.hasOwn(src,k),'找不到原生同步基线，已暂停。');
  return [k,src[k]];
}));
const all=tree=>tree.flatMap(n=>n.children?[n,...all(n.children)]:[n]);
const counts=tree=>{
  const items=all(tree),folders=items.filter(n=>n.children).length;
  return {books:items.length-folders,folders};
};
function stats(tree) {
  const {books,folders}=counts(tree);
  return books+' 条书签、'+folders+' 个文件夹';
}
const roots=f=>Object.fromEntries(slots.filter(k=>f[k]).map(k=>[f[k].rootId,k]));
const guards=f=>new Map(Object.values(f).flatMap(r=>r.guards.map(g=>[g[0],g])));
function verifyIdentity(before,after,discover=false) {
  for(const k of ['bar',...slots]) {
    if(discover&&k==='mobile'&&!before[k]&&after[k]?.tree.length)continue;
    check(before[k]?.rootId===after[k]?.rootId,scopeError);
  }
  const old=guards(before);
  for(const [id,g] of guards(after))if(old.has(id))check(equal(old.get(id),g),scopeError);
}
// 书签栏直接对应顶层。其他和移动目录有内容时才产生一个虚拟目录，不向系统根写入。
function compose(forest,layout,discover=false) {
  const {rootId,tree}=forest.bar;
  const list=[...tree];
  for(const k of slots)if(forest[k])check(!tree.some(n=>n.title===labels[k]),reserved);
  const used=new Set();
  for(const [k,i] of layout) {
    check(forest[k]&&!used.has(k),scopeError);
    used.add(k);
    list.splice(i,0,{id:forest[k].rootId,title:labels[k],children:forest[k].tree});
  }
  if(discover)for(const k of slots)if(!used.has(k)&&forest[k]?.tree.length)
    list.push({id:forest[k].rootId,title:labels[k],children:forest[k].tree});
  return {rootId,tree:list};
}
function layoutOf(forest,local) {
  const ids=roots(forest);
  return local.tree.flatMap((n,i)=>Object.hasOwn(ids,n.id)?[[ids[n.id],i]]:[]);
}
function checkRoots(b,model) {
  const f=b.forest;
  for(const k of slots)if(f[k]) {
    const existing=b.mapping[f[k].rootId];
    const hits=model.tree.filter(n=>n.title===labels[k]);
    check(hits.length<=1&&(!hits.length||hits[0].children)&&(!existing||hits[0]?.id===existing),reserved);
    if(!existing&&hits.length)check(!Object.values(b.mapping).includes(hits[0].id),reserved);
  }
}
function mapFirst(local,cloud) {
  const mapping={};
  function visit(a,b) {
    if(a.length!==b.length)return false;
    return a.every((n,i)=>{
      const c=b[i];
      if(n.title!==c.title||!!n.children!==!!c.children)return false;
      mapping[n.id]=c.id;
      return n.children?visit(n.children,c.children):n.url===c.url||n.url===new URL(c.url).href;
    });
  }
  return visit(local.tree,cloud)?mapping:null;
}
export async function previewBinding(s,api) {
  check(s?.key&&s.pair&&s.sandbox===false&&!s.demo&&!s.native,'请在已连接的正式库预览，或先停用原生同步。');
  check(!s.data.error&&names(s).every(n=>s.data.confirmed[n]),'请先完成云端同步。');
  const model=await materialize(s.key,s.data.files);
  check(!model.disputes.length,'请先处理收藏页中的冲突。');
  const forest=await readForest(api);
  const empty=Object.values(forest).every(f=>!f.tree.length);
  const layout=empty?[]:model.tree.flatMap((n,i)=>slots.filter(k=>forest[k]&&labels[k]===n.title).map(k=>[k,i]));
  const local=compose(forest,layout,true);
  const mapping=mapFirst(local,model.tree);
  const message='本机 '+stats(local.tree)+'。云端 '+stats(model.tree)+'。';
  const info=message+(mapping?'名称、完整网址、目录与顺序均一致。本次只建立关联，不增删书签。':
    empty?'本机为空，启用后将下载云端收藏。':'内容或顺序不同，已停止。请先对照导出文件，保留两份内容。');
  if(!mapping&&!empty)return {info,blocked:true};
  const data={forest,mapping:mapping||{},layout:layoutOf(forest,local),names:names(s)};
  if(empty&&!mapping)data.project={target:names(s)};
  checkRoots(data,model);
  const token=await digest(json([s.urlDigest,model.revision,data]));
  return {info,token,data};
}
export async function activate(s,api,token,persist) {
  const preview=await previewBinding(s,api);
  check(token&&token===preview.token,changed);
  s.native={backup:names(s)};
  await saveBinding(s,preview.data,persist);
}
async function saveBinding(s,b,persist) {
  s.native.sealed=await encrypt(s.key,b,binding(s));
  await persist(s);
}
const readBinding=s=>decrypt(s.key,s.native.sealed,binding(s));
// 快照切换会换掉全部云端文件名。写前备份和原生操作日志持有的旧密文按引用保留。
export async function keepBaselines(s,next) {
  if(!s.native&&!s.previousNative)return;
  const b=s.native?await readBinding(s):null;
  const saved=new Set([...(s.native?.backup??s.previousNative??[]),...(b?.names??[]),...(b?.project?.target??[])]);
  s.nativeKeep=subset(s,[...saved].filter(name=>!Object.hasOwn(next.files,name)));
}
export async function stopBinding(s,persist) {
  check(s.native,'本机尚未关联。');
  check(!(await readBinding(s)).project,'正在核对原生写入。请保留写前备份并完成核对。');
  s.previousNative=s.native.backup;
  delete s.native;
  await persist(s);
}
export function beforeFiles(s) {
  const saved=s.native?.backup??s.previousNative;
  check(saved?.length,'暂无写前备份。');
  return subset(s,saved);
}
function physicallyRemoved(model,cloudId) {
  const lib=model.library;
  const r=lib.records.get(cloudId);
  return r?.node.id===cloudId&&lib.route(cloudId)===null;
}
// 按原生 ID 识别新项目。移动、改名和虚拟系统目录不算回填，同址书签各自计数。
function uploadBatch(b,forest) {
  const before=compose(b.forest,b.layout),local=compose(forest,b.layout,true);
  const live=guards(forest),system=roots(forest);
  const removed=all(before.tree).filter(n=>!live.has(n.id));
  const added=all(local.tree).filter(n=>!Object.hasOwn(b.mapping,n.id)&&!Object.hasOwn(system,n.id));
  return {direction:'upload',before,local,forest,removed,added};
}
function bulkRemoval(b,count) {
  return count>=5||(count>=2&&count===Object.keys(b.mapping).length);
}
function downloadBatch(b,model) {
  const local=compose(b.forest,b.layout);
  const removed=all(local.tree).filter(n=>!model.index.has(b.mapping[n.id]));
  for(const n of removed)check(physicallyRemoved(model,b.mapping[n.id]),
    '相同内容来自多个设备，身份尚未确定。保留本机副本。');
  // 下载只沿用移除阈值；触发复核时一并列出该批会写入本机的新增项。
  let added=[];
  if(bulkRemoval(b,removed.length)) {
    const known=new Set(Object.values(b.mapping));
    for(const n of model.tree)if(slots.some(k=>b.forest[k]&&labels[k]===n.title))known.add(n.id);
    added=all(model.tree).filter(n=>!known.has(n.id));
  }
  return {direction:'download',local,forest:b.forest,removed,added};
}
async function batchToken(s,b,{direction,forest,removed,added}) {
  // 固定两端版本、完整本机快照（含身份守卫）以及两份清单。旧版仅确认移除的令牌不可复用。
  return digest(json(['native-batch/2',s.urlDigest,direction,b.names,names(s),forest,
    removed.map(n=>n.id),added.map(n=>n.id)]));
}
async function guardBatch(s,b,batch,approved,reviewingUpload=false) {
  const {direction,removed,added}=batch;
  // 已拦截的本机批次缩小后，只要还有增删就继续等待核对，防止下次轮询绕过确认。
  const held=reviewingUpload&&(removed.length||added.length);
  if(!held&&!bulkRemoval(b,removed.length)&&!(direction==='upload'&&added.length>=10)) {
    check(direction!=='upload'||!approved,changed);
    return;
  }
  const token=await batchToken(s,b,batch);
  if(token===approved) {
    // 上传还要复读原生树。核对失败时调用方会保存当前状态，不能提前解除拦截。
    if(direction==='download')delete s.native.review;
    return;
  }
  // 核对期间即可导出该批的写前基线。待核对状态只存计数和令牌，不存明文标题或网址。
  s.native.backup=b.names;
  s.native.review={token,direction,count:removed.length,addedCount:added.length};
  const kind=removed.length&&added.length?'批量新增和移除':added.length?'批量新增':'批量移除';
  throw Error('检测到'+kind+'，已暂停原生同步。请先核对写前备份与变更明细。');
}
export async function reviewBatch(s,api) {
  const b=await readBinding(s);
  const review=s.native.review;
  check(review&&!b.project,changed);
  const forest=await readForest(api);
  const upload=review.direction==='upload';
  if(upload)verifyIdentity(b.forest,forest,true);
  else check(equal(forest,b.forest),changed);
  const batch=upload?uploadBatch(b,forest):downloadBatch(b,await materialize(s.key,s.data.files));
  check(batch.removed.length===review.count&&batch.added.length===review.addedCount&&
    await batchToken(s,b,batch)===review.token,changed);
  const title=n=>(n.title+(n.url?'  '+n.url:'（文件夹）')).replace(/[\r\n\u2028\u2029]/g,' ');
  return {...review,titles:batch.removed.map(title),addedTitles:batch.added.map(title)};
}

// 由逻辑顶层转回物理书签栏下标。虚拟目录仅记录位置，不调用浏览器系统根的写接口。
function translate(b,step) {
  const {forest,layout}=b,{op}=step,ids=roots(forest);
  const local=compose(forest,layout);
  let virtual;
  if(op.action==='create'&&op.parentId===local.rootId) {
    const k=slots.find(k=>forest[k]&&op.title===labels[k]);
    if(k)virtual=forest[k].rootId;
  } else if(Object.hasOwn(ids,op.id)) {
    check(op.action==='move'&&op.parentId===local.rootId,reserved);
    virtual=op.id;
  }
  const predicted=expectedAfter(local,op,virtual||'#new');
  const nextLayout=layoutOf(forest,predicted);
  let physical=virtual?null:{...op};
  if(physical&&op.parentId===local.rootId) {
    const before=forest.bar.tree,after=predicted.tree.filter(n=>!Object.hasOwn(ids,n.id));
    physical.index=after.findIndex(n=>n.id===(op.id??'#new'));
    if(op.action==='move'&&before[physical.index]?.id===op.id)physical=null;
  }
  return {virtual,physical,nextLayout};
}
function acceptStep(b,step,live) {
  verifyIdentity(b.forest,live);
  const {nextLayout,virtual}=translate(b,step);
  const {op,cloudId}=step;
  const prior=compose(b.forest,b.layout);
  let created=virtual;
  if(op.action==='create'&&!created) {
    const known=guards(b.forest);
    const added=[...guards(live).keys()].filter(id=>!known.has(id));
    check(added.length===1,busy);
    created=added[0];
  }
  const anticipated=expectedAfter(prior,op,created);
  check(equal(compose(live,nextLayout,true),anticipated),busy);
  if(op.action==='create')b.mapping[created]=cloudId;
  if(op.action==='remove')delete b.mapping[op.id];
  b.forest=live;
  b.layout=nextLayout;
  delete b.project.step;
}
async function finish(s,b,model,api,persist) {
  if(b.project.step) {
    const live=await readForest(api);
    if(!equal(live,b.forest))acceptStep(b,b.project.step,live);
  }
  for(let i=0;i<10000;i++) {
    const local=compose(b.forest,b.layout);
    const step=nextNative(local,model.tree,b.mapping);
    if(!step) {
      check(equal(b.forest,await readForest(api)),busy);
      b.names=b.project.target;
      delete b.project;
      await saveBinding(s,b,persist);
      return;
    }
    const {physical}=translate(b,step);
    b.project.step=step;
    await saveBinding(s,b,persist);
    const live=physical?await applyForest(api,b.forest,physical):await readForest(api);
    acceptStep(b,step,live);
    await saveBinding(s,b,persist);
  }
  throw Error('本轮操作较多，稍后继续。');
}
// 捕获本机变化时只以最后一次完整落地的版本为父版本，避免离线修改不经核对覆盖其他端。
export async function collect(s,api,persist,approved) {
  const b=await readBinding(s);
  const reviewingUpload=s.native.review?.direction==='upload';
  if(!reviewingUpload)delete s.native.review;
  if(b.project) {
    const model=await materialize(s.key,subset(s,b.project.target));
    await finish(s,b,model,api,persist);
  }
  const forest=await readForest(api);
  verifyIdentity(b.forest,forest,true);
  if(equal(forest,b.forest)) {
    // 本机已撤销整批变更。其余上传批次等新基线生成后再替换原生关联状态。
    delete s.native.review;
    return;
  }
  const batch=uploadBatch(b,forest);
  await guardBatch(s,b,batch,approved,reviewingUpload);
  const {before,local}=batch;
  const next=await capture(s.key,subset(s,b.names),before,local,b.mapping);
  check(equal(forest,await readForest(api)),changed);
  const data={forest,layout:layoutOf(forest,local),mapping:next.mapping,names:Object.keys(next.files).sort()};
  const sealed=await encrypt(s.key,data,binding(s));
  const patch=Object.keys(next.files).filter(name=>!b.names.includes(name));
  if(b.names.every(n=>Object.hasOwn(s.data.files,n)))Object.assign(s.data.files,next.files);
  else {
    // 上次收到了新快照，但因并发本机编辑还没投影。保留新的本地基线，按原前提重放新变更。
    const merged=await rebase(s.key,s.data.files,next.files,patch);
    s.nativeKeep={...s.nativeKeep,...next.files};
    s.data.files=merged;
  }
  s.native={backup:b.names,sealed};
  if(patch.length)s.tag=crypto.randomUUID();
  await persist(s);
}

export async function project(s,api,persist,approved) {
  const b=await readBinding(s);
  const target=names(s);
  if(equal(b.names,target))return;
  const model=await materialize(s.key,s.data.files);
  check(!model.disputes.length,'请先处理收藏页中的冲突，原生写入已暂停。');
  checkRoots(b,model);
  const batch=downloadBatch(b,model);
  await guardBatch(s,b,batch,approved);
  check(equal(b.forest,await readForest(api)),changed);
  if(nextNative(batch.local,model.tree,b.mapping))s.native.backup=b.names;
  b.project={target};
  await finish(s,b,model,api,persist);
}
