import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readdir, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAX_FILE_SIZE } from '../extension/audit-data.mjs';
import { parseSafariHtml, readSafari } from '../mac/safari.mjs';

const doctype = '<!DOCTYPE NETSCAPE-Bookmark-file-1>';
const sample = `${doctype}
<HTML>
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<Title>书签</Title>
<H1>书签</H1>
<DT><H3 FOLDED>个人收藏</H3>
<DL><p>
  <DT><A HREF="https://example.org/?a=1&amp;b=2#test" ADD_DATE="1700000000"> 观潮 &lt;今日&gt; </A>
  <DT><H3 FOLDED>阅读列表</H3>
  <DL><p></DL><p>
  <DT><H3 FOLDED>阅读列表</H3>
  <DL><p></DL><p>
</DL><p>
<DT><H3 FOLDED>com.apple.ReadingList</H3>
<DL><p>
  <DT><A HREF="https://example.org/story">示例故事</A>
  <DD>只属于阅读列表的内容。
</DL><p>
<DT><A HREF='https://example.org/?a=1&amp;b=2#test'>潮&#x6c50; &amp; 海浪</A>
</HTML>`;
const url = 'https://example.org/?a=1&b=2#test';
const expected = [
  { title: '个人收藏', children: [
    { title: ' 观潮 <今日> ', url },
    { title: '阅读列表', children: [] },
    { title: '阅读列表', children: [] },
  ] },
  { title: '潮汐 & 海浪', url },
];

async function scratch(t) {
  const dir = await mkdtemp(join(tmpdir(), 'bookmark-safari-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function zip(entries) {
  return execFileSync('python3', ['-I', '-S', '-B', '-c', `
import io, json, sys, zipfile
buf = io.BytesIO()
with zipfile.ZipFile(buf, 'w', compression=zipfile.ZIP_DEFLATED) as z:
    for name, data in json.load(sys.stdin).items():
        z.writestr(name, data)
sys.stdout.buffer.write(buf.getvalue())
`], { input: JSON.stringify(entries) });
}

test('Safari 按原始根保留标题、同址链接、同名空文件夹并排除系统阅读列表', () => {
  assert.deepEqual(parseSafariHtml('\ufeff' + sample.replaceAll('\n', '\r\n')), expected);
  const byId = sample.replace('FOLDED>com.apple.ReadingList', 'ID="com.apple.ReadingList" FOLDED>阅读列表');
  assert.deepEqual(parseSafariHtml(byId), expected);
  const wrapped = sample.replace('<META', '<head><META').replace('<H1>', '</head><body><H1>')
    .replace('</H1>', '</H1><DL><p>').replace('</HTML>', '</DL><p></body></HTML>');
  assert.deepEqual(parseSafariHtml(wrapped), expected);
});

test('Safari 读取 Netscape 格式时只保留允许对比的网址', () => {
  const tree = parseSafariHtml(`${doctype}<!-- test --><DL>
    <DT><A HREF="javascript:void(0)">脚本</A>
    <DT><A HREF="https://demo@example.org/">含登录信息</A>
    <DT><A HREF="https://example.org/">普通网址</A>
  </DL>`);
  assert.deepEqual(tree.map(b => b.url), ['', '', 'https://example.org/']);
  assert.deepEqual(parseSafariHtml(`${doctype}<DL><p></DL><p>`), []);
});

test('Safari 拒绝截断、非书签语法、重复属性、额外内容及过深目录', () => {
  const deep = doctype + '<DL>' + '<DT><H3>层</H3><DL>'.repeat(81) + '</DL>'.repeat(82);
  for (const bad of [null, '', deep, sample.slice(0, -10), sample.replace('</DL>', ''),
    sample.replace('HREF=', 'data-href='), sample.replace('HREF=', 'href="x" HREF='),
    sample.replace('潮', '&#xD800;'), sample.replace('<DT>', '<script></script>'),
    sample + '<DL></DL>', sample.replace('FOLDED', 'FOLDED FOLDED')]) {
    assert.throws(() => parseSafariHtml(bad), /Safari/);
  }
});

test('Safari ZIP 可读本地化 HTML，不在目录落地解压文件', async t => {
  const dir = await scratch(t);
  const path = join(dir, 'local.zip');
  await writeFile(path, zip({ '导出/': '', '导出/书签.html': sample }));
  assert.deepEqual(await readSafari(path), expected);
  assert.deepEqual(await readdir(dir), ['local.zip']);
  const html = join(dir, 'synthetic.html');
  await writeFile(html, sample);
  assert.deepEqual(await readSafari(html), expected);
  assert.equal((await readSafari(new URL('../fixtures/audit.html', import.meta.url)))[0].title, '收藏夹栏');
});

test('Safari 拒绝混合数据包、重复 HTML、损坏 ZIP 和不安全路径', async t => {
  const dir = await scratch(t), path = join(dir, 'local.zip');
  const base = { 'Bookmarks.html': sample };
  const data = zip(base);
  const oversized = Buffer.from(data);
  oversized.writeUInt32LE(MAX_FILE_SIZE + 1, oversized.indexOf('PK\x01\x02') + 24);
  for (const bytes of [
    zip({ ...base, 'Passwords.csv': 'synthetic' }),
    zip({ ...base, '历史记录.json': '{}' }),
    zip({ ...base, '书签.html': sample }),
    zip({ '../outside.html': sample }), data.subarray(0, -22), oversized,
  ]) {
    await writeFile(path, bytes);
    await assert.rejects(readSafari(path), /Safari ZIP/);
  }
  await writeFile(path, new Uint8Array([0xff, 0xfe, 0x00]));
  await assert.rejects(readSafari(path));
  await truncate(path, MAX_FILE_SIZE + 1);
  await assert.rejects(readSafari(path), /Safari/);
  const alias = join(dir, 'alias.html');
  await writeFile(path, sample);
  await symlink(path, alias);
  await assert.rejects(readSafari(alias));
});
