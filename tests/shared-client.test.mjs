import test from 'node:test';
import assert from 'node:assert/strict';
import {simulation,config,setupClient} from './shared-fixture.mjs';

const source='<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><p><DT><H3 PERSONAL_TOOLBAR_FOLDER="true">Bar</H3><DL><p><DT><A HREF="https://a.example.org/">测试</A></DL><p></DL><p>';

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

test('同一账号的正式库和联机测试库隔离，离线改动须上传后才能退出，重连无重复',async t=>{
  const sim=simulation(t);
  const formal=await setupClient(t,'Chromium'),trial=await setupClient(t,'Safari');
  const options={...config(),sandbox:true};
  const html=new File([source],'Edge.html');
  await assert.rejects(formal.setup({...options,seed:html}),/初始文件/);
  await assert.rejects(formal.setup({...options,seed:new File(['test'],'test.bbcloud')}),/初始文件/);
  await assert.rejects(formal.setup({...options,demo:true}),/本机示例/);
  await assert.rejects(formal.setup({...options,sandbox:'true'}),/设置无效/);
  assert.equal(sim.stats.requests,0);

  const original=await (await formal.setup({...config(),seed:html})).complete();
  assert.equal(original.sandbox,false);
  const originalFiles=structuredClone(sim.cloud);
  const requests=sim.stats.requests;
  await assert.rejects(formal.setup(options),/已连接/);
  assert((await formal.lock()).locked);
  await assert.rejects(formal.setup(options),/本机已有加密缓存/);
  assert.equal(sim.stats.requests,requests);

  sim.choose('test');
  const job=await trial.setup(options);
  assert.match(job.seedSummary,/独立测试库.*7 条/);
  const state=await job.complete();
  assert(state.sandbox&&!state.demo);
  assert.equal(state.tree.length,3);
  assert.equal(state.cloud,'saved');
  assert.equal(state.backupCount,1);
  assert.equal(sim.stats.writes,2);
  assert.equal(sim.devices.get('test').sandbox,true);
  await assert.rejects(trial.backup(),/联机测试库/);

  sim.network(false);
  const input={title:'离线书签',parentId:'root',url:'https://example.org/offline',revision:state.revision};
  const {token}=await trial.preview(input);
  const changed=await trial.add({...input,token});
  assert.equal(changed.cloud,'pending');
  assert.equal((await trial.sync()).cloud,'pending');
  await assert.rejects(trial.lock(),/未上传/);
  assert.equal((await trial.getState()).revision,changed.revision);
  const saved=sim.devices.get('test');
  assert(saved.key&&saved.auth&&saved.sandbox);
  sim.network(true);
  const uploaded=await trial.sync({background:true});
  assert.equal(uploaded.cloud,'saved');
  assert.equal(uploaded.revision,changed.revision);
  assert.equal(sim.stats.writes,3);
  assert.equal([...sim.cloud.values()].filter(f=>/^bb-test-/.test(f.name)).length,2);
  for(const [id,item] of originalFiles)assert.deepEqual(sim.cloud.get(id),item);

  const cloud=structuredClone(sim.cloud);
  const exited=await trial.lock();
  assert(exited.setup&&!exited.locked&&!exited.sandbox);
  assert.deepEqual(Object.keys(sim.devices.get('test')),['tag']);
  assert((await trial.sync({background:true})).setup);
  const again=await (await trial.setup(options)).complete();
  assert(again.sandbox);
  assert.equal(again.revision,uploaded.revision);
  assert.deepEqual(again.tree,uploaded.tree);
  await trial.lock();
  const real=await (await trial.setup(config())).complete();
  assert.equal(real.sandbox,false);
  assert.equal(real.revision,original.revision);
  assert.deepEqual(real.tree,original.tree);
  sim.choose('edge');
  assert.equal((await (await formal.setup(config())).complete()).revision,original.revision);
  assert.deepEqual(sim.cloud,cloud);
  assert.equal(sim.stats.writes,3);
});

test('联机测试两端同时首登只保留先建成的库，密钥不符时不保存授权',async t=>{
  const sim=simulation(t);
  const first=await setupClient(t,'Chromium'),second=await setupClient(t,'Safari');
  const options={...config(),sandbox:true};
  const library=await (await first.setup(options)).complete();
  const original=structuredClone(sim.cloud);
  sim.choose('safari');
  const wrong=new File([new Uint8Array(32).fill(1)],'Wrong.key');
  await assert.rejects((await second.setup({...options,key:wrong})).complete(),/密钥不符/);
  assert(!sim.devices.has('safari'));

  // 第二端先读到空目录，随后第一端完成创建。第二端的条件写入应收到冲突。
  const request=globalThis.fetch;
  let emptyList=true,conflict=false;
  globalThis.fetch=async(url,opts)=>{
    if(emptyList&&new URL(url).pathname.endsWith('/children')) {
      emptyList=false;
      return Response.json({value:[]});
    }
    if(opts.method==='PUT') {
      assert(!conflict);
      assert.equal(opts.headers['If-None-Match'],'*');
      assert.match(url,/bb-test-0{64}\.json/);
      conflict=true;
      return new Response(null,{status:409});
    }
    return request(url,opts);
  };
  const joined=await (await second.setup(options)).complete();
  assert(conflict&&joined.sandbox);
  assert.equal(joined.revision,library.revision);
  assert.deepEqual(sim.cloud,original);
  assert.equal(sim.stats.writes,1);
});
