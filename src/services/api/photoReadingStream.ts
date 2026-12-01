import { createId } from '../../utils/id.js'
import { dsmlStart, parseArgumentJson, parseDsmlCalls } from './dsml.js'
import type { MessageStreamEvent } from './types.js'

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export class PhotoReadingFormatError extends Error {}

function modelDiagram(text: string): Record<string, unknown> {
  const trimmed = text.trim()
  const marker = dsmlStart(trimmed)
  let value: unknown
  if (marker >= 0) {
    const calls = parseDsmlCalls(trimmed.slice(marker), new Set(['read_uploaded_circuits']))
    if (calls?.length === 1) value = calls[0].input
  } else {
    value = parseArgumentJson(trimmed.replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/i, '$1'))
  }
  if (!record(value))
    throw new PhotoReadingFormatError('AI 读图数据不完整，请只返回要求的 JSON 对象。')
  if (
    Object.keys(value).length === 1 &&
    typeof value.question === 'string' &&
    value.question.trim()
  )
    return { question: value.question.trim() }
  const diagram =
    Array.isArray(value.diagrams) && value.diagrams.length === 1 ? value.diagrams[0] : value
  if (!record(diagram) || !Array.isArray(diagram.rows))
    throw new PhotoReadingFormatError('AI 读图数据缺少元件行序。')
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
    )
      throw new PhotoReadingFormatError('元件表与行序不一致，请重新抄录。')
    rows = rows.map((row) => row.map((id: string) => parts.get(id)))
  }
  if (!rows.every((row) => Array.isArray(row) && row.every(record))) {
    throw new PhotoReadingFormatError('每行需要填写带 id 和 kind 的元件。')
  }
  return {
    choice: false,
    diagrams: [
      {
        label: diagram.label ?? '原图',
        rows,
        nets: diagram.nets,
        openSwitches: diagram.openSwitches,
        bridges: diagram.bridges,
        ...(diagram.rowGapRatio !== undefined && { rowGapRatio: diagram.rowGapRatio }),
      },
    ],
  }
}

/** Receive model-authored observations privately until a complete message can enter the existing drawing validator. */
export async function* photoReadingStream(
  events: AsyncIterable<MessageStreamEvent>
): AsyncGenerator<MessageStreamEvent> {
  let text = ''
  for await (const event of events) {
    if (event.type === 'content_block_start') {
      if (event.content_block.type === 'text') text += event.content_block.text
      continue
    }
    if (event.type === 'content_block_delta') {
      if (event.delta.type === 'text_delta') text += event.delta.text
      continue
    }
    if (event.type === 'content_block_stop') continue
    if (event.type === 'message_delta' && event.delta.stop_reason === 'max_tokens') {
      throw new PhotoReadingFormatError('接线数据被截断，请精简字段并提交完整原图。')
    }
    if (
      event.type === 'message_delta' &&
      (event.delta.stop_reason === 'end_turn' || event.delta.stop_reason === 'tool_use')
    ) {
      const input = modelDiagram(text)
      const clarification = typeof input.question === 'string'
      yield {
        type: 'content_block_start',
        index: 0,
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
      yield { type: 'content_block_stop', index: 0 }
      yield {
        ...event,
        delta: { ...event.delta, stop_reason: clarification ? 'end_turn' : 'tool_use' },
      }
      continue
    }
    yield event
  }
}
