import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash, createHmac, randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {importKey, seed, pack, decrypt} from '../shared/public/records.mjs';
import {createDrive, readPair} from '../shared/public/gdrive.mjs';
import {downloadSnapshot, firstCommit} from '../google/compact.mjs';
import {materialize} from '../shared/public/engine.mjs';
import {readBackup} from '../shared/public/store.mjs';

const source = await readFile(new URL('../google/Code.gs', import.meta.url), 'utf8');
const url = 'https://script.google.com/macros/s/test-deployment/exec';
const name = 'bb-' + 'a'.repeat(64) + '.json';
const sandboxName = name.replace('bb-', 'bb-test-');
const bytes = value => Buffer.byteLength(value, 'utf8');
const digest = value => createHash('sha256').update(value).digest('hex');
const signed = buffer => Array.from(new Int8Array(buffer));
const failure = error => ({ok: false, error});
const success = result => ({ok: true, result});
const blob = text => ({getDataAsString: () => text, getBytes: () => Buffer.from(text, 'utf8')});

function fixture() {
  const props = {}, cache = new Map(), files = new Map(), calls = [], media = [], locked = [];
  const state = {url, mode: 'object', limit: 1000};
  const drive = {
    generateIds({count}) {
      return {ids: Array.from({length: count}, () => randomUUID())};
    },
    create(meta, content) {
      const id = meta.id || randomUUID();
      if (files.has(id)) throw new Error('conflict');
      const text = content?.getDataAsString();
      const file = {...structuredClone(meta), id, trashed: false, ownedByMe: true, shared: false, version: '1'};
      if (text) Object.assign(file, {size: String(bytes(text)), sha256Checksum: digest(text)});
      files.set(id, {file, text});
      if (state.afterCreate) state.afterCreate(file);
      return structuredClone(file);
    },
    update(meta, id, content) {
      const row = files.get(id);
      assert(row, '不得对未知 ID 写入');
      if (state.beforeUpdate) state.beforeUpdate(row.file, meta);
      if (content) {
        const value = content.getDataAsString();
        row.text = value;
        row.file.sha256Checksum = digest(value);
        row.file.size = String(bytes(value));
      }
      Object.assign(row.file, structuredClone(meta));
      row.file.version = String(Number(row.file.version) + 1);
      if (state.afterUpdate) state.afterUpdate(row.file, meta);
      return structuredClone(row.file);
    },
    get(id, params) {
      const row = files.get(id);
      if (!row) throw Object.assign(new Error('not found'), {details: {code: 404}});
      if (!params.alt) return structuredClone(row.file);
      assert.equal(params.alt, 'media');
      media.push(id);
      if (state.afterDownload) state.afterDownload(row.file);
      if (state.mode === 'blob') return blob(row.text);
      if (state.mode === 'text') return row.text;
      if (state.mode === 'http200') throw new Error('Response Code: 200. Message: ' + row.text);
      if (state.mode === 'bad') throw new Error('Response Code: 200. Message: {"text":"truncated"}');
      if (state.mode === 'error') throw new Error('sensitive internal diagnostic ' + props.secret);
      const parsed = JSON.parse(row.text);
      if (state.mode === 'reverse') return Object.fromEntries(Object.entries(parsed).reverse());
      return parsed;
    },
    list({q, pageToken, pageSize, spaces}) {
      assert.equal(spaces, 'drive');
      const [, folder, target] = /^'([a-zA-Z0-9_-]+)' in parents and trashed = false(?: and name = '([^']+)')?$/.exec(q);
      const matching = [...files.values()].map(row => row.file)
        .filter(f => !f.trashed && f.parents?.includes(folder) && (!target || f.name === target));
      const start = Number(pageToken || 0), end = start + Math.min(state.limit, pageSize);
      return {files: structuredClone(matching.slice(start, end)), nextPageToken: end < matching.length ? String(end) : '',
        incompleteSearch: Boolean(state.incomplete)};
    }
  };
  const Files = Object.fromEntries(Object.entries(drive).map(([method, fn]) => [method, (...args) => {
    calls.push(method);
    locked.push(Boolean(state.held));
    return fn(...args);
  }]));
  const app = runInNewContext(source + '\n;({prepareBridge,doPost})', {
    Drive: {Files},
    ScriptApp: {getService: () => ({getUrl: () => state.url})},
    PropertiesService: {getScriptProperties: () => ({
      getProperties: () => ({...props}),
      setProperties: p => Object.assign(props, p),
      setProperty: (k, value) => {
        if (state.beforeProperty) state.beforeProperty(k, value);
        props[k] = value;
        if (state.afterProperty) state.afterProperty(k, value);
      }
    })},
    CacheService: {getScriptCache: () => ({get: k => cache.get(k), put: (k, value) => cache.set(k, value)})},
    LockService: {getScriptLock: () => ({
      tryLock: () => state.held ? false : (state.held = true),
      releaseLock: () => { state.held = false; }
    })},
    Utilities: {
      Charset: {UTF_8: 'utf8'}, DigestAlgorithm: {SHA_256: 'sha256'}, getUuid: randomUUID,
      computeDigest: (algo, s, encoding) => signed(createHash(algo).update(s, encoding).digest()),
      computeHmacSha256Signature: (s, key, encoding) => signed(createHmac('sha256', key).update(s, encoding).digest()),
      newBlob: blob
    },
    ContentService: {MimeType: {JSON: 'application/json'}, createTextOutput: text => ({setMimeType: type => ({type, text})})}
  });
  const packet = (args = {}, secret = props.secret) => {
    const body = JSON.stringify({v: 1, ts: Date.now(), nonce: randomUUID(), sandbox: false, op: 'list', ...args});
    const mac = createHmac('sha256', secret).update(body).digest('hex');
    return {body, mac};
  };
  const post = (data, type = 'text/plain;charset=UTF-8') => {
    const out = app.doPost({postData: {type, contents: typeof data === 'string' ? data : JSON.stringify(data)}});
    assert.equal(out.type, 'application/json');
    return JSON.parse(out.text);
  };
  const request = args => post(packet(args));
  return {state, files, calls, media, locked, props, prepare: app.prepareBridge, packet, post, request};
}

test('未部署不建库，手动配对唯一、私有，重复运行不修改文件或密钥', () => {
  const t = fixture();
  assert.deepEqual(t.post({}), failure('not_ready'));
  t.state.url = url.replace('/exec', '/dev');
  assert.throws(t.prepare);
  assert.deepEqual(t.calls, []);
  t.state.url = url;
  t.prepare();
  const {folder, pair, secret} = t.props;
  assert.match(secret, /^[0-9a-f]{64}$/);
  assert.equal(t.files.size, 2);
  assert.equal(t.files.get(folder).file.name, '书签桥');
  const {file, text} = t.files.get(pair);
  assert.equal(file.name, '书签桥.bbpair');
  assert.deepEqual(file.parents, [folder]);
  assert.deepEqual(JSON.parse(text), {format: 'bookmark-bridge/google/1', url, secret});
  assert.deepEqual(t.request(), success({items: [], pageToken: ''}));
  const before = structuredClone(t.files);
  t.prepare();
  assert.deepEqual(t.files, before);
  assert.equal(t.props.secret, secret);
  assert.equal(t.calls.filter(x => x === 'create').length, 2);
  assert.ok(t.locked.every(Boolean));
  assert.deepEqual(t.media, []);
  t.state.url = url.replace('test-deployment', 'different');
  assert.throws(t.prepare);
  assert.deepEqual(t.files, before);
});

test('配对优先采用脚本属性 deploymentUrl，拒绝无效覆盖，未配置时使用自动部署地址', () => {
  const manual = url.replace('test-deployment', 'manual-deployment');
  for (const detected of [null, url.replace('/exec', '/dev'), url]) {
    const t = fixture();
    t.state.url = detected;
    t.props.deploymentUrl = manual;
    t.prepare();
    assert.equal(JSON.parse(t.files.get(t.props.pair).text).url, manual);
  }
  for (const invalid of ['', manual.replace('/exec', '/dev'), manual.replace('https:', 'http:'),
    manual.replace('script.google.com', 'script.google.com.example.test'), manual + '?preview=1', 'bad URL']) {
    const t = fixture();
    t.props.deploymentUrl = invalid;
    assert.throws(t.prepare);
    assert.deepEqual(t.calls, []);
  }
  const auto = fixture();
  auto.prepare();
  assert.equal(JSON.parse(auto.files.get(auto.props.pair).text).url, url);
});

test('配对文件创建中断，重试复用原有文件 ID，不通过名称认领其他目录', () => {
  const t = fixture();
  t.state.afterCreate = file => {
    if (file.name === '书签桥') t.files.get(file.id).file.shared = true;
  };
  assert.throws(t.prepare);
  const {folder, pair, secret} = t.props;
  assert.equal(t.files.size, 1);
  assert.deepEqual(t.request(), failure('not_ready'));
  t.files.get(folder).file.shared = false;
  t.prepare();
  assert.equal(t.files.size, 2);
  assert.equal(t.props.secret, secret);
  assert.equal(t.files.get(pair).file.parents[0], folder);
});

test('HMAC 在内容解析前验证，坏签名、时钟偏差、重放、错误参数都不调用 Drive', () => {
  const t = fixture();
  t.prepare();
  t.calls.length = 0;
  const packet = t.packet();
  const forged = {...packet, body: 'not JSON'};
  assert.deepEqual(t.post(forged), failure('auth'));
  assert.deepEqual(t.post(t.packet({}, '0'.repeat(64))), failure('auth'));
  assert.deepEqual(t.post({...packet, extra: 1}), failure('invalid'));
  assert.deepEqual(t.post('bad JSON'), failure('invalid'));
  assert.deepEqual(t.post(packet, 'application/x-www-form-urlencoded'), failure('invalid'));
  for (const args of [{ts: Date.now() - 300100}, {ts: Date.now() + 301000}, {nonce: 'bad'}])
    assert.deepEqual(t.request(args), failure('auth'));
  for (const args of [{op: 'remove'}, {op: 'prepareBridge'}, {v: '1'}, {sandbox: 1}, {pageToken: {}},
    {op: 'get', id: '../other'}, {op: 'put', name: sandboxName, text: 'x'},
    {op: 'put', name: '书签桥.bbpair', text: 'x'}, {op: 'put', name, text: 42}, {op: 'put', name, text: 'x', id: t.props.pair}])
    assert.deepEqual(t.request(args), failure('invalid'));
  assert.deepEqual(t.request({op: 'get', id: t.props.pair}), failure('missing'));
  t.state.held = true;
  assert.deepEqual(t.post(packet), failure('busy'));
  t.state.held = false;
  assert.deepEqual(t.calls, []);
  assert.equal(t.post(packet, 'application/json').ok, true);
  t.calls.length = 0;
  assert.deepEqual(t.post(packet), failure('auth'));
  assert.deepEqual(t.calls, []);
});

test('同名正式包和测试包相互隔离，分页列举只返回本环境，重试和并发均不覆盖', () => {
  const t = fixture();
  t.prepare();
  const put = {op: 'put', name, text: '原文 😀'};
  let race;
  t.state.afterCreate = () => { race = t.request({...put, text: '另一个请求'}); };
  const normal = t.request(put).result;
  assert.deepEqual(race, failure('busy'));
  const other = t.request({...put, sandbox: true, text: '独立测试'}).result;
  assert.equal(normal.created, true);
  assert.equal(other.created, true);
  assert.notEqual(normal.id, other.id);
  assert.equal(t.files.get(normal.id).file.name, name);
  assert.equal(t.files.get(other.id).file.name, sandboxName);
  assert.deepEqual(t.request(put), success({created: false}));
  assert.deepEqual(t.request({...put, text: '不覆盖'}), success({created: false}));
  assert.equal(t.files.size, 4);
  t.state.limit = 1;
  for (const [sandbox, {id, etag}, text] of [[false, normal, put.text], [true, other, '独立测试']]) {
    let pageToken = '';
    const seen = [];
    do {
      const page = t.request({op: 'list', sandbox, pageToken}).result;
      seen.push(...page.items);
      pageToken = page.pageToken;
    } while (pageToken);
    assert.deepEqual(seen, [{name, id, etag, size: bytes(text)}]);
    assert.deepEqual(t.request({op: 'get', id, sandbox: !sandbox}), failure('missing'));
    assert.deepEqual(t.request({op: 'get', id, sandbox}), success({text}));
  }
  assert.ok(t.locked.every(Boolean));
  assert.deepEqual(t.media, [normal.id, other.id]);
});

test('真实格式的合成密文逐字回读，校验下载内容和版本，不透传高级服务异常', async () => {
  const t = fixture();
  t.prepare();
  const key = await importKey(crypto.getRandomValues(new Uint8Array(32)));
  const original = await seed([{title: '示例', url: 'https://example.test/'}]);
  const [[name, text]] = Object.entries(await pack(key, original));
  const {id} = t.request({op: 'put', name, text}).result;
  for (const mode of ['object', 'blob', 'text', 'http200']) {
    t.state.mode = mode;
    const response = t.request({op: 'get', id});
    assert.deepEqual(response, success({text}));
    assert.deepEqual(await decrypt(key, response.result.text), original);
  }
  t.state.mode = 'bad';
  assert.deepEqual(t.request({op: 'get', id}), failure('changed'));
  t.state.mode = 'error';
  assert.deepEqual(t.request({op: 'get', id}), failure('storage'));
  t.state.mode = 'object';
  t.state.afterDownload = f => { f.version = '2'; };
  assert.deepEqual(t.request({op: 'get', id}), failure('changed'));
  assert.deepEqual(t.request({op: 'get', id: randomUUID()}), failure('missing'));
});

test('共享、跨目录、重命名、错误类型、超限及伪装配对文件均不能下载', () => {
  const t = fixture();
  t.prepare();
  const {id} = t.request({op: 'put', name, text: 'x'}).result;
  const row = t.files.get(id);
  const initial = structuredClone(row.file);
  for (const patch of [{shared: true}, {ownedByMe: false}, {trashed: true}, {parents: [randomUUID()]},
    {name: 'bb-' + 'b'.repeat(64) + '.json'}, {mimeType: 'application/vnd.google-apps.shortcut'},
    {size: '4194304'}, {appProperties: {bbKind: 'pair'}}]) {
    row.file = {...initial, ...patch};
    assert.equal(t.request({op: 'get', id}).ok, false);
  }
  row.file = initial;
  t.files.get(t.props.pair).file.name = name;
  assert.deepEqual(t.request({op: 'get', id: t.props.pair}), failure('missing'));
  assert.deepEqual(t.request(), failure('changed'));
  t.state.incomplete = true;
  assert.deepEqual(t.request(), failure('storage'));
  t.files.get(t.props.folder).file.shared = true;
  assert.deepEqual(t.request({op: 'get', id}), failure('changed'));
  assert.deepEqual(t.request({op: 'put', name, text: 'x'}), failure('changed'));
  assert.deepEqual(t.media, []);
});

test('上传按 UTF-8 和实际文件大小限制，不假设字符数等于字节数', () => {
  const t = fixture();
  t.prepare();
  t.calls.length = 0;
  for (const text of ['', 'x'.repeat(4 * 1024 * 1024), '中'.repeat(1400000)])
    assert.deepEqual(t.request({op: 'put', name, text}), failure('invalid'));
  assert.deepEqual(t.calls, []);
  assert.equal(t.files.size, 2);
});

test('扩展直接读取配对文件，使用 Web Crypto 签名连接模拟部署，双方可相互读取分页数据', async () => {
  const t = fixture();
  t.prepare();
  t.state.limit = 1;
  const pairing = t.files.get(t.props.pair);
  const pair = await readPair(new File([pairing.text], pairing.file.name));
  const request = async (address, {method, body, headers}) => {
    assert.equal(address, url);
    assert.equal(method, 'POST');
    assert.equal(body.includes(pair.secret), false);
    return Response.json(t.post(body, headers['Content-Type']));
  };
  const chrome = createDrive({pair, request}), edge = createDrive({pair, request});
  const sandbox = createDrive({pair, request, sandbox: true});
  const key = await importKey(crypto.getRandomValues(new Uint8Array(32)));
  const [[filename, text]] = Object.entries(await pack(key, await seed([{title: '资料', children: []}])));
  const {id, etag} = await chrome.put(filename, text);
  assert.deepEqual(await edge.list(), [{name: filename, id, size: bytes(text), etag}]);
  assert.equal(await edge.get(id), text);
  assert.deepEqual(await edge.put(filename, text), {created: false});
  assert.deepEqual(await sandbox.list(), []);
  await assert.rejects(sandbox.get(id));
  assert.equal(t.files.size, 3);
});

test('端到端用合成收藏生成加密快照，另一端与下载的原始备份均可恢复', async () => {
  const t = fixture();
  t.prepare();
  t.state.limit = 1;
  const pairing = t.files.get(t.props.pair);
  const pair = await readPair(new File([pairing.text], pairing.file.name));
  const request = async (_, {body, headers}) => Response.json(t.post(body, headers['Content-Type']));
  const edge = createDrive({pair, request}), chrome = createDrive({pair, request});
  const key = await importKey(crypto.getRandomValues(new Uint8Array(32)));
  const initial = [{title: '示例目录', children: [
    {title: '资料一', url: 'https://example.test/detail'},
    {title: '资料二', url: 'https://example.test/detail'}
  ]}];
  const files = await pack(key, await seed(initial));
  await edge.put(...Object.entries(files)[0]);
  const catalogue = await chrome.catalogue();
  t.state.mode = 'reverse';
  const {head, text} = await firstCommit(chrome, key, catalogue, files, false);
  const raw = t.files.get(head.id).text;
  assert.equal(raw, text);
  assert.doesNotMatch(raw, /example\.test|资料一|示例目录/);
  assert.deepEqual((await edge.catalogue()).snapshot, head);
  t.state.mode = 'http200';
  const {model} = await downloadSnapshot(edge, key, head, false);
  const restored = await materialize(key, await readBackup(key, raw));
  assert.deepEqual(model.tree, restored.tree);
  assert.deepEqual(model.tree, (await materialize(key, files)).tree);
  assert.equal(t.files.get(catalogue.items[0].id).file.trashed, false);
  assert.equal(await chrome.retire(head.revision, catalogue.items), 1);
  assert.equal(t.files.get(catalogue.items[0].id).file.trashed, true);
});

const blankHead = {revision: 0, id: '', hash: ''};
function payload(id) {
  const body = JSON.stringify({v: 1, data: 'synthetic-' + id});
  return JSON.stringify({format: 'bookmark-bridge/cloud/1', seal: 'test-seal',
    files: {['bb-' + digest(body) + '.json']: body}});
}
function snapshotScenario(t, sandbox = false) {
  const request = args => t.request({...args,sandbox});
  const list = () => request({op:'list',compact:true});
  const read = revision => request({op:'snapshot',revision});
  const commit = (base,text,legacy=[]) => request({op:'commit',base,text,legacy});
  const retire = (revision,legacy) => request({op:'retire',revision,legacy});
  const create = i => request({op:'put',name:'bb-'+String(i).padStart(64,'0')+'.json',text:'test-'+i});
  return {request,list,read,commit,retire,create};
}
test('初次提交在锁内重查完整旧目录，拒绝缺项、并发变化和旧扩展写入，测试库独立',()=>{
  const t=fixture();t.prepare();
  const a=snapshotScenario(t),b=snapshotScenario(t,true);
  assert.deepEqual(a.list(),success({items:[],pageToken:'',snapshot:blankHead}));
  a.create(0);b.create(0);
  const before=a.list().result.items;
  a.create(1);
  const legacy=a.list().result.items;
  t.state.limit=1;
  for (const wrong of [[],before,[{...legacy[0],size:1},legacy[1]]])
    assert.deepEqual(a.commit(blankHead,payload('x'),wrong),failure('changed'));
  assert.equal(t.files.size,5);
  assert.deepEqual(a.commit(blankHead,payload('x'),[legacy[0],legacy[0]]),failure('invalid'));
  let race;
  t.state.afterCreate=()=>{race=a.commit(blankHead,payload('y'),legacy);};
  const response=a.commit(blankHead,payload('x'),legacy.reverse());
  assert.deepEqual(race,failure('busy'));
  t.state.afterCreate=null;
  const head=response.result.snapshot;
  assert.equal(head.revision,1);
  assert.equal(head.hash,digest(payload('x')));
  assert.deepEqual(a.list(),success({items:[],pageToken:'',snapshot:head}));
  assert.deepEqual(a.commit(blankHead,payload('y'),legacy),failure('changed'));
  assert.deepEqual(a.request({op:'list'}),failure('changed'));
  assert.deepEqual(a.request({op:'get',id:legacy[0].id}),failure('changed'));
  assert.deepEqual(a.create(2),failure('changed'));
  assert.deepEqual(a.read(2),failure('changed'));
  assert.deepEqual(a.request({op:'list',compact:true,pageToken:'1'}),failure('changed'));
  assert.deepEqual(b.read(1),failure('changed'));
  t.state.limit=1000;
  assert.equal(b.list().result.items.length,1);
  const beta=b.commit(blankHead,payload('test'),b.list().result.items).result.snapshot;
  assert.notEqual(head.id,beta.id);
  assert.equal(t.files.get(beta.id).file.name,'bookmark-bridge-test-01.bbcloud');
  assert.equal(t.files.get(head.id).file.name,'bookmark-bridge-01.bbcloud');
  for (const mode of ['object','reverse','http200','blob','text']) {
    t.state.mode=mode;
    assert.deepEqual(a.read(1),success({text:payload('x')}));
    assert.deepEqual(b.read(1),success({text:payload('test')}));
  }
  assert.deepEqual(a.retire(1,before),failure('changed'));
  assert.deepEqual(b.retire(1,legacy),failure('changed'));
  assert.deepEqual(a.retire(1,legacy),success({retired:2}));
  assert.deepEqual(a.retire(1,legacy),success({retired:2}));
  assert.deepEqual([...t.files].filter(([,v])=>v.file.trashed).map(([k])=>k).sort(),legacy.map(v=>v.id).sort());
  assert(t.locked.every(Boolean));
});

test('100 次快照仍只有八个固定 ID 和最近八版，拒绝过期版本和散列不符的提交',()=>{
  const t=fixture();t.prepare();
  const a=snapshotScenario(t),ids=[];
  let active=blankHead;
  for(let i=1;i<=100;i++){
    const result=a.commit(active,payload(i));
    assert.equal(result.ok,true);
    const previous=active;
    active=result.result.snapshot;
    if(i<=8)ids.push(active.id);
    assert.equal(active.id,ids[(i-1)%8]);
    assert.equal(active.revision,i);
    assert.deepEqual(a.read(i),success({text:payload(i)}));
    assert.deepEqual(a.commit(previous,payload(i+1)),failure('changed'));
    assert.deepEqual(a.commit({...active,hash:'0'.repeat(64)},payload(i+1)),failure('changed'));
    assert.equal(t.files.size,2+Math.min(8,i));
  }
  assert.deepEqual(ids.map(id=>t.files.get(id).text),[97,98,99,100,93,94,95,96].map(payload));
  assert.equal(t.calls.filter(x=>x==='create').length,10);
  assert.equal(t.calls.filter(x=>x==='update').length,92);
});

test('写前、写后及指针发布中断均能恢复，未核对时旧快照仍可用',()=>{
  const t=fixture();t.prepare();
  const a=snapshotScenario(t);
  const fail=()=>{throw Error('模拟中断');};
  t.state.mode='bad';
  assert.deepEqual(a.commit(blankHead,payload(1)),failure('changed'));
  assert.deepEqual(a.list().result.snapshot,blankHead);
  t.state.mode='object';
  const first=a.commit(blankHead,payload('new')).result.snapshot;
  assert.equal(t.files.size,3);
  t.state.beforeProperty=(_,data)=>{if(JSON.parse(data).revision===2)fail();};
  assert.deepEqual(a.commit(first,payload(2)),failure('storage'));
  assert.deepEqual(a.read(1),success({text:payload('new')}));
  t.state.beforeProperty=null;
  let active=a.commit(first,payload('retry2')).result.snapshot;
  assert.equal(t.files.size,4);
  for(let i=3;i<=8;i++)active=a.commit(active,payload(i)).result.snapshot;
  t.state.afterUpdate=fail;
  assert.deepEqual(a.commit(active,payload(9)),failure('storage'));
  assert.deepEqual(a.read(8),success({text:payload(8)}));
  t.state.afterUpdate=null;
  t.state.beforeUpdate=fail;
  assert.deepEqual(a.commit(active,payload('retry9')),failure('storage'));
  t.state.beforeUpdate=null;
  active=a.commit(active,payload('new9')).result.snapshot;
  assert.equal(active.revision,9);
  assert.equal(t.files.size,10);
  t.state.afterProperty=(_,data)=>{if(JSON.parse(data).revision===10)fail();};
  assert.deepEqual(a.commit(active,payload(10)),failure('storage'));
  assert.deepEqual(a.read(10),success({text:payload(10)}));
  assert.equal(t.files.size,10);
});

test('Drive 生成快照后自动提升元数据版本，校验值一致时仍可读取并轮换，禁止回退',()=>{
  const t=fixture();t.prepare();
  const a=snapshotScenario(t);
  const head=a.commit(blankHead,payload(1)).result.snapshot;
  const first=t.files.get(head.id).file;
  first.version='2';
  assert.deepEqual(a.list().result.snapshot,head);
  t.state.afterDownload=f=>{f.version='10';};
  assert.deepEqual(a.read(1),success({text:payload(1)}));
  t.state.afterDownload=f=>{f.version='9';};
  assert.deepEqual(a.read(1),failure('changed'));
  t.state.afterDownload=null;
  first.version='10';
  let current=head;
  for(let i=2;i<=9;i++)current=a.commit(current,payload(i)).result.snapshot;
  assert.equal(head.id,current.id);
  first.version='2';
  assert.deepEqual(a.list(),failure('changed'));
});

test('快照被改写、缺失、共享、移出或槽位身份异常时拒绝覆盖和回收',()=>{
  const t=fixture();t.prepare();
  const a=snapshotScenario(t);
  a.create(0);
  const legacy=a.list().result.items;
  let active=a.commit(blankHead,payload(1),legacy).result.snapshot;
  const first=active.id;
  for(let i=2;i<=8;i++)active=a.commit(active,payload(i)).result.snapshot;
  t.files.get(first).file.shared=true;
  assert.deepEqual(a.commit(active,payload(9)),failure('changed'));
  t.files.get(first).file.shared=false;
  const ref=t.files.get(active.id),original=structuredClone(ref.file);
  for (const patch of [{shared:true},{ownedByMe:false},{trashed:true},{parents:['another_folder']},
    {sha256Checksum:'a'.repeat(64)},{version:'0'},{appProperties:{bbKind:'record'}}]){
    ref.file={...original,...patch};
    assert.deepEqual(a.commit(active,payload(9)),failure('changed'));
    assert.deepEqual(a.list(),failure('changed'));
    assert.deepEqual(a.retire(8,legacy),failure('changed'));
    assert(!t.files.get(legacy[0].id).file.trashed);
  }
  ref.file=original;
  t.state.mode='bad';
  assert.deepEqual(a.retire(8,legacy),failure('changed'));
  assert(!t.files.get(legacy[0].id).file.trashed);
  t.files.delete(active.id);
  assert.deepEqual(a.read(8),failure('missing'));
  assert.deepEqual(a.commit(active,payload(9)),failure('missing'));
  assert.equal(t.calls.filter(x=>x==='update').length,0);
});

test('分批回收只处理完整证明覆盖的旧文件，部分中断可重试且不会误删后来新增的文件',()=>{
  const t=fixture();t.prepare();
  const a=snapshotScenario(t);
  for(let i=0;i<14;i++)a.create(i);
  const legacy=a.list().result.items;
  a.commit(blankHead,payload(1),legacy);
  const later=structuredClone(t.files.get(legacy[0].id));
  later.file.id=randomUUID();
  t.files.set(later.file.id,later);
  let moved=0;
  t.state.afterUpdate=(_,meta)=>{if(meta.trashed&&++moved===3)throw Error('中断');};
  assert.deepEqual(a.retire(1,legacy),failure('storage'));
  t.state.afterUpdate=null;
  assert.deepEqual(a.retire(1,legacy),success({retired:8}));
  const changed=t.files.get(legacy[8].id).file;
  changed.version='2';
  assert.deepEqual(a.retire(1,legacy),failure('changed'));
  changed.version='1';
  changed.shared=true;
  assert.deepEqual(a.retire(1,legacy),failure('changed'));
  changed.shared=false;
  assert.deepEqual(a.retire(1,legacy),success({retired:14}));
  assert.equal(t.calls.filter(x=>x==='update').length,14);
  assert.equal(later.file.trashed,false);
  assert.equal(t.files.get(t.props.pair).file.trashed,false);
  assert.equal(t.files.get(t.props.folder).file.trashed,false);
});

test('异常快照输入、超长正文、非法清单及缺少预期版本不访问网盘',()=>{
  const t=fixture();t.prepare();t.calls.length=0;
  const a=snapshotScenario(t);
  const extra=JSON.parse(payload(1));
  Object.assign(extra.files,JSON.parse(payload(2)).files);
  for(const text of ['','{}',JSON.stringify(extra),payload(1).replace('synthetic-1','synthetic-0'),
      payload('x'.repeat(4194304)),payload('中'.repeat(1400000))])
    assert.deepEqual(a.commit(blankHead,text),failure('invalid'));
  assert.deepEqual(a.read(0),failure('invalid'));
  assert.deepEqual(a.request({op:'commit',base:blankHead,text:payload(1)}),failure('invalid'));
  assert.deepEqual(a.request({op:'retire',revision:1}),failure('invalid'));
  assert.deepEqual(a.retire(1,[{name,id:'../../other'}]),failure('invalid'));
  assert.deepEqual(a.request({op:'list',compact:false}),failure('invalid'));
  assert.deepEqual(t.calls,[]);
});
