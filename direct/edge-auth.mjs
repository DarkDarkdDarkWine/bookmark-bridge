// 扩展不接收 Web 客户端密钥。授权材料随本机状态原子保存，不进入书签快照、备份或日志。
import {createAccess,scope,requestSignal} from './identity.mjs';

const denied='Google 授权不可用，请点击“重新授权”并选择原账号。';
const declined='未完成 Google 授权，请重新连接。';
const temporary='授权服务暂时无法连接，稍后会自动重试。';
const encode=new TextEncoder();
const url64=bytes=>btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
const nonce=()=>url64(crypto.getRandomValues(new Uint8Array(32)));
const valid=s=>typeof s==='string'&&/^[A-Za-z0-9._~+/=-]{1,4096}$/.test(s);
const retry=()=>Object.assign(Error(temporary),{retryAfter:60000});

export function createEdgeAccess({clientId,brokerOrigin,itemId},{
  identity=globalThis.chrome?.identity,fetcher=globalThis.fetch,now=Date.now
}={}) {
  const callback=brokerOrigin+'/oauth/callback';
  const destination='https://'+itemId+'.chromiumapp.org/done';
  if(new URL(brokerOrigin).origin!==brokerOrigin||!brokerOrigin.startsWith('https://')||
     !/^[a-p]{32}$/.test(itemId))throw Error('授权服务配置不完整。');
  const binding=encode.encode(JSON.stringify([brokerOrigin,itemId,clientId,scope]));
  async function seal(state,session) {
    const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const bytes=encode.encode(JSON.stringify(session));
    try {
      const data=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:binding},key,bytes);
      state.authorization={key,iv,data};
    } finally {bytes.fill(0);}
  }
  async function load(state,permit) {
    try {
      const {key,iv,data}=state.authorization;
      const bytes=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv,additionalData:binding},key,data));
      try {
        permit?.signal.throwIfAborted();
        const result=JSON.parse(new TextDecoder().decode(bytes));
        if(!valid(result.refresh))throw Error();
        return result;
      } finally {bytes.fill(0);}
    } catch {throw Error(denied);}
  }
  async function post(path,body,permit) {
    let response;
    await permit?.check();
    try {
      response=await fetcher(brokerOrigin+path,{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify(body),credentials:'omit',cache:'no-store',redirect:'error',
        referrerPolicy:'no-referrer',signal:requestSignal(permit,20000)});
    } catch {throw retry();}
    await permit?.check();
    if(response.status>=500||response.status===429)throw retry();
    const value=await response.json().catch(()=>null);
    const refresh=value?.refresh_token??body.refresh_token;
    if(!response.ok||value?.token_type!=='Bearer'||value.scope!==scope||!valid(value.access_token)||
      !valid(refresh)||!Number.isSafeInteger(value.expires_in)||value.expires_in<1)
      throw Error(path==='/exchange'?declined:denied);
    return {access:value.access_token,refresh,until:now()+Math.min(3600,value.expires_in)*1000};
  }
  async function consent(permit) {
    const state=nonce(),verifier=nonce();
    const challenge=url64(new Uint8Array(await crypto.subtle.digest('SHA-256',encode.encode(verifier))));
    const url=new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.search=new URLSearchParams({client_id:clientId,redirect_uri:callback,response_type:'code',scope,
      state,code_challenge:challenge,code_challenge_method:'S256',access_type:'offline',prompt:'select_account consent'});
    let code;
    await permit?.check();
    try {
      const back=new URL(await identity.launchWebAuthFlow({url:url.href,interactive:true}));
      const params=back.searchParams;
      code=params.get('code');
      if(back.origin+back.pathname!==destination||back.hash||back.username||back.password||
        params.size!==2||params.get('state')!==state||!valid(code))throw Error();
    } catch {throw Error(declined);}
    return post('/exchange',{code,code_verifier:verifier},permit);
  }
  async function provider(interactive,state,permit) {
    if(!identity?.getRedirectURL||identity.getRedirectURL('done')!==destination)
      throw Error('当前扩展 ID 与授权服务不匹配。');
    let session;
    if(interactive)session=await consent(permit);
    else {
      session=await load(state,permit);
      if(!valid(session.access)||session.until<=now()+90000) {
        try {session=await post('/refresh',{refresh_token:session.refresh},permit);}
        catch(e){if(e.message===denied)delete state.authorization;throw e;}
        await seal(state,session);
      }
    }
    return {token:session.access,grantedScopes:[scope],
      // 首次连接及重新授权只在账号、库和用户确认都匹配后写入。
      remember:target=>seal(target,session),
      async forget(){
        session={refresh:session.refresh,until:0};
        if(state)await seal(state,session);
      }};
  }
  return createAccess({provider,fetcher});
}
