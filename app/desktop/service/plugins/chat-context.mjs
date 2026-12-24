import {check,digest} from './contracts.mjs'

// Opt-in only. A model may suggest tool arguments but may not bind assets,
// assign a project, approve a review, or refer to a different conversation.
export function chatExtension(plugins,body,requestId){
  const scope=body.pluginContext
  if(!scope)return null
  if(scope.roleOnly===true){
    check(plugins&&scope.shareDescription===true&&!body.turnContext?.organize,'SCOPE_DENIED')
    return {catalog:async()=>({roleOnly:true,prompt:plugins.agentRole(scope),tools:[]})}
  }
  check(plugins && scope.shareDescription===true && Number.isSafeInteger(scope.revision) && !body.turnContext?.organize,'SCOPE_DENIED')
  async function resolve(){
    const context=await plugins.agentContext(scope.contextRef,body.sessionId)
    const project=body.turnContext?.taskAttachments?.projectId
    check(context.projectId===scope.projectId&&context.nodeId===scope.nodeId&&(!project||project===scope.projectId),'SCOPE_DENIED')
    return context
  }
  async function catalog(){
    const {tools,prompt}=await resolve()
    return {prompt,tools:tools.map(t=>({name:t.alias,description:t.description,parameters:{type:'object',additionalProperties:false,
      properties:{options:t.inputSchema.properties?.options||{type:'object'}},required:['options']}}))}
  }
  async function invoke(call){
    const ctx=await resolve(),tool=ctx.tools.find(t=>t.alias===call.name)
    check(tool&&Object.keys(call.args).every(k=>k==='options'),'SCOPE_DENIED')
    const result=await plugins.rpc({apiVersion:'1.0',requestId:digest([requestId,call.name]),method:'tools.invoke',
      projectId:ctx.projectId,nodeId:ctx.nodeId,bundleId:ctx.bundleId,bundleVersion:ctx.bundleVersion,revision:scope.revision,
      params:{contextRef:scope.contextRef,generation:ctx.generation,command:tool.id,input:{},options:call.args.options||{},previousReceiptId:scope.previousReceiptId}})
    check(result.ok,result.error?.code,result.error?.message)
    return result.data
  }
  return {catalog,invoke}
}
