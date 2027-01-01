// 首次按经核对的 Edge 导出绑定。绑定后只跟踪该配置中的原始节点，不用位置认领新的同名项。
import {applyScope} from './scope.mjs';
import {hash} from './packet.mjs';
import {readCurrent} from './audit-data.mjs';
import {entries} from './native.mjs';

const invalid = () => { throw new Error('收藏夹栏或选中的入口已变化，已停止发布。请核对原配置与范围。'); };
const token = value => hash(JSON.stringify(value));
const identity = n => token([n.id,n.parentId,n.dateAdded ?? null,n.title,n.url ?? null]);

export async function selectLive(raw, scope, binding) {
  const all=readCurrent(raw);
  if (entries(all).some(n=>n.folder && /^书签桥\s*·\s*Edge/.test(n.title))) throw new Error('发现接收目录可能已回流，已暂停发布。请检查其他同步工具。');
  const bars=raw[0].children.filter(r=>r.folderType==='bookmarks-bar');
  if (bars.length!==1 || !bars[0].id || !Array.isArray(bars[0].children)) invalid();
  const bar=bars[0], projected=all[raw[0].children.indexOf(bar)];
  if(projected.title!=='书签栏' || typeof bar.syncing!=='boolean') invalid();
  const index=new Map();
  for (const [i,n] of bar.children.entries()) {
    if (!n.id || index.has(n.id) || n.parentId!==bar.id) invalid();
    index.set(n.id,i);
  }
  if (!binding) {
    if (!scope) throw new Error('首次发布请先选择本机的 Edge-scope.json 范围文件。');
    const tree=await applyScope(all,scope);
    const nodes=await Promise.all(scope.selections.map(async({index})=>{
      const n=bar.children[index];
      return {id:n.id,identity:await identity(n)};
    }));
    return {tree,binding:{version:1,bar:bar.id,syncing:bar.syncing,scopeId:await token(scope),nodes}};
  }
  if (binding.version!==1 || binding.bar!==bar.id || binding.syncing!==bar.syncing ||
      !Array.isArray(binding.nodes) || !binding.nodes.length ||
      !/^[a-f0-9]{64}$/.test(binding.scopeId) ||
      new Set(binding.nodes.map(n=>n.id)).size!==binding.nodes.length) invalid();
  if (scope && binding.scopeId!==await token(scope)) throw new Error('所选范围与已绑定的范围不同，未切换来源。');
  const children=[];
  for (const saved of binding.nodes) {
    const i=index.get(saved.id);
    if(i===undefined || await identity(bar.children[i])!==saved.identity) invalid();
    children.push(projected.children[i]);
  }
  return {tree:[{title:projected.title,children}],binding};
}
