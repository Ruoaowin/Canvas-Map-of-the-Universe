import { describe, expect, it } from 'vitest'
import {
  addPromptHistory, filterPromptHistory, normalizePromptHistory,
  promptHistoryLabel, removePromptHistory,
} from '../promptHistory.js'

describe('输入历史气泡', () => {
  it('保留多行原文、去掉首尾空白并去重', () => {
    expect(normalizePromptHistory(['  第一行\r\n第二行  ', '第一行\n第二行', '', null, 123, '其他'])).toEqual(['第一行\n第二行', '其他'])
  })

  it('重新提交已有内容时移到最前，不产生重复项', () => {
    expect(addPromptHistory(['你在干嘛', '你好', '你在干嘛'], ' 你好 ')).toEqual(['你好', '你在干嘛'])
    expect(addPromptHistory(['旧'], '  ')).toEqual(['旧'])
    expect(addPromptHistory(['一', '二', '三'], '四', 3)).toEqual(['四', '一', '二'])
  })

  it('按输入筛选，完全相同的原文不再出现在候选中', () => {
    const rows = ['给我八张白底图', '给我八款衣服白底图', '你在干嘛', '你好']
    expect(filterPromptHistory(rows, '')).toEqual(rows)
    expect(filterPromptHistory(rows, ' 白底 ')).toEqual(['给我八张白底图', '给我八款衣服白底图'])
    expect(filterPromptHistory(rows, '你好')).toEqual([])
    expect(filterPromptHistory(rows, '没有')).toEqual([])
  })

  it('删除只移除指定一项，其余记录顺序不变', () => {
    expect(removePromptHistory(['你在干嘛', '你好', '你在干嘛'], '你在干嘛')).toEqual(['你好'])
    expect(removePromptHistory(undefined, '你好')).toEqual([])
  })

  it('长记录和换行在单行列表中使用紧凑标题', () => {
    expect(promptHistoryLabel('  第一行\n\n第二行  第三行 ', 6)).toBe('第一行 第二…')
    expect(promptHistoryLabel('你在干嘛', 36)).toBe('你在干嘛')
  })
})
