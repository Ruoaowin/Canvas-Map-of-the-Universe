import test from 'node:test'
import assert from 'node:assert/strict'
import {videoFollowup} from '../../shared/chat-continuation.js'
const scope={studioCreationThreadId:'t',ownerUserId:'user',agentImageScope:{account:'one'}}
const video={...scope,id:'a',role:'user',files:[{kind:'video'}]}
const analysis={...scope,role:'assistant',parentMessageId:'a',status:'completed',c:'春节红包奇幻之旅'}
const next={...scope,role:'user',c:'重新输出一段脚本，主题和参考一致，一分钟内'}
const last={...scope,role:'user',c:'之前的'}
const find=(rows,current,account='one')=>videoFollowup(rows,current,'user','t',account)
test('first rewrite and later shorthand refer to completed analysis',()=>{
 const rows=[video,analysis,next,...Array(8).fill({...scope,role:'assistant',c:'请提供参考'}),last]
 assert.equal(find(rows,next),analysis);assert.equal(find(rows,last),analysis)
 assert.equal(find(rows,last,'two'),null);assert.equal(find([next,video,analysis],next),null)
})
test('no automatic reference when disabled, replaced, mismatched or failed',()=>{
 const off={...last,studioCreationUseHistory:false}
 assert.equal(find([video,analysis,off],off),null)
 assert.equal(find([video,analysis,{...video,files:[{kind:'image'}]},last],last),null)
 for(const patch of [{status:'failed'},{ownerUserId:'another'},{studioCreationThreadId:'another'},{parentMessageId:'other'}])assert.equal(find([video,{...analysis,...patch},last],last),null)
})
test('legacy local video text only with exact parent and owner',()=>{
 const old={...analysis,agentImageScope:undefined},rows=[{...video,agentImageScope:undefined,ownerUserId:undefined},old,last]
 assert.equal(find(rows,last,''),old);assert.equal(find(rows,last),null)
})
