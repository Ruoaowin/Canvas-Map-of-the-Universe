// Industry agents are used from chat. Their execution nodes are internal context,
// not editable canvas objects or a second product UI.
const INTERNAL_AGENT_BUNDLES = new Set(['cn.walangx.tuke'])

export function isInternalAgentPlugin(value) {
  const plugin = value?.plugin ?? value?.definition ?? value
  return plugin?.publisherId === 'studio.tuke' &&
    INTERNAL_AGENT_BUNDLES.has(plugin?.bundleId)
}

export function visibleCanvasCard(card) {
  return !isInternalAgentPlugin(card)
}

export function visiblePluginLaunchers(entries) {
  return entries.filter(({ definition }) => !isInternalAgentPlugin(definition))
}
