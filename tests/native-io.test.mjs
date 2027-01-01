import test from 'node:test';
import assert from 'node:assert/strict';
import {applyForest,applyNative,readForest,readNative} from '../google/native-io.mjs';

const bar={kind:'bar'},folder={kind:'folder',id:'10'};
function fixture() {
  const nodes=new Map(),writes=[];
  function index(parent) {
    parent.children?.forEach((n,i)=>{n.parentId=parent.id;n.index=i;});
  }
  function node(id,title,children,folderType) {
    const n={id,title,dateAdded:Number(id)+10,syncing:true};
    if(folderType)n.folderType=folderType;
    if(Array.isArray(children)){n.children=children;index(n);}
    else n.url=children;
    nodes.set(id,n);
    return n;
  }
  const root=node('0','',[
    node('1','栏',[
      node('10','测试',[node('11','甲','https://example.org/a?b=1#c'),node('12','乙','https://example.org/a?b=1#c')]),
      node('13','丙',[]),node('14','丁','https://example.org/d')
    ],'bookmarks-bar'),
    node('2','其他',[node('21','其他项目','https://other.example/')],'other'),
    node('3','移动',[],'mobile'),
    node('4','由组织管理',[],'managed')
  ]);
  nodes.get('4').unmodifiable='managed';
  const get=id=>nodes.get(id);
  let next=50;
  function detach(id) {
    const n=get(id),parent=get(n.parentId);
    parent.children.splice(n.index,1);
    index(parent);
  }
  function insert(n,parentId,at) {
    const parent=get(parentId);
    parent.children.splice(at,0,n);
    index(parent);
    return structuredClone(n);
  }
  const api={
    async getTree(){return [structuredClone(root)];},
    async create({title,url,parentId,index}){
      writes.push('create');
      return insert(node(String(next++),title,url??[]),parentId,index);
    },
    async move(id,{parentId,index}) {
      writes.push('move');
      const n=get(id);
      if(n.parentId===parentId&&n.index<index)index--;
      detach(id);
      return insert(n,parentId,index);
    },
    async update(id,data) {
      writes.push('update');
      return structuredClone(Object.assign(get(id),data));
    },
    async remove(id) {
      writes.push('remove');
      assert(!get(id).children?.length);
      detach(id);nodes.delete(id);
    }
  };
  return {api,root,get,writes};
}
test('原生范围只读取指定可写根，保留同址、原始顺序和 ID 身份，不依赖本地化名称',async()=>{
  const {api,get,root}=fixture();
  const s=await readNative(api,folder);
  assert.deepEqual(s,{rootId:'10',tree:[{id:'11',title:'甲',url:'https://example.org/a?b=1#c'},
    {id:'12',title:'乙',url:'https://example.org/a?b=1#c'}],guards:[['10',20,true],['11',21,true],['12',22,true]]});
  assert.equal((await readNative(api,bar)).rootId,'1');
  assert.equal((await readNative(api,{kind:'other'})).rootId,'2');
  assert.deepEqual((await readNative(api,{kind:'mobile'})).tree,[]);
  assert.deepEqual(Object.keys(await readForest(api)),['bar','other','mobile']);
  root.children.splice(2,1);
  assert.deepEqual(Object.keys(await readForest(api)),['bar','other']);
  await assert.rejects(readNative(api,{kind:'mobile'}));
  delete get('1').folderType;delete get('2').folderType;
  assert.equal((await readNative(api,bar)).rootId,'1');
  assert.deepEqual(Object.keys(await readForest(api)),['bar','other']);
});
test('拒绝歧义、托管、系统根冒充测试文件夹、父子关系破损和重号',async()=>{
  for(const id of ['0','1','2','3','4','11','ghost']){
    await assert.rejects(readNative(fixture().api,{kind:'folder',id}));
  }
  for(const mutate of [
    f=>{f.get('2').folderType='bookmarks-bar';},
    f=>{f.get('11').parentId='2';},
    f=>{f.get('11').index=5;},
    f=>{f.get('11').unmodifiable='managed';},
    f=>{f.get('10').folderType='other';},
    f=>{f.get('1').unmodifiable='managed';},
    f=>{f.get('21').id='10';},
    f=>{f.get('11').syncing=false;},
    f=>{delete f.get('10').children;}
  ]){
    const f=fixture();
    mutate(f);
    await assert.rejects(readForest(f.api));
    await assert.rejects(readNative(f.api,bar));
  }
  const f=fixture();f.get('1').unmodifiable='managed';
  await assert.rejects(readNative(f.api,folder));
});
test('原生逐步创建、调整位置、修改、移除，验证同父右移和同网址不同 ID',async()=>{
  const {api,writes,get}=fixture();
  let last=await readNative(api,folder);
  const step=async op=>{last=await applyNative(api,folder,last,op);};
  await step({action:'create',parentId:'10',index:1,title:'工具'});
  const id=last.tree[1].id;
  await step({action:'create',parentId:id,index:0,title:'项目',url:'https://example.com'});
  assert.equal(last.tree[1].children[0].url,'https://example.com/');
  await step({action:'update',id:'11',title:'改名'});
  assert.equal(get('11').url,get('12').url);
  await step({action:'move',id:'11',parentId:'10',index:2});
  assert.deepEqual(last.tree.map(n=>n.id),[id,'12','11']);
  await step({action:'move',id:'11',parentId:'10',index:0});
  await step({action:'move',id:'12',parentId:id,index:0});
  await step({action:'update',id:'12',title:'改网址',url:'https://x.example/path?k=s#p'});
  assert.equal(last.tree[1].children[0].url,'https://x.example/path?k=s#p');
  await step({action:'remove',id:'12'});
  await step({action:'remove',id:last.tree[1].children[0].id});
  await step({action:'remove',id});
  assert.equal(last.tree.length,1);
  assert.equal(last.tree[0].id,'11');
  assert.equal(writes.length,10);
});
test('跨根移动保留 ID，不创建或删除任何系统目录',async()=>{
  const {api,writes,get}=fixture();
  let forest=await readForest(api);
  forest=await applyForest(api,forest,{action:'move',id:'10',parentId:'3',index:0});
  assert.equal(forest.mobile.tree[0].children[0].id,'11');
  assert.equal(forest.bar.tree.length,2);
  assert.deepEqual(forest.mobile.guards.map(([id])=>id),['3','10','11','12']);
  forest=await applyForest(api,forest,{action:'move',id:'11',parentId:'2',index:1});
  assert.equal(forest.other.tree[1].id,'11');
  for(const op of [{action:'remove',id:'3'},{action:'move',id:'2',parentId:'1',index:0},
    {action:'update',id:'1',title:'假目录'},{action:'create',title:'新系统根',parentId:'0',index:0}]) {
    await assert.rejects(applyForest(api,forest,op));
  }
  get('3').syncing=get('10').syncing=get('12').syncing=false;
  await assert.rejects(applyForest(api,await readForest(api),{action:'move',id:'11',parentId:'3',index:0}));
  assert.deepEqual(writes,['move','move']);
});
test('写前拒绝跨范围、非空目录、非法网址、无效下标、目录循环、类型转换和错误根',async()=>{
  const {api,writes}=fixture();
  const s=await readNative(api,bar);
  for(const op of [{action:'remove',id:'10'},{action:'remove',id:'2'},{action:'remove',id:'21'},
    {action:'move',id:'12',parentId:'21',index:0},{action:'move',id:'10',parentId:'10',index:0},
    {action:'move',id:'13',parentId:'1',index:3},{action:'move',id:'11',parentId:'10',index:0.5},
    {action:'update',id:'13',title:'目录',url:'https://example.org/'},
    {action:'create',title:'测试',url:'javascript:alert(1)',parentId:'1',index:0},
    {action:'create',title:'测试',url:'https://x:y@example.org/',parentId:'1',index:0},
    {action:'create',title:'测试',parentId:'10',index:-1},{action:'removeTree',id:'10'}]) {
    await assert.rejects(applyNative(api,bar,s,op));
  }
  await assert.rejects(applyNative(api,folder,await readNative(api,folder),{action:'remove',id:'14'}));
  assert.deepEqual(writes,[]);
});
test('复用 ID、账号切换、写前和写后并发变化都会暂停，不继续写第二步',async()=>{
  for(const mutate of [f=>f.get('11').dateAdded++,f=>f.get('10').dateAdded++,
    f=>{f.get('11').title='外部编辑';},f=>{for(const id of ['10','11','12'])f.get(id).syncing=false;}]){
    const f=fixture(),s=await readNative(f.api,folder);
    mutate(f);
    await assert.rejects(applyNative(f.api,folder,s,{action:'remove',id:'11'}));
    assert.deepEqual(f.writes,[]);
  }
  const f=fixture(),s=await readNative(f.api,folder);
  const original=f.api.remove;
  f.api.remove=async id=>{await original(id);f.get('12').title='并发修改';};
  await assert.rejects(applyNative(f.api,folder,s,{action:'remove',id:'11'}),/核对原生书签写入结果/);
  assert.deepEqual(f.writes,['remove']);
  await assert.rejects(applyNative(f.api,folder,s,{action:'remove',id:'11'}));
  assert.deepEqual(f.writes,['remove']);
});
test('上层树变化、重复创建 ID 和原生失败均不会重试或披露原生网址',async()=>{
  const old=fixture(),s=await readForest(old.api);
  old.get('21').title='其他目录刚被编辑';
  await assert.rejects(applyForest(old.api,s,{action:'remove',id:'11'}));
  assert.deepEqual(old.writes,[]);
  const f=fixture();
  const test=await readNative(f.api,folder);
  let calls=0;
  f.api.create=async data=>{calls++;return {...data,id:'21'};};
  await assert.rejects(applyNative(f.api,folder,test,{action:'create',title:'新增',parentId:'10',index:0}));
  assert.equal(calls,1);
  f.api.remove=async()=>{throw Error('https://example.org/private');};
  await assert.rejects(applyNative(f.api,folder,test,{action:'remove',id:'11'}),
    e=>/核对/.test(e.message)&&!e.message.includes('example.org'));
  f.get('11').id='__proto__';
  await assert.rejects(readNative(f.api,folder));
});
test('写前拦截移动至自身后代或过深文件夹',async()=>{
  const {api,get,writes}=fixture();
  let parent=get('13');
  for(let i=2;i<=64;i++) {
    const child={id:'d'+i,parentId:parent.id,index:0,children:[],title:'层'+i};
    parent.children.push(child);parent=child;
  }
  const s=await readNative(api,bar);
  for(const op of [
    {action:'move',id:'13',parentId:'d2',index:0},
    {action:'move',id:'10',parentId:'d63',index:0},
    {action:'create',title:'新文件夹',parentId:'d64',index:0}
  ])await assert.rejects(applyNative(api,bar,s,op));
  assert.deepEqual(writes,[]);
});
