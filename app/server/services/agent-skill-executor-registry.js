export const WALANGX_VIDEO_PP_SKILL = 'walangx-video-pp'

const EXECUTORS = Object.freeze({
  [WALANGX_VIDEO_PP_SKILL]: Object.freeze({
    id: 'video-analysis-v1',
    mediaKinds: Object.freeze(['video']),
    maxMedia: 1,
    maxDurationSeconds: 180,
  }),
})

export function getAgentSkillExecutorDescriptor(skillName) {
  return EXECUTORS[String(skillName || '').trim()] || null
}

export function hasAgentSkillExecutor(skillName) {
  return Boolean(getAgentSkillExecutorDescriptor(skillName))
}

export function publicAgentSkillExecution(skillName) {
  const descriptor = getAgentSkillExecutorDescriptor(skillName)
  if (!descriptor) return null
  return {
    execution: descriptor.id,
    mediaKinds: [...descriptor.mediaKinds],
    maxMedia: descriptor.maxMedia,
    maxDurationSeconds: descriptor.maxDurationSeconds,
  }
}
