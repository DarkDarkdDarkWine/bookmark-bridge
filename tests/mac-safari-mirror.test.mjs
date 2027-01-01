import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir,mkdtemp,readFile,readdir,realpath,rm,stat,utimes,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {workspace} from '../mac/sync.mjs';
import {safariMirror} from '../mac/safari-mirror.mjs';
import {safariFile,safariTitleWarnings} from '../mac/safari-file.mjs';
import {parseSafariHtml} from '../mac/safari.mjs';
import {nativeFile} from '../mac/native.mjs';
import {verifyFiles,importText} from '../safari-extension/verify.mjs';

const folder=(title,...children)=>({title,children});
const item=(title,route)=>({title,url:'https://example.test/'+route});
const a=item('甲 & <script>1</script>','a?a=x&b=y#view'),b=item('同名','b'),c=item('同名','c');
const desired=[folder('项目',a,folder('空目录'),b,c),item('独立','d')];
const barcode=children=>[folder('书签栏',...children)];
const oldOnly=item('旧书签','extra');
const original=[folder('个人收藏',a,oldOnly),folder('书签菜单'),oldOnly];
const target=[folder('个人收藏',...desired),folder('书签菜单')];
const html=nodes=>safariFile(barcode(nodes));
const safari=nodes=>nativeFile(nodes,'外层').replace(/    <DT><H3>外层<\/H3>\n    <DL><p>\n/,'')
  .replace(/    <\/DL><p>\n<\/DL><p>\n$/,'</DL><p>\n');
const edgeHtml=nodes=>nativeFile(nodes,'收藏夹栏').replace('<H3>','<H3 PERSONAL_TOOLBAR_FOLDER="true">');
const zip=text=>execFileSync('python3',['-I','-S','-B','-c',`
import io,sys,zipfile
buf=io.BytesIO()
with zipfile.ZipFile(buf,'w') as archive:
    archive.writestr('书签.html',sys.stdin.buffer.read())
sys.stdout.buffer.write(buf.getvalue())`],{input:text});

async function fixture(t,prior=original,zipped=false) {
  const root=await mkdtemp(join(await realpath(tmpdir()),'bridge-safari-mirror-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const dir=join(root,'private'),cloud=join(root,'cloud');
  const local=workspace(dir),api=safariMirror(dir);
  const edge=join(root,'edge.html'),before=join(root,zipped?'before.zip':'before.html'),
    after=join(root,zipped?'after.zip':'after.html'),plugin=join(root,'plugin.html');
  await mkdir(cloud);
  await local.init();
  await writeFile(edge,edgeHtml(desired));
  await local.scope(edge,'1-2');
  const {packet}=await local.publish(edge,cloud);
  await writeFile(before,zipped?zip(safari(prior)):safari(prior));
  await writeFile(plugin,html(desired));
  return {api,local,edge,before,after,packet,plugin,dir};
}

test('同目录同名异址标出每个原始位置，跨目录、同址或同名文件夹不误报',()=>{
  const more=item('同名','more');
  const nodes=[folder('甲',b,folder('同名'),c,more),folder('乙',b),b];
  const saved=structuredClone(nodes);
  assert.deepEqual(safariTitleWarnings(nodes),['甲 › 同名（第 1、3、4 项）']);
  assert.deepEqual(safariTitleWarnings([b,b]),[]);
  assert.deepEqual(safariTitleWarnings([b,c]),['同名（第 1、2 项）']);
  assert.deepEqual(safariTitleWarnings([folder('甲',b,c),a,folder('甲',b,c)]),
    ['甲（第 1 项） › 同名（第 1、2 项）','甲（第 3 项） › 同名（第 1、2 项）']);
  assert.deepEqual(nodes,saved);
});

test('打包后的 Safari 扩展从四个合成文件识别同名异址，生成文件时完整保留两项',async t=>{
  const {dir,edge,packet}=await fixture(t);
  const blob=async file=>new Blob([await readFile(file)]);
  const data=await verifyFiles({key:await blob(join(dir,'Mac.key')),scope:await blob(join(dir,'Edge-scope.json')),
    packet:await blob(packet),original:await blob(edge)});
  assert.deepEqual(data.warnings,['项目 › 同名（第 3、4 项）']);
  assert.deepEqual(parseSafariHtml(importText(data.tree)),desired);
});

test('Safari 一次性整库文件只含书签栏子节点，保持顺序、同名异址、空目录和实体',()=>{
  assert.deepEqual(parseSafariHtml(html(desired)),desired);
  assert(!html(desired).includes('<script>'));
  for(const bad of [[],[folder('其他书签',a)],barcode([a,a]),barcode([folder('空')]),
    barcode([{title:'脚本',url:'javascript:alert(1)'}]),barcode([item('','a')]),
    barcode([folder('书签桥 · Edge 1',a)]),barcode([folder('com.apple.ReadingList',a)])])
    assert.throws(()=>safariFile(bad));
});

test('Safari ZIP → 备份并预览 → 扩展整库文件 → 完整暂存核验 → 精确终态核验 → 重放不签发',async t=>{
  const {api,local,edge,before,after,packet,plugin,dir}=await fixture(t,original,true);
  const plan=await api.prepare(packet,before,edge);
  assert.equal(plan.before.books,3);assert.equal(plan.after.books,4);
  assert.equal(plan.onlySafari,1);assert.equal(plan.onlyEdge,3);
  assert.equal(plan.identical,false);
  assert.deepEqual(await readFile(plan.backup),await readFile(before));
  assert.equal((await stat(plan.backup)).mode&0o777,0o600);
  const preview=await readFile(plan.preview,'utf8');
  assert.equal(plan.titleWarnings,1);
  assert(preview.includes('同名异址') && preview.includes('项目 › 同名（第 3、4 项）'));
  assert(!/<script|href=/.test(preview));assert(preview.includes("default-src 'none'"));
  assert(!(await readdir(plan.dir)).includes('Safari-import.html'));
  const issued=await api.issue(plan.dir,plugin);
  assert.deepEqual(await readFile(issued.file),await readFile(plugin));
  await assert.rejects(api.issue(plan.dir),/尚未核验/);
  await assert.rejects(local.prepare('Safari',packet,before),/尚未核验/);
  await assert.rejects(api.prepare(packet,before),/尚未核验/);
  await assert.rejects(api.verify(plan.dir,plugin),/实际重新导出/);
  await writeFile(after,zip(safari([...original,folder('已导入',...desired)])));
  assert((await api.staged(plan.dir,after)).ok);
  assert((await api.verify(plan.dir,after)).locked);
  await writeFile(after,zip(safari([...target,folder('com.apple.ReadingList',oldOnly)])));
  const result=await api.verify(plan.dir,after);
  assert(result.ok && !result.locked);
  assert.equal(result.after.books,4);
  const state=JSON.parse(await readFile(join(dir,'Safari.json')));
  assert.equal(state.history.length,4);assert(!state.pending);
  await assert.rejects(api.verify(plan.dir,after),/没有对应/);
  assert((await readdir(plan.dir)).includes('已核验.imported'));
  const second=await api.prepare(packet,after);
  assert(second.identical);
  assert.deepEqual(await api.issue(second.dir),{identical:true,planned:0});
});

test('Safari 根末尾直接追加完整的 Edge 目录只通过暂存核验，原始内容及顺序须精确匹配',async t=>{
  const {api,before,after,packet}=await fixture(t);
  const plan=await api.prepare(packet,before);
  await api.issue(plan.dir);
  await writeFile(after,safari([...original,...desired]));
  const staged=await api.staged(plan.dir,after);
  assert(staged.ok && staged.staged && staged.locked);
  const final=await api.verify(plan.dir,after);
  assert(!final.ok && final.locked);
  await assert.rejects(api.issue(plan.dir),/尚未核验/);
  for (const tree of [
    [...original,folder('项目',a,folder('空目录'),c),desired[1]],
    [...original,folder('项目',a,folder('空目录'),c,b),desired[1]],
    [...original,desired[0]], [...original,...desired.toReversed()], [...original,...desired,b],
    [...original,...desired,...desired], [...original.toReversed(),...desired],
    [...original.slice(1),...desired], [...desired,...original],
    [original[0],...desired,...original.slice(1)],
    [folder('个人收藏',a,b),...original.slice(1),...desired],
    [...original,folder('项目',a,b,c),desired[1]], target
  ]) {
    await writeFile(after,safari(tree));
    const rejected=await api.staged(plan.dir,after);
    assert(!rejected.ok && rejected.locked);
  }
  assert((await api.verify(plan.dir,after)).ok);
});

test('暂存核验拒绝旧书签变动、额外导入和重名目录，最终核验拒绝顺序、标题、位置和空目录变化',async t=>{
  const {api,before,after,packet}=await fixture(t);
  const plan=await api.prepare(packet,before);
  const issued=await api.issue(plan.dir);
  assert.equal(issued.planned,4);
  const wrapper=folder('Imported',...desired);
  for(const tree of [[wrapper],[...original,wrapper,wrapper],[...original,folder('旧书签',...desired)],
    [...original,folder('Imported',...desired.toReversed())],[...original.toReversed(),wrapper]]) {
    await writeFile(after,safari(tree));
    assert(!(await api.staged(plan.dir,after)).ok);
  }
  for(const tree of [[...target,folder('空')],[folder('个人收藏',...desired.toReversed()),target[1]],
    [target[0],folder('书签菜单',a)],[target[0],folder('别的目录')],
    [folder('个人收藏',desired[0],{...desired[1],title:'已改名'}),target[1]],
    [folder('个人收藏',desired[0],item('独立','different')),target[1]],
    [folder('个人收藏',...desired,desired[1]),target[1]],[wrapper]]) {
    await writeFile(after,safari(tree));
    const result=await api.verify(plan.dir,after);
    assert(!result.ok && result.locked);
  }
  await assert.rejects(api.verify(plan.dir,issued.file),/实际重新导出/);
  await writeFile(after,safari(target));
  assert((await api.verify(plan.dir,after)).ok);
});

test('过期或篡改的目标、Edge、范围、备份、预览或插件内容均不能生成可导入文件',async t=>{
  const {api,before,edge,packet,plugin,dir}=await fixture(t);
  const plan=await api.prepare(packet,before,edge);
  for(const file of [before,edge,plan.backup,plan.preview,plugin,packet,join(dir,'Edge-scope.json')]) {
    const saved=await readFile(file);
    await writeFile(file,file===edge?edgeHtml([a]):html([a]));
    await assert.rejects(api.issue(plan.dir,plugin));
    await writeFile(file,saved);
  }
  await utimes(before,1,1);
  await assert.rejects(api.prepare(packet,before),/15 分钟/);
  await assert.rejects(api.issue(plan.dir),/15 分钟/);
  assert(!(await readdir(plan.dir)).includes('Safari-import.html'));
});

test('整库模式拒绝超出发布范围的 Edge 导出和无法完整核验的 Safari 网址',async t=>{
  const {api,edge,before,packet}=await fixture(t);
  await writeFile(edge,edgeHtml([...desired,oldOnly]));
  await assert.rejects(api.prepare(packet,before,edge),/不一致/);
  await writeFile(before,safari(original).replace('https://example.test/extra','javascript:alert(1)'));
  await assert.rejects(api.prepare(packet,before),/无法完整核对/);
});

test('更新发布不会把正在核验的批次切换到新来源，最终仍按已签发的原始内容核验',async t=>{
  const {api,local,edge,before,after,packet,dir}=await fixture(t);
  const plan=await api.prepare(packet,before,edge);
  await api.issue(plan.dir);
  const newer=[folder('项目',a,b,c),desired[1]];
  await writeFile(edge,edgeHtml(newer));
  await local.publish(edge,join(dir,'../cloud'));
  await writeFile(after,safari([...original,folder('已导入',...desired)]));
  await assert.rejects(api.staged(plan.dir,after),/旧于/);
  await writeFile(after,safari([folder('个人收藏',...newer),target[1]]));
  assert(!(await api.verify(plan.dir,after)).ok);
  await writeFile(after,safari(target));
  assert((await api.verify(plan.dir,after)).ok);
});
