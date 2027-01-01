// Node 和两种浏览器使用同一种二进制格式。密钥只放在个人设备本地。
const utf8 = new TextEncoder();
const header = utf8.encode('BookmarkBridge-Mac/1\n');
const backupHeader = utf8.encode('BookmarkBridge-Mac-Backup/1\n');
const max = 32 * 1024 * 1024;

export function generateKey() {
  return crypto.getRandomValues(new Uint8Array(32));
}
async function keyFor(bytes) {
  if (bytes.byteLength !== 32) throw new Error('请选择本机 32 字节的书签桥密钥文件。');
  return crypto.subtle.importKey('raw', bytes, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}
export async function hash(value) {
  const bytes = typeof value === 'string' ? utf8.encode(value) : value;
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}
export function project(tree) {
  let count = 0;
  function visit(list, depth) {
    if (!Array.isArray(list) || depth > 80) throw new Error('快照目录无效。');
    return list.map(node => {
      if (++count > 100000 || typeof node?.title !== 'string') throw new Error('快照过大或标题无效。');
      const {title, url, children} = node;
      if (typeof url === 'string' && children === undefined) {
        try {
          const u = new URL(url);
          if (/^https?:$/.test(u.protocol) && !u.username && !u.password) return {title, url};
        } catch {}
        return {title, url: ''};
      }
      if (url !== undefined || !Array.isArray(children)) throw new Error('快照含异常节点。');
      return {title, children: visit(children, depth + 1)};
    });
  }
  return visit(tree, 0);
}

async function encrypt(value, key, header) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = utf8.encode(JSON.stringify(value));
  if (data.length > max) throw new Error('快照过大。');
  const cipher = await crypto.subtle.encrypt(
    {name: 'AES-GCM', iv, additionalData: header}, await keyFor(key), data);
  const bytes = new Uint8Array(header.length + iv.length + cipher.byteLength);
  bytes.set(header);
  bytes.set(iv, header.length);
  bytes.set(new Uint8Array(cipher), header.length + iv.length);
  return bytes;
}

async function decrypt(input, key, header) {
  if (input.byteLength > max + 128) throw new Error('快照过大。');
  const bytes = new Uint8Array(input);
  const start = header.length;
  if (!header.every((b, i) => bytes[i] === b)) throw new Error('请选择 Mac 版加密快照。');
  let data;
  try {
    data = await crypto.subtle.decrypt({
      name:'AES-GCM', iv:bytes.subarray(start, start + 12), additionalData:header
    }, await keyFor(key), bytes.subarray(start + 12));
  } catch { throw new Error('解密失败。请检查密钥及 OneDrive 文件完整性。'); }
  return JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(data));
}

export function seal(tree, key, revision = Date.now(), scopeId = null) {
  return encrypt({revision,tree:project(tree),scopeId},key,header);
}
export async function unseal(input, key) {
  const {revision, tree, scopeId = null} = await decrypt(input,key,header);
  if (!Number.isSafeInteger(revision) || revision <= 0 || revision > Date.now() + 300000) throw new Error('快照时间异常。');
  return {revision, scopeId, tree:project(tree), keyId:await hash(key), digest:await hash(input)};
}

export function sealBackup(backup,key) {
  return encrypt(backup,key,backupHeader);
}
export async function openBackup(input,key) {
  const backup=await decrypt(input,key,backupHeader);
  if (backup?.format!=='bookmark-bridge/mac-backup/1' || !Array.isArray(backup.tree)) throw new Error('无效的 Chrome 备份。');
  return backup;
}

export function checkHead(last, next) {
  if (!last) return;
  if (last.keyId !== next.keyId) throw new Error('密钥与已绑定来源不一致。');
  if (next.revision < last.revision || (next.revision === last.revision && next.digest !== last.digest)) {
    throw new Error('快照旧于已确认版本或同一版本出现不同内容。');
  }
}

export function checkScope(expected,packet) {
  if (!/^[a-f0-9]{64}$/.test(expected) || packet.scopeId!==expected ||
      packet.tree.length!==1 || packet.tree[0].title!=='书签栏' || !packet.tree[0].children?.length) {
    throw new Error('请使用同一收藏范围发布的新版快照。旧版全库快照已停用。');
  }
}
