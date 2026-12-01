import { applyEdits, type CircuitGraph, type Edit } from './editorGraph.js'
import { inspectCircuit, wireNodeGroups } from './inspectCircuit.js'
import { terminalNames } from './terminalCircuit.js'

const numeric = ['voltage', 'current', 'power', 'signedVoltage', 'signedCurrent'] as const
type Quantity = (typeof numeric)[number]
type Status = 'pass' | 'fail' | 'unverified'

export const questionCases = {
  type: 'array',
  minItems: 1,
  maxItems: 16,
  description:
    '按题面独立指定预期。每行从原图初态开始，在副本上切换状态。题目只给接法时用 pins 检查。',
  items: {
    type: 'object',
    required: ['label', 'checks'],
    properties: {
      label: { type: 'string' },
      states: {
        type: 'array',
        items: {
          type: 'object',
          required: ['id'],
          properties: {
            id: { type: 'string' },
            closed: { type: 'boolean', description: '双掷开关 true 接 b、false 接 c' },
            setting: { type: 'integer', description: '滑片位置从 A 端起计 0–100' },
          },
        },
      },
      checks: {
        type: 'array',
        minItems: 1,
        maxItems: 24,
        items: {
          type: 'object',
          properties: {
            pins: { type: 'array', minItems: 2, maxItems: 2, items: { type: 'string' } },
            connected: { type: 'boolean', description: '两端仅经导线和接点相连，跨过元件不算' },
            id: { type: 'string' },
            quantity: { type: 'string', enum: [...numeric, 'live', 'meterResistance'] },
            ammeter: {
              type: 'string',
              description: 'meterResistance 时 id 是电压表，ammeter 是电流表，计算 U/I（Ω）',
            },
            expected: {
              description:
                'live 用布尔值，其余用 SI 数值。signedVoltage、signedCurrent 可检验反接。',
            },
            tolerance: {
              type: 'number',
              minimum: 0,
              description: '可指定绝对误差。默认取 1e-6 与预期绝对值的 1e-5 中的较大值。',
            },
          },
        },
      },
    },
  },
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function overall(items: { status: Status }[]): Status {
  if (items.some((item) => item.status === 'fail')) {
    return 'fail'
  }
  return items.some((item) => item.status === 'unverified') ? 'unverified' : 'pass'
}

export function verifyQuestion(graph: CircuitGraph, cases: unknown) {
  if (!Array.isArray(cases) || !cases.length || cases.length > 16) {
    throw new Error('cases 需要 1–16 个验图状态')
  }
  const names = terminalNames(graph.parts)
  const groups = wireNodeGroups(graph)
  const parts = new Map(graph.parts.map((p) => [p.id, p]))
  const rows = cases.map((row: unknown) => {
    if (
      !object(row) ||
      typeof row.label !== 'string' ||
      !row.label.trim() ||
      row.label.length > 100 ||
      !Array.isArray(row.checks) ||
      !row.checks.length ||
      row.checks.length > 24
    ) {
      throw new Error('每个验图状态需要 label 和 1–24 个 checks')
    }
    const states = row.states === undefined ? [] : row.states
    if (!Array.isArray(states) || states.length > 80) {
      throw new Error('states 应为最多 80 项的数组')
    }
    const seen = new Set<string>()
    const edits: Edit[] = states.map((s: unknown) => {
      if (
        !object(s) ||
        typeof s.id !== 'string' ||
        seen.has(s.id) ||
        !parts.has(s.id) ||
        (s.closed === undefined) === (s.setting === undefined)
      ) {
        throw new Error('状态元件重复、未知或未指定唯一的 closed/setting')
      }
      seen.add(s.id)
      if (typeof s.closed === 'boolean') {
        return { op: 'set', id: s.id, closed: s.closed }
      }
      if (typeof s.setting === 'number') {
        return { op: 'adjust', id: s.id, value: s.setting }
      }
      throw new Error(s.id + ' 的 closed/setting 类型错误')
    })
    const result = inspectCircuit(edits.length ? applyEdits(graph, edits) : graph)
    const checks = row.checks.map((c: unknown) => {
      if (!object(c)) {
        throw new Error('验图项必须为对象')
      }
      let actual: number | boolean | undefined
      let expected: unknown
      let reason = '该状态下求解器没有可用读数'
      if (c.pins !== undefined || c.connected !== undefined) {
        if (
          !Array.isArray(c.pins) ||
          c.pins.length !== 2 ||
          typeof c.connected !== 'boolean' ||
          ['id', 'quantity', 'expected', 'ammeter', 'tolerance'].some((key) => key in c)
        ) {
          throw new Error('接线检查需要两个 pins 和布尔值 connected')
        }
        const [left, right] = c.pins.map((pin) => {
          const name = names.get(pin)
          if (!name) {
            throw new Error('验图端子未知 ' + pin)
          }
          // Both upper binding posts serve the moving contact. Literal c/d still name a physical post.
          return pin.endsWith('.wiper') ? [name, name.slice(0, -1) + 'd'] : [name]
        })
        actual = left.some((a) => right.some((b) => groups.get(a) === groups.get(b)))
        expected = c.connected
      } else {
        if (typeof c.id !== 'string' || !parts.has(c.id)) {
          throw new Error('验图元件未知 ' + c.id)
        }
        expected = c.expected
        if (c.quantity === 'live' ? typeof expected !== 'boolean' : !Number.isFinite(expected)) {
          throw new Error('验图预期值类型错误')
        }
        const metric = result.metrics.get(c.id)
        if (c.quantity === 'meterResistance') {
          if (
            parts.get(c.id)?.kind !== 'voltmeter' ||
            typeof c.ammeter !== 'string' ||
            parts.get(c.ammeter)?.kind !== 'ammeter'
          ) {
            throw new Error('测量电阻需要指定电压表 id 和电流表 ammeter')
          }
          const ammeter = result.metrics.get(c.ammeter)
          const amps = ammeter?.signedCurrent
          if (amps === 0) {
            reason = '电流表示数为零，U/I 无定义'
          }
          if (ammeter?.overloaded || metric?.overloaded) {
            reason = '电表超量程，无法用表的示数测电阻'
          } else if (amps !== undefined && amps !== 0 && metric?.signedVoltage !== undefined) {
            actual = metric.signedVoltage / amps
          }
        } else if (c.quantity === 'live') {
          if (!result.schematic.has(c.id) && metric) {
            actual = result.live.has(c.id)
          }
        } else if (numeric.includes(c.quantity as Quantity)) {
          actual = metric?.[c.quantity as Quantity]
        } else {
          throw new Error('未知验图量 ' + c.quantity)
        }
        if (result.schematic.has(c.id)) {
          actual = undefined
          reason = '该元件所在回路仅支持示意图'
        }
      }
      const tolerance =
        c.tolerance === undefined
          ? Math.max(1e-6, typeof expected === 'number' ? Math.abs(expected) * 1e-5 : 0)
          : c.tolerance
      if (typeof tolerance !== 'number' || !Number.isFinite(tolerance) || tolerance < 0) {
        throw new Error('tolerance 需要非负有限数')
      }
      if (actual === undefined || (typeof actual === 'number' && !Number.isFinite(actual))) {
        return { ...c, expected, actual: null, status: 'unverified' as const, reason }
      }
      const ok =
        typeof expected === 'number' && typeof actual === 'number'
          ? Math.abs(expected - actual) <= tolerance
          : expected === actual
      return { ...c, expected, actual, status: ok ? ('pass' as const) : ('fail' as const) }
    })
    return { label: row.label, states, checks, status: overall(checks) }
  })
  return { status: overall(rows), cases: rows }
}
