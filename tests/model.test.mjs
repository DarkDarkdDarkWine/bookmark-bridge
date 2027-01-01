import assert from 'node:assert/strict';
import test from 'node:test';
import { BACKUP, SNAPSHOT, normalizeNodes, readBackup, readSnapshot } from '../extension/model.mjs';

const folder = { id: 'f', title: '空目录', parentId: null };
const book = { id: 'b', title: '季节', parentId: null, url: 'https://example.com/?a=1&b=2#t' };
const packet = { format: SNAPSHOT, sourceId: 'fixed-profile', revision: 1, nodes: [folder, book] };

test('输入只取书签内容字段，快照和恢复格式不混用', () => {
  assert.deepEqual(readSnapshot({ ...packet, nodes: [folder, { ...book, targetId: '999' }] }), packet);
  assert.throws(() => readBackup(packet));
  const backup = { format: BACKUP, id: 'demo', time: Date.now(), nodes: [book] };
  assert.throws(() => readSnapshot(backup));
  assert.deepEqual(readBackup({ ...backup, links: [123], role: 'source' }), backup);
  for (const revision of [0, -1, 1.1, '1', 1e20]) assert.throws(() => readSnapshot({ ...packet, revision }));
});

test('只接受合成测试网址，保存查询参数、片段和同名不同路径', () => {
  assert.deepEqual(normalizeNodes([folder, book]), packet.nodes);
  for (const url of ['file:///tmp/demo', 'data:,hello', 'javascript:void(0)', 'https://user@example.com/',
    'https://example.com.invalid/', 'https://notexample.org/', 'https://example.net', 'no-url', '', null]) {
    assert.throws(() => normalizeNodes([{ ...book, url }]));
  }
  for (const url of ['https://local.test/', 'http://sub.example.net/blog', 'https://example.org/']) {
    assert.equal(normalizeNodes([{ ...book, url }])[0].url, url);
  }
});

test('整份拒绝重复 ID、自引用、父缺失、书签下挂子项、超深和过量节点', () => {
  const many = Array.from({ length: 251 }, (_, i) => ({ ...folder, id: 'f' + i }));
  for (const nodes of [
    [folder, folder], [{ ...folder, parentId: 'f' }], [{ ...book, parentId: 'unknown' }],
    [book, { ...folder, parentId: 'b' }], [null], many,
    many.slice(0, 13).map((n, i) => ({ ...n, parentId: i ? 'f' + (i - 1) : null })),
  ]) assert.throws(() => normalizeNodes(nodes));
});
