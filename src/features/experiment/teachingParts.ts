import { PIN, type Point } from './board.js'

export const teachingNames = {
  resistor: '定值电阻',
  resistanceBox: '电阻箱',
  buzzer: '蜂鸣器',
  rheostat: '滑动变阻器',
  ammeter: '电流表',
  voltmeter: '电压表',
  galvanometer: '灵敏电流计',
  motor: '电动机',
  capacitor: '电容器',
  inductor: '线圈',
  transformer: '变压器',
  diode: '二极管',
  led: '发光二极管',
  thermistor: '热敏电阻',
  photoresistor: '光敏电阻',
  fuse: '熔断器',
  changeover: '单刀双掷开关',
  relay: '电磁继电器',
  earth: '保护接地',
} as const
export type TeachingKind = keyof typeof teachingNames
export const isTeachingPart = (kind: string): kind is TeachingKind =>
  Object.hasOwn(teachingNames, kind)
export const isDiode = (kind: string) => kind === 'diode' || kind === 'led'
export function diagramOnly(parts: { kind: string }[]) {
  const dc = parts.some((p) => p.kind === 'cell')
  return (
    parts.filter((p) => p.kind === 'ac' || p.kind === 'cell').length > 1 ||
    parts.some((p) => p.kind === 'transformer' || p.kind === 'relay') ||
    parts.filter((p) => isDiode(p.kind)).length > 1 ||
    (!dc && parts.some((p) => isDiode(p.kind) || p.kind === 'inductor' || p.kind === 'capacitor'))
  )
}

type Adjustment = { name: string; unit: string; initial: number; max: number; choices?: string[] }
const adjustments: Partial<Record<TeachingKind, Adjustment>> = {
  resistanceBox: { name: '电阻箱阻值', unit: 'Ω', initial: 10, max: 9999 },
  rheostat: { name: '滑片位置（从 a 端起）', unit: '%', initial: 50, max: 100 },
  thermistor: {
    name: '温度（负温度系数）',
    unit: '',
    initial: 1,
    max: 2,
    choices: ['低温', '常温', '高温'],
  },
  photoresistor: {
    name: '光照',
    unit: '',
    initial: 1,
    max: 2,
    choices: ['弱光', '中等光照', '强光'],
  },
}
export const adjustmentFor = (kind: string) =>
  isTeachingPart(kind) ? adjustments[kind] : undefined
const left = { x: -PIN, y: 0 },
  right = { x: PIN, y: 0 }
const sides = (x: number, y: number): Point => ({ x, y })
const two = [left, right]
export const RHEOSTAT_WIPER_Y = -42
const offsets: Record<string, Point[]> = {
  junction: [{ x: 0, y: 0 }],
  earth: [left],
  rheostat: [left, right, sides(-PIN, RHEOSTAT_WIPER_Y), sides(PIN, RHEOSTAT_WIPER_Y)],
  changeover: [left, sides(PIN, -14), sides(PIN, 14)],
  transformer: [sides(-PIN, -16), sides(-PIN, 16), sides(PIN, -16), sides(PIN, 16)],
  relay: [sides(-PIN, -14), sides(-PIN, 14), right, sides(PIN, -18), sides(PIN, 18)],
}
export const portsFor = (kind: string, rotation?: 270, flipped = false): Point[] => {
  const ports = offsets[kind] ?? two
  if (!flipped && !rotation) {
    return ports
  }
  return ports.map(({ x, y }) => {
    const localX = flipped ? -x : x
    return rotation === 270 ? { x: y, y: -localX } : { x: localX, y }
  })
}
