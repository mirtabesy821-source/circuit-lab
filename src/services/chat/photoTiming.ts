import type { MessageStreamEvent } from '../api/types.js'
import type { PhotoRoundTiming, PhotoTiming } from './types.js'

function outputKind(event: MessageStreamEvent) {
  if (event.type === 'content_block_start') {
    const block = event.content_block
    if (block.type === 'thinking') {
      return block.thinking.trim() && 'thinking'
    }
    if (block.type === 'text') {
      return block.text.trim() && 'content'
    }
    if (block.type === 'tool_use' || block.type === 'server_tool_use') {
      return block.input && Object.keys(block.input).length ? 'content' : 'tool'
    }
  }
  if (event.type === 'content_block_delta') {
    const d = event.delta
    if (d.type === 'thinking_delta') {
      return d.thinking.trim() && 'thinking'
    }
    if (d.type === 'text_delta') {
      return d.text.trim() && 'content'
    }
    if (d.type === 'input_json_delta') {
      return d.partial_json.trim() && 'content'
    }
  }
  return undefined
}

// Observe the provider stream before the photo parser buffers JSON or hides thinking blocks.
export async function* timePhotoRound(
  events: AsyncIterable<MessageStreamEvent>,
  stage: PhotoRoundTiming['stage'],
  elapsed: () => number,
  save: (round: PhotoRoundTiming) => void
): AsyncGenerator<MessageStreamEvent> {
  let round: PhotoRoundTiming = { stage, startedMs: elapsed() }
  save(round)
  try {
    for await (const event of events) {
      if (round.firstContentMs === undefined) {
        const kind = outputKind(event)
        if (kind && (round.firstOutputMs === undefined || kind === 'content')) {
          const ms = elapsed() - round.startedMs
          round = { ...round, firstOutputMs: round.firstOutputMs ?? ms, ...(kind === 'content' && { firstContentMs: ms }) }
          save(round)
        }
      }
      yield event
    }
  } finally {
    save({ ...round, durationMs: elapsed() - round.startedMs })
  }
}

/** The browser can close during a request. Persist the observed interval without counting time away. */
export function photoTimeAtSave(timing: PhotoTiming, totalMs: number): PhotoTiming {
  const rounds = timing.rounds
  const last = rounds?.at(-1)
  if (rounds && last && last.durationMs === undefined) {
    return { ...timing, totalMs, rounds: [...rounds.slice(0, -1), { ...last, durationMs: totalMs - last.startedMs }] }
  }
  return { ...timing, totalMs }
}
