#!/usr/bin/env node
// Isolated normal-UI smoke for the built-in default agent. Uses a disposable profile and a local
// scripted model endpoint. Never reads or changes the installed workbench's credentials or projects.
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes, randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { startDesktopService } from '../service/index.mjs'
import { runFfmpeg } from '../service/media-agent/ffmpeg.mjs'
import { analyzeAttachment } from '../service/media-agent/analyzer.mjs'

const desktopRoot = resolve(fileURLToPath(new URL('../', import.meta.url)))
const workspace = resolve(desktopRoot, '../..')
const require = createRequire(join(workspace, 'app/server/package.json'))
const { _electron: electron } = require('playwright')
const FULL = '分析这个视频，给我一个同样节奏的原创分镜脚本，再写一段梗概向我汇报。'
const FOLLOW = '把刚才的分镜放到画布上'
const outDir = process.env.MEDIA_AGENT_UI_OUT ? resolve(process.env.MEDIA_AGENT_UI_OUT) : await mkdtemp(join(tmpdir(), 'walangx-media-agent-ui-out-'))
if (process.env.MEDIA_AGENT_UI_OUT) await rm(outDir, { recursive: true, force: true })
await mkdir(outDir, { recursive: true })
const temp = await mkdtemp(join(tmpdir(), 'walangx-media-agent-ui-'))
const dataDir = join(temp, 'profile')
await mkdir(dataDir, { recursive: true })
const report = { kind: 'media-agent-ui-smoke', startedAt: new Date().toISOString(), status: 'running', outDir, steps: {}, simulatedModel: true, note: '真实 Electron 渲染与本地桌面服务；模型为本地脚本化端点，不调用或计费真实模型。' }
let app, provider, seed, service, page
const modelRequests = []
const uiConsole = []
const uiResponses = []
const evidence = []

function authoring(analysis) {
  const target = analysis.rhythm.targetDurationS, q = target / 4
  const frames = analysis.evidence.map(e => e.id).filter(id => id.startsWith('ev_frame_'))
  const num = n => Number(n.toFixed(4))
  const titles = ['第一格', '第二格', '第三格', '第四格']
  return {
    run_id: analysis.runId,
    reference_review: {
      overview: '本轮送入视觉的是工作台内置 ffmpeg 抽取的合成测试图案图集（非真实演员或商业素材）；只描述可见的测试色块/几何图案随时间的运动。',
      observations: [{ id: 'obs_01', start_s: 0, end_s: num(target), description: '可见合成测试图案持续变化，具体人物、台词与音乐均不存在于该夹具。', narrative_function: '用稳定运动测试开场到收束的时间骨架', evidence_refs: [frames[0]] }],
      emotional_arc: [{ phase: '测试推进', start_s: 0, end_s: num(target), description: '夹具不用于判断真实情绪，仅验证四段结构。', evidence_refs: [frames.at(-1)] }],
    },
    rhythm_transfer: {
      preserved_axes: { density: '四等分动作密度骨架，用于验证校验器与画布落点', emotion: '测试信号，不冒充实拍情绪结论' },
      anchors: [
        { position: 'opening', ref_start_s: 0, ref_end_s: num(q), source_action: '测试图案起始', narrative_function: '开场建立', new_action: '第一格开场动作', new_segment_ids: [1], basis: '开场实测帧时间戳', evidence_refs: [frames[0]] },
        { position: 'middle', ref_start_s: num(q), ref_end_s: num(3 * q), source_action: '测试图案持续变化', narrative_function: '中段推进', new_action: '第二三格推进', new_segment_ids: [2, 3], basis: '中段运动密度', evidence_refs: [frames[1] || frames[0]] },
        { position: 'ending', ref_start_s: num(3 * q), ref_end_s: num(target), source_action: '测试图案末段', narrative_function: '收束落点', new_action: '第四格收束动作', new_segment_ids: [4], basis: '有效结尾时间戳', evidence_refs: [frames.at(-1)] },
      ],
    },
    storyboard: [0, 1, 2, 3].map(i => ({ id: i + 1, start_s: num(q * i), end_s: num(q * (i + 1)), source_action: `合成测试图案第${i + 1}段`, original_function: ['开场建立', '推进', '加压', '收束'][i], new_visual: `${titles[i]}：原创测试画面`, camera: ['缓慢推进', '横移', '跟拍', '拉远'][i], sound: '无音轨源素材：仅提出原创拟音建议，不声称来自原片', source_evidence_refs: [frames[Math.min(i, frames.length - 1)]] })),
    summary: '四格测试动作由开场建立、推进、加压到收束，覆盖当前实测有效时长；本摘要用于验证默认智能体在画布内的结构化交付与校验。',
    summary_structure: { protagonist: { text: '测试主角', segment_ids: [1] }, inciting_incident: { text: '测试起点', segment_ids: [2] }, climax: { text: '测试加压', segment_ids: [3] }, ending: { text: '测试收束', segment_ids: [4] } },
  }
}

try {
  const clip = join(temp, 'ui-smoke-clip.webm')
  await runFfmpeg(['-hide_banner', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30:duration=4.8', '-c:v', 'libvpx', '-b:v', '420k', '-deadline', 'realtime', '-cpu-used', '8', '-pix_fmt', 'yuv420p', clip], { timeout: 60_000 })
  const bytes = await readFile(clip)
  const pre = await analyzeAttachment({ bytes, filename: 'ui-smoke-clip.webm', dataDir: join(temp, 'pre'), request: FULL, samples: 12 })
  const good = authoring(pre), bad = structuredClone(good)
  bad.storyboard[1].start_s -= 0.2
  provider = createServer(async (req, res) => {
    if (req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data: [{ id: 'local-fixture-text-protocol' }] }))
      return
    }
    const chunks = []
    for await (const c of req) chunks.push(c)
    let body = {}
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch {}
    const idx = modelRequests.length
    modelRequests.push({ path: req.url, body })
    let content
    if (idx === 0) content = JSON.stringify({ walangx: 1, calls: [{ name: 'view_attached_video_frames', args: {} }] })
    else if (idx === 1 || idx === 2) {
      const system = String(body.messages?.[0]?.content || '')
      const runId = system.match(/run_id：([A-Za-z0-9_-]+)/)?.[1]
      content = JSON.stringify({ walangx: 1, calls: [{ name: 'submit_creative_timeline', args: { ...(idx === 1 ? bad : good), run_id: runId } }] })
    } else if (idx === 3) {
      const nodes = good.storyboard.map((seg, i) => ({
        id: `shot${seg.id}`, kind: 'info', title: `可编辑分镜卡 ${seg.id}`,
        goal: `沿用上一轮已校验分镜第${seg.id}段：${seg.original_function}`,
        action: `原段落功能：${seg.original_function}\n新画面：${seg.new_visual}\n运镜：${seg.camera}\n声音建议：${seg.sound}\n时间：${seg.start_s.toFixed(3)}–${seg.end_s.toFixed(3)}s`,
        output: `分镜文本节点 ${seg.id}`, dependsOn: i ? [`shot${seg.id - 1}`] : [],
      }))
      content = JSON.stringify({ walangx: 1, calls: [{ name: 'plan_canvas_workflow', args: { title: '刚才的分镜 · 可编辑文本节点', nodes } }] })
    } else content = JSON.stringify({ verdict: 'accept' })
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end('data: ' + JSON.stringify({ choices: [{ delta: { content }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n')
  })
  provider.listen(0, '127.0.0.1')
  await once(provider, 'listening')
  const baseUrl = `http://127.0.0.1:${provider.address().port}/v1`
  const token = randomBytes(24).toString('hex')
  seed = await startDesktopService({ dataDir, sessionToken: token, platform: { status: async () => ({ connected: false }) }, sealSecret: text => Buffer.from(text).toString('base64'), openSecret: text => Buffer.from(text, 'base64').toString() })
  const seedRequest = async (path, body, method = body === undefined ? 'GET' : 'POST') => {
    const r = await fetch(seed.origin + path, { method, headers: { 'x-walangx-desktop-session': token, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) })
    const data = await r.json()
    if (!r.ok) throw new Error(`${path}: ${JSON.stringify(data)}`)
    return data
  }
  await seedRequest('/api/desktop/connections/media-local', { protocol: 'openai', baseUrl, models: [{ id: 'media-agent-fixture', model: 'local-fixture-text-protocol', adapter: 'chat_completions', capabilities: ['agent', 'vision'] }] }, 'PUT')
  const candidate = { source: 'custom', modelId: 'media-agent-fixture' }
  await seedRequest('/api/desktop/routes/agent', { candidates: [candidate], default: candidate }, 'PUT')
  await seed.close(); seed = null
  report.steps.seed = { connection: 'media-local', route: 'agent', provider: baseUrl, storedKey: false }

  const env = { ...process.env, WALANGX_DESKTOP_DEV_DATA_DIR: dataDir, ELECTRON_ENABLE_LOGGING: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  app = await electron.launch({ executablePath: join(desktopRoot, 'node_modules/electron/dist/electron.exe'), args: [desktopRoot], env, timeout: 60_000 })
  page = await app.firstWindow({ timeout: 60_000 })
  page.on('console', message => { if (['error', 'warning'].includes(message.type())) uiConsole.push(`${message.type()}: ${message.text().slice(0, 600)}`) })
  page.on('pageerror', error => uiConsole.push(`pageerror: ${String(error?.stack || error).slice(0, 900)}`))
  page.on('response', async response => {
    try {
      if (/\/api\/(chat|desktop\/.*|canvas\/.*)$/.test(new URL(response.url()).pathname) && response.status() >= 400) uiResponses.push({ url: response.url(), status: response.status(), body: (await response.text()).slice(0, 1500) })
    } catch {}
  })
  await page.waitForTimeout(2500)
  report.steps.welcome = { title: await page.title(), url: page.url() }
  if ((await page.locator('body').innerText()).includes('同意并启用')) {
    const boxes = page.locator('input[type=checkbox]')
    if (await boxes.count()) await boxes.first().check({ force: true })
    await page.waitForTimeout(250)
    await page.getByRole('button', { name: /同意并启用/ }).click({ timeout: 15000 })
  }
  await page.waitForSelector('textarea.ch-input', { timeout: 30000 })
  await page.waitForFunction(() => !document.body.innerText.includes('正在载入项目与画布') && !document.body.innerText.includes('正在加载'), null, { timeout: 60000 })
  await page.waitForFunction(() => !document.body.innerText.includes('未配置模型'), null, { timeout: 30000 }).catch(() => {})
  await page.waitForTimeout(500)
  const homeText = await page.locator('body').innerText()
  report.steps.home = { title: await page.title(), url: page.url(), defaultAgentShown: homeText.includes('通用智能体'), agentModeShown: homeText.includes('Agent 模式'), modelConfigured: !homeText.includes('未配置模型') }
  if (!report.steps.home.defaultAgentShown || !report.steps.home.agentModeShown) throw new Error('未在正常入口看到默认通用智能体 / Agent 模式')
  await page.screenshot({ path: join(outDir, '01-canvas-default-agent.png') })
  // Enter the real infinite-canvas workspace from the dock, then open the built-in assistant panel.
  await page.locator('button[aria-label="画布"]').first().click()
  await page.waitForTimeout(2200)
  // Import a real local video as a normal canvas node, then select that node (no chat attachment).
  await page.evaluate(({ base64 }) => {
    const binary = atob(base64), bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    const transfer = new DataTransfer()
    transfer.items.add(new File([bytes], 'ui-smoke-clip.webm', { type: 'video/webm' }))
    const target = document.querySelector('#grid-result-zone')
    for (const type of ['dragenter', 'dragover', 'drop']) target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer, clientX: 1400, clientY: 800 }))
  }, { base64: bytes.toString('base64') })
  await page.locator('.canvas-card.is-video').first().waitFor({ state: 'visible', timeout: 30000 })
  await page.waitForTimeout(1600)
  await page.locator('.canvas-card.is-video').first().click({ position: { x: 110, y: 90 } })
  await page.waitForTimeout(500)
  const selectedVideoClass = await page.locator('.canvas-card.is-video').first().getAttribute('class')
  report.steps.selectedCanvasVideo = { cardCount: await page.locator('.canvas-card.is-video').count(), selected: String(selectedVideoClass).split(/\s+/).includes('selected'), chatAttachmentCount: 0 }
  if (!report.steps.selectedCanvasVideo.selected) throw new Error('画布视频节点未被选中')
  await page.screenshot({ path: join(outDir, '01a-selected-canvas-video.png') })
  await page.locator('.ws-dock-orb').first().click({ force: true })
  const composer = page.locator('[contenteditable="true"][aria-label="浪浪消息输入"]')
  await composer.waitFor({ state: 'visible', timeout: 20000 })
  const workspaceText = await page.locator('body').innerText()
  report.steps.workspace = { url: page.url(), hasCanvasDock: true, assistantOpened: await composer.isVisible(), defaultAgentGreetingShown: workspaceText.includes('你好，我是创意智能体'), noPluginRoleChosen: !workspaceText.includes('插件角色') }
  if (!report.steps.workspace.assistantOpened || !report.steps.workspace.defaultAgentGreetingShown) throw new Error('画布内置智能体面板未就绪')
  await page.screenshot({ path: join(outDir, '01b-infinite-canvas-agent-mode.png') })

  await composer.fill(FULL)
  await page.screenshot({ path: join(outDir, '02-selected-video-before-send.png') })
  await page.locator('button[aria-label="发送消息"]').click()
  await page.waitForFunction(() => document.body.innerText.includes('同节奏原创分镜') && document.body.innerText.includes('汇报梗概'), null, { timeout: 45_000 })
  await page.waitForTimeout(600)
  const bodyAfter = await page.locator('body').innerText()
  await page.screenshot({ path: join(outDir, '03-default-agent-analysis-result.png'), fullPage: false })
  report.steps.videoAnalysis = {
    uiShowsAnalysis: /素材与实测证据/.test(bodyAfter), uiShowsStoryboard: /同节奏原创分镜/.test(bodyAfter), uiShowsSummary: /汇报梗概/.test(bodyAfter),
    uiSaysNoAudioBpmEmpty: /BPM 为空/.test(bodyAfter), simulatedModelRequests: modelRequests.length,
    imageActuallySentToModel: modelRequests.some(r => JSON.stringify(r.body).includes('data:image/jpeg;base64,')),
    validationFeedbackReturned: modelRequests.some(r => JSON.stringify(r.body).includes('DESKTOP_MEDIA_VALIDATION_FAILED') || JSON.stringify(r.body).includes('重叠')),
  }
  const runsRoot = join(dataDir, 'media-agent', 'runs')
  const runNames = existsSync(runsRoot) ? await readdir(runsRoot) : []
  let saved = null
  for (const name of runNames) if (existsSync(join(runsRoot, name, 'timeline.json'))) saved = { name, timeline: JSON.parse(await readFile(join(runsRoot, name, 'timeline.json'), 'utf8')), report: await readFile(join(runsRoot, name, 'report.md'), 'utf8') }
  report.steps.videoAnalysis.persistedTimeline = Boolean(saved)
  report.steps.videoAnalysis.sourceWasSelectedCanvasVideo = saved?.timeline?.source?.filename === 'ui-smoke-clip.webm' && report.steps.selectedCanvasVideo.selected && report.steps.selectedCanvasVideo.chatAttachmentCount === 0
  report.steps.videoAnalysis.runId = saved?.name || null
  report.steps.videoAnalysis.storyboardSegments = saved?.timeline?.storyboard?.length || 0
  report.steps.videoAnalysis.validated = saved?.timeline?.validation?.filter(v => v.status === 'pass').length || 0
  report.steps.videoAnalysis.failedChecks = saved?.timeline?.validation?.filter(v => v.status === 'fail').length ?? null
  report.steps.videoAnalysis.renderedSync = saved?.timeline?.rendered_sync?.status || null
  if (!report.steps.videoAnalysis.persistedTimeline) throw new Error('UI 返回了报告但未找到持久化 timeline.json')
  if (report.steps.videoAnalysis.failedChecks !== 0) throw new Error('持久化 timeline 含失败校验')
  await writeFile(join(outDir, 'example-report.md'), saved.report, 'utf8')
  await writeFile(join(outDir, 'example-timeline.json'), JSON.stringify(saved.timeline, null, 2) + '\n', 'utf8')

  // Follow-up through the same default composer: existing plan_canvas_workflow path writes editable info nodes.
  await composer.fill(FOLLOW)
  const beforeFollow = modelRequests.length
  await page.locator('button[aria-label="发送消息"]').click()
  const editableTitles = () => page.evaluate(() => [...new Set([...document.querySelectorAll('input,textarea')].map(e => String(e.value || '')).filter(v => /^可编辑分镜卡 \d+$/.test(v)))])
  await page.waitForFunction(() => {
    const values = [...document.querySelectorAll('input,textarea')].map(e => String(e.value || ''))
    return [1, 2, 3, 4].every(n => values.includes(`可编辑分镜卡 ${n}`))
  }, null, { timeout: 90_000 })
  await page.waitForTimeout(1500)
  const afterFollowText = await page.locator('body').innerText()
  await page.screenshot({ path: join(outDir, '04-followup-storyboard-on-canvas.png'), fullPage: false })
  const titlesAfterWrite = await editableTitles()
  report.steps.canvasWrite = { requestCount: modelRequests.length - beforeFollow, editableTitlesVisible: titlesAfterWrite.length, titles: titlesAfterWrite, savedAndAuditedInUi: afterFollowText.includes('已保存并核对：4 个节点、3 条连线'), didNotSubmitGeneration: afterFollowText.includes('尚未提交生成') }
  if (titlesAfterWrite.length !== 4 || !report.steps.canvasWrite.savedAndAuditedInUi) throw new Error('画布未得到 4 个可编辑分镜节点或保存核对未完成')

  // Existing canvas command history must treat the whole workflow insertion as one undoable edit.
  await page.mouse.click(1200, 900)
  await page.keyboard.press('Control+z')
  await page.waitForTimeout(900)
  const titlesAfterUndo = await editableTitles()
  await page.screenshot({ path: join(outDir, '05-after-undo.png'), fullPage: false })
  await page.keyboard.press('Control+y')
  await page.waitForTimeout(900)
  await page.locator('button[aria-label="适应全部"]').click().catch(() => {})
  await page.waitForTimeout(800)
  const titlesAfterRedo = await editableTitles()
  await page.screenshot({ path: join(outDir, '06-after-redo.png'), fullPage: false })
  report.steps.undoRedo = { before: titlesAfterWrite.length, afterUndo: titlesAfterUndo.length, afterRedo: titlesAfterRedo.length, singleEditUndo: titlesAfterUndo.length === 0, redoRestored: titlesAfterRedo.length === 4 }
  if (titlesAfterUndo.length !== 0 || titlesAfterRedo.length !== 4) throw new Error(`撤销/重做结果不符：${titlesAfterUndo.length} → ${titlesAfterRedo.length}`)

  // Reload the real workbench renderer against the same persisted project; nodes must still be present.
  await page.waitForTimeout(1800)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(2800)
  if (!(await page.locator('.ws-dock-orb').isVisible().catch(() => false))) {
    await page.locator('button[aria-label="画布"]').first().click().catch(() => {})
    await page.waitForTimeout(1800)
  }
  if (!(await page.locator('[contenteditable="true"][aria-label="浪浪消息输入"]').isVisible().catch(() => false))) await page.locator('.ws-dock-orb').first().click({ force: true }).catch(() => {})
  await page.waitForTimeout(1200)
  await page.locator('button[aria-label="适应全部"]').click().catch(() => {})
  await page.waitForTimeout(900)
  const titlesAfterReload = await editableTitles()
  await page.screenshot({ path: join(outDir, '07-after-reload.png'), fullPage: false })
  report.steps.reopen = { editableTitlesVisible: titlesAfterReload.length, titles: titlesAfterReload, persisted: titlesAfterReload.length === 4 }
  if (titlesAfterReload.length !== 4) throw new Error(`重开后分镜节点数量不符：${titlesAfterReload.length}`)
  report.status = 'passed'
} catch (error) {
  report.status = 'failed'
  report.error = { message: String(error?.message || error), stack: String(error?.stack || '').slice(0, 1800) }
  try {
    if (page) {
      await page.screenshot({ path: join(outDir, '99-failure.png'), fullPage: false })
      report.error.uiTextTail = (await page.locator('body').innerText()).slice(-5000)
      report.error.chatDom = await page.evaluate(() => {
        const node = document.querySelector('.chat-msgs')
        return node ? { count: node.querySelectorAll('.cmsg').length, text: String(node.textContent || '').slice(-3500), html: node.innerHTML.slice(-1500) } : null
      })
    }
  } catch {}
  report.error.uiConsole = uiConsole.slice(-20)
  report.error.uiResponses = uiResponses.slice(-10)
  report.error.modelRequests = modelRequests.map((r, i) => ({ index: i, path: r.path, messageCount: r.body.messages?.length, lastMessage: String(r.body.messages?.at(-1)?.content || '').slice(0, 500) }))
  process.exitCode = 1
} finally {
  try { await app?.close() } catch {}
  try { await seed?.close() } catch {}
  try { provider?.closeAllConnections?.(); provider?.close() } catch {}
  report.finishedAt = new Date().toISOString()
  if (report.status !== 'passed' && process.env.MEDIA_AGENT_UI_KEEP_TEMP === '1') report.debugTemp = temp
  report.artifacts = { screenshots: existsSync(outDir) ? (await readdir(outDir)).filter(n => n.endsWith('.png')) : [] }
  await writeFile(join(outDir, 'ui-smoke-result.json'), JSON.stringify(report, null, 2) + '\n', 'utf8')
  if (report.status === 'passed' || process.env.MEDIA_AGENT_UI_KEEP_TEMP !== '1') await rm(temp, { recursive: true, force: true }).catch(() => {})
  process.stdout.write(JSON.stringify(report, null, 2) + '\n')
}
