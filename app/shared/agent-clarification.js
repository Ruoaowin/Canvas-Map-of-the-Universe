export const isBareAgentContinue = text => /^(?:继续(?:生成)?)[。！!.]?$/.test(String(text || '').trim())
// An answer to a pending question, never a task-card action or an explicit quantity.
export const isAgentAffirmation = text => /^(?:确定|确认|好(?:的)?|可以|行|是的?|对的?|没错|没问题|同意|就这样|(?:就)?按(?:你说的|这个方案|上面的方案)(?:来|做)|ok|yes)[。!.]*$/iu.test(String(text || '').normalize('NFKC').trim())
export const isUnboundPartialChoice = text => /^先做已确认\s*[1-9]\d*\s*件[。！!.]?$/.test(String(text || '').trim())

export function requestedProductCount(text) {
  // Only explicit product-quantity wording. Output counts (张/个), styles and image counts aren't inventory.
  const match = /(?:目标(?:商品(?:件)?数(?:量)?)?|(?:需要|处理|合计|共需)(?:处理)?)(?:为|是)?\s*[：:]?\s*([1-9]\d*)\s*件|^\s*(?:改为|改成|改到)?\s*([1-9]\d*)\s*件[。！!]?\s*$/.exec(String(text || ''))
  const count = Number(match?.[1] || match?.[2])
  return Number.isSafeInteger(count) ? count : null
}

export function matchesClarificationAction(snapshot, event) {
  return Boolean(snapshot && event && snapshot.taskId === event.taskId && snapshot.proposalId === event.proposalId
    && snapshot.actions?.some(({ id }) => id === event.action)
    && (event.action !== 'change-count' || (Number.isSafeInteger(event.value) && event.value > 0)))
}
