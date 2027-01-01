import {sync} from './client.mjs';

const api = globalThis.browser ?? globalThis.chrome;
const name = 'bookmark-bridge-cloud-sync';
let scheduling, syncing;

// 后台随时会休眠。每次被唤醒都核对闹钟，已有的正常闹钟不重置倒计时。
function ensureAlarm() {
  scheduling ??= (async () => {
    const alarm = await api.alarms.get(name);
    if (alarm?.periodInMinutes !== 1) {
      await api.alarms.create(name, {delayInMinutes:1, periodInMinutes:1});
    }
  })().catch(() => {
    console.warn('书签桥暂时无法安排自动同步，下次唤醒将重试。');
  }).finally(() => { scheduling = undefined; });
  return scheduling;
}

function refresh() {
  syncing ??= Promise.resolve().then(() => sync({background:true})).catch(() => {
    // 不记录响应、令牌、网址或其他账户信息。
    console.warn('书签桥后台同步未完成，请打开收藏页查看状态。');
  }).finally(() => { syncing = undefined; });
  return Promise.all([ensureAlarm(), syncing]);
}

api.action.onClicked.addListener(() => {
  void ensureAlarm();
  return api.tabs.create({url:api.runtime.getURL('index.html')});
});
api.runtime.onInstalled.addListener(refresh);
api.runtime.onStartup.addListener(refresh);
api.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === name) return refresh();
});
void ensureAlarm();
