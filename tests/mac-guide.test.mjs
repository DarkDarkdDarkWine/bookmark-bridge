import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp, mkdir, writeFile, readFile, rm, realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {workspace} from '../mac/sync.mjs';
import {nativeFile} from '../mac/native.mjs';

test('交互助手预览、生成、模拟重导出并验证。命令行只读取合成文件', {timeout:15000}, async t=>{
  const home=await mkdtemp(join(await realpath(tmpdir()),'bridge wizard-'));
  t.after(()=>rm(home,{recursive:true,force:true}));
  const api=workspace(join(home,'Library/Application Support/BookmarkBridge/Mac'));
  await api.init();
  const cloud=join(home,'cloud');await mkdir(cloud);
  const src=join(home,'s.html'),before=join(home,'before.html'),after=join(home,'after.html');
  const a={title:'甲',url:'https://example.test/a'},b={title:'乙',url:'https://example.test/b'};
  await writeFile(src,nativeFile([a,b],'研究').replace('<H3>','<H3 PERSONAL_TOOLBAR_FOLDER="true">'));
  await writeFile(before,nativeFile([b],'旧书签'));
  await api.scope(src,'1-2');
  const {packet}=await api.publish(src,cloud);
  const child=spawn(process.execPath,[fileURLToPath(new URL('../mac/safari-guide.mjs',import.meta.url))],{env:{...process.env,HOME:home}});
  t.after(()=>child.kill());
  const finished=new Promise(resolve=>child.once('exit',resolve));
  child.stdout.setEncoding('utf8');
  let transcript='',pending='',steps=0;
  for await(const chunk of child.stdout) {
    transcript+=chunk;
    pending+=chunk;
    if(!pending.endsWith('> '))continue;
    steps++;
    if(steps===1)child.stdin.write(packet.replaceAll(' ','\\ ')+'\n');
    if(steps===2)child.stdin.write("'"+before+"'\n");
    if(steps===3)child.stdin.write('生成\n');
    if(steps===4) {
      const file=pending.split('\n').find(line=>line.endsWith('Safari-import.html'));
      assert(file.startsWith(home));
      const html=await readFile(file,'utf8');
      const original=await readFile(before,'utf8');
      await writeFile(after,original.replace(/<\/DL><p>\n$/,html.slice(html.indexOf('<DL><p>')+7)));
      child.stdin.write(after+'\n');
    }
    pending='';
  }
  assert.equal(await finished,0);
  assert.equal(steps,4);
  assert(transcript.includes('核验通过，新增 1 条'));
});
