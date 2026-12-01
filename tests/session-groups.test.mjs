import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

const sourceRoot = new URL('../src/', import.meta.url).href
const resolver = registerHooks({
  resolve(id, context, next) {
    if (context.parentURL?.startsWith(sourceRoot) && id.startsWith('.') && id.endsWith('.js')) {
      return next(id.slice(0, -3) + '.ts', context)
    }
    return next(id, context)
  },
})

const { groupSessions } = await import('../src/services/chat/sessionGroups.ts')
const { toSessionSummary } = await import('../src/services/chat/types.ts')
resolver.deregister()

const NOW = new Date('2026-11-29T12:00:00+08:00').getTime()

const sampleSessions = [
  { id: '1', title: '电压表测L2电压', createdAt: NOW - 1000, updatedAt: NOW - 1000 },
  { id: '2', title: '电压表测L1选B', createdAt: NOW - 2000, updatedAt: NOW - 2000 },
  { id: '3', title: '串联电路例题解答', createdAt: NOW - 3000, updatedAt: NOW - 3000 },
  { id: '4', title: '并联电路电流特点', createdAt: NOW - 4000, updatedAt: NOW - 4000 },
  { id: '5', title: '自由搭建', createdAt: NOW - 86_400_000, updatedAt: NOW - 86_400_000 },
  { id: '6', title: '未命名话题', createdAt: NOW - 5 * 86_400_000, updatedAt: NOW - 5 * 86_400_000 },
]

test('groupSessions by type classifies sample titles without dumping them into 其他记录 and puts fallback last', () => {
  const groups = groupSessions(sampleSessions, NOW, undefined, 'type')
  const byKey = Object.fromEntries(groups.map((g) => [g.key, g.sessions.map((s) => s.title)]))

  assert.deepEqual(byKey.historyProblemSolving, ['电压表测L2电压', '电压表测L1选B', '串联电路例题解答'])
  assert.deepEqual(byKey.historyInquiry, ['并联电路电流特点'])
  assert.deepEqual(byKey.historyBuilding, ['自由搭建'])
  assert.deepEqual(byKey.historyOther, ['未命名话题'])
  assert.equal(groups.at(-1)?.key, 'historyOther')
  assert.ok(groups.every((g) => Boolean(g.tone)))
})

test('groupSessions by topic groups measurement, parallel, series, and basic circuits accurately', () => {
  const groups = groupSessions(sampleSessions, NOW, undefined, 'topic')
  const byKey = Object.fromEntries(groups.map((g) => [g.key, g.sessions.map((s) => s.title)]))

  assert.deepEqual(byKey.historyMeasurement, ['电压表测L2电压', '电压表测L1选B'])
  assert.deepEqual(byKey.historyParallel, ['并联电路电流特点'])
  assert.deepEqual(byKey.historySeries, ['串联电路例题解答'])
  assert.deepEqual(byKey.historyBasicCircuit, ['自由搭建'])
  assert.deepEqual(byKey.historyOtherTopic, ['未命名话题'])
  assert.equal(groups.at(-1)?.key, 'historyOtherTopic')
})

test('groupSessions by time preserves timeline labels and tones', () => {
  const groups = groupSessions(sampleSessions, NOW, undefined, 'time')
  assert.deepEqual(
    groups.map((g) => g.key),
    [
      'sessionHistoryTimelineLabelToday',
      'sessionHistoryTimelineLabelYesterday',
      'sessionHistoryTimelineLabel7days',
    ]
  )
  assert.ok(groups.every((g) => Boolean(g.tone)))
})

test('toSessionSummary infers activityKind and topicHint from Session messages and workspace', () => {
  const summary = toSessionSummary({
    id: 's-infer',
    title: '拍照核对',
    createdAt: NOW,
    updatedAt: NOW,
    messages: [
      {
        id: 'u1',
        role: 'user',
        content: '帮我看看这个实物图',
        files: [],
        createdAt: NOW,
        realLab: {
          symptom: 'all_off',
          photoFileId: 'f1',
          photoName: 'bench.jpg',
        },
      },
      {
        id: 'a1',
        role: 'assistant',
        createdAt: NOW,
        model: 'deepseek-flash',
        prefix: false,
        status: 'done',
        blocks: [],
        workspace: {
          active: 0,
          version: 1,
          graphs: [
            {
              title: '两盏灯并联',
              checked: false,
              parts: [{ id: 'V', kind: 'voltmeter', name: '电压表', x: 100, y: 100, closed: true }],
              wires: [],
            },
          ],
        },
      },
    ],
  })

  assert.equal(summary.activityKind, 'realLab')
  assert.match(summary.topicHint ?? '', /两盏灯并联/)
  assert.match(summary.topicHint ?? '', /电压表/)

  const byType = groupSessions([summary], NOW, undefined, 'type')
  assert.equal(byType[0]?.key, 'historyRealLab')

  const byTopic = groupSessions([summary], NOW, undefined, 'topic')
  assert.equal(byTopic[0]?.key, 'historyMeasurement')
})
