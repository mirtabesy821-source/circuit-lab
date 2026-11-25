import { PIN, type Point } from './board.js'

export const teachingNames = {
  resistor: '定值电阻',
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
export const diagramOnly = (parts: { kind: string }[]) =>
  parts.filter((p) => p.kind === 'ac' || p.kind === 'cell').length > 1 ||
  parts.some((p) => isTeachingPart(p.kind) && p.kind !== 'resistor' && p.kind !== 'changeover')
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
export const portsFor = (kind: string, rotation?: 270): Point[] => {
  const ports = offsets[kind] ?? two
  return rotation === 270 ? ports.map(({ x, y }) => ({ x: y, y: -x })) : ports
}
