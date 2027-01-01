import test from 'node:test';
import assert from 'node:assert/strict';
import {digest,importKey,materialize,plan,seedName} from '../shared/public/engine.mjs';
import {empty,initialFiles,stageLocal,backupText} from '../shared/public/store.mjs';
import {downloadSnapshot,firstCommit,prepareFirst,sameLibrary,snapshotText,syncDrive} from '../google/compact.mjs';

const keys=Object.keys;
const book=(title,path)=>({title,url:'https://example.org/'+path});
const sample=[{title:'待整理',children:[book('同址甲','a'),book('同址乙','a')]},book('保留','b')];
const zero={revision:0,id:'',hash:''};
const pending=data=>keys(data.files).filter(name=>!data.confirmed[name]);

// 仅模拟 Drive 的条件提交、回读和旧文件协议。响应丢失和两个设备的先后次序由测试控制。
function memoryDrive() {
  const old=new Map(),items=[];
  let head=zero,text='',writes=0,reads=0;
  const remote={
    catalogue:async()=>structuredClone({items:head?.revision?[]:items,snapshot:head}),
    list:async()=>structuredClone(items),
    put:async(name,body)=>{
      const id='old_slot_'+items.length;
      assert(!items.some(f=>f.name===name));
      items.push({id,name,etag:'1-'+await digest(body),size:body.length});
      old.set(id,body);
    },
    get:async id=>old.get(id),
    snapshot:async revision=>{
      reads++;
      assert.equal(revision,head.revision);
      return text;
    },
    commit:async(base,body,legacy=[])=>{
      const hash=await digest(body);
      if(base.revision!==head.revision||base.id!==head.id||base.hash!==head.hash)
        throw Object.assign(Error('CAS'),{code:'changed'});
      assert.deepEqual(legacy,head.revision?[]:items);
      assert.doesNotMatch(body,/example\.org|待整理|保留/);
      const revision=base.revision+1;
      head={revision,id:'snapshot_slot_'+revision%2,hash};
      text=body;
      writes++;
      return {...head};
    }
  };
  return {remote,stats:()=>({writes,reads}),setHead:h=>{head=h;}};
}

async function fixture() {
  const drive=memoryDrive();
  const key=await importKey(crypto.getRandomValues(new Uint8Array(32)));
  const initial={...empty(),files:await initialFiles(key,sample)};
  const model=data=>materialize(key,data.files);
  async function edit(data,input) {
    const m=await model(data);
    const draft={...input,revision:m.revision};
    const {token}=await plan(m,draft);
    return stageLocal(data,key,{...draft,token});
  }
  const sync=(data,options={},remote=drive.remote)=>syncDrive(data,key,remote,options);
  const join=()=>sync(empty(),{joining:true});
  const start=()=>sync(initial,{joining:true});
  return {...drive,key,initial,model,edit,sync,start,join};
}
function confirmed(data,revision) {
  assert.equal(data.head.revision,revision);
  assert.equal(keys(data.files).length,1);
  assert(!data.files[seedName]);
  assert.deepEqual(data.confirmed,{[keys(data.files)[0]]:data.head.hash});
  assert.equal(data.intent,undefined);
  assert.equal(data.ack,undefined);
  assert.deepEqual(pending(data),[]);
}

test('首次建库回读，空闲同步不下载也不写入，交替提交只保留一个基线及每设备一个回执',async()=>{
  const {start,join,edit,sync,model,stats}=await fixture();
  let a=await start(),b=await join();
  confirmed(a,1);
  assert.deepEqual(a.files,b.files);
  assert.notEqual(a.device,b.device);
  await assert.rejects(start(),/已有/);
  const idle=stats();
  for(let i=0;i<4;i++)a=await sync(a);
  assert.deepEqual(stats(),idle);
  for(let i=0;i<12;i++) {
    const from=await sync(i%2?b:a);
    const next=await sync(await edit(from,{action:'edit',id:'s.1',title:'改名'+i}));
    confirmed(next,i+2);
    if(i%2)b=next;else a=next;
  }
  a=await sync(a);
  const m=await model(a);
  assert.equal(m.tree[1].title,'改名11');
  assert.deepEqual(a.files,b.files);
  assert.equal(keys(m.meta.writers).length,2);
  assert.deepEqual(m.meta.legacy,[]);
  assert.equal(stats().writes,13);
});

test('写入已成功但应答丢失，重启后只补发后续离线变更，另一端的新增不丢失',async()=>{
  const {start,join,edit,sync,model,stats,remote}=await fixture();
  const a=await edit(await start(),{parentId:'root',title:'离线目录'});
  const folder=(await model(a)).tree.at(-1).id;
  let durable;
  const drop={...remote,commit:async(...args)=>{
    assert.deepEqual(durable.intent.names,pending(durable));
    await remote.commit(...args);
    throw Error('断线');
  }};
  await assert.rejects(sync(a,{persist:async d=>{durable=structuredClone(d);}},drop),/断线/);
  const b=await sync(await edit(await join(),{parentId:'root',...book('远端新增','remote')}));
  const offline=await edit(durable,{parentId:folder,...book('离线子项','offline')});
  const child=(await model(offline)).tree.find(n=>n.id===folder).children[0].id;
  const more=await edit(offline,{action:'edit',id:child,title:'离线改名'});
  assert.equal(pending(more).length,3);
  let committed;
  const recovered=await sync(more,{persist:async d=>{
    if(d.intent)committed=structuredClone(d.intent);
  }});
  assert.equal(committed.names.length,2);
  assert.deepEqual(committed.prior,durable.intent.names);
  confirmed(recovered,4);
  const m=await model(recovered);
  assert.deepEqual(m.tree.map(n=>n.title),['待整理','保留','离线目录','远端新增']);
  assert.deepEqual(m.tree[2].children,[{id:child,...book('离线改名','offline')}]);
  assert.equal(m.disputes.length,0);
  assert.deepEqual((await sync(b)).files,recovered.files);
  assert.equal(stats().writes,4);
});

test('写前本地保存失败不提交，写后回读失败再次同步仅确认已有回执',async()=>{
  const {start,edit,sync,remote,stats,model}=await fixture();
  const staged=await edit(await start(),{action:'trash',id:'s.0'});
  await assert.rejects(sync(structuredClone(staged),{persist:async()=>{throw Error('磁盘已满');}}),/磁盘已满/);
  assert.equal(stats().writes,1);
  let saved;
  const broken={...remote,snapshot:async revision=>revision===2?'损坏的回读':remote.snapshot(revision)};
  await assert.rejects(sync(staged,{persist:async d=>{saved=structuredClone(d);}},broken));
  assert.equal(stats().writes,2);
  const recovered=await sync(saved);
  confirmed(recovered,2);
  assert.equal((await model(recovered)).trash.length,1);
  assert.equal(stats().writes,2);
});

test('条件提交遇到竞争，重试时保留已提交名称并显示离线改名冲突',async()=>{
  const {start,join,edit,sync,remote,stats,model}=await fixture();
  const rename=async(data,title)=>edit(data,{action:'edit',id:'s.1',title});
  const a=await rename(await start(),'甲'),b=await rename(await join(),'乙');
  let saved,winner;
  const race={...remote,commit:async(...args)=>{
    winner=await sync(b);
    return remote.commit(...args);
  }};
  await assert.rejects(sync(a,{persist:async d=>{saved=structuredClone(d);}},race),{code:'changed'});
  assert.equal(pending(saved).length,1);
  confirmed(winner,2);
  const retry=await sync(saved);
  confirmed(retry,3);
  const latest=await model(retry);
  assert.equal(latest.tree[1].title,'乙');
  assert.equal(latest.disputes.length,1);
  const resolve=await edit(await sync(winner),{action:'resolve',id:latest.disputes[0].id,choice:'apply'});
  const result=await model(await sync(resolve));
  assert.equal(result.tree[1].title,'甲');
  assert.equal(result.disputes.length,0);
  assert.equal(stats().writes,4);
});

test('先丢成功回执再遇写前断线，重启仍能安全确认前一批并重发后一批',async()=>{
  const {start,edit,sync,remote,stats,model}=await fixture();
  let saved;
  const persist=async d=>{saved=structuredClone(d);};
  const first=await edit(await start(),{parentId:'root',title:'先建文件夹'});
  const folder=(await model(first)).tree.at(-1).id;
  const drop={...remote,commit:async(...args)=>{await remote.commit(...args);throw Error('丢响应');}};
  await assert.rejects(sync(first,{persist},drop),/丢响应/);
  const second=await edit(saved,{parentId:folder,...book('再放入书签','c')});
  const offline={...remote,commit:async()=>{throw Error('写前断线');}};
  await assert.rejects(sync(second,{persist},offline),/写前断线/);
  assert.equal(stats().writes,2);
  const result=await sync(saved,{persist});
  confirmed(result,3);
  assert(sameLibrary(await model(second),await model(result)));
  assert.equal((await model(result)).tree.at(-1).children.length,1);
});

test('旧部署仍按原协议运行，显式迁移识别已收未确认的记录，仅补交余下离线项',async()=>{
  const {key,initial,edit,sync,model,remote,join,stats,setHead}=await fixture();
  setHead(null);
  const old=await sync(initial,{joining:true});
  const deleted=await sync(await edit(old,{action:'trash',id:'s.0'}));
  assert.equal(keys(deleted.confirmed).length,2);
  const lost=await edit(deleted,{parentId:'root',title:'旧版新增'});
  const [name]=pending(lost);
  await remote.put(name,lost.files[name]);
  const id=(await model(lost)).tree.at(-1).id;
  const offline=await edit(lost,{parentId:id,...book('断网后新增','c')});
  setHead(zero);
  const before=await join();
  assert.equal(stats().writes,0);
  assert.deepEqual(before.files,lost.files);
  const cat=await remote.catalogue();
  await assert.rejects(prepareFirst(key,offline.files,false,cat.items));
  await assert.rejects(prepareFirst(key,before.files,false,[...cat.items,cat.items[0]]));
  const text=await prepareFirst(key,before.files,false,cat.items);
  const first=await firstCommit(remote,key,cat,before.files,false,text);
  assert.equal(first.text,text);
  assert(sameLibrary(await model(before),first.model));
  const legacy=keys(lost.files).sort();
  assert.deepEqual(first.model.meta.legacy,legacy);
  assert.equal(first.model.meta.origin,await digest(before.files[seedName]));
  assert.equal(first.model.meta.seedId,cat.items.find(i=>i.name===seedName).id);
  const resumed=await sync(offline);
  confirmed(resumed,2);
  const merged=await model(resumed);
  assert(sameLibrary(await model(offline),merged));
  assert.equal(merged.trash.length,1);
  assert.deepEqual(merged.meta.legacy,legacy);
  assert.equal(keys(merged.meta.writers).length,1);
  const peer=await sync(deleted);
  assert.deepEqual(peer.files,resumed.files);
  const restored=await sync(await edit(peer,{action:'restore',id:'s.0'}));
  const result=await model(await sync(resumed));
  assert(sameLibrary(result,await model(restored)));
  assert.deepEqual(result.meta.legacy,legacy);
  assert.equal(keys(result.meta.writers).length,2);
  assert.equal(result.trash.length,0);
  assert.deepEqual(result.index.get('s.0').node.children.map(n=>n.title),['同址甲','同址乙']);
  assert.equal(stats().writes,3);
});

test('回滚、切回旧部署、同版本换槽或换摘要均中止，待上传操作和云端保持原状',async()=>{
  const {start,edit,sync,stats}=await fixture();
  const one=await start(),two=await sync(await edit(one,{action:'trash',id:'s.1'}));
  const pending=await edit(two,{parentId:'root',title:'本地保留'});
  const before=structuredClone(pending);
  for(const snapshot of [null,zero,one.head,{...two.head,id:'new_slot'},{...two.head,hash:one.head.hash}]) {
    await assert.rejects(sync(pending,{catalogue:{snapshot,items:[]}}));
    assert.deepEqual(pending,before);
  }
  assert.equal(stats().writes,2);
});

test('拒绝内容损坏、重复返回上版密文、旧版备份或含未压缩事件的快照',async()=>{
  const {key,start,edit,sync,initial,remote,stats}=await fixture();
  const a=await start();
  const text=await remote.snapshot(1);
  const extra=await edit(a,{parentId:'root',title:'本地新增'});
  for(const body of [text,text+'x','{}',await backupText(key,initial.files),await backupText(key,extra.files)]) {
    const head={revision:2,id:'different_slot',hash:await digest(body)};
    const bad={...remote,snapshot:async()=>body};
    await assert.rejects(downloadSnapshot(bad,key,head,false));
    await assert.rejects(sync(a,{catalogue:{snapshot:head,items:[]}},bad));
  }
  await assert.rejects(downloadSnapshot({...remote,snapshot:async()=>text+'x'},key,a.head,false));
  assert.equal(stats().writes,1);
});

test('快照格式、设备回执、分区和版本链必须匹配，异常响应不覆盖离线队列',async()=>{
  const {key,start,edit,sync,model,remote,stats}=await fixture();
  const a=await sync(await edit(await start(),{parentId:'root',title:'本端新增'}));
  const local=await edit(a,{parentId:'root',title:'尚未提交'});
  const m=await model(a);
  const revision=a.head.revision+1;
  for(const diff of [{format:'other'},{revision:1},{epoch:crypto.randomUUID()},{origin:'b'.repeat(64)},
    {sandbox:true},{writers:[]},{writers:{bad:'z'}},{writers:{}},{writers:{[a.device]:'c'.repeat(64)}},
    {seedId:'different_id',legacy:[seedName]}]) {
    const text=await snapshotText(key,a.files,{...m.meta,revision,...diff});
    const head={revision,id:'next_slot',hash:await digest(text)};
    let attempted=false;
    const invalid={...remote,snapshot:async()=>text,commit:async()=>{attempted=true;throw Error('意外提交');}};
    await assert.rejects(sync(structuredClone(local),{catalogue:{items:[],snapshot:head}},invalid),JSON.stringify(diff));
    assert.equal(attempted,false,JSON.stringify(diff));
    assert.equal(pending(local).length,1);
  }
  assert.equal(stats().writes,2);
});

test('本地只含一个已确认基线时仍核对加密元数据的分区和版本',async()=>{
  const {start,sync,stats}=await fixture();
  const a=await start();
  await assert.rejects(sync(a,{sandbox:true}));
  const stale={...a,head:{...a.head,revision:2}};
  await assert.rejects(sync(stale,{catalogue:{snapshot:stale.head,items:[]}}));
  assert.equal(stats().writes,1);
});

test('提交回执不能用于确认后来追加的离线项，损坏的本地意图不得吞掉待发操作',async()=>{
  const {start,edit,sync,remote,stats}=await fixture();
  let saved;
  const first=await edit(await start(),{parentId:'root',title:'已提交'});
  const drop={...remote,commit:async(...args)=>{await remote.commit(...args);throw Error('失去连接');}};
  await assert.rejects(sync(first,{persist:async d=>{saved=structuredClone(d);}},drop),/失去连接/);
  const second=await edit(saved,{parentId:'root',title:'待提交'});
  second.intent.names=pending(second).sort();
  assert.equal(second.intent.names.length,2);
  await assert.rejects(sync(second));
  assert.equal(stats().writes,2);
});

test('迁移预览绑定原目录和种子，核对清单不同或种子 ID 变化时无法提交',async()=>{
  const {key,initial,sync,remote,stats}=await fixture();
  const before=await sync(initial);
  const cat=await remote.catalogue();
  const different=cat.items.map(i=>({...i,id:'other_seed_id'}));
  for(const legacy of [[],different]) {
    const preview=await prepareFirst(key,before.files,false,legacy);
    await assert.rejects(firstCommit(remote,key,cat,before.files,false,preview));
    assert.equal(stats().writes,0);
  }
});

test('旧缓存必须匹配迁移时的种子密文、文件 ID 和已确认清单，缺项时防止推断为删除',async()=>{
  const {key,initial,edit,sync,remote,stats}=await fixture();
  const old=await sync(initial);
  const cat=await remote.catalogue();
  await firstCommit(remote,key,cat,old.files,false);
  const extra=await edit(old,{parentId:'root',title:'异地遗留'});
  const [name]=pending(extra);
  const wrongId={...old,confirmed:{[seedName]:JSON.stringify(['another_id',''])}};
  const wrongOrigin={...old,files:await initialFiles(key,sample)};
  const missing={...extra,confirmed:{...old.confirmed,[name]:JSON.stringify(['missing_id',''])}};
  for(const bad of [wrongId,wrongOrigin,missing])await assert.rejects(sync(bad));
  assert.equal(stats().writes,1);
});

test('含快照和离线变更的备份只在空库初始化，继承书签身份及回收站并建立独立版本链',async()=>{
  const {start,edit,sync,model}=await fixture();
  const old=await sync(await edit(await start(),{action:'trash',id:'s.0'}));
  const local=await edit(old,{parentId:'root',...book('离线备份','c')});
  const files=local.files;
  await assert.rejects(sync({...empty(),files},{joining:true}),/已有/);
  const fresh=memoryDrive();
  const fromBackup=await sync({...empty(),files},{joining:true},fresh.remote);
  confirmed(fromBackup,1);
  const source=await model(local),restored=await model(fromBackup);
  assert(sameLibrary(source,restored));
  assert.notEqual(source.meta.epoch,restored.meta.epoch);
  assert.deepEqual(restored.meta.writers,{});
  assert.deepEqual(restored.meta.legacy,[]);
  assert.equal(restored.trash[0].books,2);
  assert.equal(fresh.stats().writes,1);
});

test('连续四批成功但未收回执，每批仅发一个新增，确认后清除本地临时清单',async()=>{
  const {start,edit,sync,model,stats,remote}=await fixture();
  let saved=await start();
  const drop={...remote,commit:async(...args)=>{await remote.commit(...args);throw Error('丢失回执');}};
  for(let i=0;i<4;i++) {
    const staged=await edit(saved,{parentId:'root',...book('新增'+i,'item'+i)});
    await assert.rejects(sync(staged,{persist:async d=>{saved=structuredClone(d);}},drop),/丢失回执/);
    assert.equal(saved.intent.names.length,1);
    assert.equal(saved.intent.prior.length,i);
    assert.equal(pending(saved).length,i+1);
  }
  const clean=await sync(saved);
  confirmed(clean,5);
  assert.equal(stats().writes,5);
  const m=await model(clean);
  assert.equal(m.recent.length,4);
  assert.equal(keys(m.meta.writers).length,1);
  assert(sameLibrary(m,await model(saved)));
});
