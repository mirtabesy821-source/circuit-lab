export type CircuitId = 'two_lamps_series' | 'two_lamps_parallel'

type CircuitComparison =
  | readonly ['two_lamps_series', 'two_lamps_parallel']
  | readonly ['two_lamps_parallel', 'two_lamps_series']

export type ExperimentCommand =
  | { action: 'open_experiment'; circuit: CircuitId; switchPosition: 'main' }
  | { action: 'compare_experiments'; circuits: CircuitComparison; switchPosition: 'main' }

export type ExperimentClarification = {
  originalText: string
  question: string
}

export type ExperimentRequest = {
  text: string
  clarification?: ExperimentClarification
}

export type ExperimentResponse =
  | ExperimentCommand
  | { action: 'clarify'; question: string }
  | { action: 'unsupported'; message: string }

const isCircuit = (value: unknown): value is CircuitId =>
  value === 'two_lamps_series' || value === 'two_lamps_parallel'

const isComparison = (value: unknown): value is CircuitComparison =>
  Array.isArray(value) &&
  value.length === 2 &&
  isCircuit(value[0]) &&
  isCircuit(value[1]) &&
  value[0] !== value[1]

const isText = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0

export const parseExperimentResponse = (value: unknown): ExperimentResponse => {
  if (typeof value !== 'object' || value === null || !('action' in value)) {
    throw new TypeError('实验响应缺少动作')
  }

  switch (value.action) {
    case 'open_experiment':
      if (
        'circuit' in value &&
        isCircuit(value.circuit) &&
        'switchPosition' in value &&
        value.switchPosition === 'main'
      ) {
        return {
          action: value.action,
          circuit: value.circuit,
          switchPosition: value.switchPosition,
        }
      }
      break
    case 'compare_experiments':
      if (
        'circuits' in value &&
        isComparison(value.circuits) &&
        'switchPosition' in value &&
        value.switchPosition === 'main'
      ) {
        return {
          action: value.action,
          circuits: value.circuits,
          switchPosition: value.switchPosition,
        }
      }
      break
    case 'clarify':
      if ('question' in value && isText(value.question)) {
        return { action: value.action, question: value.question }
      }
      break
    case 'unsupported':
      if ('message' in value && isText(value.message)) {
        return { action: value.action, message: value.message }
      }
      break
  }

  throw new TypeError('实验响应的动作或字段无效')
}
