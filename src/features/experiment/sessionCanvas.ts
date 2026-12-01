import { fromMarkdown } from 'mdast-util-from-markdown'
import { getVisibleMessages } from '../../services/chat/branches.js'
import { describeReply, type Notice } from '../../services/chat/describe.js'
import type { AssistantMessage, Session } from '../../services/chat/types.js'
import { buildReplyView } from '../../services/chat/view.js'
import type { translate } from '../../i18n/index.js'
import { parseCircuitBlock, type ExperimentResponse } from './contract.js'
import {
  applyEdits,
  editGraph,
  emptyWorkspace,
  markChanges,
  templateWorkspace,
  type CircuitGraph,
  type Workspace,
} from './editorGraph.js'
import { inspectCircuit } from './inspectCircuit.js'
import { compactCircuitLayout, layoutTextbookCircuit } from './textbookLayout.js'

type CanvasState = {
  drawing?: { replyId: string; workspace: Workspace; uploadId?: string }
  notice?: Notice
  retryId?: string
}

// 流式更新会反复读取上一轮完成的回复。已完成消息是不可变快照。
type DrawingResult = { response: ExperimentResponse } | { problem: string }
const decoded = new WeakMap<AssistantMessage, DrawingResult>()
const templates = new WeakMap<object, Workspace>()
const invalidJson = '绘图指令的 JSON 不完整或格式有误，请重新生成。'

type CanvasAnswer = { prose: string; command?: string }
const answers = new WeakMap<AssistantMessage, CanvasAnswer>()

function readCanvasAnswer(reply: AssistantMessage): CanvasAnswer {
  const cached = answers.get(reply)
  if (cached) {
    return cached
  }
  const view = buildReplyView(reply, false)
  const preambleText = reply.blocks.some((block) => block.type === 'server_tool_use')
    ? ''
    : view.steps
        .filter((step) => step.type === 'text')
        .map((step) => step.markdown)
        .join('\n\n')
        .trim()
  const answer = view.answer?.text || preambleText
  const nodes = fromMarkdown(answer).children
  const fences = nodes.filter(
    (node) => node.type === 'code' && node.lang?.toLowerCase() === 'circuit'
  )
  const block = fences.at(-1)
  const only = nodes.length === 1 ? nodes[0] : undefined
  let result: CanvasAnswer
  if (block?.type === 'code') {
    let prose = answer
    for (const fence of fences.reverse()) {
      const start = fence.position?.start.offset,
        end = fence.position?.end.offset
      if (start !== undefined && end !== undefined) {
        prose = prose.slice(0, start) + prose.slice(end)
      }
    }
    result = { command: block.value, prose: prose.trim() }
  } else if (only?.type === 'code' && only.lang?.toLowerCase() === 'json') {
    result = { command: only.value, prose: '' }
  } else {
    const text = answer.trim()
    result = /^(?:\{|\[\s*(?:\{|\]|"))/.test(text) ? { command: text, prose: '' } : { prose: text }
  }
  answers.set(reply, result)
  return result
}

export function applyToolWorkspace(
  reply: AssistantMessage,
  base: Workspace | undefined,
  toolWorkspace: Workspace,
  explanationOnly: boolean
): AssistantMessage {
  if (!base || explanationOnly || toolWorkspace.graphs.length !== base.graphs.length) {
    return { ...reply, workspace: toolWorkspace }
  }
  const next: Workspace = {
    ...toolWorkspace,
    graphs: toolWorkspace.graphs.map((g, i) => {
      const previous = base.graphs[toolWorkspace.graphs.length === 1 ? base.active : i]
      return previous ? markChanges(previous, g) : g
    }),
  }
  return { ...reply, workspace: next }
}

export function requestsDrawingClarification(reply: AssistantMessage) {
  const result = decodeDrawingReply(reply)
  return 'response' in result && (result.response.action === 'clarify' || result.response.action === 'unsupported')
}

export function completeCanvasReply(
  reply: AssistantMessage,
  base: Workspace | undefined,
  uploaded = false
): AssistantMessage {
  if (reply.workspace || reply.stopReason === 'max_tokens' || reply.stopReason === 'refusal') {
    return reply
  }
  const block = readCanvasAnswer(reply).command
  if (block === undefined) {
    return reply
  }
  let value
  try {
    value = JSON.parse(block)
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new TypeError(invalidJson)
    }
    throw error
  }
  if (uploaded && value?.action !== 'clarify' && value?.action !== 'unsupported') {
    throw new Error('原图尚未通过绘图工具核对，无法采用回复中的绘图指令，请重新生成。')
  }
  if (value?.action !== 'edit_circuit' && value?.action !== 'explain_fault') {
    if (
      base &&
      ['open_experiment', 'compare_experiments', 'open_appliance_circuit'].includes(value?.action)
    ) {
      const decoded = decodeDrawingReply(reply)
      if (
        'response' in decoded &&
        decoded.response.action !== 'clarify' &&
        decoded.response.action !== 'unsupported'
      ) {
        const next = templateWorkspace(decoded.response)
        next.graphs = next.graphs.map((g, i) => {
          const previous = base.graphs[next.graphs.length === 1 ? base.active : i]
          return previous ? markChanges(previous, g) : g
        })
        return { ...reply, workspace: next }
      }
    }
    return reply
  }
  const workspace = base ?? emptyWorkspace()
  const graph = workspace.graphs[workspace.active]
  if (value.action === 'edit_circuit') {
    if (!Array.isArray(value.edits) || !value.edits.length || value.edits.length > 240) {
      throw new Error('画布修改指令无效')
    }
    const changed = applyEdits(graph, value.edits)
    if (value.title !== undefined) {
      if (typeof value.title !== 'string' || !value.title.trim() || value.title.length > 60) {
        throw new Error('电路名称无效')
      }
      changed.title = value.title.trim()
    }
    let drawing = changed
    if (!graph.parts.length) {
      drawing = layoutTextbookCircuit(changed)
      if (drawing === changed) {
        drawing = compactCircuitLayout(changed)
      }
      const short = inspectCircuit(drawing).findings.find(
        (f) => f.id.startsWith('switch-short:') || f.id.startsWith('short:')
      )
      if (short) {
        drawing = { ...drawing, checked: true, focus: short.id }
      }
    }
    return { ...reply, workspace: editGraph(workspace, workspace.active, drawing) }
  }
  const finding = inspectCircuit(graph).findings.find((f) => f.id === value.fault)
  if (
    !finding ||
    typeof value.reason !== 'string' ||
    !value.reason.trim() ||
    typeof value.correction !== 'string' ||
    !value.correction.trim() ||
    value.reason.length > 600 ||
    value.correction.length > 600
  ) {
    throw new Error('解释没有对应到当前画布的有效标注')
  }
  return {
    ...reply,
    workspace: editGraph(workspace, workspace.active, {
      ...graph,
      checked: true,
      focus: finding.id,
      explanation: { fault: finding.id, reason: value.reason, correction: value.correction },
    }),
  }
}

const decodeDrawingReply = (reply: AssistantMessage): DrawingResult => {
  const cached = decoded.get(reply)
  if (cached !== undefined) {
    return cached
  }
  const block = readCanvasAnswer(reply).command
  let result: DrawingResult
  if (block === undefined) {
    result = { problem: '回复中没有可执行的绘图指令，请重新生成。' }
  } else {
    try {
      result = { response: parseCircuitBlock(block) }
    } catch (error) {
      if (error instanceof SyntaxError) {
        result = { problem: invalidJson }
      } else if (error instanceof TypeError) {
        result = { problem: error.message + '，请重新生成。' }
      } else {
        throw error
      }
    }
  }
  decoded.set(reply, result)
  return result
}

function describeDrawing(graph: CircuitGraph) {
  const { findings, live, meters, metrics, schematic } = inspectCircuit(graph)
  const lamps = graph.parts.filter((p) => p.kind === 'lamp' && !schematic.has(p.id))
  const lampLabel = (p: (typeof lamps)[number]) => {
    if (!p.closed) {
      return '已取下'
    }
    const os = metrics.get(p.id)?.operatingState
    if (os === 'burned') {
      return '已烧毁'
    }
    if (os === 'undervoltage') {
      return '不亮（电压不足）'
    }
    if (os === 'dim') {
      return '微亮'
    }
    if (os === 'bright') {
      return '过亮'
    }
    return live.has(p.id) ? '亮' : '灭'
  }
  const observations = [
    ...lamps.map((p) => p.id + ' ' + lampLabel(p)),
    ...Array.from(meters, ([id, reading]) => id + ' ' + reading),
  ]
  const fault = findings.find(f => f.id === graph.focus) ?? findings[0]
  const explanation = graph.explanation?.fault === fault?.id ? graph.explanation : undefined
  return [
    '《' + graph.title + '》' + (observations.length ? '中，' + observations.join('，') + '。' : '的接线已显示在画布上。'),
    fault && '**判断依据**　' + (explanation?.reason ?? fault.reason),
    fault && '**下一步**　' + (explanation?.correction ?? fault.correction),
  ].filter(Boolean).join('\n\n')
}

export function conversationText(reply: AssistantMessage): string {
  if (reply.stopReason === 'refusal') {
    return describeReply(reply)?.text ?? ''
  }
  const { prose, command } = readCanvasAnswer(reply)
  if (reply.status !== 'done' || !command || reply.stopReason === 'max_tokens') {
    return prose
  }
  if (reply.workspace) {
    if (prose) {
      return prose
    }
    return describeDrawing(reply.workspace.graphs[reply.workspace.active])
  }
  const decoded = decodeDrawingReply(reply)
  if ('problem' in decoded) {
    return prose
  }
  const result = decoded.response
  if (result.action === 'clarify' || result.action === 'unsupported') {
    const detail = result.action === 'clarify' ? result.question : result.message
    return !prose || prose.includes(detail) ? prose || detail : prose + '\n\n' + detail
  }
  if (prose) {
    return prose
  }
  return templateWorkspace(result).graphs.map(describeDrawing).join('\n\n')
}

export const getSessionCanvas = (session: Session, t: typeof translate): CanvasState => {
  const messages = getVisibleMessages(session)
  const state: CanvasState = {}
  for (let index = messages.length - 1; index >= 0; index--) {
    const reply = messages[index]
    if (reply.role !== 'assistant') {
      continue
    }
    const latest = index === messages.length - 1
    const question = messages[index - 1]
    const uploaded = question?.role === 'user' && question.files.length > 0
    if (
      reply.status !== 'done' ||
      reply.stopReason === 'refusal' ||
      reply.stopReason === 'max_tokens'
    ) {
      if (
        latest &&
        (reply.status === 'error' || reply.status === 'stopped' || reply.status === 'done')
      ) {
        state.notice = describeReply(reply) ?? {
          text:
            reply.stopReason === 'max_tokens'
              ? (uploaded && reply.workspace ? '解析达到输出上限，已保留电路图。' : '模型回复达到输出上限，绘图指令未能确认完整。请重新生成。')
              : t(reply.status === 'stopped' ? 'drawingStopped' : 'drawingFailed'),
        }
        if (reply.stopReason !== 'refusal') {
          state.retryId = reply.id
        }
      }
      if (uploaded && reply.workspace && reply.stopReason !== 'refusal') {
        state.drawing = { replyId: reply.id, workspace: reply.workspace }
        break
      }
      continue
    }
    const { command, prose } = readCanvasAnswer(reply)
    if (latest && uploaded && !prose && (reply.workspace || command)) {
      state.notice = { text: '本轮尚未返回题目分析，可重试或继续提问。' }
      state.retryId = reply.id
    }
    if (reply.workspace) {
      state.drawing = { replyId: reply.id, workspace: reply.workspace }
      break
    }
    if (command === undefined && prose) {
      if (latest && uploaded) {
        state.notice = { text: '本轮仅返回了文字，尚未绘制这道题的电路。可补充题图或重试。' }
        state.retryId = reply.id
      }
      continue
    }
    const decodedReply = decodeDrawingReply(reply)
    if ('problem' in decodedReply) {
      if (latest) {
        state.notice = describeReply(reply) ?? { text: decodedReply.problem }
        state.retryId = reply.id
      }
      continue
    }
    const result = decodedReply.response
    if (result.action !== 'clarify' && result.action !== 'unsupported') {
      let workspace = templates.get(result)
      if (!workspace) {
        workspace = templateWorkspace(result)
        templates.set(result, workspace)
      }
      state.drawing = { replyId: reply.id, workspace }
      break
    }
    if (latest) {
      state.notice = {
        presentation: 'response',
        text: result.action === 'clarify' ? result.question : result.message,
      }
      state.retryId = undefined
    }
  }
  if (!state.drawing && session.manualWorkspace) {
    state.drawing = { replyId: 'manual', workspace: session.manualWorkspace }
  }
  if (state.drawing && state.drawing.replyId !== 'manual') {
    const drawingIndex = messages.findIndex((m) => m.id === state.drawing?.replyId)
    const upload = messages
      .slice(0, drawingIndex)
      .findLast((m) => m.role === 'user' && m.files.length > 0)
    if (upload) {
      state.drawing.uploadId = upload.id
    }
  }
  return state
}
