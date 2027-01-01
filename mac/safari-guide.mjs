// 终端只把拖入的路径作为数据。这里不执行输入的命令，不控制 Safari，也不改浏览器数据库。
import {createInterface} from 'node:readline/promises';
import {stdin,stdout} from 'node:process';
import {access,readFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {workspace} from './sync.mjs';
import {pathToFileURL} from 'node:url';

process.umask(0o077);
const rl=createInterface({input:stdin,output:stdout});
const api=workspace();

async function pathInput(label) {
  const raw=(await rl.question(label+'，拖入文件并按回车\n> ')).trim();
  if(!raw)throw new Error('已停止。');
  let file=raw;
  if (['"',"'"].includes(raw[0]) && raw.at(-1)===raw[0]) file=raw.slice(1,-1);
  else file=raw.replace(/\\(.)/g,'$1');
  if(!file.startsWith('/'))throw new Error('请输入文件的完整路径。');
  await access(file);
  return file;
}

async function main() {
  console.log('\n书签桥 · Safari 增量助手\n');
  const {keyFile}=await api.init();
  console.log('本机密钥位于 '+keyFile+'\n请勿将密钥或 Safari 导出文件放入 OneDrive。');
  const state=await readFile(join(dirname(keyFile),'Safari.json'),'utf8')
    .then(JSON.parse).catch(e=>{if(e.code!=='ENOENT')throw e;return {};});
  let pending=state.pending;
  if (pending?.mode === 'safari-mirror') {
    throw new Error('有一批整库替换尚未核验，请勿重复导入。请用 mac/safari-mirror.mjs 的 staged 或 verify 核验批次 '+pending.dir);
  }
  if (!pending) {
    console.log('\n请准备好 Edge 最新的加密包。在 Safari 的「文件」菜单导出浏览数据，仅勾选「书签」。');
    const packet=await pathInput('选择 Edge 的 .bbx 加密快照');
    const before=await pathInput('选择 Safari 刚导出的仅书签 ZIP 或 HTML');
    const p=await api.prepare('Safari',packet,before);
    console.log('\nSafari 原有 '+p.before.books+' 条，计划新增 '+p.counts.add+' 条，不修改或删除已有内容。');
    console.log('请打开本地预览核对\n'+pathToFileURL(p.preview).href+'\n');
    if(!p.counts.add) return;
    console.log('若 iCloud 已开启，其他 Apple 设备也可能收到本批书签。');
    const answer=await rl.question('已核对明细，且导出后未编辑书签，请输入「生成」以制作单次导入文件。其他输入将停止。\n> ');
    if(answer.trim()!=='生成')return;
    pending=await api.issue(p.dir);
    pending.dir=p.dir;
    console.log('\n请只操作一次。在 Safari「文件」中选择从文件或文件夹导入浏览数据，只选下列 HTML 的书签。');
    console.log(pending.file);
  } else {
    console.log('\n有一批待核验。若已导入或不确定，请勿重复导入。先在 Safari 核对「'+pending.folder+'」。');
    console.log('仅当确定之前从未导入时，才使用以下文件一次。\n'+pending.file);
  }
  console.log('\n导入后，重新导出 Safari 的书签到另一个本机文件。关闭本助手会保留核验进度。');
  const after=await pathInput('选择导入后的 Safari 导出文件');
  const check=await api.verify(pending.dir,after);
  if(check.ok) console.log('本批核验通过，新增 '+check.added+' 条，Safari 共有 '+check.after.books+' 条。');
  else {
    console.log('核验有差异。请保留原状和备份，切勿再次导入。下次启动助手将继续核验。');
    console.log(check);
    process.exitCode=2;
  }
}
try {await main();}
catch(e){console.error(e.code?'操作已停止，文件状态为 '+e.code:e.message);process.exitCode=1;}
finally{rl.close();}
