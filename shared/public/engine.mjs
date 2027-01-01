// 不可变的加密记录。一份初始树 + 每次一条新增记录。既有书签不按 URL 认领或删除。
const utf8 = new TextEncoder();
const serialize = JSON.stringify;
const invalid = '书签数据格式不正确，已保留本地副本。';
export function check(ok, message = invalid) { if (!ok) throw new Error(message); }
export const filePattern = /^bb-[0-9a-f]{64}\.json$/;
// 所有客户端首次建库竞争同一名称，OneDrive 必须只允许第一个请求创建。
export const seedName='bb-'+'0'.repeat(64)+'.json';
export const maxBytes = 4 * 1024 * 1024;
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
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
function titleOf(name) {
  check(typeof name==='string'&&name.trim()&&name.length<=4096&&!/[\x00-\x1f\x7f-\x9f]/.test(name),
    '请填写有效的名称。');
  return name;
}
function urlOf(raw) {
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
const norm=s=>s.trim().normalize('NFC');
const codeOrder=(a,b)=>a<b?-1:a>b?1:0;
function unpackTree(initial) {
  const index=new Map(), urls=new Map();
  function register(node,path,depth) {
    index.set(node.id,{node,path,depth});
    if (node.url) urls.set(new URL(node.url).href,node);
  }
  function branch(nodes,prefix,path,depth) {
    return nodes.map((n,i)=>{
      const id=prefix+'.'+i;
      const node={...n,id};
      const parts=[...path,n.title];
      register(node,parts,depth);
      if (n.children) node.children=branch(n.children,id,parts,depth+1);
      return node;
    });
  }
  const tree=branch(initial,'s',[],1);
  register({id:'root',children:tree},[],0);
  return {tree,index,urls,register};
}
// 日志可以乱序到达。父目录优先，来自两个客户端的完全相同的新增只展示一次。
// 同址、不同标题或路径的并发记录保留并提示，以免把其中一个误当作可删除的副本。
export async function materialize(key,files) {
  const names=Object.keys(files).sort();
  check(names.length>0&&names.length<=50000,'云端尚未建库，请先在一端选择初始书签文件。');
  const changes=new Map();
  let first,updatedAt=0;
  for (const name of names) {
    check(filePattern.test(name)&&(name===seedName||await fileName(files[name])===name),'文件校验失败，已暂停。');
    const event=await decrypt(key,files[name]);
    check(event&&Number.isSafeInteger(event.at)&&event.at>0);
    updatedAt=Math.max(updatedAt,event.at);
    if(event.kind==='seed') {
      const initial=await seed(event.tree,event.at);
      check(event.lib===initial.lib);
      check(!first&&name===seedName,'发现不同的初始库，已保留全部副本。请核对云端应用和备份。');
      first=initial;
    } else {
      check(name!==seedName&&event.kind==='add'&&uuid.test(event.id)&&typeof event.parentId==='string');
      check(!changes.has(event.id)||serialize(changes.get(event.id))===serialize(event),'发现内容不同的同一笔新增。');
      changes.set(event.id,event);
    }
  }
  check(first,'缺少初始库，已暂停。');
  const {tree,index,urls,register}=unpackTree(first.tree);
  const ordered=[...changes.values()].sort((a,b)=>a.at-b.at||codeOrder(a.id,b.id));
  const groups=new Map(),issues=new Set(),newBooks=new Set();
  for (const op of ordered) {
    check(op.lib===first.lib,'云端有其他收藏库的记录。');
    if(!groups.has(op.parentId))groups.set(op.parentId,[]);
    groups.get(op.parentId).push(op);
  }
  // 初始库中的重名项目和顺序原样保留，不套用新增时的冲突规则。
  const work=[...index.keys()];
  let count=0;
  for(const id of work) {
    const parent=index.get(id);
    if(!groups.has(id)) continue;
    check(parent.node.children&&parent.depth<64);
    const siblings=parent.node.children;
    for(const op of groups.get(id)) {
      count++;
      const title=titleOf(op.title),url=op.url===undefined?undefined:urlOf(op.url);
      const same=siblings.find(n=>n.title===title&&n.url===url);
      if(same)index.set(op.id,index.get(same.id));
      else {
        const path=[...parent.path,title];
        if(siblings.some(n=>norm(n.title)===norm(title))||(url&&urls.has(new URL(url).href)))
          issues.add(path.join(' › ')+' 有同名或同址的并发新增，已保留两项。');
        const node=url?{id:op.id,title,url}:{id:op.id,title,children:[]};
        siblings.push(node);register(node,path,parent.depth+1);
        if(url)newBooks.add(op.id);
      }
      work.push(op.id);
    }
  }
  check(count===changes.size,'有目录尚未传完或记录不完整，请稍后重试。');
  const revision=await digest(serialize([await digest(files[seedName]),names]));
  return {tree,index,urls,lib:first.lib,updatedAt,revision,issues:[...issues],
    recent:ordered.filter(op=>newBooks.has(op.id)).reverse().map(op=>op.id)};
}
export async function plan(model,params) {
  check(params.revision===model.revision,'收藏已更新，请重新预览。');
  const parent=model.index.get(params.parentId);
  check(parent?.node.children&&parent.depth<64,'请选择有效的保存目录。');
  const title=titleOf(params.title).trim();
  const url=params.url===undefined?undefined:urlOf(params.url.trim());
  if(url) {
    const hit=model.urls.get(new URL(url).href);
    check(!hit,'此网址已存在于「'+(hit?model.index.get(hit.id).path.join(' › '):'')+'」，未重复添加。');
  }
  check(!parent.node.children.some(n=>norm(n.title)===norm(title)),'此目录中已有同名项目，请核对名称或选择其他目录。');
  const token=await digest(serialize([model.revision,parent.node.id,title,url]));
  return {title,url,token,path:parent.path.join(' › ')||'顶层',parentId:parent.node.id};
}
export async function addition(model,input) {
  const {title,url,parentId,token}=await plan(model,input);
  check(token===input.token,'内容与预览不同，请重新预览。');
  return {kind:'add',lib:model.lib,id:crypto.randomUUID(),at:Date.now(),parentId,title,...(url?{url}:{})};
}
