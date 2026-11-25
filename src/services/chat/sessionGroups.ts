import { translate, type TranslationKey } from '../../i18n/index.js'
import { monthKey } from '../../utils/format.js'
import type { SessionSummary } from './types.js'

const DAY = 86_400_000

const startOfDay = (time: number) => new Date(time).setHours(0, 0, 0, 0)

export type HistoryGrouping = 'time' | 'type' | 'topic'
const categories: Record<'type' | 'topic', [RegExp, TranslationKey][]> = {
  type: [
    [/故障|排查|检查|诊断|修复|短路|断路|不亮|troubleshoot|fault/i, 'historyDiagnosis'],
    [/对比|比较|对照|区别|compare/i, 'historyComparison'],
    [/搭建|画|绘|生成|连接|接线|设计|build|draw/i, 'historyBuilding'],
  ],
  topic: [
    [/伏安|测量|测电阻|电流表|电压表|ammeter|voltmeter/i, 'historyMeasurement'],
    [
      /混联|串并联|串联.*并联|并联.*串联|series.*parallel|parallel.*series/i,
      'historySeriesParallel',
    ],
    [/并联|支路|分流|parallel/i, 'historyParallel'],
    [/串联|series/i, 'historySeries'],
    [/短路|断路|短接|旁路|开路|通断|故障|short circuit|open circuit/i, 'historyContinuity'],
    [/家庭|家电|火线|零线|保护接地|household/i, 'historyHousehold'],
  ],
}

/** 分组：今天 / 昨天 / 7 天内 / 30 天内 / 按月 */
export const groupSessions = (
  sessions: SessionSummary[],
  now: number,
  t = translate,
  mode: HistoryGrouping = 'time'
) => {
  if (mode !== 'time') {
    const groups = new Map<TranslationKey, SessionSummary[]>()
    for (const session of sessions) {
      const key =
        categories[mode].find(([pattern]) => pattern.test(session.title))?.[1] ??
        (mode === 'type' ? 'historyOther' : 'historyOtherTopic')
      const group = groups.get(key)
      if (group) {
        group.push(session)
      } else {
        groups.set(key, [session])
      }
    }
    return Array.from(groups, ([key, sessions]) => ({ key, label: t(key), sessions }))
  }
  const groups: { key: string; label: string; sessions: SessionSummary[] }[] = []
  for (const session of sessions) {
    const diff = Math.floor((now - startOfDay(session.updatedAt)) / DAY)
    const key =
      diff <= 0
        ? 'sessionHistoryTimelineLabelToday'
        : diff <= 1
          ? 'sessionHistoryTimelineLabelYesterday'
          : diff < 7
            ? 'sessionHistoryTimelineLabel7days'
            : diff < 30
              ? 'sessionHistoryTimelineLabel30days'
              : null
    const groupKey = key ?? monthKey(session.updatedAt) ?? ''
    const last = groups.at(-1)
    if (last?.key === groupKey) {
      last.sessions.push(session)
    } else {
      groups.push({ key: groupKey, label: key ? t(key) : groupKey, sessions: [session] })
    }
  }
  return groups
}
