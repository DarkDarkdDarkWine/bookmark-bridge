import test from 'node:test';
import assert from 'node:assert/strict';
import {activate,previewBinding,collect,project,reviewBatch,beforeFiles} from '../google/native.mjs';
import {materialize,importKey} from '../shared/public/engine.mjs';
import {initialFiles} from '../shared/public/store.mjs';
function browser(seed,offset=50) {
  let id=offset;
  const nodes=new Map(),writes=[];
  function make({title,children,url},key=String(++id)) {
    const n={id:key,title,dateAdded:+key+100,syncing:true};
    if(url)n.url=url; else n.children=children.map(x=>make(x));
    nodes.set(key,n);return n;
  }
  const bar=make({title:'书签栏',children:seed},'1');
  const other=make({title:'其他',children:[]},'2');
  const mobile=make({title:'移动',children:[]},'3');
  const root={id:'0',title:'',children:[bar,other,mobile]};
  const refresh=(n=root)=>{n.children?.forEach((k,i)=>{k.parentId=n.id;k.index=i;refresh(k);});};
  refresh();
  const api={
    async getTree(){refresh();return [structuredClone(root)];},
    async create({title,url,parentId,index}){
      const n=make({title,url,children:[]});writes.push('create');
      nodes.get(parentId).children.splice(index,0,n);refresh();return structuredClone(n);
    },
    async move(id,{parentId,index}){
      writes.push('move');const n=nodes.get(id);
      if(n.parentId===parentId&&n.index<index)index--;
      nodes.get(n.parentId).children.splice(n.index,1);nodes.get(parentId).children.splice(index,0,n);refresh();
    },
    async update(id,data){writes.push('update');Object.assign(nodes.get(id),data);},
    async remove(id){
      writes.push('remove');const n=nodes.get(id);assert(!n.children?.length);
      nodes.get(n.parentId).children.splice(n.index,1);nodes.delete(id);refresh();
    }
  };
  return {api,bar,other,mobile,root,writes};
}
const save=async()=>{};
const seed=Array.from({length:7},(_,i)=>({title:'项目'+i,url:'https://example.org/'+i}));
async function fixture() {
  const key=await importKey(new Uint8Array(32).fill(4)),files=await initialFiles(key,seed);
  const data={files,confirmed:Object.fromEntries(Object.keys(files).map(n=>[n,true]))};
  const state={key,data,urlDigest:'mock',pair:true,sandbox:false};
  const a=browser(seed),b=browser(seed,80);
  async function link(s,api) {
    const {token}=await previewBinding(s,api);
    await activate(s,api,token,save);
  }
  const A=structuredClone(state),B=structuredClone(state);
  await link(A,a.api);await link(B,b.api);
  const receive=async()=>{
    Object.assign(B.data.files,A.data.files);
    await project(B,b.api,save);
  };
  const push=async()=>{await collect(A,a.api,save);await receive();};
  return {a,b,A,B,push,receive,state,link};
}
test('初次预览拒绝不匹配、预览后改动和错误关联，无原生写入',async()=>{
  const {a,b,A,B,state}=await fixture();
  const p=await previewBinding(state,a.api);
  assert.match(p.info,/一致/);
  a.bar.children[0].title='另一名称';
  assert.equal((await previewBinding(state,a.api)).blocked,true);
  await assert.rejects(activate(state,a.api,p.token,save));
  assert(!state.native);
  assert.equal(a.writes.length+b.writes.length,0);
  assert(!JSON.stringify([A,B]).includes('example.org'));
});
test('其他书签与移动收藏按需建立并在两端跨根来回移动，无额外文件夹或重传',async()=>{
  const {a,b,A,B,push}=await fixture();
  await a.api.create({parentId:'3',index:0,title:'手机新增',url:'https://example.org/mobile'});
  await push();
  assert.equal(b.mobile.children[0].title,'手机新增');
  assert.equal(b.bar.children.length,7);
  await a.api.move(a.mobile.children[0].id,{parentId:'2',index:0});
  await push();
  assert.equal(b.other.children[0].title,'手机新增');
  assert(!b.mobile.children.length);
  await a.api.move(a.other.children[0].id,{parentId:'1',index:1});
  await push();
  assert.equal(b.bar.children[1].title,'手机新增');
  const before=Object.keys(A.data.files);
  await collect(B,b.api,save);await push();
  assert.deepEqual(Object.keys(B.data.files),before);
  assert.deepEqual(b.writes,['create','move','move']);
});
test('空设备可下载跨根的云库，不上传空树',async()=>{
  const {a,A,state,link}=await fixture();
  await a.api.create({parentId:'2',index:0,title:'其他项目',url:'https://example.org/m'});
  await collect(A,a.api,save);
  state.data.files=A.data.files;
  state.data.confirmed=Object.fromEntries(Object.keys(state.data.files).map(n=>[n,true]));
  const c=browser([]);
  await link(state,c.api);await collect(state,c.api,save);
  assert.equal(c.bar.children.length,7);
  assert.equal(c.other.children[0].title,'其他项目');
  assert.deepEqual(c.writes,Array(8).fill('create'));
});
test('批量删除双方需分别预览，过期确认无效，可读取写前备份',async()=>{
  const {a,b,A,B,receive}=await fixture();
  a.bar.children.splice(0,5);
  await assert.rejects(collect(A,a.api,save),/批量/);
  const old=await reviewBatch(A,a.api);
  assert.equal(old.count,5);
  a.bar.children.splice(0,1);
  await assert.rejects(collect(A,a.api,save,old.token),/批量/);
  const ok=await reviewBatch(A,a.api);
  await collect(A,a.api,save,ok.token);
  assert.equal((await materialize(A.key,beforeFiles(A))).tree.length,7);
  await assert.rejects(receive(),/批量/);
  assert.equal(b.writes.length,0);
  const review=await reviewBatch(B,b.api);
  assert.equal(review.titles.length,6);
  await project(B,b.api,save,review.token);
  assert.equal(b.writes.length,6);
  assert.equal((await materialize(B.key,beforeFiles(B))).tree.length,7);
});
test('原生创建已经生效但扩展被中断，唤醒后按写入意图核对、无重复创建',async()=>{
  const {a,b,A,B}=await fixture();
  await a.api.create({parentId:'1',index:0,title:'新增',url:'https://example.org/seed'});
  await collect(A,a.api,save);Object.assign(B.data.files,A.data.files);
  let persisted;
  await assert.rejects(project(B,b.api,async s=>{
    if(b.writes.length)throw Error('模拟进程中断');
    persisted=structuredClone(s);
  }),/模拟进程/);
  await collect(persisted,b.api,save);
  await project(persisted,b.api,save);
  assert.equal(b.bar.children.length,8);assert.deepEqual(b.writes,['create']);
});
test('原生 ID 复用和账号根消失都不能推断成删除',async()=>{
  const {a,A}=await fixture();
  a.bar.children[0].dateAdded++;
  await assert.rejects(collect(A,a.api,save),/身份/);
  a.root.children.pop();
  await assert.rejects(collect(A,a.api,save),/身份/);
  assert.equal(Object.keys(A.data.files).length,1);
});
