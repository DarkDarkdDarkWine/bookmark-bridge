import {getState, preview, add, sync, setup, lock, backup} from './client.mjs';

const $ = id => document.getElementById(id);
const node = (tag, text, cls) => {
  const el = document.createElement(tag);
  if (text != null) el.textContent = text;
  if (cls) el.className = cls;
  return el;
};
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS(svg.namespaceURI, 'use');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  use.setAttribute('href', '#i-' + name);
  svg.append(use);
  return svg;
}
function note(id, text = '') {
  $(id).textContent = text;
  $(id).hidden = !text;
}
const normalize = text => text.trim().normalize('NFC').toLocaleLowerCase();
function address(value) {
  try {
    const url = new URL(value);
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url;
  } catch {}
}
const params = new URLSearchParams(location.search);
let draft = params.get('add') === '1' ? {title: params.get('title') || '', url: params.get('url') || ''} : null;
if (location.search) history.replaceState(null, '', location.pathname);

let state, current = 'root', recentOnly = false, books = [], dirs = new Map(), ranks = new Map();
let pending, isFolder, saving = false, authorizing = false, busy = false, timer, failure = '';
const ready = () => state && !state.setup && !state.locked;
function toast(message) {
  clearTimeout(timer);
  note('toast', message);
  timer = setTimeout(() => note('toast'), 3600);
}

function indexTree() {
  books = [];
  dirs = new Map();
  ranks = new Map(state.recent.map((id, i) => [id, i]));
  function walk(id, title, items, ancestors, path) {
    const dir = {id, title, path, children: [], count: 0};
    dirs.set(id, dir);
    for (const entry of items) {
      if (entry.children) {
        const child = walk(entry.id, entry.title, entry.children, [...ancestors, entry.id], [...path, entry.title]);
        dir.children.push(child);
        dir.count += child.count;
      } else {
        books.push({...entry, dir, ancestors, address:address(entry.url),
          search:normalize([entry.title, entry.url, ...path].join(' '))});
        dir.count++;
      }
    }
    return dir;
  }
  walk('root', '顶层', state.tree, ['root'], []);
  if (!dirs.has(current)) current = 'root';
}
function menu(open) {
  $('library').classList.toggle('menu-open', open);
  $('openMenu').setAttribute('aria-expanded', String(open));
}
$('openMenu').onclick = () => menu(true);
$('closeMenu').onclick = $('scrim').onclick = () => menu(false);
function choose(id, recent = false) {
  current = dirs.has(id) ? id : 'root';
  recentOnly = recent;
  $('search').value = '';
  $('sort').value = recent ? 'recent' : 'group';
  menu(false);
  showResults();
  window.scrollTo(0, 0);
}
$('all').onclick = () => choose('root');
$('recent').onclick = () => choose('root', true);
function drawFolders() {
  function list(dir) {
    const ul = node('ul');
    for (const item of dir.children) {
      const li = node('li'), button = node('button');
      button.dataset.dir = item.id;
      button.title = item.path.join(' › ');
      button.append(icon('folder'), node('span', item.title, 'truncate'), node('span', item.count, 'number'));
      button.onclick = () => choose(item.id);
      li.append(button);
      if (item.children.length) li.append(list(item));
      ul.append(li);
    }
    return ul;
  }
  $('folders').replaceChildren(list(dirs.get('root')));
  $('allCount').textContent = books.length;
  $('recentCount').textContent = books.filter(b => ranks.has(b.id)).length;
}
function card(book, grouped) {
  const link = node(book.address ? 'a' : 'div', null, 'bookmark');
  const host = book.address?.hostname.replace(/^www\./i, '') || '不支持的网址';
  if (book.address) {
    link.href = book.address.href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.title = book.title + '\n' + book.url;
  }
  const color = Array.from(host).reduce((sum, c) => sum + c.codePointAt(0), 0) % 6;
  const mark = node('span', host.charAt(0).toUpperCase(), 'mark tone' + color);
  mark.setAttribute('aria-hidden', 'true');
  const text = node('div');
  const location = !grouped && book.dir.path.length ? ' · ' + book.dir.path.join(' › ') : '';
  text.append(node('bdi', book.title || host, 'truncate'), node('small', host + location, 'truncate'));
  link.append(mark, text);
  if (book.address) link.append(icon('arrow'));
  return link;
}
function showResults() {
  if (!ready()) return;
  const selected = dirs.get(current);
  const terms = normalize($('search').value).split(/\s+/).filter(Boolean);
  const items = books.filter(b => b.ancestors.includes(current) && (!recentOnly || ranks.has(b.id)) &&
    terms.every(term => b.search.includes(term)));
  const sort = $('sort').value;
  if (sort === 'recent') items.sort((a,b) => (ranks.get(a.id) ?? Infinity) - (ranks.get(b.id) ?? Infinity));
  if (sort === 'name') items.sort((a,b) => a.title.localeCompare(b.title, 'zh-CN', {numeric:true}));
  const title = recentOnly ? '最近添加' : current === 'root' ? '全部书签' : selected.title;
  $('heading').textContent = title;
  note('parentPath', selected.path.slice(0,-1).join(' › '));
  $('count').textContent = (terms.length ? '找到 ' : '共 ') + items.length + ' 条书签';
  $('all').classList.toggle('active', !recentOnly && current === 'root');
  $('recent').classList.toggle('active', recentOnly);
  $('folders').querySelectorAll('button').forEach(b => b.classList.toggle('active', b.dataset.dir === current));
  const grouped = sort === 'group', groups = new Map();
  if (grouped) {
    for (const dir of dirs.values()) groups.set(dir, []);
    for (const item of items) groups.get(item.dir).push(item);
  } else groups.set(selected, items);
  const fragment = document.createDocumentFragment();
  for (const [dir, rows] of groups) {
    if (!rows.length) continue;
    const section = node('section', null, 'group');
    if (grouped) {
      const h = node('h2');
      h.append(icon('folder'), node('span', dir.path.join(' › ') || '顶层书签'), node('small', rows.length));
      section.append(h);
    }
    const grid = node('div', null, 'cards');
    for (const book of rows) grid.append(card(book, grouped));
    section.append(grid);
    fragment.append(section);
  }
  $('results').replaceChildren(fragment);
  $('empty').hidden = items.length > 0;
  $('emptyTitle').textContent = terms.length ? '没有匹配的书签' : recentOnly ? '暂无最近添加的书签' : '这里还没有书签';
  $('emptyNote').textContent = terms.length ? '换个关键词，或在全部书签中搜索。' : '点击「新增书签」收藏第一个网址。';
  $('clearSearch').hidden = !terms.length;
}
$('search').oninput = $('sort').onchange = showResults;
$('clearSearch').onclick = () => { $('search').value = ''; showResults(); $('search').focus(); };
document.addEventListener('keydown', event => {
  if (!ready() || $('dialog').open) return;
  if (event.key === 'Escape') menu(false);
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    menu(false);
    $('search').select();
  }
});

function parentOptions(id) {
  $('parentId').replaceChildren(...Array.from(dirs.values(), dir => new Option(dir.path.join(' › ') || '顶层', dir.id)));
  $('parentId').value = id;
}
function editing(message = '') {
  pending = null;
  $('dialogTitle').textContent = isFolder ? '新建文件夹' : '新增书签';
  $('fields').hidden = $('preview').hidden = false;
  $('review').hidden = $('edit').hidden = $('confirm').hidden = true;
  $('summary').replaceChildren();
  note('formError', message);
}
function openEntry(folder, initial = {}) {
  menu(false);
  isFolder = folder;
  $('title').value = initial.title || '';
  $('url').value = initial.url || '';
  $('urlField').hidden = $('url').disabled = folder;
  parentOptions(current);
  editing();
  $('dialog').showModal();
  $('title').focus();
}
$('newBookmark').onclick = () => openEntry(false);
$('newFolder').onclick = () => openEntry(true);
$('cancel').onclick = () => $('dialog').close();
$('dialog').oncancel = e => { if (saving) e.preventDefault(); };
$('dialog').onclose = () => { editing(); $('entryForm').reset(); };
$('edit').onclick = () => { editing(); $('title').focus(); };
function entry() {
  const parentId = $('parentId').value, title = $('title').value.trim();
  const parent = dirs.get(parentId);
  if (!parent) throw Error('原文件夹已变动，请重新选择保存位置。');
  if (!title) throw Error('名称不能为空。');
  const data = {revision:state.revision, parentId, title};
  if (!isFolder) {
    data.url = $('url').value.trim();
    const dest = address(data.url);
    if (!dest || !/^https?:\/\//i.test(data.url)) throw Error('请填写完整的 HTTP 或 HTTPS 网址。');
    const same = books.find(b => b.address?.href === dest.href);
    if (same) throw Error('已有相同网址，位于「' + (same.dir.path.join(' › ') || '顶层') + '」的「' + same.title + '」中。');
  }
  const name = value => value.trim().normalize('NFC');
  if (parent.children.some(d => name(d.title) === name(title))) throw Error('此位置已有同名文件夹，请更换名称。');
  if (books.some(b => b.dir === parent && name(b.title) === name(title))) {
    throw Error('此位置已有同名书签，请使用不同名称。');
  }
  return data;
}
async function submitting(work) {
  if (saving) return;
  saving = true;
  $('entryForm').inert = true;
  note('formError');
  try { await work(); }
  catch (e) { editing(e.message || '操作未完成，请重新预览。'); }
  finally { saving = false; $('entryForm').inert = false; }
}
$('entryForm').onsubmit = e => {
  e.preventDefault();
  if (pending) return;
  submitting(async () => {
    const data = entry();
    const result = await preview(data);
    if (!ready() || data.revision !== state.revision) throw Error('收藏已更新，请重新预览。');
    pending = {...data, token:result.token};
    $('dialogTitle').textContent = isFolder ? '核对新文件夹' : '核对新书签';
    $('fields').hidden = $('preview').hidden = true;
    $('review').hidden = $('edit').hidden = $('confirm').hidden = false;
    const fields = [['名称', result.title], ['保存位置', result.path || '顶层']];
    if (result.url) fields.splice(1, 0, ['网址', result.url]);
    $('summary').replaceChildren(...fields.flatMap(([label, value]) => [node('dt', label), node('dd', value)]));
  });
};
$('confirm').onclick = () => submitting(async () => {
  if (!pending || pending.revision !== state.revision) throw Error('收藏有变化，请重新预览。');
  const {parentId} = pending;
  generation++;
  const next = await add(pending);
  $('dialog').close();
  update(next);
  if (ready()) { choose(parentId); toast(isFolder ? '文件夹已创建' : '书签已添加'); }
});

function status() {
  const label = {saved:'已同步', pending:'待同步', offline:'未连接', syncing:'正在同步'};
  const offline = !state.demo && !navigator.onLine;
  const mode = state.demo ? 'demo' : offline || failure ? 'offline' : state.cloud;
  $('status').dataset.mode = mode;
  $('status').textContent = state.demo ? '本机示例' : label[mode] || '等待连接';
  $('status').title = state.updatedAt ? '收藏更新时间　' + new Date(state.updatedAt).toLocaleString('zh-CN') : '';
  $('sync').hidden = $('downloadBackup').hidden = !!state.demo;
  $('lockLabel').textContent = state.demo ? '退出示例' : '断开本机登录';
  $('lock').title = state.demo ? '回到初始设置' : '保留本机加密缓存和云端收藏';
  $('backup').textContent = '已留存 ' + (state.backupCount ?? 0) + ' 条加密记录' + (state.demo ? ' · 不上传' : '');
  const warning = failure || (offline ? '网络已断开，当前显示本机缓存。' : state.demo ? '' : state.message);
  const lines = warning ? [node('p', warning)] : [];
  if (state.conflicts > 0) {
    const info = node('details');
    info.append(node('summary', '有 ' + state.conflicts + ' 项冲突，查看详情'));
    for (const issue of state.issues ?? []) info.append(node('p', issue));
    lines.push(info);
  }
  const open = $('banner').querySelector('details')?.open;
  $('banner').replaceChildren(...lines);
  if (open && state.conflicts > 0) $('banner').querySelector('details').open = true;
  $('banner').hidden = !lines.length;
}
function update(next) {
  const wasReady = ready(), changed = !wasReady || next.revision !== state.revision || state.demo !== next.demo;
  state = next;
  failure = '';
  $('gate').hidden = !!ready();
  $('library').hidden = !ready();
  if (!ready()) {
    $('gateTitle').textContent = state.locked ? '重新连接收藏' : '连接你的收藏';
    $('gateNote').textContent = state.locked ? '本机加密缓存仍在。请使用原应用 ID 和密钥重新连接。' :
      '登录一次后，扩展会在后台直接同步 OneDrive。三端共用同一份收藏，原生书签保持不变。';
    $('seed').disabled = !!state.locked;
    if (state.locked) $('seed').value = '';
    $('setupForm').hidden = false;
    if (wasReady) {
      if ($('dialog').open) $('dialog').close();
      $('results').replaceChildren();
      $('folders').replaceChildren();
      $('parentId').replaceChildren();
      $('banner').replaceChildren();
      for (const id of ['heading','parentPath','count','backup','allCount','recentCount']) $(id).textContent = '';
      $('search').value = '';
      $('sort').value = 'group';
      menu(false);
      dirs.clear();
      ranks.clear();
      books = [];
      current = 'root';
      recentOnly = false;
    }
    return;
  }
  status();
  if (changed) {
    indexTree();
    drawFolders();
    showResults();
    if ($('dialog').open) {
      parentOptions($('parentId').value);
      editing('收藏已更新，输入已保留。请重新核对并预览。');
    }
  }
  if (draft) {
    openEntry(false, draft);
    draft = null;
  }
}

let generation = 0, lastSync = 0;
async function refresh(remote = false, manual = false) {
  if (busy || saving || authorizing || (remote && (!ready() || state.demo))) return;
  const run = generation;
  if (remote) lastSync = Date.now();
  busy = true;
  $('sync').disabled = true;
  $('sync').classList.toggle('working', remote);
  try {
    const next = await (remote && navigator.onLine ? sync() : getState());
    if (run !== generation || saving || authorizing) return;
    if (failure) note('gateError');
    $('retry').hidden = true;
    update(next);
    if (manual && ready()) toast(navigator.onLine && next.cloud === 'saved' ? '同步完成' : '已检查同步状态');
  } catch (e) {
    if (run !== generation) return;
    failure = e.message || '暂时无法读取收藏。';
    if (ready()) status();
    else { note('gateError', failure); $('retry').hidden = false; }
  } finally {
    busy = false;
    $('sync').disabled = false;
    $('sync').classList.remove('working');
  }
}
$('sync').onclick = () => refresh(true, true);
$('retry').onclick = () => refresh();
$('lock').onclick = async () => {
  if (!ready() || saving) return;
  generation++;
  $('lock').disabled = true;
  try { update(await lock()); }
  catch (e) { toast(e.message); }
  finally { $('lock').disabled = false; }
};
$('downloadBackup').onclick = async () => {
  if (!ready() || state.demo) return;
  $('downloadBackup').disabled = true;
  try {
    const blob = await backup();
    const link = node('a');
    link.href = URL.createObjectURL(blob);
    link.download = 'BookmarkBridge-' + Date.now() + '.bbcloud';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    toast('已请求下载加密备份，请妥善保管密钥。');
  } catch (e) { toast(e.message); }
  finally { $('downloadBackup').disabled = false; }
};
async function connect(demo) {
  if (authorizing) return;
  generation++;
  authorizing = true;
  $('setupForm').inert = true;
  $('retry').hidden = true;
  note('gateError');
  try {
    const options = demo ? {demo:true} : {
      clientId:$('clientId').value.trim(), key:$('key').files[0], seed:$('seed').disabled ? undefined : $('seed').files[0]
    };
    if (!demo && options.key?.size !== 32) throw Error('请选择 32 字节的 Mac.key 本机密钥。');
    $('gateTitle').textContent = demo ? '正在载入示例…' : '正在准备连接…';
    const task = await setup(options);
    if (!demo) {
      const dest = address(task.url);
      if (dest?.protocol !== 'https:' || dest.port ||
          !['microsoft.com','www.microsoft.com','login.microsoftonline.com','login.live.com'].includes(dest.hostname)) {
        throw Error('请核对微软授权页面地址。');
      }
      $('gateTitle').textContent = '在微软登录页完成授权';
      $('setupForm').hidden = true;
      note('seedSummary', task.seedSummary);
      $('deviceCode').textContent = task.code;
      $('loginLink').href = dest.href;
      $('auth').hidden = false;
    }
    const next = await task.complete();
    $('setupForm').reset();
    update(next);
  } catch (e) {
    $('gateTitle').textContent = '连接你的收藏';
    $('setupForm').hidden = false;
    note('gateError', e.message || '未能连接，请重试。');
  } finally {
    $('auth').hidden = true;
    $('deviceCode').textContent = '';
    $('loginLink').removeAttribute('href');
    note('seedSummary');
    $('setupForm').inert = false;
    authorizing = false;
  }
}
$('setupForm').onsubmit = e => { e.preventDefault(); connect(false); };
$('demo').onclick = () => connect(true);
window.addEventListener('online', () => refresh(true));
window.addEventListener('offline', () => { if (ready()) status(); });
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refresh(ready() && !state.demo);
});
setInterval(() => {
  if (!document.hidden) refresh(ready() && !state.demo && Date.now() - lastSync >= 60000);
}, 3000);
refresh();
