import {check,importKey,plan,materialize,encrypt,decrypt,seedName} from './engine.mjs';
import {createGraph} from './graph.mjs';
import {parseBookmarkHtml} from './audit-html.mjs';
import {empty,readStore,writeStore,exclusive,initialFiles,stageLocal,reconcile,backupText,readBackup} from './store.mjs';

const isReady=state=>!!(state?.key&&state?.data);
const pendingCount=data=>Object.keys(data.files).filter(name=>!data.confirmed[name]).length;
const change='本机配置已变化，请刷新收藏页。';
function graphFor(session,persist) {
  return createGraph({
    sandbox:session.sandbox===true,
    getAuth:async()=>session.auth?await decrypt(session.key,session.auth,'auth'):undefined,
    saveAuth:async auth=>{
      session.auth=await encrypt(session.key,auth,'auth');
      await persist(session);
    }
  });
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
    backupCount:Object.keys(s.data.files).length,conflicts:issues.length+disputes.length,issues,trash,disputes,
    cloud:s.demo?'saved':pending?'pending':s.data.error?'offline':'saved',
    message:s.demo?'示例只保存在当前浏览器，不会上传。':s.data.error||(pending?'有 '+pending+' 条加密记录在本机等待上传。':''),
    lastSuccess:s.data.lastSuccess};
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
export function sync({background=false}={}) {
  return exclusive(async()=>{
    const s=await readStore();
    if(!isReady(s)||s.demo)return view(s);
    if(background&&Date.now()-s.data.lastSuccess<45000&&!pendingCount(s.data))return view(s);
    try {
      const data=await reconcile(s.data,s.key,graphFor(s,writeStore));
      if(Object.keys(data.files).length!==Object.keys(s.data.files).length)s.tag=crypto.randomUUID();
      s.data=data;
      await writeStore(s);
    } catch (e) {
      s.data.error=e instanceof TypeError?'连接未完成，已保留本机副本。':e.message||'同步暂不可用。';
      await writeStore(s);
    }
    return view(s);
  });
}
export function lock() {
  return exclusive(async()=>{
    const s=await readStore();
    if(s?.sandbox===true) {
      check(!pendingCount(s.data),'联机测试还有未上传的记录，请先同步后退出。');
      // 清除本机测试库和授权。保留新版本标识，阻止旧登录流程写回。
      const next={tag:crypto.randomUUID()};
      await writeStore(next);
      return view(next);
    }
    cached=undefined;
    // 示例隔离；退出示例后回到之前的断开状态。绝不把示例交给 OneDrive。
    const next=s?.demo?s.previous||{}:{data:s?.data,clientId:s?.clientId,tag:crypto.randomUUID()};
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
export async function setup({clientId,key:file,seed:source,demo=false,sandbox=false}) {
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
  if(demo)return {complete:()=>exclusive(async()=>{
    await checkStart();
    const key=await importKey(crypto.getRandomValues(new Uint8Array(32)));
    const data={...empty(),files:await initialFiles(key,demoTree)};
    return view(await save({key,demo:true,previous:prev},data));
  })};
  check(file?.size===32,'请选择原有的 32 字节 Mac.key。');
  const bytes=new Uint8Array(await file.arrayBuffer());
  const key=await importKey(bytes).finally(()=>bytes.fill(0));
  check(!prev?.data||(!source&&prev.clientId===clientId),'已有本机加密缓存，请使用原应用 ID 连接并留空初始文件。');
  const files=prev?.data?.files??await setupFiles(key,source);
  let seedSummary=sandbox?'仅连接 OneDrive 独立测试库。首次建库将上传 7 条加密示例书签。':'仅连接现有的 OneDrive 收藏库。';
  if(Object.keys(files).length) {
    const model=await materialize(key,files);
    const books=new Set([...model.index.values()].filter(r=>r.node.url).map(r=>r.node.id)).size;
    seedSummary=prev?.data?'重新连接本机收藏库，含 '+books+' 条书签。':
      '将用 '+books+' 条书签初始化空的 OneDrive 专用文件夹。已有收藏库时不会覆盖。';
  }
  const s={key,clientId,sandbox,data:prev?.data??{...empty(),files}};
  let live=false;
  const remote=graphFor(s,async state=>{if(live)await writeStore(state);});
  const login=await remote.begin(clientId);
  return {code:login.code,url:login.url,seedSummary,complete:async()=>{
    await login.complete();
    return exclusive(async()=>{
      await checkStart();
      check(s.auth,'没有取得有效授权。');
      try {
        // 多端同时首登时，只有一个条件写入能成功。其他端直接加入先建成的测试库。
        let createdSeed;
        if(sandbox&&!(await remote.list()).length) {
          const initial=await initialFiles(key,demoTree);
          if((await remote.put(seedName,initial[seedName])).created) createdSeed=initial[seedName];
        }
        const data=await reconcile(s.data,key,remote,{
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
    });
  }};
}
