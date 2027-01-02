import {nativeAction} from './client.mjs';
const $=id=>document.getElementById(id);
const panel=$('nativePanel'),summary=$('nativeSummary'),note=$('nativeNote');
let task,token,working=false;
function render(s) {
  const live=s&&s.native;
  $('nativeSettings').hidden=!s||s.demo||s.sandbox;
  $('nativeLabel').textContent=s?.nativeError?'原生书签 · 待核对':live?'原生书签 · 已开启':'原生书签设置';
  $('nativeState').textContent=live?'已关联原生书签':'关联原生书签';
  $('nativePreview').hidden=$('nativeTest').hidden=!!live;
  $('nativeStop').hidden=!live;
  $('nativeReview').hidden=!s?.nativeReview;
  $('nativeBackup').hidden=!s?.nativeBackup;
  $('nativeError').textContent=s?.nativeError||'';
  if(!s||s.setup)panel.close();
}
document.addEventListener('native-state',e=>render(e.detail));
function reset() {
  token=task=null;
  $('nativeConfirm').hidden=true;
  summary.textContent='';
  note.textContent='';
}
$('nativeSettings').onclick=()=>{reset();panel.showModal();};
$('nativeClose').onclick=()=>panel.close();
panel.oncancel=e=>{if(working)e.preventDefault();};
function confirmTask(action,value,label,message) {
  task=action;token=value;
  summary.textContent=message;
  $('nativeConfirm').textContent=label;
  $('nativeConfirm').hidden=false;
}
function reviewMessage({direction,count,addedCount,titles,addedTitles}) {
  const upload=direction==='upload';
  const lines=[(upload?'本机 → Google Drive 和其他设备':'Google Drive → 本机')+
    '。新增 '+addedCount+' 项，移除 '+count+' 项。'];
  if(upload&&addedCount)lines.push('请确认浏览器自动同步带来的收藏也可以上传。写前备份不包含本批新增项。');
  if(count)lines.push('',upload?'将移入插件回收站并从其他设备移除':'将从本机移除，可在插件回收站恢复',titles.join('\n'));
  if(addedCount)lines.push('',upload?'将上传到 Google Drive':'将添加到本机',addedTitles.join('\n'));
  return lines.join('\n');
}
async function act(action,value) {
  if(working)return;
  reset();
  working=true;
  for(const b of panel.querySelectorAll('button'))b.disabled=true;
  note.textContent='正在核对，请保留本页…';
  try {
    const result=await nativeAction(action,value);
    note.textContent='';
    if(action==='preview') {
      if(result.blocked)summary.textContent=result.info;
      else confirmTask('activate',result.token,'确认启用双向同步',result.info);
    }else if(action==='review'){
      confirmTask('approve',result.token,result.direction==='upload'?'确认上传本批变更':'确认写入本机',reviewMessage(result));
    }else if(action==='test')note.textContent=result;
    else if(action==='backup'){
      const link=document.createElement('a');
      link.href=URL.createObjectURL(result);
      link.download='BookmarkBridge-before-'+Date.now()+'.bbcloud';
      link.click();
      setTimeout(()=>URL.revokeObjectURL(link.href),60000);
      note.textContent='已请求下载写前加密备份，请另存密钥。';
    }else{
      render(result);
      note.textContent=result.nativeError?'请核对上方提示。':result.native?'已启用原生双向同步。':'已停用，保留浏览器书签和云端记录。';
      document.dispatchEvent(new Event('native-refresh'));
    }
  }catch(e){note.textContent=e.message||'无法完成操作，请重新核对。';}
  finally{
    working=false;
    for(const b of panel.querySelectorAll('button'))b.disabled=false;
  }
}
$('nativeConfirm').onclick=()=>act(task,token);
$('nativePreview').onclick=()=>act('preview');
$('nativeReview').onclick=()=>act('review');
$('nativeBackup').onclick=()=>act('backup');
$('nativeTest').onclick=()=>confirmTask('test',null,'运行隔离自检','在本机书签栏末尾创建临时测试目录，用示例核对增删改移与恢复，结束后仅撤销本次测试项。自检不会上传到书签桥。浏览器自带同步可能短暂显示此目录。');
$('nativeStop').onclick=()=>confirmTask('stop',null,'确认停用','停用后原生收藏与插件收藏将分别保留，新修改不会互传。重新启用前需再次核对一致性。');
