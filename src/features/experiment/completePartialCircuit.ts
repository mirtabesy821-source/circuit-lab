import type { Point } from './board.js'
import { isSupply, pairKey, terminals, type CircuitGraph, type Piece, type Wire } from './editorGraph.js'
import { wireNodeGroups } from './inspectCircuit.js'
import { portsFor } from './teachingParts.js'

type PinPosition = Point & { side: number; vertDir: number }

type NodeGroup = {
  id: string
  pins: string[]
  mainPinCount: number
  minX: number
  maxX: number
}

function buildPinPositions(parts: readonly Piece[]): Map<string, PinPosition> {
  const map = new Map<string, PinPosition>()
  for (const part of parts) {
    const ports = portsFor(part.kind, part.rotation, part.flipped)
    terminals(part).forEach((pin, idx) => {
      const offset = ports[idx] ?? { x: 0, y: 0 }
      map.set(pin, {
        x: part.x + offset.x,
        y: part.y + offset.y,
        side: Math.sign(offset.x),
        vertDir: part.rotation === 270 ? Math.sign(offset.y) : 0,
      })
    })
  }
  return map
}

function wireDegrees(wires: readonly Wire[]): Map<string, number> {
  const deg = new Map<string, number>()
  for (const [a, b] of wires) {
    deg.set(a, (deg.get(a) ?? 0) + 1)
    deg.set(b, (deg.get(b) ?? 0) + 1)
  }
  return deg
}

/**
 * Automatically completes a sourceless partial uploaded schematic (such as trial-touch resistance
 * measurement diagrams) with an auxiliary test supply loop and, when a dangling voltmeter probe
 * is present, an auxiliary SPDT trial-touch switch (`changeover`), marking all added parts and
 * wires as auxiliary so the UI can distinguish them from the original problem diagram.
 */
export function completePartialCircuit(graph: CircuitGraph): CircuitGraph {
  const nonJunction = graph.parts.filter((p) => p.kind !== 'junction')
  if (
    graph.parts.some((p) => isSupply(p) || p.auxiliary) ||
    nonJunction.length < 2 ||
    graph.parts.length + 12 > 80
  ) {
    return graph
  }

  let parts = graph.parts.map((p) => ({ ...p }))
  let wires: Wire[] = graph.wires.map(([a, b]) => [a, b])
  const usedIds = new Set(parts.map((p) => p.id))
  const uniqueId = (base: string) => {
    if (!usedIds.has(base)) {
      usedIds.add(base)
      return base
    }
    let idx = 1
    while (usedIds.has(`${base}${idx}`)) {
      idx += 1
    }
    const id = `${base}${idx}`
    usedIds.add(id)
    return id
  }

  const auxWireKeys = new Set(graph.auxiliaryWires ?? [])
  const addAuxJunction = (x: number, y: number): string => {
    const id = uniqueId('Jaux')
    parts.push({ id, kind: 'junction', name: '接线点', x, y, closed: true, auxiliary: true })
    return `${id}.a`
  }
  const addAuxWire = (from: string, to: string) => {
    wires.push([from, to])
    auxWireKeys.add(pairKey(from, to))
  }

  const pinPos = buildPinPositions(parts)
  const degree = wireDegrees(wires)
  const nodeMap = wireNodeGroups({ ...graph, parts, wires })
  const nodeOf = (pin: string) => nodeMap.get(pin) ?? pin

  // Detect optional dangling voltmeter probe (either open pin or ending at a single degree-1 probe junction).
  let probeInfo:
    | {
        voltmeter: Piece
        anchorNode: string
        probePin: string
        probeTipPin: string
        probeNode: string
        probeFromWireIdx?: number
      }
    | undefined

  for (const v of nonJunction.filter((p) => p.kind === 'voltmeter')) {
    const [va, vb] = terminals(v)
    const degA = degree.get(va) ?? 0
    const degB = degree.get(vb) ?? 0
    for (const [anchorPin, candidateProbe] of [
      [va, vb],
      [vb, va],
    ] as const) {
      const anchorDeg = anchorPin === va ? degA : degB
      const probeDeg = candidateProbe === va ? degA : degB
      if (anchorDeg === 0) {
        continue
      }
      if (probeDeg === 0) {
        probeInfo = {
          voltmeter: v,
          anchorNode: nodeOf(anchorPin),
          probePin: candidateProbe,
          probeTipPin: candidateProbe,
          probeNode: nodeOf(candidateProbe),
        }
        break
      }
      if (probeDeg === 1) {
        const wIdx = wires.findIndex(([x, y]) => x === candidateProbe || y === candidateProbe)
        if (wIdx >= 0) {
          const other = wires[wIdx][0] === candidateProbe ? wires[wIdx][1] : wires[wIdx][0]
          const jPart = parts.find((p) => p.kind === 'junction' && `${p.id}.a` === other)
          if (jPart && (degree.get(other) ?? 0) === 1) {
            probeInfo = {
              voltmeter: v,
              anchorNode: nodeOf(anchorPin),
              probePin: candidateProbe,
              probeTipPin: other,
              probeNode: nodeOf(candidateProbe),
              probeFromWireIdx: wIdx,
            }
            break
          }
        }
      }
    }
    if (probeInfo) {
      break
    }
  }

  const mainDevices = nonJunction.filter((p) => p.kind !== 'voltmeter')
  const mainDeviceIds = new Set((mainDevices.length ? mainDevices : nonJunction).map((p) => p.id))
  const mainNodes = new Map<string, { pins: string[]; mainPinCount: number }>()

  for (const p of parts) {
    if (p.kind === 'junction' && probeInfo && nodeOf(`${p.id}.a`) === probeInfo.probeNode) {
      continue
    }
    for (const pin of terminals(p)) {
      const nid = nodeOf(pin)
      if (probeInfo && nid === probeInfo.probeNode) {
        continue
      }
      const hasMain = mainDeviceIds.has(p.id)
      const existing = mainNodes.get(nid)
      if (existing) {
        existing.pins.push(pin)
        if (hasMain) {
          existing.mainPinCount += 1
        }
      } else if (hasMain) {
        mainNodes.set(nid, { pins: [pin], mainPinCount: 1 })
      }
    }
  }

  // Ensure every non-main pin (such as V.a) sharing an already discovered mainNode is also listed in pins.
  for (const p of parts) {
    if (mainDeviceIds.has(p.id)) {
      continue
    }
    for (const pin of terminals(p)) {
      const nid = nodeOf(pin)
      if (probeInfo && nid === probeInfo.probeNode) {
        continue
      }
      const group = mainNodes.get(nid)
      if (group && !group.pins.includes(pin)) {
        group.pins.push(pin)
      }
    }
  }

  const groups: NodeGroup[] = []
  for (const [id, data] of mainNodes) {
    const xs = data.pins.map((pin) => pinPos.get(pin)?.x).filter((v): v is number => v !== undefined)
    if (!xs.length) {
      continue
    }
    groups.push({
      id,
      pins: data.pins,
      mainPinCount: data.mainPinCount,
      minX: Math.min(...xs),
      maxX: Math.max(...xs),
    })
  }
  if (groups.length < 2) {
    return graph
  }

  const singleMainGroups = groups.filter((g) => g.mainPinCount === 1)
  const boundaryCandidates = singleMainGroups.length >= 2 ? singleMainGroups : groups
  const leftNode = boundaryCandidates.reduce((a, b) => (b.minX < a.minX ? b : a))
  const rightCandidates = boundaryCandidates.filter((g) => g.id !== leftNode.id)
  if (!rightCandidates.length) {
    return graph
  }
  const rightNode = rightCandidates.reduce((a, b) => (b.maxX > a.maxX ? b : a))

  const pickExtremePin = (group: NodeGroup, side: 'left' | 'right'): string => {
    return [...group.pins].sort((pa, pb) => {
      const a = pinPos.get(pa) ?? { x: 0, y: 0 }
      const b = pinPos.get(pb) ?? { x: 0, y: 0 }
      if (side === 'left') {
        return a.x - b.x || b.y - a.y
      }
      return b.x - a.x || b.y - a.y
    })[0]
  }

  const pickTopPin = (group: NodeGroup): string => {
    return [...group.pins].sort((pa, pb) => {
      const a = pinPos.get(pa) ?? { x: 0, y: 0 }
      const b = pinPos.get(pb) ?? { x: 0, y: 0 }
      return a.y - b.y || a.x - b.x
    })[0]
  }

  const leftPin = pickExtremePin(leftNode, 'left')
  const rightPin = pickExtremePin(rightNode, 'right')
  const leftPinPos = pinPos.get(leftPin) ?? { x: 0, y: 0, side: -1, vertDir: 0 }
  const rightPinPos = pinPos.get(rightPin) ?? { x: 0, y: 0, side: 1, vertDir: 0 }

  const allDevicePinXs = nonJunction.flatMap((p) =>
    terminals(p)
      .map((pin) => pinPos.get(pin)?.x)
      .filter((x): x is number => x !== undefined)
  )
  const minDevicePinX = Math.min(...allDevicePinXs)
  const maxDevicePinX = Math.max(...allDevicePinXs)
  const maxPartY = Math.max(...nonJunction.map((p) => p.y))

  let leftAuxX = Math.max(26, Math.min(leftPinPos.x, minDevicePinX - 46))
  let rightAuxX = Math.max(rightPinPos.x, maxDevicePinX + 46)

  const resolveOrSplitNodePin = (group: NodeGroup): string => {
    const existingJ = parts.find(
      (p) => p.kind === 'junction' && group.pins.includes(`${p.id}.a`)
    )
    if (existingJ) {
      return `${existingJ.id}.a`
    }
    const groupSet = new Set(group.pins)
    const directIdx = wires.findIndex(([wa, wb]) => groupSet.has(wa) && groupSet.has(wb))
    if (directIdx >= 0 && parts.length < 80) {
      const [wa, wb] = wires[directIdx]
      const pa = pinPos.get(wa) ?? { x: 0, y: 0, side: 0, vertDir: 0 }
      const pb = pinPos.get(wb) ?? { x: 0, y: 0, side: 0, vertDir: 0 }
      const isOrigWire = !auxWireKeys.has(pairKey(wa, wb))
      const mx = Math.round((pa.x + pb.x) / 2)
      const my = Math.round((pa.y + pb.y) / 2)
      let midPin: string
      if (isOrigWire) {
        const jId = uniqueId('Jmid')
        parts.push({ id: jId, kind: 'junction', name: '接线点', x: mx, y: my, closed: true })
        midPin = `${jId}.a`
      } else {
        midPin = addAuxJunction(mx, my)
      }
      wires = [
        ...wires.slice(0, directIdx),
        [wa, midPin],
        [midPin, wb],
        ...wires.slice(directIdx + 1),
      ]
      if (!isOrigWire) {
        auxWireKeys.delete(pairKey(wa, wb))
        auxWireKeys.add(pairKey(wa, midPin))
        auxWireKeys.add(pairKey(midPin, wb))
      }
      pinPos.set(midPin, { x: mx, y: my, side: 0, vertDir: 0 })
      return midPin
    }
    return pickTopPin(group)
  }

  let leftCornerTop: string | undefined
  let rightCornerTop: string | undefined
  const findSlidableStub = (pin: string) =>
    parts.find((p) => p.kind === 'junction' && `${p.id}.a` === pin && (degree.get(pin) ?? 0) === 1)
  const ensureSideTopCorner = (side: 'left' | 'right'): string => {
    if (side === 'left') {
      if (leftCornerTop) {
        return leftCornerTop
      }
      const stub = findSlidableStub(leftPin)
      if (stub && Math.abs(leftPinPos.x - leftAuxX) > 2 && stub.x > leftAuxX && stub.y === leftPinPos.y) {
        stub.x = leftAuxX
        pinPos.set(leftPin, { ...leftPinPos, x: leftAuxX })
        leftCornerTop = leftPin
      } else if (Math.abs(leftPinPos.x - leftAuxX) > 2) {
        leftCornerTop = addAuxJunction(leftAuxX, leftPinPos.y)
        addAuxWire(leftPin, leftCornerTop)
      } else {
        leftCornerTop = leftPin
      }
      return leftCornerTop
    }
    if (rightCornerTop) {
      return rightCornerTop
    }
    const stub = findSlidableStub(rightPin)
    if (stub && Math.abs(rightPinPos.x - rightAuxX) > 2 && stub.x < rightAuxX && stub.y === rightPinPos.y) {
      stub.x = rightAuxX
      pinPos.set(rightPin, { ...rightPinPos, x: rightAuxX })
      rightCornerTop = rightPin
    } else if (Math.abs(rightPinPos.x - rightAuxX) > 2) {
      rightCornerTop = addAuxJunction(rightAuxX, rightPinPos.y)
      addAuxWire(rightPin, rightCornerTop)
    } else {
      rightCornerTop = rightPin
    }
    return rightCornerTop
  }

  // Optional auxiliary changeover switch for dangling voltmeter probe (e.g. trial-touch test circuit).
  if (probeInfo) {
    const v = probeInfo.voltmeter
    const midNodes = groups.filter((g) => g.id !== leftNode.id && g.id !== rightNode.id)
    const anchoredAtBoundary =
      probeInfo.anchorNode === leftNode.id || probeInfo.anchorNode === rightNode.id
    if (anchoredAtBoundary && midNodes.length > 0 && parts.length + 7 <= 80) {
      const targetA = midNodes[0]
      const targetB = probeInfo.anchorNode === leftNode.id ? rightNode : leftNode
      const targetAPin = resolveOrSplitNodePin(targetA)
      const targetAPos = pinPos.get(targetAPin) ?? { x: v.x, y: v.y + 116, side: 0, vertDir: 0 }
      const tipPos = pinPos.get(probeInfo.probeTipPin) ?? { x: v.x + 38, y: v.y, side: 1, vertDir: 0 }
      const sauxY = v.y
      const pointRight = tipPos.x >= v.x
      let sauxX: number
      if (pointRight) {
        sauxX = Math.max(Math.round((targetAPos.x + rightAuxX) / 2), v.x + 144)
        rightAuxX = Math.max(rightAuxX, sauxX + 56)
      } else {
        sauxX = Math.min(Math.round((leftAuxX + targetAPos.x) / 2), v.x - 144)
        leftAuxX = Math.max(26, Math.min(leftAuxX, sauxX - 56))
      }

      const spaceClear = nonJunction.every(
        (p) => Math.abs(p.x - sauxX) >= 96 || Math.abs(p.y - sauxY) >= 70
      )
      if (spaceClear) {
        const sauxId = uniqueId('Saux')
        parts.push({
          id: sauxId,
          kind: 'changeover',
          name: '试触切换',
          x: sauxX,
          y: sauxY,
          rotation: 270,
          flipped: true,
          closed: true,
          auxiliary: true,
        })

        let probeStartPin = probeInfo.probeTipPin
        let probeStartPos = tipPos
        if (probeStartPin === probeInfo.probePin) {
          const probeOutX = tipPos.x + (pointRight ? 34 : -34)
          probeStartPin = addAuxJunction(probeOutX, tipPos.y)
          addAuxWire(probeInfo.probeTipPin, probeStartPin)
          probeStartPos = { x: probeOutX, y: tipPos.y, side: 0, vertDir: 0 }
        }

        const topY = sauxY - 38
        if (Math.abs(probeStartPos.y - topY) > 2 && Math.abs(probeStartPos.x - sauxX) > 2) {
          const jTop = addAuxJunction(probeStartPos.x, topY)
          addAuxWire(probeStartPin, jTop)
          addAuxWire(jTop, `${sauxId}.a`)
        } else {
          addAuxWire(probeStartPin, `${sauxId}.a`)
        }

        const throwY = sauxY + 38
        const isTargetBLeft = targetB.id === leftNode.id
        const targetBX = isTargetBLeft ? leftAuxX : rightAuxX
        const targetAIsLeft = targetAPos.x <= targetBX

        const leftThrowTarget = targetAIsLeft
          ? { pin: targetAPin, x: targetAPos.x, y: targetAPos.y }
          : { pin: ensureSideTopCorner('left'), x: leftAuxX, y: leftPinPos.y }
        const rightThrowTarget = targetAIsLeft
          ? { pin: ensureSideTopCorner(isTargetBLeft ? 'left' : 'right'), x: targetBX, y: isTargetBLeft ? leftPinPos.y : rightPinPos.y }
          : { pin: targetAPin, x: targetAPos.x, y: targetAPos.y }

        const jThrowL = addAuxJunction(leftThrowTarget.x, throwY)
        addAuxWire(`${sauxId}.b`, jThrowL)
        addAuxWire(jThrowL, leftThrowTarget.pin)

        const jThrowR = addAuxJunction(rightThrowTarget.x, throwY)
        addAuxWire(`${sauxId}.c`, jThrowR)
        addAuxWire(jThrowR, rightThrowTarget.pin)
      }
    }
  }

  // Add auxiliary power source loop at bottom row.
  const auxY = maxPartY + 116
  const meters = nonJunction.filter((p) => p.kind === 'ammeter' || p.kind === 'voltmeter')
  const flipSupply =
    meters.length > 0 && meters.filter((m) => Boolean(m.flipped)).length > meters.length / 2
  const eauxId = uniqueId('Eaux')
  const eauxX = Math.round((leftAuxX + rightAuxX) / 2)
  parts.push({
    id: eauxId,
    kind: 'cell',
    name: '辅助电源',
    x: eauxX,
    y: auxY,
    closed: true,
    auxiliary: true,
    ...(flipSupply ? { flipped: true } : {}),
  })

  const topLeft = ensureSideTopCorner('left')
  const topRight = ensureSideTopCorner('right')
  const bottomLeft = addAuxJunction(leftAuxX, auxY)
  const bottomRight = addAuxJunction(rightAuxX, auxY)
  addAuxWire(topLeft, bottomLeft)
  addAuxWire(topRight, bottomRight)
  addAuxWire(bottomLeft, `${eauxId}.${flipSupply ? 'b' : 'a'}`)
  addAuxWire(bottomRight, `${eauxId}.${flipSupply ? 'a' : 'b'}`)

  return {
    ...graph,
    parts,
    wires,
    auxiliaryWires: [...auxWireKeys],
  }
}
