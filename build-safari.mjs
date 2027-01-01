// 仅打包 Safari 本机核对页。无宿主权限、后台进程、原生通信或浏览器写入模块。
import {mkdir,readFile,writeFile,readdir} from 'node:fs/promises';

const base = new URL('./',import.meta.url);
const out = new URL('safari-extension/',base);
const sources = {
  'safari-src':['manifest.json','popup.html','popup.js','app.html','app.mjs','style.css','verify.mjs'],
  'mac':['packet.mjs','scope.mjs','safari-file.mjs'],
  'extension':['audit-html.mjs']
};
await mkdir(out,{recursive:true});
const allowed = new Set(Object.values(sources).flat());
for (const item of await readdir(out,{withFileTypes:true})) {
  if (!item.isFile() || (!allowed.has(item.name) && item.name !== '.DS_Store'))
    throw new Error('Safari 输出目录含未识别文件，请核对后重新构建。');
}
for (const [dir,names] of Object.entries(sources)) {
  for (const name of names) {
    let text = await readFile(new URL(dir+'/'+name,base),'utf8');
    if (name==='verify.mjs') text=text.replaceAll(/from '\.\.\/(?:mac|extension)\//g, "from './");
    await writeFile(new URL(name,out),text);
  }
}
