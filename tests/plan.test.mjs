import test from 'node:test';
import assert from 'node:assert/strict';
import { plan } from '../extension/plan.mjs';

const url = 'https://example.com/read?a=1#chapter';
const folder = { id: 'f', parentId: null, title: '阅读' };
const book = { id: 'b', parentId: 'f', title: '文章', url };
const localFolder = { ...folder, id: 'tf' };
const localBook = { ...book, id: 'tb', parentId: 'tf' };
const folderLink = { source: folder, target: localFolder };
const bookLink = { source: book, target: localBook };
const baseline = [folderLink, bookLink];
const local = [localFolder, localBook];

// 逐项比较，以免重复的操作或对无关目标的写入藏在总数里。
function check(nodes, targets, links, expected) {
  const snapshot = { format: 'edge-bridge/1', sourceId: 'source-a', revision: 2, nodes };
  const args = structuredClone([snapshot, targets, { links }]);
  const actions = plan(...args);
  assert.deepEqual(args, [snapshot, targets, { links }], '预览不能改变输入或映射基线');
  assert.equal(actions.length, Object.keys(expected).length);
  assert.deepEqual(Object.fromEntries(actions.map(a => [a.id, a.kind])), expected);
  for (const action of actions) {
    assert.ok(typeof action.reason === 'string' && action.reason.trim(), '每项需有说明');
  }
  return actions;
}

test('首次导入按父子顺序创建，保留嵌套目录、空目录和同网址的不同收藏', () => {
  const nested = { id: 'n', parentId: 'f', title: '专题' };
  const empty = { id: 'e', parentId: 'n', title: '待整理' };
  const another = { ...book, id: 'c', parentId: 'n' };
  const alias = { ...book, id: 'd', title: '今天读' };
  const actions = check([folder, book, nested, empty, another, alias], [], [], {
    f: 'create', b: 'create', n: 'create', e: 'create', c: 'create', d: 'create',
  });
  const ids = actions.map(a => a.id);
  for (const node of [book, nested, empty, another, alias]) {
    assert.ok(ids.indexOf(node.parentId) < ids.indexOf(node.id));
  }
});

test('重放已映射快照只保留，目标内额外的手工收藏也不动', () => {
  const extra = { ...localBook, id: 'manual', title: '我自己的标题' };
  check([folder, book], [...local, extra], baseline, { f: 'keep', b: 'keep' });
});

test('同父下未映射的同名文件夹不接管，连同下级一起提示冲突', () => {
  check([folder, book], local, [], { f: 'conflict', b: 'conflict' });
});

test('同父下标题和网址都相同的未映射书签不接管也不再创建', () => {
  check([folder, book], local, [folderLink], { f: 'keep', b: 'conflict' });
});

test('源换 ID 同路径重建相同收藏，旧映射报告缺失，新节点报告冲突', () => {
  check([folder, { ...book, id: 'recreated' }], local, baseline, {
    f: 'keep', b: 'missing', recreated: 'conflict',
  });
});

test('源同目录两个完全相同的新收藏都提示冲突，不按顺序任选一个', () => {
  check([folder, book, { ...book, id: 'copy' }], [], [], {
    f: 'create', b: 'conflict', copy: 'conflict',
  });
});

test('只相同一项或父目录不同都不按重复处理', () => {
  const others = [
    { ...localBook, id: 'other-title', title: '旧笔记' },
    { ...localBook, id: 'other-url', url: 'https://example.com/read?a=2#chapter' },
    { ...localBook, id: 'other-parent', parentId: null },
  ];
  check([folder, book], [localFolder, ...others], [folderLink], { f: 'keep', b: 'create' });
});

test('源书签单独改名、改网址或两者一起变更，基线未变的目标可更新', () => {
  const title = '文章（修订版）';
  const url = 'https://example.com/revised';
  for (const patch of [{ title }, { url }, { title, url }]) {
    check([folder, { ...book, ...patch }], local, baseline, { f: 'keep', b: 'update' });
  }
});

test('目标被编辑、移动、删除或被另一同名同网址节点替代时，不覆盖、不补建', () => {
  for (const changed of [
    { ...localBook, title: '目标备注' },
    { ...localBook, url: 'https://example.com/local' },
    { ...localBook, parentId: null },
    { ...localBook, id: 'replacement' },
    null,
  ]) {
    const targets = changed ? [localFolder, changed] : [localFolder];
    check([folder, book], targets, baseline, { f: 'keep', b: 'conflict' });
  }
});

test('双方分别改动不同字段也需人工处理', () => {
  check([folder, { ...book, title: '源备注' }],
    [localFolder, { ...localBook, url: 'https://example.com/mine' }],
    baseline, { f: 'keep', b: 'conflict' });
});

test('源移动书签不在新位置生成副本', () => {
  check([folder, { ...book, parentId: null }], local, baseline, { f: 'keep', b: 'conflict' });
});

test('任一端改文件夹名称都会阻止下级更新和新增，独立分支仍可创建', () => {
  const changed = { ...book, title: '新版' };
  const newBook = { ...book, id: 'extra', title: '新增' };
  const outside = { ...folder, id: 'elsewhere', title: '另一目录' };
  const expected = { f: 'conflict', b: 'conflict', extra: 'conflict', elsewhere: 'create' };
  check([{ ...folder, title: '源改名' }, changed, newBook, outside], local, baseline, expected);
  check([folder, changed, newBook, outside],
    [{ ...localFolder, title: '目标改名' }, localBook], baseline, expected);
});

test('源缺失单项或整个目录仅报告，不删除任何目标', () => {
  check([folder], local, baseline, { f: 'keep', b: 'missing' });
  check([], local, baseline, { f: 'missing', b: 'missing' });
});
