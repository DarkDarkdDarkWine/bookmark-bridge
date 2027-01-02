import {syncDrive} from './compact.mjs';
import {keepBaselines,collect,project,previewBinding,activate,stopBinding,reviewBatch,beforeFiles} from './native.mjs';
import {selfCheck} from './native-check.mjs';
import {check,plan,materialize} from './engine.mjs';
import {readStore as readDefault,writeStore as writeDefault,exclusive,stageLocal,backupText} from './store.mjs';

export const isReady=state=>!!(state?.key&&state?.data&&(state.demo||state.pair));
export const pendingCount=data=>Object.keys(data.files).filter(name=>!data.confirmed[name]).length;
export const change='本机配置已变化，请刷新收藏页。';
export const demoTree=[
  {title:'设计与灵感',children:[
    {title:'界面设计指南',url:'https://design.example.com/guides'},
    {title:'颜色工具箱',url:'https://color.example.org/'},
    {title:'排版手册',url:'https://type.example.net/book'}]},
  {title:'开发工具',children:[{title:'示例文档',url:'https://docs.example.com/'},
    {title:'项目看板',url:'https://board.example.net/'},
    {title:'参考资料',children:[{title:'接口目录',url:'https://api.example.org/guide'}]}]},
  {title:'稍后阅读',children:[{title:'周末阅读清单',url:'https://read.example.org/week'}]}
];
// 每个连接器共享相同的写前保护、原生关联和提交逻辑，授权及初始化由调用方提供。
export function createRuntime(driveFor,{allowPause=false,permit}={}) {
  const readStore=permit?.readStore??readDefault,writeStore=permit?.writeStore??writeDefault;
  let cached;
  const paused=s=>allowPause&&s?.paused===true;
  const localStatus=s=>allowPause?{paused:paused(s),pending:s?.data?pendingCount(s.data):0,clearToken:s?.tag}:{};
  // 暂停前显示的确认信息失效，即使恢复后该批书签恰好仍相同，也需重新核对。
  const stamp=(s,token)=>allowPause&&s.pauseId&&token?s.pauseId+'.'+token:token;
  function unstamp(s,token) {
    if(!allowPause||!s.pauseId)return token;
    check(typeof token==='string'&&token.startsWith(s.pauseId+'.'),'暂停前的预览已失效，请重新核对。');
    return token.slice(s.pauseId.length+1);
  }
  async function modelFor(s) {
    check(isReady(s),change);
    if(cached?.tag!==s.tag) cached={tag:s.tag,model:await materialize(s.key,s.data.files)};
    return cached.model;
  }
  async function view(s) {
    if(!isReady(s)) {
      cached=undefined;
      return {...localStatus(s),setup:true,locked:!!s?.data,sandbox:false,tree:[],recent:[],trash:[],disputes:[]};
    }
    const {tree,revision,recent,issues,updatedAt,trash,disputes}=await modelFor(s);
    const pending=pendingCount(s.data);
    return {...localStatus(s),setup:false,locked:false,demo:!!s.demo,sandbox:s.sandbox===true,revision,tree,recent,updatedAt,
      snapshotRevision:s.data.head?.revision??0,backupCount:Object.keys(s.data.files).length,conflicts:issues.length+disputes.length,issues,trash,disputes,
      cloud:paused(s)?'paused':s.demo?'saved':s.native?.error?'attention':pending?'pending':s.data.error?'offline':'saved',
      message:paused(s)?'本机已暂停同步。'+(pending?'已保留 '+pending+' 条待上传记录。':'')+'恢复后会核对云端和已关联的原生书签。':
        s.demo?'示例只保存在当前浏览器，不会上传。':s.data.error||(pending?'有 '+pending+' 条加密记录在本机等待上传。':''),
      native:!!s.native,nativeError:s.native?.error||'',nativeReview:!!s.native?.review,
      nativeBackup:!!(s.native?.backup||s.previousNative),lastSuccess:s.data.lastSuccess};
  }
  async function getState() {return view(await readStore());}
  async function preview(input) {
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
  async function add(input) {
    const next=await exclusive(async()=>{
      const s=await readStore();
      check(isReady(s),change);
      const data=await stageLocal(s.data,s.key,input);
      return await view(await save(s,data));
    });
    // 调用方立即得到已保存的本地内容，无需等网络。若页面关闭，后台定时器会继续投递。
    if(!next.demo&&!next.paused)void sync().catch(()=>{});
    return next;
  }
  const bookmarks=()=>permit?.bookmarks??globalThis.chrome?.bookmarks;
  function nativeFailure(s,e) {
    // 不把浏览器抛出的含私密网址的英文异常写进状态。
    const message=e?.message??'';
    s.native.error=/^[一-鿿]/.test(message)?message:'原生写入未完成。请检查书签权限并核对本机备份。';
  }
  async function runSync(s,{background=false,event=false,approved}={}) {
    if(!isReady(s)||paused(s)||s.demo||event&&!s.native)return view(s);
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
    // 多个收藏页、后台事件共用限流退避。继续采集本机变更，不在此处重放 HTTP 写请求。
    if((!background||needed)&&!(s.data.retryAt>Date.now())) {
      try {
        const data=await syncDrive(s.data,s.key,await driveFor(s),{
          sandbox:s.sandbox===true,persist:()=>writeStore(s)
        });
        await keepBaselines(s,data);
        if(JSON.stringify(Object.keys(data.files).sort())!==JSON.stringify(Object.keys(s.data.files).sort()))s.tag=crypto.randomUUID();
        delete data.retryAt;
        delete data.retryCount;
        s.data=data;
      } catch (e) {
        if(Number.isFinite(e.retryAfter)) {
          const tries=Math.min(7,(s.data.retryCount||0)+1);
          s.data.retryCount=tries;
          const delay=Math.min(86400000,Math.max(e.retryAfter,30000*2**tries));
          s.data.retryAt=Date.now()+delay+Math.floor(Math.random()*1000);
        }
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
  function sync(options={}) {
    // 批量审批只能从 nativeAction 的当前预览进入，定时任务不携带确认。
    const request=allowPause?{background:options.background,event:options.event}:options;
    return exclusive(async()=>runSync(await readStore(),request));
  }
  function setPaused(value) {
    // 与后台同步、编辑和原生写入共用锁，等待已开始的操作结束后持久化，再向页面报成功。
    return exclusive(async()=>{
      const s=await readStore();
      check(allowPause&&isReady(s)&&!s.demo&&typeof value==='boolean',change);
      if(paused(s)===value)return view(s);
      s.paused=value;
      if(value) {
        s.pauseId=crypto.randomUUID();
        if(s.native?.review) {
          delete s.native.review;
          delete s.native.error;
        }
      }
      const saved=await save(s,s.data);
      return value?view(saved):runSync(saved);
    });
  }
  function nativeAction(action,token) {
    return exclusive(async()=>{
      const s=await readStore();
      check(isReady(s)&&!s.demo&&!s.sandbox,change);
      check(!paused(s)||action==='backup'||action==='stop','同步已暂停，请先恢复同步再核对原生书签。');
      if(action==='approve'||action==='activate')token=unstamp(s,token);
      if(action==='test') {
        check(!s.native,'自检仅在关联前可用。');
        return selfCheck(bookmarks());
      }
      if(action==='preview'||action==='activate') {
        check(!s.native,change);
        await runSync(s);
        if(action==='preview') {
          const {info,blocked,token}=await previewBinding(s,bookmarks());
          return {info,blocked,token:stamp(s,token)};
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
      if(action==='review') {
        const review=await reviewBatch(s,bookmarks());
        return {...review,token:stamp(s,review.token)};
      }
      check(action==='approve'&&token&&token===s.native.review?.token,change);
      return runSync(s,{approved:token});
    });
  }
  async function backup() {
    const s=await readStore();
    check(isReady(s)&&!s.demo,change);
    check(!s.sandbox,'联机测试库不支持导出备份。');
    return new Blob([await backupText(s.key,s.data.files)],{type:'application/octet-stream'});
  }
  return {getState,preview,add,sync,nativeAction,backup,setPaused,save,view,clearCache(){cached=undefined;}};
}
