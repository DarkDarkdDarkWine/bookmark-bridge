import assert from 'node:assert/strict';
import test from 'node:test';
import { latestSnapshot, writeSnapshot, snapshotDigest, SyncPending, makePacket, writePacket, verifyPrevious } from '../extension/exchange.mjs';
import { MAX_BYTES, SNAPSHOT } from '../extension/model.mjs';

const snapshot = (revision = 1, sourceId = 'source_a-1', title = '地图') => ({
  format: SNAPSHOT, sourceId, revision,
  nodes: [{ id: 'map', title, parentId: null, url: 'https://example.com/map' }],
});

// 内存中重现 getFileHandle 的 create 语义。只有关闭写流后新内容才可见。
function directory() {
  const files = new Map();
  const opened = [];
  const dir = {
    files, opened,
    async *entries() {
      for (const name of files.keys()) yield [name, { kind: 'file' }];
    },
    async getFileHandle(name, options = {}) {
      opened.push(name);
      if (!files.has(name)) {
        if (!options.create) throw new DOMException('missing', 'NotFoundError');
        files.set(name, '');
      }
      return {
        async getFile() { return new Blob([files.get(name)]); },
        async createWritable({ mode }) {
          assert.equal(mode, 'exclusive');
          let pending;
          return {
            async write(text) { pending = text; },
            async close() { files.set(name, dir.corrupt ? 'partial' : pending); },
            async abort() { pending = undefined; },
          };
        },
      };
    },
  };
  return dir;
}

test('共享文件夹按数字版本选取就绪快照，原有无关文件和不符合命名规则的 JSON 均不打开', async () => {
  const dir = directory();
  dir.files.set('private.txt', 'old');
  dir.files.set('another.ready', 'old');
  dir.files.set('edge-bridge-test.not-ready.json', 'partial');
  assert.equal(await latestSnapshot(dir), null);
  const newest = await writeSnapshot(dir, snapshot(10));
  const older = await writeSnapshot(dir, snapshot(2));
  assert.match(newest, /^edge-bridge-test\.source_a-1\.v10\..+\.json$/);
  assert.equal(dir.files.has(newest + '.ready'), true);
  dir.opened.length = 0;
  const before = [...dir.files];
  assert.deepEqual(await latestSnapshot(dir), snapshot(10));
  assert.equal(await latestSnapshot(dir, snapshot(10)), null);
  assert.equal(await latestSnapshot(dir, snapshot(11)), null);
  assert.deepEqual([...dir.files], before);
  assert(!dir.opened.includes(older));
  for (const name of [...dir.files.keys()].slice(0, 3)) assert(!dir.opened.includes(name));
});

test('同版同内容可重放，同版异文、换源、目录混合来源均暂停', async () => {
  const dir = directory();
  const a = await writeSnapshot(dir, snapshot());
  const b = await writeSnapshot(dir, snapshot());
  assert.notEqual(a, b);
  assert.deepEqual(await latestSnapshot(dir), snapshot());
  await assert.rejects(latestSnapshot(dir, snapshot(1, undefined, '旧标题')), /已确认版本/);
  await assert.rejects(latestSnapshot(dir, { sourceId: 'other' }), /其他来源/);
  await writeSnapshot(dir, snapshot(1, undefined, '新标题'));
  await assert.rejects(latestSnapshot(dir), /同一版本/);
  await writeSnapshot(dir, snapshot(2, 'other'));
  await assert.rejects(latestSnapshot(dir), /其他来源/);
});

test('中断或写后核对失败均不创建就绪标记，接收端等待，不打开孤立文件', async () => {
  const dir = directory();
  dir.corrupt = true;
  await assert.rejects(writeSnapshot(dir, snapshot()), /写后核对失败/);
  assert.equal(dir.files.size, 1);
  dir.opened.length = 0;
  await assert.rejects(latestSnapshot(dir), SyncPending);
  assert.deepEqual(dir.opened, []);
});

test('正文先到时不退回旧版，标记同步后可读取新版本', async () => {
  const dir = directory();
  await writeSnapshot(dir, snapshot());
  const name = await writeSnapshot(dir, snapshot(2));
  const marker = dir.files.get(name + '.ready');
  dir.files.delete(name + '.ready');
  await assert.rejects(latestSnapshot(dir), SyncPending);
  await assert.rejects(latestSnapshot(dir, snapshot()), SyncPending);
  dir.files.set(name + '.ready', '');
  await assert.rejects(latestSnapshot(dir), SyncPending);
  dir.files.set(name + '.ready', marker);
  assert.deepEqual(await latestSnapshot(dir), snapshot(2));
});

test('同版副本尚未齐全，只要有一份校验完整便可读取，已确认不再读正文', async () => {
  const dir = directory();
  const first = await writeSnapshot(dir, snapshot(2));
  const second = await writeSnapshot(dir, snapshot(2));
  for (const name of [first, second]) {
    for (const key of [name, name + '.ready']) {
      const original = dir.files.get(key);
      dir.files.set(key, '');
      assert.deepEqual(await latestSnapshot(dir), snapshot(2));
      dir.files.delete(key);
      assert.deepEqual(await latestSnapshot(dir), snapshot(2));
      dir.files.set(key, original);
    }
  }
  dir.files.delete(first);
  dir.files.delete(second);
  await assert.rejects(latestSnapshot(dir), SyncPending);
  dir.opened.length = 0;
  assert.equal(await latestSnapshot(dir, snapshot(2)), null);
  assert(!dir.opened.includes(first) && !dir.opened.includes(second));
});

test('同版仍有可用正文时不能掩盖另一标记损坏或分叉', async () => {
  const dir = directory();
  await writeSnapshot(dir, snapshot(2));
  const name = await writeSnapshot(dir, snapshot(2, undefined, '另一份'));
  dir.files.delete(name);
  const stops = e => e instanceof Error && !(e instanceof SyncPending);
  await assert.rejects(latestSnapshot(dir), e => stops(e) && /同一版本/.test(e.message));
  dir.files.set(name + '.ready', '{');
  await assert.rejects(latestSnapshot(dir), e => stops(e) && /格式错误/.test(e.message));
});

test('暂时无法读取标记、正文或目录时等待，授权失效时停止', async () => {
  const dir = directory();
  const name = await writeSnapshot(dir, snapshot());
  const getFile = dir.getFileHandle;
  for (const key of [name, name + '.ready']) {
    dir.getFileHandle = async n => {
      if (n === key) throw new DOMException('暂时离线', 'NotReadableError');
      return getFile(n);
    };
    await assert.rejects(latestSnapshot(dir), SyncPending);
  }
  dir.getFileHandle = getFile;
  assert.deepEqual(await latestSnapshot(dir), snapshot());
  dir.entries = async function* () { throw new DOMException('暂时离线', 'NetworkError'); };
  await assert.rejects(latestSnapshot(dir), SyncPending);
  dir.entries = async function* () { throw new DOMException('已撤销访问', 'NotAllowedError'); };
  await assert.rejects(latestSnapshot(dir), { name: 'NotAllowedError' });
});

test('规范化摘要与就绪标记一致，忽略字段顺序和无关字段，保留版本及内容差异', async () => {
  const dir = directory();
  const original = snapshot();
  const name = await writeSnapshot(dir, original);
  const { sha256 } = JSON.parse(dir.files.get(name + '.ready'));
  assert.equal(await snapshotDigest({ nodes: original.nodes, ...original, extra: 123 }), sha256);
  assert.notEqual(await snapshotDigest(snapshot(2)), sha256);
  assert.notEqual(await snapshotDigest(snapshot(1, undefined, '新版地图')), sha256);
});

test('云盘只到达最新标记、快照内容损坏或文件过大时不降级到旧版', async () => {
  const dir = directory();
  await writeSnapshot(dir, snapshot());
  const name = await writeSnapshot(dir, snapshot(2));
  dir.files.delete(name);
  await assert.rejects(latestSnapshot(dir), SyncPending);
  dir.files.set(name, '');
  await assert.rejects(latestSnapshot(dir), SyncPending);
  dir.files.set(name, JSON.stringify(snapshot()));
  await assert.rejects(latestSnapshot(dir), /不一致/);
  dir.files.set(name, 'x'.repeat(MAX_BYTES + 1));
  await assert.rejects(latestSnapshot(dir), /过大/);
});

test('拒绝保留前缀的不明标记、损坏标记和错配的文件名', async () => {
  const dir = directory();
  const name = await writeSnapshot(dir, snapshot());
  const marker = JSON.parse(dir.files.get(name + '.ready'));
  const wrongName = name.replace('.v1.', '.v3.');
  dir.files.set(wrongName, dir.files.get(name));
  dir.files.set(wrongName + '.ready', JSON.stringify({ ...marker, file: wrongName }));
  await assert.rejects(latestSnapshot(dir), /文件名/);
  dir.files.set(wrongName + '.ready', '{}');
  await assert.rejects(latestSnapshot(dir), /标记无效/);
  dir.files.set('edge-bridge-test.unknown.ready', 'x');
  await assert.rejects(latestSnapshot(dir), /不明/);
});

test('发布前校验测试网址、不覆盖已存在的文件或标记', async t => {
  const invalid = snapshot();
  invalid.nodes[0].url = 'https://not-a-test.invalid/item';
  const invalidDir = directory();
  await assert.rejects(writeSnapshot(invalidDir, invalid), /测试网址/);
  assert.equal(invalidDir.opened.length, 0);
  t.mock.method(crypto, 'randomUUID', () => '11111111-1111-4111-8111-111111111111');
  const dir = directory();
  const name = await writeSnapshot(dir, snapshot());
  const text = dir.files.get(name);
  await assert.rejects(writeSnapshot(dir, snapshot()), /拒绝覆盖/);
  dir.files.delete(name + '.ready');
  await assert.rejects(writeSnapshot(dir, snapshot()), /拒绝覆盖/);
  assert.equal(dir.files.get(name), text);
});

test('目录读取被拒时不尝试以新文件取代原文件', async () => {
  const dir = directory();
  dir.getFileHandle = async (_, options) => {
    assert.equal(options, undefined);
    throw new DOMException('permission denied', 'NotAllowedError');
  };
  await assert.rejects(writeSnapshot(dir, snapshot()), { name: 'NotAllowedError' });
  assert.equal(dir.files.size, 0);
});

test('OneDrive 单文件包与手动下载格式一致，新旧版本混合时按数字版号读取', async () => {
  const dir = directory();
  await writeSnapshot(dir, snapshot(9));
  const packet = await makePacket(snapshot(10));
  assert.equal(await writePacket(dir, snapshot(10)), packet.name);
  assert.equal(dir.files.get(packet.name), packet.text);
  assert.equal(dir.files.size, 3);
  assert.equal(JSON.parse(packet.text).format, "edge-bridge-packet/1");
  assert.deepEqual(await latestSnapshot(dir), snapshot(10));
  assert.equal(await latestSnapshot(dir, snapshot(10)), null);
  await assert.rejects(writePacket(dir, snapshot(10)), /拒绝覆盖/);
});

test('单文件快照未到齐不能回退；改名、换源及非空损坏文件不能写入', async () => {
  const dir = directory();
  await writePacket(dir, snapshot(1));
  const { name, text } = await makePacket(snapshot(2));
  dir.files.set(name, '');
  await assert.rejects(latestSnapshot(dir), SyncPending);
  dir.files.set(name, text.replace('地图', '篡改后'));
  await assert.rejects(latestSnapshot(dir), /校验不一致/);
  dir.files.set(name, text);
  assert.deepEqual(await latestSnapshot(dir), snapshot(2));
  dir.files.set(name.replace('.v2.', '.v3.'), text);
  await assert.rejects(latestSnapshot(dir), /文件名/);
  dir.files.set(name.replace('.v2.', '.v4.').replace('source_a-1','source_b-2'), text);
  await assert.rejects(latestSnapshot(dir), /其他来源/);
});

test('同一版本跨旧标记和新包格式检测分叉，拒绝降级和错认来源', async () => {
  const dir = directory();
  await writeSnapshot(dir, snapshot(2));
  await writePacket(dir, snapshot(2));
  assert.deepEqual(await latestSnapshot(dir), snapshot(2));
  await writePacket(dir, snapshot(2, undefined, '不同内容'));
  await assert.rejects(latestSnapshot(dir), /同一版本/);
  await assert.rejects(latestSnapshot(dir, {sourceId:'other-profile'}), /其他来源/);
});

test('单文件新旧写法均服从域名白名单，不纳入报告或备份', async () => {
  const bad = snapshot();
  bad.nodes[0].url = 'https://not-a-test.invalid/';
  await assert.rejects(makePacket(bad), /测试网址/);
  await assert.rejects(writePacket(directory(), { format: 'edge-bridge-backup/1', nodes: [] }), /格式/);
  await assert.rejects(makePacket({format:'bookmark-bridge/read-only/1',tree:[]}), /格式/);
});

test('OneDrive 上次目录版本暂时不可见时禁止自动重发，手动导出跳号允许', async () => {
  const saved = { sourceId:'source_a-1', revision: 3, sha256: await snapshotDigest(snapshot(3)) };
  await assert.rejects(verifyPrevious(null, saved), SyncPending);
  await assert.rejects(verifyPrevious(snapshot(2), saved), SyncPending);
  await assert.rejects(verifyPrevious(snapshot(3, undefined, '变化'), saved), /内容发生变化/);
  await assert.rejects(verifyPrevious(snapshot(3, 'other'), saved), /来源/);
  await verifyPrevious(snapshot(3), saved);
  await verifyPrevious(snapshot(7), saved);
  await verifyPrevious(null, undefined);
});
