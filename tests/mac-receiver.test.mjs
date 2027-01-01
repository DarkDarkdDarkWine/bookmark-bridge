import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeChrome } from './fake.mjs';
import { preview, apply } from '../mac/receiver.mjs';

const leaf = (title, url = 'https://example.org/new') => ({ title, url });
const folder = (title, ...children) => ({ title, children });
const first = leaf('地图');
const other = leaf('天气', 'https://example.org/weather');
const source = [folder('书签栏', folder('旅行', first, other))];
const stored = api => api.storage.local.get(null);

async function setup() {
  const api = fakeChrome();
  api.bookmarks.getTree = () => api.bookmarks.getSubTree('0');
  await api.bookmarks.create({ parentId: '2', ...leaf('本地别名', other.url) });
  return api;
}

test('Mac 接收器保留原有书签，写前备份整棵树，重放不新增目录或备份', async () => {
  const api = await setup();
  const before = await api.bookmarks.getTree();
  const p = await preview(api, source);
  assert.equal(p.counts.add, 1);
  assert.equal(p.counts.existing, 1);
  assert.match(p.folder, /^书签桥 · Edge /);
  assert.equal(p.syncing, false);
  assert.deepEqual(await stored(api), {});
  const create = api.bookmarks.create;
  api.bookmarks.create = async data => {
    const saved = await stored(api);
    const backup = saved['macBackup:' + p.token];
    assert.deepEqual(backup.tree, before);
    assert.equal(backup.folder, p.folder);
    assert.deepEqual(backup.selected, p.selected);
    assert.equal(saved.macReceiver.pending, p.token);
    return create(data);
  };
  assert.deepEqual(await apply(api, source, p.token), { added: 1 });
  const [old, batch] = (await api.bookmarks.getTree())[0].children[0].children;
  assert.deepEqual(old, before[0].children[0].children[0]);
  assert.equal(batch.title, p.folder);
  assert.equal(batch.children[0].title, '书签栏');
  assert.equal(batch.children[0].children[0].title, '旅行');
  assert.equal(batch.children[0].children[0].children[0].url, first.url);
  const after = await stored(api);
  const replay = await preview(api, source);
  assert.equal(replay.counts.add, 0);
  assert.deepEqual(await apply(api, source, replay.token), { added: 0 });
  assert.deepEqual(await stored(api), after);
  await assert.rejects(apply(api, source, p.token), /过期/);
});

test('目标用户改动及消失项不再写入，其他新项独立同步', async () => {
  const api = await setup();
  await apply(api, source, (await preview(api, source)).token);
  const [added] = await api.bookmarks.search({ title: first.title });
  await api.bookmarks.update(added.id, leaf('本地备注', 'https://example.org/local'));
  const next = [...source, leaf('指南', 'https://example.org/book')];
  const p = await preview(api, next);
  assert.equal(p.counts.previous, 1);
  assert.equal(p.counts.add, 1);
  await apply(api, next, p.token);
  assert.equal((await api.bookmarks.get(added.id))[0].title, '本地备注');
  assert.equal((await api.bookmarks.getChildren('2')).length, 3);
  assert.equal((await preview(api, [folder('书签栏', folder('旅行',
    leaf(first.title, 'https://example.org/changed')))])).counts.conflict, 1);
  const read = api.bookmarks.getTree;
  api.bookmarks.getTree = async () => {
    const tree = await read();
    tree[0].children[0].children.splice(1, 1);
    return tree;
  };
  assert.equal((await preview(api, next)).counts.previous, 1);
});

test('目标目录歧义、受管、同步状态缺失或目录切换时停下', async () => {
  const api = await setup();
  const read = api.bookmarks.getTree;
  for (const mutate of [
    roots => roots.push({ ...roots[0], id: '9', children: [] }),
    roots => { roots[0].unmodifiable = 'managed'; },
    roots => { delete roots[0].syncing; },
    roots => { roots[0].folderType = 'bookmarks-bar'; },
  ]) {
    api.bookmarks.getTree = async () => {
      const tree = await read();
      mutate(tree[0].children);
      return tree;
    };
    await assert.rejects(preview(api, source));
  }
  api.bookmarks.getTree = read;
  await apply(api, source, (await preview(api, source)).token);
  api.bookmarks.getTree = async () => {
    const tree = await read();
    tree[0].children[0].syncing = true;
    return tree;
  };
  await assert.rejects(preview(api, source), /变化/);
});

test('预览绑定全部源与目标，不能复用旧令牌，预览后未变更项改名也会中止', async () => {
  const api = await setup();
  const p = await preview(api, source);
  await assert.rejects(apply(api, [...source, other], p.token), /过期/);
  await api.bookmarks.update('3', { title: '改名' });
  await assert.rejects(apply(api, source, p.token), /过期/);
  assert.deepEqual(await stored(api), {});
});

test('备份失败不开始写，写入中断锁定后续重试', async () => {
  const api = await setup();
  const p = await preview(api, source);
  const save = api.storage.local.set;
  api.storage.local.set = async () => { throw Error('容量不足'); };
  await assert.rejects(apply(api, source, p.token), /容量不足/);
  assert.equal((await api.bookmarks.getChildren('2')).length, 1);
  api.storage.local.set = save;
  const create = api.bookmarks.create;
  api.bookmarks.create = data => {
    if (data.url) throw Error('用户中断');
    return create(data);
  };
  await assert.rejects(apply(api, source, p.token), /用户中断/);
  await assert.rejects(preview(api, source), /中断/);
  await assert.rejects(apply(api, source, p.token), /中断/);
  assert.equal((await api.bookmarks.getChildren('2')).length, 2);
});

test('写入过程中其他同步在目录外增加同网址项，后续书签写入立即停止', async () => {
  const api = await setup();
  const p = await preview(api, source);
  const create = api.bookmarks.create;
  api.bookmarks.create = async data => {
    const result = await create(data);
    if (data.title === '旅行') await create({ parentId: '2', ...first });
    return result;
  };
  await assert.rejects(apply(api, source, p.token), /变化/);
  assert.equal((await api.bookmarks.search({ title: first.title })).length, 1);
  assert.equal((await stored(api)).macReceiver.pending, p.token);
});

test('预览提示账号同步状态，接收时仅接受相同状态的新增节点', async () => {
  const api = await setup();
  const read = api.bookmarks.getTree;
  function synced(n) {
    n.syncing = true;
    n.children?.forEach(synced);
    return n;
  }
  api.bookmarks.getTree = async () => (await read()).map(synced);
  const create = api.bookmarks.create;
  api.bookmarks.create = async data => synced(await create(data));
  const p = await preview(api, source);
  assert.equal(p.syncing, true);
  assert.deepEqual(await apply(api, source, p.token), { added: 1 });
  assert.equal((await preview(api, source)).counts.add, 0);
});

test('预览先计入系统目录及批次增加的深度，拒绝导致后续无法读取的树', async () => {
  const api = await setup();
  let deep = first;
  for (let i = 0; i < 79; i++) deep = folder(String(i), deep);
  await assert.rejects(preview(api, [deep]), /过深/);
  assert.deepEqual(await stored(api), {});
});

test('清空本地存储后不得认领旧批次或按空白配置重建', async () => {
  const api = await setup();
  await apply(api, source, (await preview(api, source)).token);
  api.storage = fakeChrome().storage;
  await assert.rejects(preview(api, source), /旧批次/);
});
