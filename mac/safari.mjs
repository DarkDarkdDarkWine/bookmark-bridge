import { spawnSync } from 'node:child_process';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { cleanTree, MAX_FILE_SIZE } from '../extension/audit-data.mjs';

const invalid = () => {
  throw new Error('无法确认 Safari 书签目录完整。请重新导出仅含书签的文件。');
};

const entities = new Map([
  ['amp', '&'], ['lt', '<'], ['gt', '>'], ['quot', '"'], ['apos', "'"], ['nbsp', '\u00a0'],
]);

function decode(text) {
  return text.replace(/&(#(?:x[\da-f]+|\d+)|[a-z][\da-z]*);/gi, (raw, name) => {
    if (name[0] !== '#') return entities.get(name.toLowerCase()) ?? raw;
    const code = Number(name.slice(1).replace(/^x/i, '0x'));
    if (!code || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) invalid();
    return String.fromCodePoint(code);
  });
}

// Safari 可能省略最外层 DL，且 FOLDED 是无值属性。按文档顺序保留原始根和空目录。
// 不构建 DOM，不加载图标或链接。遇到未识别的结构时拒绝用部分书签做差异计算。
export function parseSafariHtml(text) {
  if (typeof text !== 'string' || text.includes('\0') || Buffer.byteLength(text) > MAX_FILE_SIZE) invalid();
  let offset = 0, count = 0;
  function take(pattern) {
    pattern.lastIndex = offset;
    const match = pattern.exec(text);
    if (match) offset = pattern.lastIndex;
    return match;
  }
  function need(pattern) {
    return take(pattern) || invalid();
  }
  function attributes() {
    const attrs = new Map();
    while (!take(/\s*>/y)) {
      const name = need(/\s+([\w:.-]+)/y)[1].toLowerCase();
      if (attrs.has(name)) invalid();
      const value = take(/\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+))/y);
      if (!value && name !== 'folded') invalid();
      attrs.set(name, value ? value[1] ?? value[2] ?? value[3] : '');
    }
    return attrs;
  }

  need(/\s*<!doctype\s+NETSCAPE-Bookmark-file-1\s*>\s*/iy);
  while (take(/<!--[\s\S]*?-->\s*/y)) {}
  const html = take(/<html>\s*/iy);
  const head = take(/<head>\s*/iy);
  while (take(/(?:<!--[\s\S]*?-->|<meta\s+[^<>]*>|<title>[^<]*<\/title>)\s*/iy)) {}
  if (head) need(/<\/head>\s*/iy);
  const body = take(/<body>\s*/iy);
  take(/<h1>[^<]*<\/h1>\s*/iy);

  function list(depth) {
    if (depth > 80) invalid();
    const wrapped = take(/<dl>\s*(?:<p>\s*)?/iy);
    if (!wrapped && (depth || !html)) invalid();
    const nodes = [];
    while (take(/<dt>\s*/iy)) {
      if (++count > 100000) invalid();
      const folder = need(/<(a|h3)\b/iy)[1].toLowerCase() === 'h3';
      const attrs = attributes();
      const title = decode(need(/[^<]*/y)[0]);
      if (folder) {
        need(/<\/h3>\s*/iy);
        const children = list(depth + 1);
        // 本地化的显示名称不可靠。普通的“阅读列表”同名目录照常保留。
        const marker = 'com.apple.ReadingList';
        if (!(depth === 0 && title === marker) &&
            attrs.get('id') !== marker && attrs.get('identifier') !== marker) {
          nodes.push({ title, children });
        }
      } else {
        need(/<\/a>\s*/iy);
        const href = attrs.get('href');
        if (!href?.trim()) invalid();
        nodes.push({ title, url: decode(href) });
        take(/<dd>[^<]*(?:<\/dd>\s*)?/iy);
      }
      take(/<\/dt>\s*/iy);
    }
    if (wrapped) need(/<\/dl>\s*(?:<p>\s*)?/iy);
    if (!wrapped && !count) invalid();
    return nodes;
  }
  const tree = list(0);
  if (body) need(/<\/body>\s*/iy);
  if (html) need(/<\/html>\s*/iy);
  if (offset !== text.length) invalid();
  return cleanTree(tree);
}

// 仅传入已打开的只读文件描述符。先核对整个目录再读内容，拒绝其他浏览数据。
// Apple 的文件名随语言变化，仅允许一个 HTML 及其可选 AppleDouble 元数据。
// 不将元数据交给 HTML 解析器，不向磁盘解压任何条目。
const zipReader = String.raw`
import stat, struct, sys, zipfile
limit = int(sys.argv[1])
src = sys.stdin.buffer
size = src.seek(0, 2)
src.seek(max(0, size - 65557))
tail = src.read(65557)
pos = tail.rfind(b'PK\x05\x06')
if pos < 0:
    sys.exit(1)
entries, central_size = struct.unpack_from('<HI', tail, pos + 10)
if not 1 <= entries <= 32 or central_size > 65536:
    sys.exit(1)
with zipfile.ZipFile(src) as archive:
    if len(archive.infolist()) != entries:
        sys.exit(1)
    html = metadata = None
    metadata_limit = 65536
    for entry in archive.infolist():
        name = entry.filename
        parts = (name[:-1] if entry.is_dir() else name).split('/')
        if (name != entry.orig_filename or '\\' in name or entry.flag_bits & 1 or
                any(part in ('', '.', '..') for part in parts)):
            sys.exit(1)
        kind = stat.S_IFMT(entry.external_attr >> 16)
        if entry.is_dir() and not entry.file_size and kind in (0, stat.S_IFDIR):
            continue
        if (not name.lower().endswith(('.html', '.htm')) or
                kind not in (0, stat.S_IFREG) or not 0 < entry.file_size <= limit or
                entry.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)):
            sys.exit(1)
        if parts[0] == '__MACOSX':
            if metadata is not None or not 26 <= entry.file_size <= metadata_limit:
                sys.exit(1)
            metadata = entry
        else:
            if html is not None or parts[-1].startswith('._') or '__MACOSX' in parts:
                sys.exit(1)
            html = entry
    if html is None:
        sys.exit(1)
    if metadata is not None:
        parent, slash, leaf = html.filename.rpartition('/')
        if metadata.filename != '__MACOSX/' + parent + slash + '._' + leaf:
            sys.exit(1)
        with archive.open(metadata) as stream:
            raw = stream.read(metadata_limit + 1)
        if len(raw) != metadata.file_size or raw[:8] != bytes.fromhex('0005160700020000'):
            sys.exit(1)
        count = struct.unpack_from('>H', raw, 24)[0]
        end = 26 + 12 * count
        if not count or end > len(raw):
            sys.exit(1)
        seen = set()
        for key, start, length in struct.iter_unpack('>III', raw[26:end]):
            if key in seen or key in (0, 1) or start < end or start + length > len(raw):
                sys.exit(1)
            seen.add(key)
    with archive.open(html) as stream:
        data = stream.read(limit + 1)
        if len(data) != html.file_size:
            sys.exit(1)
        sys.stdout.buffer.write(data)
`;

export async function readSafari(file) {
  const input = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await input.stat();
    if (!before.isFile() || !before.size || before.size > MAX_FILE_SIZE) invalid();
    const signature = Buffer.alloc(4);
    await input.read(signature, 0, 4, 0);
    let data;
    if (signature.readUInt32LE() === 0x04034b50) {
      const result = spawnSync('python3', ['-I', '-S', '-B', '-c', zipReader, String(MAX_FILE_SIZE)], {
        stdio: [input.fd, 'pipe', 'ignore'], maxBuffer: MAX_FILE_SIZE, timeout: 15000,
      });
      if (result.error?.code === 'ENOENT') throw new Error('读取 ZIP 需要 Python 3，也可直接选择书签 HTML。');
      if (result.status !== 0 || result.error) {
        throw new Error('Safari ZIP 必须完整且只含一份书签 HTML。请重新导出并仅勾选书签。');
      }
      data = result.stdout;
    } else {
      data = Buffer.alloc(before.size);
      const { bytesRead } = await input.read(data, 0, before.size, 0);
      if (bytesRead !== before.size) invalid();
    }
    const after = await input.stat();
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) invalid();
    return parseSafariHtml(new TextDecoder('utf-8', { fatal: true }).decode(data));
  } finally {
    await input.close();
  }
}
