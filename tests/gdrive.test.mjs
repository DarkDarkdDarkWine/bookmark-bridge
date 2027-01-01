import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {readPair,createDrive} from '../shared/public/gdrive.mjs';

const pair={format:'bookmark-bridge/google/1',
  url:'https://script.google.com/macros/s/FAKE_deployment-123/exec',secret:'abcde123'.repeat(8)};
const file=(value,name='google.bbpair')=>new File([typeof value==='string'?value:JSON.stringify(value)],name);
const text=JSON.stringify({data:'测试 "书签"'}),name='bb-'+'7'.repeat(64)+'.json';
const item={name,id:'drive_file-id_123',size:Buffer.byteLength(text),etag:'v1'};
const page={items:[item],pageToken:''};
const created={created:true,id:item.id,etag:item.etag};
const ok=result=>Response.json({ok:true,result});
const sensitive=pair.secret+' '+pair.url;
const safe=error=>!error.message.includes(pair.secret) && !error.message.includes(pair.url);
function fake(responses,sandbox) {
  const log=[];
  const drive=createDrive({pair,sandbox,request:async(url,options)=>{
    log.push({url,options});
    const response=responses.shift();
    if(response instanceof Error) throw response;
    return response;
  }});
  return {drive,log};
}

test('配对文件只读一次，按字节限制大小，拒绝格式、地址、密钥及字段异常',async()=>{
  const encoded=JSON.stringify(pair).padEnd(4096);
  assert.deepEqual(await readPair(file(encoded)),pair);
  let read=false;
  const large={name:'pair.bbpair',size:4097,text(){read=true;return encoded;}};
  for(const input of [large,file(pair,'wrong.json'),file(encoded+' '),file(''),file(sensitive),null,
    {size:1,name:'bad.bbpair',text(){throw new Error(sensitive);}}]) {
    await assert.rejects(readPair(input),e=>safe(e)&&/配对文件/.test(e.message));
  }
  assert.equal(read,false);
  const badURLs=['http://script.google.com/macros/s/ID/exec','https://script.google.com.example.org/macros/s/ID/exec',
    'https://user@script.google.com/macros/s/ID/exec',pair.url+'?secret='+pair.secret,pair.url+'#id',pair.url+'/',
    pair.url.replace('exec','dev'),pair.url.replace('FAKE_','../'),pair.url.replace('FAKE_','%2f'),
    pair.url.replace('FAKE_deployment-123',''),pair.url.replace('.com/','.com:443/'),[pair.url]];
  for(const bad of [{...pair,extra:1},{...pair,format:'bookmark-bridge/google/2'},[pair],{},
    ...badURLs.map(url=>({...pair,url})),
    ...[pair.secret.toUpperCase(),pair.secret.slice(1),pair.secret+'a','z'.repeat(64),[pair.secret]]
      .map(secret=>({...pair,secret}))]) {
    await assert.rejects(readPair(file(bad)),safe);
    assert.throws(()=>createDrive({pair:bad}),safe);
  }
  for(const sandbox of ['true',0,null]) assert.throws(()=>createDrive({pair,sandbox}),/测试模式/);
});

test('正式和测试模式逐次签名，校验 UTF-8 HMAC、分页、无凭据请求及创建冲突',async()=>{
  const next='opaque_T0k/en+=',other={...item,id:'other',name:'bb-'+'e'.repeat(64)+'.json',etag:''};
  for(const sandbox of [undefined,true]) {
    const {drive,log}=fake([ok({...page,pageToken:next}),ok({items:[other],pageToken:''}),
      ok({text}),ok(created),ok({created:false})],sandbox);
    const start=Date.now();
    assert.deepEqual(await drive.list(),[item,other]);
    assert.equal(await drive.get(item.id),text);
    assert.deepEqual(await drive.put(name,text),created);
    assert.deepEqual(await drive.put(name,text),{created:false});
    const expected=[{op:'list'},{op:'list',pageToken:next},{op:'get',id:item.id},
      {op:'put',name,text},{op:'put',name,text}];
    const nonces=new Set();
    assert.equal(log.length,expected.length);
    for(const [index,{url,options}] of log.entries()) {
      assert.equal(url,pair.url);
      assert.equal(options.method,'POST');
      assert.equal(options.redirect,'follow');
      assert.equal(options.credentials,'omit');
      assert.equal(options.referrerPolicy,'no-referrer');
      assert.equal(options.cache,'no-store');
      assert(options.signal instanceof AbortSignal);
      assert.deepEqual([...new Headers(options.headers)],[['content-type','text/plain;charset=UTF-8']]);
      assert(!options.body.includes(pair.secret));
      assert(!options.body.includes(pair.url));
      const {body,mac}=JSON.parse(options.body);
      assert.equal(options.body,JSON.stringify({body,mac}));
      assert.equal(mac,createHmac('sha256',pair.secret).update(body,'utf8').digest('hex'));
      const {ts,nonce}=JSON.parse(body);
      assert(Number.isSafeInteger(ts)&&ts>=start&&ts<=Date.now());
      assert.match(nonce,/^[a-f0-9-]{36}$/);
      nonces.add(nonce);
      assert.equal(body,JSON.stringify({v:1,ts,nonce,sandbox:sandbox??false,...expected[index]}));
    }
    assert.equal(nonces.size,expected.length);
  }
});

test('分页循环和非法元数据均停止同步，云端不得传回测试前缀',async()=>{
  const repeated={items:[],pageToken:'same-token'};
  const {drive,log}=fake([ok(repeated),ok(repeated)]);
  await assert.rejects(drive.list(),/分页/);
  assert.equal(log.length,2);
  for(const bad of [{pageToken:null},{pageToken:'token\n'},{pageToken:'x'.repeat(8193)},
    {items:Array(1001).fill(item)},{items:null},
    ...[{name:'bb-test-'+name.slice(3)},{size:0},{size:4*1024*1024},{size:1.5},{id:'../bad'},
      {etag:null},{other:sensitive}].map(change=>({items:[{...item,...change}]}))]) {
    await assert.rejects(fake([ok({...page,...bad})],true).drive.list(),/响应异常/);
  }
});

test('读写禁止非法标识、文件名或超限正文，拒绝错误回执',async()=>{
  const oversized='中'.repeat(1400000);
  const {drive,log}=fake([]);
  for(const id of ['','bad/file',[item.id]]) await assert.rejects(drive.get(id),/标识/);
  for(const bad of ['bb-test-'+name.slice(3),name.toUpperCase(),[name]]) {
    await assert.rejects(drive.put(bad,text),/文件名/);
  }
  for(const bad of [null,'',oversized]) {
    await assert.rejects(drive.put(name,bad),/4 MiB/);
    await assert.rejects(fake([ok({text:bad})]).drive.get(item.id),/响应异常/);
  }
  assert.equal(log.length,0);
  for(const result of [{created:true},{...created,id:'../../'},{...created,etag:null},
    {...created,created:false},{created:'true'},null]) {
    await assert.rejects(fake([ok(result)]).drive.put(name,text),/响应异常/);
  }
});

test('只显示已知中文错误，不暴露网络异常、脚本返回或配对信息',async()=>{
  for(const [error,reason] of [['auth',/配对/],['invalid',/请求/],['busy',/正忙/],['storage',/读写/],
    ['changed',/变化/],['missing',/不存在/],['not_ready',/初始化/],[sensitive,/响应异常/]]) {
    const {drive}=fake([Response.json({ok:false,error,detail:sensitive})]);
    await assert.rejects(drive.list(),e=>safe(e)&&reason.test(e.message));
  }
  const wrongOrigin=ok(page);
  Object.defineProperty(wrongOrigin,'url',{value:'https://other.example.org/'+pair.secret});
  for(const response of [new Error(sensitive),new Response(sensitive),new Response(sensitive,{status:403}),
    Response.json({ok:1,result:page}),Response.json({ok:true,result:page,credentials:sensitive}),wrongOrigin,
    new Response(Uint8Array.of(0xff)),new Response(JSON.stringify({ok:true,result:page}),
      {headers:{'Content-Length':'3000000'}})]) {
    await assert.rejects(fake([response]).drive.list(),e=>safe(e)&&/连接|响应异常/.test(e.message));
  }
});

test('无 Content-Length 的超限响应会中止流式读取',async()=>{
  let cancelled=false;
  const stream=new ReadableStream({
    pull(controller){controller.enqueue(new Uint8Array(8193));},
    cancel(){cancelled=true;}
  });
  await assert.rejects(fake([new Response(stream)]).drive.put(name,text),/响应异常/);
  assert.equal(cancelled,true);
});
