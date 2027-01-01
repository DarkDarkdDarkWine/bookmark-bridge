function setupMode() {
  const online=chrome.runtime.getManifest().permissions.includes('identity');
  if(!online)$('gateTitle').textContent='试用书签桥';
  $('onlineInfo').hidden=!online;
  $('offlineInfo').hidden=online;
  $('connect').disabled=!online;
  $('forget').hidden=!state.locked;
  $('gateNote').textContent=state.locked?'本机保留了加密缓存，请连接原 Google 账号。':'通过 Google Drive 同步浏览器书签。';
}
async function connect(demo) {
  if(authorizing)return;
  generation++;
  authorizing=true;
  $('setupForm').inert=true;
  $('retry').hidden=true;
  note('gateError');
  let task;
  try {
    $('gateTitle').textContent=demo?'正在载入示例…':'正在核对 Google Drive…';
    task=await setup({demo});
    if(!demo) {
      $('gateTitle').textContent=task.creating?'核对首次上传':'核对云端收藏';
      $('setupForm').hidden=true;
      note('seedSummary',task.seedSummary);
      $('auth').hidden=false;
      $('proceed').textContent=task.creating?'确认上传并建库':'确认连接';
      const approved=await new Promise(resolve=>{
        $('proceed').onclick=()=>resolve(true);
        $('cancelSetup').onclick=()=>resolve(false);
        $('cancelSetup').focus();
      });
      $('proceed').onclick=$('cancelSetup').onclick=null;
      $('auth').hidden=true;
      if(!approved){task.cancel();return;}
      $('gateTitle').textContent='正在连接收藏…';
    }
    const result=await task.complete();
    update(result);
    if(!demo&&!result.native)$('nativeSettings').click();
  }catch(e) {
    note('gateError',/^[一-鿿]/u.test(e.message)?e.message:'未能完成连接，请重新核对。');
  }finally{
    $('auth').hidden=true;
    note('seedSummary');
    $('setupForm').inert=false;
    $('setupForm').hidden=false;
    $('gateTitle').textContent=state?.locked?'重新连接收藏':'连接你的收藏';
    if(!ready())setupMode();
    authorizing=false;
  }
}
$('setupForm').onsubmit=e=>{e.preventDefault();if(!$('connect').disabled)connect(false);};
$('demo').onclick=()=>connect(true);
$('forget').onclick=async()=>{
  const token=state.clearToken;
  if(!confirm('将移除本机的加密缓存和写前备份。浏览器原生书签及 Drive 内容会保留。确认清除？'))return;
  try {update(await forgetLocal(false,token));note('gateError');}
  catch(e){note('gateError',e.message);}
};
function renderConnection(){
  const paused=!!state.paused;
  $('pause').hidden=$('restoreFile').hidden=!!state.demo;
  $('pauseLabel').textContent=paused?'恢复同步':'暂停同步';
  $('clearLocal').hidden=!paused;
  $('reauth').hidden=!!state.demo||paused||!state.message?.includes('重新授权');
  if(paused){
    $('sync').hidden=true;
    $('status').dataset.mode='paused';
    $('status').textContent='已暂停';
    $('scopeNote').textContent='仅在本机保存。恢复时会同步暂停期间的改动和删除。';
  }
}
$('pause').onclick=async()=>{
  const resume=!!state.paused;
  if(resume&&!confirm('恢复后会同步暂停期间的改动和删除，包括已关联的原生书签。继续？'))return;
  generation++;
  $('pause').disabled=true;
  try {update(await setPaused(!resume));}
  catch(e){toast(e.message);}
  finally {$('pause').disabled=false;}
};
$('clearLocal').onclick=async()=>{
  const {clearToken,pending}=state;
  if(!confirm('清除本机的缓存、关联、授权记录和写前备份？浏览器原生书签与 Drive 数据会保留。请先导出需要的备份。'))return;
  if(pending&&!confirm('仍有 '+pending+' 条未上传的记录，清除后无法恢复这些本机改动。确定舍弃？'))return;
  generation++;
  $('clearLocal').disabled=true;
  try {update(await forgetLocal(true,clearToken));}
  catch(e){toast(e.message);}
  finally {$('clearLocal').disabled=false;}
};
$('reauth').onclick=async()=>{
  $('reauth').disabled=true;
  try {update(await reauthorize());}
  catch(e){toast(e.message);}
  finally {$('reauth').disabled=false;}
};
$('restoreFile').onclick=()=>$('backupFile').click();
$('backupFile').onchange=async()=>{
  const file=$('backupFile').files[0];
  $('backupFile').value='';
  if(!file||!confirm('生成包含完整网址和标题的明文 HTML 文件？请在隔离的浏览器配置中打开或导入，避免重复。现有书签不会改变。'))return;
  try {
    const link=node('a');
    link.href=URL.createObjectURL(await exportBackup(file));
    link.download='BookmarkBridge-recovered-'+Date.now()+'.html';
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),60000);
    toast('已请求下载明文书签，请妥善保管。');
  } catch {toast('请使用当前收藏库的完整 .bbcloud 备份。');}
};
