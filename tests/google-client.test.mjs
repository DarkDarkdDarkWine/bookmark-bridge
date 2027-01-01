import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,createHmac} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {buildGoogle} from '../build-google.mjs';
import {simulation} from './shared-fixture.mjs';

const url='https://script.google.com/macros/s/SyntheticDeployment_1/exec';
const secret='a1'.repeat(32);
const pair=(overrides={})=>new File([JSON.stringify({
  format:'bookmark-bridge/google/1',url,secret,...overrides
})],'test.bbpair');
const key=(byte=7)=>new File([new Uint8Array(32).fill(byte)],'Test.key');
const options=()=>({pair:pair(),key:key()});
const html=new File(['<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><p><DT><H3 PERSONAL_TOOLBAR_FOLDER="true">Bar</H3>'+
  '<DL><p><DT><A HREF="https://example.org/start">初始收藏</A></DL><p></DL><p>'],'Edge.html');
const start=async(client,opts)=>await (await client.setup(opts)).complete();

async function clientFor(t) {
  const dir=await mkdtemp(join(tmpdir(),'bridge-google-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await buildGoogle(dir);
  return import(pathToFileURL(join(dir,'Chromium','client.mjs')).href);
}

// 复用内存 IndexedDB 和互斥锁。所有 fetch 均由进程内的模拟脚本处理。
function google(t) {
  const {devices,choose}=simulation(t);
  const sim={devices,choose,main:new Map(),trial:new Map(),offline:false,requests:0,writes:0};
  const reply=result=>Response.json({ok:true,result});
  globalThis.fetch=async(target,options)=>{
    sim.requests++;
    if(sim.offline)throw new TypeError('offline');
    assert.equal(target,url);
    assert.equal(options.method,'POST');
    assert(!options.body.includes(secret));
    assert.doesNotMatch(options.body,/example\.org|初始收藏|离线添加/);
    const {body,mac}=JSON.parse(options.body);
    if(createHmac('sha256',secret).update(body).digest('hex')!==mac)
      return Response.json({ok:false,error:'auth'});
    const {v,sandbox,op,id,name,text}=JSON.parse(body);
    assert.equal(v,1);
    assert.equal(typeof sandbox,'boolean');
    const files=sandbox?sim.trial:sim.main;
    if(op==='list')return reply({items:[...files.values()].map(f=>f.meta),pageToken:''});
    if(op==='get')return reply({text:files.get(id).text});
    assert.equal(op,'put');
    assert.match(name,/^bb-[a-f0-9]{64}\.json$/);
    const fileId=(sandbox?'trial_':'main_')+name.slice(3,-5);
    if(files.has(fileId))return reply({created:false});
    const meta={name,id:fileId,size:Buffer.byteLength(text),etag:'revision-1'};
    files.set(fileId,{meta,text});
    sim.writes++;
    return reply({created:true,id:fileId,etag:meta.etag});
  };
  return sim;
}

async function addOffline(sim,client,state) {
  sim.offline=true;
  const input={revision:state.revision,parentId:'root',title:'离线添加',url:'https://example.org/later'};
  const {token}=await client.preview(input);
  const changed=await client.add({...input,token});
  assert.equal(changed.cloud,'pending');
  assert.equal((await client.sync()).cloud,'pending');
  return changed;
}

test('Google 打包客户端预览和本机示例不联网，配置变化后旧确认失效',async t=>{
  const sim=google(t),client=await clientFor(t);
  assert((await client.sync({background:true})).setup);
  await assert.rejects(client.setup({...options(),pair:pair({url:'https://example.org/'})}),/配对/);
  await assert.rejects(client.setup({...options(),key:new File(['short'],'Bad.key')}),/32/);
  const job=await client.setup({...options(),seed:html});
  assert.match(job.seedSummary,/1 条书签.*Google Drive/);
  assert.equal(sim.devices.size,0);
  const demo=await start(client,{demo:true});
  assert(demo.demo&&demo.tree.length);
  assert((await client.sync()).demo);
  await assert.rejects(client.backup());
  assert((await client.lock()).setup);
  await assert.rejects(job.complete(),/配置已变化/);
  assert.equal(sim.requests,0);
});

test('Edge 与 Chrome 共享正式库，断开保留离线改动，仅原配对地址能重连，备份可恢复',async t=>{
  const sim=google(t),edge=await clientFor(t),chrome=await clientFor(t);
  const original=await start(edge,{...options(),seed:html});
  assert.equal(original.tree[0].title,'初始收藏');
  assert.equal(sim.writes,1);
  const local=sim.devices.get('edge');
  assert(local.pair&&local.key&&!local.key.extractable);
  assert(!JSON.stringify(local).includes(secret));
  assert(!JSON.stringify(local).includes(url));
  assert.doesNotMatch(JSON.stringify(local),/初始收藏|example\.org/);

  sim.choose('chrome');
  await assert.rejects(start(chrome,{...options(),seed:html}),/已有书签库/);
  await assert.rejects(start(chrome,{...options(),pair:pair({secret:'f'.repeat(64)})}),/配对验证/);
  assert(!sim.devices.has('chrome'));
  const joined=await start(chrome,options());
  assert.equal(joined.revision,original.revision);
  const changed=await addOffline(sim,chrome,joined);
  assert((await chrome.lock()).locked);
  const locked=sim.devices.get('chrome');
  assert.deepEqual(Object.keys(locked).sort(),['data','tag','urlDigest']);
  assert.equal(locked.urlDigest,createHash('sha256').update(url).digest('hex'));
  const before=sim.requests;
  assert((await chrome.sync()).locked);
  await assert.rejects(chrome.setup({...options(),pair:pair({url:url.replace('_1','_2')})}),/原 Google Drive 配对地址/);
  await assert.rejects(chrome.setup({...options(),seed:html}),/留空初始文件/);
  await assert.rejects(chrome.setup({...options(),key:key(8)}),/密钥不符/);
  await assert.rejects(chrome.setup({...options(),sandbox:true}),/本机已有加密缓存/);
  const job=await chrome.setup(options());
  assert.match(job.seedSummary,/2 条书签/);
  assert.equal(sim.requests,before);
  sim.offline=false;
  const restored=await job.complete();
  assert.equal(restored.cloud,'saved');
  assert.equal(restored.revision,changed.revision);
  sim.choose('edge');
  const merged=await edge.sync();
  assert.deepEqual(merged.tree,changed.tree);
  assert.equal((await edge.sync()).revision,changed.revision);
  assert.equal(sim.writes,2);
  assert.equal(sim.trial.size,0);

  const backup=await edge.backup();
  const text=await backup.text();
  assert.doesNotMatch(text,/离线添加|example\.org|script\.google\.com/);
  assert(!text.includes(secret));
  const originalFiles=sim.main;
  sim.main=new Map();
  sim.choose('restore');
  const restoredClient=await clientFor(t);
  const recovery=await start(restoredClient,{...options(),seed:new File([backup],'source.bbcloud')});
  assert.equal(recovery.revision,merged.revision);
  assert.deepEqual(sim.main,originalFiles);
});

test('Google 联机测试独立建库，重连无副本，待传时拒绝退出，退出后可连接正式库',async t=>{
  const sim=google(t),edge=await clientFor(t),chrome=await clientFor(t);
  const sandbox={...options(),sandbox:true};
  await assert.rejects(edge.setup({...sandbox,seed:html}),/初始文件/);
  await assert.rejects(edge.setup({...sandbox,demo:true}),/本机示例/);
  const job=await edge.setup(sandbox);
  assert.match(job.seedSummary,/独立测试库.*7 条/);
  assert.equal(sim.requests,0);
  const trial=await job.complete();
  assert(trial.sandbox&&!trial.demo);
  assert.equal(JSON.stringify(trial.tree).match(/"url":/g).length,7);
  await assert.rejects(edge.backup(),/联机测试库/);
  const changed=await addOffline(sim,edge,trial);
  await assert.rejects(edge.lock(),/未上传/);
  sim.offline=false;
  assert.equal((await edge.sync({background:true})).cloud,'saved');
  assert.equal(sim.trial.size,2);
  assert.equal(sim.main.size,0);
  const left=await edge.lock();
  assert(left.setup&&!left.locked&&!left.sandbox);
  assert.deepEqual(Object.keys(sim.devices.get('edge')),['tag']);
  const original=await start(edge,{...options(),seed:html});
  assert(!original.sandbox);
  assert.equal(original.tree.length,1);
  assert.equal(sim.main.size,1);
  sim.choose('chrome');
  const joined=await start(chrome,sandbox);
  assert.equal(joined.revision,changed.revision);
  assert.deepEqual(joined.tree,changed.tree);
  assert.equal(sim.writes,3);
  // 本机模式字段若与配对密文不符，不得向另一库发出请求。
  const before=sim.requests;
  sim.devices.get('chrome').sandbox=false;
  assert.equal((await chrome.sync()).cloud,'offline');
  assert.equal(sim.requests,before);
});

test('Google 两端离线改名产生一项冲突，明确决定、回收和恢复后重复同步无新文件',async t=>{
  const sim=google(t),edge=await clientFor(t),chrome=await clientFor(t);
  const initial=await start(edge,{...options(),seed:html});
  const [book]=initial.tree;
  sim.choose('chrome');
  await start(chrome,options());
  async function change(client,operation) {
    const {revision}=await client.getState();
    const input={revision,...operation};
    const {token}=await client.preview(input);
    await client.add({...input,token});
    return client.sync();
  }
  sim.offline=true;
  for(const [device,client] of [['edge',edge],['chrome',chrome]]) {
    sim.choose(device);
    const edited=await change(client,{action:'edit',...book,title:device,parentId:'root',position:0});
    assert.equal(edited.cloud,'pending');
  }
  sim.offline=false;
  const syncEdge=()=>{sim.choose('edge');return edge.sync();};
  const syncChrome=()=>{sim.choose('chrome');return chrome.sync();};
  await syncEdge();
  await syncChrome();
  const conflict=await syncEdge();
  assert.equal(conflict.disputes.length,1);
  const decided=await change(edge,{action:'resolve',id:conflict.disputes[0].id,choice:'keep'});
  assert.equal(decided.conflicts,0);
  assert.deepEqual((await syncChrome()).tree,decided.tree);
  const removed=await change(chrome,{action:'trash',id:book.id});
  assert.equal(removed.tree.length,0);
  assert.deepEqual((await syncEdge()).trash,removed.trash);
  const restored=await change(edge,{action:'restore',id:book.id,parentId:'root',position:0});
  assert.deepEqual(restored.tree,decided.tree);
  assert.equal((await syncChrome()).revision,restored.revision);
  assert.equal((await syncEdge()).revision,restored.revision);
  assert.equal(sim.writes,6);
});
