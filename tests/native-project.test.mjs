import test from 'node:test';
import assert from 'node:assert/strict';
import {nextNative,expectedAfter} from '../google/native-project.mjs';
import {capture} from '../google/native-diff.mjs';
import {importKey,materialize,pack,seed} from '../shared/public/engine.mjs';

const book=(id,title='站点',url='https://example.org/路径?q=2#z')=>({id,title,url:new URL(url).href});
const dir=(id,children=[],title='目录')=>({id,title,children});
const snap=(...nodes)=>({rootId:'bar',tree:nodes});
const cloudView=(tree,mapping)=>tree.map(n=>n.children
  ?dir(mapping[n.id],cloudView(n.children,mapping),n.title)
  :book(mapping[n.id],n.title,n.url));

function project(start,target,initialMap) {
  const before=structuredClone([start,target,initialMap]);
  let local=start;
  const mapping={...initialMap},steps=[];
  for(;;) {
    const step=nextNative(local,target,mapping);
    if(!step)break;
    assert(steps.length<150,'未收敛');
    assert.deepEqual(step,nextNative(local,target,mapping));
    steps.push(step);
    const {op,cloudId}=step;
    let fresh='new-'+steps.length;
    while(Object.hasOwn(mapping,fresh))fresh='new-'+fresh;
    const prior=structuredClone(local);
    const after=expectedAfter(local,op,fresh);
    assert.deepEqual(local,prior);
    if(op.action==='create')mapping[fresh]=cloudId;
    if(op.action==='remove')delete mapping[op.id];
    local=after;
  }
  assert.deepEqual([start,target,initialMap],before);
  assert.deepEqual(cloudView(local.tree,mapping),target);
  assert.equal(nextNative(local,target,mapping),null);
  return {steps,local,mapping};
}

test('先移动要保留的项，再删除空目录，重放时同名同网址也按独立标识投影',()=>{
  const start=snap(dir('a',[dir('b',[book('1'),book('2')])]),book('3'));
  const target=[dir('d',[book('x','新名','https://example.com/b?q=a#b'),book('z')]),book('w')];
  const {steps,local,mapping}=project(start,target,{a:'A',b:'B',1:'x',2:'y',3:'z'});
  assert.deepEqual(steps.map(s=>s.op.action),['create','move','update','move','create','remove','remove','remove']);
  assert.deepEqual(steps.filter(s=>s.op.action==='remove').map(s=>s.cloudId),['y','B','A']);
  assert.deepEqual(local.tree[0].children.map(n=>n.id),['1','3']);
  assert.deepEqual(Object.values(mapping).sort(),['d','w','x','z']);
});

test('目录父子反转、整棵子树搬移、重排均保留已有身份',()=>{
  const local=snap(dir('a',[dir('b',[book('c')])]),book('d'),book('e'),book('f'));
  const target=[dir('B',[dir('A',[book('C')],'改名')]),book('F'),book('E'),book('D')];
  const {steps}=project(local,target,{a:'A',b:'B',c:'C',d:'D',e:'E',f:'F'});
  assert.deepEqual(steps[0].op,{action:'move',id:'b',parentId:'bar',index:0});
  assert.deepEqual(steps.slice(-2).map(s=>s.op),[
    {action:'move',id:'f',parentId:'bar',index:1},
    {action:'move',id:'e',parentId:'bar',index:2}
  ]);
  assert(steps.every(s=>s.op.action==='move'||s.op.action==='update'));
});

test('只删除第一项时不重排其余内容，空目录恢复从父到子新建',()=>{
  const local=snap(book('a'),book('b'),book('c'));
  const {steps}=project(local,[book('B'),book('C')],{a:'A',b:'B',c:'C'});
  assert.deepEqual(steps,[{cloudId:'A',op:{action:'remove',id:'a'}}]);
  const target=[dir('a',[dir('b',[book('c')]),dir('d')])];
  const added=project(snap(),target,{});
  assert.deepEqual(added.steps.map(s=>s.op.parentId),['bar','new-1','new-2','new-1']);
  assert.equal(project(added.local,[],added.mapping).steps.length,4);
});

test('网址规范化不引起反复更新，标题变化不回写网址',()=>{
  const target=[{id:'site',title:'新名称',url:'https://EXAMPLE.org'}];
  const step=nextNative(snap(),target,{});
  assert.equal(step.op.url,'https://example.org/');
  const local=expectedAfter(snap(),step.op,'a');
  assert.equal(nextNative(local,target,{a:'site'}),null);
  local.tree[0].title='旧名称';
  assert.deepEqual(nextNative(local,target,{a:'site'}).op,{action:'update',title:'新名称',id:'a'});
});

test('任何写入前校验整份映射，即使首项待创建也拒绝后续的结构歧义',()=>{
  const local=snap(book('a'),book('b'));
  const target=[book('C'),book('A'),book('B')];
  for(const map of [null,[],{},new Map(),{a:'A',b:'A'},{a:'A',b:'root'},{a:'A',c:'B'},
    {a:'A',b:'B',c:'C'},{a:'A',b:''},Object.create({a:'A',b:'B'})])
    assert.throws(()=>nextNative(local,target,map));
  const valid={a:'A',b:'B'};
  for(const bad of [null,[dir('B')],[...target,book('A')],[book('root')],[{id:'Z',title:'不完整'}],
    [...target,{...dir('z'),url:'https://example.com/'}],[...target,{...book('z'),url:'javascript:0'}]])
    assert.throws(()=>nextNative(local,bad,valid));
  assert.throws(()=>nextNative(snap(book('a'),book('a')),[],valid));
  assert.throws(()=>nextNative(snap(dir('bar')),[],{bar:'A'}));
});

test('单步模拟拒绝越界、循环、类型切换和递归删除，保持原快照不变',()=>{
  const local=snap(dir('a',[dir('b',[book('c')])]));
  const original=structuredClone(local);
  for(const op of [
    {action:'move',id:'a',parentId:'b',index:0},
    {action:'move',id:'c',parentId:'c',index:0},
    {action:'move',id:'c',parentId:'bar',index:2},
    {action:'move',id:'a',parentId:'bar',index:1},
    {action:'update',id:'a',title:'改名',url:'https://example.org/'},
    {action:'remove',id:'bar'},{action:'remove',id:'a'},{action:'remove',id:'?'},
    {action:'removeTree',id:'c'},{action:'create',title:'新目录',parentId:'c',index:0}
  ])assert.throws(()=>expectedAfter(local,op,'new'));
  const create={action:'create',title:'新目录',parentId:'a',index:0};
  for(const id of ['bar','a','b',null,2,''])assert.throws(()=>expectedAfter(local,create,id));
  assert.deepEqual(local,original);
});

test('模拟时保留根和既有节点的身份校验信息，新项等待 API 回读',()=>{
  const local={...snap(dir('a'),book('b')),guards:[['bar',null,true],['a',10,false],['b',20,false]]};
  const {local:final}=project(local,[book('B'),dir('C')],{a:'A',b:'B'});
  assert.deepEqual(final.guards,[['bar',null,true],['b',20,false],['new-1',null,null]]);
});

test('跨端投影重放后反向采集没有新增加密事件或书签副本',async()=>{
  const key=await importKey(crypto.getRandomValues(new Uint8Array(32)));
  const initial=snap(dir('a',[book('b'),book('c')]),book('d'));
  const files=await pack(key,await seed(initial.tree));
  const start=(await materialize(key,files)).tree;
  const chrome=project(snap(),start,{});
  const edit=snap(book('d','改名'),dir('e',[book('c'),book('f','新增')],'新目录'));
  const edge=await capture(key,files,initial,edit,{a:'s.0',b:'s.0.0',c:'s.0.1',d:'s.1'});
  const after=(await materialize(key,edge.files)).tree;
  const applied=project(chrome.local,after,chrome.mapping);
  const feedback=await capture(key,edge.files,applied.local,applied.local,applied.mapping);
  assert.deepEqual(feedback.files,edge.files);
  assert.deepEqual(feedback.summary,{created:0,updated:0,moved:0,removed:0});
});
