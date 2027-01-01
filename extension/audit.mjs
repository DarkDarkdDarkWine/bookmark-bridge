import { compare } from './compare.mjs';
import { readCurrent, readAudit, folders, cleanTree, snapshot, kinds, counts, summary, MAX_FILE_SIZE, signals, flagged } from './audit-data.mjs';
import { parseBookmarkHtml } from './audit-html.mjs';

const $ = id => document.getElementById(id);
const state = {};
const sides = { edge: 'Edge', chrome: 'Chrome' };
const live = location.protocol === 'chrome-extension:' && typeof chrome.bookmarks?.getTree === 'function';
const localSide = navigator.userAgent.includes('Edg/') ? 'edge' : 'chrome';
let reports = null;
let active = 'all';
let offset = 0;
const limit = 50;

function tag(name, text, className) {
  const element = document.createElement(name);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function message(text = '') {
  $('notice').hidden = !text;
  $('notice').textContent = text;
  $('notice').className = 'error';
}

function clearReport() {
  reports = null;
  $('report').hidden = true;
  $('showURLs').checked = false;
  $('direction').selectedIndex = 0;
  $('search').value = '';
  $('rows').replaceChildren();
  $('stats').textContent = '';
  $('compare').disabled = !(state.edge?.list && state.chrome?.list);
  message();
}

function saveFile(name, object) {
  const blob = new Blob([JSON.stringify(object)], { type: 'application/json' });
  if (blob.size > MAX_FILE_SIZE) return message('文件太大，请选择较小的子目录。');
  const url = URL.createObjectURL(blob);
  const a = tag('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function inputPanel(side, name) {
  const panel = tag('section', undefined, 'panel');
  const bar = tag('div', undefined, 'bar');
  const file = tag('input');
  file.type = 'file';
  file.accept = '.html,.htm,.json';
  file.id = side + 'File';
  file.hidden = true;
  const select = tag('select');
  select.id = side + 'Folder';
  select.setAttribute('aria-label', name + ' 对比起点');
  const note = tag('small');
  const choose = tag('button', '选择文件', 'light');
  const read = tag('button', '读取本浏览器');
  read.id = side + 'Read';
  read.hidden = !live || side !== localSide;
  const download = tag('button', '下载所选目录的只读清单', 'link');
  download.id = side + 'Download';
  const view = state[side] = { list: null, current: null };
  let serial = 0;

  function clear() {
    serial++;
    note.textContent = '可选原生书签 HTML 或书签桥只读 JSON';
    view.list = view.current = null;
    select.replaceChildren();
    select.hidden = download.hidden = true;
    file.value = '';
    clearReport();
  }
  view.clear = clear;
  select.onchange = () => {
    view.current = view.list[select.selectedIndex].items;
    const stats = compare(view.current, []).source;
    note.textContent = stats.bookmarks + ' 条书签 · ' + stats.folders + ' 个文件夹 · ' +
      stats.emptyFolders + ' 个空目录 · 重复候选 ' + stats.duplicateGroups + ' 组';
    clearReport();
  };

  async function load(getTree, browser) {
    clear();
    const request = serial;
    try {
      const data = await getTree();
      if (serial !== request) return;
      view.list = folders(data);
      const seen = new Map();
      const options = document.createDocumentFragment();
      for (const item of view.list) {
        const seq = (seen.get(item.name) ?? 0) + 1;
        seen.set(item.name, seq);
        options.append(tag('option', item.name + (seq > 1 ? ' 〔' + seq + '〕' : '')));
      }
      select.append(options);
      select.hidden = false;
      download.hidden = !browser;
      select.onchange();
    } catch (error) {
      if (serial !== request) return;
      clear();
      message(name + ' 读取失败。' + error.message);
    }
  }
  read.onclick = () => load(async () => readCurrent(await chrome.bookmarks.getTree()), true);
  view.loadSnapshot = packet => load(() => readAudit(packet, side), false);
  choose.onclick = () => file.click();
  file.onchange = () => {
    const input = file.files[0];
    if (!input) return;
    load(async () => {
      if (input.size > MAX_FILE_SIZE) throw new Error('文件超过 64 MiB。');
      const text = await input.text();
      if (/^\s*</.test(text)) return cleanTree(parseBookmarkHtml(text));
      let parsed;
      try { parsed = JSON.parse(text); } catch { throw new Error('请提供完整的书签 HTML 或只读 JSON。'); }
      return readAudit(parsed, side);
    }, false);
  };
  download.onclick = () => saveFile(side + '-read-only.json', snapshot(view.current, side));
  clear();
  bar.append(read, choose, file);
  panel.append(tag('h2', name), bar, select, note, download);
  $('inputs').append(panel);
}

function cell(books) {
  const td = tag('td');
  if (!books.length) td.textContent = '—';
  for (const b of books) {
    const line = tag('div', b.title || '（未命名）');
    line.append(tag('small', b.path.length ? (b.display ?? b.path).join(' / ') : '所选目录根部'));
    if (b.copies) line.append(tag('small', '同一文件夹有 ' + b.copies + ' 份', 'conflict'));
    if (b.display) line.append(tag('small', '存在同名并列目录', 'update'));
    if ($('showURLs').checked && b.url) line.append(tag('small', b.url));
    td.append(line);
  }
  return td;
}

function render() {
  if (!reports) return;
  const reverse = $('direction').selectedIndex;
  const report = reports[reverse];
  const totals = { ...counts(report), ...flagged(report) };
  const info = report.source;
  $('stats').textContent = '此方向共 ' + info.bookmarks + ' 条，同一实际目录内重复 ' + info.duplicateGroups +
    ' 组，多出 ' + info.duplicateExtras + ' 份。同名并列文件夹 ' + info.sameNameFolders + ' 组。';
  $('filters').replaceChildren();
  $('flags').replaceChildren();
  for (const [k, name] of Object.entries({ all: '全部', ...kinds, ...signals })) {
    const button = tag('button', name + ' ' + (totals[k] ?? info.bookmarks), active === k ? '' : 'light');
    button.dataset.kind = k;
    button.setAttribute('aria-pressed', String(k === active));
    button.onclick = () => { active = k; offset = 0; render(); };
    $(k in signals ? 'flags' : 'filters').append(button);
  }
  $('left').textContent = reverse ? 'Chrome' : 'Edge';
  $('right').textContent = reverse ? 'Edge 候选' : 'Chrome 候选';
  $('rules').textContent = ({
    all: '未见匹配不代表可以直接写入。被跳过的网址不参与匹配。',
    new: '对侧没有同路径同名或同网址的候选，仍可能存在来源内部重复。',
    same: '路径、标题、完整网址逐项相同，按两侧实际份数配对。',
    elsewhere: '网址相同，标题或所在目录不同。可能是有意多处收藏。',
    changed: '路径和标题一致，网址不同。需人工核对。',
    extra: '完全相同的书签在这一侧份数更多，仅作提示。',
    unsupported: '只比较 HTTP(S) 网址，跳过格式无效或带用户名、密码的地址。',
    single: '对侧未见匹配、网址在本侧仅出现一次，且本侧路径无同名并列文件夹。仅供优先核对。',
    ambiguous: '当前项目或候选所在路径有同名并列文件夹。序号仅用于区分位置，不能据此认领。',
    copies: '这里列出同一实际文件夹中标题和完整网址相同的所有副本，含每组第一条。不会删除。',
  })[active];
  const query = $('search').value.trim().toLocaleLowerCase();
  const visible = report.rows.filter(row => (active === 'all' || row.kind === active || (active in signals && row[active])) &&
    (!query || [...row.path, row.title, row.url].some(s => s.toLocaleLowerCase().includes(query))));
  $('rows').replaceChildren(...visible.slice(offset, offset + limit).map(row => {
    const tr = tag('tr');
    tr.append(tag('td', kinds[row.kind]), cell([row]), cell(row.matches));
    return tr;
  }));
  $('page').textContent = visible.length ? (offset + 1) + '–' + Math.min(offset + limit, visible.length) +
    ' / ' + visible.length : '无符合条件的书签';
  $('previous').disabled = !offset;
  $('next').disabled = offset + limit >= visible.length;
  document.querySelector('.tablewrap').scrollTop = 0;
}

if (live) $('guide').textContent = '点击后读取此浏览器的书签，或选择本地文件。可把所选目录下载为只读清单，交给另一端对比。清单包含标题和网址，请勿公开分享。';
for (const [side, name] of Object.entries(sides)) inputPanel(side, name);
$('reset').onclick = () => { state.edge.clear(); state.chrome.clear(); };
$('compare').onclick = () => {
  clearReport();
  const a = state.edge.current, b = state.chrome.current;
  reports = [compare(a, b), compare(b, a)];
  active = 'all';
  offset = 0;
  $('report').hidden = false;
  render();
};
$('direction').onchange = () => { active = 'all'; offset = 0; render(); };
$('search').oninput = () => { offset = 0; render(); };
$('showURLs').onchange = render;
$('previous').onclick = () => { offset -= limit; render(); };
$('next').onclick = () => { offset += limit; render(); };
$('saveCounts').onclick = () => saveFile('bookmark-summary.json', summary(...reports));

// 仅本机报告可内嵌已投影的两份数据，普通离线页和扩展无此节点。
const localReport = $('localReport');
if (localReport) {
  const saved = JSON.parse(localReport.textContent);
  localReport.remove();
  $('guide').textContent = '本机只读报告 · ' + saved.date + '。包含两端导出的私人收藏，不要分享此文件。';
  await Promise.all([state.edge.loadSnapshot(saved.edge), state.chrome.loadSnapshot(saved.chrome)]);
  if (!$('compare').disabled) $('compare').click();
}
