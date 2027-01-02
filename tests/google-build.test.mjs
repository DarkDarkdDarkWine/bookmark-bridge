import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildGoogle} from '../build-google.mjs';

test('Google 版只构建 Chromium，限定脚本站点权限、表单和本机缓存',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'bb-google-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await buildGoogle(dir);
  await buildGoogle(dir);
  assert.deepEqual(await readdir(dir),['Chromium']);
  const folder=join(dir,'Chromium'),read=name=>readFile(join(folder,name),'utf8');
  const m=JSON.parse(await read('manifest.json'));
  assert.equal(m.version,'0.12.0');
  assert.equal(m.name,'书签桥 · Google Drive');
  assert.deepEqual(m.permissions,['storage','alarms','bookmarks']);
  const hosts=['https://script.google.com','https://script.googleusercontent.com'];
  assert.deepEqual(m.host_permissions,hosts.map(h=>h+'/*'));
  assert.equal(m.content_security_policy.extension_pages.split('connect-src ').at(-1),hosts.join(' '));
  assert.deepEqual(m.background,{service_worker:'background.js',type:'module'});
  assert(!m.content_scripts&&!m.optional_permissions&&!m.externally_connectable);
  const names=await readdir(folder);
  assert.equal(names.length,23);
  assert.ok(names.includes('bridge.svg') && !names.includes('client-core.mjs'));
  assert.match(await read('index.html'),/核对批量变更/);
  assert.match(await read('native-panel.js'),/确认上传本批变更/);
  assert.match(await read('background.js'),/onCreated.*onChanged.*onMoved.*onRemoved/);
  assert.match(await read('app.js'),/native-state/);
  assert.ok(!names.includes('graph.mjs')&&!names.includes('Code.gs'));
  const html=await read('index.html');
  assert.doesNotMatch(html,/微软|OneDrive|三端|Safari|clientId|loginLink/);
  const ids=Array.from(html.matchAll(/\bid="([^"]+)"/g),m=>m[1]);
  assert.equal(new Set(ids).size,ids.length);
  for (const key of ['connect','sandbox','pair','key','seed','proceed','cancelSetup','demo','nativeSettings','nativePanel','nativeConfirm','nativeBackup']) assert(ids.includes(key));
  for (const file of names.filter(n=>/\.m?js$/.test(n))) {
    const src=await read(file);
    for (const [,path] of src.matchAll(/\bfrom\s*['"]([^'"]+)['"]/g)) {
      assert(path.startsWith('./')&&names.includes(path.slice(2)),file+' '+path);
    }
    assert.doesNotMatch(src,/removeTree|\bimport\s*\(/);
  }
  assert.match(await read('store.mjs'),/bookmark-bridge-google-1/);
  await writeFile(join(folder,'untracked.bbpair'),'fake');
  await assert.rejects(buildGoogle(dir),/未识别/);
});

test('Google 云端脚本仅使用 Drive 文件权限和高级 Drive v3 服务',async()=>{
  const data=JSON.parse(await readFile(new URL('../google/appsscript.json',import.meta.url),'utf8'));
  assert.deepEqual(data.oauthScopes,['https://www.googleapis.com/auth/drive.file']);
  assert.deepEqual(data.dependencies.enabledAdvancedServices,[{userSymbol:'Drive',version:'v3',serviceId:'drive'}]);
  assert.deepEqual(data.webapp,{access:'ANYONE_ANONYMOUS',executeAs:'USER_DEPLOYING'});
});

test('原生后台把连续事件合并一次，批量导入结束再采集，并始终保留定时检查',async t=>{
  const {runInNewContext}=await import('node:vm');
  const dir=await mkdtemp(join(tmpdir(),'bb-worker-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await buildGoogle(dir);
  const src=await readFile(join(dir,'Chromium','background.js'),'utf8');
  const listeners={},timers=new Set(),calls=[];
  const event=name=>({addListener(fn){listeners[name]=fn;}});
  const bookmarks=Object.fromEntries(['onCreated','onChanged','onMoved','onRemoved','onChildrenReordered',
    'onImportBegan','onImportEnded'].map(name=>[name,event(name)]));
  const chrome={bookmarks,action:{onClicked:event('click')},runtime:{onInstalled:event('install'),onStartup:event('startup')},
    alarms:{get:async()=>({periodInMinutes:1}),onAlarm:event('tick')}};
  const sync=async input=>{calls.push({...input});};
  runInNewContext(src.replace("import {sync} from './client.mjs';",''),{
    chrome,sync,setTimeout(fn,delay){assert.equal(delay,1500);timers.add(fn);return fn;},clearTimeout(fn){timers.delete(fn);}
  });
  for(const name of ['onCreated','onChanged','onMoved','onRemoved','onChildrenReordered'])listeners[name]();
  assert.equal(timers.size,1);
  listeners.onImportBegan();
  listeners.onCreated();
  assert.equal(timers.size,0);
  listeners.onImportEnded();
  assert.equal(timers.size,1);
  [...timers][0]();
  assert.deepEqual(calls,[{background:true,event:true}]);
  await listeners.tick({name:'bookmark-bridge-cloud-sync'});
  assert.deepEqual(calls.at(-1),{background:true});
});
