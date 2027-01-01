import test from 'node:test';
import assert from 'node:assert/strict';
import {capture} from '../google/native-diff.mjs';
import {importKey,seed,pack,materialize,plan,addition} from '../shared/public/engine.mjs';

const book=(id,title=id,url='https://example.org/'+id)=>({id,title,url});
const folder=(id,...children)=>({id,title:id,children});
const snap=(...tree)=>({rootId:'1',tree});
const noChange={created:0,updated:0,moved:0,removed:0};
async function fixture(before) {
  const key=await importKey(crypto.getRandomValues(new Uint8Array(32)));
  const mapping={};
  function convert(tree,base='s') {
    return tree.map(({id,title,url,children},i)=>{
      const cloud=mapping[id]=base+'.'+i;
      return children?{title,children:convert(children,cloud)}:{title,url};
    });
  }
  const files=await pack(key,await seed(convert(before.tree)));
  const run=(after,old=before,ids=mapping)=>capture(key,files,old,after,ids);
  return {key,files,mapping,run,before};
}
async function verify(f,after,summary){
  const pristine=structuredClone([f.files,f.before,after,f.mapping]);
  const result=await f.run(after);
  assert.deepEqual([f.files,f.before,after,f.mapping],pristine);
  assert.deepEqual(result.summary,{...noChange,...summary});
  const {files,mapping}=result;
  const replay=await materialize(f.key,Object.fromEntries(Object.entries(files).reverse()));
  assert.deepEqual(replay.disputes,[]);
  const rename=nodes=>nodes.map(({id,title,url,children})=>children?
    {id:mapping[id],title,children:rename(children)}:{id:mapping[id],title,url});
  assert.deepEqual(replay.tree,rename(after.tree));
  assert.equal(Object.keys(mapping).length,replay.index.size-1);
  const next=await capture(f.key,files,after,after,mapping);
  assert.deepEqual(next,{files,mapping,summary:noChange});
  return {...result,replay};
}

test('原生镜像完全一致时不产生事件，已有的同名同址项目各自保留 ID',async()=>{
  const before=snap(folder('F',book('a'),book('b','a',book('a').url)));
  const f=await fixture(before);
  const {files}=await verify(f,before,{});
  assert.deepEqual(files,f.files);
  const {mapping}=await verify(f,snap(folder('F',book('b','a',book('a').url))),{removed:1});
  assert.equal(mapping.b,'s.0.1');
});
test('同 URL 改名和同址新增保留不同身份，完整保留参数、片段和名称空格',async()=>{
  const url='https://example.org/read?a=x%20y&b=1#here';
  const f=await fixture(snap(book('a'),folder('F',book('b','原名',url))));
  const after=snap(book('a',' 原名 ',url),folder('F',book('b','改名',url),book('c','原名',url)),book('d','原名',url));
  const {mapping,files}=await verify(f,after,{created:2,updated:2});
  assert.equal(mapping.a,'s.0');
  assert.equal(new Set(Object.values(mapping)).size,5);
  assert(!JSON.stringify(files).includes('example.org'));
});
test('被删目录内移出的书签先改名并迁出，回收站只包含真正消失的后代',async()=>{
  const f=await fixture(snap(folder('old',book('a'),folder('sub',book('b'),book('c'))),book('x')));
  const r=await verify(f,snap(folder('new',book('b','重命名'),book('y')),book('x')),
    {created:2,updated:1,moved:1,removed:4});
  assert.equal(r.mapping.b,'s.0.1.0');
  assert.equal(r.replay.trash.length,1);
  assert.equal(r.replay.trash[0].books,2);
});
test('目录关系倒置、新建后插入、重排和跨目录移动均收敛',async()=>{
  const f=await fixture(snap(folder('a',folder('b',book('c')),book('d')),folder('e'),book('x')));
  const after=snap(folder('b',book('z'),folder('a',book('d')),book('c')),folder('e',book('x')));
  const result=await verify(f,after,{created:1,moved:3});
  assert.equal(result.mapping.a,'s.0');
  assert.equal(result.mapping.b,'s.0.0');
});
test('拖动一项到末尾只产生一次移动。新建在最前不会把后续每项计为移动',async()=>{
  const items=Array.from({length:30},(_,i)=>book('a'+i));
  const f=await fixture(snap(...items));
  const moved=await verify(f,snap(...items.slice(1),items[0]),{moved:1});
  assert.equal(Object.keys(moved.files).length,2);
  await verify(f,snap(book('new'),...items),{created:1});
});
test('不接受遗漏、ID 类型复用、顺序错位、换根、重复 ID 或重建 ID',async()=>{
  const f=await fixture(snap(book('a'),book('b')));
  const old=f.before;
  await assert.rejects(f.run(old,old,{a:'s.0'}),/映射|基线/);
  await assert.rejects(f.run(old,old,{...f.mapping,c:'s.2'}),/映射|基线/);
  await assert.rejects(f.run(old,old,{a:'s.0',b:'s.0'}),/映射|基线/);
  await assert.rejects(f.run(old,snap(book('b'),book('a'))),/映射|基线/);
  await assert.rejects(f.run(old,snap(book('a','错名'),book('b'))),/映射|基线/);
  await assert.rejects(f.run(old,snap(book('a','a','https://example.org/other'),book('b'))),/映射|基线/);
  await assert.rejects(f.run({...old,rootId:'another'}),/根|范围/);
  await assert.rejects(f.run(snap(folder('a'),book('b'))),/类型/);
  await assert.rejects(f.run(snap(book('a'),book('a'))),/标识|重复/);
  await assert.rejects(f.run(snap(book('other','a',book('a').url),book('b'))),/标识|重建/);
  await assert.rejects(f.run(snap(book('a'),book('1'))));
  await assert.rejects(f.run(snap(book('a'),book('__proto__'))));
  await assert.rejects(f.run(snap(book('a'),book('b','b','javascript:alert(1)'))));
});
test('完全相同的新建事件若会被旧引擎折叠则退出，绝不返回多对一映射',async()=>{
  const f=await fixture(snap());
  await assert.rejects(f.run(snap(book('a'),book('b','a',book('a').url))),/合并|相同|映射/);
  assert.equal(Object.keys(f.files).length,1);
});
test('使用基线生成条件删除，不能删除同时被云端修改的子树',async()=>{
  const f=await fixture(snap(folder('foo',book('a')),book('b')));
  const model=await materialize(f.key,f.files);
  const edit={action:'edit',revision:model.revision,id:'s.0.0',title:'远端更改'};
  const token=(await plan(model,edit)).token;
  const remote=await pack(f.key,await addition(model,{...edit,token}));
  const local=await verify(f,snap(book('b')),{removed:2});
  const merged=await materialize(f.key,{...remote,...local.files});
  assert.equal(merged.disputes.length,1);
  assert.equal(merged.tree[0].children[0].title,edit.title);
  assert.equal(merged.trash.length,0);
  await assert.rejects(capture(f.key,{...remote,...f.files},f.before,snap(book('b')),f.mapping),/基线/);
});
test('浏览器自动补足末尾斜杠不回传，不掩盖真正的网址修改',async()=>{
  const f=await fixture(snap(book('u','原始','https://example.org')));
  const local=snap(book('u','原始','https://example.org/'));
  assert.deepEqual((await f.run(local,local)).files,f.files);
  const rename=snap(book('u','新名称','https://example.org/'));
  const renamed=await f.run(rename,local);
  const model=await materialize(f.key,renamed.files);
  assert.equal(model.tree[0].title,'新名称');
  assert.equal(model.tree[0].url,'https://example.org');
  const next=snap(book('u','新名称','https://example.org/?q=1#info'));
  const result=await capture(f.key,renamed.files,rename,next,renamed.mapping);
  assert.equal((await materialize(f.key,result.files)).tree[0].url,next.tree[0].url);
});
test('原生书签全部移入回收站后仍可重放，不以已删除的原生 ID 认领新条目',async()=>{
  const f=await fixture(snap(folder('p',book('a'),book('b')),book('z')));
  const all=await verify(f,snap(),{removed:4});
  assert.equal(all.replay.trash.length,2);
  const fresh=await capture(f.key,all.files,snap(),snap(book('a')),all.mapping);
  assert.notEqual(fresh.mapping.a,'s.0.0');
  assert.equal((await materialize(f.key,fresh.files)).trash.length,2);
});
test('一次跨目录拖动伴随改名改址只产生一笔条件变更',async()=>{
  const f=await fixture(snap(folder('p',book('x')),folder('q',book('y'),book('z'))));
  const after=snap(folder('p'),folder('q',book('y'),book('x','新名称','https://example.org/new'),book('z')));
  const result=await verify(f,after,{updated:1,moved:1});
  assert.equal(Object.keys(result.files).length,2);
});
test('固定种子的复合树变化可以重放，重复采集不再追加记录',async()=>{
  let state=202709;
  const pick=n=>{state=(1664525*state+1013904223)>>>0;return Math.floor(n*state/(2**32));};
  function draw() {
    const remaining=Array.from({length:12},(_,i)=>i).filter(()=>pick(6)!==0);
    const tree=[],parents=[tree];
    while(remaining.length) {
      const [i]=remaining.splice(pick(remaining.length),1),id='n'+i;
      const item=i%2?book(id):folder(id);
      if(!pick(4))item.title+='变更';
      parents[pick(parents.length)].push(item);
      if(item.children)parents.push(item.children);
    }
    return snap(...tree);
  }
  for(let i=0;i<20;i++) {
    const f=await fixture(draw()),after=draw();
    const result=await f.run(after);
    const replay=await capture(f.key,result.files,after,after,result.mapping);
    assert.deepEqual(replay,{...result,summary:noChange});
  }
});
