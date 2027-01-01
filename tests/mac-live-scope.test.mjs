import test from 'node:test';
import assert from 'node:assert/strict';
import {selectLive} from '../mac/live-scope.mjs';
import {makeScope} from '../mac/scope.mjs';
import {readCurrent} from '../extension/audit-data.mjs';
import {checkScope,generateKey,seal,unseal} from '../mac/packet.mjs';

const book=(id,title,url,parentId='1')=>({id,parentId,title,url,dateAdded:23});
const folder=(id,title,...children)=>({id,parentId:'1',title,children,dateAdded:42});
const raw=()=>[{id:'0', children:[
  {id:'1',folderType:'bookmarks-bar',syncing:true,title:'收藏夹栏',children:[
    folder('10','参考',book('20','甲','https://example.test/a','10')),
    book('11','笔记','https://example.test/notes'),
    folder('12','笔记',book('31','资料','https://example.test/files','12')),
    folder('13','参考',book('21','乙','https://skip.test/b','13'))
  ]},
  {id:'2',folderType:'other',syncing:false,title:'其他收藏夹',children:[book('22','其他','https://skip.test/c','2')]}
]}];
async function fixture() {
  const roots=raw(),scope=await makeScope(readCurrent(roots),[0,1,2]);
  const live=await selectLive(roots,scope);
  return {...live,scope,roots};
}
test('同名书签和文件夹都保留，绑定后不因新顶层项目和同名目录换序选错来源',async()=>{
  const {roots,binding,tree}=await fixture();
  assert.equal(tree.length,1);
  assert.deepEqual(tree[0].children.map(n=>n.title),['参考','笔记','笔记']);
  assert.doesNotMatch(JSON.stringify(tree),/skip\.test/);
  const bar=roots[0].children[0].children;
  bar[0].children.push(book('40','新增','https://example.test/new','10'));
  bar.unshift(bar.pop(),book('33','插入','https://skip.test/d'));
  const next=await selectLive(roots,null,binding);
  assert.match(JSON.stringify(next.tree),/example\.test\/new/);
  assert.doesNotMatch(JSON.stringify(next.tree),/skip\.test/);
});
test('范围文件缺失、改名、节点重建、根切换、同名替换都不退回全库',async()=>{
  const {scope,binding}=await fixture();
  await assert.rejects(selectLive(raw(),null));
  for(const change of [
    bar=>bar.children.shift(),bar=>bar.children[0].id='44',bar=>bar.children[0].dateAdded++,
    bar=>bar.children[1].url='https://skip.test/b',bar=>bar.children[2].title='改名',
    bar=>bar.syncing=false,bar=>bar.id='44',bar=>bar.children.push(bar.children[0]),
  ]){
    const roots=raw();change(roots[0].children[0]);
    await assert.rejects(selectLive(roots,scope,binding));
  }
  await assert.rejects(selectLive(raw(),await makeScope(readCurrent(raw()),[3]),binding));
});
test('范围标识在密文中校验，旧版全量快照或换范围不能接收',async()=>{
  const {binding,tree}=await fixture(),key=generateKey();
  const packet=await unseal(await seal(tree,key,1,binding.scopeId),key);
  checkScope(binding.scopeId,packet);
  const old=await unseal(await seal(readCurrent(raw()),key),key);
  assert.throws(()=>checkScope(binding.scopeId,old));
  assert.throws(()=>checkScope('0'.repeat(64),packet));
  assert.throws(()=>checkScope(binding.scopeId,{...packet,tree:readCurrent(raw())}));
});
