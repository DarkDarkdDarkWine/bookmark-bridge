import test from 'node:test';
import assert from 'node:assert/strict';
import {addition,digest,importKey,materialize,pack,plan,seed} from '../shared/public/engine.mjs';

const folder=(title,...children)=>({title,children});
const book=(title,slug)=>({title,url:'https://example.test/'+slug});
const uuid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const reverse=files=>Object.fromEntries(Object.entries(files).reverse());

async function fixture(tree) {
  const key=await importKey(crypto.getRandomValues(new Uint8Array(32)));
  const start=await pack(key,await seed(tree,1));
  const read=files=>materialize(key,files);
  async function change(files,at,operation) {
    const model=await read(files);
    const draft={...operation,revision:model.revision};
    const {token}=await plan(model,draft);
    const event=await addition(model,{...draft,token});
    // 固定两条离线分支之间的先后关系，保留实际预览生成的内容、前提和依赖。
    return {...files,...await pack(key,{...event,id:uuid(at),at})};
  }
  return {start,read,change};
}

test('另一端改名后的旧目录不能被离线新建的同名目录认领',async()=>{
  const {start,read,change}=await fixture([folder('原目录',book('原内容','old'))]);
  const left=await change(start,10,{action:'edit',id:'s.0',title:'同名'});
  const right=await change(start,20,{action:'create',parentId:'root',title:'同名'});
  const next=await change(right,30,{action:'edit',id:uuid(20),title:'新建后改名'});
  const merged={...left,...next};
  const model=await read(merged);
  assert.deepEqual(model.tree,[
    {id:'s.0',title:'同名',children:[{id:'s.0.0',...book('原内容','old')}]},
    {id:uuid(20),title:'新建后改名',children:[]}
  ]);
  assert.deepEqual((await read(reverse(merged))).tree,model.tree);
});

test('两个设备对同一冲突做相反决定后，仍能看到并重新选择原来的两个结果',async()=>{
  const {start,read,change}=await fixture([book('原名','first')]);
  const names=['甲的名称','乙的名称'];
  const a=await change(start,10,{action:'edit',id:'s.0',title:names[0]});
  const b=await change(start,20,{action:'edit',id:'s.0',title:names[1]});
  const both={...a,...b};
  const [issue]=(await read(both)).disputes;
  for(const choices of [['apply','keep'],['keep','apply']]) {
    const first=await change(both,30,{action:'resolve',id:issue.id,choice:choices[0]});
    const second=await change(both,40,{action:'resolve',id:issue.id,choice:choices[1]});
    const merged={...first,...second};
    const current=await read(merged);
    assert.equal(current.disputes.length,1);
    assert.deepEqual((await read(reverse(merged))).disputes,current.disputes);
    const [again]=current.disputes;
    assert.equal(again.canApply,true);
    for(const name of names) assert.ok((again.title+' '+again.description).includes(name),again.description);
    const results=[];
    for(const choice of ['keep','apply']) {
      const result=await read(await change(merged,50,{action:'resolve',id:again.id,choice}));
      assert.deepEqual(result.disputes,[]);
      if(choice==='keep') assert.equal(result.tree[0].title,current.tree[0].title);
      results.push(result.tree[0].title);
    }
    assert.deepEqual(new Set(results),new Set(names));
  }
});

test('并发移走目标目录的书签使原位置越界，不能直接采用错误位置的移动或恢复',async()=>{
  const {start,read,change}=await fixture([
    folder('源',book('要移动的书签','source')),
    folder('目标',book('第一条','first'),book('第二条','second')),folder('其他')
  ]);
  for(const action of ['edit','restore']) {
    const base=action==='restore'?await change(start,5,{action:'trash',id:'s.0.0'}):start;
    const left=await change(base,10,{action:'edit',id:'s.1.1',parentId:'s.2',position:0});
    const right=await change(base,20,{action,id:'s.0.0',parentId:'s.1',position:2});
    const merged={...left,...right};
    const model=await read(merged);
    assert.equal(model.tree[1].children.length,1);
    assert.equal(model.disputes.length,1);
    const [issue]=model.disputes;
    assert.equal(issue.canApply,false);
    await assert.rejects(change(merged,30,{action:'resolve',id:issue.id,choice:'apply'}));
    const kept=await read(await change(merged,30,{action:'resolve',id:issue.id,choice:'keep'}));
    assert.deepEqual(kept.tree,model.tree);
    assert.deepEqual(kept.trash,model.trash);
    assert.deepEqual(kept.disputes,[]);
  }
});

test('0.7 两端重名目录合并后仍按父记录顺序排列子项，升级不改变现有顺序',async()=>{
  const key=await importKey(crypto.getRandomValues(new Uint8Array(32)));
  const tree=[book('原内容','old')],lib=await digest(JSON.stringify(tree));
  // 0.7 的 add 只有 parentId，没有 deps。乙端先加书签，甲端先建目录。
  const records=[
    {kind:'seed',lib,at:1,tree},
    {kind:'add',lib,id:uuid(10),at:10,parentId:'root',title:'共享目录'},
    {kind:'add',lib,id:uuid(20),at:20,parentId:'root',title:'共享目录'},
    {kind:'add',lib,id:uuid(30),at:30,parentId:uuid(20),...book('乙','b')},
    {kind:'add',lib,id:uuid(40),at:40,parentId:uuid(10),...book('甲','a')}
  ];
  const files=Object.assign({},...await Promise.all(records.map(event=>pack(key,event))));
  const expected=[{id:'s.0',...tree[0]},
    {id:uuid(10),title:'共享目录',children:[{id:uuid(40),...book('甲','a')},{id:uuid(30),...book('乙','b')}]}];
  for(const order of [files,reverse(files)]) assert.deepEqual((await materialize(key,order)).tree,expected);
});
