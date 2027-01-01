// 此通道只接收 model.mjs 限定的测试快照。目录由用户选择，模块不持久化句柄。
import { MAX_BYTES, readSnapshot, requireThat } from './model.mjs';

const PREFIX = 'edge-bridge-test.';
const ENTRY = /^edge-bridge-test\.([a-zA-Z0-9_-]{1,80})\.v([1-9][0-9]*)\.[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.json(\.ready)?$/;
const MARKER = 'edge-bridge-ready/1';
const PACKET = 'edge-bridge-packet/1';
const SINGLE = /^edge-bridge-test\.([a-zA-Z0-9_-]{1,80})\.v([1-9][0-9]*)\.([a-f0-9]{64})\.packet\.json$/;

export class SyncPending extends Error {
  constructor(message = '共享文件暂不可读，请等待 OneDrive 同步完成。') {
    super(message);
    this.name = 'SyncPending';
  }
}

async function digest(text) {
  const bytes = new TextEncoder().encode(text);
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(hash)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export async function snapshotDigest(raw) {
  return digest(JSON.stringify(readSnapshot(raw)));
}

// 同一份文件携带完整内容，文件名固定来源、版本和校验值。也可通过浏览器另存为来发布。
export async function makePacket(raw) {
  const snapshot = readSnapshot(raw);
  const hash = await snapshotDigest(snapshot);
  return {
    name: PREFIX + snapshot.sourceId + '.v' + snapshot.revision + '.' + hash + '.packet.json',
    text: JSON.stringify({ format: PACKET, snapshot }),
  };
}

export async function writePacket(dir, raw) {
  const packet = await makePacket(raw);
  await writeNew(dir, packet.name, packet.text);
  return packet.name;
}

// 发布端独立保存上次目录写入的版本。手动下载、云端同步滞后都不能触发自动重发。
export async function verifyPrevious(last, saved) {
  if (!saved) return;
  if (!last || last.revision < saved.revision) {
    throw new SyncPending('上次发布的 v' + saved.revision + ' 暂不可见，请等待 OneDrive 同步或检查目录。');
  }
  requireThat(last.sourceId === saved.sourceId, '目录来源与上次发布记录不一致。');
  if (last.revision === saved.revision) {
    requireThat(await snapshotDigest(last) === saved.sha256, '上次发布的内容发生变化，已停止。');
  }
}

async function requireAbsent(dir, name) {
  try {
    await dir.getFileHandle(name);
  } catch (error) {
    if (error.name === 'NotFoundError') return;
    throw error;
  }
  throw new Error('交换目录已有同名文件，拒绝覆盖。');
}

// 文件系统 API 没有原子的“仅新建”标志。单发布端使用随机文件名，
// 且只对本次刚申请的空文件打开独占写流，不修复或清理中断残留。
async function writeNew(dir, name, text) {
  await requireAbsent(dir, name);
  const handle = await dir.getFileHandle(name, { create: true });
  const writer = await handle.createWritable({ mode: 'exclusive' });
  try {
    requireThat((await handle.getFile()).size === 0, '文件已被其他程序写入，拒绝覆盖。');
    await writer.write(text);
    await writer.close();
  } catch (error) {
    await writer.abort().catch(() => {});
    throw error;
  }
  requireThat(await (await handle.getFile()).text() === text, '写后核对失败，请检查共享目录。');
}

export async function writeSnapshot(dir, raw) {
  const snapshot = readSnapshot(raw);
  const text = JSON.stringify(snapshot);
  const name = PREFIX + snapshot.sourceId + '.v' + snapshot.revision + '.' + crypto.randomUUID() + '.json';
  const marker = JSON.stringify({ format: MARKER, file: name, sha256: await digest(text) });
  await requireAbsent(dir, name + '.ready');
  await writeNew(dir, name, text);
  await writeNew(dir, name + '.ready', marker);
  return name;
}

function readError(error) {
  // 失去目录授权、类型不符等需要用户处理，不能当作传输延迟。
  if (['NotFoundError', 'NotReadableError', 'AbortError', 'NetworkError', 'InvalidStateError', 'UnknownError'].includes(error.name)) {
    return new SyncPending();
  }
  return error;
}

async function readText(dir, name, limit) {
  try {
    const file = await (await dir.getFileHandle(name)).getFile();
    if (!file.size) throw new SyncPending('共享文件暂为空，请等待 OneDrive 同步完成。');
    requireThat(file.size <= limit, '共享文件过大，请检查同步状态。');
    return await file.text();
  } catch (error) {
    throw readError(error);
  }
}

function parse(text) {
  try { return JSON.parse(text); } catch { throw new Error('共享目录中的快照或就绪标记格式错误。'); }
}

// 可传入接收端完整的 head 以额外检查已确认版本，或只传来源和版本。
// 新版使用单文件。旧版标记和正文抵达次序不确定，两种文件都参与最高版本判断。
export async function latestSnapshot(dir, head = {}) {
  const { revision = 0 } = head;
  requireThat(Number.isSafeInteger(revision) && revision >= 0, '接收端版本无效。');
  let source = head.sourceId;
  const markers = [];
  let highest = 0;
  try {
    for await (const [name, handle] of dir.entries()) {
      if (!name.startsWith(PREFIX)) continue;
      const packet = SINGLE.exec(name);
      const match = packet || ENTRY.exec(name);
      if (!match && !name.endsWith('.ready') && !name.includes('.packet')) continue;
      if (!match && (name.endsWith('.crdownload') || name.endsWith('.crswap'))) continue;
      requireThat(handle.kind === 'file' && match && Number.isSafeInteger(Number(match[2])), '发现不明的快照或就绪标记。');
      source ??= match[1];
      requireThat(source === match[1], '共享目录含其他来源，请为每个发布端使用独立目录。');
      const version = Number(match[2]);
      if (version < revision) continue;
      highest = Math.max(highest, version);
      if (packet) markers.push({ version, name, checksum: packet[3] });
      else if (match[3]) markers.push({ version, name: name.slice(0, -6) });
    }
  } catch (error) {
    throw readError(error);
  }
  if (!highest) return null;

  // 先检查所有可读标记，避免碰到一个有效副本就漏掉同版分叉或坏标记。
  const seen = new Map();
  const candidates = [];
  for (const { version, name, checksum } of markers) {
    let hash = checksum;
    try {
      if (!hash) {
        const marker = parse(await readText(dir, name + '.ready', 1024));
        requireThat(marker?.format === MARKER && marker.file === name &&
          typeof marker.sha256 === 'string' && /^[0-9a-f]{64}$/.test(marker.sha256), '共享目录中的就绪标记无效。');
        hash = marker.sha256;
      }
    } catch (error) {
      if (error instanceof SyncPending) continue;
      throw error;
    }
    if (seen.has(version)) requireThat(seen.get(version) === hash, '同一版本出现不同内容，已暂停。');
    seen.set(version, hash);
    if (version === highest) candidates.push({ name, checksum });
  }
  if (head.nodes && seen.has(revision)) {
    requireThat(await snapshotDigest(head) === seen.get(revision), '已确认版本的内容发生变化。');
  }
  if (!candidates.length) throw new SyncPending('最新版本的就绪标记尚未到达，请等待 OneDrive 同步完成。');
  if (highest === revision) return null;

  // 同版同摘要的多个副本中，只需一个正文完整。绝不降级到先前版本。
  for (const { name, checksum } of candidates) {
    let text;
    try {
      text = await readText(dir, name, MAX_BYTES);
    } catch (error) {
      if (error instanceof SyncPending) continue;
      throw error;
    }
    let data;
    if (checksum) {
      const packet = parse(text);
      requireThat(packet?.format === PACKET, 'OneDrive 快照包格式错误。');
      data = readSnapshot(packet.snapshot);
      requireThat(await snapshotDigest(data) === checksum, '快照包校验不一致，已暂停。');
    } else {
      requireThat(await digest(text) === seen.get(highest), '快照与就绪标记不一致，已暂停。');
      data = readSnapshot(parse(text));
    }
    requireThat(data.sourceId === source && data.revision === highest, '文件名和快照来源或版本不一致。');
    return data;
  }
  throw new SyncPending();
}
