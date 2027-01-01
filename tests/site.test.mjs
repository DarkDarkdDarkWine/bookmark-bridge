import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readdir, readFile, rm, writeFile, link, unlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {buildSite} from '../tools/build-site.mjs';
import {checkSite} from '../tools/check-public-site.mjs';
import {extensionId} from '../build-store.mjs';
import {generateKeyPairSync} from 'node:crypto';

const root = resolve(import.meta.dirname, '..');
const publicFiles = [
  'index.html','privacy.html','edge-privacy.html','chrome-privacy.html','site.css',
  'icon.png','bridge.svg','library.png','preview.png','restore.png'
].sort();

async function output(t) {
  const tmp = await mkdtemp(join(tmpdir(),'bridge-site-'));
  t.after(() => rm(tmp,{recursive:true,force:true}));
  return join(tmp,'public');
}

test('网站只生成公开文件，引用的静态资源完整，重复构建一致', async t => {
  const dir = await output(t);
  assert.equal(await buildSite(dir),dir);
  assert.deepEqual((await readdir(dir)).sort(),publicFiles);
  const snapshot = () => Promise.all(publicFiles.map(name=>readFile(join(dir,name))));
  const first = await snapshot();
  await buildSite(dir);
  assert.deepEqual(await snapshot(),first);
  for (const name of publicFiles.filter(name=>!name.endsWith('.png'))) {
    const html = await readFile(join(dir,name),'utf8');
    assert.doesNotMatch(html,/<script|<iframe|<form|@import|\{\{|\.store-local|workers\.dev|apps\.googleusercontent\.com|\b[a-p]{32}\b|待填|送审|提交稿|审核人员|[\w.-]+@[\w.-]+\.[a-z]+/i);
    if (!name.endsWith('.html')) continue;
    assert.match(html,/name="viewport"/);
    assert.match(html,/href="\/privacy"/);
    assert.match(html,/href="https:\/\/github\.com\/DarkDarkdDarkWine\/bookmark-bridge\/issues"/);
    for (const [,path] of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
      if (path.startsWith('https://')) {
        assert.ok(!html.includes('src="'+path+'"'));
        continue;
      }
      const [file,anchor] = path.split('#');
      const target = !file ? name : file==='/' ? 'index.html' : file.slice(1)+(file.includes('.')?'':'.html');
      assert.ok(publicFiles.includes(target),path);
      if (anchor) assert.ok((await readFile(join(dir,target),'utf8')).includes('id="'+anchor+'"'),path);
    }
  }
  const home = await readFile(join(dir,'index.html'),'utf8');
  assert.match(home,/商店版正在准备/);
  assert.match(home,/Google Drive/);
  assert.match(home,/v0\.11\.0/);
  assert.doesNotMatch(home,/立即安装|立即下载|chromewebstore\.google|microsoftedge\.microsoft/);
  for(const asset of ['library','preview','restore']) {
    assert.ok(home.includes('for="'+asset+'"') && home.includes('src="/'+asset+'.png"'));
  }
});

test('汇总隐私页与分商店页面完整保留对应公开政策和链接', async t => {
  const dir = await buildSite(await output(t));
  const both = await readFile(join(dir,'privacy.html'),'utf8');
  for (const id of ['chrome','edge']) {
    const html = await readFile(join(dir,id+'-privacy.html'),'utf8');
    const source = await readFile(join(root,'docs','submission',id+'-privacy.md'),'utf8');
    const article = html.match(/<article[^>]*>([\s\S]*?)<\/article>/)[1];
    // The combined page nests the policy headings under the browser name.
    assert.ok(both.includes(article.replaceAll('<h2>', '<h3>').replaceAll('</h2>', '</h3>')));
    assert.ok(both.includes('id="'+id+'"'));
    assert.ok(both.includes('href="#'+id+'"'));
    const visible = article.replace(/<[^>]+>/g,'').replaceAll('&amp;','&').replaceAll('&quot;','"').replace(/\s/g,'');
    const expected = source.split('\n').slice(1).join('\n').replace(/^(?:## |- |\d+\. )/gm,'')
      .replace(/\[([^\]]+)\]\([^)]+\)/g,'$1').replaceAll('**','').replace(/\s/g,'');
    assert.equal(visible,expected);
    for(const [,url] of source.matchAll(/\]\((https:[^)]+)\)/g)) assert.ok(article.includes('href="'+url+'"'));
    if (id==='edge') {
      assert.match(html,/Cloudflare Workers/);
      assert.doesNotMatch(html,/chrome|safari|firefox/i);
    }
  }
});

test('拒绝把包含本机资料或外部文件链接的目录当作网站目录', async t => {
  const dir = await buildSite(await output(t));
  const extra = join(dir,'private.json');
  await writeFile(extra,'private');
  await assert.rejects(buildSite(dir),/其他文件或链接/);
  assert.equal(await readFile(extra,'utf8'),'private');
  await unlink(extra);
  const outside = join(dir,'..','other');
  await writeFile(outside,'untouched');
  await unlink(join(dir,'index.html'));
  await link(outside,join(dir,'index.html'));
  await assert.rejects(buildSite(dir),/其他文件或链接/);
  assert.equal(await readFile(outside,'utf8'),'untouched');
});

test('网站验收只读公开文件和取消回调，拒绝不一致的资源、目标与缓存策略',async t=>{
  const folder=await buildSite(await output(t));
  const publicKey=generateKeyPairSync('rsa',{modulusLength:2048}).publicKey
    .export({type:'spki',format:'der'}).toString('base64');
  const cfg={brokerOrigin:'https://app.example.com', publicKey, itemId:extensionId(publicKey)};
  let mode='ok',calls=0;
  const send=async (url,opts)=>{
    ++calls;
    const u=new URL(url);
    assert.equal(u.origin,cfg.brokerOrigin);
    assert.equal(opts.credentials,'omit');
    assert.equal(opts.redirect,'manual');
    assert(!opts.headers&&!opts.body);
    if(u.pathname==='/oauth/callback'){
      assert.equal(u.searchParams.get('error'),'access_denied');
      assert.match(u.searchParams.get('state'),/^[\w-]{43}$/);
      const id=mode==='id'?'bad':cfg.itemId;
      return new Response(null,{status:302,headers:{
        Location:'https://'+id+'.chromiumapp.org/done'+u.search,
        'Cache-Control':mode==='cache'?'public':'no-store','Referrer-Policy':'no-referrer'
      }});
    }
    const name=u.pathname==='/'?'index.html':u.pathname.slice(1)+(u.pathname.includes('.')?'':'.html');
    assert(publicFiles.includes(name));
    return new Response(mode==='content'&&name==='privacy.html'?'old':await readFile(join(folder,name)));
  };
  await assert.rejects(checkSite({...cfg,itemId:'invalid'},send),/公钥/);
  assert.equal(calls,0);
  assert.deepEqual(await checkSite(cfg,send),{assets:publicFiles.length,contentMatches:true,cancelCallback:true});
  for(mode of ['id','cache','content'])await assert.rejects(checkSite(cfg,send),/网站内容|取消回调/);
});
