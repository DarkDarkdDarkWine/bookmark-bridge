// 两个全新配置使用真实扩展页、书签 API 和后台事件。仅在临时包中注入合成授权。
// --relay 让第二端运行 Edge 构建和内存 Worker，--edge 指定第二端使用本机 Edge 浏览器。
// --operations 追加原生书签编辑、移动、排序、删除和回收站恢复回归。
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright';
import {buildStore} from '../build-store.mjs';
import {fakeDrive} from '../tests/direct-drive-fake.mjs';
import {buildRelay} from './ci-oauth-relay.mjs';
import {exerciseOperations} from './ci-operations.mjs';

const args = process.argv.slice(2);
assert(args.every(a => ['--edge','--relay','--wait-alarm','--operations'].includes(a)));
const drive = fakeDrive(), contexts = [], errors = [];
const requests = new WeakMap();
const countRequests = page => requests.get(page.context());
const temp = await mkdtemp(join(tmpdir(), 'bridge-native-'));
const out = join(temp, 'extension');
const initial = {title:'合成书签', url:'https://example.org/bridge-ci?x=1#one'};
const writes = () => drive.calls.filter(c => c.method !== 'GET').length;

async function routeRequest(route, relay) {
  const req = route.request();
  try {
    const url = new URL(req.url());
    let response;
    if (url.origin === relay?.brokerOrigin) {
      response = await relay.broker(req);
    } else {
      assert.equal(url.origin, 'https://www.googleapis.com');
      if (relay) relay.verifyDrive(req.headers().authorization);
      else assert.equal(req.headers().authorization, 'Bearer synthetic-access');
      response = url.pathname === '/drive/v3/about'
        ? Response.json({user:{permissionId:'ci-user', emailAddress:'ci@example.org'}})
        : await drive.request(req.url(), {method:req.method(), headers:req.headers(), body:req.postData(),
            cache:'no-store', redirect:'error'});
    }
    await route.fulfill({status:response.status, headers:Object.fromEntries(response.headers), body:await response.text()});
  } catch (error) {
    errors.push(error.message);
    await route.abort();
  }
}

async function profile(name, channel = 'chromium', relay) {
  const root = relay?.out ?? out;
  const context = await chromium.launchPersistentContext(join(temp, name), {
    channel, headless:true, offline:true,
    args:['--disable-sync', '--host-resolver-rules=MAP * ~NOTFOUND',
      '--disable-extensions-except=' + root, '--load-extension=' + root]
  });
  contexts.push(context);
  context.setDefaultTimeout(8000);
  requests.set(context, 0);
  await context.route(/^https?:/, route => {
    requests.set(context, requests.get(context) + 1);
    return routeRequest(route, relay);
  });
  if (relay) await context.exposeBinding('__ciExternalLogin', relay.login);
  // 页面仅允许触发拦截后的内存请求，Chromium 本身仍处于离线模式。
  await context.addInitScript(() => Object.defineProperty(navigator, 'onLine', {get:() => true}));
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(new URL('index.html', worker.url()).href);
  await page.locator('#onlineInfo').waitFor();
  const auth = await page.evaluate(() => ({
    id:chrome.runtime.id, origin:location.origin, redirect:chrome.identity.getRedirectURL('done')
  }));
  assert.equal(auth.origin, 'chrome-extension://' + auth.id);
  assert.equal(auth.redirect, 'https://' + auth.id + '.chromiumapp.org/done');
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

async function publishTitle(source, title) {
  const [bookmark] = await matches(source);
  const count = writes() + 1;
  await source.evaluate(({id, title}) => chrome.bookmarks.update(id, {title}), {id:bookmark.id, title});
  // 修改端不点击同步，等待真实 onChanged 事件经后台去抖后提交。
  for (let i = 0; drive.files.size < count && i < 80; i++) await delay(100);
  assert.equal(drive.files.size, count, '未收到改名后的唯一快照');
  return count;
}

async function rename(source, target, title) {
  const count = await publishTitle(source, title);
  for (const page of [target, source, target]) {
    await page.locator('#sync').click();
    await page.locator('#sync:enabled').waitFor();
    assert.deepEqual((await matches(page)).map(n => n.title), [title]);
  }
  assert.equal(writes(), count, '重复拉取不应追加快照');
}

async function receiveByAlarm(source, target) {
  const tabs = [source, target].map(page => ({context:page.context(), url:page.url()}));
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
  await check.close();
  return Promise.all(tabs.map(async ({context, url}) => {
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(url);
    await page.locator('#pause').waitFor();
    return page;
  }));
}

async function confirmAction(page, selector, answers) {
  const prompts = [];
  async function handle(dialog) {
    const accept = answers[prompts.length];
    prompts.push(dialog.message());
    await (accept ? dialog.accept() : dialog.dismiss());
  }
  page.on('dialog', handle);
  try {await page.locator(selector).click();}
  finally {page.off('dialog', handle);}
  assert.equal(prompts.length, answers.length, selector + ' 的确认次数异常');
  return prompts;
}

async function paused(page) {
  await page.locator('#status[data-mode="paused"]').waitFor();
  assert.equal(await page.locator('#pauseLabel').innerText(), '恢复同步');
  assert.equal(await page.locator('#sync').isVisible(), false);
  await page.locator('#clearLocal').waitFor();
}

async function pauseAndResume(a, b) {
  await b.locator('#pause').click();
  await paused(b);
  const before = countRequests(b);
  await b.reload();
  await paused(b);
  // 两边分别进行真实原生操作。触发浏览器联网恢复通知与后台书签事件，暂停端仍应零请求。
  const [original] = await matches(b);
  const added = {parentId:original.parentId, title:'暂停期间新增', url:'https://example.org/paused'};
  await b.evaluate(item => chrome.bookmarks.create(item), added);
  const local = await tree(b);
  const title = '暂停期间由另一端改名';
  const count = await publishTitle(a, title);
  await b.evaluate(() => window.dispatchEvent(new Event('online')));
  await b.waitForFunction(() => !document.querySelector('#sync').disabled);
  // 留足一次界面轮询及后台 1.5 秒去抖的时间。
  await delay(3200);
  await paused(b);
  assert.deepEqual(await tree(b), local, '暂停端不应接收云端原生写入');
  await confirmAction(b, '#pause', [false]);
  await paused(b);
  assert.equal(countRequests(b), before, '暂停期间不应访问 Drive，包括查询账号和目录');
  assert.equal(writes(), count);
  await confirmAction(b, '#pause', [true]);
  await b.locator('#sync:enabled').waitFor();
  await b.locator('#status[data-mode="saved"]').waitFor();
  assert.equal(writes(), count + 1, '恢复应只补发一次本机新增');
  for (const page of [a, b]) {
    await page.locator('#sync').click();
    await page.locator('#sync:enabled').waitFor();
    assert.deepEqual((await matches(page)).map(n => n.title), [title]);
    const found = await page.evaluate(url => chrome.bookmarks.search({url}), added.url);
    assert.deepEqual(found.map(n => n.title), [added.title]);
  }
  assert.equal(writes(), count + 1);
}

async function withdrawn(page) {
  await page.locator('#withdrawn').waitFor();
  await page.locator('#renewConsent').waitFor();
  assert.equal(await page.locator('#googleConnections').getAttribute('href'), 'https://myaccount.google.com/connections');
  for (const id of ['library', 'sync', 'connect', 'newBookmark'])
    assert.equal(await page.locator('#' + id).isVisible(), false, '撤回时仍可操作 ' + id);
  assert.equal(await page.locator('#results a').count(), 0, '撤回后不应残留已解密的书签列表');
}

async function withdrawAndRenew(page) {
  // 同一安装中的第二个标签页应立即停用。整个测试只使用临时资料及已拦截的模拟云端。
  const other = await page.context().newPage();
  other.on('pageerror', error => errors.push(error.message));
  try {
    // 仅在第二个临时标签中拦下一次账号查询。记录真正的 AbortSignal 事件，
    // 不把刷新或关闭页面导致的网络中断当成扩展主动取消请求。
    await other.addInitScript(() => {
      const send = globalThis.fetch;
      globalThis.fetch = (input, options) => {
        if (sessionStorage.ciFetch !== 'next' ||
            new URL(input.url ?? input, location.href).pathname !== '/drive/v3/about') return send(input, options);
        const signal = options?.signal ?? input.signal;
        if (!signal) throw Error('账号查询缺少中止信号');
        sessionStorage.ciFetch = 'pending';
        return new Promise((_, reject) => {
          signal.addEventListener('abort', () => {
            sessionStorage.ciFetch = 'aborted';
            reject(signal.reason);
          }, {once:true});
        });
      };
    });
    await other.goto(page.url());
    await other.locator('#sync:enabled').waitFor();
    await confirmAction(page, '#withdrawConsent', [false]);
    await page.locator('#sync:enabled').waitFor();
    const native = await tree(page), cloud = structuredClone(drive.files);
    await other.evaluate(() => {sessionStorage.ciFetch = 'next';});
    await other.locator('#sync').click();
    await other.waitForFunction(() => sessionStorage.ciFetch === 'pending');
    const before = countRequests(page);
    await confirmAction(page, '#withdrawConsent', [true]);
    await Promise.all([withdrawn(page), withdrawn(other)]);
    assert.equal(await other.evaluate(() => sessionStorage.ciFetch), 'aborted', '跨页撤回应主动中止在途请求');
    assert.deepEqual(await tree(page), native, '撤回同意不应改写原生收藏');
    await other.reload();
    await withdrawn(other);
    const [item] = await matches(page);
    await page.evaluate(id => chrome.bookmarks.update(id, {title:'撤回期间本机改名'}), item.id);
    const changed = await tree(page);
    await other.evaluate(() => window.dispatchEvent(new Event('online')));
    await delay(3200); // 跨过后台书签事件去抖和至少一轮页面刷新。
    await Promise.all([withdrawn(page), withdrawn(other)]);
    await confirmAction(other, '#renewConsent', [false]);
    await withdrawn(other);
    await confirmAction(other, '#renewConsent', [true]);
    await paused(other);
    await page.reload();
    await paused(page);
    assert.deepEqual(await tree(page), changed, '同意后应保留撤回期间的本机修改');
    assert.equal(countRequests(page), before, '撤回、刷新和重新同意不能发出 Drive 或授权请求');
    assert.deepEqual(drive.files, cloud, '重新同意后仍须等待用户明确恢复同步');
  } finally {await other.close();}
}

async function clearPaused(page, pending) {
  await paused(page);
  const native = await tree(page), before = countRequests(page), cloud = structuredClone(drive.files);
  const url = 'https://example.org/ci-local-only';
  if (pending) {
    await page.locator('#newBookmark').click();
    await page.locator('#title').fill('仅本机待传');
    await page.locator('#url').fill(url);
    await page.locator('#preview').click();
    await page.locator('#confirm').click();
    await page.locator('#results a[href="' + url + '"]').waitFor();
    // 暂停且存在待传内容时依然可以撤回，取消第二次清除确认后保留这份内容。
    await confirmAction(page, '#withdrawConsent', [true]);
    await withdrawn(page);
    await confirmAction(page, '#clearWithdrawn', [true, false]);
    await page.reload();
    await withdrawn(page);
    await confirmAction(page, '#renewConsent', [true]);
    await paused(page);
    await page.locator('#results a[href="' + url + '"]').waitFor();
  }
  const prompts = await confirmAction(page, '#clearLocal', pending ? [true, false] : [false]);
  if (pending) assert.match(prompts[1], /未上传/);
  await paused(page);
  await confirmAction(page, '#clearLocal', pending ? [true, true] : [true]);
  await page.locator('#connect').waitFor();
  await page.reload();
  await page.locator('#connect').waitFor();
  assert.equal(await page.locator('#forget').isVisible(), false);
  assert.deepEqual(await tree(page), native, '清除缓存不应改动原生收藏');
  assert.equal(countRequests(page), before, '暂停编辑和清除本机数据均不应请求 Drive');
  assert.deepEqual(drive.files, cloud, '清除缓存不应改动 Drive');
}

try {
  await buildStore(out, {browser:'chrome', clientId:'123456789012-synthetic.apps.googleusercontent.com'});
  const file = join(out, 'client.mjs');
  const script = await readFile(file, 'utf8');
  assert.match(script, /const access=createAccess\(\);/);
  await writeFile(file, script.replace('const access=createAccess();',
    "const access=createAccess({identity:{getAuthToken:async()=>({token:'synthetic-access'})}});"));
  const relay = args.includes('--relay') ? await buildRelay(join(temp, 'edge-extension'), errors) : undefined;
  const a = await profile('a');
  const b = await profile('b', args.includes('--edge') ? 'msedge' : 'chromium', relay);
  await a.evaluate(async data => {
    const [root] = await chrome.bookmarks.getTree();
    const bar = root.children.find(n => n.folderType === 'bookmarks-bar' || n.id === '1');
    await chrome.bookmarks.create({parentId:bar.id, ...data});
  }, initial);
  await enable(a, true);
  if (relay) {
    const before = await tree(b);
    await b.locator('#connect').click();
    await b.locator('#gateError').filter({hasText:/未完成 Google 授权/}).waitFor();
    assert.equal(countRequests(b), 0, '拒绝授权不能兑换令牌或请求 Drive');
    assert.deepEqual(await tree(b), before);
  }
  await enable(b, false);
  await rename(a, b, '甲端原生改名');
  await rename(b, a, '乙端原生改名');
  assert.equal(writes(), 4);
  const [source, target] = args.includes('--wait-alarm') ? await receiveByAlarm(a, b) : [a, b];
  await pauseAndResume(source, target);
  if (args.includes('--operations')) await exerciseOperations(source, target, drive);
  await source.locator('#pause').click();
  await clearPaused(source, false);
  await withdrawAndRenew(target);
  await clearPaused(target, true);
  relay?.verify();
  assert.deepEqual(errors, []);
  console.log('双配置通过预览、建库、空端关联、原生改名、暂停刷新、恢复补发与清除本机数据检查。');
  console.log('撤回同意会中止跨页在途请求，多页同步停用，重新同意只进入暂停，取消清除保留本机待传内容。');
} catch (error) {
  if (errors.length) console.error(errors);
  throw error;
} finally {
  await Promise.allSettled(contexts.map(c => c.close()));
  await rm(temp, {recursive:true, force:true, maxRetries:5});
}
