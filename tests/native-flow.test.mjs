import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,createHmac} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {buildGoogle} from '../build-google.mjs';
import {createDrive,readPair} from '../shared/public/gdrive.mjs';
import {prepareFirst,firstCommit} from '../google/compact.mjs';
import {simulation} from './shared-fixture.mjs';

const url='https://script.google.com/macros/s/SyntheticDeployment_1/exec';
const secret='a1'.repeat(32),first={title:'初始收藏',url:'https://example.org/start'};
const seed=new File(['<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><p><DT><H3 PERSONAL_TOOLBAR_FOLDER="true">Bar</H3>'+
  '<DL><p><DT><A HREF="'+first.url+'">'+first.title+'</A></DL><p></DL><p>'],'Edge.html');
const options=()=>({key:new File([new Uint8Array(32).fill(7)],'synthetic.key'),
  pair:new File([JSON.stringify({format:'bookmark-bridge/google/1',url,secret})],'test.bbpair')});
const hash=text=>createHash('sha256').update(text).digest('hex');
const operation=request=>JSON.parse(JSON.parse(request.body).body).op;

// 两端分配不同的本机标识，模拟 API 每次读写返回副本，不将同一对象交给插件。
function browser(next,initial) {
  const ids=new Map(),writes=[];
  let reads=0;
  function make(id,title,data) {
    const n={id,title,dateAdded:Number(id)+10,syncing:true,...data};
    ids.set(id,n);
    return n;
  }
  function reindex(parent) {
    parent.children.forEach((n,i)=>{n.index=i;n.parentId=parent.id;});
  }
  const bar=make('1','栏',{folderType:'bookmarks-bar',children:[]});
  const other=make('2','其他',{folderType:'other',children:[]});
  const mobile=make('3','移动',{folderType:'mobile',children:[]});
  const root=make('0','',{children:[bar,other,mobile]});
  reindex(root);
  function insert(n,parentId,index) {
    const p=ids.get(parentId);
    assert(p.children&&p!==root);
    p.children.splice(index??p.children.length,0,n);
    reindex(p);
    return structuredClone(n);
  }
  function detach(id) {
    const n=ids.get(id),p=ids.get(n.parentId);
    assert.notEqual(p,root);
    p.children.splice(n.index,1);
    reindex(p);
    return n;
  }
  function add({title,url,parentId='1',index}) {
    return insert(make(String(next++),title,url?{url}:{children:[]}),parentId,index);
  }
  if(initial)add(first);
  const api={
    async getTree(){reads++;return [structuredClone(root)];},
    async create(data){writes.push('create');return add(data);},
    async update(id,data){writes.push('update');return structuredClone(Object.assign(ids.get(id),data));},
    async move(id,{parentId,index}) {
      const n=detach(id);
      writes.push('move');
      return insert(n,parentId,index-Number(parentId===n.parentId&&n.index<index));
    },
    async remove(id) {
      assert(!ids.get(id).children?.length);
      writes.push('remove');detach(id);ids.delete(id);
    }
  };
  return {api,bar,other,mobile,add,detach,insert,writes,get reads(){return reads;}};
}

// 使用构建产物、内存 IndexedDB、Web Lock 和只接受本测试签名的 Google 替身。
async function fixture(t,{activate=true,emptyChrome=false,compact=false}={}) {
  const dir=await mkdtemp(join(tmpdir(),'bridge-native-flow-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await buildGoogle(dir);
  const file=pathToFileURL(join(dir,'Chromium','client.mjs')).href;
  const {readBackup}=await import(new URL('store.mjs',file));
  const {materialize}=await import(new URL('engine.mjs',file));
  const {choose,devices}=simulation(t);
  const prior=Object.getOwnPropertyDescriptor(globalThis,'chrome');
  t.after(()=>{if(prior)Object.defineProperty(globalThis,'chrome',prior);else delete globalThis.chrome;});
  const cloud={files:new Map(),offline:false,requests:0,writes:0,downloads:0,compact,
    head:{revision:0,id:'',hash:''}};
  const reply=result=>Response.json({ok:true,result});
  const changed=()=>Response.json({ok:false,error:'changed'});
  globalThis.fetch=async(target,request)=>{
    cloud.requests++;
    if(cloud.offline)throw TypeError('offline');
    assert.equal(target,url);
    assert.equal(request.method,'POST');
    assert(!request.body.includes(secret));
    assert.doesNotMatch(request.body,/example\.org|初始收藏|原生新增/);
    const {body,mac}=JSON.parse(request.body);
    assert.equal(mac,createHmac('sha256',secret).update(body).digest('hex'));
    const {op,id,name,text,sandbox,compact:probe,base,revision,legacy}=JSON.parse(body);
    assert.equal(sandbox,false);
    const {head,files}=cloud;
    if(head.revision&&!files.has(head.id))return changed();
    if(op==='list') {
      if(head.revision&&!probe)return changed();
      const items=head.revision?[]:[...files.values()].map(f=>f.meta);
      return reply({items,pageToken:'',...(cloud.compact&&probe?{snapshot:head}:{})});
    }
    if(op==='snapshot') {
      if(!cloud.compact||!head.revision||revision!==head.revision)return changed();
      cloud.downloads++;
      return reply({text:files.get(head.id).text});
    }
    if(op==='commit') {
      if(!cloud.compact||!isDeepStrictEqual(base,head))return changed();
      // 首次迁移必须精确匹配所有旧记录，后续提交只允许覆盖最旧的快照。
      if(legacy.length!==(head.revision?0:files.size)||
        legacy.some(f=>!isDeepStrictEqual(f,files.get(f.id)?.meta)))return changed();
      const slot='synthetic_slot_'+(head.revision%8);
      cloud.head={revision:head.revision+1,id:slot,hash:hash(text)};
      files.set(slot,{text,revision:cloud.head.revision});
      cloud.writes++;
      if(cloud.dropCommit){cloud.dropCommit=false;throw TypeError('lost reply');}
      return reply({snapshot:cloud.head});
    }
    if(head.revision)return changed();
    if(op==='get')return reply({text:cloud.files.get(id).text});
    assert.equal(op,'put');
    assert.match(name,/^bb-[a-f0-9]{64}\.json$/);
    const fileId='main_'+name.slice(3,-5);
    cloud.writes++;
    if(cloud.files.has(fileId))return reply({created:false});
    const meta={name,id:fileId,size:Buffer.byteLength(text),etag:'1-'+hash(text)};
    cloud.files.set(fileId,{meta,text});
    return reply({created:true,id:fileId,etag:meta.etag});
  };
  async function device(label,initial) {
    const local=browser(label==='edge'?100:200,initial);
    async function select() {
      // add() 会自动异步投递，切换设备前排空互斥队列。
      await navigator.locks.request('bookmark-bridge-google-1',async()=>{});
      choose(label);
      globalThis.chrome={bookmarks:local.api};
    }
    await select();
    const client=await import(file+'?device='+label);
    await (await client.setup({...options(),...(label==='edge'?{seed}:{})})).complete();
    async function sync(opts) {await select();return client.sync(opts);}
    async function action(name,token){await select();return client.nativeAction(name,token);}
    async function change(operation) {
      await select();
      const {revision}=await client.getState();
      const draft={revision,...operation},preview=await client.preview(draft);
      await client.add({...draft,token:preview.token});
      return client.sync();
    }
    async function enable(){
      const preview=await action('preview');
      assert(preview.info&&preview.token&&!preview.blocked);
      const v=await action('activate',preview.token);
      assert(v.native&&v.nativeBackup&&!v.nativeError&&!v.nativeReview,v.nativeError);
      return v;
    }
    if(activate)await enable();
    async function before() {
      const text=await (await action('backup')).text();
      assert.doesNotMatch(text,/example\.org|样本/);
      const {key}=devices.get(label);
      return materialize(key,await readBackup(key,text));
    }
    return {local,client,sync,action,enable,change,before,saved:()=>devices.get(label)};
  }
  const edge=await device('edge',true),chrome=await device('chrome',!emptyChrome);
  if(compact) {
    assert.equal(cloud.head.revision,1);
    assert.equal(cloud.writes,1);
    for(const d of [edge,chrome])assert.deepEqual(d.saved().data.head,cloud.head);
  }
  return {edge,chrome,cloud};
}
function healthy(v) {
  assert.equal(v.native,true);
  assert.equal(v.nativeError,'');
  assert.equal(v.nativeReview,false);
  assert.equal(v.cloud,'saved');
  return v;
}
function contents(nodes) {
  return nodes.map(({title,url,children})=>children?{title,children:contents(children)}:{title,url});
}
async function stable({edge,chrome,cloud}) {
  const measurements=()=>[cloud.writes,cloud.files.size,cloud.downloads,edge.local.writes.length,chrome.local.writes.length];
  const initial=measurements();
  for(let i=0;i<2;i++) {
    const a=healthy(await edge.sync()),b=healthy(await chrome.sync());
    assert.equal(a.revision,b.revision);
    assert.deepEqual(a.tree,b.tree);
    assert.deepEqual(a.trash,b.trash);
    assert.deepEqual(measurements(),initial);
    for(const root of ['bar','other','mobile'])assert.deepEqual(contents(edge.local[root].children),contents(chrome.local[root].children));
  }
  for(const d of [edge,chrome])assert.doesNotMatch(JSON.stringify(d.saved()),/example\.org|初始收藏|原生新增/);
}

function both(title,run,options={}) {
  for(const compact of [false,true])test((compact?'快照':'逐条记录')+' · '+title,
    async t=>run(await fixture(t,{compact,...options})));
}

both('打包版默认不读取或改写原生收藏，不匹配、过期授权均阻止启动，空端仅确认后接收',async sim=>{
  const {edge,chrome,cloud}=sim;
  for(const d of [edge,chrome]) {
    assert(!(await d.sync()).native);
    assert(!(await d.sync({event:true,background:true})).native);
    assert.equal(d.local.reads,0);
    assert.deepEqual(d.local.writes,[]);
  }
  const preview=await edge.action('preview');
  edge.local.bar.children[0].title='临时的新名称';
  const blocked=await edge.action('preview');
  assert(blocked.blocked&&!blocked.token);
  await assert.rejects(edge.action('activate',preview.token));
  assert(!edge.saved().native);
  assert.equal(edge.local.bar.children[0].title,'临时的新名称');
  edge.local.bar.children[0].title=first.title;
  await edge.enable();
  assert.deepEqual(edge.local.writes,[]);
  await assert.rejects(edge.client.lock());
  const join=await chrome.action('preview');
  assert.equal(chrome.local.bar.children.length,0);
  healthy(await chrome.action('activate',join.token));
  assert.deepEqual(contents(chrome.local.bar.children),[first]);
  assert.deepEqual(chrome.local.writes,['create']);
  await stable(sim);
  assert(!(await chrome.action('stop')).native);
  chrome.local.add({title:'停用后新增',url:'https://example.org/stop'});
  await chrome.sync();
  assert.equal(cloud.files.size,1);
  assert.equal((await edge.sync()).tree.length,1);
},{activate:false,emptyChrome:true});

both('打包版隔离自测只写临时目录，完成后恢复原树，不产生任何联网请求',async ({edge,cloud})=>{
  const before=await edge.local.api.getTree(),requests=cloud.requests;
  assert.match(await edge.action('test'),/通过/);
  assert.deepEqual(await edge.local.api.getTree(),before);
  assert.equal(cloud.requests,requests);
  assert.equal(cloud.files.size,1);
  assert(edge.local.writes.includes('create')&&edge.local.writes.includes('remove'));
},{activate:false});

both('打包版双向同步原生新增、同址书签、改名改址、移动、删除和插件恢复，不循环写入',async sim=>{
  const {edge,chrome}=sim;
  const folder=edge.local.add({title:'新建目录'});
  edge.local.add({parentId:folder.id,title:'原生新增',url:first.url});
  const added=healthy(await edge.sync({event:true,background:true}));
  assert.equal(added.tree[1].children.length,1);
  assert.deepEqual(healthy(await chrome.sync()).tree,added.tree);
  assert.deepEqual(contents(chrome.local.bar.children),contents(added.tree));
  const b=chrome.local.bar.children[1].children[0];
  const edited={title:'已编辑',url:'https://example.org/next?from=chrome#section'};
  Object.assign(b,edited);
  chrome.local.insert(chrome.local.detach(b.id),'1',0);
  healthy(await chrome.sync());
  const moved=healthy(await edge.sync());
  assert.deepEqual(contents(edge.local.bar.children),[edited,first,{title:'新建目录',children:[]}]);
  assert.equal(moved.tree[0].id,added.tree[1].children[0].id);
  edge.local.detach(edge.local.bar.children[0].id);
  const trash=healthy(await edge.sync()).trash;
  assert.equal(trash.length,1);
  assert.deepEqual(healthy(await chrome.sync()).trash,trash);
  assert.deepEqual(contents(chrome.local.bar.children),[first,{title:'新建目录',children:[]}]);
  const restored=healthy(await chrome.change({action:'restore',id:trash[0].id}));
  assert.deepEqual(restored.tree,moved.tree);
  assert.deepEqual(healthy(await edge.sync()).tree,moved.tree);
  await stable(sim);
});

both('打包版同步移动收藏和其他书签，不复制系统文件夹，不移动系统根',async sim=>{
  const {edge,chrome}=sim;
  const item={title:'手机收藏',url:'https://example.org/mobile'};
  edge.local.add({...item,parentId:'3'});
  healthy(await edge.sync());
  healthy(await chrome.sync());
  assert.deepEqual(contents(chrome.local.mobile.children),[item]);
  assert.deepEqual(contents(chrome.local.bar.children),[first]);
  assert.deepEqual(chrome.local.writes,['create']);
  chrome.local.insert(chrome.local.detach(chrome.local.mobile.children[0].id),'2',0);
  healthy(await chrome.sync());
  healthy(await edge.sync());
  assert.deepEqual(contents(edge.local.other.children),[item]);
  assert.deepEqual(edge.local.mobile.children,[]);
  assert.deepEqual(edge.local.writes,['move']);
  await stable(sim);
});

both('断网时两端独立改名保持原生内容，冲突经明确决定后收敛',async sim=>{
  const {edge,chrome,cloud}=sim;
  cloud.offline=true;
  for(const [d,title] of [[edge,'甲'],[chrome,'乙']]) {
    d.local.bar.children[0].title=title;
    const pending=await d.sync();
    assert.equal(pending.cloud,'pending');
    assert.equal(pending.tree[0].title,title);
  }
  assert.equal(cloud.files.size,1);
  cloud.offline=false;
  await edge.sync();await chrome.sync();
  const issue=await edge.sync();
  assert.equal(issue.disputes.length,1);
  assert(issue.nativeError);
  assert.equal(edge.local.bar.children[0].title,'甲');
  assert.equal(chrome.local.bar.children[0].title,'乙');
  const resolved=healthy(await edge.change({action:'resolve',id:issue.disputes[0].id,choice:'keep'}));
  assert.equal(resolved.disputes.length,0);
  healthy(await chrome.sync());
  assert.equal(chrome.local.bar.children[0].title,resolved.tree[0].title);
  await stable(sim);
});

both('原生新建实际完成但返回中断，恢复时核对写入意图，不重复创建',async sim=>{
  const {edge,chrome}=sim;
  edge.local.add({title:'原生新增',url:'https://example.org/later'});
  healthy(await edge.sync());
  const create=chrome.local.api.create;
  chrome.local.api.create=async data=>{await create(data);throw Error('interrupted');};
  const partial=await chrome.sync();
  assert(partial.nativeError);
  assert.equal(chrome.local.bar.children.length,2);
  chrome.local.api.create=create;
  healthy(await chrome.sync());
  assert.deepEqual(chrome.local.writes,['create']);
  await stable(sim);
});

both('云端记录缺失不能推断为原生删除，原记录恢复后继续同步',async sim=>{
  const {edge,chrome,cloud}=sim;
  edge.local.add({title:'原生新增',url:'https://example.org/retained'});
  healthy(await edge.sync());healthy(await chrome.sync());
  const [id,file]=[...cloud.files.entries()].at(-1);
  const prior=await chrome.local.api.getTree(),writes=cloud.writes;
  cloud.files.delete(id);
  const paused=await chrome.sync();
  assert.equal(paused.cloud,'offline');
  assert.equal(paused.trash.length,0);
  assert.equal(cloud.writes,writes);
  assert.deepEqual(await chrome.local.api.getTree(),prior);
  cloud.files.set(id,file);
  await stable(sim);
});

both('批量删除须两端分别确认，写前备份保留被移除项目',async sim=>{
  const {edge,chrome,cloud}=sim;
  for(let i=0;i<5;i++)edge.local.add({title:'样本'+i,url:'https://example.org/item/'+i});
  healthy(await edge.sync());healthy(await chrome.sync());
  const previous=cloud.writes,before=contents(edge.local.bar.children);
  edge.local.bar.children.splice(1);
  assert((await edge.sync()).nativeReview);
  assert.equal(cloud.writes,previous);
  const review=await edge.action('review');
  assert.equal(review.count,5);
  await assert.rejects(edge.action('approve','stale'));
  healthy(await edge.action('approve',review.token));
  assert.deepEqual(contents((await edge.before()).tree),before);
  assert((await chrome.sync()).nativeReview);
  assert.equal(chrome.local.bar.children.length,6);
  const download=await chrome.action('review');
  assert.equal(download.count,5);
  healthy(await chrome.action('approve',download.token));
  assert.deepEqual(contents((await chrome.before()).tree),before);
  assert.deepEqual(contents(chrome.local.bar.children),[first]);
  await stable(sim);
});

both('后台发现 10 项回填及一次删除时零请求，确认当前两份清单后才上传，接收端无需另批新增',async sim=>{
  const {edge,chrome,cloud}=sim;
  const {local}=chrome;
  local.detach(local.bar.children[0].id);
  const folder=local.add({title:'回填目录'});
  for(let i=0;i<9;i++)local.add({title:'回填项目'+i,url:first.url,parentId:folder.id});
  const requests=cloud.requests,writes=cloud.writes,files=structuredClone(chrome.saved().data.files);
  const event={background:true,event:true};
  const held=await chrome.sync(event);
  assert(held.nativeReview&&held.nativeBackup);
  assert.equal(held.cloud,'attention');
  assert.match(held.nativeError,/批量新增和移除/);
  assert.deepEqual(contents(held.tree),[first]);
  const old=await chrome.action('review');
  assert.equal(old.addedCount,10);
  assert.equal(old.count,1);
  assert.match(old.addedTitles[0],/回填目录.*文件夹/);
  assert.match(old.titles[0],/初始收藏/);
  assert.equal((await chrome.sync()).nativeReview,true);
  assert.equal((await chrome.action('review')).token,old.token);
  assert.deepEqual(contents((await chrome.before()).tree),[first]);
  assert.doesNotMatch(JSON.stringify(chrome.saved()),/回填目录|回填项目|example\.org/);
  local.bar.children[0].children[1].url='https://example.org/changed?src=sync#test';
  assert.equal((await chrome.action('approve',old.token)).nativeReview,true);
  const current=await chrome.action('review');
  assert.notEqual(current.token,old.token);
  assert.match(current.addedTitles[2],/changed\?src=sync#test/);
  await assert.rejects(chrome.action('approve',old.token));
  assert.deepEqual(chrome.saved().data.files,files);
  assert.deepEqual(local.writes,[]);
  assert.equal(cloud.requests,requests);
  assert.equal(cloud.writes,writes);
  const expected=contents(local.bar.children);
  const sent=healthy(await chrome.action('approve',current.token));
  assert.equal(sent.trash.length,1);
  assert.deepEqual(contents(sent.tree),expected);
  assert.deepEqual(contents((await chrome.before()).tree),[first]);
  assert(cloud.writes>writes);
  healthy(await edge.sync());
  assert.deepEqual(contents(edge.local.bar.children),expected);
  assert.deepEqual(contents((await edge.before()).tree),[first]);
  await stable(sim);
});

both('读取原生树或确认后复读失败，缩小的回填批次仍需核对',async({edge,chrome,cloud})=>{
  const {local}=chrome,requests=cloud.requests;
  const event={background:true,event:true};
  for(let i=0;i<10;i++)local.add({title:'回填'+i,url:'https://example.org/refill/'+i});
  assert((await chrome.sync(event)).nativeReview);
  const original=local.api.getTree;
  async function failRead(n,run) {
    local.api.getTree=async()=>{
      if(--n===0)throw Error('temporary read failure');
      return original();
    };
    try {
      const state=await run();
      assert.match(state.nativeError,/无法读取原生书签/);
      assert(state.nativeReview);
    } finally {local.api.getTree=original;}
  }
  await failRead(1,()=>chrome.sync(event));
  local.detach(local.bar.children.at(-1).id);
  assert((await chrome.sync(event)).nativeReview);
  const review=await chrome.action('review');
  assert.equal(review.addedCount,9);
  await failRead(2,()=>chrome.action('approve',review.token));
  local.detach(local.bar.children.at(-1).id);
  assert((await chrome.sync(event)).nativeReview);
  const updated=await chrome.action('review');
  assert.equal(updated.addedCount,8);
  assert.notEqual(updated.token,review.token);
  assert.equal(cloud.requests,requests);
  assert.deepEqual(contents((await chrome.before()).tree),[first]);
  healthy(await chrome.action('approve',updated.token));
  healthy(await edge.sync());
  assert.deepEqual(contents(edge.local.bar.children),contents(local.bar.children));
});

both('撤销全部本机回填后解除核对，下一次普通收藏可以自动上传',async({edge,chrome})=>{
  const {local}=chrome;
  for(let i=0;i<10;i++)local.add({title:'回填'+i,url:'https://example.org/refill/'+i});
  assert((await chrome.sync()).nativeReview);
  while(local.bar.children.length>1)local.detach(local.bar.children.at(-1).id);
  healthy(await chrome.sync());
  local.add({title:'正常收藏',url:'https://example.org/new'});
  healthy(await chrome.sync());
  healthy(await edge.sync());
  assert.deepEqual(contents(edge.local.bar.children),contents(local.bar.children));
});

both('批量回填核对时可停用关联，保留本机内容和写前备份，不向云端提交新增',async({edge,chrome,cloud})=>{
  for(let i=0;i<11;i++)chrome.local.add({title:'批量收藏'+i,url:'https://example.org/local/'+i});
  const prior=await chrome.local.api.getTree(),writes=cloud.writes;
  assert((await chrome.sync()).nativeReview);
  const preview=await chrome.action('review');
  const stopped=await chrome.action('stop');
  assert(!stopped.native&&!stopped.nativeReview&&stopped.nativeBackup);
  await assert.rejects(chrome.action('approve',preview.token));
  await chrome.sync();
  assert.deepEqual(await chrome.local.api.getTree(),prior);
  assert.deepEqual(contents((await chrome.before()).tree),[first]);
  assert.deepEqual(contents(healthy(await edge.sync()).tree),[first]);
  assert.equal(cloud.writes,writes);
});

test('快照 · 两端交替改名 18 次仅占 8 个文件，轮询时不下载正文、不回写',async t=>{
  const sim=await fixture(t,{compact:true}),{edge,chrome,cloud}=sim;
  const devices=[edge,chrome],originalIds=devices.map(d=>d.local.bar.children[0].id);
  for(let i=0;i<18;i++) {
    const [from,to]=i%2?[chrome,edge]:[edge,chrome];
    const title='轮换 '+i;
    from.local.bar.children[0].title=title;
    const sent=healthy(await from.sync({event:true,background:true}));
    assert.equal(sent.tree[0].title,title);
    assert.deepEqual(healthy(await to.sync()).tree,sent.tree);
    assert.equal(to.local.bar.children[0].title,title);
    assert.equal(cloud.writes,i+2);
    assert.equal(cloud.files.size,Math.min(8,i+2));
    for(const d of devices) {
      const {data}=d.saved();
      assert.deepEqual(data.head,cloud.head);
      assert.equal(Object.keys(data.files).length,1);
    }
  }
  assert.deepEqual([...cloud.files.values()].map(f=>f.revision).sort((a,b)=>a-b),[12,13,14,15,16,17,18,19]);
  assert.deepEqual(devices.map(d=>d.local.bar.children[0].id),originalIds);
  for(const d of devices) {
    assert.deepEqual(d.local.writes,Array(9).fill('update'));
    assert.equal((await d.before()).tree[0].title,'轮换 16');
  }
  const requests=cloud.requests;
  await stable(sim);
  assert.equal(cloud.requests-requests,4);
});

test('快照 · 原生新增提交成功但应答丢失，另一端再新增后仍能合并且不重复上传',async t=>{
  const sim=await fixture(t,{compact:true}),{edge,chrome,cloud}=sim;
  const a={title:'原生新增',url:'https://example.org/a'},b={title:'另一端新增',url:'https://example.org/b'};
  edge.local.add(a);
  cloud.dropCommit=true;
  assert.equal((await edge.sync()).cloud,'pending');
  assert(edge.saved().data.intent);
  assert.equal(cloud.head.revision,2);
  healthy(await chrome.sync());
  chrome.local.add(b);
  healthy(await chrome.sync());
  healthy(await edge.sync());
  assert.equal(edge.saved().data.intent,undefined);
  assert.equal(cloud.writes,3);
  assert.deepEqual(contents(edge.local.bar.children),[first,a,b]);
  assert.deepEqual(edge.local.writes,['create']);
  assert.deepEqual(chrome.local.writes,['create']);
  await stable(sim);
});

test('快照 · 两端按同一版本并发提交，后到请求防覆盖，下一次轮询合并两端操作',async t=>{
  const sim=await fixture(t,{compact:true}),{edge,chrome,cloud}=sim;
  const send=globalThis.fetch;
  let delayed;
  // 先让 Edge 请求超时，再在 Chrome 已读旧版、即将提交时处理排队的 Edge 请求。
  globalThis.fetch=async (target,request)=>{
    if(operation(request)==='commit') {
      if(!delayed) {
        delayed=()=>send(target,request);
        throw TypeError('timeout');
      }
      globalThis.fetch=send;
      await delayed();
    }
    return send(target,request);
  };
  const item={title:'原生新增',url:'https://example.org/concurrent'};
  edge.local.add(item);
  assert.equal((await edge.sync()).cloud,'pending');
  assert.equal(cloud.head.revision,1);
  chrome.local.bar.children[0].title='并发改名';
  assert.equal((await chrome.sync()).cloud,'pending');
  assert.equal(cloud.head.revision,2);
  assert.equal(chrome.local.bar.children[0].title,'并发改名');
  assert.deepEqual(chrome.local.writes,[]);
  healthy(await chrome.sync({background:true}));
  healthy(await edge.sync({background:true}));
  assert.equal(cloud.writes,3);
  assert.deepEqual(contents(edge.local.bar.children),[{...first,title:'并发改名'},item]);
  assert.deepEqual(edge.local.writes,['update']);
  assert.deepEqual(chrome.local.writes,['create']);
  await stable(sim);
});

test('快照 · 下载过程中用户改名会暂停原生写入，下次从原基线捕获且保留双方变更',async t=>{
  const sim=await fixture(t,{compact:true}),{edge,chrome,cloud}=sim;
  const item={title:'原生新增',url:'https://example.org/during'};
  edge.local.add(item);
  healthy(await edge.sync());
  const send=globalThis.fetch;
  globalThis.fetch=async(target,request)=>{
    if(operation(request)==='snapshot') {
      globalThis.fetch=send;
      chrome.local.bar.children[0].title='下载时改名';
    }
    return send(target,request);
  };
  const stopped=await chrome.sync();
  assert(stopped.nativeError);
  assert.deepEqual(chrome.local.writes,[]);
  assert.equal(chrome.local.bar.children[0].title,'下载时改名');
  assert.equal(cloud.writes,2);
  healthy(await chrome.sync());
  healthy(await edge.sync());
  assert.equal(cloud.writes,3);
  assert.deepEqual(contents(edge.local.bar.children),[{...first,title:'下载时改名'},item]);
  assert.deepEqual(edge.local.writes,['update']);
  assert.deepEqual(chrome.local.writes,['create']);
  await stable(sim);
});

test('旧记录迁移为快照时保留两端原生绑定、写前备份和离线端未上传的操作',async t=>{
  const sim=await fixture(t),{edge,chrome,cloud}=sim;
  const second={title:'原生新增',url:first.url};
  edge.local.add(second);
  healthy(await edge.sync());
  healthy(await chrome.sync());
  const legacy=structuredClone(cloud.files);
  const prior=await edge.local.api.getTree();
  const before=await edge.before();
  cloud.compact=true;
  healthy(await edge.sync());
  assert.equal(cloud.head.revision,0); // 只有显式迁移才切换现有库。
  cloud.offline=true;
  chrome.local.bar.children[1].title='离线改名';
  assert.equal((await chrome.sync()).cloud,'pending');
  cloud.offline=false;

  // 与迁移工具走相同的签名和核对过程。模拟云端切换，不重置任一端的 IndexedDB。
  const drive=createDrive({pair:await readPair(options().pair)});
  const catalogue=await drive.catalogue();
  const {key,data}=edge.saved();
  const text=await prepareFirst(key,data.files,false,catalogue.items);
  await firstCommit(drive,key,catalogue,data.files,false,text);
  healthy(await edge.sync());
  assert.equal(cloud.head.revision,1);
  assert.deepEqual(await edge.local.api.getTree(),prior);
  assert.deepEqual(edge.local.writes,[]);
  assert.deepEqual((await edge.before()).tree,before.tree);

  healthy(await chrome.sync());
  healthy(await edge.sync());
  assert.equal(cloud.head.revision,2);
  for(const d of [edge,chrome])assert.deepEqual(d.saved().data.head,cloud.head);
  assert.deepEqual(contents(edge.local.bar.children),[first,{...second,title:'离线改名'}]);
  assert.deepEqual(edge.local.writes,['update']);
  assert.deepEqual(chrome.local.writes,['create']);
  for(const [id,value] of legacy)assert.deepEqual(cloud.files.get(id),value);
  await stable(sim);
});
