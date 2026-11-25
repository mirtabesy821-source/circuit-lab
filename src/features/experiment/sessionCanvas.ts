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
  templateWorkspace,
  type Workspace,
} from './editorGraph.js'
import { inspectCircuit } from './inspectCircuit.js'

type CanvasState = {
  drawing?: { replyId: string; workspace: Workspace }
  notice?: Notice
  retryId?: string
}

// 流式更新会反复读取上一轮完成的回复。已完成消息是不可变快照。
const decoded = new WeakMap<AssistantMessage, ExperimentResponse | null>()
const templates = new WeakMap<object, Workspace>()

function drawingBlock(reply: AssistantMessage) {
  const answer = buildReplyView(reply, false).answer?.text ?? ''
  const block = fromMarkdown(answer).children.findLast(
    (node) => node.type === 'code' && node.lang?.toLowerCase() === 'circuit'
  )
  return block?.type === 'code' ? block.value : undefined
}

export function completeCanvasReply(
  reply: AssistantMessage,
  base: Workspace | undefined
): AssistantMessage {
  if (reply.stopReason === 'max_tokens' || reply.stopReason === 'refusal') {
    return reply
  }
  const block = drawingBlock(reply)
  if (!block) {
    return reply
  }
  const value = JSON.parse(block)
  if (value?.action !== 'edit_circuit' && value?.action !== 'explain_fault') {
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
    return { ...reply, workspace: editGraph(workspace, workspace.active, changed) }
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

const decodeDrawingReply = (reply: AssistantMessage): ExperimentResponse | null => {
  const cached = decoded.get(reply)
  if (cached !== undefined) {
    return cached
  }
  const block = drawingBlock(reply)
  let result: ExperimentResponse | null = null
  if (block) {
    try {
      result = parseCircuitBlock(block)
    } catch (error) {
      if (!(error instanceof SyntaxError || error instanceof TypeError)) {
        throw error
      }
    }
  }
  decoded.set(reply, result)
  return result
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
          text: t(reply.status === 'stopped' ? 'drawingStopped' : 'drawingFailed'),
        }
        if (reply.stopReason !== 'refusal') {
          state.retryId = reply.id
        }
      }
      continue
    }
    if (reply.workspace) {
      state.drawing = { replyId: reply.id, workspace: reply.workspace }
      break
    }
    const result = decodeDrawingReply(reply)
    if (result && result.action !== 'clarify' && result.action !== 'unsupported') {
      let workspace = templates.get(result)
      if (!workspace) {
        workspace = templateWorkspace(result)
        templates.set(result, workspace)
      }
      state.drawing = { replyId: reply.id, workspace }
      break
    }
    if (latest) {
      if (result) {
        state.notice = { text: result.action === 'clarify' ? result.question : result.message }
      } else {
        state.notice = describeReply(reply) ?? { text: t('drawingFailed') }
        state.retryId = reply.id
      }
    }
  }
  if (!state.drawing && session.manualWorkspace) {
    state.drawing = { replyId: 'manual', workspace: session.manualWorkspace }
  }
  return state
}
