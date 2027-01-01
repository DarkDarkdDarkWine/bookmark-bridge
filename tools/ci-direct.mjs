import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp, readFile, readdir, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

async function unit() {
  // 不依赖 shell 展开通配符，也不执行仅适用于 macOS 的脚本。
  const cwd = join(import.meta.dirname, '..');
  const files = await readdir(join(cwd, 'tests'));
  const tests = ['direct-', 'native-', 'oauth-service', 'site.'].flatMap(prefix => {
    const names = files.filter(f => f.startsWith(prefix) && f.endsWith('.test.mjs'));
    assert(names.length, '缺少 tests/' + prefix + '*.test.mjs');
    return names.sort().map(name => join('tests', name));
  });
  const result = spawnSync(process.execPath, ['--test', ...tests], {cwd, stdio:'inherit'});
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}

async function smoke(clientId) {
  const {chromium} = await import('playwright');
  const {buildStore} = await import('../build-store.mjs');
  const temp = await mkdtemp(join(tmpdir(), 'bridge-ci-'));
  const out = join(temp, 'extension');
  let context;
  try {
    await buildStore(out, {browser:'chrome', clientId});
    const manifest = JSON.parse(await readFile(join(out, 'manifest.json'), 'utf8'));
    assert.equal(manifest.manifest_version, 3);
    if (!clientId) {
      assert.deepEqual(manifest.permissions, []);
      assert.deepEqual(manifest.host_permissions, []);
    }
    context = await chromium.launchPersistentContext(join(temp, 'profile'), {
      channel:'chromium', headless:true, offline:true,
      args:['--disable-sync', '--host-resolver-rules=MAP * ~NOTFOUND',
        '--disable-extensions-except=' + out, '--load-extension=' + out]
    });
    context.setDefaultTimeout(15000);
    let requests = 0;
    context.on('request', request => {
      if (/^https?:/.test(request.url())) requests++;
    });
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(new URL(manifest.options_page, worker.url()).href);
    await page.locator(clientId ? '#onlineInfo' : '#offlineInfo').waitFor();
    assert.equal(await page.locator('#connect').isEnabled(), !!clientId);
    const tree = () => page.evaluate(() => chrome.bookmarks.getTree());
    const before = clientId ? await tree() : null;
    await page.locator('#demo').click();
    await page.locator('#status').filter({hasText:'本机示例'}).waitFor();
    await page.locator('#newBookmark').click();
    await page.locator('#title').fill('离线示例 CI');
    await page.locator('#url').fill('https://ci.example.org/bookmark');
    await page.locator('#preview').click();
    await page.locator('#confirm').click();
    const added = page.locator('#results a[href="https://ci.example.org/bookmark"]').filter({hasText:'离线示例 CI'});
    await added.waitFor();
    await page.reload();
    await added.waitFor();
    await page.locator('#lock').click();
    await page.locator('#demo').waitFor();
    if (clientId) assert.deepEqual(await tree(), before, '示例不得修改原生书签');
    assert.equal(requests, 0, '示例不得发起外部请求');
    assert.deepEqual(errors, []);
    console.log(manifest.version_name, '已验证 Chromium 本机示例的新增、刷新、退出和原生书签隔离。');
  } finally {
    try { await context?.close(); }
    finally { await rm(temp, {recursive:true, force:true, maxRetries:5}); }
  }
}

if (process.argv.length === 2) await unit();
else if (process.argv.length === 3 && process.argv[2] === '--smoke') {
  await smoke();
  // 合成客户端只用于加载带原生权限的测试包。两轮均使用全新离线配置，不尝试授权。
  await smoke('123456789012-synthetic.apps.googleusercontent.com');
} else throw Error('用法：node tools/ci-direct.mjs [--smoke]');
