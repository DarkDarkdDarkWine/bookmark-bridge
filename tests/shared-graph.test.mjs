import test from 'node:test';
import assert from 'node:assert/strict';
import {createGraph} from '../shared/public/graph.mjs';

const login='https://login.microsoftonline.com/consumers/oauth2/v2.0/';
const drive='https://graph.microsoft.com/v1.0/me/drive/';
const app=drive+'special/approot';
const clientId='10101010-1111-2222-3333-444444444444';
const name='bb-'+'a'.repeat(64)+'.json';
const text='{"v":1,"data":"示例"}';
const item={name,id:'0123!123',size:new TextEncoder().encode(text).byteLength,eTag:'"v1"',file:{}};
const url='https://example.files.1drv.com/sample?key=temporary';
const metadata={'@microsoft.graph.downloadUrl':url,...item};
const device={user_code:'USER-CODE',device_code:'test-device',verification_uri:'https://www.microsoft.com/devicelogin',expires_in:60,interval:2};
const tokens={access_token:'test-access',refresh_token:'test-refresh',expires_in:3600,token_type:'Bearer'};
const active=()=>({clientId,accessToken:tokens.access_token,refreshToken:tokens.refresh_token,expiresAt:Date.now()+3600000});
const response=(value,status=200,headers)=>Response.json(value,{status,headers});
const denied=()=>response({error:'forbidden'},403);
function fake(responses,auth=null,sandbox) {
  const log=[],saved=[];
  const graph=createGraph({sandbox,getAuth:async()=>auth,saveAuth:async value=>{auth=value;saved.push(value);},
    request:async (url,options)=>{
      log.push({url,options,headers:new Headers(options.headers)});
      const result=responses.shift();
      if(!result) throw new Error('未安排模拟响应');
      if(result instanceof Error) throw result;
      return result;
    }});
  return {graph,log,saved};
}
function clock(t) {
  let now=1000000;
  const waits=[];
  t.mock.method(Date,'now',()=>now);
  t.mock.method(globalThis,'setTimeout',(fn,ms)=>{waits.push(ms);now+=ms;queueMicrotask(fn);});
  return waits;
}
test('只在用户开始时申请个人设备代码，并按服务端节奏轮询，完成回调不返回令牌',async t=>{
  const delays=clock(t);
  const {graph,log,saved}=fake([response(device),response({error:'authorization_pending'},400),
    response({error:'slow_down'},400),response({},429,{'Retry-After':'12'}),response(tokens)]);
  assert.equal(log.length,0);
  const flow=await graph.begin(clientId);
  assert.equal(flow.code,device.user_code);assert.equal(flow.url,device.verification_uri);
  assert.equal(log.length,1);assert.equal(log[0].url,login+'devicecode');
  assert.deepEqual(Object.fromEntries(new URLSearchParams(log[0].options.body)),{
    scope:'offline_access Files.ReadWrite.AppFolder',client_id:clientId});
  assert.deepEqual(await Promise.all([flow.complete(),flow.complete()]),[undefined,undefined]);
  assert.deepEqual(delays,[2000,2000,7000,12000]);
  assert.deepEqual(saved,[active()]);
  for(const {url,options,headers} of log.slice(1)) {
    assert.equal(url,login+'token');assert.equal(options.method,'POST');
    assert.equal(headers.get('Authorization'),null);
    assert.equal(options.credentials,'omit');assert.equal(options.redirect,'error');
    assert.deepEqual(Object.fromEntries(new URLSearchParams(options.body)),{
      grant_type:'urn:ietf:params:oauth:grant-type:device_code',device_code:device.device_code,client_id:clientId});
  }
});
test('超时、拒绝或未收到刷新令牌时不保存凭据，错误不含服务端原文',async t=>{
  clock(t);
  for(const [start,token,error] of [
    [{...device,expires_in:1},response(tokens),/过期/],
    [device,response({error:'access_denied',error_description:'sensitive'},400),/取消/],
    [device,response({error:'expired_token'},400),/过期/],
    [device,response({...tokens,refresh_token:null}),/授权/],
    [device,new Error('sensitive'),/连接/]
  ]) {
    const {graph,log,saved}=fake([response(start),token]);
    const flow=await graph.begin(clientId);
    await assert.rejects(flow.complete(),e=>error.test(e.message)&&!e.message.includes('sensitive'));
    assert.equal(saved.length,0);
    if(start.expires_in===1) assert.equal(log.length,1);
  }
});
test('登录地址限定微软 HTTPS 域，拒绝伪装、非标准端口和错误的应用 ID',async()=>{
  for(const verification_uri of ['https://login.microsoftonline.com.evil.test/', 'https://user@login.microsoftonline.com/',
    'http://www.microsoft.com/devicelogin','https://microsoft.com:4545/','not-an-address']){
    const {graph,log}=fake([response({...device,verification_uri})]);
    await assert.rejects(graph.begin(clientId));
    assert.equal(log.length,1);
  }
  const {graph,log}=fake([]);
  await assert.rejects(graph.begin('not a GUID'));
  await assert.rejects(graph.list(),/授权/);
  assert.equal(log.length,0);
});
test('按页只列举应用文件夹下的协议文件，保留 etag 但不泄露预授权下载地址',async()=>{
  const next=app+'/children?$skiptoken=opaque';
  const other={...item,id:'12345',name:'bb-'+'9'.repeat(64)+'.json',eTag:undefined};
  const {graph,log}=fake([response({value:[metadata,{...item,name:'notes.json'},
    {...item,name:'bb-'+'A'.repeat(64)+'.json'},{...item,deleted:{}},{...item,remoteItem:{}},
    {...item,folder:{},file:undefined},{...item,id:'../bad'},{...item,size:-1}],
    '@odata.nextLink':next}),response({value:[other]})],active());
  assert.deepEqual(await graph.list(),[
    {id:item.id,name,size:item.size,etag:item.eTag},{id:other.id,name:other.name,size:item.size,etag:''}]);
  assert.equal(log[0].url.split('?')[0],app+'/children');
  assert.equal(log[1].url,next);
  for(const call of log) {
    assert.equal(call.headers.get('Authorization'),'Bearer test-access');
    assert.equal(call.options.redirect,'error');assert.equal(call.options.credentials,'omit');
  }
});
test('同一摘要的测试与正式文件按云端原名隔离，下载前再次核验，写入不接受外部指定前缀',async()=>{
  const trial={...metadata,id:'0123!456',name:'bb-test-'+'a'.repeat(64)+'.json',eTag:'"test"',
    '@microsoft.graph.downloadUrl':'https://my.microsoftpersonalcontent.com/test'};
  const mixed=[metadata,trial,{...trial,name:'bb-test-test-'+'a'.repeat(64)+'.json'},
    {...trial,name:'bb-test-'+'a'.repeat(63)+'.json'},{...trial,name:trial.name.toUpperCase()}];
  for (const sandbox of [undefined,false,true]) {
    const [own,other]=sandbox ? [trial,metadata] : [metadata,trial];
    const {graph,log}=fake([response({value:mixed}),response(other),response({...other,id:own.id}),
      response(own),new Response(text),response(own,201),response(other,201),response({},409)],active(),sandbox);
    assert.deepEqual(await graph.list(),[{name,id:own.id,size:own.size,etag:own.eTag}]);
    await assert.rejects(graph.get(other.id),/已变更/);
    await assert.rejects(graph.get(own.id),/已变更/);
    assert.equal(log.length,3);
    assert.equal(await graph.get(own.id),text);
    assert.equal(log[4].url,own['@microsoft.graph.downloadUrl']);
    await assert.rejects(graph.put(trial.name,text),/文件名/);
    assert.equal(log.length,5);
    assert.deepEqual(await graph.put(name,text),{created:true,id:own.id,etag:own.eTag});
    await assert.rejects(graph.put(name,text),/响应无效/);
    assert.deepEqual(await graph.put(name,text),{created:false});
    assert.equal(log.length,8);
    for (const call of log.slice(5)) {
      assert.equal(call.url,app+':/'+own.name+':/content?@microsoft.graph.conflictBehavior=fail');
      assert.equal(call.options.method,'PUT');
      assert.equal(call.headers.get('If-None-Match'),'*');
    }
  }
});
test('非布尔的测试模式配置不能隐式切换文件范围',()=>{
  for (const sandbox of [null,0,1,'false','true',{}]) {
    assert.throws(()=>fake([],active(),sandbox),/测试模式/);
  }
});
test('分页拒绝跨站、跨路径和循环链接，不向其他站点发送令牌',async()=>{
  for(const link of ['https://example.org/',drive+'root/children',
      'https://graph.microsoft.com.example.org/v1.0/me/drive/special/approot/children',
      'http://graph.microsoft.com/v1.0/me/drive/special/approot/children']) {
    const {graph,log}=fake([response({value:[],'@odata.nextLink':link})],active());
    await assert.rejects(graph.list());assert.equal(log.length,1);
  }
  const page={value:[],'@odata.nextLink':app+'/children?$skiptoken=again'};
  const {graph,log}=fake([response(page),response(page)],active());
  await assert.rejects(graph.list(),/重复/);assert.equal(log.length,2);
});
test('从 Graph 获取文件元数据，下载使用独立无 Cookie 无 Authorization 的请求',async()=>{
  for(const host of ['example.files.1drv.com','test.storage.live.com','example.livefilestore.com',
      'my.microsoftpersonalcontent.com']) {
    const target='https://'+host+'/sample?key=temporary';
    const {graph,log}=fake([response({...item,'@microsoft.graph.downloadUrl':target}),new Response(text)],active());
    assert.equal(await graph.get(item.id),text);
    assert.equal(log[0].url.split('?')[0],drive+'items/'+item.id);
    assert.equal(log[0].headers.get('Authorization'),'Bearer test-access');
    assert.equal(log[1].url,target);assert.equal(log[1].headers.get('Authorization'),null);
    assert.equal(log[1].options.credentials,'omit');assert.equal(log[1].options.referrerPolicy,'no-referrer');
    assert.equal(log[1].options.redirect,'error');assert.equal(log[1].options.cache,'no-store');
  }
});
test('拒绝文件名、标识、域名、协议、大小、编码及下载完整性异常，不泄露临时地址',async()=>{
  for(const link of ['https://extra-files.1drv.com/x','https://test.files.1drv.com.evil.test/x',
      'https://extra.my.microsoftpersonalcontent.com/x','https://my.microsoftpersonalcontent.com.evil.test/x',
      'https://evil.test@test.files.1drv.com/x','http://test.files.1drv.com/x',null]) {
    const {graph,log}=fake([response({...metadata,'@microsoft.graph.downloadUrl':link})],active());
    await assert.rejects(graph.get(item.id));assert.equal(log.length,1);
  }
  for(const bad of [{...metadata,id:'123'},{...metadata,name:'wrong.json'},{...metadata,size:4194304}]){
    const {graph,log}=fake([response(bad)],active());
    await assert.rejects(graph.get(item.id));assert.equal(log.length,1);
  }
  for(const payload of [new Response('partial'),new Response(text,{status:206}),
    new Response(text,{headers:{'Content-Length':'4194304'}}),new Response(new Uint8Array(4194304)),
    new Response(Uint8Array.of(0xff)),new Error('secret '+url)]) {
    const {graph}=fake([response(metadata),payload],active());
    await assert.rejects(graph.get(item.id),e=>!e.message.includes('temporary'));
  }
  const {graph,log}=fake([],active());
  await assert.rejects(graph.get('..'));assert.equal(log.length,0);
});
test('PUT 只新建，要求服务端拒绝同名覆盖，409 和 412 留待下次回读',async()=>{
  const {graph,log}=fake([response(item,201),response({},409),response({},412),response(item,200)],active());
  assert.deepEqual(await graph.put(name,text),{created:true,id:item.id,etag:item.eTag});
  assert.deepEqual(await graph.put(name,text),{created:false});
  assert.deepEqual(await graph.put(name,text),{created:false});
  await assert.rejects(graph.put(name,text),/未确认/);
  await assert.rejects(graph.put('other.json',text));await assert.rejects(graph.put(name,'甲'.repeat(1400000)));
  assert.equal(log.length,4);
  for(const call of log) {
    assert.equal(call.options.method,'PUT');assert.equal(call.options.body,text);
    assert.equal(call.url,app+':/'+name+':/content?@microsoft.graph.conflictBehavior=fail');
    assert.equal(call.headers.get('If-None-Match'),'*');
  }
});
test('并行读取只刷新一次，刷新令牌轮换后保存新令牌',async()=>{
  const {graph,log,saved}=fake([response({...tokens,refresh_token:'new-refresh',access_token:'new-access'}),
    response({value:[]}),response({value:[]})],{...active(),expiresAt:0});
  await Promise.all([graph.list(),graph.list()]);
  assert.equal(log.length,3);assert.equal(saved.length,1);assert.equal(saved[0].refreshToken,'new-refresh');
  assert.equal(log[0].url,login+'token');
  assert.equal(new URLSearchParams(log[0].options.body).get('grant_type'),'refresh_token');
  assert.equal(new URLSearchParams(log[0].options.body).get('refresh_token'),'test-refresh');
  assert(log.slice(1).every(c=>c.headers.get('Authorization')==='Bearer new-access'));
});
test('401 时只重试一次，没有新刷新令牌时保留既有值，拒绝后不循环登录',async()=>{
  const {graph,log,saved}=fake([response({},401),response({...tokens,refresh_token:undefined}),response({},401)],active());
  await assert.rejects(graph.list(),/授权/);
  assert.equal(log.length,3);assert.equal(saved[0].refreshToken,tokens.refresh_token);
  const rejected=fake([denied()],active());
  await assert.rejects(rejected.graph.list(),/权限/);assert.equal(rejected.log.length,1);
});
