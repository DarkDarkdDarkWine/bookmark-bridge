import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseBookmarkHtml } from '../extension/audit-html.mjs';
import { readCurrent, cleanTree, folders, snapshot, readAudit, summary } from '../extension/audit-data.mjs';
import { compare } from '../extension/compare.mjs';
import { readSnapshot } from '../extension/model.mjs';

const html = await readFile(new URL('../fixtures/audit.html', import.meta.url), 'utf8');
const sample = parseBookmarkHtml(html);
const leaf = { title: '文章', url: 'https://example.org/doc?ref=test#chapter' };

test('原生书签 HTML 保留路径、实体、完整 URL、空目录和每个副本', () => {
  assert.deepEqual(parseBookmarkHtml('\ufeff' + html.replaceAll('\n', '\r\n')), sample);
  const view = folders(sample);
  assert.deepEqual(view.map(v => v.name), ['全部目录', '书签栏', '书签栏 / 旅行 & 地图', '书签栏 / 待整理', '其他书签']);
  assert.deepEqual(view[2].items[0], { title: '潮汐表 <今日>', url: 'https://example.org/tides?port=3&unit=m#today' });
  assert.equal(view[2].items.length, 2);
  assert.deepEqual(view[3].items, []);
  assert.equal(view[4].items[0].title, '天气预报');
});

test('不完整、非书签 HTML 与混入额外标签的内容报错', () => {
  for (const bad of ['', html.slice(0, -12), html + '<script>1</script>', html.replace('HREF=', 'LINK=')]) {
    assert.throws(() => parseBookmarkHtml(bad));
  }
});

test('两类清单不能混用，浏览器节点的多余字段不保留', () => {
  const input = snapshot([{ ...leaf, id: '99', dateAdded: 777, syncing: true }], 'edge');
  assert.deepEqual(readAudit(input, 'edge'), [leaf]);
  assert.throws(() => readAudit(input, 'chrome'));
  assert.throws(() => readSnapshot(input));
  assert.throws(() => readAudit({ format: 'edge-bridge/1', nodes: [] }, 'edge'));
  assert.throws(() => cleanTree([{ ...leaf, children: [] }]));
});

test('账号与本机同类型根分别展示，系统书签栏按类型对齐', () => {
  const bar = { title: '收藏夹栏', folderType: 'bookmarks-bar', children: [leaf] };
  const read = (...children) => readCurrent([{ children }]);
  assert.equal(read(bar)[0].title, '书签栏');
  const root = read({ ...bar, syncing: false }, { ...bar, syncing: true });
  assert.notEqual(root[0].title, root[1].title);
  assert.equal(compare(root, root).source.duplicateExtras, 0);
  assert.throws(() => readCurrent([]));
});

test('只读清单不传递敏感协议和含用户信息的 URL，摘要不含原始字段', () => {
  const src = cleanTree([leaf, { title: '特殊', url: 'https://test@example.org/' }, { title: '脚本', url: 'javascript:void(0)' }]);
  assert.equal(src[1].url, '');
  assert.equal(src[2].url, '');
  const report = summary(compare(src, sample), compare(sample, src));
  assert.equal(report.edge.unsupported, 2);
  assert.equal(report.chrome.duplicateGroups, 1);
  assert.equal(report.chromeToEdge.new, 3);
  assert.doesNotMatch(JSON.stringify(report), /example|文章|旅行|test@|潮汐表/);
});

test('只读发布目录只包含核对所需权限和只读入口', async () => {
  const dir = new URL('../read-only/', import.meta.url);
  const read = name => readFile(new URL(name, dir), 'utf8');
  const manifest = JSON.parse(await read('manifest.json'));
  assert.deepEqual(manifest.permissions, ['bookmarks']);
  assert.equal(manifest.options_page, 'audit.html');
  assert(!manifest.host_permissions);
  for (const file of ['open.js','audit.mjs','audit-data.mjs','audit-html.mjs','compare.mjs']) {
    assert.doesNotMatch(await read(file), /bookmarks\.(create|update|remove|move)|chrome\.storage|\bfetch\(/);
  }
});
