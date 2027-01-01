// 不读取浏览器配置文件。只读取用户选出的原生导出、加密包和工具自己的本地记录。
import {homedir} from 'node:os';
import {join, resolve, dirname, basename} from 'node:path';
import {pathToFileURL} from 'node:url';
import {readFile, writeFile, lstat, mkdir, mkdtemp, rename, unlink, realpath} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {parseBookmarkHtml} from '../extension/audit-html.mjs';
import {readCurrent} from '../extension/audit-data.mjs';
import {readSafari} from './safari.mjs';
import {makeScope,applyScope} from './scope.mjs';
import {checkScope,checkHead, generateKey, seal, unseal, hash, project, openBackup} from './packet.mjs';
import {planDelta,remember} from './plan.mjs';
import {nativeFile, previewPage, totals, verifyNative, entries} from './native.mjs';

const save = (path, value) => writeFile(path, value, {mode:0o600,flag:'wx'});
async function bytes(path, limit=64*1024*1024) {
  const st = await lstat(path);
  if (!st.isFile() || !st.size || st.size > limit) throw new Error('文件大小或类型不符。');
  return readFile(path);
}
async function getJson(file, fallback) {
  try { return JSON.parse(await bytes(file, 256*1024*1024)); }
  catch (e) { if (e.code==='ENOENT' && fallback !== undefined) return fallback; throw e; }
}
async function replaceJson(file, value) {
  const temp = file + '-' + randomUUID();
  await save(temp, JSON.stringify(value));
  await rename(temp, file);
}
async function readTree(browser, path) {
  if (browser==='Safari') return readSafari(path);
  if (!['Edge','Chrome'].includes(browser)) throw new Error('浏览器选择无效。');
  return project(parseBookmarkHtml(new TextDecoder('utf8',{fatal:true}).decode(await bytes(path))));
}
function targetName(browser) {
  if (!['Chrome','Safari'].includes(browser)) throw new Error('接收方只能是 Chrome 或 Safari。');
  return browser;
}
const packed = data => JSON.stringify(data);
const fingerprint = data => hash(packed(data));
const nowLabel = () => new Date().toLocaleString('zh-CN');
const headOf = ({keyId, revision, digest,scopeId}) => ({keyId,revision,digest,scopeId});
function noLoop(source) {
  if (entries(source).some(n=>n.folder && /^书签桥\s*·\s*Edge/.test(n.title))) {
    throw new Error('Edge 中出现接收目录，可能发生同步回流。暂停发布，保留现场核对。');
  }
}
async function fresh(file) {
  const age=Date.now()-(await lstat(file)).mtimeMs;
  if (age>15*60*1000 || age < -30000) throw new Error('目标备份时间异常或已超过 15 分钟。请重新导出。');
}
function knownFolders(tree,state) {
  const known=new Set(state.folders ?? []);
  const live=entries(tree).filter(n=>n.folder && n.title.startsWith('书签桥 · Edge '));
  if (live.some(n=>!known.has(n.title))) throw new Error('检测到没有对应本机记录的旧批次。请检查插件和本机历史，勿混用导入方式。');
}

export function workspace(root=join(homedir(),'Library','Application Support','BookmarkBridge','Mac')) {
  root=resolve(root);
  const keyFile = join(root,'Mac.key');
  const stateFile = browser=>join(root,targetName(browser)+'.json');
  const getState = browser=>getJson(stateFile(browser), {history:[]});
  const key = ()=>bytes(keyFile,32);
  async function setup() {
    await mkdir(root,{recursive:true,mode:0o700});
    const stat = await lstat(root);
    if (!stat.isDirectory() || (stat.mode & 0o077) || stat.uid !== process.getuid()) throw new Error('请将工作记录保存在个人专用目录。');
    root=await realpath(root);
  }
  async function locked(fn) {
    await setup();
    const lock=join(root,'.working');
    try { await save(lock, String(process.pid)); }
    catch (e) { if(e.code==='EEXIST') throw new Error('已有进程或操作中断，请先核对本机记录。'); throw e; }
    try { return await fn(); } finally { await unlink(lock); }
  }
  async function init() {
    return locked(async()=>{
      try { await key(); } catch(e) {
        if (e.code!=='ENOENT') throw e;
        for(const file of ['publisher.json','Safari.json','Chrome.json']) {
          if(await getJson(join(root,file),null)) throw new Error('存在使用记录但缺少密钥，请恢复原密钥。');
        }
        await save(keyFile, generateKey());
      }
      if ((await key()).length!==32 || (await lstat(keyFile)).mode & 0o077) throw new Error('密钥大小或权限异常。');
      return {keyFile};
    });
  }
  const profileFile=()=>join(root,'Edge-scope.json');
  async function scope(input, positions) {
    return locked(async()=>{
      const all=await readTree('Edge',input);
      noLoop(all);
      const indexes=[];
      for (const part of positions.split(',')) {
        const m=/^([1-9]\d{0,5})(?:-([1-9]\d{0,5}))?$/.exec(part);
        if(!m || +(m[2]??m[1])<+m[1] || +(m[2]??m[1])>100000) throw new Error('请选择从 1 开始的收藏夹栏位置，如 1-3,5。');
        for(let i=+m[1];i<=+(m[2]??m[1]);i++){
          if(indexes.length>=100000) throw new Error('范围过大。');
          indexes.push(i-1);
        }
      }
      const profile=await makeScope(all,indexes);
      const selected=await applyScope(all,profile);
      const file=profileFile(), prior=await getJson(file,null);
      if(prior===null) await save(file,packed(profile));
      else if (packed(prior)!==packed(profile)) throw new Error('已有不同的发布范围，未覆盖。');
      return {file,positions,selected:totals(selected),excluded:totals(all).books-totals(selected).books};
    });
  }
  async function profile() {
    const data=await getJson(profileFile(),null);
    if (!data) throw new Error('未配置同步范围，请先运行 scope 命令。');
    return data;
  }
  async function readSource(input) {
    const all=await readTree('Edge',input);
    noLoop(all);
    const data=await profile();
    return {source:await applyScope(all,data),scopeId:await fingerprint(data)};
  }
  async function publish(input, directory) {
    return locked(async()=>{
      const {source,scopeId}=await readSource(input);
      const localKey=await key(), signature=await fingerprint(source);
      const pub=join(root,'publisher.json'), prior=await getJson(pub,null);
      const dir=await realpath(directory);
      if (dir===root || root.startsWith(dir+'/') || dir.startsWith(root+'/')) throw new Error('交换目录与本地私密目录不能重叠。');
      if(prior) {
        if (prior.dir!==dir) throw new Error('发布目录发生变化，请先核对。');
        const old=await unseal(await bytes(prior.file),localKey);
        if (old.digest!==prior.digest) throw new Error('上一版不完整。');
        if (old.scopeId===scopeId && signature===prior.signature) return {packet:prior.file,reused:true,source:totals(source)};
        if (Date.now()<=old.revision) throw new Error('本机时间倒退，请核对。');
      }
      const data=await seal(source,localKey,Date.now(),scopeId);
      const file=join(dir,'Edge-'+randomUUID()+'.bbx');
      await save(file,data);
      const check=await unseal(await bytes(file),localKey);
      if (signature!==await fingerprint(check.tree)) throw new Error('发布回读不一致。');
      await replaceJson(pub,{dir,file,signature,...headOf(check)});
      return {packet:file,reused:false,source:totals(source)};
    });
  }

  async function inspect(browser,sourceFile,targetFile) {
    await setup();
    const {source}=await readSource(sourceFile);
    const target=await readTree(targetName(browser),targetFile);
    const previous=await getState(browser);
    const plan=planDelta(source,target,previous.history);
    const out=await mkdtemp(join(root,'Preview-'));
    const preview=join(out,browser+'-预览.html');
    await save(preview,previewPage({...plan, date:nowLabel(),before:totals(target),browser,folder:'书签桥 · Edge（仅预览）'}));
    return {preview,browser,source:totals(source),before:totals(target),counts:plan.counts};
  }
  async function validatePacket(file,state) {
    const packet=await unseal(await bytes(file),await key());
    checkScope(await fingerprint(await profile()),packet);
    checkHead(state.head,packet);
    const pub=await getJson(join(root,'publisher.json'),null);
    checkHead(pub,packet);
    noLoop(packet.tree);
    return packet;
  }
  async function backup(dir,name,browser,file) {
    const copy=join(dir,name+(browser==='Safari' && /\.zip$/i.test(file)?'.zip':'.html'));
    const raw=await bytes(file);
    // 在创建副本前拒绝包含密码、历史等其他类别的 ZIP。
    const original=await readTree(browser,file);
    if(await hash(raw)!==await hash(await bytes(file))) throw new Error('导出文件在读取时发生改变。');
    await save(copy,raw);
    const tree=await readTree(browser,copy);
    if (packed(tree)!==packed(original)) throw new Error('备份回读不一致。');
    return {copy,tree};
  }
  async function prepare(browser,file,targetFile) {
    return locked(async()=>{
      const state=await getState(browser);
      if (state.pending) throw new Error('上批导入尚未核验，不可重新生成。');
      await fresh(targetFile);
      const source=await validatePacket(file,state);
      const dir=await mkdtemp(join(root,browser+'-'));
      const folder='书签桥 · Edge '+basename(dir).split('-').pop();
      const {copy,tree}=await backup(dir,'before',browser,targetFile);
      knownFolders(tree,state);
      const plan=planDelta(source.tree,tree,state.history);
      const preview=join(dir,'预览.html');
      await save(preview,previewPage({...plan,date:nowLabel(),before:totals(tree),browser,folder}));
      const data={browser,folder,file:resolve(file),targetFile:resolve(targetFile),copy,head:headOf(source),
        created:Date.now(),baseline:await fingerprint(state),before:await fingerprint(tree),delta:await fingerprint(plan.selected)};
      await save(join(dir,'batch.json'),packed(data));
      return {dir,preview,folder,browser,source:totals(source.tree),before:totals(tree),counts:plan.counts};
    });
  }
  async function batch(path) {
    const dir=await realpath(path);
    if (dirname(dir)!==await realpath(root)) throw new Error('请指定本机生成的批次目录。');
    const data=await getJson(join(dir,'batch.json'));
    const {browser,copy}=data;
    if (dirname(copy)!==dir || !basename(dir).startsWith(targetName(browser)+'-')) throw new Error('批次目录不一致。');
    const before=await readTree(browser,copy);
    if (await fingerprint(before)!==data.before) throw new Error('备份内容已变。');
    const state=await getState(browser);
    return {data,dir,state,browser,before};
  }
  async function issue(path) {
    return locked(async()=>{
      const {data,dir,state,browser,before}=await batch(path);
      if (state.pending || data.baseline!==await fingerprint(state)) throw new Error('导入已锁定或历史记录发生变化。');
      await fresh(data.targetFile);
      knownFolders(before,state);
      if (Date.now()-data.created>15*60*1000 || Date.now()<data.created) throw new Error('预览超时，请重新导出并预览。');
      const source=await validatePacket(data.file,state);
      if(source.digest!==data.head.digest || await fingerprint(await readTree(browser,data.targetFile))!==data.before) throw new Error('文件已变，请重新预览。');
      if (entries(before).some(n=>n.folder && n.title===data.folder)) throw new Error('同名目录已存在。');
      const plan=planDelta(source.tree,before,state.history);
      if (await fingerprint(plan.selected)!==data.delta) throw new Error('计划发生改变。');
      if (!plan.selected.length) return {browser,added:0};
      const content=nativeFile(plan.tree,data.folder);
      const roundtrip=parseBookmarkHtml(content)[0].children;
      if(roundtrip.length!==1 || packed(roundtrip[0].children)!==packed(plan.tree)) throw new Error('导入文件回读不一致。');
      const file=join(dir,browser+'-import.html');
      const pending={dir,folder:data.folder,head:data.head,tree:plan.tree,history:remember(state.history,plan.rows),original:data.before,
        file,contentHash:await hash(content),started:Date.now()};
      await replaceJson(stateFile(browser),{...state,pending});
      await save(file,content);
      return {browser,file,folder:data.folder,planned:plan.selected.length};
    });
  }
  async function verify(path,afterFile) {
    return locked(async()=>{
      const {data,dir,state,browser,before}=await batch(path);
      const {pending}=state;
      if (pending?.dir!==dir || pending.original!==data.before) throw new Error('没有对应的待核验批次。');
      const {tree:after}=await backup(dir,'after-'+randomUUID(),browser,afterFile);
      const result=verifyNative(before,after,pending.tree,pending.folder);
      if (!result.ok) return {...result,locked:true};
      const next={history:pending.history,head:pending.head,last:dir,
        folders:[...(state.folders ?? []),pending.folder]};
      const archived=join(dir,'已核验.imported');
      let finished=false;
      const archivedBytes=await bytes(archived).catch(e=>{if(e.code!=='ENOENT') throw e;});
      if(archivedBytes) finished=true;
      const content=archivedBytes ?? await bytes(pending.file);
      if (await hash(content)!==pending.contentHash) throw new Error('批次文件已变，请保留现场。');
      if(!finished) await rename(pending.file,archived);
      await replaceJson(stateFile(browser),next);
      return {...result,locked:false,after:totals(after)};
    });
  }
  async function restore(file) {
    return locked(async()=>{
      const data=await bytes(file);
      const backup=await openBackup(data,await key());
      const nodes=readCurrent(backup.tree);
      let skipped=0;
      function copy(items) {
        return items.flatMap(n=>{
          if(n.children) return [{title:n.title,children:copy(n.children)}];
          if(!n.url || /[\s"<>]/.test(n.url)) {skipped++;return [];}
          return [n];
        });
      }
      const tree=copy(nodes);
      const digest=await hash(packed(backup));
      const folder='书签桥 · 恢复 '+digest.slice(0,12);
      const output=join(root,'Restore-'+digest.slice(0,12)+'.html');
      if (!totals(tree).books) throw new Error('没有可恢复的 HTTP(S) 书签。');
      const html=nativeFile(tree,folder);
      if (packed(parseBookmarkHtml(html)[0].children[0].children)!==packed(tree)) throw new Error('恢复文件回读不一致。');
      try {await save(output,html);} catch(e) {
        if(e.code!=='EEXIST'||(await bytes(output)).toString('utf8')!==html) throw e;
      }
      return {output,folder,skipped,restored:totals(tree),message:'仅生成副本，请在全新未登录的配置中核对，勿导入原配置。'};
    });
  }
  return {init,scope,publish,inspect,prepare,issue,verify,restore};
}

if(process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  process.umask(0o077);
  const [command,...args]=process.argv.slice(2), commands=workspace();
  try {
    if(!Object.hasOwn(commands,command) || args.length!==commands[command].length) throw new Error('用法与操作顺序请见 docs/mac-sync.md。');
    const result=await commands[command](...args);
    console.log(JSON.stringify(result,null,2));
    if(result.ok===false) process.exitCode=2;
  } catch (e) {
    console.error(e.code ? '本次操作未完成，文件状态异常 '+e.code : e.message);
    process.exitCode=1;
  }
}
