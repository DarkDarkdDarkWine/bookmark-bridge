import {getState, preview, add, sync, setup, lock, backup} from './client.mjs';

const $ = id => document.getElementById(id);
const google = !!$('pair');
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
let view = 'browse', records = new Map(), action = 'add', original, openedRevision;
const ready = () => state && !state.setup && !state.locked;
function toast(message) {
  clearTimeout(timer);
  note('toast', message);
  timer = setTimeout(() => note('toast'), 3600);
}

function indexTree() {
  books = [];
  dirs = new Map();
  records = new Map();
  ranks = new Map(state.recent.map((id, i) => [id, i]));
  function walk(id, title, items, ancestors, path, parentId, position) {
    const dir = {id, title, path, ancestors, parentId, position, items, children: [], count: 0};
    dirs.set(id, dir);
    records.set(id, dir);
    for (const [i, entry] of items.entries()) {
      if (entry.children) {
        const child = walk(entry.id, entry.title, entry.children, [...ancestors, entry.id], [...path, entry.title], id, i);
        dir.children.push(child);
        dir.count += child.count;
      } else {
        const book = {...entry, dir, ancestors, parentId:id, position:i, address:address(entry.url),
          search:normalize([entry.title, entry.url, ...path].join(' '))};
        books.push(book);
        records.set(entry.id, book);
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
function choose(id, recent = false, mode = 'browse') {
  view = mode;
  current = dirs.has(id) ? id : 'root';
  recentOnly = recent;
  $('search').value = '';
  $('sort').value = recent ? 'recent' : 'group';
  menu(false);
  status();
  showResults();
  window.scrollTo(0, 0);
}
$('all').onclick = () => choose('root');
$('recent').onclick = () => choose('root', true);
$('trash').onclick = () => choose('root', false, 'trash');
$('disputes').onclick = () => choose('root', false, 'disputes');
$('manage').onclick = () => choose(current, false, view === 'manage' ? 'browse' : 'manage');
$('editFolder').onclick = () => openEntry(true, dirs.get(current), 'edit');
function button(text, cls, fn) {
  const el = node('button', text, cls);
  el.type = 'button';
  el.onclick = fn;
  return el;
}
function pencil(entry) {
  const edit = button(null, 'icon-button edit-entry', () => openEntry(!!entry.children, entry, 'edit'));
  edit.title = '编辑、移动或移至回收站';
  edit.setAttribute('aria-label', '编辑「' + entry.title + '」');
  edit.dataset.id = entry.id;
  edit.append(icon('pencil'));
  return edit;
}
const foldedGroups=new Set(), foldedFolders=new Set();
$('shortcut').textContent=/Mac|iPhone|iPad/.test(navigator.platform)?'⌘ K':'Ctrl K';
function density(compact) {
  $('library').classList.toggle('compact',compact);
  const button=$('density');
  button.title=compact?'切换到舒展列表':'切换到紧凑列表';
  button.setAttribute('aria-pressed',String(compact));
  button.querySelector('use').setAttribute('href',compact?'#i-open':'#i-density');
}
density(false);
$('density').onclick=()=>density(!$('library').classList.contains('compact'));
function disclosure(toggle, target, folded, id, label) {
  function render() {
    target.hidden=folded.has(id);
    toggle.setAttribute('aria-expanded',String(!target.hidden));
    toggle.setAttribute('aria-label',(target.hidden?'展开':'收起')+'「'+label+'」');
  }
  toggle.onclick=()=>{
    if(folded.has(id))folded.delete(id);else folded.add(id);
    render();
  };
  render();
}
function drawFolders() {
  function list(dir) {
    const ul = node('ul');
    for (const item of dir.children) {
      const li = node('li'), line = node('div', null, 'folder-line'), button = node('button', null, 'folder-link');
      button.dataset.dir = item.id;
      button.title = item.path.join(' › ');
      button.append(icon('folder'), node('span', item.title, 'truncate'), node('span', item.count, 'number'));
      button.onclick = () => choose(item.id, false, view === 'manage' ? 'manage' : 'browse');
      line.append(button, pencil(item));
      li.append(line);
      if (item.children.length) {
        const toggle=node('button',null,'fold');
        toggle.append(icon('chevron'));
        line.prepend(toggle);
        const sub=list(item);
        disclosure(toggle,sub,foldedFolders,item.id,item.title);
        li.append(sub);
      }
      ul.append(li);
    }
    return ul;
  }
  $('folders').replaceChildren(list(dirs.get('root')));
  $('allCount').textContent = books.length;
  $('recentCount').textContent = books.filter(b => ranks.has(b.id)).length;
  $('trashCount').textContent = state.trash?.length ?? 0;
  $('disputeCount').textContent = state.disputes?.length ?? 0;
}
// 仅随包提供示例站点的图标。真实网址使用本地图形，不发起站点图标请求。
const examples=new Map([
  ['design.example.com','sketch'],['color.example.org','swatches'],['type.example.net','type'],
  ['docs.example.com','paper'],['board.example.net','board'],['api.example.org','code'],['read.example.org','reading']
]);
function siteIcon(host) {
  const mark=icon((state.demo&&examples.get(host))||'globe');
  mark.classList.add('site-mark');
  return mark;
}
function bookmarkRow(book, grouped) {
  const link = node(book.address ? 'a' : 'div', null, 'bookmark');
  const host = book.address?.hostname.replace(/^www\./i, '') || '不支持的网址';
  if (book.address) {
    link.href = book.address.href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.title = book.title + '\n' + book.url;
  }
  const location = !grouped && book.dir.path.length ? ' · ' + book.dir.path.join(' › ') : '';
  const name=node('bdi',book.title||host,'truncate');
  link.append(siteIcon(host),name,node('small',host+location,'truncate'));
  const shell=node('div',null,'book-row');
  const copy=button(null,'icon-button copy-link',async()=>{
    try {await navigator.clipboard.writeText(book.url);toast('网址已复制');}
    catch {toast('浏览器未允许复制，请右键点击书签复制链接。');}
  });
  copy.title='复制网址';
  copy.setAttribute('aria-label','复制「'+book.title+'」的网址');
  copy.append(icon('copy'));
  if(book.address)shell.append(link,copy,pencil(book));
  else shell.append(link,pencil(book));
  return shell;
}
const locationName = id => dirs.get(id)?.path.join(' › ') || '顶层';
const sizeText = item => (item.books ?? 0) + ' 条书签 · ' + (item.folders ?? 0) + ' 个文件夹';
function showList(selected, terms) {
  const sorting = view === 'manage', trash = view === 'trash';
  const source = sorting ? selected.items.map(n => records.get(n.id)) : trash ? state.trash : state.disputes;
  const items = (source || []).filter(item => {
    const text = normalize([item.title, item.url, item.description, item.path].join(' '));
    return terms.every(term => text.includes(term));
  });
  const list = node('ol', null, 'record-list');
  $('heading').textContent = sorting ? (current === 'root' ? '顶层顺序' : selected.title) : trash ? '回收站' : '待处理冲突';
  $('count').textContent = (terms.length ? '找到 ' : '共 ') + items.length + ' 项';
  note('viewHint', state.demo && (sorting || trash) ?
    (sorting?'点铅笔调整顺序或移动到其他文件夹。':'可以恢复到原位置或其他文件夹。')+'仅在本机示例中生效。' : sorting ? '点铅笔可调整位置或移动到其他文件夹。这里的顺序会同步到所有已连接端。'
    : trash ? '恢复时会优先使用原来的位置，也可以另选文件夹。恢复操作会同步到所有已连接端。'
    : '逐项查看不同设备上的修改。先选择处理方式，核对预览后再确认。');
  if (sorting && current !== 'root') {
    $('viewHint').prepend(button('返回上一级', 'parent-link', () => choose(selected.parentId, false, 'manage')));
  }
  for (const item of items) {
    const row = node('li', null, 'record'), body = node('div', null, 'record-info');
    const controls = node('div', null, 'row-controls');
    if (sorting) {
      row.append(node('span', item.position + 1, 'ordinal'), item.children ? icon('folder') : siteIcon(item.address?.hostname));
      if (item.children) {
        body.append(button(item.title, 'open-folder', () => choose(item.id, false, 'manage')),
          node('small', item.count + ' 条书签'));
      } else body.append(node('strong', item.title), node('small', item.url));
      controls.append(pencil(item));
    } else if (trash) {
      const at = item.at ? new Date(item.at).toLocaleString('zh-CN') : '';
      row.append(item.url ? siteIcon(address(item.url)?.hostname) : icon('folder'));
      body.append(node('strong', item.title), node('small', item.url || sizeText(item)),
        node('small', '原位置　' + (item.path || '顶层') + ' · ' + at));
      controls.append(button('恢复', 'secondary restore-entry', () => openEntry(!item.url, item, 'restore')));
    } else {
      row.append(icon('alert'));
      body.append(node('strong', item.title), node('p', item.description));
      controls.append(button('保留现状', 'secondary resolve-keep', () => resolveItem(item, 'keep')));
      if (item.canApply) controls.append(button('采用这次修改', 'primary resolve-apply', () => resolveItem(item, 'apply')));
    }
    row.append(body, controls);
    list.append(row);
  }
  $('results').replaceChildren(list);
  $('empty').hidden = !!items.length;
  $('emptyTitle').textContent = terms.length ? '没有匹配的项目' : sorting ? '此目录暂无内容' : trash ? '回收站是空的' : '没有待处理冲突';
  $('emptyNote').textContent = terms.length ? '试试其他关键词。' : sorting ? '添加书签或文件夹后，可以在这里整理。' : '';
}
function showResults() {
  if (!ready()) return;
  const selected = dirs.get(current);
  const terms = normalize($('search').value).split(/\s+/).filter(Boolean);
  const sorting = view === 'manage', browsing = view === 'browse';
  const library = sorting || browsing;
  $('all').classList.toggle('active', library && !recentOnly && current === 'root');
  $('recent').classList.toggle('active', recentOnly);
  $('trash').classList.toggle('active', view === 'trash');
  $('disputes').classList.toggle('active', view === 'disputes');
  $('disputes').hidden = !state.disputes?.length && view !== 'disputes';
  $('folders').querySelectorAll('.folder-link').forEach(b => b.classList.toggle('active', b.dataset.dir === current));
  $('newBookmark').hidden = !library;
  $('editFolder').hidden = !library || current === 'root';
  $('manage').hidden = !library || recentOnly;
  $('manage').setAttribute('aria-pressed', String(sorting));
  $('manageLabel').textContent = sorting ? '返回浏览' : '整理顺序';
  $('sortLabel').hidden = !browsing;
  $('density').hidden = !browsing;
  for(const el of document.querySelectorAll('nav button,.folder-link')){
    if(el.classList.contains('active'))el.setAttribute('aria-current','page');
    else el.removeAttribute('aria-current');
  }
  $('search').placeholder = library ? '搜索名称、网址或文件夹' : view === 'trash' ? '搜索回收站' : '搜索待处理冲突';
  $('clearSearch').hidden = !terms.length;
  note('parentPath', selected.path.slice(0,-1).join(' › '));
  if (!browsing) return showList(selected, terms);
  note('viewHint');
  const items = books.filter(b => b.ancestors.includes(current) && (!recentOnly || ranks.has(b.id)) &&
    terms.every(term => b.search.includes(term)));
  const sort = $('sort').value;
  if (sort === 'recent') items.sort((a,b) => (ranks.get(a.id) ?? Infinity) - (ranks.get(b.id) ?? Infinity));
  if (sort === 'name') items.sort((a,b) => a.title.localeCompare(b.title, 'zh-CN', {numeric:true}));
  const title = recentOnly ? '最近添加' : current === 'root' ? '全部书签' : selected.title;
  $('heading').textContent = title;
  $('count').textContent = (terms.length ? '找到 ' : '') + items.length + ' 条';
  const grouped = sort === 'group', groups = new Map();
  if (grouped) {
    for (const dir of dirs.values()) groups.set(dir, []);
    for (const item of items) groups.get(item.dir).push(item);
  } else groups.set(selected, items);
  const fragment = document.createDocumentFragment();
  for (const [dir, rows] of groups) {
    if (!rows.length) continue;
    const section = node('section', null, 'group');
    const grid = node('div',null,'book-list');
    if (grouped) {
      const h = node('h2');
      const path=dir.path.join('  ›  ')||'顶层书签';
      const toggle=node('button',null,'group-title');
      toggle.append(icon('folder'),node('span',path),node('small',rows.length),icon('chevron'));
      if(terms.length)foldedGroups.delete(dir.id);
      disclosure(toggle,grid,foldedGroups,dir.id,path);
      h.append(toggle);
      section.append(h);
    }
    for (const book of rows) grid.append(bookmarkRow(book, grouped));
    section.append(grid);
    fragment.append(section);
  }
  $('results').replaceChildren(fragment);
  $('empty').hidden = items.length > 0;
  $('emptyTitle').textContent = terms.length ? '没有匹配的书签' : recentOnly ? '暂无最近添加的书签' : '这里还没有书签';
  $('emptyNote').textContent = terms.length ? '换个关键词，或在全部书签中搜索。' : '点击「新增书签」收藏第一个网址。';
}
$('search').oninput = $('sort').onchange = showResults;
$('clearSearch').onclick = () => { $('search').value = ''; showResults(); $('search').focus(); };
document.addEventListener('keydown', event => {
  if (!ready() || $('dialog').open) return;
  if(document.querySelector('dialog[open]'))return;
  if(event.key==='Escape')menu(false);
  if(event.key==='/'&&!event.metaKey&&!event.ctrlKey&&!event.altKey&&!event.target.closest('input,select,textarea')){
    event.preventDefault();
    menu(false);
    $('search').focus();
  }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    menu(false);
    $('search').select();
  }
});

function parentOptions(id) {
  const parents = [...dirs.values()].filter(dir => action !== 'edit' || !dir.ancestors.includes(original.id));
  $('parentId').replaceChildren(...parents.map(dir => new Option(locationName(dir.id), dir.id)));
  $('parentId').value = id;
  positions();
}
function positions() {
  const parent = dirs.get($('parentId').value);
  $('position').replaceChildren();
  if (!parent || action === 'add') return;
  const items = parent.items.filter(item => item.id !== original.id);
  const options = items.map((item, i) => new Option((i+1) + ' · 在' +
    (item.children ? '文件夹' : '书签') + '「' + item.title + '」前', String(i)));
  options.push(new Option((items.length+1) + ' · 末尾', String(items.length)));
  $('position').replaceChildren(...options);
  const previous = original.parentId === parent.id && Number.isInteger(original.position);
  $('position').value = String(previous ? Math.max(0, Math.min(items.length, original.position)) : items.length);
}
$('parentId').onchange = positions;
function editing(message = '') {
  pending = null;
  const type = isFolder ? '文件夹' : '书签';
  const stale = openedRevision !== state?.revision;
  const labels = {add:isFolder ? '新建文件夹' : '新增书签', edit:'编辑' + type,
    restore:'恢复' + type, resolve:'处理冲突'};
  $('dialogTitle').textContent = labels[action];
  $('fields').hidden = action === 'resolve';
  $('preview').hidden = stale || action === 'resolve';
  $('delete').hidden = stale || action !== 'edit';
  $('review').hidden = $('edit').hidden = $('confirm').hidden = true;
  $('summary').replaceChildren();
  note('formError', message);
}
function openEntry(folder, initial = {}, operation = 'add') {
  menu(false);
  isFolder = folder;
  action = operation;
  openedRevision = state.revision;
  original = initial;
  const restoring = action === 'restore';
  $('title').value = initial.title || '';
  $('url').value = initial.url || '';
  $('title').readOnly = $('url').readOnly = restoring;
  $('urlField').hidden = $('url').disabled = folder;
  $('positionField').hidden = $('positionHint').hidden = action === 'add';
  const missing = restoring && !dirs.has(initial.parentId);
  note('restoreNote', restoring ? '原位置为「' + (initial.path || '顶层') + '」。' +
    (missing ? '原文件夹已不存在，默认恢复到顶层末尾。' : '可另选保存位置。') : '');
  parentOptions(action === 'add' ? current : missing ? 'root' : initial.parentId);
  editing();
  $('dialog').showModal();
  $(restoring ? 'parentId' : 'title').focus();
}
$('newBookmark').onclick = () => openEntry(false);
$('newFolder').onclick = () => openEntry(true);
$('cancel').onclick = () => $('dialog').close();
$('dialog').oncancel = e => { if (saving) e.preventDefault(); };
$('dialog').onclose = () => {
  if ($('dialog').open) return;
  original = pending = null;
  $('entryForm').reset();
  $('summary').replaceChildren();
  $('parentId').replaceChildren();
  $('position').replaceChildren();
  note('restoreNote');
  note('formError');
  note('impact');
};
$('edit').onclick = () => {
  if (action === 'resolve') return $('dialog').close();
  editing();
  $(action === 'restore' ? 'parentId' : 'title').focus();
};
function entry() {
  const parentId = $('parentId').value, title = $('title').value.trim();
  const parent = dirs.get(parentId);
  if (!parent) throw Error('原文件夹已变动，请重新选择保存位置。');
  const data = {revision:state.revision, parentId};
  if (action !== 'add') {
    data.action = action;
    data.id = original.id;
    data.position = Number($('position').value);
    if (action === 'restore') return data;
  }
  if (!title) throw Error('名称不能为空。');
  data.title = title;
  if (!isFolder) {
    data.url = $('url').value.trim();
    const dest = address(data.url);
    if (!dest || !/^https?:\/\//i.test(data.url)) throw Error('请填写完整的 HTTP 或 HTTPS 网址。');
    if (action !== 'edit' || data.url !== original.url) {
      const same = books.find(b => b.id !== data.id && b.address?.href === dest.href);
      if (same) throw Error('已有相同网址，位于「' + locationName(same.parentId) + '」的「' + same.title + '」中。');
    }
  }
  const name = value => value.trim().normalize('NFC');
  if (action !== 'edit' || original.title !== title || parentId !== original.parentId) {
    const same = parent.items.find(item => item.id !== data.id && name(item.title) === name(title));
    if (same) throw Error('此位置已有同名' + (same.children ? '文件夹' : '书签') + '，请使用不同名称。');
  }
  if (action === 'edit' && original.title === title && original.url === data.url &&
      original.parentId === parentId && original.position === data.position) throw Error('请先修改内容、保存位置或顺序。');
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
function resolveItem(item, choice) {
  action = 'resolve';
  original = item;
  openedRevision = state.revision;
  editing('正在核对…');
  $('dialog').showModal();
  requestPreview(() => ({action, revision:state.revision, id:item.id, choice}));
}
function requestPreview(makeData) {
  submitting(async () => {
    if (!ready() || openedRevision !== state.revision) throw Error('收藏已更新，请重新打开操作。');
    const data = makeData();
    const result = await preview(data);
    if (!ready() || data.revision !== state.revision) throw Error('收藏已更新，请重新预览。');
    pending = {...data, token:result.token};
    const mode = data.action || 'add';
    const moveToTrash = mode === 'trash';
    const destructive = moveToTrash || (mode === 'resolve' && data.choice === 'apply' && result.destructive === true);
    const heading = {add:isFolder ? '核对新文件夹' : '核对新书签', edit:'核对修改',
      trash:'移至回收站？', restore:'核对恢复位置', resolve:'核对冲突处理'};
    const decision = {add:'确认添加', edit:'确认修改', trash:'确认移至回收站',
      restore:'确认恢复', resolve:data.choice === 'keep' ? '确认保留现状' : '确认采用修改'};
    $('dialogTitle').textContent = heading[mode];
    $('fields').hidden = $('delete').hidden = $('preview').hidden = true;
    $('review').hidden = $('edit').hidden = $('confirm').hidden = false;
    $('edit').textContent = mode === 'resolve' ? '返回' : '返回修改';
    $('confirm').textContent = decision[mode];
    $('confirm').classList.toggle('danger', destructive);
    $('impact').classList.toggle('attention', destructive);
    const impact = destructive ? '确认后，所选项目及其内容会从收藏中移至回收站，其他已连接端也会同步移除。' :
      '确认后，其他已连接的浏览器也会同步这次变更。';
    note('impact', state.demo ? (destructive ? '将移入本机示例的回收站，可随时恢复。' : '本次变更只在本机示例中生效。') : impact);
    const fields = [['名称', result.title || original.title]];
    if (result.url) fields.push(['网址', result.url]);
    if (mode === 'edit') {
      if (original.title !== result.title) fields.unshift(['原名称', original.title]);
      if (original.url && original.url !== result.url) fields.unshift(['原网址', original.url]);
      fields.push(['原位置', locationName(original.parentId) + ' · 第 ' + (original.position + 1) + ' 项']);
    }
    if (mode === 'resolve') {
      fields.push(['冲突详情', result.description || original.description], ['处理方式', data.choice === 'apply' ? '采用这次修改' : '保留现状']);
    } else {
      const position = Number.isInteger(data.position) ? ' · 第 ' + (data.position + 1) + ' 项' : '';
      fields.push([moveToTrash ? '当前位置' : '保存位置', (result.path || locationName(result.parentId)) + position]);
    }
    if (moveToTrash && isFolder) {
      const count = [...dirs.values()].filter(dir => dir.ancestors.includes(original.id)).length;
      fields.push(['影响范围', sizeText({books:result.books ?? original.count, folders:result.folders ?? count})]);
    } else if (mode !== 'add' && (result.books != null || result.folders != null)) {
      fields.push(['影响范围', sizeText(result)]);
    }
    if (mode !== 'resolve' && result.description && !state.demo) fields.push(['说明', result.description]);
    $('summary').replaceChildren(...fields.flatMap(([label, value]) => [node('dt', label), node('dd', value)]));
    $('dialog').scrollTop = 0;
  });
}
$('entryForm').onsubmit = e => {
  e.preventDefault();
  if (!pending && action !== 'resolve') requestPreview(entry);
};
$('delete').onclick = () => {
  if (action === 'edit') requestPreview(() => ({revision:state.revision, action:'trash', id:original.id}));
};
$('confirm').onclick = () => submitting(async () => {
  if (!pending || pending.revision !== state.revision) throw Error('收藏有变化，请重新预览。');
  const {parentId, action:mode = 'add'} = pending;
  const labels = {add:isFolder ? '文件夹已创建' : '书签已添加', edit:'修改已保存',
    trash:'已移至回收站', restore:'已恢复到所选位置', resolve:'冲突已处理'};
  generation++;
  const next = await add(pending);
  $('dialog').close();
  update(next);
  if (!ready()) return;
  if (mode === 'add' || mode === 'edit') choose(parentId, false, view === 'manage' ? 'manage' : 'browse');
  toast(labels[mode]);
});

function status() {
  const label = {saved:'已同步', pending:'待同步', offline:'未连接', syncing:'正在同步'};
  const offline = !state.demo && !navigator.onLine;
  const mode = state.demo ? 'demo' : offline || failure ? 'offline' : state.cloud;
  $('status').dataset.mode = mode;
  $('status').textContent = state.demo ? '本机示例' : (state.sandbox ? '测试库 · ' : '') + (label[mode] || '等待连接');
  $('status').title = state.updatedAt ? '收藏更新时间　' + new Date(state.updatedAt).toLocaleString('zh-CN') : '';
  $('sync').hidden = !!state.demo;
  $('downloadBackup').hidden = !!(state.demo || state.sandbox);
  $('lockLabel').textContent = state.demo ? '退出示例' : state.sandbox ? '退出联机测试' : '断开本机连接';
  $('lock').title = state.demo ? '回到初始设置' : state.sandbox ? '移除本机测试缓存和授权，保留云端测试记录' : '保留本机加密缓存和云端收藏';
  $('backup').textContent = '已留存 ' + (state.backupCount ?? 0) + ' 条加密记录' + (state.demo ? ' · 不上传' : '');
  $('backup').hidden=!!state.demo;
  $('scopeNote').textContent=state.demo?'示例保存在本机，退出后清除。':state.native?'原生书签已关联，编辑和删除会同步到其他设备。':'当前只同步收藏页中的变更。';
  const warning = failure || (offline ? '网络已断开，当前显示本机缓存。' : state.demo ? '' : state.message);
  const lines = warning ? [node('p', warning)] : [];
  if (state.sandbox) lines.push(node('p', '联机测试中。仅同步独立的测试库，请勿添加个人收藏。'));
  if (state.issues?.length) {
    const info = node('details');
    info.append(node('summary', '有 ' + state.issues.length + ' 项同名或同网址提醒，查看详情'));
    for (const issue of state.issues) info.append(node('p', issue));
    lines.push(info);
  }
  if (state.disputes?.length && view !== 'disputes') {
    lines.push(button('处理 ' + state.disputes.length + ' 项待定冲突', 'parent-link', () => choose('root', false, 'disputes')));
  }
  const open = $('banner').querySelector('details')?.open;
  $('banner').replaceChildren(...lines);
  if (open && state.issues?.length) $('banner').querySelector('details').open = true;
  $('banner').hidden = !lines.length;
}
function setupMode() {
  const locked = !!state?.locked;
  $('sandboxLabel').hidden = $('sandbox').disabled = locked;
  if (locked) $('sandbox').checked = false;
  const sandbox = $('sandbox').checked;
  $('sandboxHint').hidden = !sandbox;
  $('initial').hidden = $('seed').disabled = sandbox || locked;
  if ($('seed').disabled) $('seed').value = '';
  $('connect').textContent = google ? (sandbox ? '预览测试库连接' : '预览连接') :
    sandbox ? '连接 OneDrive 测试库' : '连接 OneDrive';
}
$('sandbox').onchange = setupMode;
function update(next) {
  const wasReady = ready(), changed = !wasReady || next.revision !== state.revision || state.demo !== next.demo;
  state = next;
  failure = '';
  $('gate').hidden = !!ready();
  $('library').hidden = !ready();
  if (!ready()) {
    $('gateTitle').textContent = state.locked ? '重新连接收藏' : '连接你的收藏';
    $('gateNote').textContent = google ? (state.locked ? '本机缓存仍在，请选择原配对文件和密钥。' :
      '通过自己的 Google Drive 在 Edge 和 Chrome 之间自动同步。浏览器原生书签保持不变。') :
      state.locked ? '本机加密缓存仍在。请使用原应用 ID 和密钥重新连接。' :
      '登录一次后，扩展会在后台直接同步 OneDrive。三端共用同一份收藏，原生书签保持不变。';
    setupMode();
    $('setupForm').hidden = false;
    if (wasReady) {
      if ($('dialog').open) $('dialog').close();
      foldedGroups.clear();foldedFolders.clear();
      $('results').replaceChildren();
      $('folders').replaceChildren();
      $('parentId').replaceChildren();
      $('banner').replaceChildren();
      for (const id of ['heading','parentPath','count','backup','allCount','recentCount','viewHint','trashCount','disputeCount']) $(id).textContent = '';
      $('search').value = '';
      $('sort').value = 'group';
      menu(false);
      dirs.clear();
      records.clear();
      ranks.clear();
      books = [];
      current = 'root';
      recentOnly = false;
      view = 'browse';
    }
    return;
  }
  status();
  if (changed) {
    indexTree();
    drawFolders();
    showResults();
    if ($('dialog').open) {
      if (action === 'add') {
        openedRevision = state.revision;
        parentOptions($('parentId').value);
        editing('收藏已更新，输入已保留。请重新核对并预览。');
      } else {
        editing('收藏已在其他地方更新。请保留需要的输入，关闭窗口后重新打开该项目核对。');
      }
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
      ...(google ? {pair:$('pair').files[0]} : {clientId:$('clientId').value.trim()}),
      key:$('key').files[0], sandbox:$('sandbox').checked,
      seed:$('seed').disabled ? undefined : $('seed').files[0]
    };
    if (!demo && options.key?.size !== 32) throw Error('请选择 32 字节的本机密钥文件。');
    $('gateTitle').textContent = demo ? '正在载入示例…' : '正在准备连接…';
    const task = await setup(options);
    if (!demo && google) {
      $('gateTitle').textContent = options.sandbox ? '核对 Google Drive 测试库' : '核对 Google Drive 收藏库';
      $('setupForm').hidden = true;
      note('seedSummary', task.seedSummary);
      $('auth').hidden = false;
      $('proceed').textContent = options.sandbox ? '确认连接测试库' : '确认连接收藏库';
      const confirmed = await new Promise(resolve => {
        $('proceed').onclick = () => resolve(true);
        $('cancelSetup').onclick = () => resolve(false);
        $('cancelSetup').focus();
      });
      $('proceed').onclick = $('cancelSetup').onclick = null;
      $('auth').hidden = true;
      if (!confirmed) {
        $('gateTitle').textContent = state.locked ? '重新连接收藏' : '连接你的收藏';
        $('setupForm').hidden = false;
        return;
      }
      $('gateTitle').textContent = '正在连接 Google Drive…';
    } else if (!demo) {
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
    if (!google) {
      $('deviceCode').textContent = '';
      $('loginLink').removeAttribute('href');
    }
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
