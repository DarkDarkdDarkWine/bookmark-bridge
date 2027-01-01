import test from 'node:test';
import assert from 'node:assert/strict';
import { bridge } from '../extension/bridge.mjs';
import { SNAPSHOT } from '../extension/model.mjs';
import { ROOTS } from '../extension/workspace.mjs';
import { sample } from '../extension/sample.mjs';
import { fakeChrome } from './fake.mjs';

const first = { format: SNAPSHOT, sourceId: 'demo', revision: 1, nodes: sample };
const second = {
  ...first, revision: 2,
  nodes: sample.map(n => n.id === 'map' ? { ...n, title: '新路线', url: 'https://example.org/new' } : n),
};

async function target() {
  const api = fakeChrome();
  const app = bridge(api);
  await app.setup('target');
  return { api, app, root: (await app.status()).root };
}

async function capture(api) {
  return { tree: await api.bookmarks.getSubTree('0'), data: await api.storage.local.get(null) };
}

const commit = async (app, snapshot) => app.apply(await app.preview(snapshot));

test('仅预览不写入或绑定，确认后保留树外同名同网址收藏，重新打开再导入无副作用', async () => {
  const { api, app } = await target();
  const outside = await api.bookmarks.create({
    parentId: '2', title: '步道地图', url: 'https://example.com/trail',
  });
  const before = await capture(api);
  const review = await app.preview(first);
  assert.equal(review.count, sample.length);
  assert.deepEqual(await capture(api), before);
  const { backup, count } = await app.apply(review);
  assert.equal(count, sample.length);
  assert.deepEqual(backup.nodes, []);
  assert.deepEqual(await api.bookmarks.get(outside.id), [outside]);
  const after = await capture(api);
  const reopened = bridge(api);
  const replay = await reopened.preview(first);
  assert.equal(replay.needsConfirm, false);
  assert.equal((await reopened.apply(replay)).count, 0);
  assert.deepEqual(await capture(api), after);
});

test('同一来源升版只更新原节点，缺失时保留映射，重新出现不新增', async () => {
  const { api, app } = await target();
  await commit(app, first);
  const links = (await app.status()).links;
  const mapId = links.find(l => l.source.id === 'map').target.id;
  assert.equal((await commit(app, second)).count, 1);
  const [updated] = await api.bookmarks.get(mapId);
  assert.equal(updated.title, '新路线');
  assert.equal(updated.url, 'https://example.org/new');
  const before = await api.bookmarks.getSubTree('0');
  const third = { ...second, revision: 3, nodes: second.nodes.filter(n => n.id !== 'map') };
  assert.equal((await commit(app, third)).count, 0);
  assert.equal((await app.status()).head.revision, 3);
  assert.equal((await commit(app, { ...second, revision: 4 })).count, 0);
  assert.deepEqual(await api.bookmarks.getSubTree('0'), before);
  assert.equal((await app.backups()).length, 2);
});

test('已确认来源拒绝旧版、同版异文和其他来源', async () => {
  const { api, app } = await target();
  await commit(app, second);
  const before = await capture(api);
  await assert.rejects(app.preview(first), /早于|回退/);
  await assert.rejects(app.preview({ ...first, revision: 2 }), /同一版本/);
  await assert.rejects(app.preview({ ...first, revision: 3, sourceId: 'other' }), /来源不同/);
  assert.deepEqual(await capture(api), before);
});

test('来源内容变化或另一窗口已发布时拒绝旧预览，不跳过版本号', async () => {
  const api = fakeChrome();
  const app = bridge(api);
  await app.setup('source');
  const before = await capture(api);
  const stale = await app.sourcePreview();
  assert.deepEqual(await capture(api), before);
  const leaf = stale.nodes.find(n => n.url);
  await api.bookmarks.update(leaf.id, { title: '来源编辑' });
  await assert.rejects(app.publish(stale), /变化/);
  const fresh = await app.sourcePreview();
  assert.equal((await app.publish(fresh)).revision, 1);
  await assert.rejects(app.publish(fresh), /变化/);
  const next = await app.sourcePreview();
  assert.equal(next.revision, 2);
  assert.equal(next.sourceId, stale.sourceId);
});

test('目标在预览后新增手工内容，原操作即使仍可执行也需重新预览', async () => {
  const { api, app, root } = await target();
  const stale = await app.preview(first);
  const manual = await api.bookmarks.create({ parentId: root.id, title: '手工内容' });
  const before = await capture(api);
  await assert.rejects(app.apply(stale), /过期/);
  assert.deepEqual(await capture(api), before);
  const { backup } = await commit(app, first);
  assert.deepEqual(backup.nodes, [{ id: manual.id, parentId: null, title: manual.title }]);
  assert.deepEqual(await api.bookmarks.get(manual.id), [manual]);
});

test('持久化备份失败时书签创建与更新均不执行', async () => {
  const { api, app } = await target();
  await commit(app, first);
  const review = await app.preview(second);
  const before = await capture(api);
  api.storage.local.set = async dict => {
    assert.ok(dict['backup:' + dict.state.pending]);
    throw new Error('模拟配额不足');
  };
  api.bookmarks.create = api.bookmarks.update = async () => assert.fail('备份失败后不能写书签');
  await assert.rejects(app.apply(review), /模拟配额不足/);
  assert.deepEqual(await capture(api), before);
});

test('写到一半中断后重开仍锁定，保留写前备份，不自动重试', async () => {
  const { api, app, root } = await target();
  const create = api.bookmarks.create;
  const manual = await create({ parentId: root.id, title: '原有文件夹' });
  let writes = 0;
  api.bookmarks.create = async data => {
    if (++writes === 2) throw new Error('模拟写入中断');
    return create(data);
  };
  await assert.rejects(commit(app, first), /模拟写入中断/);
  const reopened = bridge(api);
  const [backup] = await reopened.backups();
  assert.equal((await reopened.status()).pending, backup.id);
  assert.deepEqual(backup.nodes, [{ id: manual.id, parentId: null, title: manual.title }]);
  assert.equal((await api.bookmarks.getChildren(root.id)).length, 2);
  const before = await capture(api);
  await assert.rejects(reopened.preview(first), /锁定/);
  assert.deepEqual(await capture(api), before);
});

test('恢复为独立副本，保留备份时的内容、层级和空目录，原树和映射不回退', async () => {
  const { api, app, root } = await target();
  await commit(app, first);
  const [old] = await api.bookmarks.getSubTree(root.id);
  const { backup } = await commit(app, second);
  const current = await api.bookmarks.getSubTree(root.id);
  const state = await app.status();
  const title = await app.restore(backup);
  const [copy] = await api.bookmarks.search({ title });
  assert.notEqual(copy.id, root.id);
  assert.equal(copy.parentId, root.parentId);
  const [tree] = await api.bookmarks.getSubTree(copy.id);
  const content = ({ title, url, children }) => ({ title, url, children: children?.map(content) });
  assert.deepEqual(tree.children.map(content), old.children.map(content));
  assert.deepEqual(await api.bookmarks.getSubTree(root.id), current);
  assert.deepEqual(await app.status(), state);
  const before = await capture(api);
  await assert.rejects(app.restore(backup), /同名/);
  assert.deepEqual(await capture(api), before);
});

test('初始化不接管同名目录，绑定后出现第二个同名目录也停止', async () => {
  const api = fakeChrome();
  await api.bookmarks.create({ title: ROOTS.target, parentId: '2' });
  const before = await capture(api);
  await assert.rejects(bridge(api).setup('target'), /同名/);
  assert.deepEqual(await capture(api), before);
  const other = await target();
  await other.api.bookmarks.create({ title: ROOTS.target, parentId: '2' });
  await assert.rejects(other.app.preview(first), /多个副本/);
});

test('初始化和确认时都拒绝已同步或同步状态未知的系统目录', async () => {
  function simulate(api, syncing) {
    const original = api.bookmarks.getChildren;
    api.bookmarks.getChildren = async id => (await original(id)).map(n => ({ ...n, syncing }));
  }
  for (const value of [true, undefined]) {
    const api = fakeChrome();
    simulate(api, value);
    await assert.rejects(bridge(api).setup('source'), /同步/);
    assert.deepEqual(await api.bookmarks.getChildren('2'), []);
    const other = await target();
    const review = await other.app.preview(first);
    simulate(other.api, value);
    const before = await capture(other.api);
    await assert.rejects(other.app.apply(review), /同步/);
    assert.deepEqual(await capture(other.api), before);
  }
});

test('连锁改名解除冲突后，同一版本不得有第二批操作', async () => {
  const { api, app } = await target();
  const snapshot = (revision, titles) => ({
    ...first, revision, nodes: titles.map((title, i) => ({
      id: String(i), title, url: 'https://example.com/same', parentId: null,
    })),
  });
  await commit(app, snapshot(1, ['A', 'B']));
  const rename = snapshot(2, ['B', 'C']);
  assert.deepEqual((await app.preview(rename)).actions.map(a => a.kind), ['conflict', 'update']);
  assert.equal((await commit(app, rename)).count, 1);
  const before = await capture(api);
  assert.equal((await commit(app, rename)).count, 0);
  assert.deepEqual(await capture(api), before);
  assert.equal((await commit(app, { ...rename, revision: 3 })).count, 1);
});

test('两个分别合规的目录合并后超限，在备份和写入前拦截', async () => {
  const { api, app, root } = await target();
  const nodes = Array.from({ length: 40 }, (_, i) => ({
    title: '项目' + i, url: 'https://example.org/' + 'a'.repeat(3300), parentId: null, id: String(i),
  }));
  for (const n of nodes) {
    await api.bookmarks.create({ ...n, parentId: root.id, title: '本地' + n.title });
  }
  const before = await capture(api);
  await assert.rejects(app.preview({ ...first, nodes }), /240 KiB/);
  assert.deepEqual(await capture(api), before);
});

test('来源和接收角色不能混用；改名后的测试根不再写入', async () => {
  const { api, app, root } = await target();
  await assert.rejects(app.sourcePreview(), /角色/);
  await api.bookmarks.update(root.id, { title: '不再参与同步' });
  await assert.rejects(app.preview(first), /根目录/);
  const other = bridge(fakeChrome());
  await other.setup('source');
  await assert.rejects(other.preview(first), /角色/);
  await assert.rejects(other.setup('target'), /初始化/);
});

test('普通子文件夹恰好与保留根同名也能写入、复查和恢复，不误判成第二个根', async () => {
  const { app } = await target();
  const nodes = Object.values(ROOTS).map((title, i) => ({ title, parentId: null, id: 'root' + i }));
  const input = { ...first, nodes };
  assert.equal((await commit(app, input)).count, 2);
  assert.equal((await app.preview(input)).needsConfirm, false);
  const { backup } = await commit(app, { ...first, revision: 2 });
  await app.restore(backup);
  assert.equal((await app.preview({ ...first, revision: 2 })).count, 0);
});
