import type { Kind, Piece } from './editorGraph.js'

export type MeterRange = 'auto' | '0.6' | '3' | '15'

export type PartParams = {
  voltage?: number
  frequency?: number
  resistance?: number
  internalResistance?: number
  maxResistance?: number
  ratedVoltage?: number
  ratedPower?: number
  maxCurrent?: number
  range?: MeterRange
  capacitance?: number
  inductance?: number
  primaryTurns?: number
  secondaryTurns?: number
}

export type ParamFieldSpec = {
  key: keyof PartParams | 'setting'
  label: string
  unit: string
  min?: number
  max?: number
  step?: number
  sliderMin?: number
  sliderMax?: number
  sliderStep?: number
  optionalZeroLabel?: string
  presets?: { label: string; value: number }[]
  choices?: { label: string; value: string | number }[]
  advanced?: boolean
  integer?: boolean
}

const DEFAULTS: Partial<Record<Kind, PartParams>> = {
  cell: { voltage: 3, internalResistance: 0 },
  ac: { voltage: 220, frequency: 50 },
  lamp: { resistance: 10, ratedVoltage: 3 },
  resistor: { resistance: 10 },
  rheostat: { maxResistance: 20 },
  ammeter: { range: 'auto', internalResistance: 0 },
  voltmeter: { range: 'auto' },
  galvanometer: { maxCurrent: 3, resistance: 10 },
  motor: { resistance: 10, ratedVoltage: 3 },
  buzzer: { resistance: 10, ratedVoltage: 3 },
  thermistor: { resistance: 10 },
  photoresistor: { resistance: 10 },
  fuse: { maxCurrent: 1 },
  capacitor: { capacitance: 100 },
  inductor: { inductance: 10, resistance: 0 },
  transformer: { primaryTurns: 200, secondaryTurns: 100 },
  led: { resistance: 10, ratedVoltage: 2 },
  relay: { resistance: 20 },
  microwave: { ratedPower: 1000, ratedVoltage: 220 },
  fridge: { ratedPower: 150, ratedVoltage: 220 },
  tv: { ratedPower: 120, ratedVoltage: 220 },
  fan: { ratedPower: 60, ratedVoltage: 220 },
  washer: { ratedPower: 400, ratedVoltage: 220 },
}

const AMMETER_RANGES: MeterRange[] = ['auto', '0.6', '3']
const VOLTMETER_RANGES: MeterRange[] = ['auto', '3', '15']

const resistanceField = (
  label: string,
  max: number,
  presets: { label: string; value: number }[],
  sliderMax = 100
): ParamFieldSpec => ({
  key: 'resistance',
  label,
  unit: 'Ω',
  min: 0.1,
  max,
  step: 0.1,
  sliderMin: 1,
  sliderMax,
  sliderStep: 1,
  presets,
})

const FIELD_SPECS: Partial<Record<Kind, ParamFieldSpec[]>> = {
  cell: [
    {
      key: 'voltage',
      label: '电源电动势 / 电压',
      unit: 'V',
      min: 0.5,
      max: 380,
      step: 0.5,
      sliderMin: 0.5,
      sliderMax: 24,
      sliderStep: 0.5,
      presets: [
        { label: '1.5V', value: 1.5 },
        { label: '3V', value: 3 },
        { label: '4.5V', value: 4.5 },
        { label: '6V', value: 6 },
        { label: '9V', value: 9 },
        { label: '12V', value: 12 },
        { label: '24V', value: 24 },
      ],
    },
    {
      key: 'internalResistance',
      label: '电源内阻 r',
      unit: 'Ω',
      min: 0,
      max: 50,
      step: 0.1,
      optionalZeroLabel: '理想电源 (0 Ω)',
      presets: [
        { label: '理想 0Ω', value: 0 },
        { label: '0.5Ω', value: 0.5 },
        { label: '1Ω', value: 1 },
        { label: '2Ω', value: 2 },
      ],
      advanced: true,
    },
  ],
  ac: [
    {
      key: 'voltage',
      label: '有效电压',
      unit: 'V',
      min: 1,
      max: 380,
      step: 1,
      sliderMin: 12,
      sliderMax: 380,
      sliderStep: 1,
      presets: [
        { label: '36V', value: 36 },
        { label: '110V', value: 110 },
        { label: '220V', value: 220 },
        { label: '380V', value: 380 },
      ],
    },
    {
      key: 'frequency',
      label: '频率',
      unit: 'Hz',
      min: 1,
      max: 1000,
      step: 1,
      presets: [
        { label: '50Hz', value: 50 },
        { label: '60Hz', value: 60 },
      ],
      advanced: true,
    },
  ],
  lamp: [
    resistanceField('灯丝电阻 R', 10000, [
      { label: '5Ω', value: 5 },
      { label: '10Ω', value: 10 },
      { label: '12Ω', value: 12 },
      { label: '20Ω', value: 20 },
    ]),
    {
      key: 'ratedVoltage',
      label: '额定电压',
      unit: 'V',
      min: 0.5,
      max: 250,
      step: 0.1,
      presets: [
        { label: '2.5V', value: 2.5 },
        { label: '3V', value: 3 },
        { label: '3.8V', value: 3.8 },
        { label: '6V', value: 6 },
        { label: '12V', value: 12 },
        { label: '220V', value: 220 },
      ],
    },
  ],
  resistor: [
    resistanceField('电阻值 R', 100000, [
      { label: '5Ω', value: 5 },
      { label: '10Ω', value: 10 },
      { label: '15Ω', value: 15 },
      { label: '20Ω', value: 20 },
      { label: '50Ω', value: 50 },
      { label: '100Ω', value: 100 },
    ]),
  ],
  rheostat: [
    {
      key: 'setting',
      label: '滑片位置（从 a 端起）',
      unit: '%',
      min: 0,
      max: 100,
      step: 1,
      integer: true,
      sliderMin: 0,
      sliderMax: 100,
      sliderStep: 1,
      presets: [
        { label: '0%', value: 0 },
        { label: '25%', value: 25 },
        { label: '50%', value: 50 },
        { label: '75%', value: 75 },
        { label: '100%', value: 100 },
      ],
    },
    {
      key: 'maxResistance',
      label: '最大阻值',
      unit: 'Ω',
      min: 1,
      max: 10000,
      step: 1,
      presets: [
        { label: '10Ω', value: 10 },
        { label: '20Ω', value: 20 },
        { label: '50Ω', value: 50 },
        { label: '100Ω', value: 100 },
      ],
    },
  ],
  resistanceBox: [
    {
      key: 'setting',
      label: '电阻箱阻值',
      unit: 'Ω',
      min: 0,
      max: 9999,
      step: 1,
      integer: true,
      sliderMin: 0,
      sliderMax: 200,
      sliderStep: 1,
      presets: [
        { label: '0Ω', value: 0 },
        { label: '5Ω', value: 5 },
        { label: '10Ω', value: 10 },
        { label: '20Ω', value: 20 },
        { label: '50Ω', value: 50 },
        { label: '100Ω', value: 100 },
      ],
    },
  ],
  ammeter: [
    {
      key: 'range',
      label: '量程选择',
      unit: '',
      choices: [
        { label: '自动', value: 'auto' },
        { label: '0–0.6 A', value: '0.6' },
        { label: '0–3 A', value: '3' },
      ],
    },
    {
      key: 'internalResistance',
      label: '电表内阻',
      unit: 'Ω',
      min: 0,
      max: 100,
      step: 0.1,
      optionalZeroLabel: '理想电流表 (0 Ω)',
      presets: [
        { label: '理想 0Ω', value: 0 },
        { label: '0.1Ω', value: 0.1 },
        { label: '0.5Ω', value: 0.5 },
        { label: '1Ω', value: 1 },
      ],
      advanced: true,
    },
  ],
  voltmeter: [
    {
      key: 'range',
      label: '量程选择',
      unit: '',
      choices: [
        { label: '自动', value: 'auto' },
        { label: '0–3 V', value: '3' },
        { label: '0–15 V', value: '15' },
      ],
    },
    {
      key: 'internalResistance',
      label: '电表内阻',
      unit: 'Ω',
      min: 100,
      max: 1000000,
      step: 100,
      optionalZeroLabel: '理想电压表 (∞ Ω)',
      presets: [
        { label: '理想 ∞', value: 0 },
        { label: '1000Ω', value: 1000 },
        { label: '3000Ω', value: 3000 },
        { label: '10000Ω', value: 10000 },
      ],
      advanced: true,
    },
  ],
  galvanometer: [
    {
      key: 'maxCurrent',
      label: '满偏电流 Ig',
      unit: 'mA',
      min: 0.05,
      max: 500,
      step: 0.05,
      presets: [
        { label: '0.5mA', value: 0.5 },
        { label: '1mA', value: 1 },
        { label: '3mA', value: 3 },
        { label: '10mA', value: 10 },
      ],
    },
    {
      key: 'resistance',
      label: '内阻 Rg',
      unit: 'Ω',
      min: 0.1,
      max: 10000,
      step: 0.1,
      presets: [
        { label: '10Ω', value: 10 },
        { label: '50Ω', value: 50 },
        { label: '100Ω', value: 100 },
      ],
    },
  ],
  motor: [
    resistanceField('等效电阻 R', 10000, [
      { label: '5Ω', value: 5 },
      { label: '10Ω', value: 10 },
      { label: '20Ω', value: 20 },
    ]),
    {
      key: 'ratedVoltage',
      label: '额定电压',
      unit: 'V',
      min: 0.5,
      max: 250,
      step: 0.5,
      presets: [
        { label: '1.5V', value: 1.5 },
        { label: '3V', value: 3 },
        { label: '6V', value: 6 },
        { label: '12V', value: 12 },
        { label: '220V', value: 220 },
      ],
    },
  ],
  buzzer: [
    resistanceField('等效电阻 R', 10000, [
      { label: '5Ω', value: 5 },
      { label: '10Ω', value: 10 },
      { label: '20Ω', value: 20 },
    ]),
    {
      key: 'ratedVoltage',
      label: '额定电压',
      unit: 'V',
      min: 0.5,
      max: 250,
      step: 0.5,
      presets: [
        { label: '1.5V', value: 1.5 },
        { label: '3V', value: 3 },
        { label: '6V', value: 6 },
        { label: '12V', value: 12 },
        { label: '220V', value: 220 },
      ],
    },
  ],
  thermistor: [
    {
      key: 'setting',
      label: '温度（负温度系数）',
      unit: '',
      min: 0,
      max: 2,
      step: 1,
      integer: true,
      choices: [
        { label: '低温', value: 0 },
        { label: '常温', value: 1 },
        { label: '高温', value: 2 },
      ],
    },
    {
      key: 'resistance',
      label: '常温阻值',
      unit: 'Ω',
      min: 0.1,
      max: 100000,
      step: 0.1,
      presets: [
        { label: '5Ω', value: 5 },
        { label: '10Ω', value: 10 },
        { label: '20Ω', value: 20 },
        { label: '50Ω', value: 50 },
      ],
    },
  ],
  photoresistor: [
    {
      key: 'setting',
      label: '光照',
      unit: '',
      min: 0,
      max: 2,
      step: 1,
      integer: true,
      choices: [
        { label: '弱光', value: 0 },
        { label: '中等光照', value: 1 },
        { label: '强光', value: 2 },
      ],
    },
    {
      key: 'resistance',
      label: '中光阻值',
      unit: 'Ω',
      min: 0.1,
      max: 100000,
      step: 0.1,
      presets: [
        { label: '5Ω', value: 5 },
        { label: '10Ω', value: 10 },
        { label: '20Ω', value: 20 },
        { label: '50Ω', value: 50 },
      ],
    },
  ],
  fuse: [
    {
      key: 'maxCurrent',
      label: '额定熔断电流',
      unit: 'A',
      min: 0.1,
      max: 50,
      step: 0.1,
      sliderMin: 0.1,
      sliderMax: 10,
      sliderStep: 0.1,
      presets: [
        { label: '0.5A', value: 0.5 },
        { label: '1A', value: 1 },
        { label: '2A', value: 2 },
        { label: '5A', value: 5 },
        { label: '10A', value: 10 },
      ],
    },
  ],
  capacitor: [
    {
      key: 'capacitance',
      label: '电容量 C',
      unit: 'μF',
      min: 0.1,
      max: 100000,
      step: 1,
      presets: [
        { label: '10μF', value: 10 },
        { label: '100μF', value: 100 },
        { label: '470μF', value: 470 },
        { label: '1000μF', value: 1000 },
      ],
    },
  ],
  inductor: [
    {
      key: 'inductance',
      label: '电感量 L',
      unit: 'mH',
      min: 0.1,
      max: 10000,
      step: 0.5,
      advanced: true,
    },
    {
      key: 'resistance',
      label: '绕组电阻',
      unit: 'Ω',
      min: 0,
      max: 1000,
      step: 0.1,
      optionalZeroLabel: '理想线圈 (0 Ω)',
      presets: [
        { label: '理想 0Ω', value: 0 },
        { label: '2Ω', value: 2 },
        { label: '5Ω', value: 5 },
        { label: '10Ω', value: 10 },
      ],
    },
  ],
  transformer: [
    {
      key: 'primaryTurns',
      label: '原线圈匝数 n₁',
      unit: '匝',
      min: 1,
      max: 10000,
      step: 1,
      integer: true,
      presets: [
        { label: '100匝', value: 100 },
        { label: '200匝', value: 200 },
        { label: '400匝', value: 400 },
      ],
    },
    {
      key: 'secondaryTurns',
      label: '副线圈匝数 n₂',
      unit: '匝',
      min: 1,
      max: 10000,
      step: 1,
      integer: true,
      presets: [
        { label: '50匝', value: 50 },
        { label: '100匝', value: 100 },
        { label: '200匝', value: 200 },
      ],
    },
  ],
  led: [
    {
      key: 'resistance',
      label: '等效电阻',
      unit: 'Ω',
      min: 0.1,
      max: 10000,
      step: 0.1,
    },
    {
      key: 'ratedVoltage',
      label: '额定电压',
      unit: 'V',
      min: 1,
      max: 12,
      step: 0.1,
    },
  ],
  relay: [
    {
      key: 'resistance',
      label: '线圈电阻',
      unit: 'Ω',
      min: 0.1,
      max: 10000,
      step: 0.1,
    },
  ],
}

const APPLIANCE_SPECS: ParamFieldSpec[] = [
  {
    key: 'ratedPower',
    label: '额定功率 P',
    unit: 'W',
    min: 1,
    max: 10000,
    step: 10,
  },
  {
    key: 'ratedVoltage',
    label: '额定电压 U',
    unit: 'V',
    min: 12,
    max: 380,
    step: 1,
    presets: [
      { label: '110V', value: 110 },
      { label: '220V', value: 220 },
    ],
  },
]

const APPLIANCE_KINDS = new Set<Kind>(['microwave', 'fridge', 'tv', 'fan', 'washer'])

/** A bench DC supply and a battery share the same two-terminal electrical model. */
export function usesBenchSupply(source: Pick<Piece, 'kind' | 'params' | 'sourceSymbol'>, parts: readonly Piece[]): boolean {
  if (source.kind === 'cell' && source.sourceSymbol) {
    return source.sourceSymbol === 'dc'
  }
  return source.kind === 'cell' && (
    (resolvedParams(source).voltage ?? 0) > 12 ||
    parts.some((p) => APPLIANCE_KINDS.has(p.kind) || (p.params?.ratedVoltage ?? 0) > 12)
  )
}

export function displayPartName(part: Piece, parts: readonly Piece[]): string {
  return part.name === '电池' && usesBenchSupply(part, parts) ? '直流电源' : part.name
}

export const LAMP_SPEC_PRESETS: readonly {
  label: string
  ratedVoltage: number
  resistance: number
}[] = [
  { label: '2.5V小灯泡', ratedVoltage: 2.5, resistance: 8.3 },
  { label: '3V小灯泡', ratedVoltage: 3, resistance: 10 },
  { label: '3.8V小灯泡', ratedVoltage: 3.8, resistance: 12.7 },
  { label: '6V·3W', ratedVoltage: 6, resistance: 12 },
  { label: '12V·6W', ratedVoltage: 12, resistance: 24 },
  { label: '220V·40W', ratedVoltage: 220, resistance: 1210 },
]

export const defaultParamsFor = (kind: Kind): Readonly<PartParams> => DEFAULTS[kind] ?? {}

export const paramFieldsFor = (kind: Kind): readonly ParamFieldSpec[] =>
  APPLIANCE_KINDS.has(kind) ? APPLIANCE_SPECS : (FIELD_SPECS[kind] ?? [])

export function resolvedParams(p: Pick<Piece, 'kind' | 'params'>): Readonly<PartParams> {
  return { ...defaultParamsFor(p.kind), ...p.params }
}

const VALIDATORS: Record<
  keyof PartParams,
  (kind: Kind, value: unknown) => { clear?: true; value?: number | MeterRange }
> = {
  voltage: (kind, value) => {
    const [min, max] = kind === 'ac' ? [1, 380] : [0.5, 380]
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
      throw new Error(`电压参数必须在 ${min} 至 ${max} V 之间`)
    }
    return { value: roundParam(value) }
  },
  frequency: (_kind, value) => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 1 || value > 1000) {
      throw new Error('频率必须在 1 至 1000 Hz 之间')
    }
    return { value: roundParam(value) }
  },
  resistance: (kind, value) => {
    if (kind === 'inductor') {
      if (value === 0) {
        return { value: 0 }
      }
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1000) {
        throw new Error('线圈绕组电阻必须在 0 至 1000 Ω 之间')
      }
      return { value: roundParam(value) }
    }
    const max = kind === 'resistor' || kind === 'thermistor' || kind === 'photoresistor' ? 100000 : 10000
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0.1 || value > max) {
      throw new Error(`阻值必须在 0.1 至 ${max} Ω 之间`)
    }
    return { value: roundParam(value) }
  },
  internalResistance: (kind, value) => {
    if (kind === 'voltmeter') {
      if (value === 0) {
        return { clear: true }
      }
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 100 || value > 1000000) {
        throw new Error('电压表内阻为 0（理想无穷大）或 100 至 1000000 Ω')
      }
      return { value: roundParam(value) }
    }
    const max = kind === 'cell' ? 50 : 100
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max) {
      throw new Error(`内阻必须在 0 至 ${max} Ω 之间`)
    }
    return { value: roundParam(value) }
  },
  maxResistance: (_kind, value) => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 1 || value > 10000) {
      throw new Error('滑动变阻器最大阻值必须在 1 至 10000 Ω 之间')
    }
    return { value: roundParam(value) }
  },
  ratedVoltage: (kind, value) => {
    const [min, max] =
      kind === 'led' ? [1, 12] : APPLIANCE_KINDS.has(kind) ? [12, 380] : [0.5, 250]
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
      throw new Error(`额定电压必须在 ${min} 至 ${max} V 之间`)
    }
    return { value: roundParam(value) }
  },
  ratedPower: (_kind, value) => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 1 || value > 10000) {
      throw new Error('额定功率必须在 1 至 10000 W 之间')
    }
    return { value: roundParam(value) }
  },
  maxCurrent: (kind, value) => {
    const [min, max, unit] = kind === 'galvanometer' ? [0.05, 500, 'mA'] : [0.1, 50, 'A']
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
      throw new Error(`额定电流必须在 ${min} 至 ${max} ${unit} 之间`)
    }
    return { value: roundParam(value) }
  },
  range: (kind, value) => {
    const allowed = kind === 'ammeter' ? AMMETER_RANGES : VOLTMETER_RANGES
    if (typeof value !== 'string' || !allowed.includes(value as MeterRange)) {
      throw new Error('电表量程选项无效')
    }
    return { value: value as MeterRange }
  },
  capacitance: (_kind, value) => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0.1 || value > 100000) {
      throw new Error('电容量必须在 0.1 至 100000 μF 之间')
    }
    return { value: roundParam(value) }
  },
  inductance: (_kind, value) => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0.1 || value > 10000) {
      throw new Error('电感量必须在 0.1 至 10000 mH 之间')
    }
    return { value: roundParam(value) }
  },
  primaryTurns: (_kind, value) => {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 10000) {
      throw new Error('原线圈匝数必须为 1 至 10000 的整数')
    }
    return { value }
  },
  secondaryTurns: (_kind, value) => {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 10000) {
      throw new Error('副线圈匝数必须为 1 至 10000 的整数')
    }
    return { value }
  },
}

function roundParam(n: number) {
  return Math.round(n * 1000) / 1000
}

function allowedKeysFor(kind: Kind): Set<keyof PartParams> {
  return new Set(Object.keys(DEFAULTS[kind] ?? {}) as (keyof PartParams)[])
}

export function sanitizePartParams(
  kind: Kind,
  raw: unknown,
  existing?: PartParams
): PartParams | undefined {
  if (raw === undefined) {
    return existing
  }
  if (raw === null) {
    return undefined
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('元件参数格式无效')
  }
  const allowed = allowedKeysFor(kind)
  if (!allowed.size) {
    if (Object.keys(raw).length === 0) {
      return undefined
    }
    throw new Error('该元件不支持参数设置')
  }
  // Voltmeter internalResistance defaults to undefined (ideal ∞) yet is an allowed key.
  if (kind === 'voltmeter') {
    allowed.add('internalResistance')
  }
  const map = new Map<string, number | MeterRange>(
    existing
      ? (Object.entries(existing).filter(([, v]) => v !== undefined) as [
          string,
          number | MeterRange,
        ][])
      : []
  )
  for (const [key, val] of Object.entries(raw)) {
    if (!allowed.has(key as keyof PartParams)) {
      throw new Error(`元件类型 ${kind} 不支持参数 ${key}`)
    }
    const k = key as keyof PartParams
    if (val === undefined || val === null) {
      map.delete(k)
      continue
    }
    const checked = VALIDATORS[k](kind, val)
    if (checked.clear) {
      map.delete(k)
    } else if (checked.value !== undefined) {
      map.set(k, checked.value)
    }
  }
  return map.size ? (Object.fromEntries(map) as PartParams) : undefined
}

export function effectiveResistance(p: Pick<Piece, 'kind' | 'setting' | 'params'>): number | undefined {
  const params = resolvedParams(p)
  if (APPLIANCE_KINDS.has(p.kind)) {
    const ratedV = params.ratedVoltage ?? 220
    const ratedP = params.ratedPower ?? 100
    return (ratedV * ratedV) / ratedP
  }
  if (p.kind === 'resistanceBox') {
    return p.setting ?? 10
  }
  if (p.kind === 'thermistor' || p.kind === 'photoresistor') {
    const baseR = params.resistance ?? 10
    return baseR * 2 ** (1 - (p.setting ?? 1))
  }
  if (p.kind === 'inductor') {
    return params.resistance && params.resistance > 0 ? params.resistance : undefined
  }
  if (
    p.kind === 'lamp' ||
    p.kind === 'resistor' ||
    p.kind === 'motor' ||
    p.kind === 'buzzer' ||
    p.kind === 'led' ||
    p.kind === 'galvanometer' ||
    p.kind === 'relay'
  ) {
    return params.resistance ?? 10
  }
  return undefined
}

export function formatNum(n: number, maxDecimals = 2): string {
  if (!Number.isFinite(n)) {
    return '0'
  }
  const factor = 10 ** maxDecimals
  const rounded = Math.round(n * factor) / factor
  return Math.abs(rounded) < 1e-9 ? '0' : String(rounded)
}

export function formatCurrent(amps: number): string {
  const abs = Math.abs(amps)
  if (abs < 1e-6) {
    return '0 A'
  }
  if (abs < 0.01) {
    return `${formatNum(amps * 1000, 2)} mA`
  }
  return `${formatNum(amps, abs < 1 ? 3 : 2)} A`
}

export function formatVoltage(volts: number): string {
  if (Math.abs(volts) < 1e-6) {
    return '0 V'
  }
  return `${formatNum(volts, Math.abs(volts) < 1 ? 3 : 2)} V`
}

export function formatResistance(ohms: number): string {
  if (ohms >= 1000 && ohms % 1000 === 0) {
    return `${ohms / 1000}kΩ`
  }
  return `${formatNum(ohms, ohms < 10 ? 2 : 1)}Ω`
}

export function formatPower(watts: number): string {
  if (Math.abs(watts) < 1e-6) {
    return '0 W'
  }
  return `${formatNum(watts, Math.abs(watts) < 1 ? 3 : 2)} W`
}

export function hasCustomParams(p: Pick<Piece, 'kind' | 'setting' | 'params'>): boolean {
  const defaults = defaultParamsFor(p.kind)
  if (p.params) {
    for (const [k, v] of Object.entries(p.params)) {
      if (v !== undefined && v !== defaults[k as keyof PartParams]) {
        return true
      }
    }
  }
  if (p.setting !== undefined) {
    const initial =
      p.kind === 'rheostat'
        ? 50
        : p.kind === 'resistanceBox'
          ? 10
          : p.kind === 'thermistor' || p.kind === 'photoresistor'
            ? 1
            : undefined
    if (initial !== undefined && p.setting !== initial) {
      return true
    }
  }
  return false
}

export function partSummaryTag(p: Pick<Piece, 'kind' | 'setting' | 'params'>): string | undefined {
  const resolved = resolvedParams(p)
  switch (p.kind) {
    case 'cell':
      return `${formatNum(resolved.voltage ?? 3)}V${resolved.internalResistance ? `/${formatResistance(resolved.internalResistance)}` : ''}`
    case 'ac':
      return `${formatNum(resolved.voltage ?? 220)}V`
    case 'lamp':
      return `${formatResistance(resolved.resistance ?? 10)}·${formatNum(resolved.ratedVoltage ?? 3)}V`
    case 'resistor':
    case 'motor':
    case 'buzzer':
    case 'led':
    case 'relay':
      return formatResistance(resolved.resistance ?? 10)
    case 'rheostat': {
      const maxR = resolved.maxResistance ?? 20
      const leftR = (maxR * (p.setting ?? 50)) / 100
      return `${formatNum(leftR, 1)}/${formatResistance(maxR)}`
    }
    case 'resistanceBox':
      return formatResistance(p.setting ?? 10)
    case 'thermistor':
    case 'photoresistor': {
      const r = effectiveResistance(p) ?? 10
      return formatResistance(r)
    }
    case 'ammeter':
      return resolved.range && resolved.range !== 'auto'
        ? `0-${resolved.range}A`
        : resolved.internalResistance
          ? `r=${formatResistance(resolved.internalResistance)}`
          : undefined
    case 'voltmeter':
      return resolved.range && resolved.range !== 'auto'
        ? `0-${resolved.range}V`
        : resolved.internalResistance
          ? `Rv=${formatResistance(resolved.internalResistance)}`
          : undefined
    case 'galvanometer':
      return `${formatNum(resolved.maxCurrent ?? 3)}mA`
    case 'fuse':
      return `${formatNum(resolved.maxCurrent ?? 1)}A`
    case 'capacitor':
      return `${formatNum(resolved.capacitance ?? 100)}μF`
    case 'inductor':
      return resolved.resistance && resolved.resistance > 0
        ? formatResistance(resolved.resistance)
        : `${formatNum(resolved.inductance ?? 10)}mH`
    case 'transformer':
      return `${resolved.primaryTurns ?? 200}:${resolved.secondaryTurns ?? 100}`
    case 'microwave':
    case 'fridge':
    case 'tv':
    case 'fan':
    case 'washer':
      return `${formatNum(resolved.ratedPower ?? 100)}W`
    default:
      return undefined
  }
}
