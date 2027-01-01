// 离线演示。只加载 fixtures/，所有目标及备份数据均在进程内存中。
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { bridge } from './extension/bridge.mjs';
import { fakeChrome } from './tests/fake.mjs';

const examples = await Promise.all([1, 2, 3].map(async v =>
  JSON.parse(await readFile(new URL('./fixtures/v' + v + '.json', import.meta.url), 'utf8'))));
const [v1, v2, v3] = examples;
const mock = fakeChrome();
const app = bridge(mock);
const { bookmarks } = mock;
const manual = await bookmarks.create({ parentId: '2', title: '原有收藏', url: 'https://example.com/trail' });
await app.setup('target');
const { root } = await app.status();

async function simulate(file, expected) {
  const review = await app.preview(file);
  const summary = {};
  for (const { kind } of review.actions) summary[kind] = (summary[kind] || 0) + 1;
  assert.deepEqual(summary, expected);
  console.log('v' + file.revision, ...['create', 'update', 'missing', 'conflict', 'keep']
    .map((key, i) => ['新增', '更新', '源缺失', '冲突', '不变'][i] + ' ' + (summary[key] || 0)));
  const result = await app.apply(review);
  assert.equal(result.count, (expected.create || 0) + (expected.update || 0));
  return result;
}

await simulate(v1, { create: 7 });
await simulate(v1, { keep: 7 });
const { backup } = await simulate(v2, { keep: 5, update: 1, create: 1, missing: 1 });
const [book] = await bookmarks.search({ title: '步道地图（新版）' });
await bookmarks.update(book.id, { title: '我在接收端做的备注' });
await simulate(v3, { conflict: 1, missing: 1, keep: 6 });
const before = await bookmarks.getSubTree(root.id);
const copyTitle = await app.restore(backup);
assert.deepEqual(await bookmarks.getSubTree(root.id), before);
assert.equal((await bookmarks.get(book.id))[0].title, '我在接收端做的备注');
assert.deepEqual(await bookmarks.get(manual.id), [manual]);
const [copy] = await bookmarks.search({ title: copyTitle });
assert.notEqual(copy.id, root.id);
assert.equal((await bookmarks.search({ title: '出发前看潮汐' })).length, 2);
console.log('通过。已在内存中恢复 v2 写入前的独立副本，原接收目录、本地备注和目录外收藏均保留。');
