// 配对信息仅供本扩展使用。Apps Script 根据已签名的 sandbox 字段选择云端前缀。
import {digest,maxBytes,filePattern as fileName} from './records.mjs';

const format='bookmark-bridge/google/1';
const deployment=/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]{1,256}\/exec$/;
const utf8=new TextEncoder();
const oldServer=Symbol();
const badPair='请选择有效的 Google 云端硬盘 .bbpair 配对文件。';
const invalid='Google 云端硬盘响应异常，已停止同步。';
const offline='无法连接 Google 云端硬盘，请检查网络和脚本部署权限。';
const errors=new Map([
  ['auth','配对验证失败，请核对配对文件和本机时间。'],
  ['invalid','Google 脚本未接受同步请求，请检查部署版本。'],
  ['busy','Google 云端硬盘正忙，请稍后重试。'],
  ['storage','Google 云端硬盘读写失败，请检查空间和脚本权限。'],
  ['changed','云端记录已变化，请重新同步。'],
  ['missing','云端记录不存在，请检查回收站。'],
  ['not_ready','Google 脚本尚未就绪，请先完成初始化。']
]);
function check(ok,message=invalid) {
  if(!ok) throw new Error(message);
}
function fields(value,...keys) {
  return value!==null && typeof value==='object' && !Array.isArray(value) &&
    Object.keys(value).length===keys.length && keys.every(key=>Object.hasOwn(value,key));
}
function validatePair(pair) {
  check(fields(pair,'format','url','secret'),badPair);
  const {url,secret}=pair;
  check(pair.format===format && typeof url==='string' && deployment.test(url) &&
    typeof secret==='string' && /^[a-f0-9]{64}$/.test(secret),badPair);
  return {format,url,secret};
}
export async function readPair(file) {
  try {
    check(typeof file?.name==='string' && file.name.endsWith('.bbpair') &&
      Number.isSafeInteger(file.size) && file.size>0 && file.size<=4096,badPair);
    const text=await file.text();
    check(typeof text==='string' && utf8.encode(text).length<=4096,badPair);
    return validatePair(JSON.parse(text));
  } catch { throw new Error(badPair); }
}

const validId=id=>typeof id==='string' && /^[A-Za-z0-9_-]{1,256}$/.test(id);
const validTag=etag=>typeof etag==='string' && etag.length<=1024 && !/[\x00-\x1f\x7f]/.test(etag);
const validText=text=>typeof text==='string' && text.length>0 && text.length<maxBytes &&
  utf8.encode(text).length<maxBytes;
const validItem=item=>fields(item,'name','id','size','etag') &&
  typeof item.name==='string' && fileName.test(item.name) && validId(item.id) &&
  validTag(item.etag) && Number.isSafeInteger(item.size) && item.size>0 && item.size<maxBytes;
const validRevision=revision=>Number.isSafeInteger(revision) && revision>0;
function validDescriptor(value) {
  if(!fields(value,'revision','id','hash'))return false;
  const {revision,id,hash}=value;
  if(revision===0)return id==='' && hash==='';
  return validRevision(revision) && validId(id) && id.length>=10 &&
    typeof hash==='string' && /^[0-9a-f]{64}$/.test(hash);
}
function checkLegacy(items) {
  check(Array.isArray(items) && items.length<=100000);
  const names=new Set(),ids=new Set();
  for(const item of items) {
    check(validItem(item) && !names.has(item.name) && !ids.has(item.id));
    names.add(item.name);
    ids.add(item.id);
  }
}

// Content-Length 可能缺失，且有时只表示压缩后的大小。读取时同时限制实际字节数。
async function readReply(response,limit) {
  if(response.url) {
    const origin=new URL(response.url).origin;
    check(origin==='https://script.googleusercontent.com' || origin==='https://script.google.com');
  }
  check(response.status===200 && Number(response.headers.get('content-length'))<=limit);
  const reader=response.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});
  let bytes=0,text='';
  try {
    for(;;) {
      const {value,done}=await reader.read();
      if(done) return JSON.parse(text+decoder.decode());
      bytes+=value.byteLength;
      if(bytes>limit) {
        await reader.cancel().catch(()=>{});
        throw new Error(invalid);
      }
      text+=decoder.decode(value,{stream:true});
    }
  } finally { reader.releaseLock(); }
}

export function createDrive({pair,sandbox=false,request=fetch}) {
  const {url,secret}=validatePair(pair);
  check(typeof sandbox==='boolean','Google 云端硬盘测试模式设置无效。');
  let key;
  async function call(op,args) {
    let packet,response;
    try {
      const body=JSON.stringify({v:1,ts:Date.now(),nonce:crypto.randomUUID(),sandbox,op,...args});
      key??=await crypto.subtle.importKey('raw',utf8.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
      const signature=await crypto.subtle.sign('HMAC',key,utf8.encode(body));
      const mac=Array.from(new Uint8Array(signature),b=>b.toString(16).padStart(2,'0')).join('');
      packet=JSON.stringify({body,mac});
    } catch { throw new Error(invalid); }
    check(packet.length<2*maxBytes,'加密请求过大，请先下载备份。');
    try {
      response=await request(url,{
        method:'POST',headers:{'Content-Type':'text/plain;charset=UTF-8'},body:packet,
        credentials:'omit',redirect:'follow',referrerPolicy:'no-referrer',cache:'no-store',
        signal:AbortSignal.timeout(30000)
      });
    } catch { throw new Error(offline); }
    let reply;
    try {
      // 密文的 JSON 字符串可能包含转义后的引号和反斜杠。
      reply=await readReply(response,op==='get'||op==='snapshot' ? 2*maxBytes+1024 : op==='list' ? 2*1024*1024 : 16384);
    } catch { throw new Error(invalid); }
    // 旧脚本不接受 compact 字段。仅首次探测收到完整的 invalid 错误才允许重试旧协议。
    if(op==='list' && args.compact===true && !args.pageToken && fields(reply,'ok','error') &&
      reply.ok===false && reply.error==='invalid')return oldServer;
    if(reply?.ok===false) {
      const error=new Error(errors.get(reply.error) ?? invalid);
      if(fields(reply,'ok','error') && errors.has(reply.error))error.code=reply.error;
      throw error;
    }
    check(fields(reply,'ok','result') && reply.ok===true);
    return reply.result;
  }
  async function pages(compact) {
    const items=[],seen=new Set();
    let pageToken='',snapshot;
    do {
      check(!seen.has(pageToken) && seen.size<1000,'Google 云端硬盘分页重复或过多。');
      seen.add(pageToken);
      const options=compact?{compact:true}:{};
      if(pageToken)options.pageToken=pageToken;
      const page=await call('list',options);
      if(page===oldServer)return pages(false);
      const hasSnapshot=compact && fields(page,'items','pageToken','snapshot');
      check((hasSnapshot || fields(page,'items','pageToken')) && Array.isArray(page.items) && page.items.length<=1000 &&
        items.length+page.items.length<=100000 && typeof page.pageToken==='string' &&
        /^[\x21-\x7e]{0,8192}$/.test(page.pageToken));
      const descriptor=hasSnapshot?page.snapshot:null;
      if(hasSnapshot) {
        check(validDescriptor(descriptor));
        // 已迁移的库只有当前快照，不可同时列出旧记录或继续翻页。
        if(descriptor.revision)check(!items.length && !page.items.length && !page.pageToken);
      }
      if(!pageToken)snapshot=descriptor;
      else check(snapshot?.revision===descriptor?.revision && snapshot?.id===descriptor?.id &&
        snapshot?.hash===descriptor?.hash);
      for(const item of page.items) {
        check(validItem(item));
        items.push(item);
      }
      pageToken=page.pageToken;
    } while(pageToken);
    return {items,snapshot};
  }
  async function list() {return (await pages(false)).items;}
  async function catalogue() {
    const result=await pages(true);
    checkLegacy(result.items);
    return result;
  }
  async function snapshot(revision) {
    check(validRevision(revision),'快照版本无效。');
    const result=await call('snapshot',{revision});
    check(fields(result,'text') && validText(result.text));
    return result.text;
  }
  async function commit(base,text,legacy=[]) {
    check(validDescriptor(base) && base.revision<Number.MAX_SAFE_INTEGER,'快照基线无效。');
    check(validText(text),'加密快照不能为空且须小于 4 MiB。');
    checkLegacy(legacy);
    check(!base.revision || !legacy.length);
    const next=base.revision+1;
    const result=await call('commit',{base,text,legacy});
    check(fields(result,'snapshot') && validDescriptor(result.snapshot) &&
      result.snapshot.revision===next && result.snapshot.hash===await digest(text));
    return result.snapshot;
  }
  async function retire(revision,legacy) {
    check(validRevision(revision),'快照版本无效。');
    checkLegacy(legacy);
    const count=legacy.length;
    const result=await call('retire',{revision,legacy});
    check(fields(result,'retired') && Number.isSafeInteger(result.retired) &&
      result.retired>=0 && result.retired<=count);
    return result.retired;
  }
  async function get(id) {
    check(validId(id),'Google 云端硬盘文件标识无效。');
    const result=await call('get',{id});
    check(fields(result,'text') && validText(result.text));
    return result.text;
  }
  async function put(name,text) {
    check(typeof name==='string' && fileName.test(name),'同步文件名无效。');
    check(validText(text),'同步文件不能为空且须小于 4 MiB。');
    const result=await call('put',{name,text});
    if(fields(result,'created') && result.created===false) return {created:false};
    check(fields(result,'created','id','etag') && result.created===true &&
      validId(result.id) && validTag(result.etag));
    return result;
  }
  return {list,get,put,catalogue,snapshot,commit,retire};
}
