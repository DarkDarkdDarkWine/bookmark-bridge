import test from 'node:test';
import assert from 'node:assert/strict';
import worker, {createService} from '../oauth-service/worker.mjs';

// 所有转发均由本机函数接收。默认入口只测拒绝请求，不传真实账号或凭据。
const id = 'abcdefghijklmnop'.repeat(2);
const origin = 'https://oauth.example.org';
const extension = 'chrome-extension://' + id;
const redirect = 'https://' + id + '.chromiumapp.org/done';
const env = Object.freeze({WEB_CLIENT_ID:'123456789012-test.apps.googleusercontent.com',
  WEB_CLIENT_SECRET:'synthetic-only-do-not-deploy', ORIGIN:origin, EXTENSION_ID:id});
const state = 'x'.repeat(43);
const scope = 'https://www.googleapis.com/auth/drive.appdata';
const code = '4/Example.Code+1=';
const verifier = 'a_-~.'.repeat(12);
const request = {code, code_verifier:verifier};
const renew = {refresh_token:'1//offline-fixture'};
const access = {access_token:'ya29.synthetic-token', token_type:'Bearer', expires_in:3599, scope};
const headers = {Origin:extension, 'Content-Type':'application/json'};
const post = (body, path = '/exchange', init = {}) => new Request(origin + path,
  {method:'POST', headers, body:typeof body === 'string' ? body : JSON.stringify(body), ...init});
const callback = (query, config = env) => worker.fetch(new Request(origin + '/oauth/callback?' + query), config);
function noStore(res) {
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
  assert.equal(res.headers.get('Referrer-Policy'), 'no-referrer');
  assert.equal(res.headers.get('Set-Cookie'), null);
}
async function rejected(response, status, error) {
  const res = await response;
  noStore(res);
  assert.equal(res.status, status);
  assert.equal(res.headers.get('Location'), null);
  assert.deepEqual(await res.json(), {error});
}
function fixture(respond = () => Response.json(access)) {
  const calls = [];
  const service = createService(async (url, init) => {
    calls.push({url, ...init});
    return respond();
  });
  return {calls, run:(req, config = env) => service.fetch(req, config)};
}

test('Google 回调固定目标，回传一次性 code 和 state，舍弃额外字段', async () => {
  const q = new URLSearchParams({state, code, scope, iss:'https://accounts.google.com', authuser:'0', prompt:'consent',
    next:'https://example.org/', email:'ignored@example.org', access_token:'ignored'});
  for (const config of [env, {...env, EXTENSION_ID:undefined, EXTENSION_REDIRECT:redirect}]) {
    const res = await callback(q, config);
    noStore(res);
    assert.equal(res.status, 302);
    const location = new URL(res.headers.get('location'));
    assert.deepEqual(Object.fromEntries(location.searchParams), {state, code});
    location.search = '';
    assert.equal(location.href, redirect);
    assert.equal(await res.text(), '');
  }
});

test('授权取消与错误只转发有限错误类别，缺少或重复状态不跳转', async () => {
  for (const error of ['access_denied', 'invalid_client']) {
    const res = await callback(new URLSearchParams({state, error, error_description:'private fixture'}));
    assert.equal(res.headers.get('Location'), redirect + '?state=' + state +
      '&error=' + (error === 'access_denied' ? error : 'server_error'));
  }
  for (const q of ['code=x', 'state=x&code=y', 'state='+state, 'state='+state+'&code=x&error=access_denied',
    'state='+state+'&code=x&code=y', 'state='+state+'&state='+state+'&code=x',
    'state='+state+'&code=x&iss=https://other.example.org',
    'state='+state+'&error=bad%0Avalue', 'state='+state+'&code=%00', 'state='+state+'&code='+'x'.repeat(9000)]) {
    await rejected(callback(q), 400, 'invalid_request');
  }
});

test('环境缺失、回调与 ID 不符、非 HTTPS 地址均在请求 Google 前拒绝', async () => {
  const {run, calls} = fixture();
  for (const cfg of [{WEB_CLIENT_ID:'test'}, {WEB_CLIENT_SECRET:''}, {ORIGIN:origin+'/'},
    {ORIGIN:'http://example.org'}, {EXTENSION_ID:'abc'}, {EXTENSION_ID:undefined},
    {EXTENSION_REDIRECT:redirect+'?next=x'}, {EXTENSION_REDIRECT:redirect.replace(id, 'b'.repeat(32))},
    {EXTENSION_REDIRECT:redirect.replace('org/', 'org.example.org/')}]) {
    await rejected(run(post(request), {...env, ...cfg}), 503, 'server_error');
  }
  assert.equal(calls.length, 0);
});

test('只接受预先配置的扩展来源、服务域名和 POST JSON 预检', async () => {
  const {run, calls} = fixture();
  const options = extra => new Request(origin + '/refresh', {method:'OPTIONS', headers:{Origin:extension,
    'Access-Control-Request-Method':'POST', 'Access-Control-Request-Headers':'content-type', ...extra}});
  const res = await run(options());
  noStore(res);
  assert.equal(res.status, 204);
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), extension);
  assert.equal(res.headers.get('Access-Control-Allow-Methods'), 'POST');
  assert.equal(res.headers.get('Access-Control-Allow-Headers'), 'Content-Type');
  assert.equal(res.headers.get('Access-Control-Allow-Credentials'), null);
  await rejected(run(options({'Access-Control-Request-Headers':'authorization'})), 403, 'forbidden');
  await rejected(run(options({'Access-Control-Request-Method':'GET'})), 403, 'forbidden');
  for (const value of ['null', 'https://example.org', extension+'x', 'chrome-extension://'+'a'.repeat(32)]) {
    await rejected(run(post(request, '/exchange', {headers:{...headers, Origin:value}})), 403, 'forbidden');
  }
  await rejected(run(post(request, '/exchange', {headers:{}})), 403, 'forbidden');
  await rejected(run(new Request('https://wrong.example.org/oauth/callback')), 403, 'forbidden');
  await rejected(run(new Request(origin+'/exchange', {headers})), 405, 'invalid_request');
  await rejected(run(post(request, '/oauth/callback')), 405, 'invalid_request');
  await rejected(run(post(request, '/unknown')), 404, 'invalid_request');
  assert.equal(calls.length, 0);
});

test('令牌接口拒绝不完整或额外字段、重复键、错误 PKCE 及超限请求', async () => {
  const {run, calls} = fixture();
  for (const body of [null, [], {}, 'bad JSON', {code}, renew, {...request, redirect_uri:redirect},
    {...request, client_id:'external'}, {...request, code:42}, {...request, code:'bad\ncode'},
    {...request, code_verifier:'x'.repeat(42)}, {...request, code_verifier:'x'.repeat(129)},
    {...request, code_verifier:'/'.repeat(43)}, {...request, code:'x'.repeat(8300)},
    '{"code":"a","code":"b","code_verifier":"'+verifier+'"}']) {
    await rejected(run(post(body)), 400, 'invalid_request');
  }
  for (const body of [request, {...renew,scope}, {...renew, client_secret:'x'}, {refresh_token:''}]) {
    await rejected(run(post(body, '/refresh')), 400, 'invalid_request');
  }
  for (const extra of [{Cookie:'test=1'}, {Authorization:'unknown'}, {'Content-Length':'9999'}]) {
    await rejected(run(post(request, '/exchange', {headers:{...headers, ...extra}})), 400, 'invalid_request');
  }
  await rejected(run(post(request, '/exchange?next=x')), 400, 'invalid_request');
  await rejected(run(post(request, '/exchange', {headers:{...headers,'Content-Type':'text/plain'}})), 415, 'invalid_request');
  assert.equal(calls.length, 0);
});

test('兑换和刷新只向 Google 发送固定授权参数，响应剔除额外字段和响应头', async () => {
  for (const [path, data, expected, grant] of [
    ['/exchange', request, {...access, ...renew}, {grant_type:'authorization_code',
      redirect_uri:origin+'/oauth/callback', ...request}],
    ['/refresh', renew, access, {grant_type:'refresh_token', ...renew}],
    ['/refresh', renew, {...access, refresh_token:'1//rotated'}, {grant_type:'refresh_token', ...renew}]
  ]) {
    const {run, calls} = fixture(() => Response.json({...expected, id_token:'ignored', other:'ignored'},
      {headers:{'Set-Cookie':'ignored'}}));
    const res = await run(post(data, path));
    noStore(res);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), extension);
    assert.deepEqual(await res.json(), expected);
    assert.equal(calls.length, 1);
    const [upstream] = calls;
    assert.equal(upstream.url, 'https://oauth2.googleapis.com/token');
    assert.equal(upstream.method, 'POST');
    assert.equal(upstream.cache, 'no-store');
    assert.equal(upstream.redirect, 'manual');
    assert.equal(upstream.headers['Content-Type'], 'application/x-www-form-urlencoded');
    assert.deepEqual(Object.fromEntries(new URLSearchParams(upstream.body)),
      {client_id:env.WEB_CLIENT_ID, client_secret:env.WEB_CLIENT_SECRET, ...grant});
  }
});

test('拒绝超出授权范围或不完整的令牌，不转发 Google 的错误详情、重定向或网络异常', async () => {
  for (const value of [null, undefined, scope+' openid', 'https://www.googleapis.com/auth/drive']) {
    const {run} = fixture(() => Response.json({...access, scope:value}));
    await rejected(run(post(renew, '/refresh')), 400, 'invalid_scope');
  }
  for (const invalid of [{access_token:''}, {token_type:'Basic'}, {refresh_token:null}, {error:'bad'},
    {expires_in:0}, {expires_in:'3600'}, {expires_in:9999999}]) {
    const {run} = fixture(() => Response.json({...access, ...invalid}));
    await rejected(run(post(request)), 502, 'server_error');
  }
  for (const [respond, status, error] of [
    [() => Response.json({error:'invalid_grant', error_description:code}, {status:400}), 400, 'invalid_grant'],
    [() => Response.json({error:'invalid_client', error_description:code}, {status:401}), 502, 'server_error'],
    [() => Response.redirect('https://example.org/', 307), 502, 'server_error'],
    [() => new Response('not json'), 502, 'server_error'],
    [() => Response.json({...access, extra:'x'.repeat(17000)}), 503, 'temporarily_unavailable'],
    [() => new Response(code, {status:429}), 503, 'temporarily_unavailable'],
    [() => new Response(code, {status:500}), 503, 'temporarily_unavailable'],
    [() => { throw Error(code); }, 503, 'temporarily_unavailable']
  ]) {
    const {run, calls} = fixture(respond);
    await rejected(run(post(request)), status, error);
    assert.equal(calls.length, 1);
  }
});
