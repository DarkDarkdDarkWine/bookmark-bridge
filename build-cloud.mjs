import {lstat, mkdir, readFile, readdir, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {crc32, deflateSync} from 'node:zlib';

const root = fileURLToPath(new URL('.', import.meta.url));
const modules = ['index.html','app.js','style.css','background.js','client.mjs','graph.mjs','store.mjs','engine.mjs','records.mjs'];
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

// 根据收藏页的 32 × 32 徽标生成 PNG，构建不读取系统字体或外部资源。
export function icon(size,padding=0) {
  const stride = 1 + size*4;
  const raw = Buffer.alloc(size*stride);
  const green = [20,112,93], paper = [239,251,238], mint = [149,226,187];
  function color(x,y) {
    const u = Math.abs(x-16);
    if (Math.max(0,u-7)**2 + Math.max(0,Math.abs(y-16)-7)**2 > 81) return;
    const arc = 18.5 + 6.5*(u/11)**2;
    if (u <= 11 ? Math.abs(y-arc) <= 1.25 : (u-11)**2+(y-25)**2 <= 1.25**2) return mint;
    return u <= 7 && y >= 7 && y <= 18 + u*4/7 ? paper : green;
  }
  for (let y=padding;y<size-padding;y++) for (let x=padding;x<size-padding;x++) {
    let r=0,g=0,b=0,count=0;
    for (let j=0;j<4;j++) for (let i=0;i<4;i++) {
      const rgb = color((x-padding+(i+.5)/4)*32/(size-2*padding),(y-padding+(j+.5)/4)*32/(size-2*padding));
      if (!rgb) continue;
      r+=rgb[0]; g+=rgb[1]; b+=rgb[2]; count++;
    }
    if (count) raw.set([Math.round(r/count),Math.round(g/count),Math.round(b/count),
      Math.round(count*255/16)], y*stride+1+4*x);
  }
  function uint(n) {
    const bytes = Buffer.alloc(4);
    bytes.writeUInt32BE(n);
    return bytes;
  }
  function chunk(type, bytes) {
    const data = Buffer.concat([Buffer.from(type), bytes]);
    return Buffer.concat([uint(bytes.length),data,uint(crc32(data))]);
  }
  const header = Buffer.concat([uint(size),uint(size),Buffer.from([8,6,0,0,0])]);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'), chunk('IHDR',header),
    chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]);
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
  for (const [size,name] of Object.entries(icons)) files.set(name,icon(Number(size)));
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
