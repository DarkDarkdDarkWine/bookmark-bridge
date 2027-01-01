import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readdir,stat,readFile,writeFile,chmod} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {migrate} from '../google/migrate.mjs';
import {sameLibrary,snapshotText} from '../google/compact.mjs';
import {digest,importKey,materialize,pack,plan,seed} from '../shared/public/engine.mjs';
import {readBackup,stageLocal} from '../shared/public/store.mjs';

const sample=[{title:'保留两项',children:['甲','乙'].map(title=>({title,url:'https://example.org/a'}))},
  {title:'待恢复',url:'https://example.org/b'}];
const zero={revision:0,id:'',hash:''};
const order=items=>[...items].sort((a,b)=>a.name.localeCompare(b.name));

async function edit(key,files,input) {
  const m=await materialize(key,files);
  const request={...input,revision:m.revision};
  const {token}=await plan(m,request);
  return (await stageLocal({files},key,{...request,token})).files;
}

// 只创建独立的临时备份和内存记录。模拟旧协议外层封装的校验值与每批八条的累计回执。
async function fixture(t,n=3) {
  const dir=await mkdtemp(join(tmpdir(),'bb-migrate-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const key=await importKey(crypto.getRandomValues(new Uint8Array(32)));
  let files=await pack(key,await seed(sample));
  files=await edit(key,files,{action:'trash',id:'s.1'});
  for(let i=2;i<n;i++)files=await edit(key,files,{action:'edit',id:'s.0',title:'改名'+i});
  const items=await Promise.all(Object.entries(files).map(async([name,text],i)=>({
    name,id:'legacy_record_'+i,size:Buffer.byteLength(text),etag:'1-'+await digest(JSON.stringify({text}))
  })));
  const db={items,head:zero,text:null,commits:0,reads:0,batches:[],retired:0};
  async function publish(text,revision) {
    db.text=text;
    db.head={revision,id:'snapshot_slot_'+revision,hash:await digest(text)};
  }
  const remote={
    catalogue:async()=>structuredClone({snapshot:db.head,items:db.head?.revision?[]:db.items}),
    get:async id=>{
      db.reads++;
      return files[items.find(i=>i.id===id).name];
    },
    commit:async(base,text,legacy)=>{
      assert.deepEqual(base,zero);
      assert.deepEqual(db.head,zero);
      assert.deepEqual(order(legacy),order(items));
      db.commits++;
      await publish(text,1);
      return {...db.head};
    },
    snapshot:async revision=>{
      assert.equal(revision,db.head.revision);
      return db.text;
    },
    retire:async(revision,legacy)=>{
      assert.equal(revision,db.head.revision);
      assert.deepEqual(order(legacy),order(items));
      db.retired=Math.min(items.length,db.retired+8);
      db.batches.push(db.retired);
      return db.retired;
    }
  };
  const run=(action,opts={})=>migrate(action,{dir,key,remote,...opts});
  const path=name=>join(dir,name);
  const read=name=>readFile(path(name),'utf8');
  return {run,dir,key,files,db,remote,read,path,publish};
}

test('旧版只读预览写入独立加密备份，升级后按原预览提交，重复验证不清理旧文件',async t=>{
  const {run,dir,key,files,db,path,read}=await fixture(t);
  db.head=null;
  const report=await run('preview');
  const original=await read('main-before.bbcloud'),prepared=await read('main-snapshot.bbcloud');
  assert.deepEqual(report,{action:'preview',library:'main',records:3,books:2,folders:1,trash:1,
    conflicts:0,issues:0,beforeBytes:Buffer.byteLength(original),snapshotBytes:Buffer.byteLength(prepared)});
  const names=['main-before.bbcloud','main-catalogue.json','main-snapshot.bbcloud'];
  assert.deepEqual((await readdir(dir)).sort(),names);
  for(const name of names) {
    assert.equal((await stat(path(name))).mode&0o077,0);
    assert.doesNotMatch(await read(name),/example\.org|待恢复|保留两项/);
  }
  assert.deepEqual(await readBackup(key,original),files);
  const packed=await readBackup(key,prepared);
  assert.equal(Object.keys(packed).length,1);
  const trial=await materialize(key,packed);
  assert(sameLibrary(await materialize(key,files),trial));
  assert.equal(trial.meta.sandbox,false);
  await assert.rejects(run('commit'),/升级/);
  await assert.rejects(run('preview'),{code:'EEXIST'});
  assert.equal(await read('main-before.bbcloud'),original);
  assert.equal(await read('main-snapshot.bbcloud'),prepared);
  db.head=zero;
  db.items.reverse();
  for(const action of ['verify','retire'])await assert.rejects(run(action),/先提交/);
  assert.equal(db.commits,0);
  const committed=await run('commit');
  assert.equal(committed.revision,1);
  assert.equal(committed.exact,true);
  assert.equal(db.text,prepared);
  for(const action of ['commit','verify','verify']) {
    const result=await run(action);
    assert.equal(result.exact,true);
    assert.equal(result.current.trash,1);
  }
  await assert.rejects(run('preview'),/旧库/);
  assert.equal(db.commits,1);
  assert.equal(db.retired,0);
});

test('预览中途断线、目录变化、大小或校验值不符均不生成迁移计划',async t=>{
  const {run,remote,dir,db,files}=await fixture(t);
  const corrupt=change=>({...remote,catalogue:async()=>{
    const cat=await remote.catalogue();
    await change(cat);
    return cat;
  }});
  let lists=0,gets=0;
  const interrupted={...remote,get:async id=>{
    if(++gets===2)throw Error('断线');
    return remote.get(id);
  }};
  for(const fake of [interrupted,corrupt(cat=>{if(++lists===2)cat.items[0].id='changed';}),
    corrupt(cat=>{cat.items[0].size++;}),
    corrupt(async cat=>{cat.items[0].etag='1-'+await digest(files[cat.items[0].name]);})]) {
    await assert.rejects(run('preview',{remote:fake}),/断线|不一致/);
    assert.deepEqual(await readdir(dir),[]);
  }
  assert.equal(db.commits,0);
  assert.equal((await run('preview')).records,3);
});

test('目录权限、分区和密钥隔离，提交前旧目录若变化则停止',async t=>{
  const {run,dir,db,read}=await fixture(t);
  await chmod(dir,0o755);
  await assert.rejects(run('preview'),/本人/);
  assert.equal(db.reads,0);
  await chmod(dir,0o700);
  const preview=await run('preview',{sandbox:true});
  assert.equal(preview.library,'test');
  assert.equal(JSON.parse(await read('test-catalogue.json')).sandbox,true);
  await assert.rejects(run('commit'),{code:'ENOENT'});
  await assert.rejects(run('commit',{sandbox:true,key:await importKey(new Uint8Array(32))}),/密钥/);
  db.items[0].etag=db.items[0].etag.replace(/^1-/,'2-');
  await assert.rejects(run('commit',{sandbox:true}),/不一致/);
  assert.equal(db.commits,0);
  assert.equal(db.retired,0);
});

test('提交响应或写后回读中断时从已有快照继续，禁止重复写入',async t=>{
  for(const at of ['commit','snapshot']) {
    const {run,db,remote}=await fixture(t);
    await run('preview');
    const broken={...remote,[at]:async(...args)=>{await remote[at](...args);throw Error('连接中断');}};
    await assert.rejects(run('commit',{remote:broken}),/连接中断/);
    assert.equal(db.commits,1);
    assert.equal((await run('commit')).exact,true);
    assert.equal(db.commits,1);
    assert.equal(db.retired,0);
  }
});

test('任何备份损坏均中止提交和归档，即使本地清单也被改写仍核对密文',async t=>{
  const {run,db,read,path}=await fixture(t);
  await run('preview');
  const plan=await read('main-catalogue.json');
  for(const action of ['commit','retire']) {
    if(action==='retire')await run('commit');
    for(const [file,field] of [['main-before.bbcloud','original'],['main-snapshot.bbcloud','prepared']]) {
      const saved=await read(file),damaged=saved.slice(0,-12);
      await writeFile(path(file),damaged);
      await assert.rejects(run(action),/不一致/);
      await writeFile(path('main-catalogue.json'),JSON.stringify({...JSON.parse(plan),[field]:await digest(damaged)}));
      await assert.rejects(run(action));
      await writeFile(path(file),saved);
      await writeFile(path('main-catalogue.json'),plan);
    }
    assert.equal(db.commits,action==='commit'?0:1);
    assert.equal(db.retired,0);
  }
});

test('归档按累计进度分批，第二批完成后断线，重试仅处理余项，再执行也安全',async t=>{
  const {run,db,remote,read}=await fixture(t,18);
  await run('preview');
  const original=await read('main-before.bbcloud');
  await run('commit');
  const broken={...remote,retire:async(...args)=>{
    const count=await remote.retire(...args);
    if(count===16)throw Error('回执丢失');
    return count;
  }};
  await assert.rejects(run('retire',{remote:broken}),/回执丢失/);
  assert.deepEqual(db.batches,[8,16]);
  assert.equal((await run('verify')).exact,true);
  assert.deepEqual(db.batches,[8,16]);
  const result=await run('retire');
  assert.equal(result.retired,18);
  assert.equal(result.revision,1);
  assert.deepEqual(db.batches,[8,16,18]);
  assert.equal((await run('retire')).retired,18);
  assert.equal(db.retired,18);
  assert.equal(db.commits,1);
  assert.equal(await read('main-before.bbcloud'),original);
});

test('归档回执不前进、回退或越界时立即中止，不在后台循环请求',async t=>{
  const {run,db,remote}=await fixture(t);
  await run('preview');
  await run('commit');
  for(const responses of [[0],[4],[1,1],[2,1]]) {
    let calls=0;
    const fake={...remote,retire:async()=>responses[calls++]};
    await assert.rejects(run('retire',{remote:fake}),/不一致/);
    assert.equal(calls,responses.length);
  }
  assert.deepEqual(db.batches,[]);
});

test('云端回读损坏、首版被替换或后续版本脱离迁移链均禁止归档',async t=>{
  const {run,db,key,publish}=await fixture(t);
  await run('preview');
  await run('commit');
  const files=await readBackup(key,db.text);
  const {meta}=await materialize(key,files);
  db.text+=' ';
  await assert.rejects(run('retire'));
  await publish(await snapshotText(key,files,meta),1);
  await assert.rejects(run('retire'),/不一致/);
  for(const diff of [{epoch:crypto.randomUUID()},{origin:'0'.repeat(64)},{seedId:'different_seed'}]) {
    await publish(await snapshotText(key,files,{...meta,revision:2,...diff}),2);
    await assert.rejects(run('verify'),/不一致/);
    await assert.rejects(run('retire'),/不一致/);
  }
  assert.equal(db.retired,0);
});

test('迁移后已正常同步到第二版，报告区分迁移快照与现状，归档不回退新书签',async t=>{
  const {run,db,key,publish}=await fixture(t);
  await run('preview');
  await run('commit');
  const files=await readBackup(key,db.text);
  const {meta}=await materialize(key,files);
  const changed=await edit(key,files,{parentId:'root',title:'迁移后新增',url:'https://example.org/c'});
  const text=await snapshotText(key,changed,{...meta,revision:2});
  await publish(text,2);
  const verified=await run('verify');
  assert.equal(verified.exact,false);
  assert.equal(verified.revision,2);
  assert.equal(verified.books,2);
  assert.equal(verified.current.books,3);
  assert.equal(verified.current.trash,1);
  await assert.rejects(run('commit'),/不一致/);
  assert.equal(db.retired,0);
  assert.equal((await run('retire')).retired,3);
  assert.equal(db.commits,1);
  assert.equal(db.text,text);
});
