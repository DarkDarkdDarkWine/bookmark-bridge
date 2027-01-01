import test from 'node:test';
import assert from 'node:assert/strict';
import {fakeChrome} from './fake.mjs';
import {applyMirror, previewMirror} from '../mac/mirror.mjs';
import {preview as additive} from '../mac/receiver.mjs';
import {generateKey, sealBackup, openBackup} from '../mac/packet.mjs';

const folder = (title, ...children) => ({title, children});
const leaf = (title, url) => ({title, url});
const first = leaf('站点', 'https://example.org/?a=1&b=2#x');
const second = leaf('站点', 'https://example.net/?a=1&b=2#x');
const third = leaf('指南', 'https://example.org/?a=1&b=2#y');
const input = [folder('书签栏', folder('旅行', first, folder('空'), second), third)];
const initial = [folder('书签栏', folder('旅行', first, leaf('旧条目', 'https://old.invalid/'))),
  folder('其他书签', leaf('原有别名', first.url)), folder('移动书签', folder('移动', leaf('手机', 'https://m.invalid/')))];
const clone = structuredClone;
const getStore = api => api.storage.local.get(null);
const run = (api, plan, backup = async () => true) => applyMirror(api, input, plan.token, backup);

// 仅在内存模拟系统目录、稳定 ID、位置变化、非空目录删除保护。无真实浏览器和文件。
function setup({syncing = false, mobile = true, before = initial} = {}) {
  const {storage} = fakeChrome();
  let id = 10;
  const mutations = [];
  const kinds = ['bookmarks-bar', 'other', 'mobile'];
  function make(parentId, item, fixedId) {
    const node = {id: fixedId ?? String(++id), parentId, title: item.title, syncing, dateAdded: 1000 + id};
    if (item.url !== undefined) node.url = item.url;
    else node.children = (item.children || []).map(child => make(node.id, child));
    return node;
  }
  const root = {id: '0', title: '', syncing: false, children: before.slice(0, mobile ? 3 : 2)
    .map((item, i) => ({...make('0', item, String(i + 1)), folderType: kinds[i]}))};
  function find(id, node = root) {
    if (node.id === id) return node;
    for (const child of node.children ?? []) {
      const nested = find(id, child);
      if (nested) return nested;
    }
  }
  const bookmarks = {
    async getTree() {
      function read(node, index) {
        const copy = {...node};
        if (index !== undefined) copy.index = index;
        if (node.children) copy.children = node.children.map(read);
        return copy;
      }
      return [read(root)];
    },
    async create(data) {
      const parent = find(data.parentId);
      assert.ok(parent?.children && parent !== root);
      assert.equal(data.index, parent.children.length);
      const node = make(data.parentId, data);
      parent.children.push(node);
      parent.dateGroupModified = Date.now();
      mutations.push(['create', node.id]);
      const created = {...node, index: data.index};
      delete created.children;
      return created;
    },
    async remove(id) {
      const node = find(id);
      if (!node || node.folderType || node.children?.length) throw new Error('只允许删除书签及空目录');
      const parent = find(node.parentId);
      parent.children.splice(parent.children.indexOf(node), 1);
      parent.dateGroupModified = Date.now();
      mutations.push(['remove', id]);
    },
  };
  return {storage, bookmarks, root, find, mutations};
}

test('预览整棵目标和来源，保留同名异址及空目录，核验双备份后先新建再逐条移除旧 ID', async () => {
  const api = setup();
  const raw = await api.bookmarks.getTree();
  const p = await previewMirror(api, input);
  assert.deepEqual(p.before, {books: 4, urls: 3, folders: 2});
  assert.deepEqual(p.after, {books: 3, urls: 3, folders: 2});
  assert.equal(p.onlySource, 2);
  assert.equal(p.onlyTarget, 2);
  assert.equal(p.syncing, false);
  assert.equal(p.identical, false);
  assert.deepEqual(p.beforeTree, initial);
  assert.deepEqual(p.afterTree, [...input, folder('其他书签'), folder('移动书签')]);
  assert.deepEqual(await getStore(api), {});
  assert.deepEqual(api.mutations, []);
  const key = 'macBackup:' + p.token;
  let backedUp = false;
  const {create, remove} = api.bookmarks;
  api.bookmarks.create = async data => {
    const stored = await getStore(api);
    assert.equal(backedUp, true);
    assert.equal(stored.macReceiver.pending, p.token);
    assert.deepEqual(stored[key].tree, raw);
    return create(data);
  };
  api.bookmarks.remove = async id => {
    // 3 条书签和 2 个文件夹均已创建。删除对象只能来自原有树。
    assert.equal(api.mutations.filter(m => m[0] === 'create').length, 5);
    assert(!api.mutations.some(m => m[1] === id));
    return remove(id);
  };
  const result = await run(api, p, async archive => {
    assert.deepEqual(await getStore(api), {});
    assert.deepEqual(api.mutations, []);
    assert.deepEqual(archive.tree, raw);
    assert.equal(archive.token, p.token);
    const k = generateKey();
    assert.deepEqual(await openBackup(await sealBackup(archive, k), k), archive);
    archive.tree.length = 0; // 独立备份的调用方不能篡改本机副本
    backedUp = true;
    return true;
  });
  assert.deepEqual(result, {added: 3, removed: 4, identical: false});
  const saved = await getStore(api);
  assert.equal(saved.macReceiver.pending, null);
  assert.equal(saved.macReceiver.previous.length, 3);
  assert.deepEqual(saved[key].tree, raw);
  assert.equal(api.mutations.filter(m => m[0] === 'remove').length, 6);
  const done = await previewMirror(api, input);
  assert.equal(done.identical, true);
  assert.deepEqual(done.beforeTree, p.afterTree);
  const operations = clone(api.mutations);
  await assert.rejects(run(api, p), /过期/);
  assert.deepEqual(await run(api, done, () => assert.fail()), {added: 0, removed: 0, identical: true});
  assert.deepEqual(api.mutations, operations);
  assert.deepEqual(await getStore(api), saved);
  api.find('1').children.pop();
  assert.equal((await additive(api, input)).counts.previous, 1);
});

test('账号同步目录、没有移动根、存储字段重排、已有增量历史均可兼容', async () => {
  const api = setup({syncing: true, mobile: false});
  const {set} = api.storage.local;
  api.storage.local.set = data => set(JSON.parse(JSON.stringify(data, (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).reverse()) : value)));
  const previous = [{path: ['旧'], title: '旧书签', url: 'https://older.invalid/'}];
  await api.storage.local.set({macReceiver: {version: 1, syncing: true, id: '2', previous}});
  const p = await previewMirror(api, input);
  assert.equal(p.syncing, true);
  assert.equal(p.beforeTree.length, 2);
  await run(api, p);
  assert.equal((await previewMirror(api, input)).identical, true);
  assert.deepEqual((await getStore(api)).macReceiver.previous[0], previous[0]);
});

test('仅空目录及次序不同也需要明确替换，不能按 URL 集合认定整树一致', async () => {
  for (const before of [
    [folder('书签栏', ...[...input[0].children].reverse()), folder('其他书签'), folder('移动书签')],
    [input[0], folder('其他书签', folder('额外空目录')), folder('移动书签')],
  ]) {
    const api = setup({before});
    const p = await previewMirror(api, input);
    assert.equal(p.onlySource + p.onlyTarget, 0);
    assert.equal(p.identical, false);
    await run(api, p);
    assert.equal((await previewMirror(api, input)).identical, true);
  }
});

test('拒绝空来源、非法来源、回流、重复网址及规范化后同址，预览不修改任何内容', async () => {
  const api = setup();
  const bar = (...nodes) => [folder('书签栏', ...nodes)];
  const unsafe = ['', 'file:///tmp/test', 'javascript:void(0)', 'https://a:b@example.org/',
    ' https://example.org/', 'https:example.org', 'https://example.org/a b'];
  for (const source of [[], bar(), bar(folder('无内容')), [folder('其他书签', first)], [...input, ...input],
    bar(leaf(' ', third.url)), bar(folder('书签桥 · Edge 旧批次', third)), bar(first, leaf('另一个名称', first.url)),
    bar(leaf('甲', 'https://example.org'), leaf('乙', 'https://EXAMPLE.ORG:443/')),
    ...unsafe.map(url => bar(first, leaf('不安全', url)))]) {
    await assert.rejects(previewMirror(api, source));
  }
  assert.deepEqual(api.mutations, []);
  assert.deepEqual(await getStore(api), {});
});

test('Chrome 系统根歧义、管理策略、目录异常、跨账号和无法恢复的目标均停止', async () => {
  for (const mutate of [
    roots => roots.shift(), roots => roots.splice(1, 1),
    roots => roots.push({...roots[1], id: '55', children: []}),
    roots => { roots[2].folderType = 'managed'; },
    roots => { roots[2].unmodifiable = 'managed'; },
    roots => { roots[0].children[0].children[0].unmodifiable = 'managed'; },
    roots => { roots[1].syncing = true; },
    roots => { delete roots[1].syncing; },
    roots => { roots[0].children[0].syncing = true; },
    roots => { roots[2].children[0].parentId = '2'; },
    roots => { roots[0].children[0].id = roots[1].id; },
    roots => { roots[0].children[0].folderType = 'mobile'; },
    roots => { roots[1].children[0].url = 'file:///private'; },
    roots => { roots[2].children[0].title = '书签桥 · Edge 未知批次'; },
  ]) {
    const api = setup();
    mutate(api.root.children);
    await assert.rejects(previewMirror(api, input));
    assert.deepEqual(api.mutations, []);
    assert.deepEqual(await getStore(api), {});
  }
});

test('来源、目标 ID、顺序、文本或历史在确认前变化时拒绝复用预览', async () => {
  for (const mutate of [
    (api, source) => { source[0].children[1].title += '改名'; },
    api => { api.find('2').children[0].id = '100000'; },
    api => { api.find('1').children[0].children.reverse(); },
    api => { api.find('2').children[0].title += '改名'; },
    api => api.storage.local.set({macReceiver: {version: 1, id: '2', syncing: false, previous: []}}),
  ]) {
    const api = setup(), source = clone(input);
    const p = await previewMirror(api, source);
    await mutate(api, source);
    await assert.rejects(applyMirror(api, source, p.token, () => assert.fail()), /过期/);
    assert.deepEqual(api.mutations, []);
  }
});

test('没有独立备份、回调失败、备份期间书签变化或存储失败时，浏览器书签保持原样', async () => {
  const api = setup();
  const p = await previewMirror(api, input);
  for (const confirm of [undefined, () => ({}), () => false, async () => { throw Error('外部备份失败'); }]) {
    await assert.rejects(applyMirror(api, input, p.token, confirm), /备份/);
  }
  await assert.rejects(run(api, p, async () => {
    api.find('2').children[0].title += '临时更改';
    return true;
  }), /变化/);
  assert.deepEqual(await getStore(api), {});
  const q = await previewMirror(api, input);
  api.storage.local.set = async () => { throw Error('容量不足'); };
  await assert.rejects(run(api, q), /容量不足/);
  assert.deepEqual(api.mutations, []);
});

test('本机备份回读损坏时不创建任何新节点，增量与整库两种模式均锁定', async () => {
  const api = setup();
  const p = await previewMirror(api, input);
  const set = api.storage.local.set;
  api.storage.local.set = data => {
    data['macBackup:' + p.token].tree.length = 0;
    return set(data);
  };
  await assert.rejects(run(api, p), /备份/);
  assert.deepEqual(api.mutations, []);
  await assert.rejects(previewMirror(api, input), /中断/);
  await assert.rejects(additive(api, input), /中断/);
});

test('创建操作中断、返回异常、存储结果不一致或同步器修改旧内容时不会开始删除', async () => {
  for (const mutate of [
    () => { throw Error('创建中断'); },
    (_, created) => { created.id = '2'; },
    (api, created) => { api.find(created.id).title += '被改名'; },
    api => { api.find('2').children[0].title += '同步设备更改'; },
    api => { api.find('2').syncing = true; },
    api => api.storage.local.set({macReceiver: null}),
  ]) {
    const api = setup(), p = await previewMirror(api, input);
    const create = api.bookmarks.create;
    api.bookmarks.create = async data => {
      const created = await create(data);
      if (data.url === third.url) await mutate(api, created);
      return created;
    };
    await assert.rejects(run(api, p));
    assert.equal(api.mutations.filter(m => m[0] === 'remove').length, 0);
    assert.ok((await getStore(api))['macBackup:' + p.token]);
  }
});

test('删除时每步重读全树，外部插入及最后一步静默失败都能检出，中断保留锁', async () => {
  for (const mode of ['new-child', 'before-empty-delete', 'silent-final']) {
    const api = setup(), p = await previewMirror(api, input);
    const {remove, create} = api.bookmarks;
    const oldFolder = api.find('1').children[0];
    let attempted = 0;
    api.bookmarks.remove = async id => {
      attempted++;
      if (mode === 'silent-final' && attempted === 6) return;
      if (mode === 'before-empty-delete' && id === oldFolder.id) {
        await create({parentId: id, title: '并发添加', index: 0, url: 'https://external.invalid/'});
      }
      await remove(id);
      if (mode === 'new-child' && attempted === 1) {
        await create({parentId: oldFolder.id, title: '并发添加', index: 1, url: 'https://external.invalid/'});
      }
    };
    await assert.rejects(run(api, p));
    if (mode !== 'silent-final') {
      assert.equal(attempted, mode === 'new-child' ? 1 : 3);
      assert.equal(oldFolder.children.at(-1).title, '并发添加');
    }
    assert.equal((await getStore(api)).macReceiver.pending, p.token);
    await assert.rejects(previewMirror(api, input), /中断/);
  }
});
