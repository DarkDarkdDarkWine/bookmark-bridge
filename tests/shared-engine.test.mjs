import test from 'node:test';
import assert from 'node:assert/strict';
import {importKey,digest,plan,materialize,pack,seed,encrypt,decrypt} from '../shared/public/engine.mjs';
import {stageLocal,empty,reconcile,backupText,readBackup} from '../shared/public/store.mjs';

const sample=[{title:'文档',children:[{title:'同名',url:'https://one.example/a?x=2#read'},{title:'同名',url:'https://two.example/'}]},
  {title:'其他',children:[]},{title:'常用',url:'https://three.example/'}];
async function fixture() {
  const key=await importKey(crypto.getRandomValues(new Uint8Array(32)));
  const files=await pack(key,await seed(sample));
  const data={...empty(),files};
  const map=new Map();
  const remote={
    put:async(name,text)=>{if(!map.has(name))map.set(name,text);},
    list:async()=>Array.from(map,([name])=>({name,id:name,etag:'1'})).reverse(),
    get:async id=>map.get(id)
  };
  return {key,data,map,remote};
}
async function entry(data,key,title,url,parentId='root') {
  const m=await materialize(key,data.files);
  const input={title,url,parentId,revision:m.revision};
  const {token}=await plan(m,input);
  return stageLocal(data,key,{...input,token});
}
function plain(node) {
  const {id,...rest}=node;
  if(node.children)rest.children=node.children.map(plain);
  return rest;
}
test('三个独立接收端可离线并发添加，顺序收敛，再同步不上传副本，不改初始树',async()=>{
  const {key,data,map,remote}=await fixture();
  const a=await reconcile(data,key,remote,{joining:true});
  const b=await reconcile(empty(),key,remote,{joining:true});
  const c=await reconcile(empty(),key,remote,{joining:true});
  assert.deepEqual((await materialize(key,c.files)).tree.map(plain),sample);
  let clients=await Promise.all([a,b,c].map((d,i)=>entry(d,key,'点击 '+i,'https://sample.example/'+i,'s.0')));
  for(let i of [2,1,0]) clients[i]=await reconcile(clients[i],key,remote);
  clients=await Promise.all(clients.map(d=>reconcile(d,key,remote)));
  const views=await Promise.all(clients.map(d=>materialize(key,d.files)));
  assert(views.every(m=>m.revision===views[0].revision));
  assert.deepEqual(views[0].tree,views[2].tree);
  assert.equal(views[1].tree[0].children.length,5);
  assert.equal(views[0].urls.size,6);
  assert.equal(views[0].recent.length,3);
  assert.equal(map.size,4);
  assert(!JSON.stringify([...map]).includes('sample.example'));
  for (const d of clients)await reconcile(d,key,{...remote,get:assert.fail,put:assert.fail});
  assert.equal(map.size,4);
});
test('并发创建同一目录仍能挂接双方新增；精确重复只显示一次，同址异名保留并提示',async()=>{
  const {key,data}=await fixture();
  async function local(title) {
    const d=await entry(data,key,'阅读');
    return entry(d,key,title,'https://read.example/',(await materialize(key,d.files)).tree.at(-1).id);
  }
  const [a,b,c]=await Promise.all(['甲','甲','乙'].map(local));
  const one=await materialize(key,{...a.files,...b.files,...c.files});
  const two=await materialize(key,{...c.files,...b.files,...a.files});
  assert.deepEqual(one.tree,two.tree);
  assert.equal(one.tree.length,4);
  assert.equal(one.tree.at(-1).children.length,2);
  assert.equal(one.issues.length,1);
  assert.match(one.issues[0],/同名或网址相同，已分别保留/);
  assert.doesNotMatch(one.issues[0],/并发|冲突/);
});
test('同网址、同目录重名、旧预览、无效链接、过期目录都不会提交',async()=>{
  const {key,data}=await fixture();
  for(const [t,u,p] of [
    ['同名','https://new.example/','s.0'],['新名','https://two.example','root'],
    ['目录','javascript:alert(1)'],['空','https://u@example.org/'],['测试',undefined,'s.2'],
    ['测试',undefined,'gone'],['其他'],['\u0001','https://four.example/']
  ])await assert.rejects(entry(data,key,t,u,p));
  const m=await materialize(key,data.files), draft={title:'新',url:'https://four.example/',parentId:'root',revision:m.revision};
  const token=(await plan(m,draft)).token;
  await assert.rejects(stageLocal(data,key,{...draft,token,title:'已修改'}),/预览/);
  const d=await stageLocal(data,key,{...draft,token});
  await assert.rejects(stageLocal(d,key,{...draft,token}),/更新/);
});
test('云端缺失或文件改变时不删除、本机保留；断线重放和错误密钥',async()=>{
  const {key,data,remote,map}=await fixture();
  await assert.rejects(reconcile(data,key,{...remote,put:async(n,t)=>{await remote.put(n,t);throw Error('断线');}}),/断线/);
  const a=await reconcile(data,key,{...remote,put:assert.fail});
  assert.equal(map.size,1);
  const different=await importKey(crypto.getRandomValues(new Uint8Array(32)));
  await assert.rejects(reconcile(empty(),different,remote),/密钥/);
  await assert.rejects(reconcile(data,key,remote,{joining:true}),/已有/);
  const d=await entry(a,key,'离线','https://offline.example/');
  await assert.rejects(reconcile(d,key,{...remote,list:async()=>[],put:assert.fail}),/未在云端/);
  await assert.rejects(reconcile(d,key,{...remote,list:async()=>[ {...(await remote.list())[0],etag:'2'} ],get:async()=>'damaged',put:assert.fail}),/校验/);
  assert.equal((await materialize(key,d.files)).urls.size,4);
});
test('加密备份回读与恢复，不接受删减或混入其他库的文件',async()=>{
  const {key,data,remote}=await fixture();
  const a=await entry(data,key,'记录','https://four.example/');
  const copy=await backupText(key,a.files);
  assert(!copy.includes('记录')&&!copy.includes('four.example'));
  const files=await readBackup(key,copy);
  assert.deepEqual(files,a.files);
  const restored=await reconcile({...empty(),files},key,remote,{joining:true});
  assert.deepEqual(restored.files,a.files);
  const partial=JSON.parse(copy); delete partial.files[Object.keys(partial.files).at(-1)];
  await assert.rejects(readBackup(key,JSON.stringify(partial)),/不完整/);
  const foreign=await pack(key,await seed(sample.slice(1)));
  await assert.rejects(materialize(key,{...files,...foreign}),/其他收藏库/);
  const auth=await encrypt(key,{dummy:true},'auth');
  await assert.rejects(decrypt(key,auth,'event'));
  await assert.rejects(materialize(key,{['bb-'+await digest(auth)+'.json']:auth}));
});
test('同时从两个不同初始库建库，只有先创建的一方获得续传资格',async()=>{
  const {remote,data,key,map}=await fixture();
  const b={...empty(),files:await pack(key,await seed(sample.slice(0,1)))};
  let calls=0;
  const racing={...remote,list:async()=>++calls<=2?[]:remote.list()};
  const joined=await Promise.allSettled([data,b].map(d=>reconcile(d,key,racing,{joining:true})));
  assert.equal(joined.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(joined.filter(x=>x.status==='rejected').length,1);
  assert.equal(map.size,1);
  const joined2=await reconcile(empty(),key,remote,{joining:true});
  assert.deepEqual(joined2.files,joined.find(x=>x.status==='fulfilled').value.files);
});
test('初始上传未回读成功不记待发送状态，重连账户或云盘变化不自动补发',async()=>{
  const {remote,data,key}=await fixture();
  const checkpoint=async()=>assert.fail('建库未确认，不得留下自动补发队列');
  await assert.rejects(reconcile(data,key,{...remote,get:async()=>{throw Error('test interrupted');}},{joining:true,checkpoint}),/interrupted/);
  const added=await entry(await reconcile(empty(),key,remote,{joining:true}),key,'其他收藏','https://offline.example/');
  await assert.rejects(reconcile(added,key,{...remote,put:assert.fail,list:async()=>[]}),/未在云端/);
  await assert.rejects(reconcile(added,key,{...remote,put:assert.fail,list:async()=>[ {...(await remote.list())[0],id:'other-account'} ]}),/身份已变化/);
});
