// Safari 一次性整库核验。只操作用户选出的文件和本机工作目录。
// 导入、整理和移除旧内容仍由 Safari 执行，不读取或写入浏览器数据库。
import {homedir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {lstat,mkdtemp,readFile,realpath,rename,unlink,writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {parseBookmarkHtml} from '../extension/audit-html.mjs';
import {entries,totals} from './native.mjs';
import {hash,unseal,checkHead,checkScope} from './packet.mjs';
import {remember} from './plan.mjs';
import {readSafari,parseSafariHtml} from './safari.mjs';
import {safariFile,safariTitleWarnings} from './safari-file.mjs';
import {applyScope} from './scope.mjs';

const save = (name,data) => writeFile(name,data,{flag:'wx',mode:0o600,flush:true});
const fingerprint = data => hash(JSON.stringify(data));
const changed = '文件或核对记录已变，已停止。请保留原始备份。';
function check(test,message=changed) { if (!test) throw new Error(message); }
async function bytes(path,limit=64*1024*1024) {
  const s=await lstat(path);
  check(s.isFile() && s.size && s.size<=limit,'文件大小或类型不符。');
  return readFile(path);
}
async function json(file, fallback) {
  try { return JSON.parse(await bytes(file)); }
  catch (e) { if(e.code==='ENOENT' && fallback!==undefined) return fallback; throw e; }
}
async function fresh(path, since=0) {
  const {mtimeMs}=await lstat(path);
  const age=Date.now()-mtimeMs;
  check(age>=-30000 && age<=900000 && mtimeMs>=since-1000,
    '请使用新导出的 Safari 书签，导出后 15 分钟内有效。');
}
async function snapshot(path) {
  const raw=await bytes(path);
  const tree=await readSafari(path);
  check((await bytes(path)).equals(raw));
  check(!entries(tree).some(n=>!n.folder && !n.url),'Safari 含无法完整核对的网址，已停止。');
  return {raw,tree,zip:raw.readUInt32LE(0)===0x04034b50};
}
async function archive(dir,name,snap) {
  const file=join(dir,name+(snap.zip?'.zip':'.html'));
  await save(file,snap.raw);
  check((await bytes(file)).equals(snap.raw) && same(await readSafari(file),snap.tree),'Safari 备份回读不一致。');
  return file;
}

// 只映射原先存在且唯一的系统收藏夹。其他同名目录、空目录和残留导入目录也要核对。
function exact(before,current,desired) {
  const favorites=before[0]?.title;
  if (!before[0]?.children || !['个人收藏','Favorites','喜好項目'].includes(favorites))
    return same(current,desired);
  if (before.filter(n=>n.children && n.title===favorites).length!==1) return false;
  const expected=[{title:favorites,children:desired}];
  if (before[1]?.children && ['书签菜单','Bookmarks Menu','書籤選單'].includes(before[1].title))
    expected.push({title:before[1].title,children:[]});
  return same(current,expected);
}

// Safari 可能直接在根末尾追加全部节点，也可能多一层导入目录。原有节点和顺序须全部不变。
function intactStage(before,current,desired) {
  if (exact(before,current,desired)) return false;
  if (same(current,[...before,...desired])) return true;
  if (current.length!==before.length+1) return false;
  return current.some((node,i)=>node.children && node.title.trim() &&
    !before.some(n=>n.title===node.title) && same(node.children,desired) &&
    same([...current.slice(0,i),...current.slice(i+1)],before));
}

function describe(before,desired,warnings) {
  const urls=tree=>new Set(entries(tree).filter(n=>!n.folder).map(n=>n.url));
  const old=urls(before),next=urls(desired);
  return {before:totals(before),after:totals(desired),identical:exact(before,before,desired),titleWarnings:warnings.length,
    onlySafari:[...old].filter(u=>!next.has(u)).length,onlyEdge:[...next].filter(u=>!old.has(u)).length};
}
function report(before,desired,data,warnings) {
  const escape=text=>text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  const list=nodes=>'<ol>'+nodes.map(n=>'<li><bdi>'+escape(n.title)+'</bdi>'+
    (n.children?list(n.children):'<small>'+escape(n.url)+'</small>')+'</li>').join('')+'</ol>';
  const urls=new Set(entries(desired).map(n=>n.url));
  const lost=entries(before).filter(n=>!n.folder&&!urls.has(n.url));
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>Safari 整库替换预览</title><style>body{max-width:860px;margin:5vh auto;padding:0 5%;font:16px/1.6 system-ui;color:#183c31;overflow-wrap:anywhere}summary{cursor:pointer;font-weight:600}small{display:block;color:#45665f}li{margin:.6em 0}details{padding:1em 0;border-top:1px solid #cddbd7}</style>
<h1>Safari 整库替换预览</h1><p>原有 ${data.before.books} 条，目标 ${data.after.books} 条。Safari 独有 ${data.onlySafari} 个网址，Edge 独有 ${data.onlyEdge} 个网址。</p>
<p>${data.identical?'书签已经一致，请勿再次导入。':'Safari 原生导入会追加。先核对导入结果和原始备份，再整理个人收藏。删除可能同步至其他设备。'}</p>
${warnings.length && !data.identical ? '<details open><summary>同名异址书签需要逐项核对</summary><p>Safari 可能合并或重排以下书签。请保留旧内容，按原位置逐一核对网址。若有缺项，先修复再重新导出核验，切勿重复导入。</p><ul>'+warnings.map(w=>'<li><bdi>'+escape(w)+'</bdi></li>').join('')+'</ul></details>':''}
<p>本页仅作核对。请保留本批次内的 before 原始备份。恢复时请在隔离环境使用 Safari 原生导入，切勿向原库重复导入。</p>
<details open><summary>替换后不再保留的 Safari 书签</summary>${list(lost.map(n=>({...n,title:[...n.path,n.title].join(' › ')})))}</details>
<details><summary>Edge 目标内容和顺序</summary>${list(desired)}</details>
<details><summary>Safari 写入前内容和顺序</summary>${list(before)}</details></html>`;
}

export function safariMirror(root=join(homedir(),'Library','Application Support','BookmarkBridge','Mac')) {
  root=resolve(root);
  async function locked(fn) {
    const st=await lstat(root);
    check(st.isDirectory() && !(st.mode&0o077) && st.uid===process.getuid(),'请使用已有本机私有工作目录。');
    root=await realpath(root);
    const lock=join(root,'.working');
    await save(lock,String(process.pid));
    try { return await fn(await json(join(root,'Safari.json'),{history:[]})); }
    finally { await unlink(lock); }
  }
  async function commit(state) {
    const path=join(root,'Safari.json');
    const tmp=path+'-'+randomUUID();
    await save(tmp,JSON.stringify(state));
    check(same(await json(tmp),state));
    await rename(tmp,path);
  }
  async function source(file,state,edgeFile,approved) {
    const raw=await bytes(file);
    const packet=await unseal(raw,await bytes(join(root,'Mac.key'),32));
    const {keyId,revision,digest,scopeId}=packet;
    const head={keyId,revision,digest,scopeId};
    // 签发后只核验当时确认的本机副本。后续新发布不能使旧批次永久无法结账。
    if (approved) {
      check(same(head,approved));
      checkScope(approved.scopeId,packet);
    } else {
      const scope=await json(join(root,'Edge-scope.json'));
      checkScope(await fingerprint(scope),packet);
      checkHead(state.head,packet);
      checkHead(await json(join(root,'publisher.json'),null),packet);
      check(same(await applyScope(packet.tree,scope),packet.tree),'整库模式要求范围覆盖收藏夹栏全部入口。');
      if (edgeFile) {
        const exported=parseBookmarkHtml(new TextDecoder('utf-8',{fatal:true}).decode(await bytes(edgeFile)));
        check(same(exported,packet.tree),'与指定的 Edge 原始导出不一致。');
      }
    }
    const html=safariFile(packet.tree);
    const desired=packet.tree[0].children;
    check(same(parseSafariHtml(html),desired),'生成的导入内容回读不一致。');
    return {raw,desired,html,head};
  }
  async function prepare(packetFile,exportFile,edgeFile) {
    return locked(async state=>{
      check(!state.pending,'上次导入尚未核验，请勿重复导入。');
      await fresh(exportFile);
      const src=await source(packetFile,state,edgeFile);
      const old=await snapshot(exportFile);
      const dir=await mkdtemp(join(root,'Safari-Mirror-'));
      const backup=await archive(dir,'before',old);
      const preview=join(dir,'预览.html');
      await save(join(dir,'Edge.bbx'),src.raw);
      check((await bytes(join(dir,'Edge.bbx'))).equals(src.raw));
      const warnings=safariTitleWarnings(src.desired);
      const summary=describe(old.tree,src.desired,warnings);
      await save(preview,report(old.tree,src.desired,summary,warnings));
      const data={created:Date.now(),packet:resolve(packetFile),target:resolve(exportFile),
        edge:edgeFile?resolve(edgeFile):null,before:await hash(old.raw),zip:old.zip,
        baseline:await fingerprint(state),head:src.head,preview:await hash(await bytes(preview))};
      await save(join(dir,'mirror.json'),JSON.stringify(data));
      return {dir,preview,backup,...summary};
    });
  }
  async function batch(path) {
    const dir=await realpath(path);
    check(dirname(dir)===root && basename(dir).startsWith('Safari-Mirror-'),'请选择整库核验批次。');
    const data=await json(join(dir,'mirror.json'));
    const before=await snapshot(join(dir,data.zip?'before.zip':'before.html'));
    check(before.zip===data.zip && await hash(before.raw)===data.before);
    const packet=join(dir,'Edge.bbx');
    check(await hash(await bytes(packet))===data.head.digest);
    return {dir,data,before,packet,file:join(dir,'Safari-import.html')};
  }
  async function issue(path,pluginHtml) {
    return locked(async state=>{
      check(!state.pending,'上次导入尚未核验，请勿重复导入。');
      const {dir,data,before,file}=await batch(path);
      check(await fingerprint(state)===data.baseline && await hash(await bytes(join(dir,'预览.html')))===data.preview);
      check(Date.now()>=data.created && Date.now()-data.created<=900000,'预览已过期，请重新导出。');
      await fresh(data.target);
      check((await bytes(data.target)).equals(before.raw));
      const src=await source(data.packet,state,data.edge);
      check(same(src.head,data.head));
      if (exact(before.tree,before.tree,src.desired)) return {identical:true,planned:0};
      const content=pluginHtml?await bytes(pluginHtml):Buffer.from(src.html);
      check(content.equals(Buffer.from(src.html)),'插件生成的导入文件与快照不匹配。');
      const pending={mode:'safari-mirror',dir,started:Date.now(),meta:await fingerprint(data),
        contentHash:await hash(content)};
      await commit({...state,pending});
      await save(file,content);
      check((await bytes(file)).equals(content) && same(await readSafari(file),src.desired));
      return {file,planned:totals(src.desired).books,locked:true};
    });
  }
  async function inspect(path,exportFile,staging) {
    return locked(async state=>{
      const {dir,data,before,packet,file}=await batch(path);
      const {pending}=state;
      check(pending?.mode==='safari-mirror' && pending.dir===dir &&
        pending.meta===await fingerprint(data),'没有对应的整库核验批次。');
      await fresh(exportFile,pending.started);
      const after=await snapshot(exportFile);
      check(after.zip===before.zip && await hash(after.raw)!==pending.contentHash,
        '请提供 Safari 实际重新导出的同格式文件，不能用导入文件代替。');
      const archived=join(dir,'已核验.imported');
      const content=await bytes(file).catch(e=>{if(e.code==='ENOENT')return bytes(archived);throw e;});
      check(await hash(content)===pending.contentHash);
      const src=await source(packet,state,null,staging?null:data.head);
      check(same(src.head,data.head) && content.equals(Buffer.from(src.html)));
      const saved=await archive(dir,(staging?'staged-':'after-')+randomUUID(),after);
      const ok=(staging?intactStage:exact)(before.tree,after.tree,src.desired);
      const result={ok,locked:staging||!ok,staged:staging,after:totals(after.tree),saved};
      if (!ok || staging) return result;
      const rows=entries([{title:'书签栏',children:src.desired}]).filter(n=>!n.folder);
      const history=remember(state.history,rows);
      try { await rename(file,archived); } catch (e) {
        if (e.code!=='ENOENT' || !(await bytes(archived)).equals(content)) throw e;
      }
      await commit({history,head:src.head,last:dir,folders:[]});
      return result;
    });
  }
  return {prepare,issue,staged:(dir,file)=>inspect(dir,file,true),verify:(dir,file)=>inspect(dir,file,false)};
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  process.umask(0o077);
  const [command,...args]=process.argv.slice(2);
  try {
    const api=safariMirror();
    const arity={prepare:[2,3],issue:[1,2],staged:[2],verify:[2]};
    check(Object.hasOwn(api,command) && arity[command].includes(args.length),
      '请使用 prepare 快照 Safari导出 [Edge导出]，issue 批次 [插件HTML]，staged 或 verify 批次 新导出。');
    const result=await api[command](...args);
    console.log(JSON.stringify(result,null,2));
    if(result.ok===false) process.exitCode=2;
  } catch(e) {
    console.error(e.code?'文件状态异常，已停止。'+e.code:e instanceof SyntaxError?'记录格式异常，已停止。':e.message);
    process.exitCode=1;
  }
}
