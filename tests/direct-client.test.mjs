import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {buildStore} from '../build-store.mjs';
import {parseBookmarkHtml} from '../extension/audit-html.mjs';
import {simulation} from './shared-fixture.mjs';
import {fakeDrive} from './direct-drive-fake.mjs';

const first={title:'收藏 <资料> & "工具"',url:'https://example.org/start?x=1&y=2'};
const second={title:'保留同址',url:first.url};
const plain=nodes=>nodes.map(({title,url,children})=>children?{title,children:plain(children)}:{title,url});

// 两个浏览器配置各有独立的 ID 和系统目录。人工操作走本机树，扩展写入才计入 writes。
function browser(next) {
  const roots=['bookmarks-bar','other','mobile'].map((folderType,i)=>({
    id:String(i+1),parentId:'0',folderType,title:folderType,children:[],syncing:true
  }));
  const [bar,other,mobile]=roots;
  const nodes=new Map(roots.map(n=>[n.id,n])),writes=[];
  let reads=0;
  function insert(item,parentId,index) {
    const siblings=nodes.get(parentId).children;
    siblings.splice(index??siblings.length,0,item);
    item.parentId=parentId;
    nodes.set(item.id,item);
    return item;
  }
  function detach(id) {
    const item=nodes.get(id),siblings=nodes.get(item.parentId).children;
    siblings.splice(siblings.indexOf(item),1);
    return item;
  }
  function add({title,url,parentId='1',index}) {
    return insert({id:String(next++),title,dateAdded:next,syncing:true,...(url?{url}:{children:[]})},parentId,index);
  }
  const api={
    async getTree(){reads++;return structuredClone([{id:'0',title:'',children:roots}]);},
    async create(input){writes.push('create');return structuredClone(add(input));},
    async update(id,fields){writes.push('update');return structuredClone(Object.assign(nodes.get(id),fields));},
    async remove(id){
      assert.ok(!nodes.get(id).children?.length);
      writes.push('remove');detach(id);nodes.delete(id);
    },
    async move(id,{parentId,index}) {
      const item=nodes.get(id),from=nodes.get(parentId).children.indexOf(item);
      writes.push('move');
      return structuredClone(insert(detach(id),parentId,index-Number(from>=0&&from<index)));
    }
  };
  return {api,bar,other,mobile,add,detach,writes,tree:()=>plain(roots),get reads(){return reads;}};
}

async function fixture(t) {
  const dir=await mkdtemp(join(tmpdir(),'bridge-direct-client-'));
  t.after(()=>rm(dir,{force:true,recursive:true}));
  await buildStore(dir,{browser:'chrome',clientId:'123456789012-synthetic.apps.googleusercontent.com'});
  const {devices,choose}=simulation(t);
  const prior=Object.getOwnPropertyDescriptor(globalThis,'chrome');
  t.after(()=>{if(prior)Object.defineProperty(globalThis,'chrome',prior);else delete globalThis.chrome;});
  const sim={drive:fakeDrive(),devices,account:'first',grants:[],forgotten:[],offline:false,expired:false,requests:0};
  const identity={
    async getAuthToken({interactive}) {
      sim.grants.push(interactive);
      return {token:'synthetic-access',grantedScopes:['https://www.googleapis.com/auth/drive.appdata']};
    },
    async removeCachedAuthToken({token}) {sim.forgotten.push(token);}
  };
  globalThis.fetch=async(target,options)=>{
    sim.requests++;
    const url=new URL(target);
    assert.equal(url.origin,'https://www.googleapis.com');
    assert.equal(options.headers.get('authorization'),'Bearer synthetic-access');
    assert.equal(options.credentials,'omit');
    assert.equal(options.redirect,'error');
    if(sim.limited)return sim.limited(target,options);
    if(sim.offline)throw TypeError('offline');
    if(sim.expired)return new Response(null,{status:401});
    if(url.pathname==='/drive/v3/about') {
      assert.match(url.searchParams.get('fields'),/permissionId/);
      return Response.json({user:{permissionId:sim.account,emailAddress:sim.account+'@example.org'}});
    }
    return sim.drive.request(target,options);
  };
  sim.writes=()=>sim.drive.calls.filter(c=>c.method!=='GET').length;
  sim.device=async(label,id)=>{
    const local=browser(id);
    async function select() {
      // add() 会启动异步投递。切换模拟配置之前排空同一进程的锁队列。
      await navigator.locks.request('direct-test',async()=>{});
      choose(label);
      globalThis.chrome={identity,bookmarks:local.api};
    }
    await select();
    const client=await import(pathToFileURL(join(dir,'client.mjs')).href+'?device='+label);
    const action=(name,token)=>client.nativeAction(name,token);
    const connect=async()=>await (await client.setup()).complete();
    async function enable() {
      const preview=await action('preview');
      assert.ok(preview.token&&!preview.blocked,preview.info);
      return healthy(await action('activate',preview.token));
    }
    async function change(operation) {
      const input={revision:(await client.getState()).revision,...operation};
      const {token}=await client.preview(input);
      await client.add({...input,token});
      return client.sync();
    }
    return {client,local,action,connect,select,change,enable};
  };
  return sim;
}
function healthy(state) {
  assert.equal(state.cloud,'saved',state.nativeError||state.message);
  assert.equal(state.native,true);
  assert.equal(state.nativeReview,false);
  return state;
}

test('直连打包版只在确认后建库，取消、空端或预览后本机身份变化均不上传',async t=>{
  const sim=await fixture(t);
  const {client,local,connect}=await sim.device('a',100);
  assert.equal((await client.sync({background:true})).setup,true);
  const demo=await (await client.setup({demo:true})).complete();
  assert.ok(demo.demo&&demo.tree.length);
  assert.ok((await client.lock()).setup);
  assert.deepEqual(sim.grants,[]);
  await assert.rejects(client.setup(),/均为空/);
  const bookmark=local.add(first);
  const cancelled=await client.setup();
  assert.equal(cancelled.creating,true);
  assert.match(cancelled.seedSummary,/first@example\.org.*1 条书签/);
  cancelled.cancel();
  await assert.rejects(cancelled.complete());
  const stale=await client.setup();
  bookmark.dateAdded++;
  await assert.rejects(stale.complete(),/预览后/);
  assert.equal(sim.writes(),0);
  assert.equal((await client.getState()).setup,true);
  const joined=await connect();
  assert.equal(joined.native,false);
  assert.equal(joined.snapshotRevision,1);
  assert.deepEqual(plain(joined.tree),[first]);
  assert.equal(sim.writes(),2);
  assert.deepEqual(local.writes,[]);
  const saved=sim.devices.get('a');
  assert.ok(saved.key&&!saved.key.extractable);
  assert.doesNotMatch(JSON.stringify(saved),/synthetic-access|example\.org|收藏 <资料>/);
  await assert.rejects(client.setup(),/先断开/);
});

test('直连新端只下载，过期快照预览和本机不一致均阻止关联，保留两端内容',async t=>{
  const sim=await fixture(t),a=await sim.device('a',100);
  a.local.add(first);
  await a.connect();
  const b=await sim.device('b',200);
  const existing=b.local.add(second);
  const stale=await b.client.setup();
  assert.ok(!stale.creating);
  assert.match(stale.seedSummary,/已找到云端/);
  assert.ok(!sim.devices.has('b'));
  await a.select();
  await a.change({parentId:'root',title:'另一端新增'});
  await b.select();
  await assert.rejects(stale.complete(),/重新预览/);
  const before=sim.writes();
  assert.equal((await b.connect()).tree.length,2);
  const mismatch=await b.action('preview');
  assert.ok(mismatch.blocked&&!mismatch.token);
  await assert.rejects(b.action('activate','stale'));
  assert.deepEqual(plain(b.local.bar.children),[second]);
  b.local.detach(existing.id);
  const preview=await b.action('preview');
  assert.match(preview.info,/本机为空/);
  b.local.add(second);
  await assert.rejects(b.action('activate',preview.token),/重新预览/);
  assert.equal(sim.writes(),before);
  assert.deepEqual(b.local.writes,[]);
});

test('直连双向原生同步保留同址书签和系统根，断网重放、删除与恢复均幂等',async t=>{
  const sim=await fixture(t),a=await sim.device('a',100);
  const folder=a.local.add({title:'目录'});
  a.local.add({...first,parentId:folder.id});
  a.local.add({...second,parentId:folder.id});
  a.local.add({title:'其他',url:'https://example.org/other',parentId:'2'});
  a.local.add({title:'移动',url:'https://example.org/mobile',parentId:'3'});
  const preview=await a.client.setup();
  assert.match(preview.seedSummary,/4 条书签/);
  await preview.complete();
  const original=a.local.tree();
  const before=sim.drive.calls.length;
  assert.match(await a.action('test'),/通过/);
  assert.deepEqual(a.local.tree(),original);
  assert.equal(sim.drive.calls.length,before);
  await a.enable();
  await assert.rejects(a.client.lock(),/停用/);
  const b=await sim.device('b',200);
  await b.connect();
  assert.deepEqual(b.local.writes,[]);
  await b.enable();
  assert.deepEqual(b.local.tree(),original);
  sim.offline=true;
  b.local.add({title:'离线新增',url:'https://example.org/new'});
  assert.equal((await b.client.sync({background:true,event:true})).cloud,'pending');
  sim.offline=false;
  healthy(await b.client.sync());
  await a.select();
  const received=healthy(await a.client.sync());
  assert.equal(a.local.bar.children.at(-1).title,'离线新增');
  assert.deepEqual(a.local.tree(),b.local.tree());
  const id=received.tree.find(n=>n.title==='离线新增').id;
  a.local.detach(a.local.bar.children.at(-1).id);
  const removed=healthy(await a.client.sync({background:true,event:true}));
  assert.equal(removed.trash.length,1);
  await b.select();
  assert.deepEqual(healthy(await b.client.sync()).trash,removed.trash);
  assert.deepEqual(b.local.tree(),original);
  const restored=healthy(await b.change({action:'restore',id,parentId:'root',position:1}));
  assert.equal(restored.trash.length,0);
  await a.select();
  assert.deepEqual(healthy(await a.client.sync()).tree,restored.tree);
  assert.deepEqual(a.local.tree(),b.local.tree());
  const after=[sim.writes(),a.local.writes.length,b.local.writes.length];
  for(const d of [a,b]){await d.select();healthy(await d.client.sync());}
  assert.deepEqual([sim.writes(),a.local.writes.length,b.local.writes.length],after);
});

test('直连备份只能由原库解密，写前快照可还原为转义正确的本地 HTML',async t=>{
  const sim=await fixture(t),a=await sim.device('a',100);
  a.local.add(first);
  await a.connect();
  await a.enable();
  const saved=await a.client.backup();
  assert.doesNotMatch(await saved.text(),/example\.org|资料/);
  const changed={...first,title:'修改后'};
  a.local.bar.children[0].title=changed.title;
  healthy(await a.client.sync());
  await a.action('stop');
  const writes=sim.writes();
  const before=await a.action('backup');
  const html=await (await a.client.exportBackup(before)).text();
  assert.doesNotMatch(html,/<资料>/);
  assert.deepEqual(parseBookmarkHtml(html)[0].children,[first]);
  const now=await a.client.exportBackup(await a.client.backup());
  assert.deepEqual(parseBookmarkHtml(await now.text())[0].children,[changed]);
  await assert.rejects(a.client.exportBackup(new Blob(['{}'])));
  assert.equal(sim.writes(),writes);
  sim.drive=fakeDrive();
  const b=await sim.device('b',200);
  b.local.add(second);
  await b.connect();
  await assert.rejects(b.client.exportBackup(saved),/密钥/);
});

test('直连授权过期、账号切换和离线待传保护，重连后断开及忘记本地不影响云端',async t=>{
  const sim=await fixture(t),a=await sim.device('a',100);
  a.local.add(first);
  await a.connect();
  sim.expired=true;
  assert.equal((await a.client.sync()).cloud,'offline');
  assert.deepEqual(sim.forgotten,['synthetic-access']);
  sim.expired=false;
  assert.equal((await a.client.reauthorize()).cloud,'saved');
  sim.account='other';
  const blocked=await a.client.sync();
  assert.equal(blocked.cloud,'offline');
  assert.match(blocked.message,/账号/);
  await assert.rejects(a.client.reauthorize(),/账号/);
  assert.equal(sim.writes(),2);
  sim.account='first';
  sim.offline=true;
  const pending=await a.change({parentId:'root',title:'本机待传'});
  assert.equal(pending.cloud,'pending');
  await assert.rejects(a.client.lock(),/未上传/);
  sim.offline=false;
  assert.equal((await a.client.sync()).cloud,'saved');
  const writes=sim.writes();
  const locked=await a.client.lock();
  assert.ok(locked.setup&&locked.locked);
  assert.ok(!sim.devices.get('a').key);
  assert.equal(sim.forgotten.length,2);
  sim.account='other';
  await assert.rejects(a.client.setup(),/账号/);
  sim.account='first';
  const back=await a.connect();
  assert.deepEqual(back.tree,pending.tree);
  await a.client.lock();
  assert.equal((await a.client.forgetLocal()).locked,false);
  assert.deepEqual(Object.keys(sim.devices.get('a')),['tag']);
  assert.equal(sim.writes(),writes);
  assert.deepEqual((await a.connect()).tree,pending.tree);
});

test('直连批量移除先停在上传端，再停在下载端，两端均保留写前备份',async t=>{
  const sim=await fixture(t),a=await sim.device('a',100);
  a.local.add(first);
  for(let i=0;i<5;i++)a.local.add({title:'待核对 '+i,url:'https://example.org/items/'+i});
  const original=plain(a.local.bar.children);
  await a.connect();await a.enable();
  const b=await sim.device('b',200);
  await b.connect();await b.enable();
  await a.select();
  a.local.bar.children.splice(1);
  const writes=sim.writes();
  assert.equal((await a.client.sync()).nativeReview,true);
  assert.equal(sim.writes(),writes);
  for(const [device,direction] of [[a,'upload'],[b,'download']]) {
    await device.select();
    if(direction==='download') {
      assert.equal((await b.client.sync()).nativeReview,true);
      assert.deepEqual(plain(b.local.bar.children),original);
    }
    const review=await device.action('review');
    assert.equal(review.direction,direction);
    assert.equal(review.count,5);
    await assert.rejects(device.action('approve','outdated'));
    healthy(await device.action('approve',review.token));
    const before=await device.client.exportBackup(await device.action('backup'));
    assert.deepEqual(parseBookmarkHtml(await before.text())[0].children,original);
    assert.deepEqual(plain(device.local.bar.children),[first]);
  }
  assert.equal(sim.writes(),writes+1);
});

test('直连 Drive 已写入但回执中断，原生投影也已写入但中断，双端恢复均不重复创建',async t=>{
  const sim=await fixture(t),a=await sim.device('a',100);
  a.local.add(first);
  await a.connect();await a.enable();
  const b=await sim.device('b',200);
  await b.connect();await b.enable();
  await a.select();
  sim.drive.afterCreate=()=>{throw TypeError('lost reply');};
  a.local.add(second);
  assert.equal((await a.client.sync()).cloud,'pending');
  assert.ok(sim.devices.get('a').data.intent);
  assert.equal(sim.writes(),3);
  sim.drive.afterCreate=null;
  await b.select();
  const create=b.local.api.create;
  b.local.api.create=async data=>{await create(data);throw Error('interrupted');};
  const partial=await b.client.sync();
  assert.ok(partial.nativeError);
  assert.deepEqual(plain(b.local.bar.children),[first,second]);
  const nativeWrites=b.local.writes.length;
  b.local.api.create=create;
  const received=healthy(await b.client.sync());
  assert.equal(b.local.writes.length,nativeWrites);
  await a.select();
  assert.deepEqual(healthy(await a.client.sync()).tree,received.tree);
  assert.deepEqual(a.local.tree(),b.local.tree());
  assert.equal(sim.writes(),3);
});

test('直连建库确认前账号变化停止，提交前留存单份意图，跨账号及取消重试不能改写',async t=>{
  const sim=await fixture(t),a=await sim.device('a',100);
  a.local.add(first);
  const switched=await a.client.setup();
  sim.account='other';
  await assert.rejects(switched.complete(),/账号/);
  assert.equal(sim.writes(),0);
  sim.account='first';
  let attempted;
  sim.drive.beforeCreate=meta=>{
    attempted=meta.id;
    throw Error('request interrupted');
  };
  await assert.rejects(a.connect());
  assert.equal(sim.drive.files.size,0);
  const saved=sim.devices.get('a');
  assert.deepEqual(Object.keys(saved).sort(),['setupIntent','tag']);
  assert.deepEqual(Object.keys(saved.setupIntent).sort(),['accountDigest','id','next']);
  assert.equal(saved.setupIntent.id,attempted);
  assert.match(saved.setupIntent.accountDigest,/^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(saved),/first|synthetic-access|example\.org/);
  const calls=sim.drive.calls.length;
  sim.account='other';
  await assert.rejects(a.client.setup(),/账号/);
  assert.equal(sim.drive.calls.length,calls);
  sim.account='first';
  const retry=await a.client.setup();
  retry.cancel();
  assert.deepEqual(sim.devices.get('a'),saved);
  sim.drive.beforeCreate=null;
  const success=await a.connect();
  assert.equal(success.snapshotRevision,1);
  assert.equal(sim.devices.get('a').pair.id,attempted);
  assert.equal(sim.devices.get('a').setupIntent,undefined);
  assert.equal(sim.drive.files.size,2);
});

for(const revision of [0,1])test('直连首次上传第 '+revision+' 版回执丢失，列表仍为空时按原 ID 恢复',async t=>{
  const sim=await fixture(t),a=await sim.device('a',100);
  a.local.add(first);
  sim.drive.afterCreate=meta=>{
    if(Number(meta.appProperties.bbRevision)===revision)throw Error('lost reply');
  };
  await assert.rejects(a.connect());
  const pending=sim.devices.get('a').setupIntent;
  assert.ok(sim.drive.files.has(pending.id));
  assert.equal(sim.drive.files.size,revision+1);
  sim.drive.afterCreate=null;
  sim.drive.visible=()=>false;
  const retry=await a.client.setup();
  assert.equal(retry.creating,revision===0);
  const result=await retry.complete();
  assert.deepEqual(plain(result.tree),[first]);
  assert.equal(result.snapshotRevision,1);
  assert.equal(sim.writes(),2);
  assert.equal(sim.devices.get('a').pair.id,pending.id);
  assert.equal(sim.devices.get('a').setupIntent,undefined);
  assert.equal((await a.client.sync()).cloud,'saved');
  sim.drive.visible=()=>true;
  assert.equal((await a.client.sync()).cloud,'saved');
  assert.equal(sim.writes(),2);
});

test('限流期间后台和页面共用退避，编辑仍在本机排队，到期后只补发一次',async t=>{
  const sim=await fixture(t),a=await sim.device('a',100);
  a.local.add(first);
  await a.connect();
  const before=sim.writes();
  let requests=0;
  sim.limited=async()=>{
    requests++;
    return new Response(null,{status:429,headers:{'Retry-After':'90'}});
  };
  const now=Date.now();
  assert.match((await a.client.sync()).message,/请求受限/);
  assert.ok(sim.devices.get('a').data.retryAt>=now+90000);
  await a.change({parentId:'root',title:'等待补发'});
  await a.client.sync({background:true});
  assert.equal(requests,1);
  assert.equal(sim.writes(),before);
  assert.equal((await a.client.getState()).tree.length,2);
  delete sim.limited;
  sim.devices.get('a').data.retryAt=now-1;
  assert.equal((await a.client.sync({background:true})).cloud,'saved');
  await a.client.sync();
  assert.equal(sim.writes(),before+1);
  assert.equal(sim.devices.get('a').data.retryAt,undefined);
});

const activity=(sim,d)=>[sim.grants.length,sim.requests,d.local.reads,d.local.writes.length];

test('暂停跨标签和重启生效，离线原生变更、待传编辑及写前备份保留，恢复后才继续',async t=>{
  const sim=await fixture(t),a=await sim.device('a',100);
  a.local.add(first);
  await a.connect();await a.enable();
  sim.offline=true;
  a.local.add(second);
  const pending=await a.client.sync();
  assert.equal(pending.cloud,'pending');
  const before=activity(sim,a);
  const paused=await a.client.setPaused(true);
  assert.ok(paused.paused&&paused.native&&paused.nativeBackup&&paused.pending);
  assert.equal(paused.cloud,'paused');
  assert.deepEqual(paused.tree,pending.tree);
  assert.ok(sim.devices.get('a').paused);
  sim.offline=false;
  const otherTab=await sim.device('a',300);
  assert.equal((await otherTab.client.sync({background:true})).paused,true);
  assert.equal(otherTab.local.reads,0);
  await a.select();
  for(const options of [{},{background:true},{event:true,background:true}]) {
    assert.equal((await a.client.sync(options)).paused,true);
  }
  for(const action of ['test','review','approve','preview','activate'])await assert.rejects(a.action(action),/暂停/);
  await assert.rejects(a.client.reauthorize(),/暂停/);
  await assert.rejects(a.client.lock(),/未上传.*备份/);
  const saved=await a.client.exportBackup(await a.action('backup'));
  assert.deepEqual(parseBookmarkHtml(await saved.text())[0].children,[first]);
  const edited=await a.change({title:'暂停期间编辑',parentId:'root'});
  assert.equal(edited.paused,true);
  assert.ok(edited.pending>paused.pending);
  const exported=await a.client.exportBackup(await a.client.backup());
  assert.deepEqual(parseBookmarkHtml(await exported.text())[0].children,plain(edited.tree));
  assert.deepEqual(activity(sim,a),before);
  const resumed=healthy(await a.client.setPaused(false));
  assert.equal(resumed.paused,false);
  assert.equal(resumed.pending,0);
  assert.deepEqual(resumed.tree,edited.tree);
  assert.deepEqual(plain(a.local.bar.children),plain(edited.tree));
  assert.equal((await otherTab.client.getState()).paused,false);
  const writes=sim.writes();
  healthy(await a.client.sync());
  assert.equal(sim.writes(),writes);
});

test('暂停撤销旧关联预览与旧批量审批，恢复后必须逐次核对，并可在暂停中停止原生关联',async t=>{
  const sim=await fixture(t),a=await sim.device('a',100);
  a.local.add(first);
  for(let i=0;i<5;i++)a.local.add({title:'旧记录'+i,url:'https://example.org/old/'+i});
  await a.connect();
  const stale=await a.action('preview');
  await a.client.setPaused(true);
  await a.client.setPaused(false);
  await assert.rejects(a.action('activate',stale.token),/预览已失效/);
  await a.enable();
  a.local.bar.children.splice(1);
  assert.ok((await a.client.sync()).nativeReview);
  const old=await a.action('review');
  const writes=sim.writes();
  assert.ok((await a.client.setPaused(true)).paused);
  assert.ok((await a.client.setPaused(false)).nativeReview);
  const fresh=await a.action('review');
  assert.notEqual(fresh.token,old.token);
  await assert.rejects(a.action('approve',old.token),/预览已失效/);
  assert.ok((await a.client.sync({approved:old.token})).nativeReview);
  assert.equal(sim.writes(),writes);
  healthy(await a.action('approve',fresh.token));
  await a.client.setPaused(true);
  const before=activity(sim,a);
  const stopped=await a.action('stop');
  assert.ok(stopped.paused&&!stopped.native&&stopped.nativeBackup);
  await a.action('backup');
  assert.ok((await a.client.lock()).locked);
  assert.deepEqual(activity(sim,a),before);
});

test('明确确认后才允许舍弃暂停中的待传记录，过期确认不能误清，原生与 Drive 内容不变',async t=>{
  const sim=await fixture(t),a=await sim.device('a',100);
  a.local.add(first);
  await a.connect();await a.enable();
  await assert.rejects(a.client.forgetLocal(true),/暂停/);
  const stale=await a.client.setPaused(true);
  const snapshot=structuredClone(sim.drive.files);
  const before=activity(sim,a);
  const edited=await a.change({parentId:'root',title:'留在本机'});
  await assert.rejects(a.client.forgetLocal(true,stale.clearToken),/配置已变化/);
  await assert.rejects(a.client.forgetLocal(),/待上传|未上传/);
  await assert.rejects(a.client.forgetLocal('true',edited.clearToken),/未上传/);
  assert.equal((await a.client.getState()).pending,1);
  const cleared=await a.client.forgetLocal(true,edited.clearToken);
  assert.ok(cleared.setup&&!cleared.locked&&!cleared.paused);
  assert.deepEqual(Object.keys(sim.devices.get('a')),['tag']);
  assert.deepEqual(sim.drive.files,snapshot);
  assert.deepEqual(plain(a.local.bar.children),[first]);
  assert.deepEqual(activity(sim,a),before);
  await a.connect();
  const now=await a.client.setPaused(true);
  await assert.rejects(a.client.forgetLocal(true,edited.clearToken),/配置已变化/);
  assert.equal((await a.client.getState()).clearToken,now.clearToken);
});

test('暂停与后台任务按同一把锁串行，暂停后排队的同步不会请求网络或原生接口',async t=>{
  const sim=await fixture(t),a=await sim.device('a',100);
  a.local.add(first);
  await a.connect();await a.enable();
  const started=Promise.withResolvers(),finish=Promise.withResolvers();
  sim.limited=async()=>{
    started.resolve();
    await finish.promise;
    return new Response(null,{status:429});
  };
  const active=a.client.sync();
  await started.promise;
  const pause=a.client.setPaused(true);
  const queued=a.client.sync();
  finish.resolve();
  await active;
  const after=activity(sim,a);
  assert.ok((await pause).paused);
  assert.ok((await queued).paused);
  assert.deepEqual(activity(sim,a),after);
  assert.equal(sim.devices.get('a').paused,true);
});

test('撤回本机同意后各入口只读停用标记，重开仍停用，重新同意只到暂停',async t=>{
  const sim=await fixture(t),a=await sim.device('a',100);
  a.local.add(first);
  await a.connect();await a.enable();
  sim.offline=true;
  a.local.add(second);
  const pending=await a.client.sync();
  assert.ok(pending.pending>0&&pending.nativeBackup);
  const state=sim.devices.get('a'),before=activity(sim,a);
  sim.offline=false;
  const stopped=await a.client.withdrawConsent();
  assert.ok(stopped.withdrawn&&stopped.clearToken&&stopped.setup);
  assert.deepEqual(stopped.tree,[]);
  assert.equal(state,sim.devices.get('a'));
  // 任何读取密钥所在记录的尝试都将触发检查。只读停用标记无需接触加密库。
  const original=sim.devices.get.bind(sim.devices);
  let reads=0;
  sim.devices.get=key=>{reads++;return original(key);};
  const other=await sim.device('a',300);
  for(const options of [{},{background:true},{event:true,background:true}]) {
    assert.deepEqual(await other.client.sync(options),stopped);
  }
  const {client}=other;
  assert.deepEqual(await client.getState(),stopped);
  for(const run of [()=>client.setup(),()=>client.setup({demo:true}),()=>client.reauthorize(),
    ()=>client.lock(),()=>client.preview({}),()=>client.add({}),()=>client.setPaused(false),
    ()=>client.backup(),()=>client.exportBackup({}),()=>client.forgetLocal(true,pending.clearToken)])
    await assert.rejects(run(),/撤回/);
  for(const name of ['test','preview','activate','stop','review','approve','backup'])
    await assert.rejects(other.action(name),/撤回/);
  assert.equal(reads,0);
  assert.equal(other.local.reads,0);
  assert.deepEqual(activity(sim,a),before);
  await a.select();
  const renewed=await a.client.renewConsent(stopped.clearToken);
  assert.ok(renewed.paused&&renewed.native&&renewed.nativeBackup);
  assert.deepEqual(renewed.tree,pending.tree);
  assert.equal(renewed.pending,pending.pending);
  await a.client.sync();
  assert.deepEqual(activity(sim,a),before);
  assert.equal(healthy(await a.client.setPaused(false)).pending,0);
});

test('撤回中止 Drive 在途请求，排队的同步不能继续上传或重新写入状态',async t=>{
  const sim=await fixture(t),a=await sim.device('a',100);
  a.local.add(first);
  await a.connect();
  const started=Promise.withResolvers(),state=sim.devices.get('a');
  sim.limited=async(_target,{signal})=>{
    started.resolve(signal);
    return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
  };
  const running=a.client.sync(),signal=await started.promise;
  const queued=a.client.sync({background:true});
  const before=activity(sim,a);
  const rejected=assert.rejects(running,/撤回/);
  const waiting=queued.catch(e=>e);
  await a.client.withdrawConsent();
  assert.ok(signal.aborted);
  await rejected;
  const result=await waiting;
  assert.ok(result.withdrawn||result.message?.includes('撤回'));
  assert.equal(state,sim.devices.get('a'));
  assert.deepEqual(activity(sim,a),before);
});

test('撤回使原生读取的迟到结果失效，重获同意前不再启动下一步',async t=>{
  const sim=await fixture(t),a=await sim.device('a',100);
  a.local.add(first);
  await a.connect();await a.enable();
  const started=Promise.withResolvers(),finish=Promise.withResolvers(),get=a.local.api.getTree;
  a.local.api.getTree=async()=>{
    const value=await get();
    started.resolve();
    await finish.promise;
    return value;
  };
  const running=a.client.sync();
  await started.promise;
  const state=sim.devices.get('a'),before=activity(sim,a);
  await a.client.withdrawConsent();
  finish.resolve();
  await assert.rejects(running,/撤回/);
  assert.equal(state,sim.devices.get('a'));
  assert.deepEqual(activity(sim,a),before);
});

test('正在解密的记录结束后不再解密下一条，停用时不导出备份',async t=>{
  const sim=await fixture(t),a=await sim.device('a',100);
  a.local.add(first);
  await a.connect();
  await a.client.setPaused(true);
  await a.change({parentId:'root',title:'离线记录'});
  assert.ok(Object.keys(sim.devices.get('a').data.files).length>1);
  const started=Promise.withResolvers(),finish=Promise.withResolvers();
  const decrypt=crypto.subtle.decrypt.bind(crypto.subtle);
  let calls=0;
  t.mock.method(crypto.subtle,'decrypt',async(...args)=>{
    calls++;
    const bytes=await decrypt(...args);
    started.resolve();
    await finish.promise;
    return bytes;
  });
  const active=a.client.backup();
  await started.promise;
  await a.client.withdrawConsent();
  finish.resolve();
  await assert.rejects(active,/撤回/);
  assert.ok((await a.client.getState()).withdrawn);
  assert.equal(calls,1);
});

test('撤回后清除需确认舍弃待传数据，旧确认失效，完成后继续停用且不动云端与原生',async t=>{
  const sim=await fixture(t),a=await sim.device('a',100);
  a.local.add(first);
  await a.connect();await a.enable();
  await a.client.setPaused(true);
  const edited=await a.change({parentId:'root',title:'待上传'});
  const {client}=a,before=activity(sim,a),files=structuredClone(sim.drive.files);
  const draft={revision:edited.revision,parentId:'root',title:'旧确认'};
  const preview=await client.preview(draft);
  const stale=await client.withdrawConsent();
  const renewed=await client.renewConsent(stale.clearToken);
  assert.equal(renewed.pending,edited.pending);
  await assert.rejects(client.add({...draft,token:preview.token}),/预览已失效/);
  const fresh=await client.preview(draft);
  assert.ok((await client.add({...draft,token:fresh.token})).pending>edited.pending);
  const current=await client.withdrawConsent();
  await assert.rejects(client.clearWithdrawn(stale.clearToken,true),/撤回/);
  await assert.rejects(client.renewConsent(stale.clearToken),/撤回/);
  await assert.rejects(client.clearWithdrawn(current.clearToken),/未上传/);
  await assert.rejects(client.clearWithdrawn(current.clearToken,'true'),/未上传/);
  assert.ok(sim.devices.get('a').data);
  const cleared=await client.clearWithdrawn(current.clearToken,true);
  assert.ok(cleared.withdrawn&&cleared.cleared);
  assert.deepEqual(Object.keys(sim.devices.get('a')),['tag']);
  assert.deepEqual(await client.getState(),cleared);
  assert.ok((await client.renewConsent(cleared.clearToken)).setup);
  assert.deepEqual(sim.drive.files,files);
  assert.deepEqual(plain(a.local.bar.children),[first]);
  assert.deepEqual(activity(sim,a),before);
});

test('撤回后重新同意也不能继续之前的建库确认',async t=>{
  const sim=await fixture(t),a=await sim.device('a',100);
  a.local.add(first);
  const preview=await a.client.setup(),before=activity(sim,a);
  const stopped=await a.client.withdrawConsent();
  assert.ok((await a.client.renewConsent(stopped.clearToken)).setup);
  await assert.rejects(preview.complete(),/撤回/);
  assert.deepEqual(activity(sim,a),before);
  assert.equal(sim.writes(),0);
});

test('断开后撤回再同意仍需手工连接，原有清缓存入口继续可用',async t=>{
  const sim=await fixture(t),a=await sim.device('a',100);
  a.local.add(first);
  await a.connect();
  await a.client.lock();
  const before=activity(sim,a),stopped=await a.client.withdrawConsent();
  const renewed=await a.client.renewConsent(stopped.clearToken);
  assert.ok(renewed.locked&&renewed.setup&&!renewed.paused);
  assert.ok(!(await a.client.forgetLocal(false,renewed.clearToken)).locked);
  assert.deepEqual(activity(sim,a),before);
});
