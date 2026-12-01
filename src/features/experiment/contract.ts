export type CircuitId = 'two_lamps_series' | 'two_lamps_parallel'
export type SwitchPosition = 'main' | 'branches' | 'main_and_branches'
export type MeterPosition = 'branch1' | 'branch2' | 'main'

export const applianceNames = {
  microwave: '微波炉',
  fridge: '冰箱',
  tv: '电视',
  fan: '电风扇',
  washer: '洗衣机',
} as const

export type ApplianceId = keyof typeof applianceNames

type CircuitComparison =
  | readonly ['two_lamps_series', 'two_lamps_parallel']
  | readonly ['two_lamps_parallel', 'two_lamps_series']

export type ExperimentCommand =
  | { action: 'open_experiment'; circuit: CircuitId; switchPosition: SwitchPosition }
  | {
      action: 'open_experiment'
      circuit: 'parallel_current_measurement'
      meterPosition: MeterPosition
    }
  | {
      action: 'open_experiment'
      circuit: 'voltmeter_ammeter_resistance'
      connection: 'internal' | 'external'
    }
  | { action: 'compare_experiments'; circuits: CircuitComparison; switchPosition: 'main' }
  | { action: 'open_appliance_circuit'; appliances: ApplianceId[] }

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

const isAppliance = (value: unknown): value is ApplianceId =>
  typeof value === 'string' && Object.hasOwn(applianceNames, value)

const isApplianceList = (value: unknown): value is ApplianceId[] =>
  Array.isArray(value) &&
  value.length >= 1 &&
  value.length <= 4 &&
  new Set(value).size === value.length &&
  Array.from(value).every(isAppliance)

export const parseExperimentResponse = (value: unknown): ExperimentResponse => {
  if (typeof value !== 'object' || value === null || !('action' in value)) {
    throw new TypeError('实验响应缺少动作')
  }

  switch (value.action) {
    case 'open_experiment':
      if (
        'circuit' in value &&
        value.circuit === 'parallel_current_measurement' &&
        'meterPosition' in value &&
        (value.meterPosition === 'branch1' ||
          value.meterPosition === 'branch2' ||
          value.meterPosition === 'main')
      ) {
        return { action: value.action, circuit: value.circuit, meterPosition: value.meterPosition }
      }
      if (
        'circuit' in value &&
        value.circuit === 'voltmeter_ammeter_resistance' &&
        'connection' in value &&
        (value.connection === 'internal' || value.connection === 'external')
      ) {
        return { action: value.action, circuit: value.circuit, connection: value.connection }
      }
      if (
        'circuit' in value &&
        isCircuit(value.circuit) &&
        'switchPosition' in value &&
        (value.switchPosition === 'main' ||
          (value.circuit === 'two_lamps_parallel' &&
            (value.switchPosition === 'branches' || value.switchPosition === 'main_and_branches')))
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
    case 'open_appliance_circuit':
      if ('appliances' in value && isApplianceList(value.appliances)) {
        return { action: value.action, appliances: [...value.appliances] }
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

export const parseCircuitBlock = (code: string): ExperimentResponse => {
  const raw = JSON.parse(code)
  const command = parseExperimentResponse(raw)
  // 若模型另外指定了导线、仪表或接法，模板无法保证实现其意图。
  if (Object.keys(raw).some((key) => !Object.hasOwn(command, key))) {
    throw new TypeError('绘图指令含画布无法表示的字段')
  }
  return command
}
