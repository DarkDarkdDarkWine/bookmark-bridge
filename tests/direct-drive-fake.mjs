// 仅在内存解析 Drive v3 的 HTTP 方法、multipart、分页和 ID 竞争，不接触真实账号。
import assert from 'node:assert/strict';
import {digest} from '../shared/public/records.mjs';

export function fakeDrive() {
  const files=new Map(),generated=new Set(),calls=[];
  let count=0;
  const drive={files,calls,pageSize:100,visible:()=>true,request};
  const reply=data=>Response.json(data);
  async function request(url,init={}) {
    const {origin,pathname,searchParams:q}=new URL(url);
    const method=init.method??'GET';
    assert.equal(origin,'https://www.googleapis.com');
    assert.equal(init.cache,'no-store');
    assert.equal(init.redirect,'error');
    const itemId=pathname.split('/').at(-1);
    calls.push({method,id:itemId,media:q.get('alt')==='media'});
    if(pathname==='/drive/v3/files/generateIds') {
      assert.equal(method,'GET');
      assert.equal(q.get('space'),'appDataFolder');
      const ids=Array.from({length:Number(q.get('count'))},()=>('generated_id_'+(++count)));
      for(const id of ids)generated.add(id);
      return reply({space:'appDataFolder',ids});
    }
    if(pathname==='/drive/v3/files') {
      assert.equal(method,'GET');
      assert.equal(q.get('spaces'),'appDataFolder');
      assert.match(q.get('fields'),/nextPageToken/);
      const start=Number(q.get('pageToken')??0);
      const items=[...files.values()].filter(drive.visible).map(f=>f.meta);
      const end=start+drive.pageSize;
      return reply({files:items.slice(start,end),nextPageToken:end<items.length?String(end):undefined,
        incompleteSearch:drive.incomplete??false});
    }
    if(pathname==='/upload/drive/v3/files') {
      assert.equal(method,'POST');
      assert.equal(q.get('uploadType'),'multipart');
      const match=new Headers(init.headers).get('content-type').match(/^multipart\/related; boundary=([A-Za-z0-9-]+)$/);
      assert.ok(match);
      const parts=init.body.split('--'+match[1]);
      assert.deepEqual([parts.length,parts[0],parts[3]],[4,'','--\r\n']);
      const content=part=>part.match(/^\r\nContent-Type: application\/json; charset=UTF-8\r\n\r\n(.+)\r\n$/s)[1];
      const info=JSON.parse(content(parts[1])),text=content(parts[2]);
      assert.deepEqual(info.parents,['appDataFolder']);
      assert.ok(generated.has(info.id));
      assert.doesNotMatch(text,/example\.org|待整理/);
      const meta={...info,spaces:info.parents,ownedByMe:true,trashed:false,
        sha256Checksum:await digest(text),size:String(Buffer.byteLength(text))};
      await drive.beforeCreate?.(meta);
      if(files.has(info.id))return new Response(null,{status:409});
      files.set(meta.id,{meta,text});
      await drive.afterCreate?.(meta);
      return reply(meta);
    }
    assert.match(pathname,/^\/drive\/v3\/files\/[a-zA-Z0-9_-]+$/);
    const item=files.get(itemId);
    if(!item)return new Response(null,{status:404});
    if(method==='DELETE') {
      assert.ok(Number(item.meta.appProperties.bbRevision)>0);
      await drive.beforeDelete?.(item);
      files.delete(itemId);
      return new Response(null,{status:204});
    }
    assert.equal(method,'GET');
    if(q.get('alt')==='media')return new Response(item.text);
    assert.ok(q.get('fields').includes('sha256Checksum'));
    return reply(item.meta);
  }
  return drive;
}
