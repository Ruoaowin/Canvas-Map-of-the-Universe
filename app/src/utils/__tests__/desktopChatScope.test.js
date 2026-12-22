import { expect, it } from 'vitest'
import { desktopChatGuard, localPreviewScope } from '../desktopChatScope.js'

it('allows a restored conversation and distinguishes an unloaded chat from a project switch', () => {
  expect(desktopChatGuard('a', 'a', 'a')).toBe('')
  expect(desktopChatGuard('a', 'a', '')).toContain('尚未载入')
  expect(desktopChatGuard('a', 'b', 'a')).toContain('项目已切换')
  expect(desktopChatGuard('a', 'a', 'b')).toContain('项目已切换')
  expect(desktopChatGuard('', '', '')).not.toBe('')
})

it('restores home and canvas previews with their own scopes before a send exists', () => {
  expect(localPreviewScope({}, 'p', 'canvas')).toEqual({project:'p', session:'canvas', thread:''})
  expect(localPreviewScope({studioCreationThreadId:'home'}, 'p', 'canvas')).toEqual({project:'p', session:'home', thread:'home'})
  const saved = {project:'p', session:'thread1', thread:'thread1'}
  const message = {agentImageScope:{...saved, account:'private'}, studioCreationThreadId:'thread2'}
  expect(localPreviewScope(message, 'p', 'canvas')).toEqual(saved)
  expect(localPreviewScope(message, 'other', 'canvas')).toBeNull()
})
