import { createId } from '../../utils/id.js'
import { dsmlStart, parseArgumentJson, parseDsmlCalls } from './dsml.js'
import type { MessageStreamEvent } from './types.js'

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export class PhotoReadingFormatError extends Error {}

const diagramFields = new Set(['label', 'rows', 'nets', 'openSwitches', 'bridges', 'rowGapRatio'])
const oppositeSide = new Map([['left', 'right'], ['right', 'left'], ['top', 'bottom'], ['bottom', 'top']])

function modelDiagram(text: string, previousDiagram?: Record<string, unknown>): Record<string, unknown> {
  const trimmed = text.trim()
  const marker = dsmlStart(trimmed)
  let value: unknown
  if (marker >= 0) {
    const calls = parseDsmlCalls(trimmed.slice(marker), new Set(['read_uploaded_circuits']))
    if (calls?.length === 1) {
      value = calls[0].input
    }
  } else {
    value = parseArgumentJson(trimmed.replace(/^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```$/i, '$1'))
    if (value === undefined) {
      const blocks = [...trimmed.matchAll(/```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```/gi)]
      if (blocks.length === 1) {
        value = parseArgumentJson(blocks[0][1])
      }
    }
  }
  if (!record(value)) {
    throw new PhotoReadingFormatError('AI 读图数据不完整，请只返回要求的 JSON 对象。')
  }
  if (
    Object.keys(value).length === 1 &&
    typeof value.question === 'string' &&
    value.question.trim()
  ) {
    return { question: value.question.trim() }
  }
  let diagram: unknown = Array.isArray(value.diagrams) && value.diagrams.length === 1 ? value.diagrams[0] : value
  if (Object.hasOwn(value, 'replace')) {
    if (!previousDiagram) {
      throw new PhotoReadingFormatError('首次读图必须提交完整图，不能只提交 replace。')
    }
    const patch = value.replace
    if (Object.keys(value).length !== 1 || !record(patch) || !Object.keys(patch).length ||
        !Object.keys(patch).every(key => diagramFields.has(key))) {
      throw new PhotoReadingFormatError('replace 只可包含要替换的完整字段：' + [...diagramFields].join('、') + '。')
    }
    diagram = { ...previousDiagram, ...patch }
  }
  if (!record(diagram) || !Array.isArray(diagram.rows)) {
    throw new PhotoReadingFormatError('AI 读图数据缺少元件行序。')
  }
  let rows = diagram.rows
  if (
    Array.isArray(diagram.components) &&
    rows.every((row) => Array.isArray(row) && row.every((id) => typeof id === 'string'))
  ) {
    const parts = new Map(diagram.components.filter(record).map((part) => [part.id, part]))
    if (
      parts.size !== diagram.components.length ||
      parts.size !== rows.flat().length ||
      parts.size !== new Set(rows.flat()).size ||
      rows.flat().some((id) => !parts.has(id))
    ) {
      throw new PhotoReadingFormatError('元件表与行序不一致，请重新抄录。')
    }
    rows = rows.map((row) => row.map((id: string) => parts.get(id)))
  }
  if (!rows.every((row) => Array.isArray(row) && row.every(record))) {
    throw new PhotoReadingFormatError('每行需要填写带 id 和 kind 的元件。')
  }
  const components = new Map(rows.flat().map(part => [part.id, part]))
  function canonicalPin(pin: unknown): unknown {
    if (typeof pin !== 'string') {
      return pin
    }
    const match = /^(.+)\.(left|right|top|bottom)$/.exec(pin)
    if (!match) {
      return pin
    }
    const [, id, side] = match
    const part = components.get(id)
    if (!part || (part.kind !== 'cell' && part.kind !== 'switch' && part.kind !== 'lamp')) {
      throw new PhotoReadingFormatError(pin + ' 必须引用本图中有两个端子的电源、开关或灯泡。')
    }
    const aSide = part.aSide ?? (part.kind === 'lamp' ? 'left' : undefined)
    const bSide = typeof aSide === 'string' ? oppositeSide.get(aSide) : undefined
    if (!bSide || (side !== aSide && side !== bSide)) {
      throw new PhotoReadingFormatError(pin + ' 与该元件的 aSide 不一致，请对照纸面的朝向和端子。')
    }
    return id + (side === aSide ? '.a' : '.b')
  }
  return {
    choice: false,
    diagrams: [
      {
        label: diagram.label ?? '原图',
        rows,
        nets: Array.isArray(diagram.nets)
          ? diagram.nets.map(group => Array.isArray(group) ? group.map(canonicalPin) : group)
          : diagram.nets,
        openSwitches: diagram.openSwitches,
        bridges: Array.isArray(diagram.bridges)
          ? diagram.bridges.map(bridge => record(bridge) ? { ...bridge, pin: canonicalPin(bridge.pin) } : bridge)
          : diagram.bridges,
        ...(diagram.rowGapRatio !== undefined && { rowGapRatio: diagram.rowGapRatio }),
      },
    ],
  }
}

/** Receive model-authored observations privately until a complete message can enter the existing drawing validator. */
export async function* photoReadingStream(
  events: AsyncIterable<MessageStreamEvent>,
  previousDiagram?: Record<string, unknown>
): AsyncGenerator<MessageStreamEvent> {
  let text = ''
  let nextIndex = 0
  const thinkingIndexes = new Set<number>()
  for await (const event of events) {
    if (event.type === 'content_block_start') {
      if (event.content_block.type === 'thinking') {
        nextIndex = Math.max(nextIndex, event.index + 1)
        thinkingIndexes.add(event.index)
        yield event
      }
      if (event.content_block.type === 'text') {
        text += event.content_block.text
      }
      continue
    }
    if (event.type === 'content_block_delta') {
      if (thinkingIndexes.has(event.index)) {
        yield event
      } else if (event.delta.type === 'text_delta') {
        text += event.delta.text
      }
      continue
    }
    if (event.type === 'content_block_stop') {
      if (thinkingIndexes.delete(event.index)) {
        yield event
      }
      continue
    }
    if (event.type === 'message_delta' && event.delta.stop_reason === 'max_tokens') {
      throw new PhotoReadingFormatError('接线数据被截断，请精简字段并提交完整原图。')
    }
    if (
      event.type === 'message_delta' &&
      (event.delta.stop_reason === 'end_turn' || event.delta.stop_reason === 'tool_use')
    ) {
      const input = modelDiagram(text, previousDiagram)
      const clarification = typeof input.question === 'string'
      yield {
        type: 'content_block_start',
        index: nextIndex,
        content_block: clarification
          ? {
              type: 'text',
              text:
                '```circuit\n' +
                JSON.stringify({ action: 'clarify', question: input.question }) +
                '\n```',
            }
          : {
              type: 'tool_use',
              id: 'toolu_' + createId().replace(/-/g, ''),
              name: 'read_uploaded_circuits',
              input,
            },
      }
      yield { type: 'content_block_stop', index: nextIndex }
      yield {
        ...event,
        delta: { ...event.delta, stop_reason: clarification ? 'end_turn' : 'tool_use' },
      }
      continue
    }
    yield event
  }
}
