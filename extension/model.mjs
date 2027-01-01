// 所有来自文件、浏览器或旧版本存储的数据都投影成白名单字段。
export const SNAPSHOT = 'edge-bridge/1';
export const BACKUP = 'edge-bridge-backup/1';
export const MAX_BYTES = 1024 * 1024;
const ID = /^[a-zA-Z0-9_-]{1,80}$/;

export function requireThat(condition, message) {
  if (!condition) throw new Error(message);
}

function validId(value) {
  return typeof value === 'string' && ID.test(value);
}

// 以实际标题/网址的 UTF-8 字节加上固定的 ID 和结构余量估算。
// 浏览器分配新 ID 时，估算值不会因 ID 长度变化而漂移。
function nodeSize({ title, url }) {
  return 224 + new TextEncoder().encode(JSON.stringify({ title, url })).length;
}

export function checkCapacity(nodes, writes = []) {
  let bytes = nodes.reduce((sum, n) => sum + nodeSize(n), 0);
  let count = nodes.length;
  requireThat(count <= 250 && bytes <= 240 * 1024, '测试目录超过 250 项或 240 KiB。');
  for (const { source, target } of writes) {
    bytes += nodeSize(source) - (target ? nodeSize(target) : 0);
    if (!target) count++;
    requireThat(count <= 250 && bytes <= 240 * 1024, '写入过程将超过 250 项或 240 KiB 的测试限制。');
  }
}

export function normalizeNodes(input) {
  requireThat(Array.isArray(input) && input.length <= 250, '单个测试目录最多 250 项。');
  const depths = new Map([[null, 0]]);
  const seen = new Set();
  const nodes = input.map(raw => {
    const { id, parentId, title, url } = raw ?? {};
    requireThat(validId(id) && !seen.has(id), '节点 ID 重复或无效。');
    seen.add(id);
    requireThat(depths.has(parentId), '父文件夹缺失、顺序错误或存在循环。');
    const depth = depths.get(parentId) + 1;
    requireThat(depth <= 12, '测试目录最多 12 层。');
    requireThat(typeof title === 'string' && title.length <= 512, '书签标题无效或超过 512 字符。');
    if (url === undefined) {
      depths.set(id, depth);
      return { id, parentId, title };
    }
    requireThat(typeof url === 'string' && url.length <= 4096, '网址无效或过长。');
    let parsed;
    try { parsed = new URL(url); } catch { throw new Error('无法解析网址。'); }
    requireThat(['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password &&
      parsed.href === url && /(^|\.)(example\.(com|org|net)|test)$/.test(parsed.hostname),
    '仅接受规范化的 HTTP(S) 测试网址（example.com、.org、.net 或 .test），不含登录信息。');
    return { id, parentId, title, url };
  });
  checkCapacity(nodes);
  return nodes;
}

export function readSnapshot(raw) {
  requireThat(raw?.format === SNAPSHOT && validId(raw.sourceId) &&
    Number.isSafeInteger(raw.revision) && raw.revision > 0, '快照来源、格式或版本无效。');
  return { format: SNAPSHOT, sourceId: raw.sourceId, revision: raw.revision, nodes: normalizeNodes(raw.nodes) };
}

// 恢复只消费内容，无论文件写了什么都不能用文件里的 ID 操作本地节点。
export function readBackup(raw) {
  requireThat(raw?.format === BACKUP && validId(raw.id) && Number.isSafeInteger(raw.time) &&
    raw.time > 0 && raw.time < 8.64e15, '备份格式无效。请选择书签桥的备份 JSON。');
  return { format: BACKUP, id: raw.id, time: raw.time, nodes: normalizeNodes(raw.nodes) };
}

export function sameNode(a, b) {
  return a?.id === b?.id && a?.parentId === b?.parentId && a?.title === b?.title && a?.url === b?.url;
}

export function paths(nodes) {
  const names = new Map([[null, '']]);
  for (const n of nodes) {
    const parent = names.get(n.parentId);
    names.set(n.id, [parent, n.title || '（无标题）'].filter(Boolean).join(' / '));
  }
  return names;
}
