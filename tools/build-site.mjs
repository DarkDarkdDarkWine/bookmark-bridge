// Static public site. Only these assets and the two end-user policies may be published.
import {lstat, mkdir, readFile, readdir, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = resolve(import.meta.dirname, '..');
const defaultOutput = join(root, '.store-local', 'site');
const project = 'https://github.com/DarkDarkdDarkWine/bookmark-bridge';
const support = project + '/issues';
const assets = {
  'site.css': 'site/site.css',
  'icon.png': 'brand/icon-128.png',
  'bridge.svg': 'shared/public/bridge.svg',
  'library.png': 'docs/store-media/01-library.png',
  'preview.png': 'docs/store-media/03-preview.png',
  'restore.png': 'docs/store-media/04-restore.png'
};
const policyLinks = new Set([
  support,
  'https://developers.google.com/workspace/drive/api/guides/appdata',
  'https://support.google.com/accounts/answer/6374270',
  'https://myaccount.google.com/connections',
  'https://developers.google.com/terms/api-services-user-data-policy',
  'https://developer.chrome.com/docs/webstore/program-policies/policies'
]);

function escape(text) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

// Accept only the Markdown used in the public policies. Fail closed on draft material or new URLs.
function inline(text) {
  const pieces = text.split(/(\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\))/g);
  return pieces.map(s => {
    const link = s.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
    if (link && !policyLinks.has(link[2])) throw Error('隐私页有未批准的外部链接。');
    const bold = s.startsWith('**');
    const visible = link ? link[1] : bold ? s.slice(2,-2) : s;
    if (/[\[\]<>@`*]|https?:|\.store-local|待填|送审|提交稿|审核人员|[a-p]{32}|[a-z0-9-]+\.[a-z]{2,}\b/i.test(visible))
      throw Error('隐私页包含未审核的内容或格式。');
    if (link) return '<a href="' + escape(link[2]) + '">' + escape(visible) + '</a>';
    return bold ? '<strong>' + escape(visible) + '</strong>' : escape(visible);
  }).join('');
}

function policy(id, text, single) {
  const browser = id === 'edge' ? 'Microsoft Edge' : 'Chrome';
  const [heading,...blocks] = text.trim().replaceAll('\r','').split(/\n\n+/);
  if (heading !== '# 书签桥 · ' + browser + ' 隐私政策' || !text.includes('## 查看、暂停与删除'))
    throw Error('请核对公开政策的标题和删除说明。');
  const tag = single ? 'h2' : 'h3';
  const html = blocks.map(block => {
    if (block.startsWith('## ')) return '<' + tag + '>' + inline(block.slice(3)) + '</' + tag + '>';
    const lines = block.split('\n');
    for (const [prefix,list] of [[/^- /,'ul'],[/^\d+\. /,'ol']]) {
      if (lines.every(s => prefix.test(s))) {
        return '<' + list + '>' + lines.map(s => '<li>' + inline(s.replace(prefix,'')) + '</li>').join('') + '</' + list + '>';
      }
    }
    if (block.startsWith('#')) throw Error('请核对公开政策的标题层级。');
    return '<p>' + inline(block) + '</p>';
  }).join('\n');
  const title = single ? '' : '<h2>' + browser + '</h2>';
  return '<article id="' + id + '">' + title + html + '</article>';
}

function template(html, values) {
  return html.replace(/\{\{(\w+)\}\}/g, (_,key) => {
    if (!Object.hasOwn(values,key)) throw Error('缺少网页模板字段 ' + key);
    return values[key];
  });
}

async function source(name, encoding) {
  const file = join(root,name);
  if (!(await lstat(file)).isFile()) throw Error('网页只接收常规源文件。');
  return readFile(file,encoding);
}

async function renderPages() {
  const [layout,home,privacy,chrome,edge] = await Promise.all([
    'site/layout.html.tmpl','site/home.html.tmpl','site/privacy.html.tmpl',
    'docs/submission/chrome-privacy.md','docs/submission/edge-privacy.md'
  ].map(name => source(name,'utf8')));
  const pages = new Map();
  const page = (name,title,description,body) => {
    pages.set(name + '.html', template(layout,{project,support,title,description,body}));
  };
  const homeDescription = '通过自己的 Google Drive，在 Chrome 和 Microsoft Edge 桌面端同步原生书签、文件夹和顺序。了解书签桥的使用方式、隐私与恢复选项。';
  page('index','书签桥 · Bookmark Bridge',homeDescription,template(home,{project,support}));
  for (const [id,label] of [['',''],['chrome','Chrome '],['edge','Microsoft Edge ']]) {
    const title = label + '隐私政策';
    const description = '了解书签桥 ' + label + '直连版如何使用 Google 授权和书签数据，以及如何暂停、撤销访问和删除数据。';
    const articles = id ? policy(id,id==='edge'?edge:chrome,true)
      : policy('chrome',chrome,false) + policy('edge',edge,false);
    const links = id ? '' : '<a href="#chrome">Chrome</a><a href="#edge">Microsoft Edge</a>';
    const body = template(privacy,{title,articles,links,support});
    page(id ? id+'-privacy' : 'privacy','书签桥 · ' + title,description,body);
  }
  return pages;
}

export async function buildSite(output=defaultOutput) {
  const dir = resolve(output);
  const files = await renderPages();
  for (const [name,path] of Object.entries(assets)) files.set(name,await source(path));
  // Never empty an existing directory. In particular do not expose developer settings as website assets.
  if (dir===defaultOutput && (await lstat(join(root,'.store-local')).catch(e=>{
    if(e.code!=='ENOENT') throw e;
  }))?.isSymbolicLink()) throw Error('拒绝在配置目录的符号链接下构建。');
  await mkdir(dir,{recursive:true});
  if (!(await lstat(dir)).isDirectory()) throw Error('网页输出路径必须是独立目录。');
  for (const file of await readdir(dir,{withFileTypes:true})) {
    if (!files.has(file.name) || !file.isFile() || (await lstat(join(dir,file.name))).nlink !== 1)
      throw Error('网页输出目录包含其他文件或链接，已停止。');
  }
  for (const [name,data] of files) await writeFile(join(dir,name),data);
  return dir;
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  console.log('静态站点已生成',await buildSite(process.argv[2]));
}
