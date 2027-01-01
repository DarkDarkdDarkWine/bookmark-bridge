// Run with Node.js 22+ and Playwright. No user profile, Google sign-in, or live library.
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildStore} from '../../build-store.mjs';
import {artwork} from './artwork.mjs';

const {chromium} = createRequire(import.meta.url)('playwright');
const output = fileURLToPath(new URL('../../docs/store-media/', import.meta.url));
const screenshots = new Map();

async function capture(page, name) {
  await page.mouse.move(1, 1);
  await page.locator('#toast').waitFor({state: 'hidden'});
  await page.evaluate(() => document.fonts.ready);
  const {width, height} = page.viewportSize();
  const png = await page.screenshot({type: 'png', animations: 'disabled', caret: 'hide'});
  // Check the IHDR directly. The stores require full-bleed, opaque images.
  assert.equal(png.readUInt32BE(16), width);
  assert.equal(png.readUInt32BE(20), height);
  assert.equal(png[24], 8);
  assert.equal(png[25], 2, 'Expected RGB PNG without alpha');
  screenshots.set(name + '.png', png);
}

async function demo(context) {
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const page = await context.newPage();
  // The trash shows local deletion times. Keep the example deterministic between runs.
  await page.clock.setFixedTime('2025-10-13T10:00:00+08:00');
  await page.goto(new URL('index.html', worker.url()).href);
  await page.locator('#demo').click();
  await page.locator('#status', {hasText: '本机示例'}).waitFor();
  await page.locator('.brand-mark:visible').evaluate(icon => icon.decode());
  const links = await page.locator('#results a[href]').evaluateAll(items => items.map(item => item.hostname));
  assert.equal(links.length, 7);
  for (const host of links) assert.match(host, /\.example\.(com|net|org)$/);
  await capture(page, '01-library');

  await page.locator('#manage').click();
  await page.locator('.open-folder', {hasText: '开发工具'}).click();
  await page.locator('.open-folder', {hasText: '参考资料'}).waitFor();
  for (const [title, slug] of [['图标索引','icons'], ['对比度检查','contrast'], ['兼容性速查','support']]) {
    await page.locator('#newBookmark').click();
    await page.locator('#title').fill(title);
    await page.locator('#url').fill('https://' + slug + '.example.org/');
    await page.locator('#preview').click();
    await page.locator('#confirm').click();
    await page.locator('#results').getByText(title).waitFor();
  }
  await capture(page, '02-organize');

  const edit = title => page.locator('#results').getByRole('button', {name:'编辑「' + title + '」'}).click();
  await edit('示例文档');
  await page.locator('#title').fill('接口使用文档');
  await page.locator('#parentId').selectOption({label:'开发工具 › 参考资料'});
  await page.locator('#preview').click();
  await page.locator('#review', {hasText:'接口使用文档'}).waitFor();
  await capture(page, '03-preview');
  await page.locator('#cancel').click();

  const removed = ['图标索引', '对比度检查', '参考资料', '示例文档'];
  for (const [i, title] of removed.entries()) {
    await page.clock.setFixedTime('2025-10-13T10:' + (10 + i * 5) + ':00+08:00');
    await edit(title);
    await page.locator('#delete').click();
    await page.locator('#confirm').click();
    await page.locator('#dialog').waitFor({state:'hidden'});
  }
  await page.locator('#trash').click();
  const deleted = page.locator('.record', {hasText:'示例文档'});
  await deleted.waitFor();
  assert.equal(await page.locator('.restore-entry').count(), removed.length);
  await capture(page, '04-restore');
  await deleted.locator('.restore-entry').click();
  await page.locator('#preview').click();
  await page.locator('#confirm', {hasText:'恢复'}).waitFor();
  await page.locator('#confirm').click();
  await page.locator('#dialog').waitFor({state:'hidden'});
  await page.locator('#all').click();
  await page.getByRole('link', {name:'示例文档'}).waitFor();
}

async function render(path) {
  const extension = join(path, 'build');
  await buildStore(extension, {browser:'chrome'});
  const manifest = JSON.parse(await readFile(join(extension, 'manifest.json'), 'utf8'));
  assert.deepEqual(manifest.permissions, []);
  assert.deepEqual(manifest.host_permissions, []);
  assert.equal(manifest.oauth2, undefined);
  const context = await chromium.launchPersistentContext(join(path, 'profile'), {
    executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH, channel:'chromium', headless:true, offline:true, locale:'zh-CN', reducedMotion:'reduce',
    viewport:{width:1280, height:800}, deviceScaleFactor:1, timezoneId:'Asia/Shanghai',
    args:['--disable-extensions-except=' + extension, '--load-extension=' + extension]
  });
  try {
    context.setDefaultTimeout(12000);
    await context.route(/^https?:/i, route => route.abort());
    await demo(context);
    const page = await context.newPage();
    const logo = await readFile(new URL('../../brand/icon-512.png', import.meta.url), 'base64');
    for (const [width, height] of [[440, 280], [1400, 560]]) {
      await page.setViewportSize({width, height});
      await page.setContent(artwork(width, height, logo));
      await page.locator('svg image').evaluate(async icon => {
        const check = new Image();
        check.src = icon.href.baseVal;
        await check.decode();
      });
      await capture(page, 'promo-' + width + 'x' + height);
    }
  } finally {
    await context.close();
  }
}

const path = await mkdtemp(join(tmpdir(), 'bookmark-bridge-media-'));
try {
  await render(path);
} finally {
  await rm(path, {recursive:true, force:true});
}
await mkdir(output, {recursive:true});
for (const [name, png] of screenshots) {
  await writeFile(join(output, name), png);
  console.log(name, png.length + ' bytes');
}
