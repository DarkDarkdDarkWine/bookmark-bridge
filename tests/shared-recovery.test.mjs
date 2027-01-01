import test from 'node:test';
import assert from 'node:assert/strict';
import {addition,importKey,materialize,pack,plan,seed} from '../shared/public/engine.mjs';

const folder=(title,...children)=>({title,children});
const book=(title,slug)=>({title,url:'https://example.test/'+slug});
const trash=id=>({action:'trash',id});
const restore=(id,parentId,position)=>({action:'restore',id,parentId,position});
const edit=(id,fields)=>({action:'edit',id,...fields});
const resolve=(id,choice)=>({action:'resolve',id,choice});

async function fixture(tree) {
  const key=await importKey(crypto.getRandomValues(new Uint8Array(32)));
  const start=await pack(key,await seed(tree,1));
  const read=files=>materialize(key,files);
  async function preview(files,operation) {
    const model=await read(files);
    const draft={...operation,revision:model.revision};
    return {model,draft,info:await plan(model,draft)};
  }
  async function change(files,at,operation) {
    const {model,draft,info}=await preview(files,operation);
    const event=await addition(model,{...draft,token:info.token});
    return {...files,...await pack(key,{...event,at})};
  }
  async function converge(files) {
    const first=await read(files);
    const second=await read(Object.fromEntries(Object.entries(files).reverse()));
    for (const field of ['tree','trash','disputes','issues','recent','revision','heads'])
      assert.deepEqual(second[field],first[field],field);
    return first;
  }
  return {start,read,preview,change,converge};
}

test('同名同址、同名异址和跨目录同址共存，删除及还原仅影响选中的 ID',async()=>{
  const {start,read,change,converge}=await fixture([
    folder('阅读',book('主页','a'),book('主页','a'),book('主页','b')),
    folder('工作',book('别名','a'))
  ]);
  const original=await read(start);
  const first=await change(start,10,trash('s.0.1'));
  const second=await change(start,20,trash('s.0.1'));
  const merged={...first,...second};
  const deleted=await converge(merged);
  assert.deepEqual(deleted.tree[0].children,[original.tree[0].children[0],original.tree[0].children[2]]);
  assert.deepEqual(deleted.tree[1],original.tree[1]);
  assert.deepEqual(deleted.trash.map(t=>[t.id,t.parentId,t.position]),[['s.0.1','s.0',1]]);
  assert.deepEqual(deleted.disputes,[]);
  const restored=await converge(await change(merged,30,restore('s.0.1')));
  assert.deepEqual(restored.tree,original.tree);
  assert.deepEqual(restored.trash,[]);
  assert.deepEqual(restored.disputes,[]);
});

test('原父目录也被移入回收站时，单独删除的子项可以改选位置，恢复父目录不产生副本',async()=>{
  const {start,read,preview,change,converge}=await fixture([
    folder('旧目录',book('单独删除','a'),folder('内层',book('保留','b'))),folder('新目录')
  ]);
  const original=await read(start);
  const first=await change(start,10,trash('s.0.0'));
  const both=await change(first,20,trash('s.0'));
  const deleted=await converge(both);
  assert.deepEqual(deleted.trash.map(n=>[n.id,n.books,n.folders]),[['s.0',1,2],['s.0.0',1,0]]);
  await assert.rejects(preview(both,restore('s.0.0','s.0')));
  await assert.rejects(preview(both,restore('s.0.0','s.0.1')));
  await assert.rejects(preview(both,edit('s.0.1.0',{title:'不可编辑'})));
  const moved=await change(both,30,restore('s.0.0','s.1',0));
  const done=await converge(await change(moved,40,restore('s.0')));
  assert.deepEqual(done.trash,[]);
  assert.deepEqual(done.tree[0].children,[original.tree[0].children[1]]);
  assert.deepEqual(done.tree[1].children,[original.tree[0].children[0]]);
  assert.equal(done.urls.size,2);
});

test('移动或恢复时目标目录被另一端删除，先拒绝直接采用，恢复目标目录后允许重新决策',async()=>{
  const {start,change,converge}=await fixture([
    folder('原位置',book('要移动的书签','a')),folder('目标目录'),book('独立编辑','b')
  ]);
  for(const mode of ['edit','restore']) {
    const base=mode==='edit'?start:await change(start,5,trash('s.0.0'));
    const left=await change(base,10,trash('s.1'));
    // 另一端先处理一笔无关编辑，再从旧视图选择尚未删除的目标。
    const earlier=await change(base,12,edit('s.2',{title:'已编辑'}));
    const right=await change(earlier,20,{action:mode,id:'s.0.0',parentId:'s.1',position:0});
    const merged={...left,...right};
    const blocked=await converge(merged);
    assert.equal(blocked.tree.at(-1).title,'已编辑');
    assert.equal(blocked.disputes.length,1);
    const [issue]=blocked.disputes;
    assert.equal(issue.canApply,false);
    assert.match(issue.description,/移动到「目标目录（回收站）」/);
    assert.equal(blocked.index.get('s.0.0')?.parentId,mode==='edit'?'s.0':undefined);
    assert.equal(blocked.trash.some(n=>n.id==='s.0.0'),mode==='restore');
    await assert.rejects(change(merged,30,resolve(issue.id,'apply')));
    const back=await change(merged,40,restore('s.1'));
    const available=await converge(back);
    assert.equal(available.disputes[0].canApply,true);
    const done=await converge(await change(back,50,resolve(issue.id,'apply')));
    assert.deepEqual(done.tree[0].children,[]);
    assert.deepEqual(done.tree[1].children.map(n=>n.id),['s.0.0']);
    assert.deepEqual(done.trash,[]);
    assert.deepEqual(done.disputes,[]);
  }
});

test('两笔相同改名请求产生的独立冲突可以分别保留现状和采用修改',async()=>{
  const {start,change,converge}=await fixture([book('原名','a')]);
  const rename=(at,title)=>change(start,at,edit('s.0',{title}));
  const merged={...await rename(10,'甲'),...await rename(20,'乙'),...await rename(30,'乙')};
  const before=await converge(merged);
  assert.equal(before.disputes.length,2);
  const [first,second]=before.disputes;
  const kept=await change(merged,40,resolve(first.id,'keep'));
  assert.deepEqual((await converge(kept)).disputes.map(d=>d.id),[second.id]);
  const done=await converge(await change(kept,50,resolve(second.id,'apply')));
  assert.equal(done.tree[0].title,'乙');
  assert.deepEqual(done.disputes,[]);
});

test('缺少先前操作时拒绝重放，补齐后按依赖重放，即使设备时钟倒退也可还原',async()=>{
  const {start,read,change,converge}=await fixture([book('旧名称','a')]);
  const renamed=await change(start,30,edit('s.0',{title:'新名称'}));
  const deleted=await change(renamed,20,trash('s.0'));
  const restored=await change(deleted,10,restore('s.0'));
  for(const [before,after] of [[start,renamed],[renamed,deleted]]) {
    const missing=Object.keys(after).find(name=>!Object.hasOwn(before,name));
    const partial={...restored};
    delete partial[missing];
    await assert.rejects(read(partial),/依赖/);
    const complete=await converge({...partial,[missing]:restored[missing]});
    assert.deepEqual(complete.tree,[{id:'s.0',...book('新名称','a')}]);
    assert.deepEqual(complete.trash,[]);
    assert.deepEqual(complete.disputes,[]);
  }
});

test('删除与编辑同时发生，保留编辑并提示删除冲突，明确采用删除后还原仍保留编辑',async()=>{
  const {start,preview,change,converge}=await fixture([folder('资料',book('旧版','old'))]);
  for(const id of ['s.0','s.0.0']) {
    const removed=await change(start,10,trash(id));
    const edited=await change(start,20,edit('s.0.0',book('新版','new')));
    const merged={...removed,...edited};
    const model=await converge(merged);
    assert.deepEqual(model.tree[0].children,[{id:'s.0.0',...book('新版','new')}]);
    assert.deepEqual(model.trash,[]);
    assert.equal(model.disputes.length,1);
    const [issue]=model.disputes;
    assert.equal(issue.canApply,true);
    const keep=resolve(issue.id,'keep'),apply=resolve(issue.id,'apply');
    assert.equal((await preview(merged,keep)).info.destructive,false);
    assert.equal((await preview(merged,apply)).info.destructive,true);
    const kept=await converge(await change(merged,30,keep));
    assert.deepEqual(kept.tree,model.tree);
    assert.deepEqual(kept.disputes,[]);
    const approved=await change(merged,30,apply);
    const binned=await converge(approved);
    assert.deepEqual(binned.trash.map(t=>t.id),[id]);
    assert.deepEqual(binned.disputes,[]);
    const restored=await converge(await change(approved,40,restore(id)));
    assert.deepEqual(restored.tree,model.tree);
    assert.deepEqual(restored.trash,[]);
    assert.deepEqual(restored.disputes,[]);
  }
});
