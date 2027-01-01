import {lstat,readFile,readdir,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,createPublicKey} from 'node:crypto';
import {directory,icon} from './build-cloud.mjs';
import {googleFiles} from './build-google.mjs';
import {scope} from './direct/identity.mjs';

const root=import.meta.dirname;
const read=name=>readFile(join(root,'direct',name),'utf8');
function replaceSection(source,start,end,replacement) {
  const a=source.indexOf(start),b=source.indexOf(end,a+1);
  if(a<0||b<a)throw Error('未找到界面模板位置 '+start);
  return source.slice(0,a)+replacement+'\n'+source.slice(b);
}
export function extensionId(publicKey) {
  const data=Buffer.from(publicKey,'base64');
  if(data.toString('base64')!==publicKey||!createPublicKey({key:data,type:'spki',format:'der'})
    .export({format:'der',type:'spki'}).equals(data))throw Error('需要扩展公钥。');
  return createHash('sha256').update(data).digest('hex').slice(0,32)
    .replace(/./g,c=>String.fromCharCode(97+parseInt(c,16)));
}
export async function buildStore(output,{browser='chrome',clientId='',publicKey='',release=false,itemId=''}={}) {
  if(!['chrome','edge'].includes(browser))throw Error('未知目标浏览器。');
  if(clientId&&(browser!=='chrome'||!/^\d{6,32}(?:-[a-z0-9]+)?\.apps\.googleusercontent\.com$/.test(clientId)))
    throw Error('需要有效的 Chrome 扩展 OAuth 客户端 ID。');
  if(publicKey&&itemId&&extensionId(publicKey)!==itemId)throw Error('扩展公钥与目标 ID 不一致。');
  if(release&&(!clientId||!publicKey||!/^[a-p]{32}$/.test(itemId)))throw Error('发布构建需配置并核对正式商店 ID、公钥和 OAuth 客户端。');
  const files=await googleFiles();
  files.delete('gdrive.mjs');
  files.set('icon-128.png',icon(128,16));
  files.delete('audit-html.mjs');
  const m=JSON.parse(files.get('manifest.json'));
  m.name='书签桥 · Bookmark Bridge';
  m.version='1.0.0';
  m.version_name=release?m.version:clientId?'1.0.0 测试版':'1.0.0 离线预览';
  m.description=clientId?'通过自己的 Google Drive 在桌面浏览器之间同步书签，保留目录和顺序，支持删除恢复。':'用本机示例体验书签整理、变更预览与回收站。此构建不连接网盘。';
  m.action.default_title='打开书签桥';
  m.minimum_chrome_version='116';
  m.permissions=clientId?['alarms','bookmarks','identity']:[];
  m.host_permissions=clientId?['https://www.googleapis.com/*']:[];
  if(clientId)m.oauth2={client_id:clientId,scopes:[scope]};
  if(publicKey&&!release){extensionId(publicKey);m.key=publicKey;}
  m.content_security_policy.extension_pages=m.content_security_policy.extension_pages.replace(/connect-src [^;]+$/,
    'connect-src '+(clientId?'https://www.googleapis.com':"'none'"));
  files.set('manifest.json',JSON.stringify(m,null,2)+'\n');
  if(!clientId)files.set('background.js',"chrome.action.onClicked.addListener(()=>chrome.tabs.create({url:chrome.runtime.getURL('index.html')}));\n");
  for(const name of ['client.mjs','drive.mjs','identity.mjs','privacy.html']) {
    files.set(name,(await read(name)).replaceAll('../shared/public/','./').replaceAll('../google/','./'));
  }
  files.set('store.mjs',files.get('store.mjs').replace('bookmark-bridge-google-1','bookmark-bridge-direct-1'));
  files.set('native-panel.js',files.get('native-panel.js').replace('请另存密钥','请保留原 Drive 应用数据'));
  const page=replaceSection(files.get('index.html'),'    <p id="gateNote"','    <p id="gateError"',
    '    <p id="gateNote"></p>\n'+await read('setup.html'));
  files.set('index.html',page.replace('⌘D','Ctrl+D 或 ⌘D').replace('<kbd>⌘ K</kbd>','<kbd>Ctrl / ⌘ K</kbd>')
    .replace('      <button id="lock"',`      <button id="restoreFile" hidden><svg class="icon"><use href="#i-book"/></svg>从备份导出 HTML</button>
      <input type="file" id="backupFile" hidden accept=".bbcloud">
      <button id="reauth" hidden><svg class="icon"><use href="#i-sync"/></svg>重新授权</button>
      <button id="lock"`));
  let app=files.get('app.js').replace('setup, lock, backup','setup, lock, backup, forgetLocal, reauthorize, exportBackup')
    .replace("const google = !!$('pair');",'')
    .replace('请妥善保管密钥','请保留原 Drive 应用数据')
    .replace("  $('downloadBackup').hidden =",`  $('restoreFile').hidden=!!state.demo;
  $('reauth').hidden=!!state.demo||!state.message?.includes('重新授权');
  $('downloadBackup').hidden =`);
  app=replaceSection(app,'async function connect(demo) {',"window.addEventListener('online'",'');
  app=replaceSection(app,'function setupMode()', 'function update(next)',await read('setup.js'));
  app=replaceSection(app,"    $('gateNote').textContent = google",'    setupMode();','');
  files.set('app.js',app);
  files.set('style.css',files.get('style.css')+`
#offlineInfo { padding: 12px; border-radius: 10px; background: #eff5f1 }
.gate-panel a { color: #235d49; text-underline-offset: 3px }
#forget { color: #913d22 }
.privacy { max-width: 720px; margin: 4vh auto; padding: 24px; line-height: 1.8; overflow: auto; height: 92vh }
.privacy h2 { margin: 24px 0 8px }
.privacy p, .privacy li { margin: 12px 0 }
.privacy li { margin-left: 22px }
`);
  await directory(output);
  for(const f of await readdir(output,{withFileTypes:true})) {
    if(!f.isFile()||!files.has(f.name)||(await lstat(join(output,f.name))).nlink!==1)throw Error('拒绝写入含未知文件或链接的构建目录。');
  }
  for(const [name,contents] of files)await writeFile(join(output,name),contents);
  return m;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const browser=process.argv[2]||'chrome';
  const mode=process.argv[3]||'offline';
  if(!['offline','test','release'].includes(mode)||!['chrome','edge'].includes(browser))throw Error('需要 chrome 或 edge，模式 offline、test 或 release。');
  const cfg=mode==='offline'?{}:JSON.parse(await readFile(join(root,'.store-local',browser+'-'+mode+'.json'),'utf8'));
  if(mode!=='offline'&&(!cfg.clientId||!cfg.publicKey||!cfg.itemId))throw Error('请先配置 OAuth 客户端、扩展公钥和 ID。');
  const dir=join(root,'store-build',browser+'-'+mode);
  const manifest=await buildStore(dir,{...cfg,browser,release:mode==='release'});
  console.log(manifest.name,manifest.version_name,dir);
}
