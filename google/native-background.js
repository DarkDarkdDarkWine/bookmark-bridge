// 后台可能在事件间休眠，重新唤醒时仍用已持久化的快照复核。
let timer, importing=false;
function changed() {
  clearTimeout(timer);
  if(importing)return;
  timer=setTimeout(()=>{
    void sync({background:true,event:true}).catch(()=>{
      console.warn('请在书签桥核对原生同步状态。');
    });
  },1500);
}
for(const event of ['onCreated','onChanged','onMoved','onRemoved','onChildrenReordered']) {
  api.bookmarks[event]?.addListener(changed);
}
api.bookmarks.onImportBegan?.addListener(()=>{importing=true;clearTimeout(timer);});
api.bookmarks.onImportEnded?.addListener(()=>{importing=false;changed();});
