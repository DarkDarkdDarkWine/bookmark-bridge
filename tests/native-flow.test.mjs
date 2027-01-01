import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {buildGoogle} from '../build-google.mjs';
import {simulation} from './shared-fixture.mjs';

const url='https://script.google.com/macros/s/SyntheticDeployment_1/exec';
const secret='a1'.repeat(32),first={title:'初始收藏',url:'https://example.org/start'};
const seed=new File(['<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><p><DT><H3 PERSONAL_TOOLBAR_FOLDER="true">Bar</H3>'+
  '<DL><p><DT><A HREF="'+first.url+'">'+first.title+'</A></DL><p></DL><p>'],'Edge.html');
const options=()=>({key:new File([new Uint8Array(32).fill(7)],'synthetic.key'),
  pair:new File([JSON.stringify({format:'bookmark-bridge/google/1',url,secret})],'test.bbpair')});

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
async function fixture(t,{activate=true,emptyChrome=false}={}) {
  const dir=await mkdtemp(join(tmpdir(),'bridge-native-flow-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await buildGoogle(dir);
  const file=pathToFileURL(join(dir,'Chromium','client.mjs')).href;
  const {choose,devices}=simulation(t);
  const prior=Object.getOwnPropertyDescriptor(globalThis,'chrome');
  t.after(()=>{if(prior)Object.defineProperty(globalThis,'chrome',prior);else delete globalThis.chrome;});
  const cloud={files:new Map(),offline:false,requests:0,writes:0};
  const reply=result=>Response.json({ok:true,result});
  globalThis.fetch=async(target,request)=>{
    cloud.requests++;
    if(cloud.offline)throw TypeError('offline');
    assert.equal(target,url);
    assert.equal(request.method,'POST');
    assert(!request.body.includes(secret));
    assert.doesNotMatch(request.body,/example\.org|初始收藏|原生新增/);
    const {body,mac}=JSON.parse(request.body);
    assert.equal(mac,createHmac('sha256',secret).update(body).digest('hex'));
    const {op,id,name,text,sandbox}=JSON.parse(body);
    assert.equal(sandbox,false);
    if(op==='list')return reply({items:[...cloud.files.values()].map(f=>f.meta),pageToken:''});
    if(op==='get')return reply({text:cloud.files.get(id).text});
    assert.equal(op,'put');
    assert.match(name,/^bb-[a-f0-9]{64}\.json$/);
    const fileId='main_'+name.slice(3,-5);
    cloud.writes++;
    if(cloud.files.has(fileId))return reply({created:false});
    const meta={name,id:fileId,size:Buffer.byteLength(text),etag:'revision-1'};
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
    return {local,client,sync,action,enable,change,saved:()=>devices.get(label)};
  }
  const edge=await device('edge',true),chrome=await device('chrome',!emptyChrome);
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
  const measurements=()=>[cloud.writes,cloud.files.size,edge.local.writes.length,chrome.local.writes.length];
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

test('打包版默认不读取或改写原生收藏，不匹配、过期授权均阻止启动，空端仅确认后接收',async t=>{
  const sim=await fixture(t,{activate:false,emptyChrome:true});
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
});

test('打包版隔离自测只写临时目录，完成后恢复原树，不产生任何联网请求',async t=>{
  const {edge,cloud}=await fixture(t,{activate:false});
  const before=await edge.local.api.getTree(),requests=cloud.requests;
  assert.match(await edge.action('test'),/通过/);
  assert.deepEqual(await edge.local.api.getTree(),before);
  assert.equal(cloud.requests,requests);
  assert.equal(cloud.files.size,1);
  assert(edge.local.writes.includes('create')&&edge.local.writes.includes('remove'));
});

test('打包版双向同步原生新增、同址书签、改名改址、移动、删除和插件恢复，不循环写入',async t=>{
  const sim=await fixture(t),{edge,chrome}=sim;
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

test('打包版同步移动收藏和其他书签，不复制系统文件夹，不移动系统根',async t=>{
  const sim=await fixture(t),{edge,chrome}=sim;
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

test('断网时两端独立改名保持原生内容，冲突经明确决定后收敛',async t=>{
  const sim=await fixture(t),{edge,chrome,cloud}=sim;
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

test('原生新建实际完成但返回中断，恢复时核对写入意图，不重复创建',async t=>{
  const sim=await fixture(t),{edge,chrome}=sim;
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

test('云端记录缺失不能推断为原生删除，原记录恢复后继续同步',async t=>{
  const sim=await fixture(t),{edge,chrome,cloud}=sim;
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

test('批量删除须两端分别确认，写前备份保留被移除项目',async t=>{
  const sim=await fixture(t),{edge,chrome,cloud}=sim;
  for(let i=0;i<5;i++)edge.local.add({title:'样本'+i,url:'https://example.org/item/'+i});
  healthy(await edge.sync());healthy(await chrome.sync());
  const previous=cloud.files.size;
  edge.local.bar.children.splice(1);
  assert((await edge.sync()).nativeReview);
  assert.equal(cloud.files.size,previous);
  const review=await edge.action('review');
  assert.equal(review.count,5);
  await assert.rejects(edge.action('approve','stale'));
  healthy(await edge.action('approve',review.token));
  const backup=await (await edge.action('backup')).text();
  assert.equal(Object.keys(JSON.parse(backup).files).length,previous);
  assert.doesNotMatch(backup,/example\.org|样本/);
  assert((await chrome.sync()).nativeReview);
  assert.equal(chrome.local.bar.children.length,6);
  const download=await chrome.action('review');
  assert.equal(download.count,5);
  healthy(await chrome.action('approve',download.token));
  assert.deepEqual(contents(chrome.local.bar.children),[first]);
  await stable(sim);
});
