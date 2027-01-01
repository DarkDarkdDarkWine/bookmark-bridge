// 仅处理用户指定的两份导出文件，绝不打开浏览器配置目录。
import { readFile, writeFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { parseBookmarkHtml } from './extension/audit-html.mjs';
import { compare } from './extension/compare.mjs';
import { MAX_FILE_SIZE, snapshot, summary } from './extension/audit-data.mjs';

const [source, target, directory] = process.argv.slice(2);
if (!source || !target || !directory) throw new Error('用法 node report.mjs Edge导出.html Chrome导出.html 私人输出目录');

async function load(filename, side) {
  const info = await stat(filename);
  if (!info.isFile() || info.size > MAX_FILE_SIZE) throw new Error('需要小于 64 MiB 的浏览器原生书签导出文件。');
  const text = await readFile(filename, 'utf8');
  return snapshot(parseBookmarkHtml(text), side);
}

const edge = await load(source, 'edge');
const chrome = await load(target, 'chrome');
const data = summary(compare(edge.tree, chrome.tree), compare(chrome.tree, edge.tree));
const date = new Date().toLocaleString('zh-CN');
const json = JSON.stringify({ date, edge, chrome }).replaceAll('<', '\\u003c');
const page = await readFile(new URL('./只读对比.html', import.meta.url), 'utf8');
const report = page.replace('</body>', () => '<script type="application/json" id="localReport">' + json + '</script></body>');
const options = { flag: 'wx', mode: 0o600 };
await writeFile(join(directory, '书签核对报告.html'), report, options);
await writeFile(join(directory, '仅统计.json'), JSON.stringify(data, null, 2) + '\n', options);
console.log(data);
