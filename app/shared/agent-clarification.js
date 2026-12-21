export function matchesClarificationAction(snapshot, event) {
  return Boolean(snapshot && event && snapshot.taskId === event.taskId && snapshot.proposalId === event.proposalId
    && snapshot.actions?.some(({ id }) => id === event.action)
    && (event.action !== 'change-count' || (Number.isSafeInteger(event.value) && event.value > 0)))
}
