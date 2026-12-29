import { createPrivateKey } from 'node:crypto'
import { readFileSync, writeFileSync, renameSync, unlinkSync, existsSync } from 'node:fs'
import { packDirectory, trustedKey, inspectArchive } from '../service/plugins/packages.mjs'

const [command,...args] = process.argv.slice(2)
try {
  if(command==='fingerprint'&&args.length===1){
    console.log(trustedKey({publisherId:'org.example',keyId:'check',publicKey:readFileSync(args[0],'utf8')}).fingerprint)
  }else if(command==='verify'&&args.length===2){
    const {digest,manifest}=inspectArchive(readFileSync(args[0]),JSON.parse(readFileSync(args[1],'utf8')).map(trustedKey))
    console.log('Verified',manifest.publisherId,manifest.bundleId,manifest.version,digest)
  }else if (command === 'enroll' && [4,6].includes(args.length)) {
    const [publisherId,keyId,pem,path,bundleId,fingerprint] = args
    if(bundleId&&publisherId.startsWith('local.'))throw Error('DEVELOPMENT_PUBLISHER')
    const next = trustedKey({publisherId,keyId,publicKey:readFileSync(pem,'utf8'),...(bundleId?{bundleIds:[bundleId],fingerprint}:{})})
    const trust = JSON.parse(readFileSync(path,'utf8')).map(trustedKey)
    if (trust.some(k => (k.publisherId === publisherId && k.keyId === keyId) || k.publicKey === next.publicKey)) throw Error('ID_COLLISION')
    const tmp = path+'.'+process.pid+'.tmp'
    writeFileSync(tmp,JSON.stringify([...trust,next],null,2)+'\n',{flag:'wx',flush:true})
    try { renameSync(tmp,path) } finally { if (existsSync(tmp)) unlinkSync(tmp) }
    console.log('Enrolled',publisherId,keyId)
  } else if (command === 'pack-unsigned' && args.length === 2) {
    const [dir,out] = args
    if (!out.endsWith('.wlplugin')) throw Error('INVALID_ARGUMENT')
    const buffer = packDirectory(dir,null,null)
    const {digest,manifest,signatureValid,signatureBypassed}=inspectArchive(buffer,[],true,true)
    if(signatureValid||!signatureBypassed)throw Error('UNSIGNED_PACK_INVALID')
    writeFileSync(out,buffer,{flag:'wx',flush:true})
    console.log('Packed unsigned development package',out,buffer.length,'bytes',manifest.version,digest)
  } else if (command === 'pack' && args.length === 5) {
    const [dir,keyId,pem,trustFile,out] = args
    const privateKey = createPrivateKey(readFileSync(pem === '-' ? 0 : pem))
    const trust = JSON.parse(readFileSync(trustFile,'utf8')).map(trustedKey)
    if (!out.endsWith('.wlplugin')) throw Error('INVALID_ARGUMENT')
    const buffer = packDirectory(dir,privateKey,keyId)
    const {digest} = inspectArchive(buffer,trust)
    writeFileSync(out,buffer,{flag:'wx',flush:true})
    console.log('Packed',out,buffer.length,'bytes',digest)
  } else throw Error('Usage: fingerprint <public.pem> | enroll <publisherId> <keyId> <public.pem> <trust.json> [bundleId fingerprint] | pack <payload> <keyId> <private.pem> <trust.json> <output.wlplugin> | pack-unsigned <payload> <output.wlplugin> | verify <package> <trust.json>')
} catch (error) {
  console.error(error.code ?? error.message)
  process.exitCode = 1
}
