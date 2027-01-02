import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readdir, readFile, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runInNewContext} from 'node:vm';
import {setImmediate as nextTurn} from 'node:timers/promises';
import {buildCloud} from '../build-cloud.mjs';

const root = new URL('../',import.meta.url);
const hosts = ['https://login.microsoftonline.com','https://graph.microsoft.com',
  'https://*.files.1drv.com','https://*.storage.live.com','https://*.livefilestore.com',
  'https://my.microsoftpersonalcontent.com'];
const code = ['index.html','bridge.svg','app.js','style.css','background.js','client.mjs',
  'graph.mjs','store.mjs','engine.mjs','records.mjs','audit-html.mjs'];

test('云同步构建仅含前端、后台和指定模块，两个浏览器包使用相同来源和最小权限', async t => {
  const dir = await mkdtemp(join(tmpdir(),'bridge-cloud-build-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  await buildCloud(dir);
  await buildCloud(dir);
  assert.deepEqual((await readdir(dir)).sort(),['Chromium','Safari']);
  for (const variant of ['Chromium','Safari']) {
    const bundle = join(dir,variant);
    const m = JSON.parse(await readFile(join(bundle,'manifest.json'),'utf8'));
    assert.equal(m.manifest_version,3);
    assert.equal(m.name,'书签桥 · 云同步');
    assert.equal(m.version,'0.8.0');
    assert.deepEqual(m.permissions,['storage','alarms']);
    assert.deepEqual(m.host_permissions,hosts.map(h=>h+'/*'));
    for (const key of ['optional_permissions','optional_host_permissions','content_scripts',
      'web_accessible_resources','externally_connectable','chrome_url_overrides']) assert.ok(!(key in m));
    assert.equal(m.options_page,'index.html');
    assert.ok(!m.action.default_popup);
    assert.deepEqual(m.background,variant==='Chromium'
      ? {service_worker:'background.js',type:'module'}
      : {scripts:['background.js'],persistent:false,type:'module'});
    const rules = m.content_security_policy.extension_pages.split(/;\s*/);
    assert.ok(rules.includes("default-src 'none'"));
    assert.ok(rules.includes("script-src 'self'"));
    assert.ok(rules.includes("object-src 'none'"));
    assert.ok(rules.includes("form-action 'none'"));
    const connections = rules.filter(s=>s.startsWith('connect-src'));
    assert.equal(connections.length,1);
    assert.deepEqual(connections[0].split(' ').slice(1).sort(),
      [...hosts,'https://files.1drv.com','https://storage.live.com','https://livefilestore.com'].sort());
    assert.doesNotMatch(m.content_security_policy.extension_pages,/unsafe|localhost|127\.0\.0\.1|http:\/\//);
    assert.deepEqual(m.action.default_icon,m.icons);
    assert.deepEqual(Object.keys(m.icons),['16','32','48','128']);
    assert.deepEqual((await readdir(bundle)).sort(),[...code,'manifest.json',...Object.values(m.icons)].sort());
    for (const [size,path] of Object.entries(m.icons)) {
      const png = await readFile(join(bundle,path));
      assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
      assert.equal(png.readUInt32BE(16),Number(size));
      assert.equal(png.readUInt32BE(20),Number(size));
    }
    for (const file of code) {
      const source = file==='audit-html.mjs' ? 'extension/' : 'shared/public/';
      const bytes = await readFile(join(bundle,file));
      assert.deepEqual(bytes,await readFile(new URL(source+file,root)));
      if (!/\.m?js$/.test(file)) continue;
      const text = bytes.toString();
      assert.doesNotMatch(text,/\bimport\s*\(|\b(?:chrome|browser)\.bookmarks\b/);
      for (const [,path] of text.matchAll(/\bfrom\s*['"]([^'"]+)['"]/g)) {
        assert.ok(path.startsWith('./') && code.includes(path.slice(2)),file+' 的导入路径超出发布包');
      }
    }
  }
  const extra = join(dir,'Chromium','private.html');
  await writeFile(extra,'本机资料');
  await assert.rejects(buildCloud(dir),/未识别/);
  assert.equal(await readFile(extra,'utf8'),'本机资料');
});

test('三端可预填同一公开应用 ID，默认发布包不包含本机配置',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'bridge-config-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const clientId='12345678-1234-1234-1234-123456789012';
  await assert.rejects(buildCloud(dir,{clientId:'invalid" value="'}),/公开客户端 ID/);
  await buildCloud(dir,{clientId});
  for (const folder of ['Chromium','Safari']) {
    const html=await readFile(join(dir,folder,'index.html'),'utf8');
    assert.ok(html.includes('id="clientId" value="'+clientId+'" readonly'));
  }
  await buildCloud(dir);
  assert.ok(!(await readFile(join(dir,'Chromium','index.html'),'utf8')).includes(clientId));
});

// 只给后台脚本注入模拟的事件、标签页和同步方法，不加载实际的网络客户端。
async function loadWorker(globalName, existing) {
  const calls = {created:[],tabs:[],syncs:[],warnings:[],alarm:existing};
  function event(name) {
    return {addListener(fn) { assert.equal(calls[name],undefined); calls[name]=fn; }};
  }
  const api = {
    alarms:{
      onAlarm:event('tick'),
      get:async name=>{ calls.name=name; return calls.alarm; },
      create:async (name,info)=>{ calls.alarm={name,...info}; calls.created.push(calls.alarm); }
    },
    runtime:{onInstalled:event('install'),onStartup:event('startup'),getURL:s=>'extension://test/'+s},
    action:{onClicked:event('click')},
    tabs:{create:async ({url})=>{calls.tabs.push(url);}}
  };
  const file = await readFile(new URL('shared/public/background.js',root),'utf8');
  const line = "import {sync} from './client.mjs';";
  assert.ok(file.startsWith(line));
  assert.doesNotMatch(file,/\b(document|window|setInterval|setTimeout|localStorage)\b/);
  runInNewContext(file.slice(line.length),{
    [globalName]:api, console:{warn:(...args)=>calls.warnings.push(args)},
    sync:options=>{calls.syncs.push({...options});return calls.wait?.();}
  });
  await nextTurn();
  return calls;
}

test('Chromium 与 Safari 后台补建丢失的闹钟，自动同步只响应本扩展的周期事件', async () => {
  for (const name of ['chrome','browser']) {
    const w = await loadWorker(name);
    assert.deepEqual(w.created,[{name:w.name,delayInMinutes:1,periodInMinutes:1}]);
    await w.click();
    assert.deepEqual(w.tabs,['extension://test/index.html']);
    await w.tick({name:'other'});
    assert.equal(w.syncs.length,0);
    await w.install();
    await w.startup();
    await w.tick(w.alarm);
    assert.deepEqual(w.syncs,Array(3).fill({background:true}));
    assert.equal(w.created.length,1);
    w.alarm=undefined;
    await w.startup();
    assert.equal(w.created.length,2);
    w.alarm.periodInMinutes=5;
    await w.click();
    await nextTurn();
    assert.equal(w.created.length,3);
    assert.equal(w.alarm.periodInMinutes,1);
  }
});

test('后台保留既有倒计时，重叠任务只执行一次，失败时不泄露详情且下次可重试', async () => {
  const w = await loadWorker('browser',{periodInMinutes:1});
  assert.equal(w.created.length,0);
  let finish;
  w.wait=()=>new Promise(resolve=>{finish=resolve;});
  const pending = [w.startup(),w.install(),w.tick({name:w.name})];
  await nextTurn();
  assert.equal(w.syncs.length,1);
  finish();
  await Promise.all(pending);
  w.wait=()=>{throw new Error('sensitive-example');};
  await w.tick({name:w.name});
  assert.equal(w.warnings.length,1);
  assert.doesNotMatch(JSON.stringify(w.warnings),/sensitive-example/);
  w.wait=null;
  await w.tick({name:w.name});
  assert.equal(w.syncs.length,3);
});
