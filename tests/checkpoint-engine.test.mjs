import test from 'node:test';
import assert from 'node:assert/strict';
import {addition,checkpoint,decrypt,fileName,importKey,materialize,pack,plan,seed,seedName} from '../shared/public/engine.mjs';
import {backupText,readBackup} from '../shared/public/store.mjs';

const book=(title,id)=>({title,url:'https://example.org/'+id+'?test=1#detail'});
const folder=(title,...children)=>({title,children});
const idFor=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const example=[folder('已保存',book('原始','a'),book('同址','a')),folder('备选')];
const reverse=files=>Object.fromEntries(Object.entries(files).reverse());

async function fixture(tree=example) {
  const key=await importKey(crypto.getRandomValues(new Uint8Array(32)));
  const initial=await pack(key,await seed(tree,1));
  const read=files=>materialize(key,files);
  const compact=(files,meta)=>checkpoint(key,files,meta);
  async function event(files,n,input) {
    const m=await read(files);
    const draft={...input,revision:m.revision};
    const {token}=await plan(m,draft);
    return {...await addition(m,{...draft,token}),id:idFor(n),at:n};
  }
  const edit=async(files,n,input)=>({...files,...await pack(key,await event(files,n,input))});
  return {initial,read,compact,edit,event,key};
}
function sameState(before,after) {
  for(const field of ['tree','index','lib','trash','recent','updatedAt','issues','disputes'])
    assert.deepEqual(after[field],before[field],field);
  for(const field of ['records','changed','added','bin','pending'])
    assert.deepEqual(after.library[field],before.library[field],field);
}

test('加密快照保留原生 ID、顺序、回收站及删除和恢复前提，兼容新旧备份',async()=>{
  const {initial,read,edit,key,compact}=await fixture();
  let f=await edit(initial,10,{parentId:'s.0',...book('新网址','b')});
  f=await edit(f,20,{action:'edit',id:idFor(10),title:'刚加入',parentId:'s.1',position:0});
  f=await edit(f,30,{action:'trash',id:'s.0.1'});
  f=await edit(f,40,{action:'trash',id:'s.0'});
  f=await edit(f,50,{action:'trash',id:'s.1'});
  const meta={generation:9,device:'demo',counters:{sample:3}};
  const state=await read(f),snapshot=await compact(f,meta);
  const [[name,text]]=Object.entries(snapshot);
  assert.equal(name,await fileName(text));
  assert.notEqual(name,seedName);
  assert(!/原始|新网址|example.org|generation|device/.test(text));
  assert.equal((await decrypt(key,text)).kind,'checkpoint');
  const copy=await read(snapshot);
  sameState(state,copy);
  assert.deepEqual(copy.meta,meta);
  assert.deepEqual(copy.heads,[]);
  assert.notEqual(copy.revision,state.revision);
  for(const source of [initial,f,snapshot])assert.deepEqual(await readBackup(key,await backupText(key,source)),source);
  let one=f,two=snapshot,n=60;
  for(const id of ['s.0','s.0.1','s.1']) {
    const request={action:'restore',id};
    one=await edit(one,n,request);
    two=await edit(two,n++,request);
    sameState(await read(one),await read(reverse(two)));
  }
  const finished=await read(await compact(two));
  assert.deepEqual(finished.meta,meta);
  assert.equal(finished.trash.length,0);
  assert.equal(finished.index.get('s.1').node.children[0].id,idFor(10));
  assert.deepEqual(finished.recent,[idFor(10)]);
});

test('离线操作重放仍校验移动、改名与整夹删除，不允许旧设备复活被删书签',async()=>{
  const {initial,read,compact,edit,key,event}=await fixture();
  const old=await edit(initial,10,{action:'edit',id:'s.0',title:'整理'});
  const rename=await event(old,20,{action:'edit',id:'s.0.0',title:'离线改名'});
  const remove=await event(old,30,{action:'trash',id:'s.0'});
  const move=await event(old,40,{action:'edit',id:'s.0.1',parentId:'s.1'});
  const modified=await edit(old,50,{action:'edit',id:'s.0.0',title:'网上改名'});
  const changed=await edit(modified,60,{parentId:'s.1',...book('另一端新增','new')});
  const current=await compact(changed);
  await assert.rejects(read({...current,...await pack(key,rename)}),/依赖/);
  for(const e of [rename,remove,move]) {
    const result=await read({...current,...await pack(key,{...e,deps:[]})});
    assert.equal(result.disputes.length,1);
    assert.deepEqual(result.tree,(await read(current)).tree);
  }
  const trashed=await compact(await edit(old,70,{action:'trash',id:'s.0'}));
  const delayed=await read({...trashed,...await pack(key,{...rename,deps:[]})});
  assert.equal(delayed.trash.length,1);
  assert.equal(delayed.disputes.length,1);
  assert.equal(delayed.disputes[0].canApply,false);
  assert(!delayed.index.has('s.0.0'));
});

test('快照保存未决冲突及再次投票前提，确定后不再携带旧操作',async()=>{
  const {initial,read,compact,edit}=await fixture();
  const left=await edit(initial,10,{action:'edit',id:'s.0',title:'甲'});
  const right=await edit(initial,20,{action:'edit',id:'s.0',title:'乙'});
  const disputed={...left,...right};
  const frozen=await compact(disputed);
  sameState(await read(disputed),await read(frozen));
  const [d]=(await read(frozen)).disputes;
  const resolve=(files,n,choice)=>edit(files,n,{action:'resolve',id:d.id,choice});
  const again={...await resolve(frozen,30,'keep'),...await resolve(frozen,40,'apply')};
  const after=await compact(again);
  sameState(await read(again),await read(after));
  assert.notEqual((await read(after)).disputes[0].context,d.context);
  for(const [choice,expected] of [['keep','甲'],['apply','乙']]) {
    const result=await read(await compact(await resolve(after,50,choice)));
    assert.equal(result.disputes.length,0);
    assert.equal(result.tree[0].title,expected);
    assert.equal(result.library.decisions.size,0);
  }
});

test('并发同名目录及旧别名下的子项在快照后仍能关联到同一父项',async()=>{
  const {initial,read,compact,edit,key}=await fixture();
  const a=await edit(initial,10,{parentId:'root',title:'并发目录'});
  const b=await edit(initial,20,{parentId:'root',title:'并发目录'});
  const data={...a,...b},frozen=await compact(data);
  const model=await read(frozen);
  sameState(await read(data),model);
  assert.equal(model.library.records.get(idFor(20)),model.library.records.get(idFor(10)));
  const event={lib:model.lib,id:idFor(30),at:30,kind:'change',deps:[],
    change:{action:'create',parentId:idFor(20),...book('离线新增','offline')}};
  const merged=await read({...frozen,...await pack(key,event)});
  assert.equal(merged.tree.at(-1).children[0].title,'离线新增');
  await assert.rejects(read({...frozen,...await pack(key,{...event,id:idFor(20)})}),/格式/);
});

test('连续改名生成的事件经多轮压缩不再累积到新快照，仍能继续使用',async()=>{
  const {initial,read,compact,edit}=await fixture([book('原始','a')]);
  let files=initial,ceiling=0;
  for(let n=10;n<90;n++) {
    files=await edit(files,n,{action:'edit',id:'s.0',title:'标题'+n});
    if(n%10===9) {
      const old=await read(files);
      files=await compact(files,{generation:n});
      assert.equal(Object.keys(files).length,1);
      sameState(old,await read(files));
      ceiling ||= Object.values(files)[0].length;
      assert.equal(Object.values(files)[0].length,ceiling);
    }
  }
  assert.equal((await read(files)).tree[0].title,'标题89');
});

test('拒绝多个基线、错误密钥、篡改与非法树，不把不完整数据视为删除',async()=>{
  const {initial,read,compact,edit,key}=await fixture();
  const deleted=await edit(initial,10,{action:'trash',id:'s.0'});
  const first=await compact(deleted),second=await compact(deleted);
  await assert.rejects(read({...first,...initial}));
  await assert.rejects(read({...first,...second}));
  await assert.rejects(materialize(await importKey(new Uint8Array(32)),first),/密钥/);
  const [[name,text]]=Object.entries(first);
  await assert.rejects(read({[name]:text+' '}),/校验/);
  for(const mutate of [
    f=>f.v++, f=>f.rows.push(f.rows[0]), f=>f.rows.splice(2,1), f=>f.rows[1][1]='s.0.0',
    f=>f.rows[1][1]='s.1',f=>f.rows.at(-1)[3]='javascript:alert(1)',
    f=>f.bin[0][1].parentId='s.1',f=>f.aliases.push([idFor(10),'s.1']),
    f=>f.changed.push('s.1','s.1'),f=>f.added.push('s.0.0'),f=>f.pending.push(null)
  ]) {
    const event=await decrypt(key,text);
    mutate(event);
    await assert.rejects(read(await pack(key,event)),String(mutate));
  }
});
