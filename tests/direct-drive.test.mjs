import test from 'node:test';
import assert from 'node:assert/strict';
import {fakeDrive} from './direct-drive-fake.mjs';
import {createAppDrive} from '../direct/drive.mjs';
import {digest,importKey,materialize,plan} from '../shared/public/engine.mjs';
import {empty,initialFiles,stageLocal} from '../shared/public/store.mjs';
import {prepareFirst,syncDrive} from '../google/compact.mjs';

const sample=[{title:'待整理',children:[
  {title:'同址甲',url:'https://example.org/'},{title:'同址乙',url:'https://example.org/'}]}];
const random=()=>crypto.getRandomValues(new Uint8Array(32));
const zero={revision:0,id:'',hash:''};
const revision=entry=>Number(entry.meta.appProperties.bbRevision);
const revisions=drive=>[...drive.files.values()].map(revision).sort((a,b)=>a-b);
const writes=drive=>drive.calls.filter(({method})=>method!=='GET').length;
const open=async drive=>{
  const remote=createAppDrive(drive);
  const vault=await remote.open();
  return {remote,vault};
};
async function start() {
  const drive=fakeDrive();
  const {remote}=await open(drive);
  const vault=await remote.create(random());
  const key=await importKey(vault.key);
  const data=await syncDrive({...empty(),files:await initialFiles(key,sample)},key,remote,{joining:true});
  async function edit(previous,title) {
    const model=await materialize(key,previous.files);
    const input={revision:model.revision,parentId:'root',title};
    const {token}=await plan(model,input);
    return stageLocal(previous,key,{...input,token});
  }
  async function advance(previous) {
    const pending=await edit(previous,'目录'+previous.head.revision);
    return syncDrive(pending,key,remote);
  }
  return {drive,remote,vault,key,data,edit,advance};
}

test('只读预览、建库和重连，拒绝无预览写入、重复建库及测试库串用',async()=>{
  const drive=fakeDrive(),remote=createAppDrive(drive),raw=random();
  await assert.rejects(remote.catalogue(),/先连接/);
  await assert.rejects(remote.snapshot(1),/先连接/);
  await assert.rejects(remote.commit(zero,'x'),/先连接/);
  await assert.rejects(remote.create(raw),/先确认/);
  assert.equal(await remote.open(),null);
  await assert.rejects(remote.create(raw.slice(1)));
  assert.equal(await remote.open(),null);
  assert.equal(writes(drive),0);
  const vault=await remote.create(raw);
  assert.deepEqual(vault.key,raw);
  assert.ok(drive.files.has(vault.id));
  assert.deepEqual(await remote.catalogue(),{items:[],snapshot:zero});
  assert.deepEqual((await open(drive)).vault,vault);
  await assert.rejects(remote.create(random()));
  await assert.rejects(createAppDrive({...drive,sandbox:true}).open());
  assert.equal(writes(drive),1);
});

test('两个浏览器经完整快照协议接入，保留同址书签，空闲时不写入',async()=>{
  const {drive,data,remote,key,vault,advance}=await start();
  drive.pageSize=1;
  const b=await open(drive);
  assert.deepEqual(b.vault,vault);
  const second=await syncDrive(empty(),await importKey(b.vault.key),b.remote,{joining:true});
  assert.deepEqual(second.files,data.files);
  assert.equal((await materialize(key,second.files)).tree[0].children.length,2);
  const updated=await advance(data);
  const received=await syncDrive(second,key,b.remote);
  assert.deepEqual(updated.files,received.files);
  assert.equal(updated.head.revision,2);
  const before=writes(drive);
  for(let i=0;i<3;i++)await syncDrive(updated,key,remote);
  assert.deepEqual(await remote.commit(updated.head,await remote.snapshot(2)),updated.head);
  assert.equal(writes(drive),before);
});

test('同一基线的并发写只允许一个预分配 ID 成功，409 失败者重拉后重放本机新增',async()=>{
  const {drive,data,remote,key,edit}=await start();
  const b=(await open(drive)).remote;
  const aData=await edit(data,'设备一'),bData=await edit(await syncDrive(empty(),key,b,{joining:true}),'设备二');
  const {promise,resolve}=Promise.withResolvers();
  let arrived=0;
  drive.beforeCreate=async()=>{if(++arrived===2)resolve();await promise;};
  const results=await Promise.allSettled([syncDrive(aData,key,remote),syncDrive(bData,key,b)]);
  assert.equal(arrived,2);
  const failure=results.findIndex(r=>r.status==='rejected');
  assert.equal(results[failure].reason.code,'changed');
  assert.deepEqual(revisions(drive),[0,1,2]);
  const recovered=await syncDrive(failure?bData:aData,key,(await open(drive)).remote);
  assert.equal(recovered.head.revision,3);
  const tree=(await materialize(key,recovered.files)).tree;
  assert.deepEqual(new Set(tree.slice(1).map(n=>n.title)),new Set(['设备一','设备二']));
});

test('首端并发建库保留冲突现场，没有设备可自动选库或清理',async()=>{
  const drive=fakeDrive();
  const a=(await open(drive)).remote,b=(await open(drive)).remote;
  let n=0;
  const {promise,resolve}=Promise.withResolvers();
  drive.afterCreate=async()=>{if(++n===2)resolve();await promise;};
  const result=await Promise.allSettled([a.create(random()),b.create(random())]);
  assert.ok(result.every(r=>r.status==='rejected'));
  await assert.rejects(open(drive),/多个/);
  assert.equal(drive.files.size,2);
  assert.equal(writes(drive),2);
});

test('提交后响应丢失且列表落后，重连沿预分配 ID 找到快照，凭回执不重复写入',async()=>{
  const {drive,data,remote,key,edit}=await start();
  drive.afterCreate=()=>{throw Error('断线');};
  let persisted;
  await assert.rejects(syncDrive(await edit(data,'待确认'),key,remote,
    {persist:async d=>{persisted=structuredClone(d);}}),/断线/);
  drive.visible=entry=>revision(entry)===0;
  const current=(await open(drive)).remote;
  assert.deepEqual((await current.catalogue()).snapshot.revision,2);
  const recovered=await syncDrive(persisted,key,current);
  assert.equal(recovered.head.revision,2);
  assert.equal((await materialize(key,recovered.files)).tree.length,2);
  assert.equal(writes(drive),3);
});

test('账号切换、旧基线、错误密钥、其他库和旧协议内容均不可发起提交',async()=>{
  const {drive,data,key,remote}=await start();
  const next=await prepareFirst(key,await initialFiles(key,sample),false);
  const wrong=await importKey(random());
  await assert.rejects(remote.commit(zero,next));
  await assert.rejects(remote.commit(data.head,next));
  await assert.rejects(remote.commit(data.head,'{'));
  await assert.rejects(remote.commit(data.head,next,['old']));
  await assert.rejects(remote.commit(data.head,await prepareFirst(wrong,await initialFiles(wrong,sample),false)));
  const other=(await start()).drive;
  let active=drive;
  const pinned=createAppDrive({request:(...args)=>active.request(...args)});
  await pinned.open();
  active=other;
  await assert.rejects(pinned.open(),/身份/);
  await assert.rejects(pinned.commit(data.head,next),/身份/);
  assert.equal(writes(drive),2);
  assert.equal(writes(other),2);
});

test('索引残缺、文件归属或路径异常、快照内容损坏时停止，不覆盖现有文件',async()=>{
  const {drive,remote,vault,data}=await start();
  const item=drive.files.get(data.head.id);
  drive.incomplete=true;
  await assert.rejects(remote.catalogue());
  drive.incomplete=false;
  drive.visible=e=>e.meta.id!==vault.id;
  await assert.rejects(open(drive));
  drive.visible=()=>true;
  for(const mutation of [{spaces:['drive']},{mimeType:'text/html'},{ownedByMe:false},{id:'../wrong'},{trashed:true}]) {
    const prior=item.meta;
    item.meta={...prior,...mutation};
    await assert.rejects(remote.catalogue());
    item.meta=prior;
  }
  item.text='x'+item.text.slice(1);
  await assert.rejects(remote.snapshot(1));
  const root=drive.files.get(vault.id);
  root.text='{}';
  root.meta.sha256Checksum=await digest(root.text);
  root.meta.size='2';
  await assert.rejects(open(drive));
  assert.equal(writes(drive),2);
});

test('只轮换通过回读验证的旧快照，保留密钥、当前版及七份历史，跳过同目录其他文件',async()=>{
  const {drive,vault,data,key,remote,advance}=await start();
  const foreign={meta:{id:'unrelated_file',name:'other.json'},text:'{}'};
  drive.files.set(foreign.meta.id,foreign);
  let state=data;
  for(let i=1;i<11;i++)state=await advance(state);
  assert.equal(drive.files.get(foreign.meta.id),foreign);
  drive.files.delete(foreign.meta.id);
  assert.deepEqual(revisions(drive),[0,4,5,6,7,8,9,10,11]);
  assert.equal((await open(drive)).vault.id,vault.id);
  assert.deepEqual((await syncDrive(empty(),key,remote,{joining:true})).files,state.files);
  assert.equal(drive.calls.filter(c=>c.method==='DELETE').length,3);
  await assert.rejects(remote.snapshot(3));
});

test('待轮换文件损坏或清理中断时仍保留新提交，恢复后再核实清理',async()=>{
  const {drive,data,advance}=await start();
  const item=drive.files.get(data.head.id),text=item.text;
  let state=data;
  for(let i=1;i<8;i++)state=await advance(state);
  item.text='?'+text.slice(1);
  state=await advance(state);
  assert.equal(state.head.revision,9);
  assert.equal(drive.files.size,10);
  assert.ok(!drive.calls.some(c=>c.method==='DELETE'));
  item.text=text;
  drive.beforeDelete=()=>{throw Error('断网');};
  state=await advance(state);
  assert.equal(state.head.revision,10);
  assert.equal(drive.files.size,11);
  drive.beforeDelete=null;
  state=await advance(state);
  assert.equal(state.head.revision,11);
  assert.deepEqual(revisions(drive),[0,4,5,6,7,8,9,10,11]);
});

test('保留范围内列表缺页时按 ID 补查，真实断链时停止提交',async()=>{
  const {drive,remote,data,advance}=await start();
  const second=await advance(data),third=await advance(second);
  drive.visible=item=>item.meta.id!==second.head.id;
  const peer=(await open(drive)).remote;
  assert.deepEqual((await peer.catalogue()).snapshot,third.head);
  assert.equal(await digest(await peer.snapshot(2)),second.head.hash);
  drive.files.delete(second.head.id);
  const before=writes(drive);
  await assert.rejects(remote.catalogue());
  await assert.rejects(advance(third));
  assert.equal(writes(drive),before);
});

test('建库应答丢失后先重读同一份元数据，不会重新创建密钥或用其他端的库',async()=>{
  const drive=fakeDrive(),secret=random();
  const {remote}=await open(drive);
  const alternate=(await open(drive)).remote;
  drive.afterCreate=()=>{throw Error('断线');};
  await assert.rejects(remote.create(secret),/断线/);
  await assert.rejects(remote.create(random()));
  await assert.rejects(alternate.create(random()));
  const recovered=await remote.open();
  assert.deepEqual(recovered.key,secret);
  assert.deepEqual((await remote.catalogue()).snapshot,zero);
  assert.equal(writes(drive),1);
});

test('预分配 ID 必须来自应用私有空间，分页异常不当作空库',async()=>{
  const drive=fakeDrive();
  const badIds=createAppDrive({request:(url,options)=>url.includes('/generateIds')?
    Response.json({space:'drive',ids:['generated_123','generated_456']}):drive.request(url,options)});
  assert.equal(await badIds.open(),null);
  await assert.rejects(badIds.create(random()));
  const repeating=createAppDrive({request:async()=>Response.json({files:[],nextPageToken:'same_page'})});
  await assert.rejects(repeating.open());
  await assert.rejects(repeating.create(random()));
  assert.equal(writes(drive),0);
});

test('首次上传前须先持久化 ID，未发出请求时重新打开仍只使用已分配的 ID',async()=>{
  const drive=fakeDrive(),{remote}=await open(drive);
  let reservation;
  await assert.rejects(remote.create(random(),async ids=>{
    reservation=ids;
    throw Error('本机保存中断');
  }),/保存中断/);
  assert.equal(writes(drive),0);
  assert.deepEqual(Object.keys(reservation).sort(),['id','next']);
  const retry=createAppDrive(drive);
  assert.equal(await retry.open(reservation),null);
  const {id}=await retry.create(random());
  assert.equal(id,reservation.id);
  assert.equal(drive.files.get(id).meta.appProperties.bbNext,reservation.next);
  assert.equal(drive.calls.filter(c=>c.id==='generateIds').length,1);
  await assert.rejects(createAppDrive(drive).open({...reservation,next:'different_id'}),/身份/);
  await assert.rejects(createAppDrive(drive).open({...reservation,id:'../bad'}));
  assert.equal(writes(drive),1);
});

test('创建回执丢失且列表延迟，重启后用原 ID 查证，GET 同样延迟也不能生成第二库',async()=>{
  const drive=fakeDrive(),{remote}=await open(drive);
  const raw=random();
  let saved;
  drive.afterCreate=()=>{throw Error('丢失回执');};
  await assert.rejects(remote.create(raw,async ids=>{saved=ids;}),/丢失回执/);
  drive.afterCreate=null;
  drive.visible=()=>false;
  const lagging=createAppDrive({request:(url,options)=>new URL(url).pathname.endsWith('/'+saved.id)?
    new Response(null,{status:404}):drive.request(url,options)});
  assert.equal(await lagging.open(saved),null);
  await assert.rejects(lagging.create(random()),e=>e.code==='changed');
  assert.equal(drive.files.size,1);
  const retry=createAppDrive(drive);
  assert.deepEqual(await retry.open(saved),{id:saved.id,key:raw});
  assert.deepEqual((await retry.catalogue()).snapshot,zero);
  assert.equal(drive.calls.filter(c=>c.id==='generateIds').length,1);
});

test('Drive 未提供 SHA-256 字段仍校验上传摘要和媒体，拒绝两者冲突及内容损坏',async()=>{
  const drive=fakeDrive(),{remote}=await open(drive);
  drive.afterCreate=meta=>{delete meta.sha256Checksum;};
  const vault=await remote.create(random()),key=await importKey(vault.key);
  const files=await initialFiles(key,sample);
  const state=await syncDrive({...empty(),files},key,remote,{joining:true});
  const loaded=(await open(drive)).remote;
  assert.equal(await digest(await loaded.snapshot(1)),state.head.hash);
  const file=drive.files.get(state.head.id);
  file.meta.sha256Checksum='0'.repeat(64);
  await assert.rejects(loaded.catalogue(),/校验/);
  delete file.meta.sha256Checksum;
  file.text='x'+file.text.slice(1);
  await assert.rejects(loaded.snapshot(1),/校验/);
  delete file.meta.appProperties.bbHash;
  await assert.rejects(loaded.catalogue(),/校验/);
});
