// 一轮读写固定使用同一份授权。失效后整轮结束，下一轮重新核验账号和库。
export const scope='https://www.googleapis.com/auth/drive.appdata';
const reconnect='Google Drive 授权不可用，请点击“重新授权”，选择原账号。';
const origin='https://www.googleapis.com';

export function createAccess({identity=globalThis.chrome?.identity,fetcher=globalThis.fetch}={}) {
  async function authorize(interactive=false) {
    if(!identity?.getAuthToken)throw Error('当前环境不支持此登录方式。请使用已配置授权的版本。');
    let grant;
    try {grant=await identity.getAuthToken({interactive,enableGranularPermissions:true});}
    catch {throw Error(interactive?'没有完成 Google 授权，请确认已登录浏览器并允许应用数据访问。':reconnect);}
    const {token,grantedScopes}=grant||{};
    if(!token||grantedScopes&&!grantedScopes.includes(scope))throw Error(reconnect);
    let expired=false;
    async function forget() {
      expired=true;
      await identity.removeCachedAuthToken({token});
    }
    async function request(input,options={}) {
      if(expired)throw Error(reconnect);
      const url=new URL(input);
      if(url.origin!==origin||url.username||url.password||!/^\/(?:upload\/)?drive\/v3\/(?:files(?:\/|$)|about$)/.test(url.pathname))
        throw Error('拒绝向非 Drive 地址发送授权。');
      const headers=new Headers(options.headers);
      headers.set('Authorization','Bearer '+token);
      let response;
      try {
        response=await fetcher(url.href,{...options,headers,credentials:'omit',redirect:'error',
          referrerPolicy:'no-referrer',cache:'no-store',signal:AbortSignal.timeout(30000)});
      }catch {throw Error('无法连接 Google Drive，请检查网络后重试。');}
      if(response.status===401) {
        await forget().catch(()=>{});
        throw Error(reconnect);
      }
      return response;
    }
    async function account() {
      const result=await request(origin+'/drive/v3/about?fields=user(permissionId,emailAddress)');
      const user=result.ok&&(await result.json().catch(()=>null))?.user;
      if(!user?.permissionId||!user?.emailAddress)throw Error('未能核对 Google Drive 账号，请检查授权和 Drive API 配置。');
      return {id:user.permissionId,email:user.emailAddress};
    }
    return {request,account,forget};
  }
  return {authorize};
}
