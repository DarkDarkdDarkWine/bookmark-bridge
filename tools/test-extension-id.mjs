// 本地解压扩展仅需 SPKI 公钥来稳定 ID。不要保存或上传私钥。
import {generateKeyPairSync} from 'node:crypto';
import {mkdir,readFile,writeFile,lstat} from 'node:fs/promises';
import {join} from 'node:path';
import {extensionId} from '../build-store.mjs';

const dir=join(import.meta.dirname,'..','.store-local');
const browser=process.argv[2]||'chrome';
if(!['chrome','edge'].includes(browser))throw Error('请选择 chrome 或 edge。');
const path=join(dir,browser+'-test.json');
await mkdir(dir,{recursive:true,mode:0o700});
if(!(await lstat(dir)).isDirectory())throw Error('配置目录无效。');
let config;
try {config=JSON.parse(await readFile(path,'utf8'));}
catch(e) {
  if(e.code!=='ENOENT')throw e;
  const {publicKey}=generateKeyPairSync('rsa',{modulusLength:2048,publicKeyEncoding:{type:'spki',format:'der'}});
  const key=publicKey.toString('base64');
  config={publicKey:key,itemId:extensionId(key),clientId:''};
  if(browser==='edge')config.brokerOrigin='';
  await writeFile(path,JSON.stringify(config,null,2)+'\n',{flag:'wx',mode:0o600});
}
if(config.itemId!==extensionId(config.publicKey))throw Error('检查配置中的公钥和扩展 ID。');
console.log(browser,'测试扩展 ID',config.itemId);
console.log('在 .store-local/'+browser+'-test.json 中填写测试项目签发的'+
  (browser==='edge'?' Web 客户端 clientId 和授权服务 brokerOrigin。':' Chrome 扩展客户端 clientId。'));
