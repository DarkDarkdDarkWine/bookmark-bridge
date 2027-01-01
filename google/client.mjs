import {syncDrive} from './compact.mjs';
import {createRuntime,change,demoTree,isReady,pendingCount} from './client-core.mjs';
import {check,digest,importKey,materialize,encrypt,decrypt,seedName} from './engine.mjs';
import {readPair,createDrive} from './gdrive.mjs';
import {parseBookmarkHtml} from './audit-html.mjs';
import {empty,readStore,writeStore,exclusive,initialFiles,readBackup} from './store.mjs';

// 将配对文件绑定到此部署和库类型。切换测试标记或替换地址摘要后不能继续上传。
const pairDomain=s=>'google/pair/'+(s.sandbox?'test/':'main/')+s.urlDigest;
async function driveFor(s) {
  check(typeof s.sandbox==='boolean',change);
  const pair=await decrypt(s.key,s.pair,pairDomain(s));
  check(await digest(pair.url)===s.urlDigest,change);
  return createDrive({pair,sandbox:s.sandbox===true});
}
const {getState,preview,add,sync,nativeAction,backup,save,view,clearCache}=createRuntime(driveFor);
export {getState,preview,add,sync,nativeAction,backup};
export function lock() {
  return exclusive(async()=>{
    const s=await readStore();
    check(!s?.native,'请先在原生书签设置里停用双向同步，再断开连接。');
    if(s?.sandbox===true) {
      check(!pendingCount(s.data),'联机测试还有未上传的记录，请先同步后退出。');
      // 清除本机测试库和授权。保留新版本标识，阻止旧登录流程写回。
      const next={tag:crypto.randomUUID()};
      await writeStore(next);
      return view(next);
    }
    clearCache();
    // 正式库仅保留加密缓存和配对地址的摘要，退出示例则恢复进入前的断开状态。
    const next=s?.demo?{...s.previous,tag:crypto.randomUUID()}:
      {data:s?.data,urlDigest:s?.urlDigest,tag:crypto.randomUUID()};
    await writeStore(next);
    return view(next);
  });
}
async function setupFiles(key,file) {
  if(!file)return {};
  check(file.size>0&&file.size<=64*1024*1024,'文件为空或超过 64 MiB。');
  const text=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());
  if(/\.bbcloud$/i.test(file.name))return readBackup(key,text);
  const all=parseBookmarkHtml(text);
  return initialFiles(key,all.length===1&&all[0].title==='书签栏'?all[0].children:all);
}
export async function setup({pair:pairFile,key:file,seed:source,demo=false,sandbox=false}) {
  const prev=await readStore();
  check(!isReady(prev),'已连接，请先断开本机登录。');
  check(typeof sandbox==='boolean','联机测试设置无效。');
  if(sandbox) {
    check(!demo,'联机测试不能与本机示例同时启用。');
    check(!prev?.data,'本机已有加密缓存，请在未配置的浏览器中使用联机测试。');
    check(source===undefined,'联机测试不接受初始文件。');
  }
  const checkStart=async()=>{
    const current=await readStore();
    check(!isReady(current)&&current?.tag===prev?.tag,change);
  };
  if(demo)return {seedSummary:'本机示例不会连接 Google Drive。',complete:()=>exclusive(async()=>{
    await checkStart();
    const key=await importKey(crypto.getRandomValues(new Uint8Array(32)));
    const data={...empty(),files:await initialFiles(key,demoTree)};
    return view(await save({key,demo:true,previous:prev},data));
  })};
  const pair=await readPair(pairFile);
  const urlDigest=await digest(pair.url);
  check(!prev?.data||(!source&&prev.urlDigest===urlDigest),'已有本机加密缓存，请使用原 Google Drive 配对地址连接并留空初始文件。');
  check(file?.size===32,'请选择原有的 32 字节 Mac.key。');
  const bytes=new Uint8Array(await file.arrayBuffer());
  const key=await importKey(bytes).finally(()=>bytes.fill(0));
  const files=prev?.data?.files??await setupFiles(key,source);
  let seedSummary=sandbox?'仅连接 Google Drive 独立测试库。首次建库将上传 7 条加密示例书签。':'仅连接现有的 Google Drive 收藏库。';
  if(Object.keys(files).length) {
    const model=await materialize(key,files);
    const books=new Set([...model.index.values()].filter(r=>r.node.url).map(r=>r.node.id)).size;
    seedSummary=prev?.data?'将本机收藏库重新连接到 Google Drive，含 '+books+' 条书签。':
      '将用 '+books+' 条书签初始化空的 Google Drive 专用文件夹。已有收藏库时不会覆盖。';
  }
  const s={key,urlDigest,sandbox,data:prev?.data??{...empty(),files}};
  s.pair=await encrypt(key,pair,pairDomain(s));
  // 确认预览之前只校验本地输入，不向 Google 发送请求，也不保存配对文件。
  return {seedSummary,complete:()=>exclusive(async()=>{
    await checkStart();
    const remote=await driveFor(s);
    let live=false;
    try {
      // 多端同时首登时，只有一个条件写入能成功。其他端直接加入先建成的测试库。
      let createdSeed;
      let catalogue=await remote.catalogue();
      if(sandbox&&!catalogue.snapshot?.revision&&!catalogue.items.length) {
        const initial=await initialFiles(key,demoTree);
        if(catalogue.snapshot) {
          try {
            const data=await syncDrive({...s.data,files:initial},key,remote,{catalogue,sandbox,joining:true});
            return view(await save(s,data));
          }catch(e) {
            catalogue=await remote.catalogue();
            if(!catalogue.snapshot?.revision)throw e;
          }
        }else {
          if((await remote.put(seedName,initial[seedName])).created)createdSeed=initial[seedName];
          catalogue=undefined;
        }
      }
      const data=await syncDrive(s.data,key,remote,{
        catalogue,sandbox,persist:()=>writeStore(s),
        joining:!prev?.data,
        checkpoint:async partial=>{
          await save(s,{...s.data,...partial});live=true;
        }
      });
      check(!createdSeed||data.files[seedName]===createdSeed,'联机测试初始库回读不一致。');
      return view(await save(s,data));
    }catch(e) {
      if(!live) throw e;
      s.data.error=e.message;
      return view(await save(s,s.data));
    }
  })};
}
