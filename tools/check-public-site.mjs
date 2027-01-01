// 只请求公开页面和合成的取消回调。无需登录，禁止沿重定向前往扩展回调。
import {randomBytes} from 'node:crypto';
import {mkdtemp, readdir, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildSite} from './build-site.mjs';
import {extensionId} from '../build-store.mjs';

export async function checkSite({brokerOrigin, itemId, publicKey}, send=fetch) {
  if (!/^https:\/\/(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(brokerOrigin) ||
      !/^[a-p]{32}$/.test(itemId) || !publicKey || extensionId(publicKey)!==itemId)
    throw Error('请核对正式 HTTPS 源、扩展 ID 和商店公钥。');
  const folder = await mkdtemp(join(tmpdir(),'bridge-public-'));
  const get = path => send(brokerOrigin+path,{
    credentials:'omit', redirect:'manual', cache:'no-store',
    referrerPolicy:'no-referrer', signal:AbortSignal.timeout(15000)
  });
  try {
    await buildSite(folder);
    const files = await readdir(folder);
    const checks = await Promise.allSettled(files.map(async name => {
      const path = name==='index.html' ? '/' : '/'+name.replace(/\.html$/,'');
      const expected = await readFile(join(folder,name));
      const res = await get(path);
      if(res.status!==200 || !Buffer.from(await res.arrayBuffer()).equals(expected))
        throw Error('网站内容与当前构建不一致 '+path);
    }));
    for(const check of checks)if(check.status==='rejected')throw check.reason;
    const state = randomBytes(32).toString('base64url');
    const res = await get('/oauth/callback?state='+state+'&error=access_denied');
    const target = 'https://'+itemId+'.chromiumapp.org/done?state='+state+'&error=access_denied';
    if(res.status!==302 || res.headers.get('Location')!==target ||
       res.headers.get('Cache-Control')!=='no-store' || res.headers.get('Referrer-Policy')!=='no-referrer')
      throw Error('取消回调地址或响应策略不匹配。');
    return {assets:files.length, contentMatches:true, cancelCallback:true};
  } finally {await rm(folder,{recursive:true,force:true});}
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {
    const file=join(import.meta.dirname,'../.store-local/edge-release.json');
    console.log(JSON.stringify(await checkSite(JSON.parse(await readFile(file,'utf8')))));
  } catch (error) {
    console.error(/^(请核对正式|网站内容与|取消回调)/.test(error.message)
      ? error.message : '检查未完成，请核对本机发布配置、公钥、网络和服务状态。');
    process.exitCode=1;
  }
}
