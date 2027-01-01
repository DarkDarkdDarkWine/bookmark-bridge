// 每次调用都创建独立的内存配置，不接触浏览器或磁盘。
export function fakeChrome() {
  const nodes = [
    { id: '0', title: '', dateAdded: 1, syncing: false },
    { id: '2', parentId: '0', title: '其他书签', folderType: 'other', dateAdded: 2, syncing: false },
  ];
  function getNode(id) {
    const node = nodes.find(n => n.id === id);
    if (!node) throw new Error(`找不到书签节点 ${id}`);
    return node;
  }
  const children = id => nodes.filter(n => n.parentId === id);
  function subtree(node) {
    return node.url === undefined
      ? { ...node, children: children(node.id).map(subtree) }
      : { ...node };
  }
  const bookmarks = {
    async get(id) {
      return structuredClone([getNode(id)]);
    },
    async getChildren(id) {
      return structuredClone(children(getNode(id).id));
    },
    async getSubTree(id) {
      return [subtree(getNode(id))];
    },
    async search({ title }) {
      return structuredClone(nodes.filter(n => n.title === title));
    },
    async create({ parentId, title, url }) {
      if (parentId === '0' || getNode(parentId).url !== undefined) throw new Error('无效的父文件夹');
      const id = String(nodes.length + 1);
      const node = { id, parentId, title, dateAdded: Date.now(), syncing: false };
      if (url !== undefined) node.url = url;
      nodes.push(node);
      return structuredClone(node);
    },
    async update(id, { title, url }) {
      const node = getNode(id);
      if (node.folderType || id === '0') throw new Error('不能修改系统文件夹');
      if (url !== undefined && node.url === undefined) throw new Error('文件夹不能设置网址');
      if (title !== undefined) node.title = title;
      if (url !== undefined) node.url = url;
      return structuredClone(node);
    },
  };
  const data = Object.create(null);
  const local = {
    async get(key = null) {
      if (key === null) return structuredClone(data);
      return Object.hasOwn(data, key) ? { [key]: structuredClone(data[key]) } : {};
    },
    async set(dict) {
      Object.assign(data, structuredClone(dict));
    },
  };
  return { bookmarks, storage: { local } };
}
