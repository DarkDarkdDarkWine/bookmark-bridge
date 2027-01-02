function setupMode() {
  $('withdrawn').hidden=!state.withdrawn;
  $('withdrawSetup').hidden=!!state.withdrawn||!state.locked;
  if(state.withdrawn){
    $('gateTitle').textContent='已撤回本机同意';
    $('gateNote').textContent=state.cleared?'本机缓存和关联已清除。':'已保留本机缓存和待传改动。';
    $('withdrawnNote').textContent=state.cleared?'如需再次使用，请重新同意并连接。':
      '重新同意后可以查看和备份本机收藏。已连接的库保持暂停，须另行恢复同步。';
    $('clearWithdrawn').hidden=!!state.cleared;
    return;
  }
  const online=chrome.runtime.getManifest().permissions.includes('identity');
  if(!online)$('gateTitle').textContent='试用书签桥';
  $('onlineInfo').hidden=!online;
  $('offlineInfo').hidden=online;
  $('connect').disabled=!online;
  $('forget').hidden=!state.locked;
  $('gateNote').textContent=state.locked?'本机保留了加密缓存，请连接原 Google 账号。':'通过 Google Drive 同步浏览器书签。';
}
// 重新加载以便各标签页一起丢弃旧的预览、编辑草稿、授权会话和已解密的列表。
onConsentChange(()=>{
  generation++;
  document.body.hidden=true;
  location.reload();
});
async function withdraw(){
  if(!confirm('撤回此浏览器的同意？所有书签桥页面将关闭预览并停止处理书签。已保存的本机数据会保留，未保存的编辑会丢失。已发出的操作可能完成。Google 账号授权和其他设备不受影响。'))return;
  try {await withdrawConsent();}
  catch(e){if(ready())toast(e.message);else note('gateError',e.message);}
}
$('withdrawConsent').onclick=$('withdrawSetup').onclick=withdraw;
$('renewConsent').onclick=async()=>{
  const token=state.clearToken;
  if(!confirm('同意书签桥重新读取和解密本机缓存，用于查看、编辑和备份？已连接的库仍会暂停。另行恢复同步后，书签、完整网址和删除记录会与 Google Drive 同步。'))return;
  try {await renewConsent(token);}
  catch(e){note('gateError',e.message);}
};
$('clearWithdrawn').onclick=async()=>{
  const token=state.clearToken;
  if(!confirm('清除本机缓存、授权记录、关联和写前备份？原生书签、Drive 数据和 Google 账号授权会保留。若要先备份，请取消并重新同意本机处理。'))return;
  if(!confirm('目前已停止读取缓存，无法核对待传数量。清除会永久舍弃所有未上传的本机改动，确定继续？'))return;
  try {await clearWithdrawn(token,true);}
  catch(e){note('gateError',e.message);}
};
async function connect(demo) {
  if(authorizing)return;
  generation++;
  authorizing=true;
  $('withdrawSetup').hidden=demo;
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
    $('withdrawSetup').hidden=true;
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
  $('withdrawConsent').hidden=!!state.demo;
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
