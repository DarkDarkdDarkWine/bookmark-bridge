import {createRuntime,change,demoTree,isReady,pendingCount} from './client-core.mjs';
import {empty,readStore,writeStore,exclusive,initialFiles,readBackup} from './store.mjs';
import {check,digest,importKey,materialize} from './engine.mjs';
import {syncDrive,prepareFirst} from './compact.mjs';
import {initialNative} from './native.mjs';
import {createAppDrive} from './drive.mjs';
import {createAccess} from './identity.mjs';

const access=createAccess();
const mismatch='Google 账号或应用数据已变化。请使用原账号并检查云端数据，未创建新库。';
const random=()=>crypto.getRandomValues(new Uint8Array(32));
const fingerprint=(account,vault)=>digest(JSON.stringify([account.id,vault.id,Array.from(vault.key)]));
async function openVerified(session,s) {
  const remote=createAppDrive({...session,knownId:s.pair.id});
  const account=await session.account();
  const vault=await remote.open();
  try {
    check(vault&&s.urlDigest===await fingerprint(account,vault),mismatch);
    return remote;
  } finally {vault?.key.fill(0);}
}
async function driveFor(s) {
  return openVerified(await access.authorize(false,s),s);
}
const {getState,preview,add,sync,nativeAction,backup,setPaused,save,view,clearCache}=createRuntime(driveFor,{allowPause:true});
export {getState,preview,add,sync,nativeAction,backup,setPaused};

function count(tree) {
  let books=0,folders=0;
  function visit(nodes) {
    for(const node of nodes) {
      if(node.children){folders++;visit(node.children);}
      else books++;
    }
  }
  visit(tree);
  return books+' 条书签、'+folders+' 个文件夹';
}
export async function setup({demo=false}={}) {
  const prev=await readStore();
  check(!isReady(prev),'请先断开本机连接。');
  const unchanged=async()=>{
    const current=await readStore();
    check(!isReady(current)&&current?.tag===prev?.tag,change);
  };
  if(demo)return {complete:()=>exclusive(async()=>{
    await unchanged();
    const key=await importKey(random());
    const data={...empty(),files:await initialFiles(key,demoTree)};
    return view(await save({key,demo:true,previous:prev},data));
  })};

  const session=await access.authorize(true);
  const account=await session.account();
  const accountDigest=await digest(JSON.stringify(['bookmark-bridge/setup/1',account.id]));
  if(prev?.setupIntent)check(prev.setupIntent.accountDigest===accountDigest,mismatch);
  const remote=createAppDrive(session);
  const vault=await remote.open(prev?.setupIntent);
  // POST 前只保存账号摘要和两枚预分配 ID。未收到回执时，重启后仍可核对同一份文件。
  async function remember({id,next}) {
    const tag=crypto.randomUUID(),setupIntent={accountDigest,id,next};
    await writeStore({tag,setupIntent});
    const saved=await readStore();
    check(saved?.tag===tag&&saved.setupIntent?.accountDigest===accountDigest&&
      saved.setupIntent.id===id&&saved.setupIntent.next===next,change);
  }
  const raw=vault?.key??random();
  try {
    const key=await importKey(raw);
    if(prev?.data)check(vault&&prev.urlDigest===await fingerprint(account,vault),mismatch);
    const cat=vault?await remote.catalogue():null;
    const creating=!cat?.snapshot.revision;
    check(!creating||!prev?.data,mismatch);
    let forest,data,summary;
    if(creating) {
      forest=await initialNative(globalThis.chrome.bookmarks);
      check(forest.tree.length,'云端和本机均为空。请先在有书签的浏览器中连接。');
      data={...empty(),files:await initialFiles(key,forest.tree)};
      await prepareFirst(key,data.files,false);
      summary='云端尚无快照。确认后会上传本机的 '+count(forest.tree)+'，包括文件夹、顺序和完整网址。';
    }else {
      // 加入现有库只下载，绝不把本机不同的树合并到云端。
      const downloaded=await syncDrive(empty(),key,remote,{catalogue:cat,joining:true});
      const model=await materialize(key,downloaded.files);
      data=prev?.data??downloaded;
      summary='已找到云端的 '+count(model.tree)+'。'+(prev?.data?'确认后恢复本机缓存同步，含 '+pendingCount(data)+' 条待上传记录。':'确认后在收藏页显示，不覆盖本机书签。');
    }
    const seedSummary='Google 账号 '+account.email+'。'+summary+' 原生同步需另行预览启用。';
    let consumed=false;
    return {seedSummary,creating,cancel(){consumed=true;raw.fill(0);},complete:()=>exclusive(async()=>{
      check(!consumed,change);
      consumed=true;
      try {
        await unchanged();
        check((await session.account()).id===account.id,mismatch);
        if(creating)check(JSON.stringify(forest)===JSON.stringify(await initialNative(globalThis.chrome.bookmarks)),
          '预览后原生书签已变化，请重新核对。');
        const live=vault??await remote.create(raw,remember);
        try {
          const urlDigest=await fingerprint(account,live);
          const current=await remote.catalogue();
          check(cat?JSON.stringify(current.snapshot)===JSON.stringify(cat.snapshot):current.snapshot.revision===0,'云端快照已变化，请重新预览。');
          if(creating)data=await syncDrive(data,key,remote,{catalogue:current,joining:true});
          const s={key,urlDigest,sandbox:false,pair:{id:live.id},data};
          if(prev?.previousNative)Object.assign(s,{previousNative:prev.previousNative,nativeKeep:prev.nativeKeep});
          await session.remember?.(s);
          return view(await save(s,data));
        } finally {live.key.fill(0);}
      } finally {raw.fill(0);}
    })};
  } catch(e) {raw.fill(0);throw e;}
}

export async function reauthorize() {
  await exclusive(async()=>{
    const s=await readStore();
    check(isReady(s)&&!s.demo,change);
    check(!s.paused,'同步已暂停，请先恢复同步再重新授权。');
    const session=await access.authorize(true);
    await openVerified(session,s);
    if(session.remember){
      await session.remember(s);
      await save(s,s.data);
    }
  });
  return sync();
}
export function lock() {
  return exclusive(async()=>{
    const s=await readStore();
    check(isReady(s),change);
    if(s.paused)check(!pendingCount(s.data),'尚有未上传记录。请恢复同步后再断开。若要舍弃这些记录，请先导出备份，再确认清除本机数据。');
    check(!s.native,'请先在原生书签设置中停用双向同步，再断开连接。');
    if(!s.demo)check(!pendingCount(s.data),'尚有未上传记录，请先同步，或备份后再处理。');
    const next=s.demo?{...s.previous}:{data:s.data,urlDigest:s.urlDigest,previousNative:s.previousNative,nativeKeep:s.nativeKeep};
    next.tag=crypto.randomUUID();
    await writeStore(next);
    clearCache();
    if(!s.demo&&!s.paused&&!s.authorization)await access.authorize(false).then(session=>session.forget()).catch(()=>{});
    return view(next);
  });
}
export async function forgetLocal(confirmPending=false,token) {
  // 确认框可能跨越另一个标签页中的编辑、重连或切换账号，不可沿用旧确认清除新缓存。
  const expected=token??(await readStore())?.tag;
  return exclusive(async()=>{
    const s=await readStore();
    check(expected&&s?.tag===expected&&s.data&&!s.demo,change);
    check(!isReady(s)||s.paused===true,'请先暂停同步再清除本机数据。');
    check((!s.paused&&!pendingCount(s.data))||confirmPending===true,
      '清除会舍弃未上传记录及本机写前备份，请先导出备份并明确确认。');
    const next={tag:crypto.randomUUID()};
    await writeStore(next);
    clearCache();
    await access.clear?.();
    return view(next);
  });
}

// 将当前库的写前备份解成标准 HTML，可在隔离配置中查看、选择性恢复。
export async function exportBackup(file) {
  const s=await readStore();
  check(isReady(s)&&!s.demo&&file?.size>0&&file.size<=64*1024*1024,'请选择本库的备份，最大 64 MiB。');
  const files=await readBackup(s.key,await file.text());
  const {tree}=await materialize(s.key,files);
  const escape=value=>value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
  const html=items=>'<DL><p>\n'+items.map(n=>n.children?
    '<DT><H3>'+escape(n.title)+'</H3>\n'+html(n.children):
    '<DT><A HREF="'+escape(n.url)+'">'+escape(n.title)+'</A>\n').join('')+'</DL><p>\n';
  return new Blob(['<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<meta charset="utf-8">\n<title>Bookmarks</title>\n<h1>Bookmarks</h1>\n',html(tree)],{type:'text/html'});
}
