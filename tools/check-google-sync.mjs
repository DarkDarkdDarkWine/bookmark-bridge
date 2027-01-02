// node tools/check-google-sync.mjs [--edge] [--upgrade] [--wait-alarm]
// 仅使用临时配置和本次生成的测试材料。Playwright 拦截脚本请求，浏览器离线且禁止外部解析。
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash, createHmac, randomBytes} from 'node:crypto';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright';
import {buildGoogle} from '../build-google.mjs';

const args=process.argv.slice(2);
assert(args.every(a=>['--edge','--upgrade','--wait-alarm'].includes(a)));
const temp=await mkdtemp(join(tmpdir(),'bb-google-check-'));
const out=join(temp,'extension'), extension=join(out,'Chromium');
const url='https://script.google.com/macros/s/SyntheticDeployment_1/exec';
const secret=randomBytes(32).toString('hex'), key=randomBytes(32);
const initial={title:'合成收藏',url:'https://example.org/probe?test=1#first'};
const contexts=new Set(), errors=[];
let head={revision:0,id:'',hash:''}, snapshot='';

// 仅模拟新建的快照库。每笔写入都验证签名、前置版本和密文，拒绝所有其他请求。
function respond(request) {
  assert.equal(request.url(),url);
  assert.equal(request.method(),'POST');
  const packet=request.postData();
  assert(!packet.includes(secret)&&!packet.includes('example.org'));
  const {body,mac}=JSON.parse(packet);
  assert.equal(mac,createHmac('sha256',secret).update(body).digest('hex'));
  const data=JSON.parse(body);
  assert.equal(data.sandbox,false);
  if(data.op==='list') {
    assert.equal(data.compact,true);
    return {items:[],pageToken:'',snapshot:head};
  }
  if(data.op==='snapshot') {
    assert.equal(data.revision,head.revision);
    return {text:snapshot};
  }
  assert.equal(data.op,'commit');
  assert.deepEqual(data.base,head);
  assert.deepEqual(data.legacy,[]);
  snapshot=data.text;
  head={revision:head.revision+1,id:'synthetic_slot_'+(head.revision%8),
    hash:createHash('sha256').update(snapshot).digest('hex')};
  return {snapshot:head};
}

async function oldBuild() {
  // 只取已发布标签的构建输入。不要在工作区切分支，也不要改正在使用的扩展目录。
  const dir=join(temp,'old');
  const git=(...args)=>execFileSync('git',args,{cwd:dirname(import.meta.dirname)});
  const tag='v0.11.0';
  assert.equal(git('rev-parse',tag+'^{commit}').toString().trim(),'cf1e42a02f7687dcbad8ecdbdaa0f0ab0b34983c');
  const files=git('ls-tree','--name-only','-r',tag,'--','build-cloud.mjs','build-google.mjs',
    'google','shared/public','extension/audit-html.mjs').toString().trim().split('\n');
  for(const name of files) {
    await mkdir(dirname(join(dir,name)),{recursive:true});
    await writeFile(join(dir,name),git('show',tag+':'+name));
  }
  const old=await import(pathToFileURL(join(dir,'build-google.mjs')).href);
  await old.buildGoogle(out);
}
async function launch(label,channel='chromium') {
  const context=await chromium.launchPersistentContext(join(temp,label),{
    channel,headless:true,offline:true,args:['--disable-sync','--host-resolver-rules=MAP * ~NOTFOUND',
      '--disable-extensions-except='+extension,'--load-extension='+extension]
  });
  contexts.add(context);
  context.setDefaultTimeout(12000);
  context.on('weberror',e=>errors.push(e.error()));
  await context.route(/^https?:/,async route=>{
    try {await route.fulfill({json:{ok:true,result:respond(route.request())}});}
    catch(e) {errors.push(e);await route.abort();}
  });
  // 仅让界面允许点同步；浏览器网络仍是 offline。
  await context.addInitScript(()=>Object.defineProperty(navigator,'onLine',{get:()=>true}));
  const worker=context.serviceWorkers()[0]??await context.waitForEvent('serviceworker');
  const page=await context.newPage();
  await page.goto(new URL('index.html',worker.url()).href);
  const version=await page.evaluate(()=>chrome.runtime.getManifest().version);
  console.log(label,channel,context.browser().version(),version);
  return page;
}
const launchBoth=()=>Promise.all([launch('A'),launch('B',args.includes('--edge')?'msedge':'chromium')]);
async function closeAll() {
  await Promise.all([...contexts].map(c=>c.close()));
  contexts.clear();
}
const bar=page=>page.evaluate(async()=>{
  const [root]=await chrome.bookmarks.getTree();
  return root.children.find(n=>n.folderType==='bookmarks-bar'||n.id==='1');
});
const items=async page=>(await bar(page)).children.map(({title,url})=>({title,url}));
const click=(page,id)=>page.locator('#'+id).click();
async function connect(page,first) {
  assert.deepEqual(await items(page),[]);
  if(first)await page.evaluate(data=>chrome.bookmarks.create(data),{...initial,parentId:(await bar(page)).id});
  const before=await items(page);
  const attach=(id,name,buffer)=>page.locator('#'+id).setInputFiles({name,buffer,mimeType:'application/octet-stream'});
  await attach('pair','test.bbpair',Buffer.from(JSON.stringify({format:'bookmark-bridge/google/1',url,secret})));
  await attach('key','test.key',key);
  if(first)await attach('seed','test.html',Buffer.from('<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><p>'+
    '<DT><H3 PERSONAL_TOOLBAR_FOLDER="true">Bar</H3><DL><p><DT><A HREF="'+initial.url+'">'+initial.title+'</A></DL><p></DL><p>'));
  await click(page,'connect');
  await page.locator('#proceed').waitFor();
  assert.equal(head.revision,first?0:1);
  await click(page,'proceed');
  await click(page,'nativeSettings');
  await click(page,'nativePreview');
  await page.locator('#nativeConfirm:enabled').waitFor();
  assert.match(await page.locator('#nativeSummary').innerText(),first?/只建立关联/:/本机为空/);
  assert.deepEqual(await items(page),before);
  await click(page,'nativeConfirm');
  await page.locator('#nativeNote').filter({hasText:'已启用原生双向同步'}).waitFor();
  await click(page,'nativeClose');
  assert.deepEqual(await items(page),[initial]);
  assert.equal(head.revision,1);
}
async function sync(page,mode='saved') {
  await click(page,'sync');
  await page.locator('#sync:enabled').waitFor();
  assert.equal(await page.locator('#status').getAttribute('data-mode'),mode,await page.locator('#banner').textContent());
}
async function alarm(source,target) {
  const urls=[source.url(),target.url()];
  const worker=source.context().serviceWorkers()[0], receiver=target.context();
  const next=await target.evaluate(()=>chrome.alarms.get('bookmark-bridge-cloud-sync'));
  assert.equal(next.periodInMinutes,1);
  const id=(await bar(source)).children[0].id;
  await Promise.all([source.close(),target.close()]);
  const change={...initial,title:'关页后改名'};
  await worker.evaluate(({id,title})=>chrome.bookmarks.update(id,{title}),{id,title:change.title});
  for(let i=0;i<80&&head.revision===1;i++)await delay(100);
  assert.equal(head.revision,2,'未收到原生改名事件');
  console.log('收藏页均已关闭，等待接收端闹钟');
  await delay(Math.max(0,next.scheduledTime-Date.now())+5000);
  const check=await receiver.newPage();
  // 只打开静态资源，不执行页面同步。
  await check.goto(new URL('bridge.svg',urls[1]).href);
  assert.equal(await check.locator('script').count(),0);
  const fired=await check.evaluate(()=>chrome.alarms.get('bookmark-bridge-cloud-sync'));
  assert(fired.scheduledTime>next.scheduledTime);
  assert.deepEqual(await items(check),[change]);
  await check.close();
  console.log('关页后原生事件与闹钟同步通过');
  return Promise.all([source,target].map(async(p,i)=>{
    const page=await p.context().newPage();
    await page.goto(urls[i]);
    return page;
  }));
}
async function operations(a,b) {
  const [kept]=await items(a);
  const same={...kept,title:'同址保留两份'};
  const start=head.revision;
  await b.evaluate(data=>chrome.bookmarks.create(data),{...same,parentId:(await bar(b)).id});
  await sync(b);await sync(a);
  assert.deepEqual(await items(a),[kept,same]);
  const survivor=(await bar(b)).children[1].id;
  await a.evaluate(id=>chrome.bookmarks.remove(id),(await bar(a)).children[0].id);
  await sync(a);await sync(b);
  assert.deepEqual(await items(b),[same]);
  assert.equal((await bar(b)).children[0].id,survivor);
  assert.equal(head.revision,start+2);
  const batch=Array.from({length:10},(_,i)=>({title:'回填'+i,url:'https://example.org/item/'+i}));
  await b.evaluate(async({batch,parentId})=>{
    for(const entry of batch)await chrome.bookmarks.create({...entry,parentId});
  },{batch,parentId:(await bar(b)).id});
  await sync(b,'attention');
  await sync(a);
  assert.deepEqual(await items(a),[same]);
  await click(b,'nativeSettings');
  await click(b,'nativeReview');
  await b.locator('#nativeConfirm:enabled').waitFor();
  const summary=await b.locator('#nativeSummary').innerText();
  assert.match(summary,/新增 10 项，移除 0 项/);
  for(const item of batch)assert(summary.includes(item.url)&&summary.includes(item.title));
  assert.equal(head.revision,start+2);
  await click(b,'nativeConfirm');
  await b.locator('#nativeNote').filter({hasText:'已启用原生双向同步'}).waitFor();
  await click(b,'nativeClose');
  for(const p of [a,b,a,b]){
    await sync(p);
    assert.deepEqual(await items(p),[same,...batch]);
  }
  assert.equal(head.revision,start+3,'批量确认与重复收发只能产生一份快照');
  console.log('双向同步、同址保留、单条删除、批量回填确认及幂等检查通过');
}

try {
  if(args.includes('--upgrade'))await oldBuild();
  else await buildGoogle(out);
  let [a,b]=await launchBoth();
  await connect(a,true);
  await connect(b,false);
  if(args.includes('--upgrade')){
    const previous=[a.url(),b.url()];
    const versions=()=>Promise.all([a,b].map(page=>page.evaluate(()=>chrome.runtime.getManifest().version)));
    const ids=()=>Promise.all([a,b].map(async page=>(await bar(page)).children.map(n=>n.id)));
    assert.deepEqual(await versions(),['0.11.0','0.11.0']);
    const before=await ids();
    await closeAll();
    await buildGoogle(out);
    [a,b]=await launchBoth();
    assert.deepEqual([a.url(),b.url()],previous);
    for(const version of await versions())assert.notEqual(version,'0.11.0');
    assert.deepEqual(await ids(),before);
    for(const page of [a,b]){
      await page.locator('#nativeLabel').filter({hasText:'已开启'}).waitFor();
      await sync(page);
      assert.deepEqual(await items(page),[initial]);
    }
    assert.equal(head.revision,1);
    console.log('原位升级后无须重新配对，原生关联保留且无多余快照');
  }
  if(args.includes('--wait-alarm'))[a,b]=await alarm(a,b);
  await operations(a,b);
}finally{
  await closeAll();
  await rm(temp,{recursive:true,force:true});
  if(errors.length)throw new AggregateError(errors,'浏览器或模拟云端报错');
}
