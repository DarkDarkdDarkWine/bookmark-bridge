import {access,exclusive,readStore,writeStore} from './store.mjs';

// 停用标记单独存放。定时器、书签事件和新页面可以先读标记，停用时完全不取密钥或书签。
const unavailable='本机同意已撤回或发生变化，请重新打开书签桥。';
const marker=()=>access('readonly',s=>s.get('consent'));
const changeLock=fn=>navigator.locks.request('bookmark-bridge-direct-consent',fn);
const channel=new BroadcastChannel(import.meta.url);
channel.unref?.();
const keys=new WeakMap();
const listeners=new Set();
let controller=new AbortController();
function invalidate() {
  controller.abort(Error(unavailable));
  controller=new AbortController();
  for(const refresh of listeners)refresh();
}
channel.onmessage=invalidate;
export function onConsentChange(refresh){listeners.add(refresh);}
export function checkKey(key){keys.get(key)?.throwIfAborted();}
function stopped(status) {
  return {setup:true,withdrawn:true,cleared:status.cleared===true,clearToken:status.id,
    tree:[],recent:[],trash:[],disputes:[]};
}
async function publish(withdrawn,cleared=false) {
  const status={id:crypto.randomUUID(),withdrawn,cleared};
  await access('readwrite',s=>s.put(status,'consent'));
  channel.postMessage('changed');
  invalidate();
  return status;
}
// 此锁与长时间持有的同步锁分开，撤回不必等待慢请求或浏览器授权窗口。
export function withdrawConsent() {
  return changeLock(async()=>{
    const current=await marker();
    return stopped(current?.withdrawn?current:await publish(true));
  });
}
function requireCurrent(status,id) {
  if(!id||!status?.withdrawn||status.id!==id)throw Error(unavailable);
}
export function renewConsent(id) {
  return exclusive(()=>changeLock(async()=>{
    requireCurrent(await marker(),id);
    const state=await readStore();
    if(state?.data&&state.key&&state.pair&&!state.demo) {
      state.paused=true;
      state.pauseId=crypto.randomUUID();
      state.tag=crypto.randomUUID();
      if(state.native?.review) {
        delete state.native.review;
        delete state.native.error;
      }
      await writeStore(state);
    }
    await publish(false);
  }));
}
export function clearWithdrawn(id,discard,clearTokens) {
  return exclusive(()=>changeLock(async()=>{
    requireCurrent(await marker(),id);
    if(discard!==true)throw Error('清除会舍弃未上传记录及本机写前备份，请另行确认。');
    await clearTokens?.();
    await writeStore({tag:crypto.randomUUID()});
    return stopped(await publish(true,true));
  }));
}

// 每次调用固定同意版本。撤回后即便马上重新同意，旧页面的请求、预览和排队写入仍会失效。
export async function withConsent(run,allowStopped=false) {
  const {signal}=controller;
  const start=await marker();
  if(start!==undefined&&start?.withdrawn!==false) {
    if(allowStopped&&start?.withdrawn===true)return stopped(start);
    throw Error(unavailable);
  }
  signal.throwIfAborted();
  async function check() {
    signal.throwIfAborted();
    const current=await marker();
    if(current?.id!==start?.id||current?.withdrawn)throw Error(unavailable);
    signal.throwIfAborted();
  }
  function track(key) {
    signal.throwIfAborted();
    if(key)keys.set(key,signal);
    return key;
  }
  const bookmarks={};
  for(const action of ['getTree','create','move','update','remove']) {
    bookmarks[action]=async(...args)=>{
      await check();
      const result=await globalThis.chrome.bookmarks[action](...args);
      await check();
      return result;
    };
  }
  const permit={id:start?.id,signal,check,track,bookmarks,
    readStore:()=>changeLock(async()=>{
      await check();
      const state=await readStore();
      track(state?.key);
      return state;
    }),
    writeStore:state=>changeLock(async()=>{await check();await writeStore(state);})
  };
  try {
    const value=await run(permit);
    await check();
    return value;
  } catch(e) {
    // 将被中止的请求或解密统一报告为同意状态变化，避免误报网络故障或密钥损坏。
    signal.throwIfAborted();
    throw e;
  }
}
