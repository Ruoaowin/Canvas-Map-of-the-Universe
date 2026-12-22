import { randomUUID } from 'node:crypto';
const fail=(message,code,status=400)=>Object.assign(new Error(message),{code,status});
export const materialScope=scope=>({project:String(scope?.project||''),session:String(scope?.session||''),thread:String(scope?.thread||''),owner:String(scope?.owner||''),account:String(scope?.account||'')});
export const sameMaterialScope=(a,b)=>a.project===b.project&&a.session===b.session&&a.thread===b.thread&&
  (a.owner||'')===(b.owner||'') && (a.account||'')===(b.account||'');
// Additive catalogue over the existing asset store. Entries are references,
// never copies of originals. Ref slots are never renumbered after removal.
export function createAssetCatalog({store,assets,limit=1000}){
  const name='assetCollection';
  const view=row=>({...row,entries:row.entries.map(entry=>({...entry,state:entry.active?'active':'removed'}))});
  function get(id){const row=store.read(name,String(id));if(!row)throw fail('素材集合不存在','DESKTOP_COLLECTION_MISSING',404);return row;}
  function create({scope,title='工作素材'}={}){
    const id=randomUUID(),now=Date.now();
    return view(store.write(name,id,{id,revision:1,scope:materialScope(scope),title:String(title).slice(0,120),entries:[],createdAt:now,updatedAt:now}));
  }
  function authorize(id,scope){const row=get(id);if(!sameMaterialScope(row.scope,materialScope(scope)))throw fail('素材集合不属于当前会话','DESKTOP_COLLECTION_SCOPE',403);return row;}
  function list(scope){const wanted=materialScope(scope);return store.list(name).filter(row=>sameMaterialScope(row.scope,wanted)).sort((a,b)=>b.updatedAt-a.updatedAt).map(view);}
  function ensure(scope,title='工作素材',visible){
    const current=list(scope)[0]||create({scope,title});
    if (!scope?.owner || !visible) return current;
    // Pre-account collections are never exposed wholesale. Preserve the old
    // reference and removal history only for a proven, visible conversation item.
    const legacy=list({project:scope.project,session:scope.session,thread:scope.thread})
      .find(row=>!Object.hasOwn(row.scope,'owner'));
    if(!legacy)return current;
    const stored=get(current.id),known=new Set(stored.entries.map(e=>e.assetId));
    const incoming=legacy.entries.filter(e=>visible(e.assetId)&&!known.has(e.assetId));
    if(!incoming.length)return current;
    const entries=stored.entries.slice();
    let next=entries.reduce((n,e)=>Math.max(n,e.displayNumber),0);
    for(const entry of incoming){next=Math.max(next+1,entry.displayNumber);entries.push({...entry,displayNumber:next});}
    if(entries.filter(e=>e.active).length>limit)throw fail('素材集合容量不足','DESKTOP_COLLECTION_LIMIT',413);
    return view(store.write(name,stored.id,{...stored,entries,revision:stored.revision+1,updatedAt:Date.now()}));
  }
  // Conversation reconciliation adds each verified asset once. Removed members
  // stay removed even if an old message still mentions their asset id.
  function sync(id,scope,assetIds=[]){
    const row=authorize(id,scope),known=new Set(row.entries.map(entry=>entry.assetId));
    return append(id,scope,[...new Set((assetIds||[]).map(String))].filter(assetId=>!known.has(assetId)));
  }
  function append(id,scope,assetIds=[]){
    const row=authorize(id,scope);if(!Array.isArray(assetIds))throw fail('素材编号列表无效','DESKTOP_COLLECTION_ASSETS');
    const current=row.entries.filter(entry=>entry.active);if(current.length+assetIds.length>limit)throw fail(`单个素材集合最多保留 ${limit} 项有效素材`,'DESKTOP_COLLECTION_LIMIT',413);
    const now=Date.now(),entries=row.entries.slice(),added=[],duplicate=[];let next=entries.reduce((max,entry)=>Math.max(max,entry.displayNumber),0);
    for(const raw of assetIds){
      const assetId=String(raw||'');if(!/^[A-Za-z0-9_-]{1,160}$/.test(assetId))throw fail('素材编号无效','DESKTOP_COLLECTION_ASSETS');
      if(entries.some(entry=>entry.active&&entry.assetId===assetId)){duplicate.push(assetId);continue;}
      const asset=assets.get(assetId);if(!asset)throw fail(`素材 ${assetId} 不存在或已失效`,'DESKTOP_COLLECTION_ASSET_MISSING',409);
      const entry={refId:`ref_${randomUUID()}`,assetId,displayNumber:++next,active:true,addedAt:now,...(asset.sha256 ? {originalSha256:asset.sha256} : {})};entries.push(entry);added.push(entry);
    }
    if(!added.length)return {collection:view(row),added,duplicate,revision:row.revision};
    const saved=store.write(name,id,{...row,revision:row.revision+1,entries,updatedAt:now});
    return {collection:view(saved),added:added.map(entry=>entry.refId),duplicate,revision:saved.revision};
  }
  function remove(id,scope,refId){
    const row=authorize(id,scope),index=row.entries.findIndex(entry=>entry.refId===refId&&entry.active);if(index<0)throw fail('集合成员不存在或已移除','DESKTOP_COLLECTION_REF',404);
    const entries=row.entries.map((entry,i)=>i===index?{...entry,active:false,removedAt:Date.now()}:entry);
    return view(store.write(name,id,{...row,revision:row.revision+1,entries,updatedAt:Date.now()}));
  }
  function removeMany(id,scope,refIds){
    const row=authorize(id,scope),wanted=[...new Set(refIds||[])];
    if(!wanted.length||wanted.some(refId=>!row.entries.some(entry=>entry.refId===refId&&entry.active)))throw fail('部分成员不存在或已移除，未执行任何移除','DESKTOP_COLLECTION_REF',404);
    const now=Date.now(),marks=new Set(wanted),entries=row.entries.map(entry=>marks.has(entry.refId)?{...entry,active:false,removedAt:now}:entry);
    return view(store.write(name,id,{...row,revision:row.revision+1,entries,updatedAt:now}));
  }
  function resolve(id,scope,refs){
    const row=authorize(id,scope),wanted=new Set(refs||[]);
    return row.entries.filter(entry=>entry.active&&(!wanted.size||wanted.has(entry.refId))).map(entry=>({refId:entry.refId,displayNumber:entry.displayNumber,asset:assets.get(entry.assetId)||null}));
  }
  function query(id,scope,{text='',kind='',state='active',offset=0,limit=50}={},visible){
    const row=authorize(id,scope),needle=String(text||'').trim().toLowerCase();
    const all=row.entries.filter(entry=>!visible||visible(entry.assetId)).map(({originalSha256,...entry})=>{const asset=assets.get(entry.assetId);return {...entry,state:entry.active?'active':'removed',asset:asset?{id:asset.id,name:asset.name||'',kind:asset.kind||'',mime:asset.mime||'',size:Number(asset.size)||0}:null};})
      .filter(entry=>(!kind||entry.asset?.kind===kind)&&(!state||state==='all'||entry.state===state)&&(!needle||`${entry.asset?.name||''} ${entry.asset?.mime||''} ${entry.assetId}`.toLowerCase().includes(needle)));
    const size=Math.min(100,Math.max(1,Number.parseInt(limit,10)||50)),start=Math.max(0,Number.parseInt(offset,10)||0);
    return {collectionId:row.id,revision:row.revision,total:all.length,offset:start,limit:size,items:all.slice(start,start+size)};
  }
  return {create,list,ensure,sync,get:(id,scope)=>view(authorize(id,scope)),append,remove,removeMany,resolve,query};
}
