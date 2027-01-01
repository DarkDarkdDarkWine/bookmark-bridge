import {lstat,readFile,readdir,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {directory,icon,manifest} from './build-cloud.mjs';

const root=fileURLToPath(new URL('.',import.meta.url));
const sites=['https://script.google.com','https://script.googleusercontent.com'];
async function source(path) {
  const file=join(root,path);
  if (!(await lstat(file)).isFile()) throw Error('构建输入文件无效。');
  return readFile(file);
}
export async function googleFiles() {
  const bundle=manifest({service_worker:'background.js',type:'module'});
  bundle.version='0.11.0';
  bundle.permissions.push('bookmarks');
  bundle.name='书签桥 · Google Drive';
  bundle.action.default_title='打开书签桥 · Google Drive';
  bundle.description='通过自己的 Google Drive 同步加密收藏。预览并启用后，自动双向同步 Edge 和 Chrome 原生书签。';
  bundle.host_permissions=sites.map(site=>site+'/*');
  const policy=bundle.content_security_policy;
  policy.extension_pages=policy.extension_pages.replace(/connect-src [^;]+$/,'connect-src '+sites.join(' '));
  const files=new Map([['manifest.json',JSON.stringify(bundle,null,2)+'\n']]);
  for (const [n,file] of Object.entries(bundle.icons)) files.set(file,await icon(Number(n)));
  for (const file of ['bridge.svg','gdrive.mjs','engine.mjs','records.mjs']) {
    files.set(file,await source('shared/public/'+file));
  }
  const read=async path=>(await source(path)).toString();
  for(const file of ['client-core.mjs','compact.mjs','native.mjs','native-check.mjs','native-io.mjs','native-diff.mjs','native-project.mjs','native-panel.js']) {
    files.set(file,(await read('google/'+file)).replaceAll('../shared/public/','./'));
  }
  files.set('style.css',await read('shared/public/style.css')+'\n'+await read('google/native.css'));
  files.set('background.js',await read('shared/public/background.js')+'\n'+await read('google/native-background.js'));
  const app=(await read('shared/public/app.js'))
    .replace("$('backup').textContent = '已留存 '","$('backup').textContent = state.snapshotRevision ? '云端快照 · 第 '+ state.snapshotRevision +' 版' : '已留存 '")
    .replace("const label = {saved:","const label = {attention:'待核对',saved:")
    .replace("if (state.sandbox) lines.push", "if(state.nativeError)lines.push(node('p',state.nativeError+' 请打开原生书签设置。'));\n  if (state.sandbox) lines.push")
    .replace("  state = next;", "  state = next;\n  document.dispatchEvent(new CustomEvent('native-state',{detail:state}));")
    .replace('浏览器原生书签保持不变。','原生书签需在连接后单独启用。');
  files.set('app.js',app+"\ndocument.addEventListener('native-refresh',()=>refresh());\n");
  const store=(await source('shared/public/store.mjs')).toString();
  if (!store.includes("'bookmark-bridge-cloud-1'")) throw Error('无法隔离本机数据库。');
  files.set('store.mjs',store.replace("'bookmark-bridge-cloud-1'","'bookmark-bridge-google-1'"));
  files.set('audit-html.mjs',await source('extension/audit-html.mjs'));
  files.set('client.mjs',await source('google/client.mjs'));
  const template=(await source('shared/public/index.html')).toString();
  const start=template.indexOf('    <form id="setupForm"'),end=template.indexOf('    <p id="gateError"');
  if (start<0 || end<start) throw Error('缺少收藏页连接表单。');
  const page=template.slice(0,start).replace('书签桥 · 共享收藏','书签桥 · Google Drive')
    .replace('在三个浏览器里','在 Edge 和 Chrome 里')+(await source('google/setup.html'))+template.slice(end);
  files.set('index.html',page
    .replace('<script type="module" src="app.js">','<script type="module" src="native-panel.js"></script>\n  <script type="module" src="app.js">')
    .replace('<button id="downloadBackup"', '<button id="nativeSettings" hidden><svg class="icon"><use href="#i-sync"/></svg><span id="nativeLabel">原生书签设置</span></button>\n      <button id="downloadBackup"')
    .replaceAll('浏览器原生书签保持不变。','原生书签需在连接后单独启用。')
    .replace('</body>',await read('google/native-panel.html')+'</body>'));
  return files;
}
export async function buildGoogle(output=join(root,'google-extension')) {
  const files=await googleFiles();
  await directory(output);
  for (const entry of await readdir(output,{withFileTypes:true})) {
    if (!entry.isDirectory()||entry.name!=='Chromium') throw Error('发现多余构建目录或文件。');
  }
  const dir=join(output,'Chromium');
  await directory(dir);
  for (const entry of await readdir(dir,{withFileTypes:true})) {
    if (!entry.isFile()||!files.has(entry.name)||(await lstat(join(dir,entry.name))).nlink!==1)
      throw Error('扩展目录中有未识别文件或链接。');
  }
  for(const [file,data] of files) await writeFile(join(dir,file),data);
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) await buildGoogle();
