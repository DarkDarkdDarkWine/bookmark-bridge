import {lstat,readFile,readdir,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,createPublicKey} from 'node:crypto';
import {directory} from './build-cloud.mjs';
import {googleFiles} from './build-google.mjs';
import {scope} from './direct/identity.mjs';

const root=import.meta.dirname;
const extensionName='书签桥 · Bookmark Bridge';
const locale='zh_CN';
const localeDir='_locales/'+locale;
const read=name=>readFile(join(root,'direct',name),'utf8');
// 仅遍历这两层语言目录。先核对父目录中的每个条目，再创建子目录和写入文件。
async function prepareOutput(output,files) {
  const dirs=['','_locales',localeDir];
  for(const folder of dirs) {
    const path=join(output,folder);
    await directory(path);
    for(const entry of await readdir(path)) {
      const name=folder?folder+'/'+entry:entry;
      const stat=await lstat(join(path,entry));
      if(stat.isDirectory()&&dirs.includes(name))continue;
      if(!stat.isFile()||stat.nlink!==1||!files.has(name))
        throw Error('拒绝写入含未知文件或链接的构建目录。');
    }
  }
}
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
export async function buildStore(output,{browser='chrome',clientId='',publicKey='',release=false,draft=false,itemId='',brokerOrigin=''}={}) {
  if(!['chrome','edge'].includes(browser))throw Error('未知目标浏览器。');
  const relay=browser==='edge'&&!!clientId;
  if(clientId&&!/^\d{6,32}(?:-[a-z0-9]+)?\.apps\.googleusercontent\.com$/.test(clientId))
    throw Error('需要有效的 Google OAuth 客户端 ID。');
  if(draft&&(release||clientId||publicKey||itemId||brokerOrigin))throw Error('占位草稿不能带授权配置。');
  if(relay&&(!/^https:\/\/(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,}$/.test(brokerOrigin)||
     !/^[a-p]{32}$/.test(itemId)||!release&&!publicKey))
    throw Error('Edge 需要独立的 Web 客户端、固定扩展 ID 和 HTTPS 授权服务，不能复用 Chrome 登录。');
  if(!relay&&brokerOrigin)throw Error('当前构建不使用授权服务。');
  if(publicKey&&itemId&&extensionId(publicKey)!==itemId)throw Error('扩展公钥与目标 ID 不一致。');
  if(release&&(!clientId||!relay&&!publicKey||!/^[a-p]{32}$/.test(itemId)))throw Error('发布构建需配置并核对正式商店 ID、公钥和 OAuth 客户端。');
  const files=await googleFiles();
  files.delete('gdrive.mjs');
  files.delete('audit-html.mjs');
  const m=JSON.parse(files.get('manifest.json'));
  m.version=draft?'0.99.1':'1.0.1';
  m.version_name=draft?m.version+' 商店占位草稿，禁止提交审核':release?m.version:m.version+(clientId?' 测试版':' 离线预览');
  m.default_locale=locale;
  m.name='__MSG_extensionName__';
  m.description='__MSG_extensionDescription__';
  m.action.default_title='__MSG_actionTitle__';
  const messages={
    extensionName:{message:extensionName},
    extensionDescription:{message:clientId?'通过自己的 Google Drive 在桌面浏览器之间同步书签，保留目录和顺序，支持删除恢复。':'用本机示例体验书签整理、变更预览与回收站。此构建不连接网盘。'},
    actionTitle:{message:'打开书签桥'}
  };
  files.set(localeDir+'/messages.json',JSON.stringify(messages,null,2)+'\n');
  m.minimum_chrome_version='116';
  m.permissions=clientId?['alarms','bookmarks','identity']:[];
  m.host_permissions=clientId?['https://www.googleapis.com/*']:[];
  if(relay)m.host_permissions.push(brokerOrigin+'/*');
  else if(clientId)m.oauth2={client_id:clientId,scopes:[scope]};
  if(publicKey&&!release){extensionId(publicKey);m.key=publicKey;}
  m.content_security_policy.extension_pages=m.content_security_policy.extension_pages.replace(/connect-src [^;]+$/,
    'connect-src '+(clientId?'https://www.googleapis.com'+(relay?' '+brokerOrigin:''):"'none'"));
  files.set('manifest.json',JSON.stringify(m,null,2)+'\n');
  if(!clientId)files.set('background.js',"chrome.action.onClicked.addListener(()=>chrome.tabs.create({url:chrome.runtime.getURL('index.html')}));\n");
  for(const name of ['client.mjs','consent.mjs','drive.mjs','identity.mjs','privacy.html']) {
    files.set(name,(await read(name)).replaceAll('../shared/public/','./').replaceAll('../google/','./'));
  }
  if(relay){
    files.set('edge-auth.mjs',await read('edge-auth.mjs'));
    files.set('client.mjs',files.get('client.mjs')
      .replace("import {createAccess} from './identity.mjs';","import {createEdgeAccess} from './edge-auth.mjs';")
      .replace('const access=createAccess();','const access=createEdgeAccess('+JSON.stringify({clientId,brokerOrigin,itemId})+');'));
  }
  const disclosure=relay?'DarkWine 在 Cloudflare Workers 上运行的授权服务（'+new URL(brokerOrigin).hostname+'）会处理授权码、校验串和令牌。双方在处理有效令牌时有能力读取应用目录并解密书签。服务程序不保存凭据。扩展在本机加密保存令牌，书签直连 Drive。':'';
  files.set('privacy.html',files.get('privacy.html')
    .replace('访问令牌由浏览器管理。',disclosure||'访问令牌由浏览器管理。')
    .replace('及 Chrome 网上应用店用户数据政策',browser==='edge'?'及 Microsoft Edge 加载项开发者政策':'及 Chrome 网上应用店用户数据政策'));
  files.set('store.mjs',files.get('store.mjs').replace('bookmark-bridge-google-1','bookmark-bridge-direct-1')
    .replace('async function access(', 'export async function access('));
  // 加密记录由多个模块共用。仅在直连包中，逐条解密前检查本次操作是否已经撤回。
  const records=files.get('records.mjs').toString();
  const decrypt='const bytes=await crypto.subtle.decrypt(params(nonce,domain),key,decode(data));';
  if(!records.includes(decrypt))throw Error('缺少停用检查位置。');
  files.set('records.mjs',"import {checkKey} from './consent.mjs';\n"+records
    .replace(decrypt,'checkKey(key);\n    '+decrypt+'\n    checkKey(key);'));
  files.set('native-panel.js',files.get('native-panel.js').replace('请另存密钥','请保留原 Drive 应用数据')
    .replace('hidden=!!live;', 'hidden=!!live||!!s?.paused;')
    .replace('hidden=!s?.nativeReview;', 'hidden=!s?.nativeReview||!!s?.paused;')
    .replace("if(!s||s.setup)panel.close();","if(s?.paused){$('nativeState').textContent='同步已暂停';reset();}\n  if(!s||s.setup||s.locked)panel.close();"));
  const page=replaceSection(files.get('index.html'),'    <p id="gateNote"','    <p id="gateError"',
    '    <p id="gateNote"></p>\n'+await read('setup.html'));
  files.set('index.html',page.replace('⌘D','Ctrl+D 或 ⌘D')
    .replace('        <button id="connect"',(relay?'<p>'+disclosure+'</p>':'')+'<button id="connect"')
    .replace('>连接 Google Drive</button>','>同意并连接 Google Drive</button>')
    .replace('      <button id="nativeSettings"',`      <button id="pause" hidden><svg class="icon"><use href="#i-time"/></svg><span id="pauseLabel">暂停同步</span></button>
      <button id="nativeSettings"`)
    .replace('      <small id="backup"',`      <button id="withdrawConsent" hidden><svg class="icon"><use href="#i-lock"/></svg>撤回本机同意</button>
      <button id="clearLocal" hidden><svg class="icon"><use href="#i-trash"/></svg>清除本机数据</button>
      <a class="privacy-link" href="privacy.html" target="_blank" rel="noopener">隐私与数据删除</a>
      <small id="backup"`)
    .replace('      <button id="lock"',`      <button id="restoreFile" hidden><svg class="icon"><use href="#i-book"/></svg>从备份导出 HTML</button>
      <input type="file" id="backupFile" hidden accept=".bbcloud">
      <button id="reauth" hidden><svg class="icon"><use href="#i-sync"/></svg>重新授权</button>
      <button id="lock"`));
  let app=files.get('app.js').replace('setup, lock, backup','setup, lock, backup, forgetLocal, reauthorize, exportBackup, setPaused, withdrawConsent, renewConsent, clearWithdrawn, onConsentChange')
    .replace("const google = !!$('pair');",'')
    .replace("$('setupForm').hidden = false;", "$('setupForm').hidden = !!state.withdrawn;")
    .replace('请妥善保管密钥','请保留原 Drive 应用数据')
    .replace('  const warning = failure', '  renderConnection();\n  const warning = failure')
    .replace("note('impact', state.demo ?", "note('impact', state.paused ? '同步已暂停，恢复同步后这次变更也会上传。' : state.demo ?");
  app=replaceSection(app,'async function connect(demo) {',"window.addEventListener('online'",'');
  app=replaceSection(app,'function setupMode()', 'function update(next)',await read('setup.js'));
  app=replaceSection(app,"    $('gateNote').textContent = google",'    setupMode();','');
  files.set('app.js',app);
  files.set('style.css',files.get('style.css')+`
.privacy-link { display:block; color:var(--muted); font-size:12px; padding:7px 12px 0 }
.privacy-link:hover { color:var(--accent); text-decoration:underline }
#clearLocal,#clearWithdrawn { color:var(--red) }
#withdrawn { display:grid; gap:12px }
#withdrawn a { color:var(--accent); text-decoration:underline }
#status[data-mode="paused"]::before { background:#da8a34 }
.privacy { max-width: 720px; margin: 4vh auto; padding: 24px; line-height: 1.8; overflow: auto; height: 92vh }
.privacy h2 { margin: 24px 0 8px }
.privacy p, .privacy li { margin: 12px 0 }
.privacy li { margin-left: 22px }
`);
  await prepareOutput(output,files);
  for(const [name,contents] of files)await writeFile(join(output,name),contents);
  return m;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const browser=process.argv[2]||'chrome';
  const mode=process.argv[3]||'offline';
  if(!['offline','draft','test','release'].includes(mode)||!['chrome','edge'].includes(browser))throw Error('需要 chrome 或 edge，模式 offline、draft、test 或 release。');
  const online=mode==='test'||mode==='release';
  const cfg=!online?{}:JSON.parse(await readFile(join(root,'.store-local',browser+'-'+mode+'.json'),'utf8'));
  if(online&&(!cfg.clientId||(!cfg.publicKey&&(browser==='chrome'||mode==='test'))||!cfg.itemId))throw Error('请先配置 OAuth 客户端、扩展公钥和 ID。');
  if(mode==='release'&&(/synthetic|placeholder|example|test/i.test(cfg.clientId)||/\.(example\.(org|com|net)|invalid|test)$/.test(cfg.brokerOrigin)))throw Error('拒绝将测试配置用于发布。');
  const dir=join(root,'store-build',browser+'-'+mode);
  await directory(join(root,'store-build'));
  const manifest=await buildStore(dir,{...cfg,browser,release:mode==='release',draft:mode==='draft'});
  console.log(extensionName,manifest.version_name,dir);
}
