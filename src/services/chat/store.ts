import { create } from 'zustand'
import { fromMarkdown } from 'mdast-util-from-markdown'
import type { Nodes } from 'mdast'
import { finishVoiceWorkspace, voiceCommandRule } from '../../features/voiceBoard/command.js'
import { executeCircuitTool, getCircuitClientTools } from '../../features/experiment/circuitTools.js'
import { drawingNets, UploadedCircuits } from '../../features/experiment/uploadedCircuits.js'
import { buildInquirySystemAddendum } from '../../features/experiment/inquiryMode.js'
import {
  buildRealLabSystemAddendum,
  buildRealLabUserMessage,
} from '../../features/experiment/realLab.js'
import { displayPartName } from '../../features/experiment/partParams.js'
import { loadTeachingSkill } from '../../features/experiment/teachingSkill.js'
import {
  applyToolWorkspace,
  completeCanvasReply,
  conversationText,
  getSessionCanvas,
  requestsDrawingClarification,
} from '../../features/experiment/sessionCanvas.js'
import { portsFor, teachingNames } from '../../features/experiment/teachingParts.js'
import { voiceCanvasAction, type VoiceCanvasAction } from '../../features/experiment/voiceCanvasAction.js'
import {
  emptyGraph,
  emptyWorkspace,
  templateWorkspace,
  type CircuitGraph,
  type RealLabSymptom,
  type Wire,
  type Workspace,
} from '../../features/experiment/editorGraph.js'
import { inspectCircuit, wireNodeGroups } from '../../features/experiment/inspectCircuit.js'
import { translate } from '../../i18n/index.js'
import { getAbortReason, throwIfAborted } from '../../utils/abort.js'
import { createId } from '../../utils/id.js'
import { ApiError, streamMessage } from '../api/client.js'
import { isTrialFile, usesHostedTrial } from '../api/hostedTrial.js'
import { streamCustomMessage } from '../api/customProvider.js'
import { uploadedToolStream, UploadedToolFormatError } from '../api/uploadedToolStream.js'
import { PhotoReadingFormatError, photoReadingStream } from '../api/photoReadingStream.js'
import { createPhotoDrawingChecks } from '../photoDrawingCheck.js'
import type {
  AssistantBlockParam,
  ChatModel,
  CreateMessageRequest,
  MessageParam,
  ToolResultBlockParam,
  ToolUseBlockParam,
} from '../api/types.js'
import { extractFileIds, getFileErrorCode, isRetryableApiError, isTransientGenerationError } from '../api/errors.js'
import {
  cancelUpload,
  checkImageFileIds,
  describeUploadError,
  resolveMimeType,
  uploadAttachment,
  useUploads,
} from '../attachments.js'
import { isProviderReady, useSettings } from '../settings.js'
import { appendBranch, getVisibleMessages, normalizeSession, selectVersion } from './branches.js'
import * as db from './db.js'
import { describeReply } from './describe.js'
import {
  clearAllDrafts,
  clearDraft,
  clearSentDraft,
  getDraft,
  prepareDraftMessage,
  setDraftText,
  useDrafts,
} from './drafts.js'
import { createLatestReminder } from './latestReminder.js'
import { localRequestFiles } from './localRequestFiles.js'
import { photoTimeAtSave, timePhotoRound } from './photoTiming.js'
import {
  applyEvent,
  canContinueReply,
  getContextRounds,
  settleReply,
  toRequestMessages,
} from './reply.js'
import {
  toSessionSummary,
  type AssistantMessage,
  type FileAttachment,
  type Message,
  type ReplyBlock,
  type Session,
  type SessionSummary,
  type UserMessage,
} from './types.js'

/** deepseek-flash 同时支持深度思考与图片输入 */
const MODEL: ChatModel = 'deepseek-flash'
/** 保留最近打开的详情；当前会话、生成中及尚未成功保存的会话不淘汰。 */
const SESSION_CACHE_LIMIT = 5
/** 安全审核固定开启，所有请求都走扩展模式 */
const SAFETY_CHECK = { level: 'high' } as const
/** 服务端判定 file_id 失效后，重新补传并重发的最多次数（不含首次请求） */
const FILE_RETRY_LIMIT = 2
/** 退避基数，第 n 次重试等待 2^n 倍；连续失败达到上限就放弃，把原始报错展示出来 */
const FILE_RETRY_BASE_DELAY = 1000
/** 单次提问允许客户端工具往返的最大轮次，防止死循环 */
const MAX_TOOL_ROUNDS = 6
const photoReadingPrompt = [
  '只画当前附件中学生指定的题和图号，先抄图再解题。局部图无电源时保留原件，用 testPoints 标出具名测点，系统另画虚线演示回路。',
  '保留印刷标号。独立看每把刀片：有空隙就计入 openSwitches，即使题干首句“闭合 S”。题设的每组操作及表读数另记入 referenceReadings，用 closedSwitches 指定当时全部闭合开关。仅在仿真副本上切换。',
  '用 read_uploaded_circuits 提交 diagrams。rows 按元件符号中心的实际高度自上而下排序，竖放的桥接开关单独放在它连接的两横排之间。col 用整幅图的同一列坐标，左侧串联元件应在右侧分支之前。双端元件的 nets 可直接抄纸面方位 ID.left/right/top/bottom，开关用纸面方位防止翻转后接错端子。',
  '多幅选项按印刷顺序框出完整电路，region 是整页千分坐标 [左,上,右,下]。沿各端子走过 T 形点、转角到下个元件，全部分支进同一 net。并排竖支路分列。某选项验图失败，请复查该图并重交全部选项。',
  '电表有正负标记或题面指定反接填 meterPolarity:"specified"。只有圆圈字母填 "unmarked"。先抄节点，再沿闭合后的电流方向或电势高低定正端；aSide 和 .a 同指正端，保留纸面位置。',
  '按题干数值与比例设置 params 和 resistanceRatios。电源 ID 代表内阻 r，给定比值时填正 internalResistance。表头 G 填 resistance(Ω)、maxCurrent(mA)、meterPolarity。电动势可由 E=U端+I总r 求出。忽略选项假设及量程刻度。独立表笔填 leads 为 @表笔标签、testPoints 为 {label,pin}，分离的表笔保持断开。',
  '题干给原图状态下两电表的读数比时，在 referenceReadings 逐项填 {meter,relativeTo,factor} 并用串并联关系选取满足比值的参数；若还说某灯正常发光，它在该状态的电压应等于 ratedVoltage。只有比例没有绝对值时，解答中说明数值用于演示。',
  '逐件核对电阻符号。两端出线的空白矩形若为定值或待测电阻，用 resistor；单独标有电阻箱或带调节斜箭头的两端电阻箱用 resistanceBox；滑片另有引出线才按 rheostat 追线。题面出现电阻箱一词只指该元件。若原图是带调档旋钮的实物，按铭牌识别。',
  '竖放元件填 top/bottom，横放默认 a 在左。电源按长极板、开关按固定支点填 aSide。沿电阻丝两端中心及滑片箭头尾的外接线分别填 leads.fixedA、fixedB、wiper；未引出填 open。箭尖的滑动接触在元件内部，绕过端面的线有间隙则分开。独立沿母线写 nets，用滑片两端的电阻变化方向复核。',
  '滑片旁的 P 是滑动触点自身的标记；testPoints 只登记题图中的独立测点。bridges 填同行跨线的 row、pin 和 above/below；openSwitches 与 bridges 无则填 []。一次交齐即可出图；仅当行序和跨线不足以定位时用 preciseLayout:true。接点有决定性歧义时用 ```circuit 代码块输出 {"action":"clarify","question":"具体的疑点"}。',
].join('\n')

const singlePhotoPrompt = [
  '你是电路抄图员。直接看原照片，只返回一个 JSON 对象，稍后另行解题。保留题图符号；未标名的电源、开关、灯泡用 E、S、L1/L2 等教材符号。',
  '若下文附带「本地初测拓扑草稿」，先逐项对照原照片核对；把草稿里的占位 ID 改为原图实际标号并补全看清的参数（如 params.voltage）；若拓扑、开关初态与跨线和原照一致可直接沿用，有出入则以原照为准修正。',
  '若只有两排元件，可填 rowGapRatio = 两排中心线的垂直距离 ÷ 整图左右母线宽度。核对原照后填数字，估不准则省略。',
  '先看题干和图上的数值，把明确给出的电源电压（单位 V）填入该电池的 params.voltage。只录入看清的参数，校正接线时保留它们。label 为图名，rows 从上到下、从左到右填写 {id,kind,aSide?,params?}；kind 用 cell、switch 或 lamp。aSide 标电池长极板或刀片固定支点在纸面的 left/right/top/bottom；灯默认 a 在左。',
  'nets 按纸面端子方位记录，不必换算 a/b。沿连续导线追过所有转角与支点，把它接到的全部 id.left/id.right（竖放时 id.top/id.bottom）归为一组。逐条追踪跨过灯泡的长线；元件内部不计入导线。',
  'openSwitches 填原图断开的开关 ID。bridges 逐条用 {row,pin,side} 标明被跨元件行（从 0 起）、该导线上一个纸面端子及 above/below。横线距灯排中心线的垂直距离除以整图左右母线宽度，能估准时填入该条跨线的 heightRatio。没有跨线或断开开关时相应字段填 []。关键接点辨不清时只返回 {"question":"具体疑点"}。',
].join('\n')

function checkedPhotoGraph(graph: CircuitGraph, compact: boolean) {
  const switches = graph.parts.filter(p => p.kind === 'switch')
  const cells = graph.parts.filter(p => p.kind === 'cell')
  const extraWires: Wire[] = switches.map(p => [p.id + '.a', p.id + '.b'])
  const groups = wireNodeGroups({ ...graph, wires: [...graph.wires, ...extraWires] })
  const positive = cells.length === 1 ? groups.get(cells[0].id + '.a') : undefined
  const negative = cells.length === 1 ? groups.get(cells[0].id + '.b') : undefined
  const lampDirectionsWithSwitchesClosed: Record<string, string> = {}
  if (positive && negative && positive !== negative && graph.parts.every(p => ['cell', 'switch', 'junction', 'lamp'].includes(p.kind))) {
    for (const lamp of graph.parts.filter(p => p.kind === 'lamp' && p.closed)) {
      const a = groups.get(lamp.id + '.a'), b = groups.get(lamp.id + '.b')
      if (!((a === positive && b === negative) || (a === negative && b === positive))) {
        continue
      }
      const [portA, portB] = portsFor(lamp.kind, lamp.rotation, lamp.flipped)
      const [from, to] = a === positive ? [portA, portB] : [portB, portA]
      lampDirectionsWithSwitchesClosed[lamp.id] = from.x === to.x
        ? from.y < to.y ? '向下' : '向上'
        : from.x < to.x ? '向右' : '向左'
    }
  }
  const hasAuxiliary = graph.parts.some(p => p.auxiliary)
  return {
    title: graph.title,
    parts: graph.parts.filter(p => !compact || p.kind !== 'junction' || Boolean(p.nodeLabel))
      .map(({ id, kind, x, y, rotation, flipped, closed, params, auxiliary, nodeLabel }) => ({
        id, kind, x, y, rotation, flipped, closed, params,
        ...(auxiliary ? { auxiliary: true } : {}),
        ...(nodeLabel ? { nodeLabel } : {}),
      })),
    ...(compact ? { nets: drawingNets(graph) } : { wires: graph.wires }),
    lampDirectionsWithSwitchesClosed,
    ...(hasAuxiliary ? { auxiliaryNote: '标记 auxiliary:true 的元件与虚线回路为系统自动补齐的外接演示部分，非原题原有元件；讲解时须区分原题电路与补齐部分。' } : {}),
  }
}

const uploadSteps = {
  read: { retry: '请先用 read_uploaded_circuits 登记原图；题图不清时用 clarify 指出疑点。', error: '模型未完成读图，请重试。' },
  draw: { retry: '请用绘图工具按读图记录画齐全部电路。接线无法确定时，用 clarify 说明存疑处。', error: '模型已读图，但没有生成完整的电路图，请重试。' },
  answer: { retry: '请调用 answer_uploaded_options 提交全部选项的逐图判读。', error: '模型未完成各选项的判读，请重试。' },
  inquiry: { retry: '请调用 set_inquiry_prompt，将原题的条件、所求和逐步引导写到题旁。', error: '题图已绘制，模型尚未生成原题的探究卡，请重试。' },
  review: { retry: '请调用 review_inquiry_step 将本轮点评显示在原题旁。', error: '模型尚未返回本步点评，请重新提交回答。' },
} as const

/** 阅读链接始终开启，智能搜索开关控制是否另行声明搜索工具（含边想边搜）。 */
const serverTools = (search: boolean): CreateMessageRequest['tools'] => {
  const tools: CreateMessageRequest['tools'] = [
    { type: 'deepseek_read_url', name: 'deepseek_read_url' },
  ]
  if (search) {
    tools.push({ type: 'deepseek_web_search', name: 'deepseek_web_search' })
  }
  return tools
}

/** 允许自动补标题的请求；手动重命名后取消本轮标题写入，包含主动清空标题的情况。 */
const titleRequests = new Set<AbortController>()

type ChatState = {
  ready: boolean
  initError: boolean
  /** 历史导入或全部删除期间锁定交互，提交成功前仍展示原有记录。 */
  importingHistory: boolean
  /** 仅列表元数据，按 updatedAt 降序；流式消息更新不会改变此数组。 */
  sessions: SessionSummary[]
  sessionCache: Record<string, Session>
  sessionLoadErrors: Record<string, boolean>
  sessionSaveErrors: Record<string, boolean>
  /** null 表示新对话（欢迎页） */
  activeId: string | null
  /** 正在生成回复的会话 */
  streaming: Record<string, AbortController>
}

export const useChatStore = create<ChatState>(() => ({
  ready: false,
  initError: false,
  importingHistory: false,
  sessions: [],
  sessionCache: {},
  sessionLoadErrors: {},
  sessionSaveErrors: {},
  activeId: null,
  streaming: {},
}))

const { getState: get, setState: set } = useChatStore

const sortSessions = (sessions: SessionSummary[]) =>
  [...sessions].sort((a, b) => b.updatedAt - a.updatedAt)

const getSession = (id: string) => {
  const cache = get().sessionCache
  return Object.hasOwn(cache, id) ? cache[id] : undefined
}

const getStreamController = (id: string) => {
  const streams = get().streaming
  return Object.hasOwn(streams, id) ? streams[id] : undefined
}

const sameSummary = (a: SessionSummary, b: SessionSummary) =>
  a.title === b.title &&
  a.createdAt === b.createdAt &&
  a.updatedAt === b.updatedAt &&
  a.activityKind === b.activityKind &&
  a.topicHint === b.topicHint

const sessionAccess = new Map<string, number>()
const unsavedSessions = new Set<string>()
/** 保存失败时保留原件，重试成功后才释放。 */
const pendingFiles = new Map<string, db.StoredFile[]>()
const deletingSessions = new Set<string>()
const deletionTasks = new Set<Promise<boolean>>()
const streamFlushes = new Map<string, () => void>()
let accessSequence = 0
let historyEpoch = 0
let initTask: Promise<void> | undefined
const sessionLoads = new Map<string, { promise: Promise<void> }>()

const touchSession = (id: string) => sessionAccess.set(id, ++accessSequence)

const trimSessionCache = () => {
  const state = get()
  const ids = Object.keys(state.sessionCache)
  if (ids.length <= SESSION_CACHE_LIMIT) {
    return
  }
  const removable = ids
    .filter(
      (id) =>
        id !== state.activeId &&
        !Object.hasOwn(state.streaming, id) &&
        !unsavedSessions.has(id) &&
        !deletingSessions.has(id)
    )
    .sort((a, b) => (sessionAccess.get(a) ?? 0) - (sessionAccess.get(b) ?? 0))
  const evicted = new Set(removable.slice(0, ids.length - SESSION_CACHE_LIMIT))
  for (const id of evicted) {
    sessionAccess.delete(id)
  }
  if (evicted.size > 0) {
    set({
      sessionCache: Object.fromEntries(
        Object.entries(state.sessionCache).filter(([id]) => !evicted.has(id))
      ),
    })
  }
}

const updateSession = (id: string, update: (session: Session) => Session) =>
  set((state) => {
    const previous = Object.hasOwn(state.sessionCache, id) ? state.sessionCache[id] : undefined
    if (!previous) {
      return state
    }
    const session = update(previous)
    if (session === previous) {
      return state
    }
    return {
      sessionCache: { ...state.sessionCache, [id]: session },
      sessions: sameSummary(previous, session)
        ? state.sessions
        : sortSessions(
            state.sessions.map((summary) =>
              summary.id === id ? toSessionSummary(session) : summary
            )
          ),
    }
  })

const updateReply = (sessionId: string, reply: AssistantMessage, keepCanvasEdits = false) =>
  updateSession(sessionId, (session) => ({
    ...session,
    messages: session.messages.map((message) =>
      message.id === reply.id
        ? {
            ...reply,
            ...(keepCanvasEdits && message.role === 'assistant' ? { workspace: message.workspace } : {}),
            parentId: message.parentId,
            selectedChildId: message.selectedChildId,
          }
        : message
    ),
  }))

const persist = (sessionId: string) => {
  const session = getSession(sessionId)
  if (session) {
    unsavedSessions.add(sessionId)
    if (deletingSessions.has(sessionId)) {
      return
    }
    const epoch = historyEpoch
    const files = pendingFiles.get(sessionId)
    void db
      .saveSession(session, files)
      .then(() => {
        if (epoch !== historyEpoch || !getSession(sessionId)) {
          return
        }
        if (pendingFiles.get(sessionId) === files) {
          pendingFiles.delete(sessionId)
        }
        if (getSession(sessionId) === session) {
          unsavedSessions.delete(sessionId)
          set((state) => ({
            sessionSaveErrors: Object.fromEntries(
              Object.entries(state.sessionSaveErrors).filter(([id]) => id !== sessionId)
            ),
          }))
          trimSessionCache()
        }
      })
      .catch((error: unknown) => {
        db.reportStorageError('save session')(error)
        if (epoch === historyEpoch && getSession(sessionId)) {
          set((state) => ({
            sessionSaveErrors: { ...state.sessionSaveErrors, [sessionId]: true },
          }))
        }
      })
  }
}

export const retrySaveSessions = () => {
  if (!get().importingHistory) {
    unsavedSessions.forEach(persist)
  }
}

/** 离开前先合并尚未绘制的增量；隐藏期间浏览器可能暂停动画帧。 */
export const bindChatPersistence = () => {
  const save = () => {
    if (get().importingHistory) {
      return
    }
    for (const [id, flush] of streamFlushes) {
      flush()
      persist(id)
    }
    for (const id of unsavedSessions) {
      if (!streamFlushes.has(id)) {
        persist(id)
      }
    }
  }
  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') {
      save()
    }
  }
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('pagehide', save)
  return () => {
    document.removeEventListener('visibilitychange', onVisibilityChange)
    window.removeEventListener('pagehide', save)
  }
}

function replyModel(previous?: AssistantMessage) {
  const { provider, customProvider, model } = useSettings.getState()
  if (provider === 'custom') {
    return customProvider?.model ?? null
  }
  if (previous && previous.provider !== 'custom') {
    return previous.model === 'deepseek-v4-pro' ? previous.model : MODEL
  }
  return model
}

const createReply = (): AssistantMessage => {
  const { thinking, search, provider } = useSettings.getState()
  return {
    id: createId(),
    role: 'assistant',
    createdAt: Date.now(),
    model: replyModel(),
    provider,
    thinking,
    search: provider === 'deepseek' && search,
    prefix: true,
    status: 'pending',
    blocks: [],
  }
}

/** 仍在生成中的回复（页面关闭或导出时未结束）按「已停止」处理 */
const settleInterrupted = (session: Session): Session => {
  if (
    !session.messages.some(
      (m) => m.role === 'assistant' && (m.status === 'pending' || m.status === 'streaming')
    )
  ) {
    return session
  }
  return {
    ...session,
    messages: session.messages.map((m) =>
      m.role === 'assistant' && (m.status === 'pending' || m.status === 'streaming')
        ? settleReply(m, 'stopped', session.updatedAt)
        : m
    ),
  }
}

export const initChat = (): Promise<void> => {
  if (get().ready) {
    return Promise.resolve()
  }
  if (initTask) {
    return initTask
  }
  const epoch = historyEpoch
  set({ initError: false })
  initTask = (async () => {
    try {
      const summaries = await db.loadSessionSummaries()
      if (epoch === historyEpoch) {
        set({ ready: true, sessions: sortSessions(summaries) })
      }
    } catch (error) {
      if (epoch === historyEpoch) {
        set({ initError: true })
        db.reportStorageError('read local sessions')(error)
      }
    } finally {
      if (epoch === historyEpoch) {
        initTask = undefined
      }
    }
  })()
  return initTask
}

/** 同一会话合并并发读取；切换只改变 activeId，旧请求不会把界面切回去。 */
const ensureSessionLoaded = (id: string): Promise<void> => {
  if (getSession(id)) {
    return Promise.resolve()
  }
  const pending = sessionLoads.get(id)
  if (pending) {
    return pending.promise
  }
  const epoch = historyEpoch
  set((state) => ({ sessionLoadErrors: { ...state.sessionLoadErrors, [id]: false } }))
  const load = { promise: Promise.resolve() }
  sessionLoads.set(id, load)
  load.promise = (async () => {
    try {
      const stored = await db.loadSession(id)
      if (epoch !== historyEpoch || sessionLoads.get(id) !== load) {
        return
      }
      const summary = get().sessions.find((session) => session.id === id)
      if (!summary) {
        return
      }
      if (!stored) {
        throw new Error(`Session ${id} is missing from local storage`)
      }
      const settled = settleInterrupted(normalizeSession(stored))
      // 读取期间可能已在列表重命名，保留最新元数据，不能让旧读取覆盖它。
      const session = sameSummary(settled, summary) ? settled : { ...settled, ...summary }
      touchSession(id)
      set((state) => ({ sessionCache: { ...state.sessionCache, [id]: session } }))
      if (session !== stored) {
        persist(id)
      }
      trimSessionCache()
    } catch (error) {
      if (epoch === historyEpoch && sessionLoads.get(id) === load) {
        set((state) => ({ sessionLoadErrors: { ...state.sessionLoadErrors, [id]: true } }))
        db.reportStorageError('read session')(error)
      }
    } finally {
      if (sessionLoads.get(id) === load) {
        sessionLoads.delete(id)
      }
    }
  })()
  return load.promise
}

/** 等所有回复的收尾（落盘）完成 */
const waitForIdle = (sessionId?: string) =>
  new Promise<void>((resolve) => {
    const isIdle = (state: ChatState) =>
      sessionId === undefined
        ? Object.keys(state.streaming).length === 0
        : !Object.hasOwn(state.streaming, sessionId)
    if (isIdle(get())) {
      resolve()
      return
    }
    const unsubscribe = useChatStore.subscribe((state) => {
      if (isIdle(state)) {
        unsubscribe()
        resolve()
      }
    })
  })

/**
 * 替换历史对话：先写入暂存，成功后原子替换旧记录；写入为空即删除全部会话与附件。
 * 期间停止生成并禁止修改会话；失败时清除暂存，保留原有记录。
 */
export const replaceHistory = async (write: () => Promise<void>): Promise<number> => {
  if (get().importingHistory) {
    throw new Error('History replacement is already in progress')
  }
  set({ importingHistory: true })
  try {
    for (const controller of Object.values(get().streaming)) {
      controller.abort()
    }
    // 已开始的单条删除先同步到内存，避免本次替换失败后列表残留已被删除的记录。
    await Promise.all(deletionTasks)
    historyEpoch += 1
    initTask = undefined
    sessionLoads.clear()
    await waitForIdle()
    await db.clearStaging()
    let summaries: SessionSummary[]
    try {
      await write()
      summaries = await db.commitStaging()
    } catch (error) {
      await db.clearStaging().catch(db.reportStorageError('clear unfinished history replacement'))
      throw error
    }
    sessionAccess.clear()
    unsavedSessions.clear()
    pendingFiles.clear()
    clearAllDrafts()
    set({
      ready: true,
      initError: false,
      sessions: sortSessions(summaries),
      sessionCache: {},
      sessionLoadErrors: {},
      sessionSaveErrors: {},
      activeId: null,
    })
    return summaries.length
  } finally {
    set({ importingHistory: false })
    retrySaveSessions()
    const { activeId, ready } = get()
    // 替换失败时恢复被取消的详情读取，原有记录继续可用。
    if (activeId !== null) {
      void ensureSessionLoaded(activeId)
    } else if (!ready) {
      void initChat()
    }
  }
}

export const newChat = () => {
  if (!get().importingHistory) {
    set({ activeId: null })
    trimSessionCache()
  }
}

export const selectSession = (id: string) => {
  if (!get().importingHistory && get().sessions.some((session) => session.id === id)) {
    touchSession(id)
    set({ activeId: id })
    void ensureSessionLoaded(id)
    trimSessionCache()
  }
}

export const renameSession = (id: string, title: string) => {
  if (get().importingHistory || deletingSessions.has(id)) {
    return
  }
  const controller = getStreamController(id)
  if (controller) {
    titleRequests.delete(controller)
  }
  if (getSession(id)) {
    updateSession(id, (session) => ({ ...session, title }))
    persist(id)
  } else {
    set((state) => ({
      sessions: state.sessions.map((session) =>
        session.id === id ? { ...session, title } : session
      ),
    }))
    void db.renameSession(id, title).catch(db.reportStorageError('rename session'))
  }
}

/**
 * 删除会话；本地原件仅在没有其他会话引用时清理。远端文件不删：导入、编辑、重新生成都会复用同一个附件，
 * 同一服务端文件可能被多个会话引用，不维护引用计数。
 */
export const removeSession = (id: string): Promise<boolean> => {
  const task = removeSessionData(id).finally(() => deletionTasks.delete(task))
  deletionTasks.add(task)
  return task
}

const removeSessionData = async (id: string): Promise<boolean> => {
  if (get().importingHistory || deletingSessions.has(id)) {
    return false
  }
  const epoch = historyEpoch
  deletingSessions.add(id)
  try {
    getStreamController(id)?.abort()
    // 等本会话的流收尾，避免删除之后又被收尾保存写回来。
    await waitForIdle(id)
    if (epoch !== historyEpoch) {
      return false
    }
    await db.deleteSession(id)
    if (epoch !== historyEpoch) {
      return true
    }
    sessionLoads.delete(id)
    sessionAccess.delete(id)
    unsavedSessions.delete(id)
    pendingFiles.delete(id)
    clearDraft(id)
    set((state) => ({
      sessions: state.sessions.filter((session) => session.id !== id),
      sessionCache: Object.fromEntries(
        Object.entries(state.sessionCache).filter(([key]) => key !== id)
      ),
      sessionLoadErrors: Object.fromEntries(
        Object.entries(state.sessionLoadErrors).filter(([key]) => key !== id)
      ),
      sessionSaveErrors: Object.fromEntries(
        Object.entries(state.sessionSaveErrors).filter(([key]) => key !== id)
      ),
      activeId: state.activeId === id ? null : state.activeId,
    }))
    return true
  } catch (error) {
    db.reportStorageError('delete session')(error)
    return false
  } finally {
    deletingSessions.delete(id)
    // 删除失败时保留会话，并保存停止生成后的最新状态。
    if (getSession(id)) {
      if (get().importingHistory) {
        unsavedSessions.add(id)
      } else {
        persist(id)
      }
    }
  }
}

export const stopReply = (sessionId: string) => getStreamController(sessionId)?.abort()

function createSession(now: number, title = '') {
  const session: Session = {
    id: createId(),
    title,
    createdAt: now,
    updatedAt: now,
    messages: [],
    rootMessageId: null,
  }
  touchSession(session.id)
  set((state) => ({
    sessions: [toSessionSummary(session), ...state.sessions],
    sessionCache: { ...state.sessionCache, [session.id]: session },
    activeId: session.id,
  }))
  return session.id
}

function drawingFor(id: string) {
  const session = getSession(id)
  return session && getSessionCanvas(session, translate).drawing
}

function createCanvasSession(title: string) {
  const id = createSession(Date.now(), title)
  useDrafts.setState((state) => {
    const previous = state.drafts.get(null)
    if (!previous) {
      return state
    }
    const drafts = new Map(state.drafts)
    drafts.set(id, previous)
    drafts.delete(null)
    return { drafts }
  })
  return id
}

export function saveCanvasEdit(
  sessionId: string | null,
  workspace: Workspace,
  expected?: Workspace,
  initialTitle?: string
) {
  if (!get().ready || get().importingHistory || get().activeId !== sessionId) {
    throw new Error('画布正在切换，请重新操作')
  }
  const drawingGraph = workspace.graphs[workspace.active]
  const id = sessionId ?? createCanvasSession(initialTitle ?? (drawingGraph.inquiry?.steps ? drawingGraph.title : '自由搭建'))
  const drawing = drawingFor(id)
  if (drawing?.workspace !== expected) {
    throw new Error('画布已更新，请重新操作')
  }
  updateSession(id, (s) => ({
    ...s,
    updatedAt: Date.now(),
    ...(drawing && drawing.replyId !== 'manual'
      ? {
          messages: s.messages.map((m) =>
            m.id === drawing.replyId && m.role === 'assistant' ? { ...m, workspace } : m
          ),
        }
      : { manualWorkspace: workspace }),
  }))
  persist(id)
  return id
}

/**
 * 提交指定会话的最新草稿；null 表示新建会话。
 * 同步接收成功才清空草稿，附件原件由会话接管；保存失败仍通过保存入口重试。
 */
export const sendMessage = (targetSessionId: string | null) => {
  if (get().importingHistory || !get().ready) {
    return false
  }
  const { provider, customProvider } = useSettings.getState()
  if (provider === 'custom' && !customProvider) {
    return false
  }
  const prepared = prepareDraftMessage(getDraft(targetSessionId), useUploads.getState().tasks, provider)
  if (!prepared) {
    return false
  }
  const { text, files } = prepared
  const now = Date.now()
  let sessionId = targetSessionId
  if (
    sessionId !== null &&
    (deletingSessions.has(sessionId) || getStreamController(sessionId) || !getSession(sessionId))
  ) {
    return false
  }
  if (sessionId === null) {
    sessionId = createSession(now, provider === 'custom' ? (text || files[0]?.name || '').slice(0, 60) : '')
  }
  const current = getSession(sessionId)
  if (!current) {
    return false
  }
  const history = getVisibleMessages(current)
  const question: UserMessage = {
    id: createId(),
    role: 'user',
    content: text,
    files: files.map(({ id, serverId, name, size, isImage, mimeType }) => ({
      id,
      serverId,
      // 草稿附件已上传成功，每张图片都在上传前检查过长边，超限的已缩小。
      imageSizeChecked: isImage && serverId !== null,
      name,
      size,
      isImage,
      mimeType,
    })),
    createdAt: now,
  }
  const reply = createReply()
  updateSession(sessionId, (session) => ({
    ...appendBranch(session, history.at(-1)?.id ?? null, [question, reply]),
    updatedAt: now,
  }))
  if (files.length > 0) {
    pendingFiles.set(sessionId, [
      ...(pendingFiles.get(sessionId) ?? []),
      ...files.map(({ id, blob }) => ({ id, blob })),
    ])
  }
  persist(sessionId)
  clearSentDraft(targetSessionId)
  void streamReply(sessionId, reply, { history, question })
  return true
}

async function streamSpokenTurn(sessionId: string, content: string, signal: AbortSignal, usbEdit: boolean) {
  const current = getSession(sessionId)
  if (!current) {
    throw new Error('当前会话不可用。')
  }
  const history = getVisibleMessages(current)
  const question: UserMessage = { id: createId(), role: 'user', content, files: [], createdAt: Date.now() }
  const reply = createReply()
  updateSession(sessionId, s => ({
    ...appendBranch(s, history.at(-1)?.id ?? null, [question, reply]),
    updatedAt: question.createdAt,
  }))
  persist(sessionId)
  return streamReply(sessionId, reply, { history, question, voice: usbEdit, signal })
}

function spokenMarkdown(node: Nodes): string {
  if (node.type === 'text' || node.type === 'inlineCode') {
    // Some model responses append an unfenced command to the same prose paragraph.
    return node.value.replace(/(?:^|\n)[ \t]*(?:\{|\[\s*(?:\{|\]|"))[\s\S]*$/, '')
  }
  if (node.type === 'break') {
    return '\n'
  }
  if (!('children' in node)) {
    return ''
  }
  const separator = ['root', 'blockquote', 'list', 'listItem'].includes(node.type) ? '\n' : ''
  return node.children.map(spokenMarkdown).filter(Boolean).join(separator)
}

export async function sendConversationTurn(targetSessionId: string | null, text: string, signal: AbortSignal): Promise<{ sessionId: string; text: string; action?: VoiceCanvasAction }> {
  throwIfAborted(signal)
  const question = text.trim()
  if (!question) {
    throw new Error('没有识别到语音内容，请再说一次。')
  }
  if (!get().ready || get().importingHistory || get().activeId !== targetSessionId ||
    (targetSessionId !== null && (deletingSessions.has(targetSessionId) || !getSession(targetSessionId) || getStreamController(targetSessionId)))) {
    throw new Error('会话正在切换或生成回复，请稍后再说。')
  }
  if (!isProviderReady()) {
    throw new Error('请先在设置中配置可用的模型服务。')
  }
  const sessionId = targetSessionId ?? createCanvasSession(question.slice(0, 60))
  const before = drawingFor(sessionId)?.workspace
  const reply = await streamSpokenTurn(sessionId, question, signal, false)
  throwIfAborted(signal)
  if (get().activeId !== sessionId || reply.status === 'stopped') {
    throw new DOMException('本轮语音对话已取消。', 'AbortError')
  }
  if (reply.status !== 'done') {
    throw new Error(describeReply(reply)?.text || '本轮语音回复未完成，请重试。')
  }
  const answer = spokenMarkdown(fromMarkdown(conversationText(reply))).trim() ||
    (reply.workspace ? '电路已更新，请查看画布。' : '')
  if (!answer) {
    throw new Error('本轮没有可播报的回答，请重新提问。')
  }
  const drawing = drawingFor(sessionId)
  // A manual edit can replace the workspace on the same reply as the stream completes.
  const saved = getSession(sessionId)?.messages.find(message => message.id === reply.id)
  const action = drawing?.replyId === reply.id && saved?.role === 'assistant' && saved.workspace === reply.workspace
    ? voiceCanvasAction(before, drawing.workspace)
    : undefined
  return { sessionId, text: answer, ...(action && { action }) }
}

/** USB 语音独立发送；保留已有草稿、附件与说话前的画布快照。 */
export async function sendVoiceCommand(targetSessionId: string | null, text: string, expected: Workspace | undefined, signal: AbortSignal) {
  if (signal.aborted || !get().ready || get().importingHistory || get().activeId !== targetSessionId ||
    !isProviderReady() || useSettings.getState().provider !== 'deepseek' || drawingFor(targetSessionId ?? '')?.workspace !== expected ||
    (targetSessionId !== null && getStreamController(targetSessionId))) {
    throw new Error('画布或服务状态已变化，请重新说一次。')
  }
  const sessionId = targetSessionId ?? createCanvasSession(text.slice(0, 60))
  const before = expected ?? emptyWorkspace()
  if (!expected) {
    updateSession(sessionId, s => ({ ...s, manualWorkspace: before }))
  }
  const completed = await streamSpokenTurn(sessionId, '【语音改图】' + text, signal, true)
  if (completed.status !== 'done') {
    throw new Error('本次语音改图未完成，原电路已保留。')
  }
  const after = drawingFor(sessionId)?.workspace
  if (!after || after === before || JSON.stringify(after.graphs) === JSON.stringify(before.graphs)) {
    throw new Error('没有执行改图，请查看 AI 的说明后把指令说得更明确。')
  }
  return { sessionId, before, after }
}

/** 探究面板快捷发送：已有 API Key 时直接发出，无 Key 时填入草稿供查看。 */
export const sendInquiryMessage = (targetSessionId: string | null, text: string): boolean => {
  const trimmed = text.trim()
  if (!trimmed) {
    return false
  }
  const previousDraft = getDraft(targetSessionId).text
  const hasOtherText = previousDraft.trim() !== '' && previousDraft.trim() !== trimmed
  if (isProviderReady()) {
    setDraftText(targetSessionId, trimmed)
    if (sendMessage(targetSessionId)) {
      if (hasOtherText) {
        setDraftText(targetSessionId ?? get().activeId, previousDraft)
      }
      return true
    }
  }
  setDraftText(targetSessionId, hasOtherText ? `${previousDraft}\n${trimmed}` : trimmed)
  return false
}

/** 虚实融合实验台：提交桌面实拍照片并由 AI 还原数字孪生。 */
export const sendRealLabPhoto = (
  targetSessionId: string | null,
  file: File,
  symptom: RealLabSymptom,
  symptomNote?: string
): boolean => {
  if (get().importingHistory || !get().ready) {
    return false
  }
  const settings = useSettings.getState()
  if (!isProviderReady(settings)) {
    return false
  }
  const now = Date.now()
  let sessionId = targetSessionId
  const existing = sessionId !== null ? getSession(sessionId) : undefined
  if (
    sessionId === null ||
    !existing ||
    existing.messages.length > 0 ||
    existing.manualWorkspace
  ) {
    sessionId = createSession(now, '实物电路排障')
  } else if (!existing.title) {
    updateSession(sessionId, (s) => ({ ...s, title: '实物电路排障' }))
  }
  if (deletingSessions.has(sessionId) || getStreamController(sessionId) || !getSession(sessionId)) {
    return false
  }
  const current = getSession(sessionId)
  if (!current) {
    return false
  }
  const photoId = createId()
  const mimeType = resolveMimeType(file)
  if (settings.provider === 'deepseek') {
    void uploadAttachment(settings.apiKey ?? '', photoId, file, file.name, true).catch(() => {})
  }
  const history = getVisibleMessages(current)
  const question: UserMessage = {
    id: createId(),
    role: 'user',
    content: buildRealLabUserMessage(symptom, symptomNote),
    files: [
      {
        id: photoId,
        serverId: null,
        imageSizeChecked: false,
        name: file.name,
        size: file.size,
        isImage: true,
        mimeType,
      },
    ],
    realLab: {
      symptom,
      ...(symptomNote?.trim() ? { symptomNote: symptomNote.trim() } : {}),
      photoFileId: photoId,
      photoName: file.name,
    },
    createdAt: now,
  }
  const reply = createReply()
  updateSession(sessionId, (session) => ({
    ...appendBranch(session, history.at(-1)?.id ?? null, [question, reply]),
    updatedAt: now,
  }))
  pendingFiles.set(sessionId, [
    ...(pendingFiles.get(sessionId) ?? []),
    { id: photoId, blob: file },
  ])
  persist(sessionId)
  void streamReply(sessionId, reply, { history, question })
  return true
}

/** 虚实融合实验台（离线对照模式）：无需 API Key，保存实拍照片并打开数字孪生画布。 */
export const startOfflineRealLab = async (
  targetSessionId: string | null,
  file: File,
  symptom: RealLabSymptom,
  symptomNote: string | undefined,
  starter: 'blank' | 'series' | 'parallel' | 'volt_ampere'
): Promise<boolean> => {
  if (get().importingHistory || !get().ready) {
    return false
  }
  const now = Date.now()
  const photoId = createId()
  await db.saveStoredFile({ id: photoId, blob: file })

  let workspace: Workspace
  if (starter === 'series') {
    workspace = templateWorkspace({
      action: 'open_experiment',
      circuit: 'two_lamps_series',
      switchPosition: 'main',
    })
  } else if (starter === 'parallel') {
    workspace = templateWorkspace({
      action: 'open_experiment',
      circuit: 'two_lamps_parallel',
      switchPosition: 'main',
    })
  } else if (starter === 'volt_ampere') {
    workspace = templateWorkspace({
      action: 'open_experiment',
      circuit: 'voltmeter_ammeter_resistance',
      connection: 'external',
    })
  } else {
    workspace = emptyWorkspace()
  }

  workspace = {
    ...workspace,
    graphs: workspace.graphs.map((g, idx) =>
      idx === 0
        ? {
            ...g,
            title: g.title === '自由搭建' ? '实物电路数字孪生' : `${g.title} · 数字孪生`,
            realLab: {
              photoFileId: photoId,
              photoName: file.name,
              symptom,
              ...(symptomNote?.trim() ? { symptomNote: symptomNote.trim() } : {}),
              recognizedSummary: '离线对照模式：请对照实拍照片微调元件和导线，确认与桌面一致后开始诊断。',
              stage: 'verify',
            },
          }
        : g
    ),
  }

  const existing = targetSessionId !== null ? getSession(targetSessionId) : undefined
  const sessionId =
    targetSessionId === null ||
    !existing ||
    existing.messages.length > 0 ||
    existing.manualWorkspace
      ? createSession(now, '实物电路排障')
      : targetSessionId
  updateSession(sessionId, (s) => ({
    ...s,
    title: s.title || '实物电路排障',
    updatedAt: now,
    manualWorkspace: workspace,
  }))
  persist(sessionId)
  return true
}

/** 重新生成当前路径上的回答：在原问题下新增版本，不覆盖旧回答和后续对话。 */
export const regenerateReply = (sessionId: string, messageId?: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return
  }
  const path = getVisibleMessages(session)
  const index =
    messageId === undefined ? path.length - 1 : path.findIndex((m) => m.id === messageId)
  const question = path[index - 1]
  const previous = path[index]
  if (question?.role !== 'user' || previous?.role !== 'assistant') {
    return
  }
  const history = path.slice(0, index - 1)
  const reply = createReply()
  // A multi-diagram choice needs the original option-judging protocol on regeneration.
  if (previous.status === 'error' && previous.photoTiming?.drawingMs !== undefined && previous.workspace?.graphs.length === 1) {
    reply.workspace = previous.workspace
    reply.photoTiming = previous.photoTiming
  }
  updateSession(sessionId, (s) => ({
    ...appendBranch(s, question.id, [reply]),
    updatedAt: Date.now(),
  }))
  persist(sessionId)
  void streamReply(sessionId, reply, { history, question })
}

/** 编辑提问后新增同父版本，保留原文件；旧问题的所有回答与后续对话仍可切回。 */
export const editMessage = (sessionId: string, messageId: string, content: string): boolean => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return false
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return false
  }
  const path = getVisibleMessages(session)
  const index = path.findIndex((message) => message.id === messageId)
  const previous = path[index]
  const text = content.trim()
  if (previous?.role !== 'user' || (!text && previous.files.length === 0)) {
    return false
  }
  const question: UserMessage = {
    id: createId(),
    role: 'user',
    content: text,
    files: previous.files,
    createdAt: Date.now(),
  }
  const reply = createReply()
  updateSession(sessionId, (s) => ({
    ...appendBranch(s, path[index - 1]?.id ?? null, [question, reply]),
    updatedAt: Date.now(),
  }))
  persist(sessionId)
  void streamReply(sessionId, reply, { history: path.slice(0, index), question })
  return true
}

export const selectMessageVersion = (sessionId: string, messageId: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  if (getStreamController(sessionId)) {
    return
  }
  updateSession(sessionId, (session) => selectVersion(session, messageId))
  persist(sessionId)
}

/** 继续最后一条未完成的回答：保留原消息与开关，仅将新流的内容追加到原块之后。 */
export const continueReply = (sessionId: string, messageId: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return
  }
  const path = getVisibleMessages(session)
  const question = path.at(-2)
  const previous = path.at(-1)
  if (
    question?.role !== 'user' ||
    previous?.role !== 'assistant' ||
    previous.id !== messageId ||
    !canContinueReply(previous)
  ) {
    return
  }
  const { thinking, search, provider } = useSettings.getState()
  const reply: AssistantMessage = {
    ...previous,
    // 未记录请求配置的回复，续写时使用默认模型和当前开关。
    model: replyModel(previous),
    provider,
    thinking: previous.thinking ?? thinking,
    search: provider === 'deepseek' && (previous.search ?? search),
    status: 'pending',
    stopReason: undefined,
    stopDetails: undefined,
    error: undefined,
  }
  updateReply(sessionId, reply)
  updateSession(sessionId, (s) => ({ ...s, updatedAt: Date.now() }))
  persist(sessionId)
  void streamReply(sessionId, reply, { history: path.slice(0, -2), question, prefix: previous })
}

/** 附件补传失败后重试：保留原回答位置，重新补传并请求 */
export const retryUpload = (sessionId: string, messageId: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return
  }
  const path = getVisibleMessages(session)
  const index = path.findIndex((message) => message.id === messageId)
  const question = path[index - 1]
  const previous = path[index]
  if (
    question?.role !== 'user' ||
    previous?.role !== 'assistant' ||
    previous.error?.kind !== 'upload'
  ) {
    return
  }
  const reply: AssistantMessage = { ...previous, model: replyModel(previous),
    provider: useSettings.getState().provider, thinking: previous.thinking ?? useSettings.getState().thinking,
    status: 'pending', error: undefined }
  updateReply(sessionId, reply)
  persist(sessionId)
  void streamReply(sessionId, reply, { history: path.slice(0, index - 1), question })
}

type Request = { history: Message[]; question: UserMessage; prefix?: AssistantMessage; voice?: boolean; signal?: AbortSignal }

/**
 * 将 serverId 写回所有引用同一附件的消息。传入 null 会清除超限旧图的 ID，触发补传。
 * 尺寸标记随有效 ID 保存，因为本地保留的是原图，刷新后可以直接复用已检查的上传副本。
 */
const saveServerIds = (sessionId: string, serverIds: ReadonlyMap<string, string | null>) => {
  if (serverIds.size === 0) {
    return
  }
  updateSession(sessionId, (session) => ({
    ...session,
    messages: session.messages.map((message) =>
      message.role === 'user' && message.files.some((file) => serverIds.has(file.id))
        ? {
            ...message,
            files: message.files.map((file) => {
              const serverId = serverIds.get(file.id)
              return serverId === undefined
                ? file
                : { ...file, serverId, imageSizeChecked: file.isImage && serverId !== null }
            }),
          }
        : message
    ),
  }))
  persist(sessionId)
}

/**
 * 附件的服务端 id：已有直接用；正在上传的等待同一任务；否则读取本地原件补传。
 * 本地也没有原件（导入的文档附件只有元数据）时返回 null，该附件只展示、不进入请求。
 */
const loadOriginal = async (sessionId: string, fileId: string) =>
  pendingFiles.get(sessionId)?.find(file => file.id === fileId)?.blob ?? db.loadFile(fileId)

const ensureServerId = async (sessionId: string, apiKey: string, file: FileAttachment): Promise<string | null> => {
  if (file.serverId) {
    return file.serverId
  }
  const task = useUploads.getState().tasks[file.id]
  if (task?.status === 'done') {
    return task.serverId
  }
  const blob = await loadOriginal(sessionId, file.id)
  if (!blob) {
    return null
  }
  return uploadAttachment(apiKey, file.id, blob, file.name, file.isImage)
}

/** 用会话里的最新消息替换请求快照：重传前会重置附件的 serverId，快照必须跟着更新 */
const refreshRequest = (sessionId: string, request: Request): Request => {
  const session = getSession(sessionId)
  if (!session) {
    return request
  }
  const byId = new Map(session.messages.map((message) => [message.id, message]))
  const pick = <T extends Message>(message: T): T =>
    (byId.get(message.id) as T | undefined) ?? message
  return {
    history: request.history.map(pick),
    question: pick(request.question),
    prefix: request.prefix,
  }
}

/**
 * 发送前补齐附件的 serverId。
 * - 本轮提问的附件并行补齐，任一失败则整体失败，已成功的照常写回，重试时复用成功结果；
 * - 历史轮次（仅进入上下文的）中没有 serverId 的附件，多为导入的图片：从最新的消息往前逐张补传，
 *   失败静默跳过，该附件不进入本次请求，下次发送时再试。
 */
const prepareFiles = async (sessionId: string, request: Request, signal: AbortSignal, apiKey: string) => {
  const epoch = historyEpoch
  // 服务端判定 file_id 失效时会清掉会话里的 serverId，先用最新消息替换请求快照，
  // 否则快照里仍是旧 id，补传会直接复用它。
  request = refreshRequest(sessionId, request)
  const serverIds = new Map<string, string>()
  // 停止生成立即生效；上传本身不取消（输入框与其他消息可能共用同一任务），完成后照常写回 serverId
  const aborted = new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(getAbortReason(signal)), { once: true })
  })
  // 旧图片超限时先清除 ID，交给下方已有的附件补传流程。
  const files = [
    ...request.question.files,
    ...getContextRounds(request.history).flatMap(([user]) => user.files),
  ]
  const checked = await Promise.race([checkImageFileIds(files, signal), aborted])
  // Platform file handles and personal Files API IDs belong to separate accounts.
  const trial = usesHostedTrial(apiKey)
  for (const file of files) {
    if (file.serverId && isTrialFile(file.serverId) !== trial) {
      checked.set(file.id, null)
    }
    const task = useUploads.getState().tasks[file.id]
    if (task?.status === 'done' && isTrialFile(task.serverId) !== trial) {
      cancelUpload(file.id)
    }
  }
  if (checked.size > 0) {
    saveServerIds(sessionId, checked)
    request = refreshRequest(sessionId, request)
  }
  const uploads = Promise.allSettled(
    request.question.files.map(async (file) => {
      const serverId = await ensureServerId(sessionId, apiKey, file)
      if (!serverId) {
        throw new ApiError('protocol', { key: 'customAttachmentMissing', params: { name: file.name } })
      }
      if (serverId !== file.serverId) {
        serverIds.set(file.id, serverId)
      }
    })
  )
  void uploads.then(() => {
    if (epoch === historyEpoch) {
      saveServerIds(sessionId, serverIds)
    }
  })
  const results = await Promise.race([uploads, aborted])
  const failed = results.find((result) => result.status === 'rejected')
  if (failed) {
    throw failed.reason
  }

  const pending = new Map<string, FileAttachment>()
  for (const [user] of getContextRounds(request.history).reverse()) {
    for (const file of user.files) {
      if (!file.serverId && !serverIds.has(file.id) && !pending.has(file.id)) {
        pending.set(file.id, file)
      }
    }
  }
  for (const file of pending.values()) {
    throwIfAborted(signal)
    try {
      const serverId = await Promise.race([ensureServerId(sessionId, apiKey, file), aborted])
      if (serverId) {
        serverIds.set(file.id, serverId)
        saveServerIds(sessionId, new Map([[file.id, serverId]]))
      }
    } catch {
      throwIfAborted(signal)
    }
  }

  // 用补齐后的会话重新取历史与提问，保证请求里都是 serverId
  return refreshRequest(sessionId, request)
}

/** 本次请求实际会用到的服务端 file_id */
const collectServerFileIds = (request: Request): Set<string> => {
  const ids = new Set<string>()
  const add = (files: FileAttachment[]) => {
    for (const file of files) {
      if (file.serverId) {
        ids.add(file.serverId)
      }
    }
  }
  add(request.question.files)
  for (const [user] of getContextRounds(request.history)) {
    add(user.files)
  }
  return ids
}

/**
 * 服务端判定 file_id 失效时，清掉对应附件的 serverId 并丢弃旧的上传任务，
 * 下一次补齐会重新读取本地原件上传。报错里点名了 file_id 就只重置这些，
 * 没点名（如 invalid file_id）则重置本次请求用到的全部附件。
 */
const reuploadInvalidatedFiles = (sessionId: string, request: Request, error: unknown): boolean => {
  if (!(error instanceof ApiError) || !getFileErrorCode(error)) {
    return false
  }
  const mentioned = extractFileIds(error.message)
  // 重试时原始快照里还是上一轮已被清掉的 serverId，先换成会话里的最新消息
  const targets =
    mentioned.length > 0
      ? new Set(mentioned)
      : collectServerFileIds(refreshRequest(sessionId, request))
  const session = getSession(sessionId)
  if (targets.size === 0 || !session) {
    return false
  }
  const localIds: string[] = []
  const messages = session.messages.map((message) => {
    if (message.role !== 'user') {
      return message
    }
    let changed = false
    const files = message.files.map((file) => {
      if (!file.serverId || !targets.has(file.serverId)) {
        return file
      }
      localIds.push(file.id)
      changed = true
      return { ...file, serverId: null }
    })
    return changed ? { ...message, files } : message
  })
  if (localIds.length === 0) {
    return false
  }
  updateSession(sessionId, (current) => ({ ...current, messages }))
  // 上传任务里可能还留着同一个失效的 serverId，清掉后 ensureServerId 才会重新上传
  localIds.forEach(cancelUpload)
  persist(sessionId)
  return true
}

/** 重传前的退避等待；停止生成时立即返回，由调用方按已停止收尾 */
const waitForRetry = (attempt: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    function onAbort() {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(
      () => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      },
      FILE_RETRY_BASE_DELAY * 2 ** attempt
    )
    signal.addEventListener('abort', onAbort, { once: true })
  })

function canvasSnapshot(graph: CircuitGraph, base: Workspace | undefined, inquiryMode: boolean) {
  const inspection = inspectCircuit(graph)
  return JSON.stringify({
    inquiryMode,
    ...(graph.inquiry ? { inquiry: graph.inquiry } : {}),
    ...(graph.realLab
      ? {
          realLab: {
            stage: graph.realLab.stage,
            symptom: graph.realLab.symptom,
            symptomNote: graph.realLab.symptomNote,
            hasBaseline: Boolean(graph.realLab.baseline),
          },
        }
      : {}),
    teachingParts: Object.keys(teachingNames),
    analysis: inspection.schematic.size === 0 ? 'continuity' :
      inspection.schematic.size === graph.parts.length ? 'schematic' : 'mixed',
    schematicOnlyParts: [...inspection.schematic],
    meterObservations: Object.fromEntries(inspection.meters),
    readings: Object.fromEntries(
      Array.from(inspection.metrics, ([id, m]) => [
        id,
        {
          ...(m.meterDisplay ? { display: m.meterDisplay } : {}),
          ...(m.voltage !== undefined ? { voltage: Math.round(m.voltage * 1000) / 1000 } : {}),
          ...(m.current !== undefined ? { current: Math.round(m.current * 10000) / 10000 } : {}),
          ...(m.power !== undefined ? { power: Math.round(m.power * 1000) / 1000 } : {}),
          ...(m.operatingState ? { operatingState: m.operatingState } : {}),
          ...(m.statusNote ? { statusNote: m.statusNote } : {}),
          ...(m.overloaded ? { overloaded: true } : {}),
        },
      ]).filter(([, v]) => Object.keys(v).length > 0)
    ),
    currentCarryingParts: graph.parts.filter(p => inspection.live.has(p.id)).map(p => p.id),
    lamps: graph.parts.filter(p => p.kind === 'lamp').map(p => {
      const os = inspection.metrics.get(p.id)?.operatingState
      return {
        id: p.id,
        state: !p.closed
          ? '已取下'
          : inspection.schematic.has(p.id)
            ? '待题设判断'
            : os === 'burned'
              ? '已烧毁'
              : os === 'undervoltage'
                ? '不亮(电压不足)'
                : os === 'dim'
                  ? '微亮'
                  : os === 'bright'
                    ? '过亮'
                    : inspection.live.has(p.id)
                      ? '亮'
                      : '灭',
      }
    }),
    graphCount: base?.graphs.length ?? 1,
    activeIndex: base?.active ?? 0,
    graphTitles: base ? base.graphs.map((g, idx) => `${idx}: ${g.title}`) : [],
    title: graph.title,
    parts: graph.parts.map((p) => ({ ...p, name: displayPartName(p, graph.parts) })),
    wires: graph.wires,
    currentLabels: graph.currentLabels,
    findings: inspection.findings,
    selectedFault: graph.focus,
  })
}

/** 重试或独立答题会替换本轮输出，已返回的思考仍可在对话中回看。 */
const keepRoundThinking = (blocks: ReplyBlock[], start: number): ReplyBlock[] => [
  ...blocks.slice(0, start),
  ...blocks.slice(start).filter(block => block.type === 'thinking').map(block => ({ ...block, displayOnly: true })),
]

/**
 * 先准备当前服务所需的附件，再发请求。流式增量按动画帧刷新内存，完成、失败或停止后落盘。
 * 补传失败时回复记为 upload 错误，可重试。
 * 服务端判定 file_id 失效时重新补传后重发，退避重试且次数有上限，超过则按原始报错收尾。
 */
const streamReply = async (sessionId: string, initial: AssistantMessage, request: Request) => {
  // Keep transaction restrictions when a saved voice question is retried or regenerated.
  request = { ...request, voice: request.voice ?? request.question.content.startsWith('【语音改图】') }
  // Pin the destination and credentials for every tool/attachment round of this reply.
  const { inquiryMode, schoolStage, provider, customProvider, apiKey } = useSettings.getState()
  const custom = provider === 'custom'
  const originals = custom ? localRequestFiles(id => loadOriginal(sessionId, id)) : undefined
  const realLabMeta = request.question.realLab
  const realLabMode = Boolean(realLabMeta)
  const base = drawingFor(sessionId)?.workspace
  const graph = base?.graphs[base.active] ?? emptyGraph()
  const controller = new AbortController()
  const conversationTurn = Boolean(request.signal && !request.voice)
  const unsubscribe = conversationTurn ? useChatStore.subscribe(state => {
    if (state.activeId !== sessionId || state.importingHistory) {controller.abort()}
  }) : undefined
  const abortVoice = () => controller.abort()
  request.signal?.addEventListener('abort', abortVoice, { once: true })
  if (request.signal?.aborted) {
    controller.abort()
  }
  function streamRound(body: CreateMessageRequest) {
    if (!custom) {
      return streamMessage(apiKey ?? '', body, controller.signal)
    }
    if (!customProvider) {
      throw new Error(translate('customProviderNotReady'))
    }
    return streamCustomMessage(customProvider, body, controller.signal, originals?.resolve)
  }
  async function prepare(context: Request) {
    if (originals) {
      await originals.prepare(context.question, context.history, controller.signal)
      return context
    }
    return prepareFiles(sessionId, context, controller.signal, apiKey ?? '')
  }
  if (!custom && !getSession(sessionId)?.title) {
    titleRequests.add(controller)
  }
  set((state) => ({ streaming: { ...state.streaming, [sessionId]: controller } }))
  // Retrying an upload or continuing the same reply keeps the student's current drawing.
  const priorTiming = realLabMode ? undefined : initial.photoTiming
  const resumedDrawing = priorTiming ? initial.workspace : undefined
  let reply = initial
  let publishedWorkspace = resumedDrawing
  const startedAt = performance.now() - (priorTiming?.totalMs ?? priorTiming?.drawingMs ?? 0)
  const elapsed = () => Math.round(performance.now() - startedAt)
  const notePhotoIssue = (message: string) => {
    const rounds = reply.photoTiming?.rounds
    const last = rounds?.at(-1)
    if (rounds && last) {
      reply = { ...reply, photoTiming: { ...reply.photoTiming, rounds: [
        ...rounds.slice(0, -1), { ...last, validationIssue: message.slice(0, 360) },
      ] } }
    }
  }
  let requestCount = priorTiming?.rounds?.length ?? 0
  let firstRequestMs = priorTiming?.firstRequestMs
  let firstResponseMs = priorTiming?.firstResponseMs
  let frame = 0
  const flushReply = (current: AssistantMessage) => {
    cancelAnimationFrame(frame)
    frame = 0
    updateReply(sessionId, current, Boolean(publishedWorkspace))
  }
  const flush = () => flushReply(reply)
  streamFlushes.set(sessionId, () => flushReply(reply.photoTiming
    ? { ...reply, photoTiming: photoTimeAtSave(reply.photoTiming, elapsed()) }
    : reply))

  let workingWorkspace = resumedDrawing ?? base ?? emptyWorkspace()
  let usedCircuitTool = Boolean(resumedDrawing)
  let explanationOnly = false
  const upload = !resumedDrawing && request.question.files.length > 0 && !realLabMode ? new UploadedCircuits(inquiryMode) : undefined
  const newPhoto = !request.prefix && request.question.files.some(file => file.isImage)
  const readCurrentPhoto = Boolean(upload && newPhoto)
  const drawingOnly = /^(?:请)?(?:只|仅)?(?:画|绘制|还原|复原)(?:出)?[^，。？！?,\n]{0,45}(?:电路图|原图)(?:[，,](?:按原图|保留|保持)[^，。？！?,\n]{1,28})?[。！!]?$/u.test(request.question.content.trim()) &&
    !/计算|解答|分析|判断|解释|说明|并求|并给出|并比较|并验证|比较|标注|预测|为什么|读数|推导/.test(request.question.content)
  if (readCurrentPhoto || priorTiming) {
    reply = { ...reply, photoTiming: { ...priorTiming, totalMs: undefined } }
  }
  const singlePhoto = readCurrentPhoto && request.question.files.length === 1 ? request.question.files[0] : undefined
  const sourceBlob = singlePhoto && pendingFiles.get(sessionId)?.find(f => f.id === singlePhoto.id)?.blob
  let photoDetails: NonNullable<Awaited<ReturnType<typeof createPhotoDrawingChecks>>>['details'] = []
  const publishDrawing = () => {
    throwIfAborted(controller.signal)
    const current = drawingFor(sessionId)?.workspace
    if (current !== (publishedWorkspace ?? base)) {
      const sameGraphs = current && publishedWorkspace &&
        current.graphs.length === publishedWorkspace.graphs.length &&
        publishedWorkspace.graphs.every((drawing, index) => drawing === current.graphs[index])
      if (!sameGraphs) {
        throw new Error('生成期间画布已有新修改，请按当前接线重新提问。')
      }
      workingWorkspace = { ...workingWorkspace, active: current.active, version: current.version + 1 }
    }
    if (newPhoto && !publishedWorkspace) {
      reply = { ...reply, photoTiming: {
        ...reply.photoTiming, firstRequestMs, firstResponseMs, drawingMs: elapsed(), requestsToDrawing: requestCount,
      } }
    }
    publishedWorkspace = workingWorkspace
    updateReply(sessionId, { ...reply, workspace: publishedWorkspace })
    persist(sessionId)
  }

  try {
    for (let attempt = 0; ; attempt += 1) {
      /** 附件补齐前出错属于上传失败，请求还没有发出 */
      let preparing = true
      let receivedContent = false
      let requestWithFiles = readCurrentPhoto ? { ...request, history: [] } : request
      let optionAnswer: string | undefined
      let inquiryAssigned = false
      let stepReviewed = false
      const requestsReview = inquiryMode && request.question.content.startsWith('【探究作答】') && Boolean(graph.inquiry?.steps)
      const pendingStep = () => {
        if (newPhoto && upload?.awaitingRead) {
          return uploadSteps.read
        }
        if (upload?.awaitingDrawing) {
          return uploadSteps.draw
        }
        if (upload && inquiryMode && !drawingOnly && !inquiryAssigned) {return uploadSteps.inquiry}
        if (requestsReview && !stepReviewed) {return uploadSteps.review}
        return upload?.needsAnswer && !optionAnswer ? uploadSteps.answer : undefined
      }
      const toolOptions = { inquiryMode, realLabMode, upload, studentText: request.question.content.replace(/^【探究作答】/, '') }
      const finishDrawing = (settled: AssistantMessage) => {
        if (conversationTurn) {
          throwIfAborted(controller.signal)
          if (settled.stopReason === 'refusal') {return settled}
          if (settled.stopReason !== 'end_turn') {throw new Error('本轮语音回复不完整，请重试。')}
          if (requestsDrawingClarification(settled)) {return { ...settled, workspace: undefined }}
        }
        const step = pendingStep()
        if (step && settled.stopReason !== 'refusal' && settled.stopReason !== 'max_tokens' && !requestsDrawingClarification(settled)) {
          throw new Error(step.error)
        }
        if (request.voice) {
          throwIfAborted(controller.signal)
          if (get().activeId !== sessionId) {
            throw new Error('会话已切换，本次语音改图已取消。')
          }
          if (settled.stopReason !== 'end_turn') {
            throw new Error('本句指令未完整完成，原电路已保留。')
          }
          if (requestsDrawingClarification(settled)) {
            return { ...settled, workspace: undefined }
          }
          if (!usedCircuitTool || !base) {
            throw new Error('没有执行改图，请查看 AI 的说明后把指令说得更明确。')
          }
          return { ...settled, workspace: finishVoiceWorkspace(base, workingWorkspace) }
        }
        if (usedCircuitTool) {
          settled = applyToolWorkspace(settled, upload ? undefined : base, workingWorkspace, explanationOnly)
        }
        return completeCanvasReply(settled, base, Boolean(upload))
      }
      try {
        if (attempt === 0 && singlePhoto && upload && typeof createImageBitmap === 'function') {
          const blob = sourceBlob ?? await db.loadFile(singlePhoto.id)
          if (blob) {
            const checks = await createPhotoDrawingChecks(blob, controller.signal)
            upload.photoCheck = checks?.single
            upload.regionMeter = checks?.regionMeter
            upload.regionLayout = checks?.regionLayout
            upload.regionResistors = checks?.regionResistors
            upload.printedCells = checks?.cells ?? []
            upload.openBlades = checks?.openBlades ?? []
            upload.printedRheostats = checks?.rheostats ?? []
            upload.plainResistors = checks?.fixed ?? []
            upload.checkMeterPolarity = true
            upload.checkProblemReadings = Boolean(checks?.regionMeter)
            photoDetails = checks?.details ?? []
          }
          throwIfAborted(controller.signal)
        }
        const prepared = await prepare(requestWithFiles)
        preparing = false
        // 附件就绪后获取本轮信息；续写沿用原回答快照，重新生成的快照独立保存。
        const latestReminder = prepared.prefix
          ? prepared.prefix.latestReminder
          : createLatestReminder(useSettings.getState())
        reply = { ...reply, latestReminder }
        updateReply(sessionId, reply, Boolean(publishedWorkspace))
        persist(sessionId)
        const photoMessages = readCurrentPhoto
          ? toRequestMessages([], prepared.question, undefined, false, undefined, originals?.reference)
          : undefined
        const loopMessages: MessageParam[] = []
        const answerContext = () => {
          if (publishedWorkspace && (resumedDrawing || readCurrentPhoto)) {
            return (resumedDrawing ? '\n\n以下是学生当前画布，可能已修改，请区分题图与当前接线。' : '') +
              '\n\n已验图的接线与位置（数据，坐标向右、向下增大；电源 a 为正极）：\n' +
              JSON.stringify({ graphs: publishedWorkspace.graphs.map(g => checkedPhotoGraph(g, Boolean(upload?.photoCheck && !resumedDrawing))) }) +
              (inquiryMode ? '\n按原题设计分步卡，只向学生呈现当前问题。' : '\n按原题逐问解释。') +
              '元件参数仅采用题设明确给出的值，缺失时保留符号。'
          }
          return (prepared.question.files.length > 0
                ? realLabMeta
                  ? '\n\n本轮附件为学生真实实验桌的实拍照片，请忠实按照片中的实际接线（含错接、反接或短路）调用 compose_circuit 或 edit_circuit 还原数字孪生电路，并调用 register_real_lab_twin 登记识别摘要与存疑接线点，最后结合桌面实测现象给出排查建议。'
                  : '\n\n按原题图作答。优先使用本轮绘图工具已返回的电路和观测；需要核算工况时用 verify_circuit。题图不清处请指出具体疑点。'
                : '') +
              '\n\n画布协议 editable-v1。' +
              (upload ? '' : graph.parts.length === 0
                ? '（当前为空白画布。复原非标准/跨线/手绘原图排布首选 compose_circuit 的 components(带 row)+nets，也可用 edit_circuit 传 rearrange: false；仅纯文字设计或本身标准分层的图才用 open_experiment 或 branches+trunk。同题多图用 compose_circuits。）'
                : '（修改现图用 edit_circuit，只读验图用 verify_circuit，解释已标记的故障用 explain_fault。）') +
              '以下是当前选中电路的数据快照：\n' +
              canvasSnapshot(graph, base, inquiryMode)
        }
        const messagesForAnswer = (context: Request) => toRequestMessages(
          context.history,
          { ...context.question, content: context.question.content + answerContext() },
          prepared.prefix,
          Boolean(initial.thinking && (!prepared.prefix || (prepared.prefix.provider ?? 'deepseek') === provider)),
          latestReminder,
          originals?.reference
        )
        let answerMessages: MessageParam[] | undefined
        const uploadedLayoutAddendum = upload
          ? [
              '按已验图的元件朝向、接线与开关初态分析，需要比较读数或改变状态时可调用 verify_circuit。等效画法留在「换种画法」。',
              inquiryMode ? '验图后调用 set_inquiry_prompt，用原题的已知量和所求设置分步解题卡，一轮只呈现当前问题。' : '图形选择题验图后必须调用 answer_uploaded_options，逐个说明应选或不选的具体依据。这个工具直接显示最终回答。不要在正文重复或附加绘图代码。',
            ].join('\n')
          : ''
        const loadAnswerPrompt = async () => [
          await loadTeachingSkill(controller.signal, schoolStage, publishedWorkspace && !inquiryMode && !upload?.needsAnswer ? 'photo-answer' : 'full'),
          realLabMeta
            ? buildRealLabSystemAddendum(realLabMeta.symptom, realLabMeta.symptomNote, inquiryMode)
            : '',
          inquiryMode ? buildInquirySystemAddendum(workingWorkspace.graphs[workingWorkspace.active] ?? graph) : '',
          uploadedLayoutAddendum,
          request.voice ? voiceCommandRule : '',
          conversationTurn ? '网页语音对话请先用 1–3 句自然口语直接回答当前问题，用户要求详细说明时再展开。改图使用现有电路工具和当前图的真实元件编号；指代有多个可能目标时先追问，不执行修改。' : '',
        ]
          .filter(Boolean)
          .join('\n')
        let answerPrompt: string | undefined

        type RoundBlock =
          | { type: 'thinking'; thinking: string; signature: string }
          | { type: 'text'; text: string }
          | {
              type: 'tool_use'
              id: string
              name: string
              initialInput: Record<string, unknown>
              jsonChunks: string[]
            }

        let correctedStep: ReturnType<typeof pendingStep>
        let previousToolFailure: string | undefined
        let previousDiagram: Record<string, unknown> | undefined
        let retriedPhotoFormat = false
        let interruptedAnswer: ReplyBlock[] | undefined
        let answerTextOnly = false
        for (let round = 0; round <= MAX_TOOL_ROUNDS; round += 1) {
          let roundStart = reply.blocks.length
          if (round > 0) {
            const tail = reply.blocks.at(-1)
            if (tail?.type === 'text' && tail.text && !tail.text.endsWith('\n\n')) {
              const pad = tail.text.endsWith('\n') ? '\n' : '\n\n'
              reply = {
                ...reply,
                blocks: [
                  ...reply.blocks.slice(0, -1),
                  { ...tail, text: tail.text + pad },
                ],
              }
            }
          }
          const allowClientTools = round < MAX_TOOL_ROUNDS && !prepared.prefix
          const checkedSingle = Boolean(publishedWorkspace && upload?.photoCheck && !inquiryMode && !upload.needsAnswer && publishedWorkspace.graphs.length === 1)
          const clientTools = !allowClientTools || answerTextOnly ? [] : getCircuitClientTools(toolOptions).filter(tool =>
            (!request.voice || tool.name === 'edit_circuit' || tool.name === 'verify_circuit') &&
            (!checkedSingle || tool.name === 'verify_circuit' || tool.name === 'explain_fault'))
          const readingMessages = upload && (upload.awaitingRead || upload.awaitingDrawing) ? photoMessages : undefined
          if (readingMessages && reply.prefix) {
            reply = { ...reply, prefix: false }
          }
          const jsonReading = readingMessages && upload?.awaitingRead && allowClientTools ? upload.photoCheck : undefined
          let contextMessages = readingMessages
          if (readingMessages && photoDetails.length) {
            contextMessages = [...readingMessages, { role: 'user', content: [
              { type: 'text', text: '第一张整页用于选题、读取该题的全部已知数值和比例。先将这些数值落实到各元件 params 和原图状态的 referenceReadings，再从下面同页局部核对接线。忽略邻题，沿元件端面墨线过转角和结点，至另一元件即止，区分轮廓和实际引线。region 使用整页坐标。' },
              ...photoDetails,
            ] }]
          }
          let system = jsonReading
            ? singlePhotoPrompt +
              '\n原图核对提示：' +
              jsonReading.landmarks +
              '\n本地初测拓扑草稿（仅供参考，请逐项对照原照核验；务必将占位 ID 改为原图实际标号并补全看清的题干参数；若拓扑与跨线和原照一致可直接沿用，有差异请以原照为准修正）：\n' +
              JSON.stringify(jsonReading.draft)
            : photoReadingPrompt + (readingMessages && upload?.printedCells.length
              ? '\n整页像素检测到的电池（x、y 为 0–1000 原页坐标，positive 为较长极板所在侧）：' +
                JSON.stringify(upload.printedCells) + '。只采用所问题图以内的记录，填写整页 region，按长极板接 .a，追至外部接点。'
              : '') + (readingMessages && upload?.printedRheostats.length
                ? '\n原页电阻框和外部墨线核对（x/y 同为整页千分坐标）。仅采用所问题内滑变对应的记录。ends 按纸面方位列悬空或有线的固定端，wiperTies 是沿外部导线与滑片同节点的固定端，battery 是直接连至电池哪一极：' +
                  JSON.stringify(upload.printedRheostats)
                : '')
          if (!contextMessages) {
            requestWithFiles = request
            if (photoMessages && !answerMessages) {
              // Only the independent answer's text and signed thinking can become its continuation prefix.
              loopMessages.length = 0
              reply = { ...reply, prefix: true, blocks: keepRoundThinking(reply.blocks, 0) }
              roundStart = reply.blocks.length
            }
            answerPrompt ??= checkedSingle
              ? '你是物理老师。学段：' + schoolStage + '。逐问作答，列必要计算。nets 每组是同一导线节点。闭合后电流方向是按已核接线推算的结果，图上是否标了箭头要看原照。判断短接依据灯两端是否被导线直接连通。需要观察电流时，可提示学生点画布的开关闭合，再点恢复。电压、电阻按题干取值，缺失时用符号。剪断位置有歧义时分线段说明。正文使用“电源正极/负极、左端/右端”等课堂语言，禁止在正文中出现 .a/.b 等内部端口名。'
              : await loadAnswerPrompt()
            system = answerTextOnly
              ? answerPrompt + '\n本轮电路已经绘制并保留在画布上。直接用正文作答和计算，陈述依据。此轮没有可调用的工具。'
              : answerPrompt
            answerMessages ??= messagesForAnswer(photoMessages && request.history.length > 0
              ? await prepare(requestWithFiles)
              : prepared)
            contextMessages = answerMessages
          }
          const requestTools = jsonReading || answerTextOnly
            ? []
            : custom || readingMessages || checkedSingle
              ? clientTools
              : [...serverTools(initial.search ?? false), ...clientTools]
          requestCount++
          firstRequestMs ??= elapsed()
          const providerEvents = streamRound({
            model: !custom && (readCurrentPhoto || resumedDrawing) ? MODEL : initial.model ?? MODEL,
            system,
            messages: [...contextMessages, ...loopMessages],
            thinking: { type: initial.thinking ? 'enabled' : 'disabled' },
            ...((checkedSingle || readingMessages) && initial.thinking ? { output_config: { effort: 'low' as const } } : {}),
            safety_check: SAFETY_CHECK,
            tools: requestTools,
            ...(!readingMessages && titleRequests.has(controller) ? { title: { enabled: true } } : {}),
          })
          const blockIndexes = new Map<number, number>()
          const roundBlocks = new Map<number, RoundBlock>()
          const completedRounds = reply.photoTiming?.rounds ?? []
          const correction = previousToolFailure || correctedStep || retriedPhotoFormat
          const readingStage = upload?.awaitingRead ? 'read' : 'draw'
          const stage = readingMessages ? (correction ? 'correct' : readingStage) : 'answer'
          const events = reply.photoTiming ? timePhotoRound(providerEvents, stage, elapsed, measured => {
            reply = { ...reply, photoTiming: { ...reply.photoTiming, firstRequestMs, rounds: [...completedRounds, measured] } }
            if (document.visibilityState === 'hidden') {
              flush()
            } else {
              frame ||= requestAnimationFrame(flush)
            }
          }) : providerEvents
          const stream = jsonReading ? photoReadingStream(events, previousDiagram) : prepared.question.files.length ? uploadedToolStream(events, clientTools) : events
          try {
            for await (const event of stream) {
              if (event.type === 'message_start' && firstResponseMs === undefined) {
                firstResponseMs = elapsed()
                if (reply.photoTiming) {
                  reply = { ...reply, photoTiming: { ...reply.photoTiming, firstRequestMs, firstResponseMs } }
                }
              }
              receivedContent ||= event.type === 'content_block_start'
              if (event.type === 'content_block_start') {
                const b = event.content_block
                if (b.type === 'thinking') {
                  roundBlocks.set(event.index, {
                    type: 'thinking',
                    thinking: b.thinking,
                    signature: b.signature,
                  })
                } else if (b.type === 'text') {
                  roundBlocks.set(event.index, { type: 'text', text: b.text })
                } else if (b.type === 'tool_use') {
                  roundBlocks.set(event.index, {
                    type: 'tool_use',
                    id: b.id,
                    name: b.name,
                    initialInput:
                      typeof b.input === 'object' && b.input !== null && !Array.isArray(b.input)
                        ? (b.input as Record<string, unknown>)
                        : {},
                    jsonChunks: [],
                  })
                }
              } else if (event.type === 'content_block_delta') {
                const tracked = roundBlocks.get(event.index)
                if (tracked) {
                  if (tracked.type === 'thinking' && event.delta.type === 'thinking_delta') {
                    tracked.thinking += event.delta.thinking
                  } else if (
                    tracked.type === 'thinking' &&
                    event.delta.type === 'signature_delta'
                  ) {
                    tracked.signature += event.delta.signature
                  } else if (tracked.type === 'text' && event.delta.type === 'text_delta') {
                    tracked.text += event.delta.text
                  } else if (
                    tracked.type === 'tool_use' &&
                    event.delta.type === 'input_json_delta'
                  ) {
                    tracked.jsonChunks.push(event.delta.partial_json)
                  }
                }
              }
              if (
                event.type === 'message_delta' &&
                (event.delta.stop_reason === 'end_turn' || event.delta.stop_reason === 'max_tokens') &&
                event.delta.title?.trim() &&
                titleRequests.has(controller) &&
                !controller.signal.aborted &&
                !get().importingHistory
              ) {
                const title = event.delta.title.trim()
                updateSession(sessionId, (session) => (session.title ? session : { ...session, title }))
                titleRequests.delete(controller)
              }
              reply = applyEvent(reply, event, Date.now(), blockIndexes)
              if (document.visibilityState === 'hidden') {
                flush()
              } else {
                frame ||= requestAnimationFrame(flush)
              }
            }
          } catch (error) {
            const badAnswerTool = error instanceof UploadedToolFormatError && !upload?.needsAnswer && !inquiryMode && !realLabMode
            if (stage === 'answer' && publishedWorkspace && reply.photoTiming && !controller.signal.aborted &&
                !reply.stopReason && (badAnswerTool || isTransientGenerationError(error))) {
              notePhotoIssue(error.message || '答题响应中断')
              const partial = reply.blocks.slice(roundStart).filter(b => b.type === 'text' && b.text.trim())
              if (!interruptedAnswer) {
                answerTextOnly = badAnswerTool
                interruptedAnswer = partial
                reply = { ...reply, blocks: reply.blocks.slice(0, roundStart) }
                round -= 1 // Replay this request with the same tool budget and verified circuit.
                continue
              }
              if (!partial.length && interruptedAnswer.length) {
                reply = { ...reply, blocks: [...reply.blocks.slice(0, roundStart), ...interruptedAnswer] }
              }
              throw new ApiError(error.kind, { key: 'photoAnswerInterrupted' }, error.status)
            }
            if (!jsonReading || !(error instanceof PhotoReadingFormatError)) {
              throw error
            }
            notePhotoIssue(error.message)
            if (retriedPhotoFormat || round >= MAX_TOOL_ROUNDS - 1) {
              throw error
            }
            retriedPhotoFormat = true
            loopMessages.push({ role: 'user', content: '请对照原图重新提交完整 JSON。' + error.message })
            reply = { ...reply, blocks: keepRoundThinking(reply.blocks, roundStart), stopReason: undefined }
            continue
          }
          // Keep the retry limit for this answer, but never restore text from a completed tool round.
          if (interruptedAnswer) {
            interruptedAnswer = []
          }
          const toolCalls = [...roundBlocks.entries()]
            .sort(([a], [b]) => a - b)
            .flatMap(([, block]) => (block.type === 'tool_use' ? [block] : []))
          if (reply.stopReason !== 'tool_use' || toolCalls.length === 0 || !allowClientTools) {
            const step = pendingStep()
            if (step && reply.stopReason === 'end_turn' && allowClientTools && !requestsDrawingClarification(reply)) {
              if (correctedStep === step) {
                throw new Error(step.error)
              }
              correctedStep = step
              const content = [...roundBlocks.values()].filter(b => b.type !== 'tool_use')
              if (content.length) {
                loopMessages.push({ role: 'assistant', content })
                loopMessages.push({ role: 'user', content: step.retry })
                reply = { ...reply, blocks: keepRoundThinking(reply.blocks, roundStart), stopReason: undefined }
                continue
              }
            }
            break
          }
          const roundAssistantContent: AssistantBlockParam[] = []
          for (const [, block] of [...roundBlocks.entries()].sort(([a], [b]) => a - b)) {
            if (block.type === 'thinking') {
              if (block.thinking.trim() || block.signature) {
                roundAssistantContent.push({
                  type: 'thinking',
                  thinking: block.thinking,
                  signature: block.signature,
                })
              }
            } else if (block.type === 'text') {
              if (block.text) {
                roundAssistantContent.push({ type: 'text', text: block.text })
              }
            } else {
              let parsedInput = block.initialInput
              if (block.jsonChunks.length > 0) {
                try {
                  const candidate: unknown = JSON.parse(block.jsonChunks.join(''))
                  if (typeof candidate === 'object' && candidate !== null && !Array.isArray(candidate)) {
                    parsedInput = candidate as Record<string, unknown>
                  }
                } catch {
                  // Parse error is reported back to the model in tool_result below.
                }
              }
              const callParam: ToolUseBlockParam = {
                type: 'tool_use',
                id: block.id,
                name: block.name,
                input: parsedInput,
              }
              roundAssistantContent.push(callParam)
            }
          }
          const toolResults: ToolResultBlockParam[] = []
          for (const call of toolCalls) {
            let parsedInput = call.initialInput
            let parseError: string | undefined
            if (call.jsonChunks.length > 0) {
              try {
                const candidate: unknown = JSON.parse(call.jsonChunks.join(''))
                if (typeof candidate === 'object' && candidate !== null && !Array.isArray(candidate)) {
                  parsedInput = candidate as Record<string, unknown>
                } else {
                  parseError = '工具参数必须是 JSON 对象'
                }
              } catch (err) {
                parseError = '工具参数 JSON 格式错误：' + (err instanceof Error ? err.message : String(err))
              }
            }
            if (upload && !(jsonReading ? call.name === 'read_uploaded_circuits' : requestTools.some(tool => tool.name === call.name))) {
              parseError = '请使用本轮提供的工具，先核对读图或验图结果，再进行下一步。'
            }
            if (parseError) {
              if (request.voice) {
                throw new Error('语音改图指令格式无效，原电路已保留。')
              }
              toolResults.push({
                type: 'tool_result',
                tool_use_id: call.id,
                content: JSON.stringify({ error: parseError }),
                is_error: true,
              })
              continue
            }
            if (request.voice && !clientTools.some(tool => tool.name === call.name)) {
              throw new Error('语音改图返回了未允许的操作，原电路已保留。')
            }
            const outcome = executeCircuitTool(call.name, parsedInput, workingWorkspace, toolOptions)
            if (request.voice && outcome.isError) {
              throw new Error('语音改图未通过校验，原电路已保留。')
            }
            if (outcome.finalText !== undefined) {
              optionAnswer = outcome.finalText
              reply = { ...reply, stopReason: 'end_turn', blocks: [...keepRoundThinking(reply.blocks, roundStart), { type: 'text', text: optionAnswer }] }
              break
            }
            if (!outcome.isError && !outcome.readOnly) {
              if (call.name === 'set_inquiry_prompt') {inquiryAssigned = true}
              if (call.name === 'review_inquiry_step') {stepReviewed = true}
              workingWorkspace = outcome.workspace
              usedCircuitTool = true
              explanationOnly = Boolean(outcome.isExplanationOnly)
              if (upload && !upload.awaitingRead && !upload.awaitingDrawing) {
                publishDrawing()
              }
            }
            toolResults.push({
              type: 'tool_result',
              tool_use_id: call.id,
              content: outcome.output,
              ...(outcome.isError ? { is_error: true } : {}),
            })
          }
          if (optionAnswer) {
            break
          }
          if (requestsReview && stepReviewed) {
            reply = { ...reply, stopReason: 'end_turn', blocks: [
              ...keepRoundThinking(reply.blocks, roundStart), { type: 'text', text: '点评已显示在题旁。' },
            ] }
            break
          }
          if (inquiryAssigned && !requestsReview && !upload?.awaitingRead && !upload?.awaitingDrawing) {
            const text = workingWorkspace.graphs.length === 1 ? '从图旁的第一问开始。' : '单独打开有探究卡的电路图，从第一问开始。'
            reply = { ...reply, stopReason: 'end_turn', blocks: [...keepRoundThinking(reply.blocks, roundStart), { type: 'text', text }] }
            break
          }
          if (drawingOnly && publishedWorkspace && upload && !upload.awaitingRead && !upload.awaitingDrawing && !upload.needsAnswer && !inquiryMode) {
            reply = { ...reply, stopReason: 'end_turn', blocks: [
              ...keepRoundThinking(reply.blocks, roundStart), { type: 'text', text: '已按题图绘制电路。' },
            ] }
            break
          }
          if (upload && toolResults.every(result => result.is_error)) {
            notePhotoIssue(JSON.parse(toolResults[0].content).error)
            const failed = JSON.stringify(toolCalls.map((call, index) =>
              [call.name, call.initialInput, call.jsonChunks.join(''), toolResults[index].content]))
            if (failed === previousToolFailure) {
              const detail = JSON.parse(toolResults[0].content).error
              throw new Error('模型重复提交了未通过校验的电路指令。' + detail + ' 请重试。')
            }
            previousToolFailure = failed
          } else {
            previousToolFailure = undefined
          }
          if (jsonReading) {
            loopMessages.length = 0
            if (toolResults.some(result => result.is_error)) {
              const feedback = toolResults.map(result => JSON.parse(result.content).error).join('\n')
              previousDiagram = (toolCalls[0].initialInput.diagrams as Record<string, unknown>[])[0]
              loopMessages.push({ role: 'user', content: '上一版读图为 ' + JSON.stringify(previousDiagram) +
                '\n核对原图时发现：' + feedback + '\n请核对原照。只改有误字段可回复 {"replace":{…}}，其中每个数组填修正后的完整数组。也可重交完整图，保留题干参数。' })
            }
          } else {
            loopMessages.push(
              { role: 'assistant', content: roundAssistantContent },
              { role: 'user', content: toolResults }
            )
          }
          reply = { ...reply, stopReason: undefined }
        }
        if (!publishedWorkspace && drawingFor(sessionId)?.workspace !== base) {
          throw new Error('生成期间画布已有新修改，请按当前接线重新提问。')
        }
        if (usedCircuitTool && realLabMeta) {
          const targetIdx = workingWorkspace.active
          workingWorkspace = {
            ...workingWorkspace,
            graphs: workingWorkspace.graphs.map((g, idx) =>
              idx === targetIdx
                ? {
                    ...g,
                    realLab: {
                      ...g.realLab,
                      photoFileId: realLabMeta.photoFileId,
                      photoName: realLabMeta.photoName,
                      symptom: realLabMeta.symptom,
                      ...(realLabMeta.symptomNote ? { symptomNote: realLabMeta.symptomNote } : {}),
                      stage: g.realLab?.stage ?? 'verify',
                    },
                  }
                : g
            ),
          }
        }
        reply = finishDrawing(settleReply(reply, 'done', Date.now()))
        break
      } catch (error) {
        if (controller.signal.aborted) {
          reply = settleReply(reply, 'stopped', Date.now())
          break
        }
        if (preparing) {
          reply = settleReply(reply, 'error', Date.now(), {
            kind: 'upload',
            message: '',
            localMessage: describeUploadError(error),
            retryable: isRetryableApiError(error),
          })
          break
        }
        // 附件失效：重新补传后重发。收到过内容块（含丢弃的客户端工具）后不自动重发。
        if (
          !custom &&
          attempt < FILE_RETRY_LIMIT &&
          !receivedContent &&
          reuploadInvalidatedFiles(sessionId, requestWithFiles, error)
        ) {
          await waitForRetry(attempt, controller.signal)
          if (controller.signal.aborted) {
            reply = settleReply(reply, 'stopped', Date.now())
            break
          }
          continue
        }
        if (!conversationTurn && error instanceof ApiError && error.kind === 'interrupted' && reply.stopReason && reply.stopReason !== 'tool_use') {
          // 已收到 message_delta 的结束原因，只是缺了结尾的 message_stop
          if (!publishedWorkspace && drawingFor(sessionId)?.workspace !== base) {
            reply = settleReply(reply, 'error', Date.now(), {
              kind: 'protocol',
              message: '画布已更新，请重新提问。',
            })
          } else {
            try {
              reply = finishDrawing(settleReply(reply, 'done', Date.now()))
            } catch (e) {
              reply = settleReply(reply, 'error', Date.now(), {
                kind: 'protocol',
                message: e instanceof Error ? e.message : String(e),
              })
            }
          }
        } else if (error instanceof ApiError) {
          reply = settleReply(reply, 'error', Date.now(), {
            kind: error.kind,
            message: error.message,
            status: error.status,
            localMessage: error.localMessage,
          })
        } else {
          reply = settleReply(reply, 'error', Date.now(), {
            kind: 'protocol',
            message: error instanceof Error ? error.message : String(error),
          })
        }
        break
      }
    }
  } finally {
    unsubscribe?.()
    request.signal?.removeEventListener('abort', abortVoice)
    titleRequests.delete(controller)
    streamFlushes.delete(sessionId)
    if (reply.photoTiming) {
      reply = { ...reply, photoTiming: photoTimeAtSave({ ...reply.photoTiming, firstRequestMs, firstResponseMs }, elapsed()) }
    }
    flush()
    set((state) => ({
      streaming: Object.fromEntries(
        Object.entries(state.streaming).filter(([id]) => id !== sessionId)
      ),
    }))
    persist(sessionId)
  }
  return reply
}
