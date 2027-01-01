// 无状态授权中转。仅 Google 的 Web 客户端需要服务端密钥。
const endpoint = 'https://oauth2.googleapis.com/token';
const scope = 'https://www.googleapis.com/auth/drive.appdata';
const callback = '/oauth/callback';
const defaults = {
  'Cache-Control':'no-store',
  'Referrer-Policy':'no-referrer',
  'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
  'X-Content-Type-Options':'nosniff',
  'Vary':'Origin'
};
const opaque = s => typeof s === 'string' && /^[A-Za-z0-9._~+/=-]{1,4096}$/.test(s);
const json = (data, status, headers) => Response.json(data, {status, headers:{...defaults, ...headers}});
const fail = (error, status, headers) => json({error}, status, headers);

function config({WEB_CLIENT_ID:client, WEB_CLIENT_SECRET:secret, ORIGIN:origin,
  EXTENSION_ID:id, EXTENSION_REDIRECT:redirect}) {
  const host = new URL(origin);
  if (origin !== host.origin || host.protocol !== 'https:' || host.port ||
      typeof client !== 'string' || !/^\d{6,32}(?:-[a-z0-9]+)?\.apps\.googleusercontent\.com$/.test(client) ||
      !opaque(secret) || secret.length < 12) throw Error();
  const match = /^https:\/\/([a-p]{32})\.chromiumapp\.org\/done$/.exec(redirect ?? `https://${id}.chromiumapp.org/done`);
  if (!match || (id !== undefined && id !== match[1])) throw Error();
  return {client, secret, origin, redirect:match[0], extension:'chrome-extension://' + match[1]};
}

function forward(url, redirect) {
  const params = url.searchParams;
  const states = params.getAll('state'), codes = params.getAll('code'), errors = params.getAll('error');
  const issuers = params.getAll('iss');
  if (issuers.length > 1 || (issuers.length && issuers[0] !== 'https://accounts.google.com') ||
      states.length !== 1 || !/^[\w-]{43,128}$/.test(states[0]) ||
      codes.length + errors.length !== 1 || (codes.length && !opaque(codes[0])) ||
      (errors.length && !/^[a-z_]{1,80}$/.test(errors[0]))) return fail('invalid_request', 400);
  // 只重建明确允许的字段。Google 可能附带 scope、authuser、prompt 等信息。
  const target = new URL(redirect);
  target.searchParams.set('state', states[0]);
  if (codes.length) target.searchParams.set('code', codes[0]);
  else target.searchParams.set('error', errors[0] === 'access_denied' ? 'access_denied' : 'server_error');
  return new Response(null, {status:302, headers:{...defaults, Location:target.href}});
}

// 同时限制声明长度和实际流量，避免分块传输绕过大小检查。
async function read(message, limit) {
  if (Number(message.headers.get('Content-Length')) > limit) throw Error();
  const reader = message.body.getReader();
  const decoder = new TextDecoder('utf-8', {fatal:true});
  let text = '';
  for (;;) {
    const {value, done} = await reader.read();
    if (done) return text + decoder.decode();
    limit -= value.byteLength;
    if (limit < 0) {
      await reader.cancel();
      throw Error();
    }
    text += decoder.decode(value, {stream:true});
  }
}

async function parameters(request, exchange, cfg) {
  const body = await read(request, 8192);
  const input = JSON.parse(body);
  // 仅接受扩展 JSON.stringify 输出的扁平 ASCII 字段，拒绝重复键和转义键。
  const fields = exchange ? ['code','code_verifier'] : ['refresh_token'];
  if (!input || body.includes('\\') || body.split(':').length !== fields.length + 1 ||
      Object.keys(input).length !== fields.length || fields.some(key => !Object.hasOwn(input, key) || !opaque(input[key]))) throw Error();
  if (exchange && !/^[\w.~-]{43,128}$/.test(input.code_verifier)) throw Error();
  return new URLSearchParams({
    client_id:cfg.client, client_secret:cfg.secret,
    ...(exchange ? {grant_type:'authorization_code', code:input.code,
      code_verifier:input.code_verifier, redirect_uri:cfg.origin + callback}
      : {grant_type:'refresh_token', refresh_token:input.refresh_token})
  });
}

async function tokens(body, headers, send) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await send(endpoint, {
      method:'POST', redirect:'manual', cache:'no-store', signal:controller.signal,
      headers:{'Content-Type':'application/x-www-form-urlencoded', Accept:'application/json'},
      body:body.toString()
    });
    if (res.status === 429 || res.status >= 500) return fail('temporarily_unavailable', 503, headers);
    if (res.redirected || !/^application\/json(?:\s*;|$)/i.test(res.headers.get('Content-Type'))) {
      return fail('server_error', 502, headers);
    }
    const data = JSON.parse(await read(res, 16384));
    if (res.status === 400 && data?.error === 'invalid_grant') return fail('invalid_grant', 400, headers);
    if (res.status !== 200 || !data || 'error' in data || !opaque(data.access_token) ||
        data.token_type !== 'Bearer' || !Number.isInteger(data.expires_in) ||
        data.expires_in < 1 || data.expires_in > 86400 ||
        ('refresh_token' in data && !opaque(data.refresh_token))) return fail('server_error', 502, headers);
    if (data.scope !== scope) return fail('invalid_scope', 400, headers);
    const {access_token, expires_in, refresh_token, token_type} = data;
    return json({access_token, expires_in, refresh_token, scope, token_type}, 200, headers);
  } catch {
    return fail('temporarily_unavailable', 503, headers);
  } finally {
    clearTimeout(timeout);
  }
}

// send 仅用于离线测试。生产入口始终使用运行时 fetch，目标不能由请求指定。
export function createService(send = (url, init) => fetch(url, init)) {
  return {async fetch(request, env) {
    let cfg;
    try { cfg = config(env); }
    catch { return fail('server_error', 503); }
    if (request.url.length > 8192) return fail('invalid_request', 400);
    const url = new URL(request.url);
    if (url.origin !== cfg.origin || url.username || url.password || url.hash) return fail('forbidden', 403);
    if (url.pathname === callback) {
      if (request.method !== 'GET') return fail('invalid_request', 405);
      return forward(url, cfg.redirect);
    }
    if (!['/exchange','/refresh'].includes(url.pathname)) return fail('invalid_request', 404);
    if (request.headers.get('Origin') !== cfg.extension) return fail('forbidden', 403);
    const headers = {'Access-Control-Allow-Origin':cfg.extension};
    if (url.search || request.headers.has('Authorization') || request.headers.has('Cookie')) {
      return fail('invalid_request', 400, headers);
    }
    if (request.method === 'OPTIONS') {
      if (request.headers.get('Access-Control-Request-Method') !== 'POST' ||
          request.headers.get('Access-Control-Request-Headers')?.toLowerCase() !== 'content-type') {
        return fail('forbidden', 403);
      }
      return new Response(null, {status:204, headers:{...defaults, ...headers,
        'Access-Control-Allow-Methods':'POST', 'Access-Control-Allow-Headers':'Content-Type'}});
    }
    if (request.method !== 'POST') return fail('invalid_request', 405, headers);
    if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get('Content-Type'))) {
      return fail('invalid_request', 415, headers);
    }
    let body;
    try { body = await parameters(request, url.pathname === '/exchange', cfg); }
    catch { return fail('invalid_request', 400, headers); }
    return tokens(body, headers, send);
  }};
}

export default createService();
