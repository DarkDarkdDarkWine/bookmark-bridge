// 仅供 ci-native-direct 使用。真实扩展逻辑与 Worker 之间走 Playwright 的离线拦截，
// 外部授权界面和 Google 令牌端点由本进程模拟。所有值都来自这一次临时构建。
import assert from 'node:assert/strict';
import {createHash, generateKeyPairSync} from 'node:crypto';
import {readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {buildStore, extensionId} from '../build-store.mjs';
import {createService} from '../oauth-service/worker.mjs';

const scope = 'https://www.googleapis.com/auth/drive.appdata';
const brokerOrigin = 'https://login.example.org';
const callback = brokerOrigin + '/oauth/callback';
const clientId = '123456789012-synthetic.apps.googleusercontent.com';

export async function buildRelay(out, errors) {
  const keys = generateKeyPairSync('rsa', {modulusLength:2048, publicKeyEncoding:{type:'spki',format:'der'}});
  const publicKey = keys.publicKey.toString('base64');
  const itemId = extensionId(publicKey);
  const origin = 'chrome-extension://' + itemId;
  await buildStore(out, {browser:'edge', clientId, brokerOrigin, itemId, publicKey});
  const file = join(out, 'edge-auth.mjs');
  const source = await readFile(file, 'utf8');
  assert.match(source, /identity\.launchWebAuthFlow\(/);
  // 只替换临时扩展的登录窗口，保留本机 getRedirectURL、令牌管理与实际请求构造。
  await writeFile(file, source.replace('identity.launchWebAuthFlow(', 'globalThis.__ciExternalLogin('));
  const env = {WEB_CLIENT_ID:clientId, WEB_CLIENT_SECRET:'synthetic-only-do-not-deploy',
    ORIGIN:brokerOrigin, EXTENSION_ID:itemId};
  const code = '4/synthetic.code+1=';
  const states = new Set();
  let challenge, exchanges = 0, refreshes = 0, firstUse = 0, renewedUse = 0;
  const service = createService(async (url, options) => {
    try {
      assert.equal(url, 'https://oauth2.googleapis.com/token');
      assert.equal(options.method, 'POST');
      const params = new URLSearchParams(options.body);
      assert.equal(params.get('client_id'), clientId);
      assert.equal(params.get('client_secret'), env.WEB_CLIENT_SECRET);
      if (params.get('grant_type') === 'authorization_code') {
        assert.equal(params.get('redirect_uri'), callback);
        assert.equal(params.get('code'), code);
        assert.equal(createHash('sha256').update(params.get('code_verifier')).digest('base64url'), challenge);
        exchanges++;
        // 第一次令牌进入提前续期时间窗，完成连接后应只刷新一次。
        return Response.json({access_token:'edge-initial', token_type:'Bearer', scope,
          expires_in:60, refresh_token:'1//synthetic-refresh'});
      }
      assert.equal(params.get('grant_type'), 'refresh_token');
      assert.equal(params.get('refresh_token'), '1//synthetic-refresh');
      refreshes++;
      return Response.json({access_token:'edge-renewed', token_type:'Bearer', scope, expires_in:3600});
    } catch (error) {
      errors.push(error.message);
      throw error;
    }
  });

  async function login({page}, {interactive, url}) {
    try {
      assert.equal(page.url(), origin + '/index.html');
      assert.equal(interactive, true);
      const consent = new URL(url), params = consent.searchParams;
      assert.equal(consent.origin + consent.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
      assert.equal(params.get('client_id'), clientId);
      assert.equal(params.get('response_type'), 'code');
      assert.equal(params.get('scope'), scope);
      assert.equal(params.get('access_type'), 'offline');
      assert.equal(params.get('redirect_uri'), callback);
      assert.equal(params.get('code_challenge_method'), 'S256');
      challenge = params.get('code_challenge');
      assert.match(challenge, /^[\w-]{43}$/);
      const state = params.get('state');
      assert.ok(!states.has(state));
      states.add(state);
      // 第一次拒绝，第二次同意。回调交给真实 Worker 处理，只接收白名单字段。
      const result = states.size === 1 ? {error:'access_denied'} : {code};
      const query = new URLSearchParams({state, ...result, scope, authuser:'0'});
      const response = await service.fetch(new Request(callback + '?' + query), env);
      assert.equal(response.status, 302);
      const back = new URL(response.headers.get('location'));
      assert.equal(back.origin + back.pathname, 'https://' + itemId + '.chromiumapp.org/done');
      assert.deepEqual(Object.fromEntries(back.searchParams), {state, ...result});
      return back.href;
    } catch (error) {
      errors.push(error.message);
      throw error;
    }
  }

  async function broker(request) {
    const method = request.method(), headers = await request.allHeaders();
    assert.equal(headers.origin, origin);
    const body = request.postData() ?? undefined;
    const response = await service.fetch(new Request(request.url(), {method, headers, body}), env);
    assert.equal(response.status, method === 'OPTIONS' ? 204 : 200);
    assert.equal(response.headers.get('access-control-allow-origin'), origin);
    return response;
  }

  function verifyDrive(authorization) {
    if (authorization === 'Bearer edge-initial') {
      assert.equal(refreshes, 0);
      firstUse++;
    } else {
      assert.equal(authorization, 'Bearer edge-renewed');
      assert.equal(refreshes, 1);
      renewedUse++;
    }
  }
  function verify() {
    assert.equal(states.size, 2);
    assert.equal(exchanges, 1);
    assert.equal(refreshes, 1);
    assert.ok(firstUse && renewedUse);
    console.log('Edge 授权路径通过拒绝与重试、Worker 回调、PKCE 兑换、静默续期和令牌复用检查。');
  }
  return {out, login, brokerOrigin, broker, verifyDrive, verify};
}
