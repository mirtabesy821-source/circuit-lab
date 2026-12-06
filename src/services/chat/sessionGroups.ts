import { translate, type TranslationKey } from '../../i18n/index.js'
import type { Locale } from '../settings.js'
import type { SessionActivityKind, SessionSummary } from './types.js'

const DAY = 86_400_000

// Local calendar days can be 23 or 25 hours apart when the clock changes.
const calendarDay = (date: Date) =>
  Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY

export type HistoryGrouping = 'time' | 'type' | 'topic'
export type GroupTone = 'blue' | 'teal' | 'purple' | 'amber' | 'green' | 'rose' | 'slate'
export type SessionGroup = {
  key: string
  label: string
  tone: GroupTone
  sessions: SessionSummary[]
}

type TypeRule = {
  key: TranslationKey
  tone: GroupTone
  kind?: SessionActivityKind
  pattern: RegExp
}

type TopicRule = {
  key: TranslationKey
  tone: GroupTone
  pattern: RegExp
}

const typeRules: TypeRule[] = [
  {
    key: 'historyRealLab',
    tone: 'teal',
    kind: 'realLab',
    pattern: /实拍|拍实物|实物排障|实验台|数字孪生|photo lab|real lab/i,
  },
  {
    key: 'historyProblemSolving',
    tone: 'blue',
    kind: 'problem',
    pattern:
      /例题|解答|选[A-D]|解析|讲题|真题|选择题|填空|计算|测.*电压|测.*电流|测.*电阻|问答题|题目|problem|quiz/i,
  },
  {
    key: 'historyDiagnosis',
    tone: 'rose',
    kind: 'diagnosis',
    pattern: /故障|排查|排障|检查|诊断|修复|短路|断路|不亮|烧毁|反接|troubleshoot|fault/i,
  },
  {
    key: 'historyInquiry',
    tone: 'purple',
    kind: 'inquiry',
    pattern: /特点|规律|类比|原理|区别|对比|比较|对照|探究|为什么|盲测|compare|inquiry/i,
  },
  {
    key: 'historyBuilding',
    tone: 'green',
    kind: 'build',
    pattern: /搭建|自由|自建|画|绘|生成|连接|接线|设计|build|draw/i,
  },
]

const topicRules: TopicRule[] = [
  {
    key: 'historyMeasurement',
    tone: 'blue',
    pattern:
      /伏安|测量|测电阻|测.*电压|测.*电流|电流表|电压表|电表|滑动变阻器|变阻器|电阻箱|欧姆|ammeter|voltmeter|rheostat/i,
  },
  {
    key: 'historySeriesParallel',
    tone: 'purple',
    pattern: /混联|串并联|串联.*并联|并联.*串联|series.*parallel|parallel.*series/i,
  },
  {
    key: 'historyParallel',
    tone: 'teal',
    pattern: /并联|支路|分流|parallel/i,
  },
  {
    key: 'historySeries',
    tone: 'green',
    pattern: /串联|分压|series/i,
  },
  {
    key: 'historyContinuity',
    tone: 'rose',
    pattern: /短路|断路|短接|旁路|开路|通断|故障|排查|不亮|short circuit|open circuit/i,
  },
  {
    key: 'historyHousehold',
    tone: 'amber',
    pattern: /家庭|家电|火线|零线|保护接地|微波炉|冰箱|电视|空调|洗衣机|household/i,
  },
  {
    key: 'historyBasicCircuit',
    tone: 'slate',
    pattern: /电路|水路|开关|灯泡|电源|自由搭建|自建|搭建|回路|circuit/i,
  },
]

/** 分组：按时间 / 按知识点 / 按类型 */
export const groupSessions = (
  sessions: SessionSummary[],
  now: number,
  t = translate,
  mode: HistoryGrouping = 'time',
  locale: Locale = 'zh-CN'
): SessionGroup[] => {
  if (mode === 'type') {
    const order: { key: TranslationKey; tone: GroupTone }[] = [
      ...typeRules.map(({ key, tone }) => ({ key, tone })),
      { key: 'historyOther', tone: 'slate' },
    ]
    const buckets = new Map<TranslationKey, SessionSummary[]>()
    for (const session of sessions) {
      const text = `${session.title} ${session.topicHint ?? ''}`
      const matched =
        (session.activityKind && typeRules.find((r) => r.kind === session.activityKind)) ??
        typeRules.find((r) => r.pattern.test(text))
      const key = matched?.key ?? 'historyOther'
      const bucket = buckets.get(key)
      if (bucket) {
        bucket.push(session)
      } else {
        buckets.set(key, [session])
      }
    }
    return order.flatMap(({ key, tone }) => {
      const items = buckets.get(key)
      return items?.length ? [{ key, label: t(key), tone, sessions: items }] : []
    })
  }

  if (mode === 'topic') {
    const order: { key: TranslationKey; tone: GroupTone }[] = [
      ...topicRules.map(({ key, tone }) => ({ key, tone })),
      { key: 'historyOtherTopic', tone: 'slate' },
    ]
    const buckets = new Map<TranslationKey, SessionSummary[]>()
    for (const session of sessions) {
      const text = `${session.title} ${session.topicHint ?? ''}`
      const matched = topicRules.find((r) => r.pattern.test(text))
      const key = matched?.key ?? 'historyOtherTopic'
      const bucket = buckets.get(key)
      if (bucket) {
        bucket.push(session)
      } else {
        buckets.set(key, [session])
      }
    }
    return order.flatMap(({ key, tone }) => {
      const items = buckets.get(key)
      return items?.length ? [{ key, label: t(key), tone, sessions: items }] : []
    })
  }

  const groups: SessionGroup[] = []
  const today = calendarDay(new Date(now))
  const dates = new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'short', day: 'numeric' })
  for (const session of sessions) {
    const updated = new Date(session.updatedAt)
    const day = calendarDay(updated)
    const groupKey = String(day)
    const last = groups.at(-1)
    if (last?.key === groupKey) {
      last.sessions.push(session)
      continue
    }
    const age = today - day
    const date = dates.format(updated)
    const relative = age === 0 ? t('sessionHistoryTimelineLabelToday') : age === 1 ? t('sessionHistoryTimelineLabelYesterday') : ''
    const tone = age === 0 ? 'blue' : age === 1 ? 'teal' : age < 7 ? 'purple' : age < 30 ? 'amber' : 'slate'
    groups.push({ key: groupKey, label: relative ? `${relative} ${date}` : date, tone, sessions: [session] })
  }
  return groups
}
