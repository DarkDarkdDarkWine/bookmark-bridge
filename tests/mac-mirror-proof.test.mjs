import test from 'node:test';
import assert from 'node:assert/strict';
import {proof} from '../mac/mirror-proof.mjs';
import {nativeFile} from '../mac/native.mjs';

const folder=(title,children=[],folderType)=>({title,children,folderType});
const bookmarks=[{title:'说明',url:'https://example.org/a?x=1&y=2'},{title:'同目录',url:'https://example.org/b'}];
const bar=folder('书签栏',[folder('工作',bookmarks)],'bookmarks-bar');
const other=folder('其他书签',[],'other');
const source=[bar], raw=[folder('',[bar,other])];
const html=nativeFile(bar.children,'Bar').replace('<H3>','<H3 PERSONAL_TOOLBAR_FOLDER="true">');

test('覆盖校验接受 HTML 省略空系统目录，拒绝缺失非空目录或改变名称、网址、顺序',async()=>{
  assert.equal((await proof(source,raw,html,html)).length,64);
  await assert.rejects(proof(source,raw,html.replace('说明','注释'),html),/Edge/);
  await assert.rejects(proof(source,raw,html,html.replace('x=1','x=2')),/Chrome/);
  const edited=structuredClone(raw);
  edited[0].children[0].children[0].children.reverse();
  await assert.rejects(proof(source,edited,html,html),/Chrome/);
  const extra=structuredClone(raw);
  extra[0].children[1].children.push(folder('空的用户文件夹'));
  await assert.rejects(proof(source,extra,html,html),/Chrome/);
  await assert.rejects(proof(source,raw,html,html.slice(0,-10)));
});
