// 书签桥 · Apps Script V8，启用高级 Drive v3 服务，仅申请 drive.file。
// 部署为 Web 应用后，在编辑器手动运行 prepareBridge。请勿分享脚本、目录或配对文件。
const BRIDGE_ = {
  folder: '书签桥', pair: '书签桥.bbpair',
  directory: 'application/vnd.google-apps.folder', json: 'application/json',
  max: 4 * 1024 * 1024,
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
    require_(exact_(r, keys) || (exact_(r, keys.concat('pageToken')) && token_(r.pageToken)));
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
function media_(id, checksum) {
  let raw;
  try { raw = Drive.Files.get(id, {alt: 'media'}); }
  catch (e) {
    const match = /^(?:HttpResponseException: )?Response Code: 200\. Message: (\{[\s\S]*\})$/.exec(e.message || '');
    require_(match, 'storage');
    raw = match[1];
  }
  if (raw && typeof raw.getDataAsString === 'function') raw = raw.getDataAsString('UTF-8');
  const encoded = typeof raw === 'string' ? raw : JSON.stringify({text: raw && raw.text});
  require_(encoded.length < BRIDGE_.max && hash_(encoded) === checksum, 'changed');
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
      directory_(p);
      if (r.op === 'list') return list_(p, r);
      if (r.op === 'get') return get_(p, r);
      return put_(p, r);
    });
    return output_({ok: true, result});
  } catch (e) {
    return output_({ok: false, error: e instanceof BridgeError_ ? e.message : 'storage'});
  }
}
