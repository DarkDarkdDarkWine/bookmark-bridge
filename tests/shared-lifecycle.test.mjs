import test from 'node:test';
import assert from 'node:assert/strict';
import {simulation,config,setupClient} from './shared-fixture.mjs';

const source = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<DL><p><DT><H3 PERSONAL_TOOLBAR_FOLDER="true">Bar</H3><DL><p>
  <DT><A HREF="https://example.org/move">需要归档</A>
  <DT><A HREF="https://example.org/start?a=1&amp;b=2#anchor">保持原样</A>
</DL><p></DL><p>`;

function checkView(actual,expected) {
  assert.equal(actual.cloud,'saved');
  assert.equal(actual.revision,expected.revision);
  assert.deepEqual(actual.tree,expected.tree);
  assert.deepEqual(actual.trash,expected.trash);
  assert.deepEqual(actual.disputes,[]);
  assert.equal(actual.conflicts,0);
}

test('三端打包客户端同步嵌套、编辑、移动、排序、回收和恢复，重连及加密备份重放不产生副本',async t=>{
  const sim=simulation(t);
  const clients={
    edge:await setupClient(t,'Chromium'),
    chrome:await setupClient(t,'Chromium'),
    safari:await setupClient(t,'Safari')
  };
  async function connect(name,seed) {
    sim.choose(name);
    const session=await clients[name].setup({...config(),seed});
    return session.complete();
  }
  const initial=await connect('edge',new File([source],'Edge.html'));
  checkView(await connect('chrome'),initial);
  checkView(await connect('safari'),initial);
  assert.equal(sim.stats.writes,1);
  const [move,untouched]=structuredClone(initial.tree);
  assert.equal(untouched.url,'https://example.org/start?a=1&b=2#anchor');

  async function converge(expected) {
    const before=sim.stats.writes,size=sim.cloud.size;
    for(const [name,client] of Object.entries(clients)) {
      sim.choose(name);
      checkView(await client.sync(),expected);
      checkView(await client.sync(),expected);
    }
    assert.equal(sim.stats.writes,before);
    assert.equal(sim.cloud.size,size);
  }

  async function change(name,action,{offline=false,alter}={}) {
    sim.choose(name);
    const client=clients[name],before=await client.getState();
    const writes=sim.stats.writes;
    const input={revision:before.revision,...action};
    const {token}=await client.preview(input);
    assert.ok(token);
    if(alter) {
      await assert.rejects(client.add({...input,token,...alter}));
      assert.deepEqual(await client.getState(),before);
    }
    if(offline)sim.network(false);
    const changed=await client.add({...input,token});
    assert.notEqual(changed.revision,before.revision);
    // add 会排队后台同步。先等当前端完成，避免下一端误接上一次的模拟请求。
    if(offline) {
      assert.equal((await client.sync()).cloud,'pending');
      assert.equal(sim.stats.writes,writes);
      sim.network(true);
    }
    const saved=await client.sync();
    checkView(saved,changed);
    assert.equal(sim.stats.writes,writes+1);
    await assert.rejects(client.add({...input,token}));
    await converge(saved);
    return saved;
  }

  const outer=(await change('edge',{title:'项目',parentId:'root'})).tree.at(-1);
  const inner=(await change('edge',{title:'初稿',parentId:outer.id})).tree.at(-1).children[0];
  const created=await change('edge',{parentId:inner.id,title:'草图',url:'https://example.org/draft'});
  const draft=created.tree.at(-1).children[0].children[0];
  const edited={id:draft.id,title:'新版文档',url:'https://example.org/doc?v=2#intro'};
  const renamed=await change('chrome',{action:'edit',...edited,parentId:inner.id,position:0},
    {alter:{url:'https://example.org/not-reviewed'}});
  assert.deepEqual(renamed.tree.at(-1).children[0].children,[edited]);
  const moved=await change('safari',{action:'edit',...move,parentId:inner.id,position:1},{offline:true});
  assert.deepEqual(moved.tree.at(-1).children[0].children,[edited,move]);
  const reordered=await change('edge',{action:'edit',...move,parentId:inner.id,position:0});
  assert.deepEqual(reordered.tree.at(-1).children[0].children,[move,edited]);
  assert.deepEqual(reordered.tree[0],untouched);

  // 移动到自己的后代会令整棵树不可达，预览阶段就应停止。
  sim.choose('chrome');
  await assert.rejects(clients.chrome.preview({action:'edit',id:outer.id,title:outer.title,
    revision:reordered.revision,parentId:inner.id,position:0}));
  const removed=await change('chrome',{action:'trash',id:outer.id});
  assert.deepEqual(removed.tree,[untouched]);
  assert.equal(removed.trash.length,1);
  const {at,id,title,parentId,position,books,folders}=removed.trash[0];
  assert.ok(at>0);
  assert.deepEqual({id,title,parentId,position,books,folders},
    {id:outer.id,title:outer.title,parentId:'root',position:1,books:2,folders:2});
  const restored=await change('safari',{action:'restore',id:outer.id,parentId:'root',position:0},
    {alter:{position:1}});
  assert.deepEqual(restored.tree,[reordered.tree[1],untouched]);
  assert.deepEqual(restored.trash,[]);

  sim.choose('chrome');
  assert.equal((await clients.chrome.lock()).locked,true);
  checkView(await connect('chrome'),restored);
  await converge(restored);
  const encrypted=await (await clients.safari.backup()).text();
  assert.doesNotMatch(encrypted,/example\.org|新版文档|初稿|synthetic-renew/);
  for(const device of sim.devices.values()) {
    assert.doesNotMatch(JSON.stringify(device),/example\.org|新版文档|初稿|synthetic-renew/);
  }

  await t.test('另建独立空盘恢复加密备份，残缺备份在请求授权前即被拒绝',async next=>{
    const target=simulation(next);
    const recovery=await setupClient(next,'Safari');
    const load=text=>recovery.setup({...config(),seed:new File([text],'backup.bbcloud')});
    const partial=JSON.parse(encrypted);
    delete partial.files[Object.keys(partial.files).at(-1)];
    await assert.rejects(load(JSON.stringify(partial)));
    assert.equal(target.stats.requests,0);
    checkView(await (await load(encrypted)).complete(),restored);
    checkView(await recovery.sync(),restored);
    assert.deepEqual(target.cloud,sim.cloud);
    assert.equal(target.stats.writes,sim.cloud.size);
  });
  await converge(restored);
  assert.equal(sim.stats.writes,sim.cloud.size);

  for (const choice of ['apply','keep']) {
    await t.test('两端离线改名，第三端的冲突决定传播到全部客户端 · '+choice,async()=>{
      const writes=sim.stats.writes;
      const titles=['甲端修改 '+choice,'乙端修改 '+choice];
      sim.network(false);
      for (const [i,name] of ['edge','chrome'].entries()) {
        sim.choose(name);
        const client=clients[name],{revision}=await client.getState();
        const input={action:'edit',revision,id:untouched.id,url:untouched.url,
          title:titles[i],parentId:'root',position:1};
        const {token}=await client.preview(input);
        await client.add({...input,token});
        assert.equal((await client.sync()).cloud,'pending');
      }
      assert.equal(sim.stats.writes,writes);
      sim.network(true);
      for (const name of ['chrome','edge']) {
        sim.choose(name);
        assert.equal((await clients[name].sync()).cloud,'saved');
      }
      sim.choose('safari');
      const pending=await clients.safari.sync();
      assert.equal(pending.disputes.length,1);
      const [dispute]=pending.disputes;
      assert.equal(dispute.canApply,true);
      const current=pending.tree[1].title;
      assert.ok(titles.includes(current));
      const chosen=choice==='keep'?current:titles.find(title=>title!==current);
      const resolved=await change('safari',{action:'resolve',id:dispute.id,choice},
        {alter:{choice:choice==='keep'?'apply':'keep'}});
      assert.deepEqual(resolved.tree,[restored.tree[0],{...untouched,title:chosen}]);
      assert.equal(sim.stats.writes,writes+3);
    });
  }
});
