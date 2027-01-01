import test from 'node:test';
import assert from 'node:assert/strict';
import { makeScope, applyScope } from '../mac/scope.mjs';

const folder = (title, ...children) => ({ title, children });
const book = (title, url) => ({ title, url });
const a = book('潮汐表', 'https://example.org/a?query=1#section');
const b = book('路线图', 'https://example.org/b');
const trip = folder('旅行安排', a);
const bar = (...items) => [folder('书签栏', ...items), folder('其他书签', a)];

test('导出范围只含下标、类型与摘要，允许 JSON 往返且保留原有顺序', async () => {
  const indexes = [2, 0];
  const tree = bar(trip, folder('不发布', b), a);
  const copy = structuredClone(tree);
  const scope = await makeScope(tree, indexes);
  const json = JSON.stringify(scope);
  assert.doesNotMatch(json, /书签栏|旅行安排|潮汐表|路线图|example|query|不发布/);
  assert.deepEqual(scope.selections.map(n => [n.index, n.type]), [[0, 'folder'], [2, 'bookmark']]);
  const result = await applyScope(tree, JSON.parse(json));
  assert.deepEqual(result, [folder('书签栏', trip, a)]);
  result[0].children[0].title = '新标题';
  assert.deepEqual(tree, copy);
  assert.deepEqual(indexes, [2, 0]);
});

test('唯一目录的后续增量随目录发布，新增顶层项和未选项不随之发布', async () => {
  const scope = await makeScope(bar(trip, b), [0]);
  const changed = folder(trip.title, folder('新目录', b), a);
  assert.deepEqual(await applyScope(bar(changed, a, folder('新收藏', b)), scope),
    [folder('书签栏', changed)]);
});

test('无有效根、多重根、空选择、重复项、越界或非整数下标拒绝授权', async () => {
  for (const tree of [[], [folder('其他书签', a)], [book('书签栏', a.url)],
    [folder('书签栏', a), folder('书签栏', b)]]) {
    await assert.rejects(makeScope(tree, [0]));
  }
  for (const indexes of [null, [], [2], [-1], [1.1], ['1'], [1, 1], [NaN], Array(1)]) {
    await assert.rejects(makeScope(bar(a, b), indexes));
  }
  await assert.rejects(makeScope(bar(book('不可读', '')), [0]));
});

test('改序、错根、消失、同名改址、同址改名与同名换类型均不可替代原始选择', async () => {
  const scope = await makeScope(bar(trip, b), [1]);
  for (const tree of [bar(b, trip), [folder('其他书签', trip, b)], bar(trip), bar(trip, folder(b.title, b)),
    bar(trip, book(b.title, b.url + '#section')), bar(trip, book('新标题', b.url)), bar(trip, a, b)]) {
    await assert.rejects(applyScope(tree, scope));
  }
});

test('同名目录必须匹配完整子树，互换、增删内容、歧义增减一律拒绝', async () => {
  const twin = folder(trip.title, b);
  const scope = await makeScope(bar(trip, twin, b), [0]);
  assert.deepEqual(await applyScope(bar(trip, twin, b), scope), [folder('书签栏', trip)]);
  for (const tree of [bar(twin, trip, b), bar(folder(trip.title, a, b), twin, b),
    bar(trip, twin, b, twin), bar(trip, b)]) {
    await assert.rejects(applyScope(tree, scope));
  }
  await assert.rejects(makeScope(bar(trip, trip), [0]));
  await assert.rejects(makeScope(bar(b, b), [0]));
  const single = await makeScope(bar(trip), [0]);
  await assert.rejects(applyScope(bar(trip, twin), single));
  await assert.rejects(applyScope(bar(trip, folder(trip.title + ' ')), single));
});

test('本地记录格式、下标、类型、摘要或选择集变动时停止', async () => {
  const tree = bar(a, trip, b);
  const scope = await makeScope(tree, [0, 1]);
  for (const mutate of [
    s => { s.format = 'unknown'; }, s => { s.title = '不应出现'; },
    s => { s.selections[0].type = 'folder'; }, s => { s.selections[0].index = 2; },
    s => { s.selections[0].fingerprint = '0'.repeat(64); }, s => { s.selections.pop(); },
    s => { s.selections.reverse(); }, s => { s.selections.push(s.selections[0]); },
  ]) {
    const broken = structuredClone(scope);
    mutate(broken);
    await assert.rejects(applyScope(tree, broken));
  }
});
