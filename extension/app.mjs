import { bridge } from './bridge.mjs';
import { latestSnapshot, writePacket, makePacket, snapshotDigest, SyncPending, verifyPrevious } from './exchange.mjs';
import { paths, readBackup, MAX_BYTES, requireThat } from './model.mjs';

const app = bridge(chrome);
const $ = id => document.getElementById(id);
const roles = [...document.querySelectorAll('[name=role]')];
const labels = { create: '新增', update: '更新', conflict: '冲突', missing: '源缺失', keep: '不变' };
let source, review, recovery;
let busy = false;

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function notify(message, error = false) {
  $('notice').textContent = message;
  $('notice').hidden = !message;
  $('notice').classList.toggle('error', error);
  if (message) $('notice').scrollIntoView({ block: 'nearest' });
}

// 多个扩展页共用同一把锁。关闭页面后由浏览器释放。
async function run(task, background = false) {
  if (busy) return;
  busy = true;
  document.querySelector('main').inert = true;
  if (!background) notify('');
  try {
    await navigator.locks.request('edge-bridge', task);
  } catch (error) {
    if (error.name !== 'AbortError') notify(error.message, true);
  } finally {
    document.querySelector('main').inert = false;
    busy = false;
  }
}

function on(id, fn) {
  $(id).addEventListener('click', () => run(fn));
}

function download(name, data, type = 'application/json') {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = el('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function tree(nodes, links = false) {
  const list = el('ul', undefined, 'tree');
  const parents = new Map([[null, list]]);
  for (const n of nodes) {
    const item = el('li');
    const name = n.title || '（无标题）';
    if (n.url === undefined) {
      const children = el('ul', undefined, 'tree');
      parents.set(n.id, children);
      item.append(el('strong', name), children);
    } else {
      const title = el(links ? 'a' : 'span', name);
      if (links) title.href = n.url;
      item.append(title, el('small', n.url));
    }
    parents.get(n.parentId).append(item);
  }
  return list;
}

async function showSource() {
  $('source').hidden = false;
  $('packet').disabled = $('publish').disabled = $('html').disabled = true;
  $('sourceMeta').textContent = '请刷新预览';
  $('sourceTree').replaceChildren();
  source = await app.sourcePreview();
  $('sourceMeta').textContent = '下次导出 v' + source.revision + ' · 共 ' + source.nodes.length + ' 项';
  $('sourceTree').replaceChildren(tree(source.nodes));
  $('packet').disabled = $('publish').disabled = $('html').disabled = false;
}

on('reload', showSource);
on('packet', async () => {
  pause();
  const s = await app.publish(source);
  const packet = await makePacket(s);
  download(packet.name, packet.text);
  await showSource();
  notify('已请求下载 v' + s.revision + '。请将文件原名保存至 OneDrive 专用目录。下载成功与云端上传状态请分别核对。');
});
on('publish', async () => {
  const s = await app.publish(source);
  const name = 'edge-' + s.sourceId.slice(0, 8) + '-v' + s.revision + '.json';
  download(name, JSON.stringify(s, null, 2));
  await showSource();
  notify('已请求下载 ' + name + '。请把文件交给接收端。');
});
on('html', async () => {
  const previous = source;
  await showSource();
  requireThat(JSON.stringify(previous) === JSON.stringify(source), '来源已变化，请核对更新后的预览再下载。');
  const page = '<!doctype html><html lang="zh-CN"><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; style-src &#39;unsafe-inline&#39;">' +
    '<meta name="referrer" content="no-referrer"><title>书签桥 · 只读目录</title>' +
    '<style>body{font:16px/1.8 system-ui;max-width:740px;margin:6vh auto;padding:0 18px;color:#163c34}' +
    'ul{list-style:none;padding-left:1em;border-left:1px solid #d2e0d9}li{margin:9px 0;overflow-wrap:anywhere}' +
    'a{color:#116353}small{display:block;color:#5d706a}</style>' +
    '<h1>书签桥</h1><p>只读目录 · 导出于 ' + new Date().toLocaleString() + '</p>' +
    tree(source.nodes, true).outerHTML + '</html>';
  download('edge-reading.html', page, 'text/html;charset=utf-8');
  notify('已请求下载当前预览的只读网页。可在 Safari 直接打开，无需导入书签。');
});

const interrupted = '写入中断，已暂停导入。请到「备份与恢复」下载备份，在新测试配置中恢复副本并核对。';
async function showTarget() {
  const state = await app.status();
  $('target').hidden = false;
  $('binding').textContent = state.head
    ? '已绑定 ' + state.head.sourceId + ' · 已确认 v' + state.head.revision
    : '尚未绑定来源。首次确认后只接受同一来源的快照。';
  $('choose').disabled = !!state.pending;
  if (state.pending) {
    connection(null);
    $('exchange').hidden = true;
    notify(interrupted, true);
  }
  return state;
}

function nodeCell(n, names) {
  if (!n) return el('td', '—');
  const cell = el('td', names.get(n.id) || n.title || '（无标题）');
  cell.append(el('small', n.url ?? '文件夹'));
  return cell;
}

function renderReview(data) {
  review = data;
  const { snapshot, actions, targets, count, needsConfirm } = data;
  const srcNames = paths(snapshot.nodes);
  const dstNames = paths(targets);
  $('version').textContent = '来源 ' + snapshot.sourceId + ' · v' + snapshot.revision;
  $('summary').replaceChildren(...Object.entries(labels).map(([kind, label]) =>
    el('span', label + ' ' + actions.filter(a => a.kind === kind).length, kind)));
  $('rows').replaceChildren(...actions.map(a => {
    const row = el('tr', undefined, a.kind);
    const sourceCell = nodeCell(a.source, srcNames);
    if (a.kind === 'missing') sourceCell.prepend(el('small', '上次同步时'));
    row.append(el('td', labels[a.kind]), nodeCell(a.target ?? a.collision, dstNames),
      sourceCell, el('td', a.reason));
    return row;
  }));
  $('hint').textContent = count
    ? '确认后先备份整个接收目录，再执行上表中的新增和更新。请勿同时编辑书签。'
    : needsConfirm ? '仅记录来源和版本，不写入书签。' : '没有待写入的变更。';
  $('apply').textContent = count ? '备份并确认写入 ' + count + ' 项' : '确认版本';
  $('apply').hidden = !needsConfirm;
  $('review').hidden = false;
}

function selectFile(buttonId, inputId, reset, display) {
  const input = $(inputId);
  $(buttonId).onclick = () => input.click();
  input.onchange = () => {
    const file = input.files[0];
    input.value = '';
    if (!file) return;
    run(async () => {
      reset();
      requireThat(!file.name.startsWith('edge-bridge-test.'),
        '请在「OneDrive 文件夹」中选择整个目录，以便校验最新版本和文件完整性。');
      requireThat(file.size <= MAX_BYTES, '文件超过 1 MiB，拒绝读取。');
      let data;
      try { data = JSON.parse(await file.text()); } catch { throw new Error('文件不是有效的 JSON。'); }
      await display(data);
    });
  };
}

selectFile('choose', 'snapshotFile', () => {
  clearFolderPreview();
  $('review').hidden = true;
  $('backups').hidden = true;
  $('history').setAttribute('aria-expanded', 'false');
}, async data => renderReview(await app.preview(data)));

on('apply', async () => {
  $('review').hidden = true;
  const folderReview = fromDirectory;
  let result;
  try {
    if (fromDirectory) {
      const current = await latestSnapshot(directory, (await app.status()).head ?? {});
      requireThat(JSON.stringify(current) === JSON.stringify(review.snapshot),
        '共享目录在预览后发生了变化，请重新检查目录。');
      fromDirectory = false;
    }
    result = await app.apply(review);
  } catch (error) {
    if (folderReview) {
      clearFolderPreview();
      $('folderStatus').textContent = '请重新检查共享目录。';
    }
    if ((await showTarget()).pending) throw new Error(error.message + ' ' + interrupted);
    throw error;
  }
  await showTarget();
  if (folderReview) $('folderStatus').textContent = '已确认共享快照 v' + review.snapshot.revision + '。';
  renderReview(await app.preview(review.snapshot));
  notify(result.count ? '已备份并写入 ' + result.count + ' 项。下表是写入后的复查结果。' : '已记录版本，未改动书签。');
});

function previewBackup(raw) {
  recovery = readBackup(raw);
  $('restoreMeta').textContent = '将新建「书签桥 · 恢复 ' + recovery.id + '」 · ' + recovery.nodes.length + ' 项';
  $('restoreTree').replaceChildren(tree(recovery.nodes));
  $('restore').disabled = !recovery.nodes.length;
  if (!recovery.nodes.length) $('restoreMeta').textContent = '当时目录为空，无需恢复。';
  $('restoreReview').hidden = false;
  $('restoreReview').scrollIntoView({ block: 'nearest' });
}

selectFile('openBackup', 'backupFile', () => { $('restoreReview').hidden = true; }, previewBackup);
on('restore', async () => {
  $('restoreReview').hidden = true;
  const title = await app.restore(recovery);
  notify('已在「其他书签」下新建「' + title + '」。原接收目录未改动。');
});

on('history', async () => {
  clearFolderPreview();
  $('backups').hidden = !$('backups').hidden;
  $('history').setAttribute('aria-expanded', String(!$('backups').hidden));
  if ($('backups').hidden) return;
  $('review').hidden = true;
  $('restoreReview').hidden = true;
  const list = await app.backups();
  $('historyList').replaceChildren(...list.map(b => {
    const row = el('div', undefined, 'history-row');
    const save = el('button', '下载', 'link');
    const show = el('button', '预览恢复', 'light');
    save.onclick = () => download('backup-' + b.id + '.json', JSON.stringify(b, null, 2));
    show.onclick = () => previewBackup(b);
    const time = new Date(b.time).toLocaleString();
    row.append(el('span', time + ' · ' + b.nodes.length + ' 项 · ' + b.id.slice(0, 8)), save, show);
    return row;
  }));
  if (!list.length) $('historyList').textContent = '此配置暂无备份。';
});

function updateSetup() {
  $('create').disabled = !($('isolated').checked && roles.some(r => r.checked));
}
for (const input of [...roles, $('isolated')]) input.onchange = updateSetup;

let directory, fromDirectory = false, autoTimer, publishing;
function pause() {
  clearInterval(autoTimer);
  $('watch').checked = false;
}

function clearFolderPreview() {
  pause();
  if (fromDirectory) $('review').hidden = true;
  fromDirectory = false;
}

function showExchange(role) {
  publishing = role === 'source';
  $('exchange').hidden = false;
  $('selectFolder').hidden = !window.showDirectoryPicker;
  $('packet').hidden = !publishing;
  $('dropFolder').hidden = publishing || !DataTransferItem.prototype.getAsFileSystemHandle;
  $('folderHint').textContent = publishing
    ? '建议选择 OneDrive / 书签桥 / 隔离测试，仅发布合成数据。也可以下载快照包，按原文件名另存到该目录。'
    : '选择发布端使用的 OneDrive / 书签桥 / 隔离测试，仅读取并校验快照。确认前不会写入书签。';
  $('transfer').textContent = publishing ? '发布到目录' : '检查新版本';
  $('watchLabel').textContent = publishing
    ? '此页打开时每 30 秒检查来源，有变化时自动发布合成快照'
    : '此页打开时每 30 秒检查快照，只提示预览';
}

function connection(dir) {
  clearFolderPreview();
  directory = dir;
  $('newDir').hidden = true;
  $('newDirCheck').checked = false;
  $('disconnect').hidden = !dir;
  $('transfer').disabled = !dir;
  $('watch').disabled = !dir || publishing;
  $('folderStatus').textContent = dir
    ? '已选择「' + (dir.name || '本地目录') + '」。' + (publishing ? '手动发布一次后可开启自动检查。' : '点击「检查新版本」开始预览。')
    : '已断开，停止自动检查。';
}

$('selectFolder').onclick = async () => {
  pause();
  try {
    const handle = await window.showDirectoryPicker({ id: 'bookmark-bridge', mode: publishing ? 'readwrite' : 'read' });
    connection(handle);
    notify('');
  } catch (error) {
    if (error.name !== 'AbortError') notify(error.message, true);
  }
};
$('dropFolder').ondragover = event => {
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
  $('dropFolder').classList.add('over');
};
$('dropFolder').ondragleave = () => $('dropFolder').classList.remove('over');
$('dropFolder').ondrop = async event => {
  event.preventDefault();
  $('dropFolder').classList.remove('over');
  if (publishing || busy) return;
  pause();
  const items = event.dataTransfer.items;
  try {
    requireThat(items.length === 1 && items[0].kind === 'file', '请只拖入一个专用文件夹。');
    const handle = await items[0].getAsFileSystemHandle();
    requireThat(handle?.kind === 'directory', '请拖入文件夹，不能只拖入单个文件。');
    requireThat(await handle.queryPermission({ mode: 'read' }) === 'granted', '请改用「选择专用目录」授予读取权限。');
    connection(handle);
    notify('');
  } catch (error) {
    notify(error.message, true);
  }
};
on('disconnect', () => connection(null));

async function transfer(automatic) {
  const state = await app.status();
  const stamp = new Date().toLocaleTimeString();
  try {
    if (publishing) {
      const next = await app.sourcePreview();
      const last = await latestSnapshot(directory, { sourceId: state.sourceId });
      const { lastPublication } = await chrome.storage.local.get('lastPublication');
      const newDirectory = !last && lastPublication && !automatic;
      $('newDir').hidden = !newDirectory;
      if (!(newDirectory && $('newDirCheck').checked)) await verifyPrevious(last, lastPublication);
      requireThat(!last || last.revision <= state.revision, '共享目录中的版本领先，请检查发布端。');
      if (!automatic) {
        requireThat(JSON.stringify(next) === JSON.stringify(source), '来源变化，请刷新预览后再发布。');
      }
      let published = last;
      if (last && JSON.stringify(last.nodes) === JSON.stringify(next.nodes)) {
        $('folderStatus').textContent = stamp + ' · 内容与 v' + last.revision + ' 一致，未生成新文件。';
      } else {
        const packet = await app.publish(next);
        await writePacket(directory, packet);
        published = packet;
        $('folderStatus').textContent = stamp + ' · 已发布 v' + packet.revision + ' 至本机「' + (directory.name || '所选目录') + '」。云端状态请看 OneDrive。';
      }
      if (published.revision !== lastPublication?.revision) {
        await chrome.storage.local.set({ lastPublication: {
          sourceId: published.sourceId, revision: published.revision, sha256: await snapshotDigest(published),
        } });
      }
      $('newDir').hidden = true;
      $('newDirCheck').checked = false;
      await showSource();
      $('watch').disabled = false;
    } else {
      const packet = await latestSnapshot(directory, state.head ?? {});
      if (!packet) {
        if (fromDirectory) $('review').hidden = true;
        fromDirectory = false;
        $('folderStatus').textContent = stamp + ' · 暂无待确认的完整快照。';
        return;
      }
      if (automatic && !$('review').hidden && review.needsConfirm) {
        if (fromDirectory && JSON.stringify(packet) === JSON.stringify(review.snapshot)) return;
        pause();
        if (fromDirectory) $('apply').hidden = true;
        $('folderStatus').textContent = stamp + ' · 有新版本，已暂停。点击「检查新版本」后重新核对。';
        return;
      }
      const next = await app.preview(packet);
      $('backups').hidden = true;
      $('history').setAttribute('aria-expanded', 'false');
      renderReview(next);
      fromDirectory = true;
      $('folderStatus').textContent = stamp + ' · 发现 v' + packet.revision + '，请核对下方预览。';
    }
  } catch (error) {
    if (error instanceof SyncPending) {
      if (fromDirectory) {
        $('review').hidden = true;
        fromDirectory = false;
      }
      $('folderStatus').textContent = stamp + ' · ' + error.message +
        ($('watch').checked ? ' 将自动重试。' : ' 稍后可手动重试。');
      return;
    }
    clearFolderPreview();
    $('folderStatus').textContent = stamp + ' · 已暂停，请检查目录和文件。';
    throw error;
  }
}
on('transfer', () => transfer(false));
$('watch').onchange = () => {
  if (!$('watch').checked) return pause();
  autoTimer = setInterval(() => run(() => transfer(true), true), 30000);
};

async function start() {
  const state = await app.status();
  $('setup').hidden = !!state;
  if (state && !state.pending) showExchange(state.role);
  if (state?.role === 'source') await showSource();
  else if (state?.role === 'target') await showTarget();
  else updateSetup();
}

on('create', async () => {
  requireThat($('isolated').checked, '请先确认正在使用临时配置。');
  await app.setup(roles.find(r => r.checked).value);
  await start();
});
run(start);
