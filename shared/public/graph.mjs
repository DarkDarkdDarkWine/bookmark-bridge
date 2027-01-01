// 只从扩展页或后台使用。登录、Graph API 和预授权下载各自发起独立的请求。
const login = 'https://login.microsoftonline.com/consumers/oauth2/v2.0';
const graph = 'https://graph.microsoft.com';
const drive = graph + '/v1.0/me/drive';
const app = drive + '/special/approot';
const children = app + '/children';
const scope = 'offline_access Files.ReadWrite.AppFolder';
const nameRule = /^bb-[a-f0-9]{64}\.json$/;
const sandboxNameRule = /^bb-test-[a-f0-9]{64}\.json$/;
const itemRule = /^[a-zA-Z0-9_!-]{1,256}$/;
const clientRule = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const maxBytes = 4 * 1024 * 1024;
const malformed = '微软服务响应无效，已停止。';
const reauthorize = '请重新授权个人 OneDrive。';
const timeout = '设备代码已过期，请重新授权。';
const tooLarge = '同步文件须小于 4 MiB。';
const offline = '无法连接微软服务，请检查网络和扩展权限。';
const secret = s => typeof s === 'string' && !!s && !/\s/.test(s);
const seconds = n => Number.isSafeInteger(n) && n > 0 && n <= 86400;
const fits = n => Number.isSafeInteger(n) && n >= 0 && n < maxBytes;
function check(ok, message = malformed) {
  if (!ok) throw new Error(message);
}

function https(raw) {
  let url;
  try { url = new URL(raw); } catch { throw new Error(malformed); }
  check(url.protocol === 'https:' && !url.username && !url.password && !url.port && !url.hash);
  return url;
}
function verification(raw) {
  const url = https(raw);
  check(['microsoft.com','www.microsoft.com','login.microsoftonline.com','login.live.com'].includes(url.hostname),
    '登录地址不属于受支持的微软登录站点。');
  return url.href;
}
function download(raw) {
  const url = https(raw);
  check(url.hostname === 'my.microsoftpersonalcontent.com' ||
    ['files.1drv.com','storage.live.com','livefilestore.com'].some(domain =>
    url.hostname === domain || url.hostname.endsWith('.' + domain)),
    'OneDrive 下载地址不在允许的站点范围。');
  return url.href;
}
function nextPage(raw) {
  const url = https(raw);
  check(url.origin + url.pathname === children,'OneDrive 分页地址异常。');
  return url.href;
}
async function json(response) {
  try { return await response.json(); } catch { throw new Error(malformed); }
}
function status(response) {
  if (response.status === 401) throw new Error(reauthorize);
  if (response.status === 403) throw new Error('OneDrive 拒绝访问，请核对应用文件夹权限。');
  if (response.status === 429) throw new Error('OneDrive 请求过于频繁，请稍后再试。');
  check(response.ok,'OneDrive 请求未成功，请稍后重试。');
}
function fileItem(item, remoteNameRule) {
  return item && typeof item.name === 'string' && remoteNameRule.test(item.name) &&
    typeof item.id === 'string' && itemRule.test(item.id) && item.file &&
    !item.folder && !item.remoteItem && !item.deleted &&
    Number.isSafeInteger(item.size) && item.size >= 0;
}
const tag = item => typeof item.eTag === 'string' ? item.eTag : '';

// 下载地址包含短期授权，绝不返回给调用端，也不把原始网络错误透传出去。
async function limitedText(response) {
  check(fits(Number(response.headers.get('content-length'))),tooLarge);
  check(response.body,malformed);
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8',{fatal:true});
  let text = '', size = 0;
  try {
    for (;;) {
      const {done,value} = await reader.read();
      if (done) return text + decoder.decode();
      size += value.byteLength;
      if (!fits(size)) {
        await reader.cancel().catch(()=>{});
        break;
      }
      text += decoder.decode(value,{stream:true});
    }
  } catch { throw new Error('OneDrive 下载不完整或编码无效。'); }
  finally { reader.releaseLock(); }
  throw new Error(tooLarge);
}

export function createGraph({getAuth, saveAuth, request = fetch, sandbox = false}) {
  check(typeof sandbox === 'boolean','OneDrive 测试模式设置无效。');
  // 只有 Graph 层转换测试文件名。列表和下载都按当前模式核验云端原名。
  const remoteNameRule = sandbox ? sandboxNameRule : nameRule;
  async function send(url, options = {}, wait = 30000) {
    try {
      return await request(url, {
        ...options, credentials:'omit', redirect:'error', cache:'no-store', referrerPolicy:'no-referrer',
        signal:AbortSignal.timeout(Math.min(wait,30000))
      });
    } catch { throw new Error(offline); }
  }
  function post(path, fields, wait) {
    return send(login + '/' + path, {
      method:'POST', headers:{'Content-Type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams(fields).toString()
    }, wait);
  }
  async function stored() {
    try { return await getAuth(); } catch { throw new Error('无法读取本机授权。'); }
  }
  async function storeToken(clientId, data, previous) {
    check(secret(data?.access_token) && seconds(data.expires_in) &&
      (!data.token_type || /^Bearer$/i.test(data.token_type)),reauthorize);
    const refreshToken = data.refresh_token ?? previous?.refreshToken;
    check(secret(refreshToken),reauthorize);
    const auth = {clientId, accessToken:data.access_token, refreshToken,
      expiresAt:Date.now() + data.expires_in * 1000};
    if (previous) check((await stored())?.refreshToken === previous.refreshToken,reauthorize);
    try { await saveAuth(auth); } catch { throw new Error('无法保存本机授权。'); }
    return auth;
  }
  async function begin(clientId) {
    check(typeof clientId === 'string' && clientRule.test(clientId),'请输入微软应用的客户端 ID。');
    const response = await post('devicecode',{client_id:clientId,scope});
    check(response.ok,'无法申请设备代码，请核对客户端 ID、个人账户和公共客户端设置。');
    const start = await json(response);
    const interval = start?.interval ?? 5;
    check(secret(start?.device_code) && secret(start.user_code) &&
      seconds(start.expires_in) && seconds(interval));
    const expires = Date.now() + start.expires_in * 1000;
    const url = verification(start.verification_uri);
    async function poll() {
      let delay = interval * 1000;
      while (Date.now() < expires) {
        await new Promise(resolve=>setTimeout(resolve,Math.min(delay,expires-Date.now())));
        const remaining = expires-Date.now();
        check(remaining>0,timeout);
        const result = await post('token',{grant_type:'urn:ietf:params:oauth:grant-type:device_code',
          client_id:clientId,device_code:start.device_code},remaining);
        if (result.status===429) {
          const retry = Number(result.headers.get('retry-after'));
          delay = Math.max(delay+5000,seconds(retry)?retry*1000:0);
          continue;
        }
        const data = await json(result);
        check(Date.now()<expires,timeout);
        if (result.ok) { await storeToken(clientId,data); return; }
        if (data?.error==='authorization_pending') continue;
        if (data?.error==='slow_down') { delay+=5000; continue; }
        if (data?.error==='expired_token') throw new Error(timeout);
        if (['authorization_declined','access_denied'].includes(data?.error))
          throw new Error('已取消微软授权。');
        throw new Error('微软授权未完成，请核对应用注册和公共客户端设置。');
      }
      throw new Error(timeout);
    }
    let pending;
    return {code:start.user_code,url,complete:()=>pending ??= poll()};
  }

  // 同一实例并发读取时共用一次刷新。刷新令牌轮换后不再写回旧值。
  let refreshing;
  async function renew(auth) {
    const result = await post('token',{grant_type:'refresh_token',client_id:auth.clientId,
      refresh_token:auth.refreshToken,scope});
    check(result.ok,reauthorize);
    return storeToken(auth.clientId,await json(result),auth);
  }
  async function access(rejectedToken) {
    const auth = await stored();
    check(auth && clientRule.test(auth.clientId) && secret(auth.accessToken) &&
      secret(auth.refreshToken) && Number.isFinite(auth.expiresAt),reauthorize);
    if (auth.accessToken !== rejectedToken && auth.expiresAt>Date.now()+60000) return auth.accessToken;
    if (!refreshing) refreshing=renew(auth).finally(()=>{refreshing=undefined;});
    const updated = await refreshing;
    check(updated.clientId===auth.clientId,reauthorize);
    return updated.accessToken;
  }
  async function authorized(url, options) {
    check(https(url).origin===graph);
    const run = token => send(url,{...options,headers:{...options?.headers,Authorization:'Bearer '+token}});
    const token = await access();
    const result = await run(token);
    return result.status===401 ? run(await access(token)) : result;
  }
  async function list() {
    let page=children+'?$select=id,name,size,eTag,file,folder,remoteItem,deleted&$top=200';
    const seen=new Set(), files=[];
    while (page) {
      check(!seen.has(page) && seen.size<1000,'OneDrive 分页重复或过多。');
      seen.add(page);
      const response=await authorized(page);
      status(response);
      const data=await json(response);
      check(Array.isArray(data?.value));
      for (const item of data.value) {
        if (!fileItem(item,remoteNameRule)) continue;
        const name=sandbox ? item.name.replace(/^bb-test-/,'bb-') : item.name;
        files.push({name,id:item.id,size:item.size,etag:tag(item)});
      }
      page=data['@odata.nextLink']==null ? null : nextPage(data['@odata.nextLink']);
    }
    return files;
  }
  async function get(id) {
    check(typeof id==='string' && itemRule.test(id),'OneDrive 文件标识无效。');
    const meta=await authorized(drive+'/items/'+encodeURIComponent(id)+
      '?$select=id,name,size,file,folder,remoteItem,deleted,@microsoft.graph.downloadUrl');
    status(meta);
    const item=await json(meta);
    check(fileItem(item,remoteNameRule) && item.id===id,'OneDrive 文件不存在或已变更。');
    check(fits(item.size),tooLarge);
    // Graph /content 会 302 跳转，改用预授权 URL，绝不发送 Bearer、Cookie 或来源页面。
    const response=await send(download(item['@microsoft.graph.downloadUrl']));
    status(response);
    check(response.status===200,'OneDrive 未返回完整文件。');
    const text=await limitedText(response);
    check(new TextEncoder().encode(text).byteLength===item.size,'下载大小不一致，请稍后重新同步。');
    return text;
  }
  async function put(name,text) {
    check(typeof name==='string' && nameRule.test(name),'同步文件名无效。');
    check(typeof text==='string' && text.length && fits(new TextEncoder().encode(text).byteLength),tooLarge);
    const remoteName=sandbox ? name.replace(/^bb-/,'bb-test-') : name;
    const result=await authorized(app+':/'+remoteName+':/content?@microsoft.graph.conflictBehavior=fail',{
      method:'PUT',headers:{'If-None-Match':'*','Content-Type':'application/json;charset=utf-8'},body:text
    });
    if ([409,412].includes(result.status)) return {created:false};
    status(result);
    check(result.status===201,'OneDrive 未确认新建文件，请重新核验。');
    const item=await json(result);
    check(item?.name===remoteName && typeof item.id==='string' && itemRule.test(item.id));
    return {created:true,id:item.id,etag:tag(item)};
  }
  return {begin,list,get,put};
}
