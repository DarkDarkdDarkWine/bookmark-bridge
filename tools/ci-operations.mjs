// 只在 ci-native-direct 创建的临时配置中运行。读写真实原生书签，合成 Drive 只用于观测提交次数。
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';

const plain = nodes => nodes.map(({title, url, children}) =>
  children ? {title, children:plain(children)} : {title, url});
const writeCount = drive => drive.calls.filter(c => c.method !== 'GET').length;

const bar = page => page.evaluate(async () => {
  const [root] = await chrome.bookmarks.getTree();
  return root.children.find(n => n.folderType === 'bookmarks-bar' || n.id === '1');
});

async function insertTree(page, parentId, item) {
  await page.evaluate(async ({parentId, item}) => {
    async function insert(parentId, {children, ...data}) {
      const folder = await chrome.bookmarks.create({parentId, ...data});
      for (const child of children ?? []) await insert(folder.id, child);
    }
    await insert(parentId, item);
  }, {parentId, item});
}

const update = (page, id, edit) =>
  page.evaluate(({id, edit}) => chrome.bookmarks.update(id, edit), {id, edit});
const move = (page, id, parentId, index) =>
  page.evaluate(({id, parentId, index}) => chrome.bookmarks.move(id, {parentId, index}), {id, parentId, index});

async function refresh(page) {
  await page.locator('#sync').click();
  await page.locator('#sync:enabled').waitFor();
  assert.equal(await page.locator('#status').getAttribute('data-mode'), 'saved',
    await page.locator('#banner').textContent());
}

async function restore(page, item, folder, index) {
  await page.locator('#trash').click();
  const button = page.locator('#results').getByRole('button', {name:'恢复', exact:true});
  await button.click();
  assert.equal(await page.locator('#title').inputValue(), item.title);
  assert.equal(await page.locator('#url').inputValue(), item.url);
  assert.ok((await page.locator('#parentId option:checked').textContent()).includes(folder.title));
  assert.equal(await page.locator('#position').inputValue(), String(index));
  await page.locator('#preview').click();
  await page.locator('#confirm').waitFor();
  assert.ok((await page.locator('#summary').innerText()).includes(item.title));
  await page.locator('#confirm').click();
  await page.locator('#dialog').waitFor({state:'hidden'});
  await page.locator('#all').click();
}

async function reviewRefill(source, target, drive, refill, removed) {
  const cloud = structuredClone(drive.files);
  const before = await bar(target);
  const sourceBar = await bar(source);
  const initial = writeCount(drive);
  async function checkHeld() {
    assert.equal(writeCount(drive), initial, '确认当前批次前不得上传或清理快照');
    assert.deepEqual(drive.files, cloud);
    assert.deepEqual(await bar(target), before, '核对期间不得改动接收端');
  }
  async function review() {
    await source.locator('#status[data-mode="attention"]').waitFor();
    await source.locator('#nativeSettings').click();
    await source.locator('#nativeBackup').waitFor();
    await source.locator('#nativeReview').click();
    await source.locator('#nativeConfirm:enabled').waitFor();
    const summary = await source.locator('#nativeSummary').innerText();
    assert.match(summary, /新增 10 项，移除 1 项/);
    const [removals, additions] = summary.split('将上传到 Google Drive');
    assert.match(removals, /将移入插件回收站/);
    assert.ok(removals.includes(removed.title) && removals.includes(removed.url));
    assert.ok(additions?.includes(refill.title + '（文件夹）'));
    for (const child of refill.children) assert.ok(additions.includes(child.title) && additions.includes(child.url));
    await checkHeld();
  }
  // 只操作当前临时资料内的合成项。等待真实原生事件触发拦截，核对时再次改名使旧确认失效。
  await insertTree(source, sourceBar.id, refill);
  await source.evaluate(id => chrome.bookmarks.remove(id), removed.id);
  await review();
  const last = (await bar(source)).children.at(-1).children.at(-1);
  refill.children.at(-1).title = '回填末项已修改';
  await update(source, last.id, {title:refill.children.at(-1).title});
  await source.locator('#nativeConfirm').click();
  await source.locator('#nativeClose:enabled').click();
  await checkHeld();
  // 刷新页面并手动同步也不能跳过核对。
  await source.reload();
  await source.locator('#sync').click();
  await source.locator('#sync:enabled').waitFor();
  await review();
  await source.locator('#nativeConfirm').click();
  await source.locator('#nativeReview').waitFor({state:'hidden'});
  await source.locator('#nativeClose:enabled').click();
}

export async function exerciseOperations(a, b, drive) {
  const title = '原生书签操作测试';
  const same = {title:'同址样本', url:'https://example.org/identical?x=1&y=2#top'};
  const left = {title:'阅读', children:[{...same}, {title:'待移动', url:'https://example.org/move'}]};
  const right = {title:'归档', children:[{...same}, {title:'待置顶', url:'https://example.org/order'}]};
  const original = await bar(a);
  const expected = [...plain(original.children), {title, children:[left, right]}];
  const revision = () => Math.max(...Array.from(drive.files.values(), f => Number(f.meta.appProperties.bbRevision)));
  const posts = () => drive.calls.filter(c => c.method === 'POST').length;
  const start = revision();
  const fixture = async page => (await bar(page)).children.find(n => n.title === title);
  async function verify(page, operation, trashed) {
    const actual = await bar(page);
    assert.deepEqual(plain(actual.children), expected, operation + ' 后书签栏层级、顺序、标题或网址不符');
    assert.equal(await page.locator('#trashCount').textContent(), String(trashed), operation + ' 后回收站数量不符');
    assert.equal(await page.locator('#disputeCount').textContent(), '0', operation + ' 产生意外冲突');
  }
  async function step(operation, source, edit, trashed = 0) {
    const prior = revision(), sent = posts();
    await edit();
    // 发起端只做原生操作，等待后台事件提交。开启历史轮换后，文件数不再代表版本号。
    for (let i = 0; revision() === prior && i < 120; i++) await delay(100);
    if (revision() === prior) {
      const message = await source.locator('#banner').textContent();
      assert.fail(operation + ' 未收到快照。' + message);
    }
    for (const page of [source, source === a ? b : a]) {
      await refresh(page);
      await verify(page, operation, trashed);
    }
    assert.equal(revision(), prior + 1, operation + ' 应只增加一个版本');
    assert.equal(posts(), sent + 1, operation + ' 应只上传一份快照');
    console.log('已核对', operation, '版本', revision());
  }

  await step('同标题同网址分别存入两个文件夹', a,
    () => insertTree(a, original.id, expected.at(-1)));
  const [leftA, rightA] = (await fixture(a)).children;
  const [leftB, rightB] = (await fixture(b)).children;
  const survivor = new Map([[a, leftA.children[0].id], [b, leftB.children[0].id]]);
  const changed = left.children[0];
  changed.title = '阅读 · 单独改名';
  await step('仅修改阅读目录中的标题', b,
    () => update(b, survivor.get(b), {title:changed.title}));
  changed.url = 'https://example.org/changed?from=browser&lang=zh#topic';
  await step('修改完整网址并保留参数与片段', a,
    () => update(a, survivor.get(a), {url:changed.url}));
  changed.url = same.url;
  await step('恢复同一网址并保留两条记录', b,
    () => update(b, survivor.get(b), {url:changed.url}));

  right.children.splice(1, 0, left.children.pop());
  await step('移动到另一目录中间', a,
    () => move(a, leftA.children[1].id, rightA.id, 1));
  right.children.unshift(right.children.pop());
  await step('目录内末项置顶', b,
    () => move(b, rightB.children[1].id, rightB.id, 0));
  const [removed] = right.children.splice(1, 1);
  await step('仅删除归档目录中的同址项', b,
    () => b.evaluate(id => chrome.bookmarks.remove(id), rightB.children[0].id), 1);
  for (const page of [a, b]) {
    const hits = await page.evaluate(url => chrome.bookmarks.search({url}), same.url);
    assert.deepEqual(hits.map(n => n.id), [survivor.get(page)], '不能按网址替换或移除保留项');
  }

  right.children.splice(1, 0, removed);
  await step('从另一端回收站恢复到原文件夹及原位置', a,
    () => restore(a, removed, right, 1));
  const before = writeCount(drive);
  const baseline = new Map([[a, await bar(a)], [b, await bar(b)]]);
  for (const page of [b, a, b, a]) {
    await refresh(page);
    await verify(page, '重复同步', 0);
    assert.deepEqual(await bar(page), baseline.get(page), '重复同步不应改写任何原生节点');
    assert.equal((await fixture(page)).children[0].children[0].id, survivor.get(page));
  }
  assert.equal(writeCount(drive), before, '重复同步不应上传或清理快照');
  assert.equal(revision(), start + 8);
  assert.equal(drive.files.size, 9, '只保留一份库元数据和八份滚动快照');
  console.log('重复同步后两端原生 ID、内容与顺序稳定，未产生额外云端写入。');

  const refill = {title:'批量回填', children:Array.from({length:9}, (_, i) => ({
    title:'回填收藏 ' + i, url:'https://example.org/refill/' + i
  }))};
  const discarded = (await fixture(b)).children[1].children.at(-1);
  const plannedRemoval = right.children.pop();
  assert.deepEqual(plain([discarded]), [plannedRemoval]);
  expected.push(refill);
  await step('批量回填与单条移除经核对后只上传一次，过期确认和刷新均未绕过拦截', b,
    () => reviewRefill(b, a, drive, refill, discarded), 1);
  assert.equal(drive.files.size, 9);
}
