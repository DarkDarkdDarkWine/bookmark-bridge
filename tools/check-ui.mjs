// node tools/check-ui.mjs [--edge] • 仅加载零权限离线预览包和内置示例。
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {buildStore} from '../build-store.mjs';

const args = process.argv.slice(2);
assert(!args.length || (args.length === 1 && args[0] === '--edge'));
const browser = args.length ? 'edge' : 'chrome';
const base = join(import.meta.dirname, '..', 'store-build', 'ui-check', browser);
const temp = await mkdtemp(join(tmpdir(), 'bridge-ui-'));
const out = join(temp, 'extension');
const failures = [];
let screenshots = 0;

async function exercise(page, folder, issues) {
  const el = id => page.locator('#' + id);
  const click = id => el(id).click();
  const shot = async state => {
    await page.mouse.move(0, 0);
    await page.screenshot({path:join(folder, state + '.png'), animations:'disabled'});
    screenshots++;
    const overflow = await page.evaluate(() => {
      const blocks = 'html,body,#gate,#library,main,header,#sidebar,#folders,#results,dialog[open],#entryForm,#review';
      const issues = [...document.querySelectorAll(blocks)]
        .filter(n => n.clientWidth && n.scrollWidth > n.clientWidth + 1)
        .map(n => [n.id || n.tagName, n.scrollWidth, n.clientWidth]);
      const controls = ':is(#gate,main,dialog[open]) :is(button,input,select,a)';
      for (const node of document.querySelectorAll(controls)) {
        const box = node.getBoundingClientRect();
        if (box.width && (box.left < -1 || box.right > innerWidth + 1)) {
          issues.push([node.id || node.tagName, box.left, box.right]);
        }
      }
      return issues;
    });
    if (overflow.length) issues.push(state + ' 横向溢出 ' + JSON.stringify(overflow));
    if (await el('summary').isVisible() && /并同步到其他端|此操作会同步到/.test(await el('summary').innerText())) {
      issues.push(state + ' 本机示例预览提示会向其他浏览器同步');
    }
  };
  async function menu() {
    if (await el('openMenu').isVisible() && await el('openMenu').getAttribute('aria-expanded') !== 'true') {
      await click('openMenu');
    }
  }
  await el('offlineInfo').waitFor();
  assert.equal(await el('gateTitle').innerText(), '试用书签桥');
  assert.equal(await el('connect').isEnabled(), false);
  await shot('gate');
  await click('demo');
  await el('status').filter({hasText:'本机示例'}).waitFor();
  const links = el('results').getByRole('link');
  const count = await links.count();
  assert(count > 1);
  await shot('library');
  await el('results').getByRole('button', {name:'收起「设计与灵感」'}).click();
  assert(await links.count() < count);
  await el('results').getByRole('button', {name:'展开「设计与灵感」'}).click();
  assert.equal(await links.count(), count);
  await click('density');
  assert.equal(await el('density').getAttribute('aria-pressed'), 'true');
  await shot('compact');
  await click('density');
  assert.equal(await el('density').getAttribute('aria-pressed'), 'false');
  await page.keyboard.press('/');
  assert(await el('search').evaluate(node => document.activeElement === node));
  assert.equal(await el('search').inputValue(), '');
  await el('search').fill('不存在的书签-8901');
  await el('empty').waitFor();
  assert.equal(await links.count(), 0);
  await shot('no-matches');
  await click('clearSearch');
  assert.equal(await links.count(), count);
  await el('search').fill('参考资料 接口目录');
  assert.equal(await links.count(), 1);
  assert.match(await links.innerText(), /接口目录/);
  await shot('search');
  await el('search').clear();
  await el('sort').selectOption('name');
  const names = await el('results').getByRole('button', {name:/^编辑「/}).evaluateAll(
    buttons => buttons.map(node => node.getAttribute('aria-label').slice(3, -1)));
  assert.equal(names.length, count);
  assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b, 'zh-CN', {numeric:true})));
  await shot('sorted');
  await el('sort').selectOption('group');
  await menu();
  if (await el('closeMenu').isVisible()) await shot('navigation');
  await click('recent');
  assert.match(await el('heading').innerText(), /最近添加/);
  await menu();
  const nested = el('folders').getByRole('button', {name:/^参考资料/});
  await el('folders').getByRole('button', {name:'收起「开发工具」'}).click();
  assert.equal(await nested.isVisible(), false);
  await el('folders').getByRole('button', {name:'展开「开发工具」'}).click();
  await nested.click();
  assert.match(await el('parentPath').innerText(), /开发工具/);
  assert.equal(await links.count(), 1);
  await shot('nested');
  await click('newBookmark');
  await el('title').fill('离线示例 · 预览后取消');
  await el('url').fill('https://example.org/bookmarks/preview?source=ui-check&variant=long-link#part');
  await shot('editor');
  await click('preview');
  await el('confirm').waitFor();
  assert.match(await el('summary').innerText(), /预览后取消/);
  await shot('preview');
  await click('cancel');
  assert.equal(await links.count(), 1);
  await click('manage');
  assert.equal(await el('manage').getAttribute('aria-pressed'), 'true');
  await shot('manage');
  await el('results').getByRole('button', {name:'编辑「接口目录」'}).click();
  await click('delete');
  await el('confirm').waitFor();
  await shot('trash-preview');
  await click('confirm');
  await el('dialog').waitFor({state:'hidden'});
  await menu();
  await click('trash');
  const restore = el('results').getByRole('button', {name:'恢复'});
  await restore.waitFor();
  assert.match(await el('results').innerText(), /接口目录/);
  await shot('trash');
  await restore.click();
  await click('preview');
  await el('confirm').waitFor();
  await shot('restore');
  await click('confirm');
  await el('dialog').waitFor({state:'hidden'});
  await menu();
  await click('all');
  assert.equal(await links.count(), count);
  assert.equal(await links.filter({hasText:'接口目录'}).count(), 1);
  assert.equal(await el('trashCount').textContent(), '0');
  await menu();
  await click('lock');
  await el('offlineInfo').waitFor();
  assert.equal(await el('gateTitle').innerText(), '试用书签桥');
}

async function check(width, height, colorScheme) {
  const name = width + 'x' + height + '-' + colorScheme;
  const folder = join(base, name);
  await mkdir(folder, {recursive:true});
  const issues = [];
  const context = await chromium.launchPersistentContext(join(temp, name), {
    channel:browser === 'edge' ? 'msedge' : 'chromium', headless:true, offline:true,
    viewport:{width, height}, colorScheme, reducedMotion:'reduce',
    args:['--disable-sync', '--host-resolver-rules=MAP * ~NOTFOUND',
      '--disable-extensions-except=' + out, '--load-extension=' + out]
  });
  context.setDefaultTimeout(6000);
  let page;
  try {
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    page = await context.newPage();
    page.on('pageerror', error => issues.push(error.message));
    page.on('console', msg => { if (msg.type() === 'error') issues.push(msg.text()); });
    page.on('request', req => { if (/^https?:/.test(req.url())) issues.push('离线预览发起网络请求'); });
    await page.goto(new URL('index.html', worker.url()).href);
    assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), colorScheme === 'dark');
    const manifest = await page.evaluate(() => chrome.runtime.getManifest());
    assert.equal(manifest.default_locale, 'zh_CN');
    assert.equal(manifest.name, '书签桥 · Bookmark Bridge');
    assert.match(manifest.description, /不连接网盘/);
    assert.equal(manifest.action.default_title, '打开书签桥');
    assert.equal(await page.evaluate(() => chrome.action.getTitle({})), '打开书签桥');
    await exercise(page, folder, issues);
  } catch (error) {
    issues.push(error.stack);
    await page?.screenshot({path:join(folder, 'failure.png')}).catch(() => {});
  } finally {
    await context.close();
  }
  console.log(name, issues.length ? '失败' : '通过');
  if (issues.length) failures.push({name, issues});
}

try {
  const manifest = await buildStore(out, {browser});
  assert.deepEqual(manifest.permissions, []);
  assert.deepEqual(manifest.host_permissions, []);
  for (const [width, height] of [[360,780],[768,800],[1280,800],[1440,900]]) {
    for (const theme of ['light','dark']) await check(width, height, theme);
  }
  console.log(screenshots, '张截图', base);
  if (failures.length) {
    console.error(JSON.stringify(failures, null, 2));
    process.exitCode = 1;
  }
} finally {
  await rm(temp, {recursive:true, force:true, maxRetries:5});
}
