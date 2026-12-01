import type { ApplianceId, SwitchPosition } from './contract.js'
import type { Topology } from './circuits.js'

export type Load = { name: string; kind: 'lamp' | ApplianceId }
export type PartKind = Load['kind'] | 'cell' | 'ac' | 'switch'
export type Part = { id: string; kind: PartKind; name: string; index: number }
export type Point = { x: number; y: number }

export const VIEW_WIDTH = 460
export const VIEW_GAP = 26
export const LEFT_RAIL = 30
export const RIGHT_RAIL = 430
export const PIN = 38
export const rowY = (row: number) => 85 + row * 98

export function circuitRows(
  loads: Load[],
  topology: Topology,
  household: boolean,
  switches: SwitchPosition
): Part[][] {
  const supply: Part[] = [
    { id: 'E', kind: household ? 'ac' : 'cell', name: household ? '交流电源' : '电池', index: -1 },
  ]
  if (switches !== 'branches') {
    supply.unshift({ id: 'S', kind: 'switch', name: 'S 总开关', index: -1 })
  }
  const devices = loads.map(({ name, kind }, index) => ({ id: 'load-' + index, kind, name, index }))
  if (topology === 'series') {
    return [supply, devices]
  }
  return [
    supply,
    ...devices.map((device): Part[] =>
      switches !== 'main'
        ? [
            {
              id: 'S' + (device.index + 1),
              kind: 'switch',
              name: 'S' + (device.index + 1),
              index: device.index,
            },
            device,
          ]
        : [device]
    ),
  ]
}

export function partPosition(row: number, column: number, count: number, offset?: Point): Point {
  const baseX = count === 1 ? 230 : column === 0 ? 135 : 325
  return { x: baseX + (offset?.x ?? 0), y: rowY(row) + (offset?.y ?? 0) }
}

export function limitOffset(offset: Point, home: Point, lastRow: number): Point {
  return {
    x: Math.max(LEFT_RAIL + PIN + 12 - home.x, Math.min(RIGHT_RAIL - PIN - 12 - home.x, offset.x)),
    y: Math.max(65 - home.y, Math.min(rowY(lastRow) + 8 - home.y, offset.y)),
  }
}

function wireBetween(from: Point, to: Point): string {
  const start = `M${from.x} ${from.y}`
  if (to.x >= from.x) {
    return `${start} H${(from.x + to.x) / 2} V${to.y} H${to.x}`
  }
  // 交换元件的左右位置后，导线仍从原端子引出，并绕过元件本体。
  const clearY = Math.abs(from.y - to.y) > 80 ? (from.y + to.y) / 2 : Math.min(from.y, to.y) - 38
  return `${start} h8 V${clearY} H${to.x - 8} V${to.y} H${to.x}`
}

export function rowWire(points: Point[], y: number): string {
  let from = { x: LEFT_RAIL, y }
  const wires: string[] = []
  for (const point of points) {
    wires.push(wireBetween(from, { x: point.x - PIN, y: point.y }))
    from = { x: point.x + PIN, y: point.y }
  }
  wires.push(wireBetween(from, { x: RIGHT_RAIL, y }))
  return wires.join(' ')
}
