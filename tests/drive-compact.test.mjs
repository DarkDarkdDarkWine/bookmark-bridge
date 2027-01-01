import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,createHmac} from 'node:crypto';
import {createDrive} from '../shared/public/gdrive.mjs';

const pair={format:'bookmark-bridge/google/1',secret:'13'.repeat(32),
  url:'https://script.google.com/macros/s/Synthetic-Compact-Drive/exec'};
const old={revision:0,id:'',hash:''};
const text=JSON.stringify({files:{name:'w+u\\w/'},seal:'加密示例'});
const hash=createHash('sha256').update(text).digest('hex');
const next={revision:1,id:'compact_drive_slot_1',hash};
const item={name:'bb-'+'a'.repeat(64)+'.json',id:'old_drive_file_1',etag:'1-'+hash,size:64};
const empty={items:[],pageToken:''};
const first={items:[item],pageToken:'',snapshot:old};
const ok=result=>Response.json({ok:true,result});
const fail=error=>Response.json({ok:false,error});
function simulate(responses,sandbox=false) {
  const calls=[];
  const drive=createDrive({pair,sandbox,request:async(url,options)=>{
    calls.push({url,options});
    const r=responses.shift();
    if(r instanceof Error)throw r;
    return r;
  }});
  function inspect() {
    const nonces=new Set();
    return calls.map(({url,options})=>{
      assert.equal(url,pair.url);
      assert.equal(options.method,'POST');
      assert.equal(options.credentials,'omit');
      assert.equal(options.referrerPolicy,'no-referrer');
      assert(!options.body.includes(pair.secret));
      const {mac,body}=JSON.parse(options.body);
      assert.equal(mac,createHmac('sha256',pair.secret).update(body).digest('hex'));
      const {v,ts,nonce,sandbox:trial,...arg}=JSON.parse(body);
      assert(v===1 && Number.isSafeInteger(ts) && trial===sandbox);
      assert(nonce&&!nonces.has(nonce));
      nonces.add(nonce);
      return arg;
    });
  }
  return {drive,inspect};
}
test('快照协议签名覆盖分页、版本、清单和密文，正式库与测试库相互独立',async()=>{
  const token='page/2=',second={...next,revision:2,id:'compact_drive_slot_2'};
  for(const sandbox of [true,false]) {
    const {drive,inspect}=simulate([ok({...first,pageToken:token}),ok({...empty,snapshot:old}),
      ok({snapshot:next}),ok({...empty,snapshot:next}),ok({text}),ok({retired:1}),
      ok({snapshot:second})],sandbox);
    assert.deepEqual(await drive.catalogue(),{items:[item],snapshot:old});
    assert.deepEqual(await drive.commit(old,text,[item]),next);
    assert.deepEqual(await drive.catalogue(),{items:[],snapshot:next});
    assert.equal(await drive.snapshot(1),text);
    assert.equal(await drive.retire(1,[item]),1);
    assert.deepEqual(await drive.commit(next,text),second);
    assert.deepEqual(inspect(),[
      {op:'list',compact:true},{op:'list',compact:true,pageToken:token},
      {op:'commit',base:old,text,legacy:[item]},{op:'list',compact:true},
      {op:'snapshot',revision:1},{op:'retire',revision:1,legacy:[item]},
      {op:'commit',base:next,text,legacy:[]}
    ]);
  }
});

test('仅首个探测请求明确不支持新字段时回退，兼容未返回快照字段的旧脚本',async()=>{
  for(const explicit of [false,true]) {
    const {drive,inspect}=simulate([...(explicit?[fail('invalid')]:[]),
      ok({items:[item],pageToken:'next'}),ok(empty)]);
    assert.deepEqual(await drive.catalogue(),{items:[item],snapshot:null});
    assert.deepEqual(inspect(),[{op:'list',compact:true},...(explicit?[{op:'list'}]:[]),
      {op:'list',pageToken:'next',...(explicit?{}:{compact:true})}]);
  }
  for(const reply of [fail('changed'),fail('auth'),fail('storage'),new Error(pair.secret),
    Response.json({ok:false,error:'invalid',detail:pair.secret}),new Response('invalid'),
    ok({...empty,snapshot:null}),ok({...empty,snapshot:false}),ok({...empty,snapshot:{}})]) {
    const {drive,inspect}=simulate([reply,ok(empty)]);
    await assert.rejects(drive.catalogue(),e=>!e.message.includes(pair.secret));
    assert.equal(inspect().length,1);
  }
});

test('拒绝分页中途切换存储方式、记录重复及已迁移后混入旧目录',async()=>{
  for(const responses of [
    [ok({...first,snapshot:next})],[ok({...empty,pageToken:'again',snapshot:next})],
    [ok({...first,pageToken:'next'}),ok(empty)],[ok({...empty,pageToken:'next'}),ok(first)],
    [ok({...first,pageToken:'next'}),fail('invalid'),ok(empty)],
    [ok({...first,pageToken:'next'}),ok({...empty,snapshot:next})],
    [ok({...first,pageToken:'next'}),ok(first)],
    [ok({...first,items:[item,{...item,name:'bb-'+'0'.repeat(64)+'.json'}]})]
  ])await assert.rejects(simulate(responses).drive.catalogue());
});

test('拒绝异常快照描述、越界版本、越权字段、重复旧文件及超大输入，校验提交回执',async()=>{
  const {drive,inspect}=simulate([]);
  const malformed=[null,false,{...old,id:next.id},{...old,hash},{...next,id:'a/b'},
    {...next,id:''},{...next,hash:'0'.repeat(63)},{...next,hash:[hash]},
    {...next,revision:-1},{...next,revision:1.5},{...next,revision:'1'},{...next,extra:pair.secret}];
  for(const descriptor of malformed) {
    await assert.rejects(drive.commit(descriptor,text));
    const fake=simulate([ok({...empty,snapshot:descriptor})]).drive;
    await assert.rejects(fake.catalogue(),/响应异常/);
  }
  for(const revision of [0,-2,1.5,'2',2**53]) {
    await assert.rejects(drive.snapshot(revision));
    await assert.rejects(drive.retire(revision,[item]));
  }
  for(const bad of [null,'','中'.repeat(1400000),'\\'.repeat(2200000)])
    await assert.rejects(drive.commit(old,bad));
  for(const bad of [null,[item,item],[{...item,id:'invalid/path'}],[{...item,other:1}]]) {
    await assert.rejects(drive.commit(old,text,bad));
    await assert.rejects(drive.retire(1,bad));
  }
  await assert.rejects(drive.commit(next,text,[item]));
  assert.deepEqual(inspect(),[]);
  for(const snapshot of [old,{...next,revision:2},{...next,hash:'a'.repeat(64)}])
    await assert.rejects(simulate([ok({snapshot})]).drive.commit(old,text),/响应异常/);
  for(const retired of [null,'1',2,-1,1.5])
    await assert.rejects(simulate([ok({retired})]).drive.retire(1,[item]),/响应异常/);
  for(const response of [ok({text,extra:1}),ok({text:''}),ok({text:'中'.repeat(1400000)})])
    await assert.rejects(simulate([response]).drive.snapshot(1),/响应异常/);
  const conflict=simulate([fail('changed')]);
  await assert.rejects(conflict.drive.commit(old,text),e=>e.code==='changed');
  assert.equal(conflict.inspect().length,1);
});
