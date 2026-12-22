import { describe, expect, it } from 'vitest'
import { presentModelGroups, presentPlanParameters, taskFacts } from '../generationPlanPresentation.js'

const candidate = {
  ref: 'M1', label: 'Nano-Banana-Pro', modelName: 'nano-banana-pro', provider: '香蕉',
  billing: { display: '价格未知', price: null }, limits: { ratios: ['auto', '1:1'], resolutions: ['2K'] },
}
const group = { key: 'g1', features: ['image-to-image'], taskCount: 7, selectedRef: 'M1', candidates: [candidate] }

describe('生成计划展示', () => {
  it('标题与原模型名重复时只展示一次，单候选不依赖默认编号', () => {
    const [row] = presentModelGroups([{ ...group, selectedRef: '' }])
    expect(row.label).toBe('图生图')
    expect(row.selected).toEqual({ value: 'M1', label: 'Nano-Banana-Pro', description: '香蕉' })
    expect(row).not.toHaveProperty('price')
    expect(row).not.toHaveProperty('specs')
  })

  it('同名不同供应商保留独立候选和短编号，不展示计费字段', () => {
    const other = { ...candidate, ref: 'M2', provider: '另一路', billing: { display: '2 积分/张', price: 2 } }
    const [row] = presentModelGroups([{ ...group, selectedRef: 'M2', candidates: [candidate, other] }])
    expect(row.options.map(option => option.value)).toEqual(['M1', 'M2'])
    expect(row.options.map(option => option.description)).toEqual(['香蕉', '另一路'])
    expect(row.selected.value).toBe('M2')
    expect(JSON.stringify(row)).not.toContain('积分')
    expect(JSON.stringify(row)).not.toContain('价格')
  })

  it('多个能力组显示各组数量，别名与真实模型不同时保留两者', () => {
    const video = { ...candidate, ref: 'M3', label: '高清', modelName: 'Flash Video', provider: '直播' }
    const rows = presentModelGroups([group, { key: 'g2', features: ['image-to-video'], taskCount: 1, candidates: [video] }])
    expect(rows.map(row => row.label)).toEqual(['图生图 · 7 项', '图生视频 · 1 项'])
    expect(rows[1].selected).toEqual({ value: 'M3', label: '高清', description: 'Flash Video · 直播' })
  })

  it('无兼容候选或多候选未绑定时不冒充已选模型', () => {
    expect(presentModelGroups([{ ...group, candidates: [] }])[0].selected).toBeUndefined()
    const many = { ...group, candidates: [candidate, { ...candidate, ref: 'M2' }], selectedRef: '' }
    expect(presentModelGroups([many])[0].selected).toBeUndefined()
  })

  it('待确认时精简重复模型和参考编号，不丢失数量或依赖', () => {
    const task = { model: 'Nano-Banana-Pro', count: 2, bindings: [{ number: 3 }, { number: 1 }], dependsOn: ['a', 'b'] }
    expect(taskFacts(task, false)).toBe('2 个候选 · 参考图 3、1 · 依赖 a、b')
    expect(taskFacts(task, true)).toBe('Nano-Banana-Pro · 2 个候选 · 参考图 3、1 · 依赖 a、b')
    expect(taskFacts({ count: 1, bindings: [] }, false)).toBe('')
  })

  it('支持规格是可选的计划参数，保留可用值与混合状态', () => {
    const controls = presentPlanParameters({
      taskCount: 7,
      ratio: { options: ['auto', '1:1', '16:9'], value: 'auto', mixed: false },
      resolution: { options: ['1K', '2K'], value: '', mixed: true },
    })
    expect(controls.map(({ key, label, value, mixed }) => ({ key, label, value, mixed }))).toEqual([
      { key: 'ratio', label: '比例', value: 'auto', mixed: false },
      { key: 'resolution', label: '分辨率', value: '', mixed: true },
    ])
    expect(controls[0].options).toEqual([{ value: 'auto', label: 'auto' }, { value: '1:1', label: '1:1' }, { value: '16:9', label: '16:9' }])
    expect(controls[0]).not.toHaveProperty('price')
  })

  it('没有公共选项或取值不在模型规格内时不伪造已选值', () => {
    expect(presentPlanParameters(null)).toEqual([])
    expect(presentPlanParameters({ ratio: { options: [], value: '', mixed: true }, resolution: { options: ['1K'], value: '4K' } })).toEqual([
      { key: 'resolution', label: '分辨率', options: [{ value: '1K', label: '1K' }], value: '', mixed: false },
    ])
  })
})
