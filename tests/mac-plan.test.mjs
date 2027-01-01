import test from 'node:test';
import assert from 'node:assert/strict';
import { planDelta } from '../mac/plan.mjs';

const book = (title, url = 'https://example.org/') => ({ title, url });
const folder = (title, ...children) => ({ title, children });
const a = book('阅读', 'https://EXAMPLE.org:443');
const b = book('文档', 'https://example.org/docs?q=1#chapter');
const c = book('地图', 'https://example.org/map');
const kinds = (...args) => planDelta(...args).rows.map(row => row.kind);

test('增量保持目录、标题、网址和顺序，去掉空枝，不改动来源、目标或历史', () => {
  const source = [folder('书签栏', folder('空'), folder('甲', a, b), folder('乙', c)), book('末尾', 'http://example.org/')];
  const target = [folder('其他书签', book('已有别名', b.url))];
  const args = [source, target, []];
  const before = structuredClone(args);
  const result = planDelta(...args);
  assert.deepEqual(result.tree, [folder('书签栏', folder('甲', a), folder('乙', c)), source[1]]);
  assert.deepEqual(result.selected, [
    { path: ['书签栏', '甲'], ...a }, { path: ['书签栏', '乙'], ...c }, { path: [], ...source[1] },
  ]);
  assert.deepEqual(result.rows[1], { path: ['书签栏', '甲'], ...b, kind: 'existing' });
  assert.deepEqual(result.counts, { add: 3, existing: 1, conflict: 0, unsupported: 0, ambiguous: 0, previous: 0 });
  assert.deepEqual(args, before);
});

test('按完整 URL.href 识别异名、异位及默认端口，保留查询、片段、协议和路径大小写差异', () => {
  const source = [a, b, c, book('锚点', 'https://example.org/docs?q=1#other'), book('参数', 'https://example.org/docs?q=2#chapter')];
  const target = [folder('其他', book('别名'), book('上次', b.url), book('大写', 'https://example.org/Map'))];
  assert.deepEqual(kinds(source, target), ['existing', 'existing', 'add', 'add', 'add']);
  assert.deepEqual(kinds([a], [book('多空白', ' https://example.org/ ')]), ['existing']);
});

test('源内同址跨目录或同目录多份一律暂缓，不能按出现次序任取一条', () => {
  const source = [folder('甲', a, b, b), folder('乙', book('别名')), c];
  assert.deepEqual(kinds(source, []), ['ambiguous', 'ambiguous', 'ambiguous', 'ambiguous', 'add']);
  assert.deepEqual(kinds([book('无效变体', ' https://example.org/'), a], []), ['unsupported', 'ambiguous']);
});

test('来源或目标同名祖先阻断所有下级，不影响旁支，目录名按分段比较', () => {
  assert.deepEqual(kinds([folder('甲', folder('乙', a)), folder('甲', b), c], []), ['ambiguous', 'ambiguous', 'add']);
  const source = [folder('甲', folder('乙', a)), folder('甲/乙', b), c];
  const target = [folder('甲', folder('乙'), folder('乙 '))];
  assert.deepEqual(kinds(source, target), ['ambiguous', 'add', 'add']);
  assert.deepEqual(kinds(source, [folder('甲', folder('乙'))]), ['add', 'add', 'add']);
});

test('同路径同名异址、书签和目录重名均保留现场，异位同名允许新增', () => {
  const changed = book(a.title, b.url);
  assert.deepEqual(kinds([a, changed], []), ['conflict', 'conflict']);
  assert.deepEqual(kinds([a], [changed]), ['conflict']);
  assert.deepEqual(kinds([a], [folder('乙', changed)]), ['add']);
  assert.deepEqual(kinds([a], [folder(a.title)]), ['conflict']);
  assert.deepEqual(kinds([folder('甲', a)], [book('甲', b.url)]), ['conflict']);
  assert.deepEqual(kinds([a, folder(a.title, b)], []), ['conflict', 'conflict']);
  assert.deepEqual(kinds([book(' 试验é ', a.url)], [book('试验e\u0301', b.url)]), ['conflict']);
});

test('重放、目标改动或移除、源改址或改名后均不补写，保留其他新项', () => {
  const source = [folder('甲', a)];
  const { tree, selected } = planDelta(source, []);
  assert.deepEqual(kinds(source, [folder('导入批次', ...tree)], selected), ['existing']);
  assert.deepEqual(kinds(source, [], selected), ['previous']);
  assert.deepEqual(kinds(source, [book('我的本地变更', b.url)], selected), ['previous']);
  assert.deepEqual(kinds([folder('其他位置', book('新名字'))], [], selected), ['previous']);
  assert.deepEqual(kinds([folder('甲', book(a.title, b.url), c)], [], selected), ['conflict', 'add']);
  assert.deepEqual(kinds([book('甲', b.url), folder('乙', c)], [], selected), ['conflict', 'add']);
  assert.deepEqual(kinds([folder('甲', folder(a.title, b))], [], selected), ['conflict']);
  assert.deepEqual(planDelta([], tree, selected).tree, []);
});

test('不传递含登录信息、不完整、特殊协议或夹带空白的网址，不在结果回显它们', () => {
  const urls = ['javascript:alert(1)', 'file:///etc/', 'data:,abc', 'chrome://settings/', 'https:example.org',
    'https://user:secret@example.org/', 'https://@example.org/', 'https://:secret@example.org/', ' https://example.org/',
    'https://example.org/a b', 'https://example.org/\t', 'https://example.org/\\test', 'https:///example.org/', ' '];
  const result = planDelta(urls.map((url, i) => book(String(i), url)), []);
  assert.equal(result.counts.unsupported, urls.length);
  assert.ok(result.rows.every(r => r.url === ''));
  assert.deepEqual(result.tree, []);
  assert.deepEqual(kinds([folder(' ', a), book('', b.url), book('换\n行', c.url)], []), ['unsupported', 'unsupported', 'unsupported']);
});

test('残缺来源、目标或历史一律中止，不能把异常当作空树', () => {
  const loop = folder('循环');
  loop.children.push(loop);
  for (const nodes of [null, {}, [null], [loop], [{ title: '缺失' }], [{ title: 1, url: a.url }], [{ ...a, children: [] }]]) {
    assert.throws(() => planDelta(nodes, []), TypeError);
    assert.throws(() => planDelta([], nodes), TypeError);
  }
  for (const entries of [null, {}, [null], [a], [{ ...a, path: [5] }], [{ ...a, path: [], url: '' }]]) {
    assert.throws(() => planDelta([b], [], entries), TypeError);
  }
});

test('成功同步后，历史同样保护原本已存在且后来从目标消失的书签',async()=>{
  const {remember}=await import('../mac/plan.mjs');
  const first=planDelta([a,b,c],[a]);
  const history=remember([],first.rows);
  assert.equal(history.length,3);
  assert.equal(remember(history,first.rows).length,3);
  assert.equal(planDelta([a,b,c],[b,c],history).counts.previous,1);
});
