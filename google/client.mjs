import {syncDrive} from './compact.mjs';
import {keepBaselines,collect,project,previewBinding,activate,stopBinding,reviewBatch,beforeFiles} from './native.mjs';
import {selfCheck} from './native-check.mjs';
import {check,digest,importKey,plan,materialize,encrypt,decrypt,seedName} from './engine.mjs';
import {readPair,createDrive} from './gdrive.mjs';
import {parseBookmarkHtml} from './audit-html.mjs';
import {empty,readStore,writeStore,exclusive,initialFiles,stageLocal,backupText,readBackup} from './store.mjs';

const isReady=state=>!!(state?.key&&state?.data&&(state.demo||state.pair));
const pendingCount=data=>Object.keys(data.files).filter(name=>!data.confirmed[name]).length;
const change='本机配置已变化，请刷新收藏页。';
// 将配对文件绑定到此部署和库类型。切换测试标记或替换地址摘要后不能继续上传。
const pairDomain=s=>'google/pair/'+(s.sandbox?'test/':'main/')+s.urlDigest;
async function driveFor(s) {
  check(typeof s.sandbox==='boolean',change);
  const pair=await decrypt(s.key,s.pair,pairDomain(s));
  check(await digest(pair.url)===s.urlDigest,change);
  return createDrive({pair,sandbox:s.sandbox===true});
}
let cached;
async function modelFor(s) {
  check(isReady(s),change);
  if(cached?.tag!==s.tag) cached={tag:s.tag,model:await materialize(s.key,s.data.files)};
  return cached.model;
}
async function view(s) {
  if(!isReady(s)) {
    cached=undefined;
    return {setup:true,locked:!!s?.data,sandbox:false,tree:[],recent:[],trash:[],disputes:[]};
  }
  const {tree,revision,recent,issues,updatedAt,trash,disputes}=await modelFor(s);
  const pending=pendingCount(s.data);
  return {setup:false,locked:false,demo:!!s.demo,sandbox:s.sandbox===true,revision,tree,recent,updatedAt,
    snapshotRevision:s.data.head?.revision??0,backupCount:Object.keys(s.data.files).length,conflicts:issues.length+disputes.length,issues,trash,disputes,
    cloud:s.demo?'saved':s.native?.error?'attention':pending?'pending':s.data.error?'offline':'saved',
    message:s.demo?'示例只保存在当前浏览器，不会上传。':s.data.error||(pending?'有 '+pending+' 条加密记录在本机等待上传。':''),
    native:!!s.native,nativeError:s.native?.error||'',nativeReview:!!s.native?.review,
    nativeBackup:!!(s.native?.backup||s.previousNative),lastSuccess:s.data.lastSuccess};
}
export async function getState() {return view(await readStore());}
export async function preview(input) {
  return plan(await modelFor(await readStore()),input);
}
async function save(s,data) {
  s.data=data;
  s.tag=crypto.randomUUID();
  await writeStore(s);
  const read=await readStore();
  check(read?.tag===s.tag&&read.key?.type==='secret'&&!read.key.extractable,change);
  return read;
}
export async function add(input) {
  const next=await exclusive(async()=>{
    const s=await readStore();
    check(isReady(s),change);
    const data=await stageLocal(s.data,s.key,input);
    return await view(await save(s,data));
  });
  // 调用方立即得到已保存的本地内容，无需等网络。若页面关闭，后台定时器会继续投递。
  if(!next.demo)void sync().catch(()=>{});
  return next;
}
const bookmarks=()=>globalThis.chrome?.bookmarks;
function nativeFailure(s,e) {
  // 不把浏览器抛出的含私密网址的英文异常写进状态。
  const message=e?.message??'';
  s.native.error=/^[一-鿿]/.test(message)?message:'原生写入未完成。请检查书签权限并核对本机备份。';
}
async function runSync(s,{background=false,event=false,approved}={}) {
  if(!isReady(s)||s.demo||event&&!s.native)return view(s);
  const native=s.native&&s.sandbox===false;
  if(native) {
    try {
      await collect(s,bookmarks(),writeStore,approved);
      delete s.native.error;
    }catch(e) {
      nativeFailure(s,e);
      await writeStore(s);
      return view(s);
    }
  }
  const needed=pendingCount(s.data)||s.data.error||Date.now()-s.data.lastSuccess>=45000;
  if(!background||needed) {
    try {
      const data=await syncDrive(s.data,s.key,await driveFor(s),{
        sandbox:s.sandbox===true,persist:()=>writeStore(s)
      });
      await keepBaselines(s,data);
      if(JSON.stringify(Object.keys(data.files).sort())!==JSON.stringify(Object.keys(s.data.files).sort()))s.tag=crypto.randomUUID();
      s.data=data;
    } catch (e) {
      s.data.error=e instanceof TypeError?'连接未完成，已保留本机副本。':e.message||'同步暂不可用。';
    }
    await writeStore(s);
  }
  if(native&&!s.data.error&&!pendingCount(s.data)) {
    try {await project(s,bookmarks(),writeStore,approved);}
    catch(e){nativeFailure(s,e);}
    await writeStore(s);
  }
  return view(s);
}
export function sync(options={}) {
  return exclusive(async()=>runSync(await readStore(),options));
}
export function nativeAction(action,token) {
  return exclusive(async()=>{
    const s=await readStore();
    check(isReady(s)&&!s.demo&&!s.sandbox,change);
    if(action==='test') {
      check(!s.native,'自检仅在关联前可用。');
      return selfCheck(bookmarks());
    }
    if(action==='preview'||action==='activate') {
      check(!s.native,change);
      await runSync(s);
      if(action==='preview') {
        const {info,blocked,token}=await previewBinding(s,bookmarks());
        return {info,blocked,token};
      }
      await activate(s,bookmarks(),token,writeStore);
      return runSync(s,{background:true});
    }
    if(action==='backup')return new Blob([await backupText(s.key,beforeFiles(s))],{type:'application/octet-stream'});
    check(s.native,change);
    if(action==='stop') {
      await stopBinding(s,writeStore);
      return view(s);
    }
    if(action==='review')return reviewBatch(s,bookmarks());
    check(action==='approve'&&token&&token===s.native.review?.token,change);
    return runSync(s,{approved:token});
  });
}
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
    cached=undefined;
    // 正式库仅保留加密缓存和配对地址的摘要，退出示例则恢复进入前的断开状态。
    const next=s?.demo?{...s.previous,tag:crypto.randomUUID()}:
      {data:s?.data,urlDigest:s?.urlDigest,tag:crypto.randomUUID()};
    await writeStore(next);
    return view(next);
  });
}
export async function backup() {
  const s=await readStore();
  check(isReady(s)&&!s.demo,change);
  check(!s.sandbox,'联机测试库不支持导出备份。');
  return new Blob([await backupText(s.key,s.data.files)],{type:'application/octet-stream'});
}
const demoTree=[
  {title:'设计与灵感',children:[
    {title:'界面设计指南',url:'https://design.example.com/guides'},
    {title:'颜色工具箱',url:'https://color.example.org/'},
    {title:'排版手册',url:'https://type.example.net/book'}]},
  {title:'开发工具',children:[{title:'示例文档',url:'https://docs.example.com/'},
    {title:'项目看板',url:'https://board.example.net/'},
    {title:'参考资料',children:[{title:'接口目录',url:'https://api.example.org/guide'}]}]},
  {title:'稍后阅读',children:[{title:'周末阅读清单',url:'https://read.example.org/week'}]}
];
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
