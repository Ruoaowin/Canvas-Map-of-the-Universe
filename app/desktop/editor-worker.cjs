// Only the Electron utility process loads the addon. It has no command-line or socket interface.
const {join} = require('node:path')
const path = join(__dirname, 'runtime', 'vel_editor.node')
let engine
process.parentPort.on('message', ({data}) => {
  try {
    if (!engine) {
      try {
        engine = require(path)
      } catch { throw Error('Rust 编辑核心缺失或加载失败，不能编辑') }
    }
    const bytes = engine.execute(Buffer.from(data))
    if (!Buffer.isBuffer(bytes) || !bytes.length) throw Error('Rust 核心没有响应')
    if (!bytes[0]) throw Error(bytes.subarray(1).toString('utf8'))
    if (bytes.length < 24 || bytes[7] !== 1 || bytes.readUInt32LE(20) > bytes.length - 24) throw Error('Rust 数据协议不匹配')
    process.parentPort.postMessage({bytes})
  } catch (e) { process.parentPort.postMessage({error:e.message}) }
})
