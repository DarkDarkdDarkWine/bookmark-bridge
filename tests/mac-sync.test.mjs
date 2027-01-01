import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, readFile, rm, readdir, realpath, stat} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {generateKey, seal, unseal, checkHead} from '../mac/packet.mjs';
import {workspace} from '../mac/sync.mjs';
import {verifyNative, nativeFile, previewPage} from '../mac/native.mjs';
import {parseBookmarkHtml} from '../extension/audit-html.mjs';
import {parseSafariHtml} from '../mac/safari.mjs';

const a={title:'电影 & <世界> "旅行"',url:'https://example.org/doc?q=1&mode=day#7'};
const b={title:'原有',url:'https://example.org/home'};
const folder=(title,...children)=>({title,children});
const source=[a,b];
const toolbar=(items)=>nativeFile([folder('研究',...items),folder('排除项',{title:'范围外',url:'https://excluded.test/'})],'收藏夹栏').replace('<H3>','<H3 PERSONAL_TOOLBAR_FOLDER="true">');
const sourceHtml=toolbar(source);
const targetHtml=nativeFile([b],'原收藏');
async function env(t) {
  const dir=await mkdtemp(join(await realpath(tmpdir()),'bridge-mac-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const local=join(dir,'local'),cloud=join(dir,'cloud');
  await mkdir(cloud);
  const edge=join(dir,'edge.html'),target=join(dir,'target.html'),after=join(dir,'after.html');
  await writeFile(edge,sourceHtml);await writeFile(target,targetHtml);
  const api=workspace(local);
  await api.init();
  await assert.rejects(api.publish(edge,cloud),/同步范围/);
  await api.scope(edge,'1');
  const {packet}=await api.publish(edge,cloud);
  return {api,local,cloud,edge,target,packet,after};
}

test('交换文件仅含密文，密钥错误、篡改、截断、时间回退与换源均停止',async()=>{
  const key=generateKey(), bytes=await seal(source,key,5);
  assert(!Buffer.from(bytes).includes('example.org'));
  const result=await unseal(bytes,key);
  assert.deepEqual(result.tree,source);
  await assert.rejects(unseal(bytes,generateKey()));
  await assert.rejects(unseal(bytes.subarray(0,bytes.length-10),key));
  bytes[bytes.length-1]^=1;
  await assert.rejects(unseal(bytes,key));
  checkHead(result,result);
  for(const change of [{keyId:'x'},{digest:'different'},{revision:4}]) assert.throws(()=>checkHead(result,{...result,...change}));
  await assert.rejects(unseal(await seal(source,key,Date.now()+900000),key));
});
test('加密包回读与未变更重用。密钥、备份与预览不进入交换目录',async t=>{
  const {api,edge,target,packet,cloud,local}=await env(t);
  const next=await api.publish(edge,cloud);
  assert.equal(next.reused,true);assert.equal(packet,next.packet);
  const {preview,counts}=await api.inspect('Chrome',edge,target);
  assert.equal(counts.add,1);
  assert.equal((await stat(preview)).mode&0o777,0o600);
  assert.equal((await stat(join(local,'Mac.key'))).mode&0o777,0o600);
  assert.equal((await readdir(cloud)).length,1);
  await writeFile(packet,'incomplete');
  await assert.rejects(api.publish(edge,cloud));
  await assert.rejects(api.prepare('Safari',packet,target));
});
for (const browser of ['Chrome','Safari']) {
  test(browser+' 原生增量只发一批，核验失败不重发，成功后旧预览失效，丢失项不补回',async t=>{
    const {api,packet,target,after}=await env(t);
    const planned=await api.prepare(browser,packet,target);
    const stale=await api.prepare(browser,packet,target);
    assert.equal(planned.counts.add,1);
    const issued=await api.issue(planned.dir);
    const html=await readFile(issued.file,'utf8');
    const batch=parseSafariHtml(html);
    assert.deepEqual(batch,[folder(issued.folder,folder('书签栏',folder('研究',a)))]);
    await assert.rejects(api.issue(planned.dir));
    await assert.rejects(api.prepare(browser,packet,target));
    assert.equal((await api.verify(planned.dir,target)).locked,true);
    const imported=targetHtml.replace(/<\/DL><p>\n$/,html.slice(html.indexOf('<DL><p>')+7));
    await writeFile(after,imported);
    const r=await api.verify(planned.dir,after);
    assert.equal(r.ok,true);assert.equal(r.added,1);
    await assert.rejects(api.issue(stale.dir));
    const replay=await api.prepare(browser,packet,after);
    assert.equal(replay.counts.add,0);
    assert.equal((await api.issue(replay.dir)).added,0);
    const removed=await api.prepare(browser,packet,target);
    assert.equal(removed.counts.previous,1);
    assert.equal(removed.counts.add,0);
  });
}
test('预览后文件变化、出现回流目录和过期版本不能签发',async t=>{
  const {api,edge,packet,cloud,target}=await env(t);
  const p=await api.prepare('Safari',packet,target);
  await writeFile(target,nativeFile([a,b],'其他'));
  await assert.rejects(api.issue(p.dir),/文件已变/);
  await writeFile(edge,nativeFile([a],'书签桥 · Edge 1234'));
  await assert.rejects(api.publish(edge,cloud),/回流/);
  await writeFile(edge,toolbar([a]));
  await api.publish(edge,cloud);
  await assert.rejects(api.prepare('Chrome',packet,target),/旧于/);
});
test('同网址原书签消失、标题移动、重复批次、外部并发新增与目录异常均不能核验',()=>{
  const f=folder('批次',a), old=[b,b,folder('空')];
  for(const target of [[b,f],[...old,f,f],[...old,f,a],[...old,f,b],[...old,folder('批次',folder('嵌套',a))],
    [...old,folder('批次',{...a,title:'改名'})],[...old,folder('批次',a,a)]]){
    assert.equal(verifyNative(old,target,[a],'批次').ok,false);
  }
  assert.equal(verifyNative(old,[...old,folder('Imported',f)],[a],'批次').ok,true);
});
test('原生 HTML 往返保留实体和完整查询，预览永远不会加载书签链接或执行外来脚本',()=>{
  const item={title:'</bdi><script>1</script>',url:'https://example.test/?a=1&b=2'};
  const html=nativeFile([item],'甲');
  assert.deepEqual(parseBookmarkHtml(html)[0].children[0].children,[item]);
  assert.throws(()=>nativeFile([{...a,url:'javascript:void(0)'}],'甲'));
  const report=previewPage({date:'今天',before:{books:1},counts:{add:1},rows:[{...item,path:['<img>'],kind:'add'}],browser:'Safari',folder:'甲'});
  assert(!/<script|<img|href=/i.test(report));
  assert(report.includes("default-src 'none'"));
});

test('拒绝不新鲜的目标、历史丢失和混用原生导入与 Chrome 扩展', async t=>{
  const {utimes}=await import('node:fs/promises');
  const {api,packet,target}=await env(t);
  const plan=await api.prepare('Chrome',packet,target);
  await utimes(target,1,1);
  await assert.rejects(api.prepare('Chrome',packet,target),/15 分钟/);
  await assert.rejects(api.issue(plan.dir),/15 分钟/);
  await writeFile(target,nativeFile([folder('书签桥 · Edge 888',b)],'已导入'));
  await assert.rejects(api.prepare('Chrome',packet,target),/旧批次/);
});
test('加密写前备份跨工具可恢复，误选来源包、重复生成与不安全网址都有保护',async t=>{
  const {sealBackup}=await import('../mac/packet.mjs');
  const {api,local,packet}=await env(t);
  const key=await readFile(join(local,'Mac.key'));
  const backup={format:'bookmark-bridge/mac-backup/1',tree:[{children:[folder('其他',a,b,{title:'脚本',url:'javascript:1'})]}]};
  const body=await sealBackup(backup,key);
  assert(!Buffer.from(body).includes('example.org'));
  const file=join(local,'restore.bbk');
  await writeFile(file,body);
  await assert.rejects(unseal(body,key));
  await assert.rejects(api.restore(packet));
  const res=await api.restore(file);
  assert.equal(res.restored.books,2);
  assert.equal(res.skipped,1);
  assert.deepEqual(await api.restore(file),res);
  assert.deepEqual(parseSafariHtml(await readFile(res.output,'utf8')),[folder(res.folder,folder('其他',a,b))]);
});

test('本机范围不可静默重置。只发布选中的收藏夹栏入口，跳过范围外的变化',async t=>{
  const {api,packet,edge,cloud,local,target}=await env(t);
  const key=await readFile(join(local,'Mac.key'));
  const decoded=await unseal(await readFile(packet),key);
  assert.deepEqual(decoded.tree,[folder('书签栏',folder('研究',a,b))]);
  const same=await api.scope(edge,'1');
  assert.equal(same.excluded,1);
  await assert.rejects(api.scope(edge,'2'),/未覆盖/);
  const old=join(local,'full.bbx');
  await writeFile(old,await seal(parseBookmarkHtml(sourceHtml),key));
  await assert.rejects(api.prepare('Chrome',old,target),/全库/);
  await writeFile(edge,sourceHtml.replace('范围外','其他名称'));
  assert.equal((await api.publish(edge,cloud)).reused,true);
  await rm(same.file);
  await assert.rejects(api.publish(edge,cloud),/同步范围/);
  await assert.rejects(api.prepare('Safari',packet,target),/同步范围/);
});
