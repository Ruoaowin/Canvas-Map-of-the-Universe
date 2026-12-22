const features = {
  'text-to-image': '文生图', 'image-to-image': '图生图', 'image-compose': '图片融合', 'masked-edit': '局部编辑',
  'text-to-video': '文生视频', 'image-to-video': '图生视频', 'reference-to-video': '参考生视频',
}

// A display alias is often exactly the upstream model name. Only collapse
// duplicate text, never merge candidates: refs distinguish separate routes.
function modelOption(candidate) {
  const parts = []
  for (const value of [candidate.label, candidate.modelName, candidate.provider]) {
    const part = value?.trim()
    if (part && !parts.some(text => text.toLowerCase() === part.toLowerCase())) parts.push(part)
  }
  const [label = candidate.ref, ...details] = parts
  return { value: candidate.ref, label, description: details.join(' · ') }
}

export function presentModelGroups(groups = []) {
  return groups.map(group => {
    const label = group.features.map(name => features[name] || name).join(' / ')
    const current = group.candidates.length === 1 ? group.candidates[0]
      : group.candidates.find(candidate => candidate.ref === group.selectedRef)
    const options = group.candidates.map(modelOption)
    const selected = options.find(option => option.value === current?.ref)
    return {
      key: group.key, label: groups.length > 1 ? `${label} · ${group.taskCount} 项` : label,
      selected, options,
    }
  })
}

// Plan-level supported specifications are actual editable controls. Prices
// are deliberately absent from this presentation; billing stays an internal
// receipt/eligibility concern and is never displayed in the confirmation UI.
export function presentPlanParameters(parameters) {
  if (!parameters || typeof parameters !== 'object') return []
  return [
    { key: 'ratio', label: '比例', state: parameters.ratio },
    { key: 'resolution', label: '分辨率', state: parameters.resolution },
  ].flatMap(({ key, label, state }) => {
    const values = Array.isArray(state?.options) ? state.options.filter(value => typeof value === 'string' && value) : []
    if (!values.length) return []
    return [{
      key, label, options: values.map(value => ({ value, label: value })),
      value: values.includes(state.value) ? state.value : '', mixed: state.mixed === true,
    }]
  })
}

export function taskFacts(item, showModel) {
  return [
    showModel && item.model,
    item.count > 1 && `${item.count} 个候选`,
    item.bindings?.length && `参考图 ${item.bindings.map(binding => binding.number).join('、')}`,
    item.dependsOn?.length && `依赖 ${item.dependsOn.join('、')}`,
  ].filter(Boolean).join(' · ')
}
