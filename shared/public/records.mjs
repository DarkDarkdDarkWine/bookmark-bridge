// 不可变的加密记录。保留初始树，每次操作写入一条独立记录。既有书签不按 URL 认领或删除。
const utf8 = new TextEncoder();
const serialize = JSON.stringify;
const invalid = '书签数据格式不正确，已保留本地副本。';
export function check(ok, message = invalid) { if (!ok) throw new Error(message); }
export const filePattern = /^bb-[0-9a-f]{64}\.json$/;
// 所有客户端首次建库竞争同一名称，OneDrive 必须只允许第一个请求创建。
export const seedName='bb-'+'0'.repeat(64)+'.json';
export const maxBytes = 4 * 1024 * 1024;
export const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
export async function digest(text) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256',utf8.encode(text)))]
    .map(b=>b.toString(16).padStart(2,'0')).join('');
}
function encode(bytes) {
  let text='';
  for (let i=0;i<bytes.length;i+=8192) text+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return btoa(text);
}
function decode(value) { return Uint8Array.from(atob(value), c=>c.charCodeAt(0)); }
export async function importKey(bytes) {
  check(bytes.byteLength===32,'请使用原有的 32 字节 Mac.key。');
  const material=await crypto.subtle.importKey('raw',bytes,'HKDF',false,['deriveKey']);
  return crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:utf8.encode('bookmark-bridge/cloud/1'),
    info:utf8.encode('OneDrive encrypted events')},material,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
}
const params=(iv,domain)=>({name:'AES-GCM',iv,additionalData:utf8.encode('bookmark-bridge/cloud/1/'+domain)});
export async function encrypt(key,value,domain='event') {
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const body=await crypto.subtle.encrypt(params(iv,domain),key,utf8.encode(serialize(value)));
  const text=serialize({v:1,iv:encode(iv),data:encode(new Uint8Array(body))});
  check(text.length<maxBytes,'加密后的单条记录必须小于 4 MiB，未上传。');
  return text;
}
export async function decrypt(key,text,domain='event') {
  try {
    check(typeof text==='string'&&text.length<=maxBytes);
    const {v,iv,data}=JSON.parse(text);
    const nonce=decode(iv);
    check(v===1&&nonce.length===12);
    const bytes=await crypto.subtle.decrypt(params(nonce,domain),key,decode(data));
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  } catch {throw new Error('密钥不符或加密记录损坏。已停止同步，未覆盖任何文件。');}
}
export const fileName=async text=>'bb-'+await digest(text)+'.json';
export async function pack(key,event) {
  const text=await encrypt(key,event);
  return {[event.kind==='seed'?seedName:await fileName(text)]:text};
}
export function titleOf(name) {
  check(typeof name==='string'&&name.trim()&&name.length<=4096&&!/[\x00-\x1f\x7f-\x9f]/.test(name),
    '请填写有效的名称。');
  return name;
}
export function urlOf(raw) {
  let parsed;
  try {parsed=new URL(raw);} catch {}
  check(typeof raw==='string'&&raw.length<=65536&&/^https?:\/\/[^/?#@\\]+(?:[/?#]|$)/i.test(raw)&&
    !/[\s\x00-\x1f\x7f\\<>"]/.test(raw)&&parsed&&!parsed.username&&!parsed.password,
    '请使用完整的 http 或 https 网址，不要包含登录信息。');
  return raw;
}
function cleanTree(tree) {
  let count=0;
  function visit(items,depth) {
    check(Array.isArray(items)&&depth<=64);
    return items.map(n=>{
      check(++count<=50000 && n && typeof n==='object');
      const title=titleOf(n.title);
      if (n.children!==undefined) {
        check(n.url===undefined);
        return {title,children:visit(n.children,depth+1)};
      }
      return {title,url:urlOf(n.url)};
    });
  }
  return visit(tree,0);
}
export async function seed(tree,at=Date.now()) {
  const initial=cleanTree(tree);
  return {kind:'seed',at,lib:await digest(serialize(initial)),tree:initial};
}
export const norm=s=>s.trim().normalize('NFC');
export const codeOrder=(a,b)=>a<b?-1:a>b?1:0;
