// 一轮读写固定使用同一份授权。失效后整轮结束，下一轮重新核验账号和库。
export const scope='https://www.googleapis.com/auth/drive.appdata';
const reconnect='Google Drive 授权不可用，请点击“重新授权”，选择原账号。';
const origin='https://www.googleapis.com';
export function requestSignal(permit,timeout) {
  const limit=AbortSignal.timeout(timeout);
  return permit?AbortSignal.any([permit.signal,limit]):limit;
}

export function createAccess({identity=globalThis.chrome?.identity,fetcher=globalThis.fetch,provider}={}) {
  async function authorize(interactive=false,state,permit) {
    await permit?.check();
    let grant;
    if(provider)grant=await provider(interactive,state,permit);
    else {
      if(!identity?.getAuthToken)throw Error('当前环境不支持此登录方式。请使用已配置授权的版本。');
      try {grant=await identity.getAuthToken({interactive,enableGranularPermissions:true});}
      catch {throw Error(interactive?'没有完成 Google 授权，请确认已登录浏览器并允许应用数据访问。':reconnect);}
    }
    await permit?.check();
    const {token,grantedScopes}=grant||{};
    if(!token||grantedScopes&&!grantedScopes.includes(scope))throw Error(reconnect);
    let expired=false;
    async function forget() {
      await permit?.check();
      expired=true;
      if(provider)await grant.forget();
      else await identity.removeCachedAuthToken({token});
    }
    async function request(input,options={}) {
      if(expired)throw Error(reconnect);
      const url=new URL(input);
      if(url.origin!==origin||url.username||url.password||!/^\/(?:upload\/)?drive\/v3\/(?:files(?:\/|$)|about$)/.test(url.pathname))
        throw Error('拒绝向非 Drive 地址发送授权。');
      const headers=new Headers(options.headers);
      headers.set('Authorization','Bearer '+token);
      let response;
      await permit?.check();
      try {
        response=await fetcher(url.href,{...options,headers,credentials:'omit',redirect:'error',
          referrerPolicy:'no-referrer',cache:'no-store',signal:requestSignal(permit,30000)});
      }catch {throw Error('无法连接 Google Drive，请检查网络后重试。');}
      await permit?.check();
      if(response.status===401) {
        await forget().catch(()=>{});
        throw Error(reconnect);
      }
      let limited=response.status===429;
      if(response.status===403) {
        const result=await response.clone().json().catch(()=>null);
        limited=result?.error?.errors?.some?.(e=>['userRateLimitExceeded','rateLimitExceeded'].includes(e.reason))===true;
      }
      if(limited||response.status>=500) {
        const after=response.headers.get('retry-after');
        const wait=after&&/^\d+$/.test(after)?Number(after)*1000:Date.parse(after)-Date.now();
        const message=limited?'Google Drive 请求受限。':'Google Drive 暂时不可用。';
        throw Object.assign(Error(message+'请稍后重试。'),{retryAfter:Number.isFinite(wait)?Math.max(0,wait):0});
      }
      return response;
    }
    async function account() {
      const fields=interactive?'user(permissionId,emailAddress)':'user(permissionId)';
      const result=await request(origin+'/drive/v3/about?fields='+fields);
      const user=result.ok&&(await result.json().catch(()=>null))?.user;
      if(!user?.permissionId||(interactive&&!user.emailAddress))throw Error('未能核对 Google Drive 账号，请检查授权和 Drive API 配置。');
      return {id:user.permissionId,email:user.emailAddress};
    }
    return {request,account,forget,remember:grant.remember};
  }
  return {authorize,clear:provider?undefined:()=>identity?.clearAllCachedAuthTokens?.()};
}
