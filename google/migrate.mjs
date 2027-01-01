// 一次性迁移。预览只读；归档旧文件是一次明确、独立的操作。
import {lstat,mkdir,readFile,writeFile} from 'node:fs/promises';
import {basename,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {check,importKey,materialize,digest,seedName} from '../shared/public/engine.mjs';
import {readPair,createDrive} from '../shared/public/gdrive.mjs';
import {backupText,readBackup} from '../shared/public/store.mjs';
import {firstCommit,prepareFirst,downloadSnapshot,sameLibrary} from './compact.mjs';

const changed='目录、快照或备份与预览不一致，请核对。';
const sorted=items=>items.map(({name,id,size,etag})=>[name,id,size,etag])
  .sort(([a],[b])=>a.localeCompare(b));
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
async function validate(items,files) {
  check(items.length&&items.length===Object.keys(files).length&&files[seedName],changed);
  for(const {name,etag,size} of items) {
    const text=files[name];
    check(typeof text==='string'&&Buffer.byteLength(text)===size&&
      etag.split('-')[1]===await digest(JSON.stringify({text})),changed);
  }
}
function counts(model) {
  let books=0,folders=0;
  function walk(nodes) {
    for(const n of nodes) {
      if(n.url)books++;
      else {folders++;walk(n.children);}
    }
  }
  walk(model.tree);
  return {books,folders,trash:model.trash.length,conflicts:model.disputes.length,issues:model.issues.length};
}
export async function migrate(action,{dir,key,remote,sandbox=false}) {
  check(['preview','commit','verify','retire'].includes(action),'请选择 preview、commit、verify 或 retire。');
  await mkdir(dir,{mode:0o700,recursive:true});
  const stat=await lstat(dir);
  check(stat.isDirectory()&&!(stat.mode&0o077),'请使用仅本人可访问的备份目录。');
  const prefix=sandbox?'test':'main';
  const path=ext=>join(dir,prefix+'-'+ext);
  const save=(name,text)=>writeFile(path(name),text,{flag:'wx',mode:0o600});
  const read=name=>readFile(path(name),'utf8');
  const cat=await remote.catalogue();
  if(action==='preview') {
    check(!cat.snapshot?.revision&&cat.items.length,'未发现待迁移的旧库。');
    const files={};
    for(const item of cat.items)files[item.name]=await remote.get(item.id);
    await validate(cat.items,files);
    const after=await remote.catalogue();
    check(!after.snapshot?.revision&&equal(sorted(after.items),sorted(cat.items)),changed);
    const original=await backupText(key,files);
    const prepared=await prepareFirst(key,files,sandbox,cat.items);
    await save('before.bbcloud',original);
    await save('snapshot.bbcloud',prepared);
    await save('catalogue.json',JSON.stringify({sandbox,items:cat.items,
      original:await digest(original),prepared:await digest(prepared)}));
  }
  const plan=JSON.parse(await read('catalogue.json'));
  const original=await read('before.bbcloud'),text=await read('snapshot.bbcloud');
  check(plan.sandbox===sandbox&&plan.original===await digest(original)&&plan.prepared===await digest(text),changed);
  const files=await readBackup(key,original);
  await validate(plan.items,files);
  const before=await materialize(key,files);
  const trial=await materialize(key,await readBackup(key,text));
  check(sameLibrary(before,trial)&&trial.meta?.sandbox===sandbox&&trial.meta.revision===1,changed);
  const report={action,library:prefix,records:plan.items.length,...counts(before),
    beforeBytes:Buffer.byteLength(original),snapshotBytes:Buffer.byteLength(text)};
  if(action==='preview')return report;
  check(cat.snapshot,'请原位升级脚本的现有部署后重试。');
  if(action==='commit'&&cat.snapshot.revision===0) {
    check(equal(sorted(cat.items),sorted(plan.items)),changed);
    const committed=await firstCommit(remote,key,cat,files,sandbox,text);
    return {...report,revision:committed.head.revision,exact:true};
  }
  const head=cat.snapshot;
  check(head.revision>0,'请先提交预览。');
  const current=await downloadSnapshot(remote,key,head,sandbox);
  for(const field of ['epoch','origin','seedId','legacy'])
    check(equal(trial.meta[field],current.model.meta[field]),changed);
  check(current.model.lib===trial.lib,changed);
  const exact=current.text===text&&sameLibrary(before,current.model);
  if(head.revision===1||action==='commit')check(exact,changed);
  if(action==='retire') {
    let count=0;
    do {
      const next=await remote.retire(head.revision,plan.items);
      check(next>count&&next<=plan.items.length,changed);
      count=next;
    }while(count<plan.items.length);
    report.retired=count;
  }
  return {...report,revision:head.revision,exact,current:counts(current.model)};
}
async function main() {
  const path={type:'string'};
  const {values,positionals}=parseArgs({allowPositionals:true,options:{pair:path,key:path,dir:path,test:{type:'boolean'}}});
  check(positionals.length===1&&values.pair&&values.key&&values.dir,
    '用法 node google/migrate.mjs preview|commit|verify|retire --dir 备份目录 --pair 配对文件 --key 密钥文件 [--test]');
  const sandbox=!!values.test;
  const pair=await readPair(new File([await readFile(values.pair)],basename(values.pair)));
  const bytes=await readFile(values.key);
  const key=await importKey(bytes).finally(()=>bytes.fill(0));
  const remote=createDrive({pair,sandbox});
  console.log(JSON.stringify(await migrate(positionals[0],{dir:values.dir,key,remote,sandbox})));
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  main().catch(e=>{
    console.error(/^[一-鿿]/.test(e.message)?e.message:'操作中止。请检查本地路径、备份和网络连接。');
    process.exitCode=1;
  });
}
