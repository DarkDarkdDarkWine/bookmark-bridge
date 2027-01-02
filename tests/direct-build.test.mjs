import test from 'node:test';
import assert from 'node:assert/strict';
import {link,mkdir,mkdtemp,readdir,readFile,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {generateKeyPairSync} from 'node:crypto';
import {buildStore,extensionId} from '../build-store.mjs';
import {createAccess,scope} from '../direct/identity.mjs';

async function folder(t) {
  const path=await mkdtemp(join(tmpdir(),'bb-direct-package-'));
  t.after(()=>rm(path,{force:true,recursive:true}));
  return path;
}
const clientId='123456789012-synthetic.apps.googleusercontent.com';
const messageFile='_locales/zh_CN/messages.json';

async function verifyLocale(dir,manifest,online=false) {
  assert.equal(manifest.default_locale,'zh_CN');
  assert.deepEqual(await readdir(join(dir,'_locales')),['zh_CN']);
  assert.deepEqual(await readdir(join(dir,'_locales','zh_CN')),['messages.json']);
  const messages=JSON.parse(await readFile(join(dir,messageFile),'utf8'));
  assert.equal(manifest.name,'__MSG_extensionName__');
  assert.equal(manifest.description,'__MSG_extensionDescription__');
  assert.equal(manifest.action.default_title,'__MSG_actionTitle__');
  assert.equal(messages.extensionName.message,'书签桥 · Bookmark Bridge');
  assert.match(messages.extensionDescription.message,online?/Google Drive/:/不连接网盘/);
  assert.equal(messages.actionTitle.message,'打开书签桥');
}

test('离线预览无权限、无公网连接、保留示例和隐私说明',async t=>{
  for(const browser of ['edge','chrome']) {
    const dir=await folder(t);
    const m=await buildStore(dir,{browser});
    await verifyLocale(dir,m);
    assert.deepEqual(m.permissions,[]);
    assert.deepEqual(m.host_permissions,[]);
    assert.match(m.content_security_policy.extension_pages,/connect-src 'none'/);
    assert(!m.oauth2&&!m.key);
    assert.match(await readFile(join(dir,'index.html'),'utf8'),/privacy.html/);
    assert.match(await readFile(join(dir,'privacy.html'),'utf8'),/隐藏的应用数据/);
    assert.match(await readFile(join(dir,'app.js'),'utf8'),/async function refresh/);
    await assert.rejects(buildStore(dir,{browser,release:true}),/正式商店/);
  }
});

test('联网包限定到单一 Drive 应用权限，去除旧脚本、账户配对表单和多余文件',async t=>{
  const dir=await folder(t);
  const m=await buildStore(dir,{clientId});
  await verifyLocale(dir,m,true);
  assert.deepEqual(m.oauth2,{client_id:clientId,scopes:[scope]});
  assert.deepEqual(m.permissions,['alarms','bookmarks','identity']);
  assert.deepEqual(m.host_permissions,['https://www.googleapis.com/*']);
  assert(!m.key&&!m.content_scripts&&!m.externally_connectable);
  const names=(await readdir(dir,{withFileTypes:true})).filter(f=>f.isFile()).map(f=>f.name);
  names.push(messageFile);
  assert(!names.includes('gdrive.mjs'));
  for(const file of names.filter(f=>!f.endsWith('.png'))) {
    const text=await readFile(join(dir,file),'utf8');
    assert.doesNotMatch(text,/script\.google|\.bbpair|client_secret|removeTree|eval\s*\(|\bimport\s*\(/i);
    for(const [,path] of text.matchAll(/\bfrom\s*['"]([^'"]+)['"]/g))assert(path.startsWith('./')&&names.includes(path.slice(2)),path);
  }
  const html=await readFile(join(dir,'index.html'),'utf8');
  const ids=Array.from(html.matchAll(/\bid="([^"]+)"/g),m=>m[1]);
  assert.equal(new Set(ids).size,ids.length);
  for(const key of ['connect','proceed','demo','nativeSettings','reauth','backupFile','forget',
    'withdrawConsent','withdrawSetup','withdrawn','renewConsent','clearWithdrawn','googleConnections'])assert(ids.includes(key));
  assert.match(html,/href="https:\/\/myaccount\.google\.com\/connections"/);
  assert.doesNotMatch(html,/id="(pair|key|clientId|seed|sandbox)"/);
  await writeFile(join(dir,'extra.txt'),'test');
  await assert.rejects(buildStore(dir,{clientId}),/未知文件/);
});

test('开发公钥确定测试 ID，正式商店包不含开发 key，Edge 不误用 Chrome 客户端',async t=>{
  const dir=await folder(t);
  const {publicKey}=generateKeyPairSync('rsa',{modulusLength:2048,publicKeyEncoding:{type:'spki',format:'der'}});
  const options={clientId,publicKey:publicKey.toString('base64')};
  const itemId=extensionId(options.publicKey);
  assert.match(itemId,/^[a-p]{32}$/);
  assert.equal((await buildStore(dir,options)).key,options.publicKey);
  await assert.rejects(buildStore(dir,{...options,itemId:'invalid',release:true}),/不一致/);
  await assert.rejects(buildStore(dir,{browser:'edge',clientId}),/Chrome/);
  await assert.rejects(buildStore(dir,{clientId:'wrong'}),/OAuth/);
  const release=await buildStore(dir,{...options,itemId,release:true});
  assert(!release.key);
  await verifyLocale(dir,release,true);
});

test('两个商店草稿仅声明简体中文，重复构建仍保留同样的本地化字段',async t=>{
  for(const browser of ['chrome','edge']){
    const dir=await folder(t);
    for(let i=0;i<2;i++){
      const m=await buildStore(dir,{browser,draft:true});
      assert.equal(m.version,'0.99.1');
      assert.match(m.version_name,/^0\.99\.1 /);
      assert.deepEqual(m.permissions,[]);
      await verifyLocale(dir,m);
    }
  }
});

test('语言包目录不允许增加其他语言、额外文件、硬链接或重定向目录',async t=>{
  const dir=await folder(t),outside=await folder(t);
  await buildStore(dir);
  const locale=join(dir,'_locales','zh_CN');
  for(const item of [join(dir,'_locales','en_US'),join(locale,'nested')]){
    await mkdir(item);
    await assert.rejects(buildStore(dir),/未知文件/);
    await rm(item,{recursive:true});
  }
  await writeFile(join(locale,'other.json'),'{}');
  await assert.rejects(buildStore(dir),/未知文件/);
  await rm(join(locale,'other.json'));
  const target=join(outside,'messages.json');
  await writeFile(target,'untouched');
  await rm(join(dir,messageFile));
  await link(target,join(dir,messageFile));
  await assert.rejects(buildStore(dir),/链接/);
  for(const path of [locale,join(dir,'_locales')]){
    await rm(path,{recursive:true});
    await symlink(outside,path,process.platform==='win32'?'junction':'dir');
    await assert.rejects(buildStore(dir),/链接/);
  }
  assert.equal(await readFile(target,'utf8'),'untouched');
});

test('授权仅在主动连接交互，令牌只随同一轮 Google Drive 请求发送，401 后中断',async()=>{
  const calls=[],scopeEvents=[];
  const access=createAccess({identity:{
    async getAuthToken(args){scopeEvents.push(args.interactive);return {token:'test-only',grantedScopes:[scope]};},
    async removeCachedAuthToken(args){assert.deepEqual(args,{token:'test-only'});calls.push('removed');}
  },fetcher:async(url,options)=>{
    assert.equal(options.redirect,'error');
    assert.equal(options.credentials,'omit');
    assert.equal(options.headers.get('authorization'),'Bearer test-only');
    calls.push(url);
    return new Response(null,{status:401});
  }});
  const session=await access.authorize(true);
  for(const url of ['https://example.com/drive/v3/files','https://www.googleapis.com/other','http://www.googleapis.com/drive/v3/files'])
    await assert.rejects(session.request(url),/非 Drive/);
  await assert.rejects(session.account(),/重新授权/);
  await assert.rejects(session.account(),/重新授权/);
  assert.equal(calls.length,2);
  assert.equal(calls[1],'removed');
  await access.authorize();
  assert.deepEqual(scopeEvents,[true,false]);
});
test('拒绝缺少应用数据权限的授权，不回显登录失败详情',async()=>{
  const identity={async getAuthToken(){return {token:'test',grantedScopes:[]};}};
  await assert.rejects(createAccess({identity}).authorize(),/重新授权/);
  identity.getAuthToken=async()=>{throw Error('sensitive');};
  await assert.rejects(createAccess({identity}).authorize(true),e=>!e.message.includes('sensitive'));
});

test('后台只查询账号标识，限流遵守 Retry-After 且不立即重放请求',async()=>{
  let calls=0;
  const session=await createAccess({
    identity:{getAuthToken:async()=>({token:'test'})},
    fetcher:async url=>{
      calls++;
      assert.equal(new URL(url).searchParams.get('fields'),'user(permissionId)');
      return Response.json({error:{errors:[{reason:'userRateLimitExceeded'}]}},{status:403,headers:{'Retry-After':'100'}});
    }
  }).authorize();
  await assert.rejects(session.account(),e=>e.retryAfter===100000&&e.message.includes('请求受限'));
  assert.equal(calls,1);
});

test('扩展清单、工具栏、收藏页和标签页使用同一组品牌图标',async t=>{
  const dir=await folder(t);
  const m=await buildStore(dir,{clientId});
  assert.deepEqual(m.icons,m.action.default_icon);
  assert.deepEqual(Object.keys(m.icons),['16','32','48','128']);
  for(const [size,name] of Object.entries(m.icons)) {
    const png=await readFile(join(dir,name));
    assert.deepEqual(png,await readFile(new URL('../brand/icon-'+size+'.png',import.meta.url)));
    assert.equal(png.readUInt32BE(16),Number(size));
    assert.equal(png.readUInt32BE(20),Number(size));
    assert.equal(png[25],6);
  }
  const html=await readFile(join(dir,'index.html'),'utf8');
  assert.equal(html.match(/class="brand-mark" src="icon-128.png"/g)?.length,2);
  assert.match(html,/rel="icon".*href="icon-32.png"/);
  assert.doesNotMatch(html,/i-logo/);
});
