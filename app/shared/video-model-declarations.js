// Reviewed 2026-12-29. Use the upstream ID for matching only; never rewrite it on the wire.
export const videoModelDeclarations = [
  {
    id: 'kling-4.5', slug: 'kling45-preview',
    match: /^(?:(?:klingai|kling|kuaishou|快手)\/)?(?:kling(?:[-_ ]?video)?[-_ ]?v?|可灵(?:视频)?[-_ ]?)4[._-]?5(?:[-_ ]?preview)?$/i,
    spec: {duration:{min:3,max:45,step:1,default:10}, resolutions:['480p','1080p'],ratios:['16:9','9:16','1:1','4:3','3:4','21:9','adaptive']},
  },
  {
    id: 'pixverse-v7', slug: 'pixverse-v7', match: /^(?:pixverse\/)?pixverse[-_ ]?v7$/i,
    spec: {duration:{min:3,max:60,step:1,default:5}, resolutions:['480p','720p','1080p','2K'],ratios:['16:9','9:16','4:3','3:4','1:1','3:2','2:3','21:9']},
  },
]
export function videoDeclaration(model) {
  const name=String(model||'').normalize('NFKC').trim()
  return videoModelDeclarations.find(d=>d.match.test(name))
}
