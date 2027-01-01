import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {buildCloud} from '../build-cloud.mjs';

// 为每一端提供独立的内存 IndexedDB，模拟跨标签 Web Lock 和微软响应。
// 所有输入都是合成数据。任何未列入的网络请求直接失败。
function simulation(t) {
  const oldFetch=globalThis.fetch,devices=new Map(),cloud=new Map(),stats={writes:0,requests:0};
  let device='edge',last=Promise.resolve(),offline=false;
  const locks={request:(_name,fn)=>{last=last.catch(()=>{}).then(fn);return last;}};
  const previousLocks=Object.getOwnPropertyDescriptor(navigator,'locks');
  const previousDb=Object.getOwnPropertyDescriptor(globalThis,'indexedDB');
  Object.defineProperty(navigator,'locks',{configurable:true,value:locks});
  Object.defineProperty(globalThis,'indexedDB',{configurable:true,value:{open:()=>{
    const label=device;
    const r={result:{close(){},transaction(){
      const tx={objectStore(){return {
        get(){return {result:structuredClone(devices.get(label))};},
        put(value){devices.set(label,structuredClone(value));return {result:'state'};}
      };}};
      queueMicrotask(()=>tx.oncomplete());
      return tx;
    }}};
    queueMicrotask(()=>r.onsuccess());
    return r;
  }}});
  t.after(()=>{
    globalThis.fetch=oldFetch;
    if (previousLocks) Object.defineProperty(navigator,'locks',previousLocks);else delete navigator.locks;
    if (previousDb) Object.defineProperty(globalThis,'indexedDB',previousDb);else delete globalThis.indexedDB;
  });
  const fields=(id,item)=>({id,name:item.name,size:item.text.length,file:{},eTag:'test-1'});
  globalThis.fetch=async(raw,options)=>{
    stats.requests++;
    if(offline)throw Error('test offline');
    const url=new URL(raw),path=url.pathname;
    if(url.host==='login.microsoftonline.com'){
      if(path.endsWith('/devicecode'))return Response.json({device_code:'sim-device',user_code:'sim-user',
        verification_uri:'https://www.microsoft.com/devicelogin',interval:1,expires_in:600});
      if(path.endsWith('/token'))return Response.json({access_token:'synthetic-access',refresh_token:'synthetic-renew',expires_in:3600});
    }
    if(url.host==='test.files.1drv.com') {
      assert(!options.headers?.Authorization);
      return new Response(cloud.get(path.slice(1)).text);
    }
    assert.equal(url.host,'graph.microsoft.com');
    if(path.endsWith('/children'))return Response.json({value:[...cloud].map(([id,d])=>fields(id,d))});
    if(options.method==='PUT'){
      const name=path.split('/').at(-2).slice(0,-1),id=name.slice(3,-5);
      assert(!cloud.has(id));
      assert(!options.body.includes('example.org'));
      const item={name,text:options.body};
      cloud.set(id,item);stats.writes++;
      return Response.json(fields(id,item),{status:201});
    }
    const id=path.split('/').at(-1);
    assert(cloud.has(id));
    return Response.json({...fields(id,cloud.get(id)),'@microsoft.graph.downloadUrl':'https://test.files.1drv.com/'+id});
  };
  return {stats,devices,cloud,choose:name=>{device=name;},network:enabled=>{offline=!enabled;}};
}
const config=()=>({clientId:'12345678-1234-1234-1234-123456789012',
  key:new File([new Uint8Array(32)],'Test.key')});
async function setupClient(t,variant) {
  const dir=await mkdtemp(join(tmpdir(),'bridge-app-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await buildCloud(dir);
  return import(pathToFileURL(join(dir,variant,'client.mjs')).href);
}
test('示例不连接网络，退出后完全隔离，未配置的后台不会上传数据',async t=>{
  const sim=simulation(t),client=await setupClient(t,'Safari');
  assert((await client.sync({background:true})).setup);
  const demo=await (await client.setup({demo:true})).complete();
  assert(demo.demo&&demo.tree.length);
  await client.sync();
  await assert.rejects(client.backup());
  assert((await client.lock()).setup);
  assert.equal(sim.stats.requests,0);
});
test('打包后的三个客户端走完整授权与上传模拟，重新连接和重放新增为零',async t=>{
  const sim=simulation(t);
  const clients=[await setupClient(t,'Chromium'),await setupClient(t,'Chromium'),await setupClient(t,'Safari')];
  const source='<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><p><DT><H3 PERSONAL_TOOLBAR_FOLDER="true">Bar</H3><DL><p><DT><A HREF="https://a.example.org/">测试</A></DL><p></DL><p>';
  for (const [i,client] of clients.entries()){
    sim.choose(i);
    const job=await client.setup({...config(),seed:i===0?new File([source],'Edge.html'):undefined});
    assert(job.seedSummary);
    const state=await job.complete();
    assert.equal(state.tree[0].title,'测试');
    assert(!JSON.stringify(sim.devices.get(i)).includes('synthetic-renew'));
    assert(!JSON.stringify(sim.devices.get(i)).includes('example.org'));
  }
  for(const [i,client] of clients.entries()){
    sim.choose(i);sim.network(false);
    const draft={title:'新增'+i,parentId:'root',url:'https://a.example.org/'+i,revision:(await client.getState()).revision};
    const {token}=await client.preview(draft);
    const saved=await client.add({...draft,token});
    assert.equal(saved.cloud,'pending');
    assert.equal((await client.sync()).cloud,'pending');
    sim.network(true);
    assert.equal((await client.sync()).cloud,'saved');
  }
  const revisions=new Set();
  for(const [i,client] of clients.entries()){
    sim.choose(i);
    const state=await client.sync();
    revisions.add(state.revision);
    assert.equal(state.tree.length,4);
    assert.equal(state.conflicts,0);
    assert.equal((await client.sync()).revision,state.revision);
    assert(!(await (await client.backup()).text()).includes('example.org'));
  }
  assert.equal(revisions.size,1);
  assert.equal((await clients[2].lock()).locked,true);
  assert(!sim.devices.get(2).key&&!sim.devices.get(2).auth);
  const recovered=await (await clients[2].setup(config())).complete();
  assert.equal(recovered.tree.length,4);
  assert.equal(sim.stats.writes,4);
});
