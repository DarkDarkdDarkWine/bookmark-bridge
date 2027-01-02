import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createEdgeAccess} from '../direct/edge-auth.mjs';
import {scope} from '../direct/identity.mjs';
import {buildStore,extensionId} from '../build-store.mjs';

const config={clientId:'123456789012-synthetic.apps.googleusercontent.com',brokerOrigin:'https://auth.example.org',itemId:'a'.repeat(32)};
const dest='https://'+config.itemId+'.chromiumapp.org/done';
function setup() {
  const calls=[];
  const mock={
    calls,time:0,allow:true,
    redirect:state=>dest+'?code=4%2Fexample&state='+state,
    grant:()=>({access_token:'access-synthetic',refresh_token:'refresh-synthetic',token_type:'Bearer',expires_in:3600,scope})
  };
  mock.access=createEdgeAccess(config,{
    now:()=>mock.time,
    identity:{
      getRedirectURL:()=>dest,
      async launchWebAuthFlow({url,interactive}){
        assert.equal(interactive,true);
        const {searchParams:p}=new URL(url);
        assert.equal(p.get('scope'),scope);
        return mock.redirect(p.get('state'));
      }
    },
    fetcher:async(url,init)=>{
      const {pathname,origin}=new URL(url);
      assert.equal(init.credentials,'omit');
      assert.equal(init.redirect,'error');
      calls.push(pathname);
      if(mock.hold)return mock.hold(init.signal);
      if(origin==='https://www.googleapis.com')return mock.allow?Response.json({user:{permissionId:'synthetic'}}):new Response(null,{status:401});
      assert.equal(origin,config.brokerOrigin);
      assert(!new Headers(init.headers).has('authorization'));
      const body=JSON.parse(init.body);
      if(pathname==='/refresh')assert.equal(body.refresh_token,'refresh-synthetic');
      else assert.equal(body.code,'4/example');
      const reply=mock.grant();
      return reply instanceof Response?reply:Response.json(reply);
    }
  });
  return mock;
}

test('Edge 登录取消、回调不匹配及重复字段均不触发兑换',async()=>{
  for(const redirect of [()=>undefined,s=>dest+'?state='+s+'&error=access_denied',
    s=>dest+'?state='+s+'x&code=abc',s=>dest+'?state='+s+'&code=a&code=b',
    s=>dest+'?state='+s+'&code=a#other',s=>'https://example.org/done?state='+s+'&code=a']){
    const mock=setup();
    mock.redirect=redirect;
    await assert.rejects(mock.access.authorize(true),/未完成/);
    assert.deepEqual(mock.calls,[]);
  }
});
test('首次同意前不留凭据，确认后跨重启复用加密授权，过期与 401 后续期',async()=>{
  const mock=setup();
  let state={};
  const login=await mock.access.authorize(true);
  assert.deepEqual(state,{});
  await login.remember(state);
  assert.equal(state.authorization.key.extractable,false);
  assert.deepEqual(Object.keys(state.authorization).sort(),['data','iv','key']);
  state=structuredClone(state);
  const cached=await mock.access.authorize(false,state);
  assert.deepEqual(mock.calls,['/exchange']);
  mock.allow=false;
  await assert.rejects(cached.account(),/重新授权/);
  mock.allow=true;
  const fresh=await mock.access.authorize(false,state);
  assert.equal((await fresh.account()).id,'synthetic');
  mock.time+=3600000;
  await mock.access.authorize(false,state);
  assert.deepEqual(mock.calls,['/exchange','/drive/v3/about','/refresh','/drive/v3/about','/refresh']);
});
test('授权服务暂不可用时保留本机凭据，明确撤销时停止使用旧凭据',async()=>{
  const mock=setup(),state={};
  await (await mock.access.authorize(true)).remember(state);
  mock.time+=3600000;
  mock.grant=()=>new Response(null,{status:503});
  await assert.rejects(mock.access.authorize(false,state),e=>e.retryAfter===60000);
  assert(state.authorization);
  mock.grant=()=>Response.json({error:'invalid_grant'},{status:400});
  await assert.rejects(mock.access.authorize(false,state),/重新授权/);
  assert(!state.authorization);
  await assert.rejects(mock.access.authorize(false,state),/重新授权/);
  assert.deepEqual(mock.calls,['/exchange','/refresh','/refresh']);
});
test('Edge 首次授权需要应用目录权限和离线凭据',async()=>{
  for(const delta of [{scope:'other'},{refresh_token:undefined},{expires_in:0},{token_type:'other'}]){
    const mock=setup(),grant=mock.grant;
    mock.grant=()=>({...grant(),...delta});
    await assert.rejects(mock.access.authorize(true),/未完成/);
  }
});
test('Edge 撤回时中止兑换和续期请求，迟到的登录结果不能发起兑换',async()=>{
  for(const interactive of [true,false]) {
    const mock=setup(),state={},controller=new AbortController(),started=Promise.withResolvers();
    const permit={signal:controller.signal,check(){controller.signal.throwIfAborted();}};
    if(!interactive){
      await (await mock.access.authorize(true)).remember(state);
      mock.time=3600000;
    }
    mock.hold=signal=>{
      started.resolve(signal);
      return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
    };
    const waiting=mock.access.authorize(interactive,state,permit);
    const signal=await started.promise;
    controller.abort();
    assert.equal(signal.aborted,true);
    await assert.rejects(waiting);
    assert.equal(mock.calls.at(-1),interactive?'/exchange':'/refresh');
  }
  const mock=setup(),controller=new AbortController();
  const permit={signal:controller.signal,check(){controller.signal.throwIfAborted();}};
  const redirect=mock.redirect;
  mock.redirect=state=>{controller.abort();return redirect(state);};
  await assert.rejects(mock.access.authorize(true,{},permit));
  assert.deepEqual(mock.calls,[]);
});
test('Edge 测试与商店包只给授权服务和 Drive 联网权限，草稿包与凭据分离',async t=>{
  const root=await mkdtemp(join(tmpdir(),'bridge-verify-build-'));
  t.after(()=>rm(root,{force:true,recursive:true}));
  const publicKey=generateKeyPairSync('rsa',{modulusLength:2048,publicKeyEncoding:{type:'spki',format:'der'}}).publicKey.toString('base64');
  const itemId=extensionId(publicKey);
  for(const release of [false,true]){
    const dir=join(root,release?'release':'test');
    const manifest=await buildStore(dir,{browser:'edge',...config,itemId,release,publicKey:release?'':publicKey});
    assert.equal(manifest.default_locale,'zh_CN');
    assert.equal(manifest.description,'__MSG_extensionDescription__');
    const messages=JSON.parse(await readFile(join(dir,'_locales','zh_CN','messages.json'),'utf8'));
    assert.match(messages.extensionDescription.message,/Google Drive/);
    assert.equal(manifest.key,release?undefined:publicKey);
    assert.equal(manifest.oauth2,undefined);
    assert.deepEqual(manifest.host_permissions,['https://www.googleapis.com/*',config.brokerOrigin+'/*']);
    assert.match(manifest.content_security_policy.extension_pages,/connect-src https:\/\/www\.googleapis\.com https:\/\/auth\.example\.org/);
    for(const file of ['privacy.html','index.html']){
      const html=await readFile(join(dir,file),'utf8');
      assert.match(html,/auth\.example\.org/);
      assert.match(html,/解密书签/);
      assert.match(html,/Cloudflare Workers/);
      assert.doesNotMatch(html,/Chrome|client_secret|脚本配对/i);
    }
  }
  for(const brokerOrigin of ['http://example.org','https://example.org/','https://user@example.org','https://example.org/*']){
    await assert.rejects(buildStore(join(root,'bad'),{browser:'edge',...config,itemId,publicKey,brokerOrigin}),/HTTPS/);
  }
  const draft=await buildStore(join(root,'draft'),{browser:'edge',draft:true});
  assert.equal(draft.version,'0.99.1');
  assert.deepEqual(draft.permissions,[]);
  await assert.rejects(buildStore(join(root,'draft'),{draft:true,release:true}),/草稿/);
});
