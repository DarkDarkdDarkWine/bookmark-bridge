import {importKey,materialize,seed,pack,plan,addition} from '../shared/public/engine.mjs';
import {readNative,applyNative} from './native-io.mjs';
import {capture} from './native-diff.mjs';
import {nextNative} from './native-project.mjs';

const bar={kind:'bar'};
function verify(ok) {if(!ok)throw Error('自测校验失败。');}

// 仅从调用方已确认且互斥的自测入口运行。全栏仅用于写入前后核对，只有合成子树进入事件引擎。
export async function selfCheck(api) {
  const title='书签桥自测 '+crypto.randomUUID();
  const original=await readNative(api,bar);
  verify(!original.tree.some(n=>n.title===title));
  const bytes=crypto.getRandomValues(new Uint8Array(32));
  const key=await importKey(bytes).finally(()=>bytes.fill(0));
  let files=await pack(key,await seed([])),mapping={};
  try {
    let snapshot=await applyNative(api,bar,original,{
      action:'create',parentId:original.rootId,index:original.tree.length,title
    });
    const rootId=snapshot.tree.at(-1).id;
    function local() {
      const root=snapshot.tree.at(-1);
      verify(root?.id===rootId&&root.title===title&&Array.isArray(root.children));
      return {rootId,tree:root.children};
    }
    verify(local().tree.length===0);
    function testIds() {
      const owned=new Set();
      function visit(nodes) {
        for(const n of nodes) {
          owned.add(n.id);
          if(n.children)visit(n.children);
        }
      }
      visit(local().tree);
      return owned;
    }
    async function write(op) {
      const owned=testIds();
      if(op.action!=='create')verify(owned.has(op.id));
      if(op.action==='move'||op.action==='create')verify(op.parentId===rootId||owned.has(op.parentId));
      snapshot=await applyNative(api,bar,snapshot,op);
      if(op.action==='create') {
        const fresh=[...testIds()].filter(id=>!owned.has(id));
        verify(fresh.length===1);
        return fresh[0];
      }
    }
    async function collect(before,expected) {
      const r=await capture(key,files,before,local(),mapping);
      verify(Object.entries(r.summary).every(([k,v])=>v===(expected[k]??0)));
      files=r.files;
      mapping=r.mapping;
      const model=await materialize(key,files);
      verify(!model.disputes.length&&!nextNative(local(),model.tree,mapping));
      return model;
    }
    async function project(tree) {
      for(let count=0;count<8;count++) {
        const step=nextNative(local(),tree,mapping);
        if(!step)return;
        const {op,cloudId}=step;
        const id=await write(op);
        if(op.action==='create')mapping[id]=cloudId;
        if(op.action==='remove')delete mapping[op.id];
      }
      verify(false);
    }
    async function replay(model,action,id) {
      const request={action,id,revision:model.revision};
      const {token}=await plan(model,request);
      const event=await addition(model,{...request,token});
      Object.assign(files,await pack(key,event));
      const updated=await materialize(key,files);
      verify(!updated.disputes.length);
      await project(updated.tree);
      return collect(local(),{});
    }

    const empty=local(),url='https://example.org/self-check?test=1#one';
    const folder=await write({action:'create',parentId:rootId,index:0,title:'资料'});
    const link=await write({action:'create',parentId:rootId,index:1,title:'示例',url});
    const sibling=await write({action:'create',parentId:rootId,index:2,title:'保留同址项',url});
    await collect(empty,{created:3});
    const before=local();
    await write({action:'move',id:link,parentId:folder,index:0});
    await write({action:'update',id:link,title:'已修改',url:'https://example.org/self-check?test=2#two'});
    const edited=await collect(before,{moved:1,updated:1});
    const folderId=mapping[folder];
    const trashed=await replay(edited,'trash',folderId);
    verify(trashed.trash.length===1&&local().tree.length===1&&local().tree[0].id===sibling);
    const restored=await replay(trashed,'restore',folderId);
    verify(!restored.trash.length&&local().tree[0].children[0].title==='已修改'&&local().tree[1].id===sibling);

    await project([]);
    verify(!local().tree.length);
    const after=await applyNative(api,bar,snapshot,{action:'remove',id:rootId});
    verify(JSON.stringify(after)===JSON.stringify(original));
    return '原生自测通过。新增、修改、移动、删除、恢复和重复同步均已核对。临时目录已清理，书签栏与测试前一致。';
  } catch {
    // 中途有任何变化，不再尝试清理，以免误删被用户修改或移入的内容。
    throw Error('原生自测未完成，已停止写入。请核对书签栏中是否留有「'+title+'」，确认内容后再处理。');
  }
}
