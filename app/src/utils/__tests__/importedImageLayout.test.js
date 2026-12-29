import { describe, it, expect } from 'vitest'
import { imageNodeSize, importedImageSize, importedBatchLayout, upgradeImageNodeSize } from '../canvasNodeLayout.js'

describe('画布导入图片尺寸',()=>{
  it('与标准方图等高，横图、竖图、超长图按原始像素比计算',()=>{
    const h=imageNodeSize('1:1').h
    expect(h).toBe(420)
    for(const [w0,h0,w] of [[4096,4096,420],[898,1751,215],[1920,1080,747],[100,1000,42],[1500,500,1260]]){
      expect(importedImageSize(w0,h0)).toEqual({w,h})
    }
    expect(importedImageSize(0,0)).toEqual({w:h,h})
  })
  it('布局按实际宽度和每行最大高度计算，视频不改变图片比例',()=>{
    const layout=importedBatchLayout([{cw:747,ch:420},{cw:215,ch:420},{cw:360,ch:560},{cw:420,ch:420}])
    expect(layout.positions).toEqual([{x:0,y:0},{x:771,y:0},{x:1010,y:0},{x:0,y:584}])
    expect([layout.width,layout.height]).toEqual([1370,1004])
  })
  it('重新打开项目不按旧面积规则放大，也不覆盖手调的节点',()=>{
    for(const card of [{kind:'image',cw:42,ch:420,r:'1:10',_uniformImport:true},{kind:'image',cw:150,ch:140,_manualSize:true}]){
      const before={...card}
      expect(upgradeImageNodeSize(card)).toBe(false)
      expect(card).toEqual(before)
    }
  })
})
