// 两个全新配置使用真实扩展页、书签 API 和后台事件。仅在临时包中注入合成授权。
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright';
import {buildStore} from '../build-store.mjs';
import {fakeDrive} from '../tests/direct-drive-fake.mjs';

const args = process.argv.slice(2);
assert(args.every(a => ['--edge','--wait-alarm'].includes(a)));
const drive = fakeDrive(), contexts = [], errors = [];
const temp = await mkdtemp(join(tmpdir(), 'bridge-native-'));
const out = join(temp, 'extension');
const initial = {title:'合成书签', url:'https://example.org/bridge-ci?x=1#one'};
const writes = () => drive.calls.filter(c => c.method !== 'GET').length;

async function routeRequest(route) {
  const req = route.request();
  try {
    const url = new URL(req.url());
    assert.equal(url.origin, 'https://www.googleapis.com');
    assert.equal(req.headers().authorization, 'Bearer synthetic-access');
    const response = url.pathname === '/drive/v3/about'
      ? Response.json({user:{permissionId:'ci-user', emailAddress:'ci@example.org'}})
      : await drive.request(req.url(), {method:req.method(), headers:req.headers(), body:req.postData(),
          cache:'no-store', redirect:'error'});
    await route.fulfill({status:response.status, headers:Object.fromEntries(response.headers), body:await response.text()});
  } catch (error) {
    errors.push(error.message);
    await route.abort();
  }
}

async function profile(name, channel = 'chromium') {
  const context = await chromium.launchPersistentContext(join(temp, name), {
    channel, headless:true, offline:true,
    args:['--disable-sync', '--host-resolver-rules=MAP * ~NOTFOUND',
      '--disable-extensions-except=' + out, '--load-extension=' + out]
  });
  contexts.push(context);
  context.setDefaultTimeout(8000);
  await context.route(/^https?:/, routeRequest);
  // 页面仅允许触发拦截后的内存请求，Chromium 本身仍处于离线模式。
  await context.addInitScript(() => Object.defineProperty(navigator, 'onLine', {get:() => true}));
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(new URL('index.html', worker.url()).href);
  await page.locator('#onlineInfo').waitFor();
  console.log(name, channel, context.browser()?.version());
  return page;
}

const tree = page => page.evaluate(() => chrome.bookmarks.getTree());
const matches = page => page.evaluate(url => chrome.bookmarks.search({url}), initial.url);
async function enable(page, first) {
  const before = await tree(page);
  async function preview() {
    await page.locator('#connect').click();
    await page.locator('#proceed').waitFor();
    const summary = await page.locator('#seedSummary').innerText();
    assert.match(summary, first ? /确认后会上传本机的 1 条书签/ : /已找到云端的 1 条书签/);
    assert.equal(writes(), first ? 0 : 2);
    assert.deepEqual(await tree(page), before);
  }
  await preview();
  if (first) {
    await page.locator('#cancelSetup').click();
    await page.locator('#connect').waitFor();
    assert.equal(drive.files.size, 0);
    await preview();
  }
  await page.locator('#proceed').click();
  await page.locator('#nativePreview').click();
  await page.locator('#nativeConfirm').waitFor();
  assert.match(await page.locator('#nativeSummary').innerText(), first ? /只建立关联/ : /本机为空/);
  assert.deepEqual(await tree(page), before);
  assert.equal(writes(), 2);
  await page.locator('#nativeConfirm').click();
  await page.locator('#nativeNote').filter({hasText:'已启用原生双向同步'}).waitFor();
  await page.locator('#nativeClose').click();
  assert.deepEqual((await matches(page)).map(b => b.title), [initial.title]);
}

async function rename(source, target, title) {
  const [bookmark] = await matches(source);
  const count = writes() + 1;
  await source.evaluate(({id, title}) => chrome.bookmarks.update(id, {title}), {id:bookmark.id, title});
  // 修改端不点击同步，等待真实 onChanged 事件经后台去抖后提交。
  for (let i = 0; drive.files.size < count && i < 80; i++) await delay(100);
  assert.equal(drive.files.size, count, '未收到改名后的唯一快照');
  for (const page of [target, source, target]) {
    await page.locator('#sync').click();
    await page.locator('#sync:enabled').waitFor();
    assert.deepEqual((await matches(page)).map(n => n.title), [title]);
  }
  assert.equal(writes(), count, '重复拉取不应追加快照');
}

async function receiveByAlarm(source, target) {
  const worker = source.context().serviceWorkers()[0];
  const receiving = target.context();
  const alarm = page => page.evaluate(() => chrome.alarms.get('bookmark-bridge-cloud-sync'));
  const next = await alarm(target);
  assert.equal(next.periodInMinutes, 1);
  const [bookmark] = await matches(source);
  const title = '关闭收藏页后的改名';
  const privacy = new URL('privacy.html', target.url()).href;
  await Promise.all([source.close(), target.close()]);
  await worker.evaluate(({id, title}) => chrome.bookmarks.update(id, {title}), {id:bookmark.id, title});
  for (let i = 0; drive.files.size < 5 && i < 80; i++) await delay(100);
  assert.equal(drive.files.size, 5);
  console.log('收藏页均已关闭，等待接收端下一次原生闹钟。');
  await delay(Math.max(0, next.scheduledTime - Date.now()) + 5000);
  // 在无脚本的静态页中只读核对，避免打开收藏页触发同步。
  const check = await receiving.newPage();
  await check.goto(privacy);
  assert.equal(await check.locator('script').count(), 0);
  assert((await alarm(check)).scheduledTime > next.scheduledTime);
  assert.deepEqual((await matches(check)).map(n => n.title), [title]);
  assert.equal(writes(), 5);
  console.log('收到后台闹钟推送的原生改名。');
}

try {
  await buildStore(out, {browser:'chrome', clientId:'123456789012-synthetic.apps.googleusercontent.com'});
  const file = join(out, 'client.mjs');
  const source = await readFile(file, 'utf8');
  assert.match(source, /const access=createAccess\(\);/);
  await writeFile(file, source.replace('const access=createAccess();',
    "const access=createAccess({identity:{getAuthToken:async()=>({token:'synthetic-access'})}});"));
  const a = await profile('a');
  const b = await profile('b', args.includes('--edge') ? 'msedge' : 'chromium');
  await a.evaluate(async data => {
    const [root] = await chrome.bookmarks.getTree();
    const bar = root.children.find(n => n.folderType === 'bookmarks-bar' || n.id === '1');
    await chrome.bookmarks.create({parentId:bar.id, ...data});
  }, initial);
  await enable(a, true);
  await enable(b, false);
  await rename(a, b, '甲端原生改名');
  await rename(b, a, '乙端原生改名');
  assert.equal(writes(), 4);
  if (args.includes('--wait-alarm')) await receiveByAlarm(a, b);
  assert.deepEqual(errors, []);
  console.log('双配置通过：预览取消、确认建库、空端关联、原生改名事件、重复同步无副本。');
} catch (error) {
  if (errors.length) console.error(errors);
  throw error;
} finally {
  await Promise.allSettled(contexts.map(c => c.close()));
  await rm(temp, {recursive:true, force:true, maxRetries:5});
}
