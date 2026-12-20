import { constants } from 'node:fs'
import { copyFile, lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { assetExportCandidate, assetExportName } from '../../shared/asset-export.js'

function exportError(cause) {
  if (cause?.status) return cause.message
  switch (cause?.code) {
    case 'ENOENT': return '原文件或目标目录不存在。'
    case 'EACCES': case 'EPERM': case 'EROFS': return '没有读取原文件或写入目标目录的权限。'
    case 'ENOSPC': case 'EDQUOT': return '目标磁盘空间不足。'
    case 'ENAMETOOLONG': return '目标路径过长。'
    default: return cause?.code ? `复制失败（${cause.code}）。` : '复制失败，请检查原文件和目标磁盘。'
  }
}

export async function exportAssetOriginals(directory, ids, locate) {
  const results = [], attempts = new Map()
  for (const id of ids) {
    try {
      const { path, name, mime, kind } = await locate(id)
      const filename = assetExportName(name, mime, kind)
      const key = assetExportCandidate(filename)
      let written = false
      for (let attempt = attempts.get(key) || 0; attempt < 100_000; attempt++) {
        const candidate = assetExportCandidate(filename, attempt)
        const target = join(directory, candidate)
        try {
          // Exclusive file creation is enforced by the filesystem, including races with other processes.
          await copyFile(path, target, constants.COPYFILE_EXCL)
          results.push({ id, ok: true, filename: candidate })
          attempts.set(key, attempt + 1)
          written = true
          break
        } catch (cause) {
          if (cause.code === 'EEXIST') continue
          // Some filesystems report a destination directory as EPERM or EISDIR.
          if (['EPERM', 'EISDIR'].includes(cause.code) && await lstat(target).then(info => info.isDirectory() || info.isSymbolicLink(), () => false)) continue
          throw cause
        }
      }
      if (!written) results.push({ id, ok: false, error: '目标目录中同名文件太多。' })
    } catch (cause) {
      results.push({ id, ok: false, error: exportError(cause) })
    }
  }
  return results
}
