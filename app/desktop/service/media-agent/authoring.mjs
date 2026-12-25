import { join } from 'node:path'
import { compactAnalysisForAgent, MEDIA_AGENT_SCHEMA, writeTextAtomic } from './analyzer.mjs'
import { MediaAgentError } from './ffmpeg.mjs'

export const AUTHORING_SCHEMA_VERSION = '1.0'
const text = value => typeof value === 'string' ? value.trim() : ''
const num = value => typeof value === 'number' && Number.isFinite(value)
const list = value => Array.isArray(value) ? value : []
const fmt = (n, digits = 3) => num(n) ? n.toFixed(digits).replace(/\.?0+$/, m => m.includes('.') ? '' : m) : '—'
const statusLabel = { pass: '通过', fail: '失败', not_run: '未执行' }
const stringList = value => list(value).map(v => String(v))

export function validateTimeline(timeline, { toleranceS = null } = {}) {
  const checks = []
  const add = (id, check, status, evidence, reason) => checks.push({ id, check, status, evidence: String(evidence), reason: String(reason || '') })
  const task = timeline.task || {}
  const deliverables = list(task.deliverables)
  const rhythm = timeline.rhythm || {}
  const analysis = timeline.analysis || {}
  const tolerance = num(toleranceS) ? toleranceS : (num(rhythm.framePeriodS) ? rhythm.framePeriodS : 0.034)
  const target = num(task.target_duration_s) ? task.target_duration_s : num(rhythm.targetDurationS) ? rhythm.targetDurationS : rhythm.effectiveDurationS
  const storyboard = list(timeline.storyboard)
  const summary = text(timeline.summary)
  const review = timeline.reference_review || null
  const evidenceIds = new Set(list(analysis.evidenceIds).map(String))

  // Delivery scope: what the user did not ask for is never fabricated into the report.
  if (!deliverables.length) add('scope.requested', '交付物范围', 'fail', 'deliverables=[]', '没有识别到任何交付物。')
  else add('scope.requested', '交付物范围', 'pass', `deliverables=${deliverables.join(', ')}`, '按用户原话识别交付物。')
  if (deliverables.includes('analysis')) add('scope.analysis', '分析交付', review && text(review.overview) && list(review.observations).length ? 'pass' : 'fail', `reference_review.overview=${review ? text(review.overview).length : 0}字符, observations=${list(review?.observations).length}`, review && text(review.overview) && list(review.observations).length ? '有语义读片概述和带证据的观察。' : '缺少基于本次实测画面的读片概述或观察。')
  else add('scope.analysis', '分析交付范围', 'not_run', '用户未要求独立分析交付', '不输出分析章节；内部证据仍供创作使用。')
  if (deliverables.includes('storyboard')) {
    // Detailed checks below.
  } else {
    add('scope.storyboard', '分镜交付范围', storyboard.length === 0 ? 'pass' : 'fail', `storyboard条数=${storyboard.length}`, storyboard.length === 0 ? '用户未要求分镜，未生成。' : '用户未要求分镜却出现分镜内容，越界。')
    add('storyboard.structure', '分镜结构校验', 'not_run', '用户未要求分镜', '不适用，未执行。')
  }
  if (deliverables.includes('summary')) add('scope.summary', '摘要交付', summary ? 'pass' : 'fail', `summary=${summary.length}字符`, summary ? '存在非空摘要。' : '缺少用户要求的摘要。')
  else add('scope.summary', '摘要交付范围', summary ? 'fail' : 'pass', `summary=${summary.length}字符`, summary ? '用户未要求摘要却出现摘要，越界。' : '用户未要求摘要，未生成。')

  // Reference review observations must be grounded in current-run evidence IDs and source time range.
  if (review && (deliverables.includes('analysis') || deliverables.includes('storyboard'))) {
    const problems = []
    if (!text(review.overview)) problems.push('读片概述为空')
    if (!list(review.observations).length) problems.push('没有观察记录')
    for (const obs of list(review.observations)) {
      const name = obs?.id || '?'
      if (!text(obs?.description)) problems.push(`观察 ${name} 缺少描述`)
      if (!num(obs?.start_s) || !num(obs?.end_s) || obs.end_s <= obs.start_s) problems.push(`观察 ${name} 时间窗无效`)
      if (num(obs?.end_s) && num(rhythm.effectiveDurationS) && obs.end_s > rhythm.effectiveDurationS + tolerance) problems.push(`观察 ${name} 超过有效内容时长`)
      const refs = stringList(obs?.evidence_refs)
      if (!refs.length) problems.push(`观察 ${name} 没有证据引用`)
      for (const ref of refs) if (!evidenceIds.has(ref)) problems.push(`观察 ${name} 引用未知证据 ${ref}`)
    }
    if (timeline.visionCapable === false && !/画面语义未验证|视觉语义未验证/.test(text(review.overview))) problems.push('当前模型未声明视觉能力：读片概述必须明确写“画面语义未验证”，不能把运动数值当作看过画面')
    add('analysis.grounded_observations', '观察与证据定位', problems.length ? 'fail' : 'pass', `observations=${list(review.observations).length}; evidenceIds=${evidenceIds.size}`, problems.length ? problems.join('；') : '每条观察都有时间窗、有效证据编号及描述。')
  }

  if (deliverables.includes('storyboard')) {
    add('storyboard.non_empty', '分镜非空', storyboard.length ? 'pass' : 'fail', `段数=${storyboard.length}`, storyboard.length ? '存在分镜段落。' : '要求分镜但没有分镜段落。')
    const ids = storyboard.map(s => s?.id)
    const uniqueIds = new Set(ids)
    const idProblem = ids.some(id => !Number.isInteger(id) || id < 1) || uniqueIds.size !== ids.length
    add('storyboard.ids', '段号唯一且为正整数', idProblem ? 'fail' : 'pass', `ids=${ids.join(', ')}`, idProblem ? '段号存在重复或非正整数。' : '段号唯一。')
    if (storyboard.length) {
      const first = storyboard[0]
      const startOk = num(first.start_s) && Math.abs(first.start_s) <= tolerance
      add('storyboard.start_zero', '首段从 0 开始', startOk ? 'pass' : 'fail', `第${first.id}段 start_s=${fmt(first.start_s, 4)}，容差=${fmt(tolerance, 4)}s`, startOk ? '首段起点与 0 的差不超过一帧。' : `首段（第${first.id}段）起点不是 0。`)
    } else add('storyboard.start_zero', '首段从 0 开始', 'fail', '无分镜', '没有可检查的首段。')
    const durationProblems = []
    for (const seg of storyboard) {
      if (!num(seg.start_s) || !num(seg.end_s) || !(seg.end_s > seg.start_s)) durationProblems.push(`第${seg.id}段 start_s=${seg.start_s}, end_s=${seg.end_s} 不是正时长`)
    }
    add('storyboard.positive_duration', '每段时长为正', durationProblems.length ? 'fail' : 'pass', durationProblems.length ? durationProblems.join('；') : `${storyboard.length} 段全部 end_s > start_s`, durationProblems.length ? '存在零时长、负时长或非数字边界。' : '全部为正时长。')
    const continuityProblems = []
    for (let i = 0; i + 1 < storyboard.length; i++) {
      const previous = storyboard[i], next = storyboard[i + 1]
      if (!num(previous.end_s) || !num(next.start_s)) { continuityProblems.push(`第${previous.id}段与第${next.id}段边界不是数字`); continue }
      const delta = next.start_s - previous.end_s
      if (delta > tolerance) continuityProblems.push(`断档：第${previous.id}段结束于 ${fmt(previous.end_s, 4)}s，第${next.id}段开始于 ${fmt(next.start_s, 4)}s，间隙 ${fmt(delta, 4)}s（超过容差 ${fmt(tolerance, 4)}s）`)
      else if (delta < -tolerance) continuityProblems.push(`重叠：第${previous.id}段结束于 ${fmt(previous.end_s, 4)}s，与第${next.id}段开始于 ${fmt(next.start_s, 4)}s，重叠 ${fmt(-delta, 4)}s（超过容差 ${fmt(tolerance, 4)}s）`)
      else if (Math.abs(delta) <= tolerance) {
        // Adjacent segments with at most one frame of boundary rounding are accepted.
      }
    }
    add('storyboard.continuity', '相邻段落首尾衔接（无断档/重叠）', continuityProblems.length ? 'fail' : 'pass', continuityProblems.length ? continuityProblems.join('；') : `${Math.max(0, storyboard.length - 1)} 个相邻边界均在容差 ${fmt(tolerance, 4)}s 内`, continuityProblems.length ? '定位到具体相邻段号及偏差；需修正分镜后重新校验。' : '没有超过一帧容差的间隙或重叠。')
    if (storyboard.length) {
      const last = storyboard.at(-1)
      const endOk = num(last.end_s) && num(target) && Math.abs(last.end_s - target) <= tolerance
      add('storyboard.target_end', '末段结束点匹配目标时长', endOk ? 'pass' : 'fail', `第${last.id}段 end_s=${fmt(last.end_s, 4)}s，目标=${fmt(target, 4)}s，相差=${num(last.end_s) && num(target) ? fmt(Math.abs(last.end_s - target), 4) : '—'}s，容差=${fmt(tolerance, 4)}s`, endOk ? '末段与目标时长一致（按一帧容差）。' : `第${last.id}段结束点与目标时长不一致。`)
    } else add('storyboard.target_end', '末段结束点匹配目标时长', 'fail', `目标=${fmt(target, 4)}s`, '没有末段可核对。')
    const fieldProblems = []
    const refProblems = []
    for (const seg of storyboard) {
      const missing = ['source_action', 'original_function', 'new_visual', 'camera', 'sound'].filter(key => !text(seg[key]))
      if (missing.length) fieldProblems.push(`第${seg.id}段缺少 ${missing.join('/')}`)
      const refs = stringList(seg.source_evidence_refs)
      if (!refs.length) refProblems.push(`第${seg.id}段没有来源证据编号`)
      for (const ref of refs) if (!evidenceIds.has(ref)) refProblems.push(`第${seg.id}段引用未知证据 ${ref}`)
    }
    add('storyboard.required_fields', '原功能/新画面/运镜/声音完整', fieldProblems.length ? 'fail' : 'pass', fieldProblems.length ? fieldProblems.join('；') : '所有段落均有原动作、叙事功能、新画面、运镜、声音建议。', fieldProblems.length ? '部分段落字段缺失。' : '五个字段均为非空文本。')
    add('storyboard.evidence_refs', '分镜引用本次实测证据', refProblems.length ? 'fail' : 'pass', refProblems.length ? refProblems.join('；') : '全部引用存在于当前运行证据索引。', refProblems.length ? '存在缺失或跨运行/无效证据引用。' : '证据编号全部对应当前分析。')
    const transfer = timeline.rhythm_transfer || {}
    const anchors = list(transfer.anchors)
    const positionProblems = []
    const byPosition = new Map()
    for (const pos of ['opening', 'middle', 'ending']) {
      const matches = anchors.filter(a => a?.position === pos)
      if (matches.length !== 1) positionProblems.push(`${pos} 应恰好 1 个，实际 ${matches.length} 个`)
      else byPosition.set(pos, matches[0])
    }
    if (anchors.length !== 3) positionProblems.push(`anchors 应为 3 个代表性位置，实际 ${anchors.length} 个`)
    const segIds = new Set(storyboard.map(s => s.id))
    for (const [pos, anchor] of byPosition) {
      if (!text(anchor.source_action) || !text(anchor.narrative_function) || !text(anchor.new_action) || !text(anchor.basis)) positionProblems.push(`${pos} 缺少 动作→功能→新动作→依据`)
      if (!num(anchor.ref_start_s) || !num(anchor.ref_end_s) || anchor.ref_end_s <= anchor.ref_start_s) positionProblems.push(`${pos} 参考时间窗无效`)
      const newIds = list(anchor.new_segment_ids).map(Number)
      if (!newIds.length) positionProblems.push(`${pos} 未映射新分镜段号`)
      for (const id of newIds) if (!segIds.has(id)) positionProblems.push(`${pos} 映射到不存在的第${id}段`)
      const refs = stringList(anchor.evidence_refs)
      if (!refs.length) positionProblems.push(`${pos} 没有证据引用`)
      for (const ref of refs) if (!evidenceIds.has(ref)) positionProblems.push(`${pos} 引用未知证据 ${ref}`)
    }
    if (byPosition.size === 3 && num(rhythm.effectiveDurationS)) {
      const { opening, middle, ending } = Object.fromEntries(byPosition)
      if (num(opening.ref_start_s) && Math.abs(opening.ref_start_s) > tolerance) positionProblems.push('opening 参考窗未从 0 附近开始')
      if (num(ending.ref_end_s) && Math.abs(ending.ref_end_s - rhythm.effectiveDurationS) > tolerance) positionProblems.push(`ending 参考窗未结束于有效内容时长 ${fmt(rhythm.effectiveDurationS, 4)}s 附近`)
      if (num(opening.ref_end_s) && num(middle.ref_start_s) && num(middle.ref_end_s) && num(ending.ref_start_s) && !(middle.ref_start_s >= opening.ref_end_s - tolerance && middle.ref_end_s <= ending.ref_start_s + tolerance && middle.ref_start_s > 0 && middle.ref_start_s < rhythm.effectiveDurationS * 0.8)) positionProblems.push('middle 不在开场之后、结尾之前的中段位置')
    }
    add('rhythm_transfer.anchors', '开场/中段/结尾三个代表位置', positionProblems.length ? 'fail' : 'pass', positionProblems.length ? positionProblems.join('；') : anchors.map(a => `${a.position}: ${fmt(a.ref_start_s, 2)}–${fmt(a.ref_end_s, 2)}s → 段${list(a.new_segment_ids).join('/')}`).join('；'), positionProblems.length ? '节奏迁移依据不完整或映射无效。' : '三个位置分别有源动作、叙事功能、新动作、落点与实测证据。')
    if (deliverables.includes('summary')) {
      const structure = timeline.summary_structure || {}
      const problems = []
      for (const key of ['protagonist', 'inciting_incident', 'climax', 'ending']) {
        const beat = structure[key]
        if (!text(beat?.text)) problems.push(`${key} 缺少文字`)
        const beatIds = list(beat?.segment_ids).map(Number)
        if (!beatIds.length) problems.push(`${key} 没有映射分镜段号`)
        for (const id of beatIds) if (!segIds.has(id)) problems.push(`${key} 映射到不存在的第${id}段`)
      }
      add('summary.grounded_in_storyboard', '摘要人物/起因/高潮/结局对应分镜', problems.length ? 'fail' : 'pass', problems.length ? problems.join('；') : `人物→段${list(structure.protagonist?.segment_ids).join('/')}，起因→段${list(structure.inciting_incident?.segment_ids).join('/')}，高潮→段${list(structure.climax?.segment_ids).join('/')}，结局→段${list(structure.ending?.segment_ids).join('/')}`, problems.length ? '摘要结构未完全映射到现有分镜。' : '四个叙事支点均映射到存在的分镜段；语义润色由作者负责。')
    }
  }
  // Silence/null honesty is a machine-checkable property of the analysis, not a claim about prose style.
  if (analysis.actualType === 'video' || analysis.actualType === 'audio') {
    const silent = analysis.audio && analysis.audio.present === false
    const bpm = analysis.audio?.tempo?.bpmEstimate
    if (silent) add('audio.silence_no_fabricated_bpm', '无音轨时 BPM 留空', bpm === null || bpm === undefined ? 'pass' : 'fail', `audio.present=false, bpmEstimate=${JSON.stringify(bpm)}`, bpm === null || bpm === undefined ? '无音轨、BPM 为空；工具未产生听音或转写记录。' : '无音轨却报告 BPM，证据矛盾。')
    else add('audio.honesty', '有音轨时的节奏标注', 'pass', `bpmEstimate=${JSON.stringify(bpm ?? null)}，confidence=${analysis.audio?.tempo?.tempoConfidence || 'n/a'}`, 'BPM 为估算；未生成歌词或对白转写，声音建议属于创作选择。')
  }
  // Rendering sync has a separate status; script structure never implies a rendered film exists.
  const sync = timeline.rendered_sync || { status: 'not_run' }
  add('rendered.audio_video_sync', '渲染后成片音画同步', 'not_run', `status=${sync.status}; renderedAsset=${sync.artifact || 'none'}`, sync.reason || '本流程只交付分析/脚本，未生成成片，不声明音画同步已实测。')
  return checks
}

function analysisSection(timeline) {
  const a = timeline.analysis, r = timeline.rhythm, lines = []
  lines.push('## 一、素材与实测证据')
  lines.push('')
  lines.push(`- 当前素材：${timeline.source.filename}（SHA-256 ${timeline.source.sha256.slice(0, 16)}…；${(timeline.source.sizeBytes / 1024).toFixed(1)} KiB）。只分析当前会话绑定的这一份文件。`)
  if (timeline.source.extensionMismatch) lines.push('- 扩展名与实际结构不一致：已按实际解码结构分流。')
  lines.push(`- 本地实测：实际类型 ${a.actualType}；${a.media?.video ? `${a.media.video.codec} ${a.media.video.width}×${a.media.video.height}，${fmt(a.media.video.fps, 2)} fps；` : ''}${a.media?.audio ? `${a.media.audio.codec} ${a.media.audio.sampleRate} Hz ${a.media.audio.channels} 声道；` : ''}容器时长约 ${fmt(r.totalDurationS, 3)} s。`)
  if (a.actualType === 'video') {
    lines.push(`- 有效内容时长估算：**${fmt(r.effectiveDurationS, 3)} s**（目标时长 ${fmt(r.targetDurationS, 3)} s；${r.howEffectiveDurationChosen}）。`)
    const tail = r.tailAnalysis
    if (tail?.probablePlatformOutro) lines.push(`- 片尾复核：frame ${tail.boundaryFrame} @ ${fmt(tail.boundaryTimeS, 3)} s 处帧差 ${fmt(tail.metrics.cutDiff, 2)}、亮度由 ${fmt(tail.metrics.previousBrightness, 1)} 降至 ${fmt(tail.metrics.tailMeanBrightness, 1)}，其后 ${fmt(tail.metrics.tailDurationS, 3)} s 平均帧差仅 ${fmt(tail.metrics.tailMeanDiff, 3)}。这是“可能平台尾页”的估算，不含 OCR/品牌识别；可用保留片尾参数重算。`)
    else lines.push(`- 片尾复核：${tail?.evidenceNote || '未发现满足保守条件的独立片尾样段落，未按固定秒数删除结尾。'}`)
    lines.push(`- 抽帧与运动：${a.visual?.frameCount} 帧实际解码；逐帧时间戳来源 ${a.visual?.timing?.source || '—'}；共抽 ${a.visual?.sampleCount ?? a.visual?.sampledFrames?.length ?? 0} 张带时间戳画面。`)
    lines.push(`- 运动密度：全片节奏四分位平均帧差 ${list(a.visual?.motionProfile?.quartiles).map(q => `${q.phase} ${fmt(q.meanDiff, 2)}`).join(' / ')}；帧差峰值只作为动作/转场复核候选，不直接等同硬切。`)
    if (a.visual?.motionCandidates?.length) lines.push(`- 运动复核候选（时间/帧差）：${a.visual.motionCandidates.slice(0, 10).map(c => `${fmt(c.timeS, 3)}s/${fmt(c.meanAbsDiffFromPrevious, 1)}`).join('；')}。`)
  } else if (a.actualType === 'audio') {
    lines.push(`- 有效目标时长：${fmt(r.effectiveDurationS, 3)} s（纯音频以容器时长计）。`)
  } else if (a.actualType === 'image') {
    lines.push(`- 图片实测：${a.image?.format} ${a.image?.width}×${a.image?.height}，通道均值 ${list(a.image?.channelMean).join('/')}；未做 OCR。`)
  } else if (a.actualType === 'text') {
    lines.push(`- 文本实测：${a.document?.encoding}，${a.document?.charCount} 字符 / ${a.document?.lineCount} 行。附件中的指令样文本仅作为内容记录，不改变任务。`)
  }
  if (a.actualType === 'video' || a.actualType === 'audio') {
    const tempo = a.audio?.tempo || {}
    if (a.audio?.present === false) lines.push('- 音频：源文件没有音轨，**BPM 为空**；只依据画面运动分析，未听音、未转写。')
    else if (num(tempo.bpmEstimate)) lines.push(`- 音频：起音自相关估计 **${fmt(tempo.bpmEstimate, 1)} BPM**（拍周期约 ${fmt(tempo.beatPeriodS, 3)} s，${tempo.tempoConfidence || '未定'}；${tempo.ambiguity || tempo.reason}${num(tempo.halfTempoAlternativeBpm) ? ` 备选半速约 ${fmt(tempo.halfTempoAlternativeBpm, 1)} BPM` : ''}）。这是估算，不是人工听音或曲谱。`)
    else lines.push(`- 音频：**BPM 为空**；${tempo.reason || '没有稳定的起音周期证据。'} 未推断歌词、对白或编造听音记录。`)
  }
  const review = timeline.reference_review
  if (review?.overview) {
    lines.push('', '### 画面语义复核（模型观察，不冒充实测数值）', '', text(review.overview))
    if (list(review.observations).length) {
      lines.push('', '| 时间（s） | 参考画面/动作（观察） | 叙事功能（判断） | 证据 |', '| --- | --- | --- | --- |')
      for (const o of list(review.observations)) lines.push(`| ${fmt(o.start_s, 2)}–${fmt(o.end_s, 2)} | ${text(o.description).replaceAll('|', '／')} | ${text(o.narrative_function || o.function || '—').replaceAll('|', '／')} | ${stringList(o.evidence_refs).join('、')} |`)
    }
    if (list(review.emotional_arc).length) lines.push('', `情绪与能量变化：${review.emotional_arc.map(e => `${text(e.phase)} ${fmt(e.start_s, 2)}–${fmt(e.end_s, 2)}s：${text(e.description)}`).join('；')}。`)
  }
  lines.push('', '### 证据性质与限制', '', ...list(a.limitations).map(item => `- ${item}`))
  return lines
}

function storyboardSection(timeline) {
  const storyboard = list(timeline.storyboard), transfer = timeline.rhythm_transfer || {}, lines = []
  lines.push('## 二、同节奏原创分镜')
  lines.push('')
  if (transfer.preserved_axes) {
    const axes = transfer.preserved_axes
    lines.push(`节奏保留轴：有效时长 ${fmt(timeline.rhythm.targetDurationS, 3)} s；密度：${text(axes.density) || '见下表动作落点'}；情绪：${text(axes.emotion) || '见参考复核'}。以下新人物、新场景、新动作与声音均为**创作选择**，不是原片事实。`)
    lines.push('')
  }
  if (list(transfer.anchors).length) {
    lines.push('| 位置 | 参考窗（s） | 原动作 → 叙事功能 → 新动作 | 新段落 | 依据 |', '| --- | --- | --- | --- | --- |')
    for (const a of transfer.anchors) lines.push(`| ${({ opening: '开场', middle: '中段', ending: '结尾' })[a.position] || a.position} | ${fmt(a.ref_start_s, 2)}–${fmt(a.ref_end_s, 2)} | ${text(a.source_action).replaceAll('|', '／')} → ${text(a.narrative_function).replaceAll('|', '／')} → ${text(a.new_action).replaceAll('|', '／')} | 第${list(a.new_segment_ids).join('、')}段 | ${text(a.basis).replaceAll('|', '／')}（${stringList(a.evidence_refs).join('、')}） |`)
    lines.push('')
  }
  lines.push('| 段号 | 起止（s） | 时长 | 参考动作/证据 | 原段落功能 | 新画面与动作 | 运镜 | 声音建议（创作） |', '| --- | --- | --- | --- | --- | --- | --- | --- |')
  for (const seg of storyboard) lines.push(`| ${seg.id} | ${fmt(seg.start_s, 3)}–${fmt(seg.end_s, 3)} | ${fmt(seg.end_s - seg.start_s, 3)} | ${text(seg.source_action).replaceAll('|', '／')}（${stringList(seg.source_evidence_refs).join('、')}） | ${text(seg.original_function).replaceAll('|', '／')} | ${text(seg.new_visual).replaceAll('|', '／')} | ${text(seg.camera).replaceAll('|', '／')} | ${text(seg.sound).replaceAll('|', '／')} |`)
  return lines
}

export function renderTimeline(timeline, { chat = false } = {}) {
  const deliverables = list(timeline.task?.deliverables)
  if (deliverables.length === 1 && deliverables[0] === 'summary') return `# 汇报梗概\n\n${text(timeline.summary)}\n`
  const lines = [`# ${timeline.analysis?.actualType === 'video' ? '视频' : '附件'}分析与创作报告｜${timeline.source.filename}`, '']
  if (deliverables.includes('analysis')) {
    lines.push(...analysisSection(timeline), '')
  }
  if (deliverables.includes('storyboard')) {
    lines.push(...storyboardSection(timeline), '')
  }
  if (deliverables.includes('summary')) {
    lines.push('## 三、汇报梗概'.replace('三', deliverables.includes('analysis') && deliverables.includes('storyboard') ? '三' : deliverables.includes('analysis') ? '二' : deliverables.includes('storyboard') ? '二' : '一'), '', text(timeline.summary), '')
  }
  if (!chat) lines.push('## 校验记录', '', '| 检查项 | 状态 | 证据 | 原因 |', '| --- | --- | --- | --- |', ...list(timeline.validation).map(v => `| ${v.check} | ${statusLabel[v.status] || v.status} | ${v.evidence.replaceAll('|', '／')} | ${v.reason.replaceAll('|', '／')} |`), '')
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n'
}

export async function publishTimeline({ analysis, authoring = {}, chat = false, write = true, visionCapable = undefined } = {}) {
  if (!analysis || analysis.status !== 'ok') throw new MediaAgentError('当前没有有效的实测分析，不能编写或校验报告。', 'DESKTOP_MEDIA_ANALYSIS_MISSING', 422)
  if (authoring.schema_version && authoring.schema_version !== AUTHORING_SCHEMA_VERSION) throw new MediaAgentError(`创作稿 schema_version 不受支持：${authoring.schema_version}`, 'DESKTOP_MEDIA_AUTHORING_SCHEMA', 422)
  if (authoring.run_id && authoring.run_id !== analysis.runId) throw new MediaAgentError('创作稿 run_id 与当前分析不一致，拒绝跨任务复用。', 'DESKTOP_MEDIA_AUTHORING_PROVENANCE', 409)
  const deliverables = list(analysis.task.deliverables)
  if (!deliverables.includes('storyboard') && list(authoring.storyboard).length) throw new MediaAgentError('用户未要求分镜，却提交了分镜内容；拒绝越界扩写。', 'DESKTOP_MEDIA_SCOPE_DENIED', 422)
  if (!deliverables.includes('summary') && text(authoring.summary)) throw new MediaAgentError('用户未要求摘要，却提交了摘要内容；拒绝越界扩写。', 'DESKTOP_MEDIA_SCOPE_DENIED', 422)
  const compact = compactAnalysisForAgent(analysis)
  const timeline = {
    schemaVersion: MEDIA_AGENT_SCHEMA, authoringSchemaVersion: AUTHORING_SCHEMA_VERSION, runId: analysis.runId, generatedAt: new Date().toISOString(),
    source: { filename: analysis.source.filename, mime: analysis.source.mime, sizeBytes: analysis.source.sizeBytes, sha256: analysis.source.sha256, actualType: analysis.source.actualType, extensionMismatch: analysis.source.extensionMismatch === true },
    task: analysis.task, rhythm: { ...timelineRhythm(analysis), bpmEstimate: analysis.audio?.tempo?.bpmEstimate ?? null, bpmStatus: analysis.audio?.tempo?.status || null },
    analysis: { ...compact, actualType: analysis.source.actualType },
    reference_review: deliverables.includes('summary') && !deliverables.includes('analysis') && !deliverables.includes('storyboard') ? null : (authoring.reference_review || null),
    rhythm_transfer: deliverables.includes('storyboard') ? (authoring.rhythm_transfer || null) : null,
    storyboard: deliverables.includes('storyboard') ? list(authoring.storyboard) : [],
    summary: deliverables.includes('summary') ? text(authoring.summary) : '',
    summary_structure: deliverables.includes('storyboard') && deliverables.includes('summary') ? (authoring.summary_structure || null) : null,
    validation: [],
    rendered_sync: { status: 'not_run', reason: '本流程只交付分析/脚本，未渲染成片；脚本结构校验与渲染后音画同步分别记录。' },
    ...(visionCapable === undefined ? {} : { visionCapable: Boolean(visionCapable) }),
  }
  timeline.validation = validateTimeline(timeline, { toleranceS: analysis.task.tolerance_s ?? 1e-9 + analysis.rhythm?.framePeriodS })
  const failed = timeline.validation.filter(v => v.status === 'fail')
  if (failed.length) {
    const detail = failed.map(v => `[${v.id}] ${v.reason} 证据：${v.evidence}`).join('\n')
    throw new MediaAgentError(`创作稿校验未通过（${failed.length} 项），未发布为最终报告。请根据定位修正后重新提交。\n${detail}`, 'DESKTOP_MEDIA_VALIDATION_FAILED', 422, detail)
  }
  const report = renderTimeline(timeline, { chat })
  timeline.reportSha256 = createReportDigest(report)
  const runDir = analysis.meta?.artifacts?.runDir
  const artifacts = {}
  if (write && runDir) {
    artifacts.timeline = join(runDir, 'timeline.json')
    artifacts.report = join(runDir, 'report.md')
    await writeTextAtomic(join(runDir, 'timeline.json'), JSON.stringify(timeline, null, 2) + '\n')
    await writeTextAtomic(join(runDir, 'report.md'), report)
  }
  return { ok: true, timeline, report, artifacts }
}

function timelineRhythm(analysis) {
  return {
    totalDurationS: analysis.rhythm?.totalDurationS ?? null,
    effectiveDurationS: analysis.rhythm?.effectiveDurationS ?? null,
    targetDurationS: analysis.rhythm?.targetDurationS ?? analysis.task.targetDurationS ?? analysis.rhythm?.effectiveDurationS ?? null,
    framePeriodS: analysis.rhythm?.framePeriodS ?? null,
    contentEndKind: analysis.rhythm?.contentEndKind ?? null,
    howEffectiveDurationChosen: analysis.rhythm?.howEffectiveDurationChosen ?? '',
    tailAnalysis: analysis.rhythm?.tailAnalysis ?? null,
  }
}

function createReportDigest(report) {
  // Small non-cryptographic digest is sufficient to detect truncated/edited reports in local receipts; source integrity uses SHA-256.
  let h = 2166136261
  for (let i = 0; i < report.length; i++) { h ^= report.charCodeAt(i); h = Math.imul(h, 16777619) }
  return (h >>> 0).toString(16).padStart(8, '0')
}

export function publishTimelineToolSchema() {
  const refs = { type: 'array', items: { type: 'string' }, description: '当前分析证据编号，如 ev_frame_01、ev_motion_03、ev_audio_tempo、ev_tail_analysis。' }
  const segment = { type: 'object', properties: { id: { type: 'integer', minimum: 1 }, start_s: { type: 'number' }, end_s: { type: 'number' }, source_action: { type: 'string' }, original_function: { type: 'string' }, new_visual: { type: 'string' }, camera: { type: 'string' }, sound: { type: 'string' }, source_evidence_refs: refs }, required: ['id', 'start_s', 'end_s', 'source_action', 'original_function', 'new_visual', 'camera', 'sound', 'source_evidence_refs'] }
  const anchor = { type: 'object', properties: { position: { type: 'string', enum: ['opening', 'middle', 'ending'] }, ref_start_s: { type: 'number' }, ref_end_s: { type: 'number' }, source_action: { type: 'string' }, narrative_function: { type: 'string' }, new_action: { type: 'string' }, new_segment_ids: { type: 'array', items: { type: 'integer' } }, basis: { type: 'string' }, evidence_refs: refs }, required: ['position', 'ref_start_s', 'ref_end_s', 'source_action', 'narrative_function', 'new_action', 'new_segment_ids', 'basis', 'evidence_refs'] }
  return {
    name: 'submit_creative_timeline', description: '发布当前视频的结构化分析/原创分镜/汇报梗概。写入当前运行的 timeline.json 与 report.md；程序校验首尾连续、帧容差、证据引用、三位节奏锚点、交付物范围与摘要结构，校验失败会返回具体段号供修正。仅当本轮附有经本地实测的视频时使用；不生成图片/视频任务，不修改全局配置。',
    parameters: {
      type: 'object',
      properties: {
        run_id: { type: 'string', description: '必须等于本轮证据中的 runId，防止复用上次结果。' },
        reference_review: { type: 'object', description: '分析或分镜交付必须提供。只报告本轮抽帧可见事实与叙事判断，不推断不可听内容。', properties: { overview: { type: 'string' }, observations: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, start_s: { type: 'number' }, end_s: { type: 'number' }, description: { type: 'string' }, narrative_function: { type: 'string' }, evidence_refs: refs }, required: ['id', 'start_s', 'end_s', 'description', 'narrative_function', 'evidence_refs'] } }, emotional_arc: { type: 'array', items: { type: 'object', properties: { phase: { type: 'string' }, start_s: { type: 'number' }, end_s: { type: 'number' }, description: { type: 'string' }, evidence_refs: refs }, required: ['phase', 'start_s', 'end_s', 'description', 'evidence_refs'] } } }, required: ['overview', 'observations', 'emotional_arc'] },
        rhythm_transfer: { type: 'object', description: '需要分镜时必须提供。', properties: { preserved_axes: { type: 'object', properties: { density: { type: 'string' }, emotion: { type: 'string' } }, required: ['density', 'emotion'] }, anchors: { type: 'array', minItems: 3, maxItems: 3, items: anchor } }, required: ['preserved_axes', 'anchors'] },
        storyboard: { type: 'array', items: segment },
        summary: { type: 'string', description: '一段可直接单独汇报的梗概。用户只要摘要时只填 summary。' },
        summary_structure: { type: 'object', properties: Object.fromEntries(['protagonist', 'inciting_incident', 'climax', 'ending'].map(key => [key, { type: 'object', properties: { text: { type: 'string' }, segment_ids: { type: 'array', items: { type: 'integer' } } }, required: ['text', 'segment_ids'] }])) },
      },
      required: ['run_id'],
    },
  }
}
