import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {buildCloud} from '../build-cloud.mjs';

// 为每一端提供独立的内存 IndexedDB，模拟跨标签 Web Lock 和微软响应。
// 所有输入都是合成数据。任何未列入的网络请求直接失败。
export function simulation(t) {
  const oldFetch=globalThis.fetch,devices=new Map(),cloud=new Map(),stats={writes:0,requests:0};
  let device='edge',last=Promise.resolve(),offline=false;
  const markers=new Map();
  let changes=Promise.resolve();
  const locks={request:(name,fn)=>{
    if(name==='bookmark-bridge-direct-consent')return changes=changes.catch(()=>{}).then(fn);
    return last=last.catch(()=>{}).then(fn);
  }};
  const previousLocks=Object.getOwnPropertyDescriptor(navigator,'locks');
  const previousDb=Object.getOwnPropertyDescriptor(globalThis,'indexedDB');
  Object.defineProperty(navigator,'locks',{configurable:true,value:locks});
  Object.defineProperty(globalThis,'indexedDB',{configurable:true,value:{open:()=>{
    const label=device;
    const r={result:{close(){},transaction(){
      const tx={objectStore(){return {
        get(key){return {result:structuredClone((key==='consent'?markers:devices).get(label))};},
        put(value,key){(key==='consent'?markers:devices).set(label,structuredClone(value));return {result:key};}
      };}};
      queueMicrotask(()=>tx.oncomplete());
      return tx;
    }}};
    queueMicrotask(()=>r.onsuccess());
    return r;
  }}});
  t.after(()=>{
    globalThis.fetch=oldFetch;
    if (previousLocks) Object.defineProperty(navigator,'locks',previousLocks);else delete navigator.locks;
    if (previousDb) Object.defineProperty(globalThis,'indexedDB',previousDb);else delete globalThis.indexedDB;
  });
  const fields=(id,item)=>({id,name:item.name,size:item.text.length,file:{},eTag:'test-1'});
  globalThis.fetch=async(raw,options)=>{
    stats.requests++;
    if(offline)throw Error('test offline');
    const url=new URL(raw),path=url.pathname;
    if(url.host==='login.microsoftonline.com'){
      if(path.endsWith('/devicecode'))return Response.json({device_code:'sim-device',user_code:'sim-user',
        verification_uri:'https://www.microsoft.com/devicelogin',interval:1,expires_in:600});
      if(path.endsWith('/token'))return Response.json({access_token:'synthetic-access',refresh_token:'synthetic-renew',expires_in:3600});
    }
    if(url.host==='test.files.1drv.com') {
      assert(!options.headers?.Authorization);
      return new Response(cloud.get(path.slice(1)).text);
    }
    assert.equal(url.host,'graph.microsoft.com');
    if(path.endsWith('/children'))return Response.json({value:[...cloud].map(([id,d])=>fields(id,d))});
    if(options.method==='PUT'){
      const name=path.split('/').at(-2).slice(0,-1),id=name.slice(3,-5);
      assert(!cloud.has(id));
      assert(!options.body.includes('example.org'));
      const item={name,text:options.body};
      cloud.set(id,item);stats.writes++;
      return Response.json(fields(id,item),{status:201});
    }
    const id=path.split('/').at(-1);
    assert(cloud.has(id));
    return Response.json({...fields(id,cloud.get(id)),'@microsoft.graph.downloadUrl':'https://test.files.1drv.com/'+id});
  };
  return {stats,devices,cloud,choose:name=>{device=name;},network:enabled=>{offline=!enabled;}};
}
export const config=()=>({clientId:'12345678-1234-1234-1234-123456789012',
  key:new File([new Uint8Array(32)],'Test.key')});
export async function setupClient(t,variant) {
  const dir=await mkdtemp(join(tmpdir(),'bridge-app-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await buildCloud(dir);
  return import(pathToFileURL(join(dir,variant,'client.mjs')).href);
}
