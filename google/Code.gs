// 书签桥 · Apps Script V8，启用高级 Drive v3 服务，仅申请 drive.file。
// 部署为 Web 应用后，在编辑器手动运行 prepareBridge。请勿分享脚本、目录或配对文件。
const BRIDGE_ = {
  folder: '书签桥', pair: '书签桥.bbpair',
  directory: 'application/vnd.google-apps.folder', json: 'application/json',
  max: 4 * 1024 * 1024, slots: 8,
  id: /^[a-zA-Z0-9_-]{10,256}$/,
  name: /^bb-[0-9a-f]{64}\.json$/,
  test: /^bb-test-[0-9a-f]{64}\.json$/,
  hex: /^[0-9a-f]{64}$/,
  nonce: /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  fields: 'id,name,mimeType,parents,trashed,ownedByMe,shared,driveId,appProperties,size,version,sha256Checksum'
};

class BridgeError_ extends Error {}
function require_(ok, code) {
  if (!ok) throw new BridgeError_(code || 'invalid');
}
function matches_(s, pattern) {
  return typeof s === 'string' && pattern.test(s);
}
function exact_(obj, keys) {
  return obj && typeof obj === 'object' && !Array.isArray(obj) &&
    Object.keys(obj).length === keys.length && keys.every(k => Object.prototype.hasOwnProperty.call(obj, k));
}
function hex_(bytes) {
  return bytes.map(b => (b & 255).toString(16).padStart(2, '0')).join('');
}
function hash_(s) {
  return hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8));
}
function locked_(fn) {
  const lock = LockService.getScriptLock();
  require_(lock.tryLock(10000), 'busy');
  try { return fn(); } finally { lock.releaseLock(); }
}
function validConfig_(p) {
  return matches_(p.secret, BRIDGE_.hex) && matches_(p.folder, BRIDGE_.id) &&
    matches_(p.pair, BRIDGE_.id) && p.folder !== p.pair;
}
function private_(f, id, kind) {
  return f && f.id === id && matches_(id, BRIDGE_.id) && f.trashed === false &&
    f.ownedByMe === true && f.shared === false && !f.driveId &&
    f.appProperties && f.appProperties.bbKind === kind;
}
function child_(f, folder) {
  return f.mimeType === BRIDGE_.json && Array.isArray(f.parents) &&
    f.parents.length === 1 && f.parents[0] === folder;
}
function metadata_(id) {
  try { return Drive.Files.get(id, {fields: BRIDGE_.fields}); }
  catch (e) {
    if (e.details && e.details.code === 404) throw new BridgeError_('missing');
    throw new BridgeError_('storage');
  }
}
function directory_(p) {
  const f = metadata_(p.folder);
  require_(private_(f, p.folder, 'folder') && f.name === BRIDGE_.folder &&
    f.mimeType === BRIDGE_.directory, 'changed');
}

// 预留 ID 后再创建。即使首次执行中途断开，重试也只能创建同一对文件。
function provision_(meta, blob) {
  try { Drive.Files.create(meta, blob, {fields: 'id'}); }
  catch (e) { metadata_(meta.id); } // 已存在也必须通过下方的所有权、类型和内容检查。
}
function prepareBridge() {
  // 从编辑器执行时自动值可能是开发地址。正式地址只从本项目设置读取，绝不接受请求传值。
  const props = PropertiesService.getScriptProperties();
  const url = props.getProperties().deploymentUrl ?? ScriptApp.getService().getUrl();
  if (!matches_(url, /^https:\/\/script\.google\.com\/macros\/s\/[a-zA-Z0-9_-]+\/exec$/))
    throw new Error('请先部署为 Web 应用，将正式 /exec 网址填入脚本属性 deploymentUrl，再运行 prepareBridge。');
  let stage = '获取配置';
  try {
    locked_(() => {
      let p = props.getProperties();
      if (!p.folder && !p.pair && !p.secret && !p.ready) {
        stage = '预留文件 ID';
        const ids = Drive.Files.generateIds({count: 2, space: 'drive'}).ids;
        p = {folder: ids[0], pair: ids[1], secret: hash_(Array.from({length: 4}, () => Utilities.getUuid()).join(''))};
        require_(validConfig_(p));
        props.setProperties(p);
      }
      require_(validConfig_(p));
      const text = JSON.stringify({format: 'bookmark-bridge/google/1', url, secret: p.secret});
      stage = '创建目录';
      if (!p.ready) provision_({id: p.folder, name: BRIDGE_.folder, mimeType: BRIDGE_.directory,
        appProperties: {bbKind: 'folder'}}, null);
      stage = '检查目录';
      directory_(p);
      stage = '创建配对文件';
      if (!p.ready) provision_({id: p.pair, name: BRIDGE_.pair, mimeType: BRIDGE_.json,
        parents: [p.folder], appProperties: {bbKind: 'pair'}}, Utilities.newBlob(text, BRIDGE_.json, BRIDGE_.pair));
      stage = '检查配对文件';
      const f = metadata_(p.pair);
      require_(private_(f, p.pair, 'pair') && child_(f, p.folder) && f.name === BRIDGE_.pair &&
        f.sha256Checksum === hash_(text), 'changed');
      if (!p.ready) props.setProperty('ready', '1');
    });
  } catch (e) {
    throw new Error('无法确认私有目录和配对文件。请核对高级 Drive v3、原部署地址和共享权限后重试。失败步骤为' + stage + '。');
  }
}

function parse_(text) {
  try { return JSON.parse(text); } catch (e) { throw new BridgeError_('invalid'); }
}
function token_(value) {
  return matches_(value, /^[\x21-\x7e]{0,8192}$/);
}
function request_(e, p) {
  const post = e && e.postData;
  require_(post && matches_(post.type, /^(application\/json|text\/plain)(?:\s*;.*)?$/i) &&
    typeof post.contents === 'string' && post.contents.length < 2 * BRIDGE_.max);
  const packet = parse_(post.contents);
  require_(exact_(packet, ['body', 'mac']) && typeof packet.body === 'string');
  require_(matches_(packet.mac, BRIDGE_.hex), 'auth');
  const mac = hex_(Utilities.computeHmacSha256Signature(packet.body, p.secret, Utilities.Charset.UTF_8));
  let diff = 0;
  for (let i = 0; i < 64; i++) diff |= packet.mac.charCodeAt(i) ^ mac.charCodeAt(i);
  require_(!diff, 'auth');

  const r = parse_(packet.body);
  require_(r && Number.isSafeInteger(r.ts) && Math.abs(Date.now() - r.ts) <= 300000 &&
    matches_(r.nonce, BRIDGE_.nonce), 'auth');
  require_(r.v === 1 && typeof r.sandbox === 'boolean');
  const keys = ['v', 'ts', 'nonce', 'sandbox', 'op'];
  if (r.op === 'list') {
    if (r.compact === true) keys.push('compact');
    require_(exact_(r, keys) || (exact_(r, keys.concat('pageToken')) && token_(r.pageToken)));
  } else if (r.op === 'snapshot' || r.op === 'retire') {
    if (r.op === 'retire') keys.push('legacy');
    require_(exact_(r, keys.concat('revision')) && Number.isSafeInteger(r.revision) && r.revision > 0);
    if (r.op === 'retire') r.proof = proof_(r.legacy);
  } else if (r.op === 'commit') {
    const b = r.base;
    require_(exact_(r, keys.concat('base', 'text', 'legacy')) && exact_(b, ['revision', 'id', 'hash']) &&
      Number.isSafeInteger(b.revision) && b.revision >= 0 && b.revision < Number.MAX_SAFE_INTEGER &&
      (b.revision ? matches_(b.id, BRIDGE_.id) && matches_(b.hash, BRIDGE_.hex) : b.id === '' && b.hash === ''));
    require_(typeof r.text === 'string' && r.text.length > 0 && r.text.length < BRIDGE_.max &&
      Utilities.newBlob(r.text).getBytes().length < BRIDGE_.max);
    r.proof = proof_(r.legacy);
    require_(!b.revision || !r.legacy.length);
    const backup = parse_(r.text);
    require_(exact_(backup, ['format', 'seal', 'files']) && backup.format === 'bookmark-bridge/cloud/1' &&
      typeof backup.seal === 'string' && backup.seal.length && backup.files && typeof backup.files === 'object' &&
      Object.keys(backup.files).length === 1);
    const file = Object.keys(backup.files)[0], body = backup.files[file];
    require_(matches_(file, BRIDGE_.name) && typeof body === 'string' && body.length &&
      file === 'bb-' + hash_(body) + '.json');
  } else if (r.op === 'get') {
    require_(exact_(r, keys.concat('id')) && matches_(r.id, BRIDGE_.id));
    require_(r.id !== p.pair && r.id !== p.folder, 'missing');
  } else {
    require_(r.op === 'put' && exact_(r, keys.concat('name', 'text')) && matches_(r.name, BRIDGE_.name));
    require_(typeof r.text === 'string' && r.text.length > 0 && r.text.length < BRIDGE_.max);
    r.encoded = JSON.stringify({text: r.text});
    require_(r.encoded.length < BRIDGE_.max);
    r.bytes = Utilities.newBlob(r.text).getBytes().length;
    r.blob = Utilities.newBlob(r.encoded, BRIDGE_.json, physical_(r));
    require_(r.bytes < BRIDGE_.max && r.blob.getBytes().length < BRIDGE_.max);
  }
  return r;
}
function physical_(r) {
  return r.sandbox ? r.name.replace(/^bb-/, 'bb-test-') : r.name;
}
function isRecord_(name, sandbox) {
  return matches_(name, sandbox ? BRIDGE_.test : BRIDGE_.name);
}
function item_(f, id, p, sandbox) {
  require_(id !== p.pair && id !== p.folder && private_(f, id, 'record') && child_(f, p.folder) &&
    isRecord_(f.name, sandbox) && f.appProperties.bbName === f.name, 'changed');
  const bytes = Number(f.size), size = Number(f.appProperties.bbBytes);
  require_(Number.isSafeInteger(size) && size > 0 && Number.isSafeInteger(bytes) && size < bytes &&
    bytes < BRIDGE_.max && matches_(f.sha256Checksum, BRIDGE_.hex) && /^[1-9]\d*$/.test(f.version), 'changed');
  return {name: f.name.replace(/^bb-test-/, 'bb-'), id, size, etag: String(f.version) + '-' + f.sha256Checksum};
}

function page_(p, token, name) {
  // 两个插值均已按固定字符集校验。调用方无法提供任意 Drive 查询。
  const params = {
    q: "'" + p.folder + "' in parents and trashed = false" + (name ? " and name = '" + name + "'" : ''),
    fields: 'nextPageToken,incompleteSearch,files(' + BRIDGE_.fields + ')',
    spaces: 'drive', pageSize: 1000
  };
  if (token) params.pageToken = token;
  const page = Drive.Files.list(params);
  require_(!page.incompleteSearch && Array.isArray(page.files) && token_(page.nextPageToken || ''), 'storage');
  return page;
}
function list_(p, r) {
  const page = page_(p, r.pageToken);
  const items = page.files.filter(f => isRecord_(f.name, r.sandbox)).map(f => item_(f, f.id, p, r.sandbox));
  return {items, pageToken: page.nextPageToken || ''};
}
function put_(p, r) {
  const name = physical_(r);
  let token;
  do {
    const page = page_(p, token, name);
    if (page.files.length) return {created: false};
    token = page.nextPageToken;
  } while (token);
  const f = Drive.Files.create({name, parents: [p.folder], mimeType: BRIDGE_.json,
    appProperties: {bbKind: 'record', bbName: name, bbBytes: String(r.bytes)}}, r.blob, {fields: BRIDGE_.fields});
  const item = item_(f, f.id, p, r.sandbox);
  require_(item.name === r.name && f.sha256Checksum === hash_(r.encoded), 'changed');
  return {created: true, id: item.id, etag: item.etag};
}

// 高级服务可能直接解析 JSON。单键封装保留原密文的全部空白和字段顺序。
// 部分运行环境把 HTTP 200 正文作为异常返回，必须逐字校验完整的 Drive 校验值。
function media_(id, checksum, snapshot) {
  let raw;
  try { raw = Drive.Files.get(id, {alt: 'media'}); }
  catch (e) {
    const match = /^(?:HttpResponseException: )?Response Code: 200\. Message: (\{[\s\S]*\})$/.exec(e.message || '');
    require_(match, 'storage');
    raw = match[1];
  }
  if (raw && typeof raw.getDataAsString === 'function') raw = raw.getDataAsString('UTF-8');
  const encoded = typeof raw === 'string' ? raw : JSON.stringify(snapshot && raw ?
    {format: raw.format, seal: raw.seal, files: raw.files} : {text: raw && raw.text});
  require_(encoded && encoded.length < BRIDGE_.max && hash_(encoded) === checksum, 'changed');
  if (snapshot) return encoded;
  const wrapper = parse_(encoded);
  require_(exact_(wrapper, ['text']) && typeof wrapper.text === 'string', 'changed');
  return wrapper.text;
}
function get_(p, r) {
  const f = metadata_(r.id);
  require_(isRecord_(f.name, r.sandbox), 'missing');
  const item = item_(f, r.id, p, r.sandbox);
  const text = media_(r.id, f.sha256Checksum);
  const after = item_(metadata_(r.id), r.id, p, r.sandbox);
  require_(after.name === item.name && after.etag === item.etag &&
    Utilities.newBlob(text).getBytes().length === item.size, 'changed');
  return {text};
}

// 首次切换前在同一把锁内重查旧目录。摘要覆盖全部原始 ID、版本、校验值与长度。
function proof_(items) {
  require_(Array.isArray(items) && items.length <= 50000);
  const ids = new Set(), names = new Set();
  for (const f of items) {
    require_(exact_(f, ['name', 'id', 'size', 'etag']) && matches_(f.name, BRIDGE_.name) &&
      matches_(f.id, BRIDGE_.id) && matches_(f.etag, /^[1-9]\d*-[0-9a-f]{64}$/) &&
      Number.isSafeInteger(f.size) && f.size > 0 && f.size < BRIDGE_.max &&
      !ids.has(f.id) && !names.has(f.name));
    ids.add(f.id); names.add(f.name);
  }
  items.sort((a, b) => a.name < b.name ? -1 : 1);
  return hash_(JSON.stringify(items.map(f => [f.name, f.id, f.size, f.etag])));
}
function oldProof_(p, r, ring) {
  const all = [], seen = new Set();
  let token = '';
  do {
    require_(!seen.has(token) && seen.size < 1000, 'storage');
    seen.add(token);
    const page = page_(p, token);
    for (const f of page.files) {
      if (isRecord_(f.name, r.sandbox)) all.push(item_(f, f.id, p, r.sandbox));
      // 脚本配置遗失时，禁止把已有快照目录认作空库。
      if (f.name.startsWith(prefix_(r)) && /^\d\d\.bbcloud$/.test(f.name.slice(prefix_(r).length)))
        require_(ring.draft && ring.draft.id === f.id, 'changed');
    }
    token = page.nextPageToken;
  } while (token);
  return proof_(all);
}
function prefix_(r) { return r.sandbox ? 'bookmark-bridge-test-' : 'bookmark-bridge-'; }
function ringKey_(r) { return r.sandbox ? 'testSnapshots1' : 'mainSnapshots1'; }
function slot_(revision) { return (revision - 1) % BRIDGE_.slots; }
function name_(r, revision) { return prefix_(r) + '0' + (slot_(revision) + 1) + '.bbcloud'; }
function saveRing_(r, ring) {
  PropertiesService.getScriptProperties().setProperty(ringKey_(r), JSON.stringify(ring));
}
function pointer_(ring) {
  const revision = ring.revision;
  if (!revision) return {revision: 0, id: '', hash: ''};
  const file = ring.slots[slot_(revision)];
  require_(file && file.revision === revision, 'changed');
  return {revision, id: file.id, hash: file.hash};
}
// Drive 刚创建文件后可能自行递增 version。只允许元数据版本前进，内容、所属目录、
// 私有权限、快照编号和文件 ID 仍须完全一致。以十进制字符串比较，避免大整数截断。
function versionOK_(actual, previous) {
  return matches_(actual, /^[1-9]\d*$/) && (previous === undefined ||
    (matches_(previous, /^[1-9]\d*$/) && (actual.length > previous.length ||
      (actual.length === previous.length && actual >= previous))));
}
function validSlot_(f, p, r, ref) {
  return ref && ref.id !== p.pair && ref.id !== p.folder && private_(f, ref.id, 'snapshot') &&
    child_(f, p.folder) && f.name === name_(r, ref.revision) && f.appProperties.bbName === f.name &&
    f.appProperties.bbRevision === String(ref.revision) && matches_(ref.hash, BRIDGE_.hex) &&
    f.sha256Checksum === ref.hash && Number(f.size) > 0 && Number(f.size) < BRIDGE_.max &&
    versionOK_(f.version, ref.version);
}
function readSlot_(p, r, ref, download) {
  const f = metadata_(ref.id);
  require_(validSlot_(f, p, r, ref), 'changed');
  if (!download) return;
  const text = media_(ref.id, ref.hash, true);
  const after = metadata_(ref.id);
  require_(validSlot_(after, p, r, ref) && versionOK_(after.version, f.version), 'changed');
  return text;
}

// 以脚本属性中唯一的版本指针为准。先保存待写 ID，再写最旧的位置，逐字回读后才切换。
function commit_(p, r, ring, head) {
  require_(r.base.revision === head.revision && r.base.id === head.id && r.base.hash === head.hash, 'changed');
  if (!head.revision) require_(oldProof_(p, r, ring) === r.proof, 'changed');
  const revision = head.revision + 1, i = slot_(revision), name = name_(r, revision);
  const old = ring.slots[i];
  const id = old ? old.id : ring.draft ? ring.draft.id : Drive.Files.generateIds({count: 1, space: 'drive'}).ids[0];
  require_(matches_(id, BRIDGE_.id) && id !== p.folder && id !== p.pair && id !== head.id &&
    !ring.slots.some((f, j) => i !== j && f.id === id), 'changed');
  const next = {revision, id, hash: hash_(r.text)};
  const appProperties = {bbKind: 'snapshot', bbName: name, bbRevision: String(revision)};
  const blob = Utilities.newBlob(r.text, BRIDGE_.json, name);
  if (!old) {
    if (!ring.draft) {
      ring.draft = next;
      saveRing_(r, ring);
    }
    provision_({id, name, mimeType: BRIDGE_.json, parents: [p.folder], appProperties}, blob);
  }
  const f = metadata_(id);
  if (!validSlot_(f, p, r, next)) {
    // 若上次写入成功但发布指针前断线，保留其精确校验值，可换用新内容重试。
    if (validSlot_(f, p, r, ring.draft))
      ring.slots[i] = {...ring.draft, version: f.version};
    else require_(validSlot_(f, p, r, old), 'changed');
    ring.draft = next;
    saveRing_(r, ring);
    Drive.Files.update({appProperties}, id, blob, {fields: 'id'});
  }
  next.version = metadata_(id).version;
  readSlot_(p, r, next, true);
  ring.slots[i] = next;
  ring.revision = revision;
  delete ring.draft;
  if (!head.revision) ring.legacy = r.proof;
  saveRing_(r, ring);
  return {snapshot: pointer_(ring)};
}

// 客户端核验新库后另行请求。仅将已切换清单中未被修改的原始文件移入回收站。
function retire_(p, r, ring) {
  require_(ring.legacy === r.proof, 'changed');
  const end = Math.min(r.legacy.length, ring.retired + 8);
  for (let i = ring.retired; i < end; i++) {
    const entry = r.legacy[i], f = metadata_(entry.id);
    require_(isRecord_(f.name, r.sandbox), 'changed');
    const checked = item_({...f, trashed: false}, entry.id, p, r.sandbox);
    require_(checked.name === entry.name && checked.size === entry.size &&
      f.sha256Checksum === entry.etag.split('-')[1], 'changed');
    if (f.trashed === true) continue;
    require_(f.trashed === false && checked.etag === entry.etag, 'changed');
    const moved = Drive.Files.update({trashed: true}, f.id, null, {fields: 'id,trashed'});
    require_(moved.id === f.id && moved.trashed === true, 'storage');
  }
  ring.retired = end;
  saveRing_(r, ring);
  return {retired: end};
}
function dispatch_(p, r) {
  const value = p[ringKey_(r)];
  const ring = value === undefined ? {revision: 0, slots: [], retired: 0} : parse_(value);
  require_(Number.isSafeInteger(ring.revision) && ring.revision >= 0 && Array.isArray(ring.slots) &&
    ring.slots.length <= BRIDGE_.slots && Number.isSafeInteger(ring.retired) && ring.retired >= 0, 'changed');
  const head = pointer_(ring);
  if (r.op === 'snapshot' || r.op === 'retire') {
    require_(r.revision === ring.revision, 'changed');
    const text = readSlot_(p, r, ring.slots[slot_(head.revision)], true);
    return r.op === 'snapshot' ? {text} : retire_(p, r, ring);
  }
  if (head.revision) {
    require_(r.op === 'commit' || (r.op === 'list' && r.compact && !r.pageToken), 'changed');
    readSlot_(p, r, ring.slots[slot_(head.revision)], false);
    if (r.op === 'list') return {items: [], pageToken: '', snapshot: head};
  }
  if (r.op === 'commit') return commit_(p, r, ring, head);
  if (r.op === 'get') return get_(p, r);
  if (r.op === 'put') return put_(p, r);
  const page = list_(p, r);
  if (r.compact) page.snapshot = head;
  return page;
}

function output_(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}
function doPost(e) {
  try {
    const p = PropertiesService.getScriptProperties().getProperties();
    require_(p.ready === '1' && validConfig_(p), 'not_ready');
    const r = request_(e, p);
    const result = locked_(() => {
      const cache = CacheService.getScriptCache();
      const nonce = 'bb-' + r.nonce;
      require_(Math.abs(Date.now() - r.ts) <= 300000 && !cache.get(nonce), 'auth');
      cache.put(nonce, '1', 601);
      const current = PropertiesService.getScriptProperties().getProperties();
      require_(current.ready === '1' && current.secret === p.secret && current.folder === p.folder &&
        current.pair === p.pair, 'changed');
      directory_(current);
      return dispatch_(current, r);
    });
    return output_({ok: true, result});
  } catch (e) {
    return output_({ok: false, error: e instanceof BridgeError_ ? e.message : 'storage'});
  }
}
