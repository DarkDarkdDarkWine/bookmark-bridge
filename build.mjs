// 只读发行包只复制下列文件。离线版不需要安装扩展，也能用 file:// 直接打开。
import { readFile, writeFile, mkdir, copyFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
process.chdir(fileURLToPath(new URL('.', import.meta.url)));
const files = ['compare.mjs', 'audit-data.mjs', 'audit-html.mjs', 'audit.mjs'];
const styles = ['app.css', 'audit.css'];
await mkdir('read-only', { recursive: true });
for (const name of [...files, ...styles, 'audit.html']) {
  await copyFile('extension/' + name, 'read-only/' + name);
}
const load = name => readFile('extension/' + name, 'utf8');
const manifest = {
  manifest_version: 3, name: '书签桥 · 只读对比', version: '0.2.0',
  description: '仅在本地比较收藏夹与书签，提供差异报告和重复项统计。',
  permissions: ['bookmarks'],
  options_page: 'audit.html',
  action: { default_title: '只读对比' },
  background: { service_worker: 'open.js' },
  content_security_policy: { extension_pages: "default-src 'none'; script-src 'self'; style-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'" },
};
await writeFile('read-only/manifest.json', JSON.stringify(manifest, null, 2) + '\n');
await writeFile('read-only/open.js', (await load('open.js')).replace('app.html', 'audit.html'));
const script = (await Promise.all(files.map(load))).join('\n')
  .replace(/^import .+;$/gm, '').replace(/^export /gm, '');
const style = (await Promise.all(styles.map(load))).join('\n');
if (/<\/script/i.test(script) || /<\/style/i.test(style)) throw new Error('无法安全内联资源。');
const csp = text => "'sha256-" + createHash('sha256').update(text).digest('base64') + "'";
const standalone = (await load('audit.html'))
  .replace("script-src 'self'", 'script-src ' + csp(script))
  .replace("style-src 'self'", 'style-src ' + csp(style))
  .replace(/<link rel="stylesheet".*\n/g, '')
  .replace('<script type="module" src="audit.mjs"></script>', () => '<style>' + style + '</style><script type="module">' + script + '</script>');
await writeFile('只读对比.html', standalone);

// Mac 接入版独立打包，隔离测试扩展、只读版均不引入真实写入逻辑。
await mkdir('mac-extension', {recursive:true});
for (const name of ['open.js','app.css','audit-data.mjs','compare.mjs','audit-html.mjs']) {
  await copyFile('extension/'+name,'mac-extension/'+name);
}
for (const name of ['app.html','app.mjs','mac.css','native.mjs','scope.mjs','live-scope.mjs','packet.mjs','plan.mjs','receiver.mjs','mirror.mjs','mirror-proof.mjs']) {
  await copyFile('mac/'+name,'mac-extension/'+name);
}
await writeFile('mac-extension/manifest.json',JSON.stringify({
  ...manifest, name:'书签桥 · Mac',version:'0.6.1',permissions:['bookmarks','storage'],
  description:'Edge 加密发布。Chrome 默认仅新增，可单次选择经备份、预览和确认的整库替换。',
  options_page:'app.html',action:{default_title:'打开 Mac 书签桥'}
},null,2)+'\n');
