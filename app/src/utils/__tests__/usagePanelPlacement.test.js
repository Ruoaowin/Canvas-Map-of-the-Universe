import {expect,it} from 'vitest'
import {usagePanelPlacement} from '../usagePanelPlacement.js'

it('底部用量按钮向上展开，面板留出完整边距',()=>{
  const style=usagePanelPlacement({top:870,bottom:900,right:840},{width:1400,height:940},940)
  expect(style).toMatchObject({top:'auto',bottom:'78px',maxHeight:'520px',left:'480px'})
})

it('缩放后按钮部分超出视口时仍将面板限制在可见区域内',()=>{
  const style=usagePanelPlacement({top:278.66,bottom:308.66,right:780},{width:808,height:280},280)
  expect(style).toMatchObject({top:'auto',bottom:'12px',maxHeight:'256px'})
})

it('窄窗口、偏移视口与上下空间均不足时不溢出',()=>{
  const view={width:320,height:300,offsetLeft:30,offsetTop:70}
  const style=usagePanelPlacement({top:195,bottom:225,right:349},view,640)
  expect(style).toEqual({left:'42px',width:'296px',top:'82px',bottom:'auto',maxHeight:'276px'})
})

it('顶部按钮优先向下展开，不越过左边界',()=>{
  const style=usagePanelPlacement({top:24,bottom:54,right:52},{width:800,height:640},640)
  expect(style).toMatchObject({top:'62px',bottom:'auto',left:'12px',maxHeight:'520px'})
})
