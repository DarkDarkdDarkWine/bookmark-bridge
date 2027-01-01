import test from 'node:test';
import assert from 'node:assert/strict';
import { compare } from '../extension/compare.mjs';

const book = (title, url = 'https://example.org/doc?x=1#intro') => ({ title, url });
const folder = (title, ...children) => ({ title, children });
const kinds = result => result.rows.map(row => row.kind);
const a = book('文档');

test('只展示来源书签，保留空目录、嵌套层级与原始顺序，不修改两端输入', () => {
  const source = [folder('一', folder('二', a), folder('待整理')), book('首页', 'https://example.org/')];
  const target = [folder('一', folder('二', a)), book('仅目标', 'https://example.org/only')];
  const before = structuredClone([source, target]);
  const result = compare(source, target);
  assert.deepEqual([source, target], before);
  assert.deepEqual(kinds(result), ['same', 'new']);
  assert.deepEqual(result.rows[0].path, ['一', '二']);
  assert.deepEqual(result.rows[1].path, []);
  assert.deepEqual(result.source, {
    bookmarks: 2, folders: 3, emptyFolders: 1, duplicateGroups: 0, duplicateExtras: 0, unsupported: 0, sameNameFolders: 0, ambiguousBookmarks: 0,
  });
  assert.equal(result.target.folders, 2);
  assert.equal(result.target.bookmarks, 2);
  assert.deepEqual(compare([], target).rows, []);
});

test('精确匹配按两端实际份数消耗，多余来源标记为 extra，纯新增重复只计入重复统计', () => {
  const b = book('手册');
  const result = compare([a, a, a, b, b], [a, a]);
  assert.deepEqual(kinds(result), ['same', 'same', 'extra', 'elsewhere', 'elsewhere']);
  assert.equal(result.source.duplicateGroups, 2);
  assert.equal(result.source.duplicateExtras, 3);
  assert.equal(result.target.duplicateGroups, 1);
  assert.equal(result.target.duplicateExtras, 1);
  assert.deepEqual(kinds(compare([a], [a, a])), ['same']);
  assert.deepEqual(kinds(compare([a, a], [])), ['new', 'new']);
});

test('同目录同名异址优先于其他目录同网址，仅提示候选且不消耗精确匹配', () => {
  const other = book('文档', 'https://example.org/doc?x=1#new');
  const result = compare([a, other, folder('另存', a)], [folder('另存', a), other]);
  assert.deepEqual(kinds(result), ['changed', 'same', 'same']);
  assert.deepEqual(result.rows[0].matches, [{ path: [], ...other }]);
  assert.deepEqual(kinds(compare([a], [book('别名')])), ['elsewhere']);
});

test('路径分段、标题、查询、片段和网址大小写都逐字保留', () => {
  const alias = folder('一/二', a);
  const nested = folder('一', folder('二', a));
  assert.deepEqual(kinds(compare([alias], [nested])), ['elsewhere']);
  assert.equal(compare([alias, nested], []).source.duplicateGroups, 0);
  for (const url of ['https://example.org/doc?x=2#intro', 'https://example.org/doc?x=1', 'https://EXAMPLE.org/doc?x=1#intro']) {
    assert.deepEqual(kinds(compare([a], [book('文档', url)])), ['changed']);
  }
});

test('候选只显示最先出现的三个不同位置或内容，完整匹配不受展示上限影响', () => {
  const candidates = Array.from({ length: 5 }, (_, n) => book('候选' + n));
  const result = compare([a, candidates[4]], [candidates[0], ...candidates]);
  assert.deepEqual(kinds(result), ['elsewhere', 'same']);
  assert.deepEqual(result.rows[0].matches.map(m => m.title), ['候选0', '候选1', '候选2']);
  const urls = Array.from({ length: 5 }, (_, n) => book('文档', 'https://example.org/' + n));
  assert.equal(compare([a], urls).rows[0].matches.length, 3);
});

test('不显示不支持或带登录信息的网址，两侧都排除其重复统计和候选', () => {
  const invalid = ['not-a-url', 'https://user:secret@example.org/', 'https://user@example.org/',
    'https://:password@example.org/', 'file:///tmp/test', 'javascript:void(0)', 'data:,x', 'chrome://newtab/'];
  const unsafe = invalid.flatMap(url => [book('文档', url), book('文档', url)]);
  const result = compare([...unsafe, a], unsafe);
  for (const stats of [result.source, result.target]) {
    assert.equal(stats.unsupported, unsafe.length);
    assert.equal(stats.duplicateGroups, 0);
    assert.equal(stats.duplicateExtras, 0);
  }
  for (const row of result.rows.slice(0, -1)) {
    assert.equal(row.kind, 'unsupported');
    assert.equal(row.url, '');
    assert.deepEqual(row.matches, []);
  }
  assert.equal(result.rows.at(-1).kind, 'new');
  for (const url of invalid) assert.ok(!JSON.stringify(result).includes(url));
});

test('输入错误整体报错，不把残缺的目标当成空目录', () => {
  const loop = folder('循环');
  loop.children.push(loop);
  for (const input of [null, {}, [null], [{}], [loop], [{ title: 3, children: [] }], [{ ...a, children: [] }], [{ title: 'x', url: null }]]) {
    assert.throws(() => compare(input, []), TypeError);
    assert.throws(() => compare([], input), TypeError);
  }
});

test('同名并列文件夹只按真实父节点统计重复，文字路径匹配不能直接认领', () => {
  const src = [folder('同名', a, a), folder('同名', a, book('独有', 'https://example.org/b'))];
  const dst = [folder('同名', a)];
  const result = compare(src, dst);
  assert.equal(result.source.duplicateGroups, 1);
  assert.equal(result.source.duplicateExtras, 1);
  assert.equal(result.source.sameNameFolders, 1);
  assert.equal(result.source.ambiguousBookmarks, 4);
  assert.equal(result.rows[2].copies, undefined);
  assert.equal(result.rows[0].copies, 2);
  assert(result.rows.every(n => n.ambiguous && !n.single));
  const [row] = compare(dst, src).rows;
  assert.equal(row.ambiguous, true);
  assert.equal(row.matches.length, 2);
  assert.notDeepEqual(row.matches[0].display, row.matches[1].display);
});

test('未见匹配且网址仅在本侧出现一次才进入优先核对清单', () => {
  const alias = book('别名');
  const unique = book('独有', 'https://example.org/unique');
  const result = compare([a, alias, unique], []);
  assert.deepEqual(result.rows.map(b => b.single), [false, false, true]);
});
