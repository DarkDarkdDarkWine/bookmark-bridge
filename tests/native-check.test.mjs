import test from 'node:test';
import assert from 'node:assert/strict';
import {selfCheck} from '../google/native-check.mjs';

function fixture() {
  const root={id:'0',title:'',children:[]},writes=[];
  const nodes=new Map([['0',root]]);
  let serial=0;
  function add(parentId,index,title,url) {
    const id=String(++serial);
    const node={id,parentId,title,dateAdded:serial,syncing:true,...(url?{url}:{children:[]})};
    nodes.get(parentId).children.splice(index,0,node);
    nodes.set(id,node);
    return node;
  }
  const bar=add('0',0,'书签栏');
  bar.folderType='bookmarks-bar';
  const other=add('0',1,'其他书签');
  other.folderType='other';
  add('1',0,'书签桥自测 旧目录');
  add('1',1,'示例','https://example.org/self-check?test=1#one');
  add('2',0,'资料');
  function detach(id) {
    const node=nodes.get(id),list=nodes.get(node.parentId).children;
    list.splice(list.indexOf(node),1);
    return node;
  }
  const api={
    async getTree(){return [structuredClone(root)];},
    async create({parentId,index,title,url}) {
      const node=add(parentId,index,title,url);
      writes.push(['create',node.id]);
      return structuredClone(node);
    },
    async update(id,data) {
      writes.push(['update',id]);
      Object.assign(nodes.get(id),data);
    },
    async move(id,{parentId,index}) {
      writes.push(['move',id]);
      const node=detach(id);
      node.parentId=parentId;
      nodes.get(parentId).children.splice(index,0,node);
    },
    async remove(id) {
      writes.push(['remove',id]);
      assert(!nodes.get(id).children?.length);
      detach(id);
      nodes.delete(id);
    }
  };
  return {api,writes,bar,add};
}

test('原生自测离线运行且只写自己的临时目录，成功恢复完全相同的快照',async t=>{
  const {api,writes}=fixture();
  const original=await api.getTree(),fetch=t.mock.method(globalThis,'fetch',async()=>assert.fail('禁止联网'));
  assert.match(await selfCheck(api),/原生自测通过/);
  assert.deepEqual(await api.getTree(),original);
  assert.equal(fetch.mock.callCount(),0);
  const created=new Set();
  for(const [action,id] of writes) {
    if(action==='create')created.add(id);
    else assert(created.has(id));
    if(action==='remove')created.delete(id);
  }
  assert.deepEqual(new Set(writes.map(x=>x[0])),new Set(['create','move','update','remove']));
  assert.equal(created.size,0);
});

test('自测目录被改名、加入用户项目或外部书签变化时立即停止且不回滚不确定项',async()=>{
  for(const mode of ['rename','insert','outside']) {
    const {api,writes,bar,add}=fixture();
    const original=api.update;
    api.update=async(...args)=>{
      await original(...args);
      const home=bar.children.at(-1);
      if(mode==='rename')home.title='我的文件夹';
      if(mode==='insert')add(home.id,0,'我的书签','https://example.org/user');
      if(mode==='outside')bar.children[0].title='我的目录';
    };
    await assert.rejects(selfCheck(api),/已停止写入.*书签桥自测/);
    assert.equal(writes.at(-1)[0],'update');
    assert(!writes.some(w=>w[0]==='remove'));
    assert(JSON.stringify(await api.getTree()).includes('我的'));
  }
});

test('原生自测在无法唯一确定书签栏时不写入',async()=>{
  const {api,writes,add}=fixture();
  add('0',2,'第二个书签栏').folderType='bookmarks-bar';
  await assert.rejects(selfCheck(api));
  assert.equal(writes.length,0);
});
