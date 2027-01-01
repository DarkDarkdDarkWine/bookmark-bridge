import {lstat, mkdir, readFile, readdir, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const modules = ['index.html','bridge.svg','app.js','style.css','background.js','client.mjs','graph.mjs','store.mjs','engine.mjs','records.mjs'];
const origins = [
  'https://login.microsoftonline.com', 'https://graph.microsoft.com',
  'https://*.files.1drv.com', 'https://*.storage.live.com', 'https://*.livefilestore.com',
  'https://my.microsoftpersonalcontent.com'
];
// 扩展的 *. 域名权限包含其根域，CSP 的 *. 只匹配下级域名。
const connections = origins.flatMap(origin => origin.includes('*.') ? [origin,origin.replace('*.','')] : [origin]);
const icons = Object.fromEntries([16,32,48,128].map(n => [n, 'icon-'+n+'.png']));
const backgrounds = {
  Chromium: {service_worker:'background.js', type:'module'},
  Safari: {scripts:['background.js'], persistent:false, type:'module'}
};

export function manifest(background) {
  return {
    manifest_version:3,
    name:'书签桥 · 云同步',
    version:'0.8.0',
    description:'在插件内使用同一份 OneDrive 加密收藏，不读取或修改浏览器原生书签。',
    permissions:['storage','alarms'],
    host_permissions:origins.map(origin => origin+'/*'),
    icons,
    action:{default_title:'打开书签桥', default_icon:icons},
    options_page:'index.html',
    background,
    content_security_policy:{
      extension_pages:"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; " +
        "worker-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; connect-src " + connections.join(' ')
    }
  };
}

// 使用已按浏览器显示尺寸导出的品牌图标，常规构建不需要图形处理依赖。
export async function icon(size) {
  const name=icons[size];
  if (!name) throw Error('不支持的扩展图标尺寸。');
  const path=join(root,'brand',name);
  if (!(await lstat(path)).isFile()) throw Error('图标文件无效。');
  const png=await readFile(path);
  if (png.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||
      png.readUInt32BE(16)!==size||png.readUInt32BE(20)!==size||png[25]!==6)
    throw Error('图标必须是指定尺寸的透明 PNG。');
  return png;
}

export async function directory(path) {
  await mkdir(path,{recursive:true});
  if (!(await lstat(path)).isDirectory()) throw new Error('云同步构建目录无效。');
}

export async function buildCloud(output=join(root,'cloud-extension'), {clientId=''}={}) {
  if (typeof clientId !== 'string' || (clientId && !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(clientId))) {
    throw new Error('仅可预填微软应用的公开客户端 ID。');
  }
  const files = new Map();
  for (const name of [...modules,'audit-html.mjs']) {
    const path = join(root,name==='audit-html.mjs' ? 'extension' : 'shared/public',name);
    if (!(await lstat(path)).isFile()) throw new Error('云同步源码无效。');
    files.set(name,await readFile(path));
  }
  if (clientId) {
    const html = files.get('index.html').toString();
    if (!html.includes('id="clientId"')) throw new Error('未找到微软应用 ID 表单。');
    files.set('index.html',Buffer.from(html.replace('id="clientId"',`id="clientId" value="${clientId}" readonly`)));
  }
  for (const [size,name] of Object.entries(icons)) files.set(name,await icon(Number(size)));
  await directory(output);
  for (const item of await readdir(output,{withFileTypes:true})) {
    if (!item.isDirectory() || !Object.hasOwn(backgrounds,item.name))
      throw new Error('云同步输出根目录含未识别文件或链接，请核对后重新构建。');
  }
  for (const [target,background] of Object.entries(backgrounds)) {
    const dir = join(output,target);
    await directory(dir);
    files.set('manifest.json',Buffer.from(JSON.stringify(manifest(background),null,2)+'\n'));
    for (const item of await readdir(dir,{withFileTypes:true})) {
      if (!item.isFile() || !files.has(item.name) || (await lstat(join(dir,item.name))).nlink!==1)
        throw new Error('云同步输出目录含未识别文件或链接，请核对后重新构建。');
    }
    for (const [name,bytes] of files) await writeFile(join(dir,name),bytes);
  }
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  await buildCloud(undefined,{clientId:process.env.BOOKMARK_BRIDGE_CLIENT_ID});
}
