// A missing chat binding means the history is not ready, not that it is safe
// to attach the outgoing message to whichever project is currently visible.
export function desktopChatGuard(project, activeProject, chatProject) {
  if (project !== activeProject || (chatProject && project !== chatProject)) return '项目已切换，请在原对话中重试。'
  if (!project || !chatProject) return '当前项目的对话尚未载入，请稍后重试。'
  return ''
}

// A project holds both canvas messages and independent home conversations.
// Use the saved message binding, never the currently selected home thread.
export function localPreviewScope(message, project, canvasSession) {
  const saved = message?.agentImageScope
  if (!project || (saved?.project && saved.project !== project)) return null
  const thread = saved?.thread ?? message?.studioCreationThreadId ?? (message?.studioCreationMode === 'agent' ? 'legacy' : '')
  const session = saved?.session || thread || canvasSession
  return session ? { project, session, thread } : null
}
