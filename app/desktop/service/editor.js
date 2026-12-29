import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import sharp from 'sharp';
import { mkdirSync, existsSync, lstatSync, readFileSync, realpathSync, writeFileSync, unlinkSync } from 'node:fs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const valid = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id);
export function createEditStore({ projects, assets, store, dataDir, checkpoint=()=>{} }) {
  const root = join(realpathSync(dataDir), 'layer-documents');
  function documentPath(id,format='pcraft') {
    if (!valid(id)) throw Error('无效的分层版本');
    mkdirSync(root,{recursive:true});
    if (lstatSync(root).isSymbolicLink() || realpathSync(root)!==root) throw Error('分层储存目录不可用');
    if(!['pcraft','velr'].includes(format))throw Error('不支持的分层格式');return join(root,id+'.'+format);
  }
  function verified(path, expected, limit) {
    const st=lstatSync(path);
    if (!st.isFile() || st.isSymbolicLink() || st.size>limit) throw Error('无法读取文档');
    const bytes=readFileSync(path);
    if(hash(bytes)!==expected) throw Error('内容摘要不符');
    return bytes;
  }
  function original(id, expected) {
    const item=assets.get(id);
    if (!item || item.kind!=='image' || !['image/png','image/jpeg','image/webp'].includes(item.mime)) throw Error('请选择本机已保存的 PNG、JPEG 或 WebP 静态图片。');
    if (expected && expected!==item.sha256) throw Error('原件已变更');
    try {return { item, bytes:verified(assets.locate(item,false).path,item.sha256,48<<20) };}
    catch {throw Error('素材原件缺失或损坏，不能使用预览代替');}
  }
  function checkNode(node,target) {
    if(!node || node.assetId!==target.assetId || node.sourceRect || node._uploading || node.loading || node.error) throw Error('原件或节点状态冲突，请重新载入');
    const link=store.read('editVersion',node.assetId);
    if (node.editVersion && link?.id!==node.editVersion) throw Error('分层引用缺失或冲突，已停止打开');
    return link;
  }
  async function load(target) {
    if(!valid(target?.projectId)||!valid(target?.assetId)||!valid(String(target.nodeId))||!Number.isSafeInteger(target.revision)) throw Error('无效的项目或素材标识');
    const p=await projects.get('desktop',target.projectId);
    if(!p || p.status==='archived'||p.revision!==target.revision) throw Error('项目版本冲突，请重新载入');
    const nodes=p.document.nodes.filter(n=>String(n.id)===String(target.nodeId));
    const link=checkNode(nodes.length===1?nodes[0]:null,target);
    const current=original(target.assetId,link?.derivedSha);
    const source=link?original(link.sourceId,link.sourceSha):current;
    let bytes=source.bytes;
    if(!link){
      const input=sharp(bytes),info=await input.metadata();
      if(info.width*info.height>4194304||Math.max(info.width,info.height)>16384)throw Error('当前本地编辑支持不超过 4194304 像素的图片，不会自动缩小原图。');
      if(info.pages>1||info.depth!=='uchar')throw Error('当前仅支持 8 位静态图片。');
      if(info.format!=='png'||info.isPalette||info.channels<3||info.orientation>1)bytes=await input.rotate().toColourspace('srgb').ensureAlpha().png().toBuffer();
    }
    if(link){try{bytes=verified(documentPath(link.id,link.format || 'velr'),link.docSha,72<<20)}catch{throw Error('分层文档缺失或损坏，已停止打开，未转为平面图')}}
    return {bytes,ctx:{...target,operationId:randomUUID(),active:link?.active,format:link?(link.format||'velr'):'png',sourceId:source.item.id,sourceSha:source.item.sha256,sourceNumber:source.item.number,parent:link?.id||null,depth:link?.depth||0,assetSha:current.item.sha256}};
  }
  function publish(j) {
    const {asset,version}=j;
    store.assetNumbers.bind(asset.id, asset.number);
    if(store.assetNumbers.get(asset.id)!==asset.number)throw Error('素材编号冲突');
    store.write('asset',asset.id,asset);
    store.write('editVersion',asset.id,version);
    store.write('editSource',version.sourceId,{pinned:true});
  }
  function recover(j) {
    const {op,asset,version,target}=j;
    const path=documentPath(version.id);
    if(!valid(target.projectId)||!valid(op)||!/^[0-9a-f]{64}$/.test(asset.sha256))throw Error('恢复记录无效');
    const dst=join(assets.folders.checkedRoot(asset.storageKey),asset.sha256);
    if(!projects.editRecovery('desktop',j)) {
      // No reader could observe these private files through an asset or version record.
      if(!store.list('editVersion').some(v=>v.id===version.id) && existsSync(path))unlinkSync(path);
      if(j.created && !assets.list().some(a=>a.sha256===asset.sha256||a.previewSha256===asset.sha256) && existsSync(dst))unlinkSync(dst);
      store.remove('editPending',op);
      return null;
    }
    verified(path,version.docSha,72<<20); verified(dst,asset.sha256,48<<20);
    original(version.sourceId,version.sourceSha);
    return store.transaction(()=>{
      publish(j);
      projects.editRecovery('desktop',j,true);
      store.write('editDone',op,{signature:j.signature,result:j.result});
      store.remove('editPending',op);
      return j.result;
    });
  }
  for(const j of store.list('editPending')) recover(j);
  async function commit(ctx, png, doc, active) {
    const op=ctx.operationId;
    if(!valid(op)||doc.length<22||doc.length>72<<20||doc.readUInt32LE(0)!==0x04034b50)throw Error('无效的 pcraft 版本或操作标识');
    const docSha=hash(doc),signature=hash(JSON.stringify([ctx.projectId,ctx.revision,ctx.nodeId,ctx.assetId,ctx.parent,hash(png),docSha,active]));
    return assets.publishEdit(png,(asset,dst)=>{
      for(const j of store.list('editPending')) recover(j);
      const done=store.read('editDone',op);
      if(done){if(done.signature!==signature)throw Error('同一操作的内容不一致');return done.result}
      return projects.editNode('desktop',ctx,(node,prepare)=>{
        const old=checkNode(node,ctx);
        if ((old?.id||null)!==ctx.parent) throw Error('编辑版本已变更');
        original(ctx.assetId,ctx.assetSha); original(ctx.sourceId,ctx.sourceSha);
        const id=randomUUID(),path=documentPath(id);
        const version={id,format:'pcraft',active,parent:ctx.parent,depth:ctx.depth+1,docSha,derivedSha:asset.sha256,sourceId:ctx.sourceId,sourceSha:ctx.sourceSha};
        Object.assign(node,{editVersion:id,assetId:asset.id,_imageId:asset.id,_mime:asset.mime,_filename:asset.name,
          _source:'rust-edit',_originalUrl:asset.url,originalUrl:asset.url,_publicUrl:asset.url,url:asset.url,previewUrl:asset.url,_previewUrl:asset.url,
          _req:{source:'rust-edit',imageId:asset.id,originalUrl:asset.url,publicUrl:asset.url,imageUrl:asset.url,previewUrl:asset.url}});
        for(const key of ['_objectUrl','_localPath','_base64','_taskId','_svgLayerCount','_segPack','_previewMime','_sizeNotice','_resultNotice','_requestedSize','_originalPixels','_storagePath','_previewPath']) delete node[key];
        const {summary,project,cas}=prepare();
        const j=store.transaction(()=>{
          asset.number=store.assetNumbers.allocate();
          return store.write('editPending',op,{op,signature,target:ctx,asset,version,created:!existsSync(dst),summary,result:{node,project,version,number:asset.number}});
        });
        try {
          checkpoint('intent');
          writeFileSync(path,doc,{flag:'wx',flush:true}); verified(path,docSha,72<<20);checkpoint('document');
          if(j.created)writeFileSync(dst,png,{flag:'wx',flush:true});verified(dst,asset.sha256,48<<20);checkpoint('png');
          store.transaction(()=>{
            publish(j);checkpoint('sql');
            cas();checkpoint('cas');
            projects.editRecovery('desktop',j,true);checkpoint('index');
            store.write('editDone',op,{signature,result:j.result});store.remove('editPending',op);checkpoint('mark');
          });
        }catch(error){const resolved=recover(j);if(resolved)return resolved;throw error}
        checkpoint('ack');return j.result;
      });
    });
  }
  return {load,commit};
}
