import {
  partNames,
  pairKey,
  terminals,
  type CircuitGraph,
  type Kind,
  type Piece,
  type Wire,
  type Workspace,
} from '../../../features/experiment/editorGraph.js'
import { sanitizePartParams } from '../../../features/experiment/partParams.js'
import { adjustmentFor } from '../../../features/experiment/teachingParts.js'
import type { PhotoTiming, UserMessage } from '../types.js'
import {
  boolean,
  count,
  invalid,
  list,
  number,
  oneOf,
  record,
  string,
  type Read,
} from './fields.js'

type Readers = Record<string, Read<unknown>>
type Parsed<R extends Readers> = { [K in keyof R]: ReturnType<R[K]> }

/** Read only declared fields. Optional archive fields may be absent, but must be valid if present. */
function fields<R extends Readers, O extends Readers>(
  required: R,
  optional: O
): Read<Parsed<R> & Partial<Parsed<O>>> {
  return (value) => {
    const item = record(value)
    const result: Record<string, unknown> = {}
    for (const [key, read] of Object.entries(required)) {
      result[key] = read(item[key])
    }
    for (const [key, read] of Object.entries(optional)) {
      if (Object.hasOwn(item, key)) {
        result[key] = read(item[key])
      }
    }
    return result as Parsed<R> & Partial<Parsed<O>>
  }
}

const strings = list(string)
const dictionary =
  <T>(read: Read<T>): Read<Record<string, T>> =>
  (value) =>
    Object.fromEntries(Object.entries(record(value)).map(([key, entry]) => [key, read(entry)]))
const fileId: Read<string> = (value) =>
  typeof value === 'string' && value.length > 0 && !/[/\\]/.test(value) && !value.includes('\0')
    ? value
    : invalid()
const photoFields = {
  photoFileId: fileId,
  photoName: string,
  symptom: oneOf('all_off', 'one_lit', 'dim', 'meter_reverse', 'meter_zero', 'check_only'),
}
export const readRealLabPhoto: Read<NonNullable<UserMessage['realLab']>> = fields(photoFields, {
  symptomNote: string,
})

const partKind: Read<Kind> = (value) =>
  typeof value === 'string' && Object.hasOwn(partNames, value) ? (value as Kind) : invalid()
const coordinate: Read<number> = (value) => {
  const position = number(value)
  return Math.abs(position) <= Number.MAX_SAFE_INTEGER ? position : invalid()
}
const partFields = fields(
  {
    id: string,
    kind: partKind,
    name: string,
    x: coordinate,
    y: coordinate,
    closed: boolean,
  },
  {
    rotation: (v): 270 => (v === 270 ? 270 : invalid()),
    flipped: boolean,
    bladeBelow: boolean,
    sourceSymbol: oneOf('plates', 'dc'),
    excludeBurnout: boolean,
    meterPolarity: oneOf('unmarked', 'specified'),
    setting: count,
    auxiliary: boolean,
    nodeLabel: string,
  }
)
const readPiece: Read<Piece> = (value) => {
  const part = partFields(value)
  if (!/^[A-Za-z][\w-]*$/.test(part.id)) {
    invalid()
  }
  if (part.setting !== undefined) {
    const control = adjustmentFor(part.kind)
    if (!control || part.setting > control.max) {
      invalid()
    }
  }
  const item = record(value)
  if (!('params' in item)) {
    return part
  }
  const params = sanitizePartParams(part.kind, record(item.params))
  return params ? { ...part, params } : part
}
const wire: Read<Wire> = (value) =>
  Array.isArray(value) && value.length === 2 ? [string(value[0]), string(value[1])] : invalid()

function readWiring(value: unknown) {
  const item = record(value)
  const parts = list(readPiece)(item.parts)
  if (new Set(parts.map((p) => p.id)).size !== parts.length) {
    invalid()
  }
  const pins = new Set(parts.flatMap(terminals))
  const wires = list(wire)(item.wires)
  const connected = new Set<string>()
  for (const [a, b] of wires) {
    const key = pairKey(a, b)
    if (a === b || !pins.has(a) || !pins.has(b) || connected.has(key)) {
      invalid()
    }
    connected.add(key)
  }
  return { parts, wires }
}

const inquiry = fields(
  { question: string, options: strings },
  {
    targetAction: string,
    misconception: string,
    lockControls: boolean,
    hintLevel: count,
    clueIds: strings,
    blindTest: boolean,
    explained: boolean,
    explanationNote: string,
    thenPredict: boolean,
    checkedAfterPrediction: boolean,
    answers: strings,
    coachNote: string,
    steps: list(fields(
      { question: string, answer: string, retry: string, hints: strings },
      { options: strings, alternatives: strings, clueIds: strings, evidenceIds: strings }
    )),
    prediction: fields(
      {
        choice: string,
        submittedAt: count,
        beforeLitLamps: strings,
        beforeClosed: dictionary(boolean),
      },
      { reason: string, beforeWires: strings }
    ),
  }
)
const realLab = fields(
  {
    ...photoFields,
    stage: oneOf('verify', 'simulate', 'hardware_check', 'remediate', 'completed'),
  },
  {
    symptomNote: string,
    recognizedSummary: string,
    uncertainNotes: strings,
    baseline: readWiring,
    hardwareChecks: strings,
    completedAt: count,
  }
)
const graphFields = fields(
  { title: string, checked: boolean },
  {
    currentLabels: dictionary(string),
    auxiliaryWires: strings,
    focus: string,
    inquiry,
    realLab,
    explanation: fields({ fault: string, reason: string, correction: string }, {}),
    changes: fields(
      { parts: strings, wires: strings, removedParts: strings, removedWires: list(wire) },
      {}
    ),
  }
)
const graph: Read<CircuitGraph> = (value) => {
  const result = { ...graphFields(value), ...readWiring(value) }
  const prompt = result.inquiry
  if (prompt?.steps && (!prompt.steps.length || (prompt.answers?.length ?? 0) > prompt.steps.length ||
    prompt.steps.some(step => !step.hints.length))) {invalid()}
  return result
}
export const readWorkspace: Read<Workspace> = (value) => {
  const item = record(value)
  const active = count(item.active)
  if (!Array.isArray(item.graphs) || active >= item.graphs.length) {
    invalid()
  }
  return { active, version: count(item.version), graphs: list(graph)(item.graphs) }
}

export const readPhotoTiming: Read<PhotoTiming> = fields(
  {},
  {
    firstRequestMs: count,
    firstResponseMs: count,
    drawingMs: count,
    requestsToDrawing: count,
    totalMs: count,
    rounds: list(
      fields(
        { stage: oneOf('read', 'draw', 'correct', 'answer'), startedMs: count },
        {
          firstOutputMs: count,
          firstContentMs: count,
          durationMs: count,
          validationIssue: string,
        }
      )
    ),
  }
)
