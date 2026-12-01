import { create } from 'zustand'
import { executeCircuitTool, getCircuitClientTools } from '../../features/experiment/circuitTools.js'
import { UploadedCircuits } from '../../features/experiment/uploadedCircuits.js'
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
  getSessionCanvas,
  requestsDrawingClarification,
} from '../../features/experiment/sessionCanvas.js'
import { teachingNames } from '../../features/experiment/teachingParts.js'
import {
  emptyGraph,
  emptyWorkspace,
  templateWorkspace,
  type RealLabSymptom,
  type Workspace,
} from '../../features/experiment/editorGraph.js'
import { inspectCircuit } from '../../features/experiment/inspectCircuit.js'
import { translate } from '../../i18n/index.js'
import { getAbortReason, throwIfAborted } from '../../utils/abort.js'
import { createId } from '../../utils/id.js'
import { ApiError, streamMessage } from '../api/client.js'
import { uploadedToolStream } from '../api/uploadedToolStream.js'
import type {
  AssistantBlockParam,
  ChatModel,
  CreateMessageRequest,
  MessageParam,
  ToolResultBlockParam,
  ToolUseBlockParam,
} from '../api/types.js'
import { extractFileIds, getFileErrorCode, isRetryableApiError } from '../api/errors.js'
import {
  cancelUpload,
  checkImageFileIds,
  describeUploadError,
  resolveMimeType,
  uploadAttachment,
  useUploads,
} from '../attachments.js'
import { useSettings } from '../settings.js'
import { appendBranch, getVisibleMessages, normalizeSession, selectVersion } from './branches.js'
import * as db from './db.js'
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
  '你正在转录学生上传的电路题图。先看当前附件，只读图与绘图；各小问、计算和验算留到电路显示后。',
  '先用 read_uploaded_circuits 登记所有独立电路。按视觉顺序逐行记录元件 ID，沿线记录共点的物理端子，登记断开的开关。表盘和文字选项不单独画。纯文字设计题可按题意构图。',
  '单幅清晰图同时填写 drawing，包含 title 和 components。行序、共点和开关初态使用登记数据。默认横放的 a 在左、b 在右；翻转后位置交换，编号不变。电池正极 a 或开关支点 a 在右时用 flipped:true。参数只抄看清的题设。',
  '灯排上方或下方绕行的导线用 bridges 标明 row、该共点的一个 pin、side（above 或 below）。程序生成拐角。多幅图或确需单独指定几何时先登记，下一步按原样绘制。',
  '已经登记后就调用当前提供的绘图工具。接点有决定性歧义时用 ```circuit 代码块输出 {"action":"clarify","question":"具体的疑点"}。不要猜测或提前答题。',
].join('\n')
const uploadSteps = {
  read: { retry: '请先用 read_uploaded_circuits 登记原图；题图不清时用 clarify 指出疑点。', error: '模型未完成读图，请重试。' },
  draw: { retry: '请用绘图工具按读图记录画齐全部电路。接线无法确定时，用 clarify 说明存疑处。', error: '模型已读图，但没有生成完整的电路图，请重试。' },
  answer: { retry: '请调用 answer_uploaded_options 提交全部选项的逐图判读。', error: '模型未完成各选项的判读，请重试。' },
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

/** 按当前开关创建回复：深度思考对应 thinking，智能搜索控制 deepseek_web_search。 */
const createReply = (): AssistantMessage => {
  const { thinking, search, model } = useSettings.getState()
  return {
    id: createId(),
    role: 'assistant',
    createdAt: Date.now(),
    model,
    thinking,
    search,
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

export function saveCanvasEdit(
  sessionId: string | null,
  workspace: Workspace,
  expected?: Workspace
) {
  if (!get().ready || get().importingHistory || get().activeId !== sessionId) {
    throw new Error('画布正在切换，请重新操作')
  }
  const id = sessionId ?? createSession(Date.now(), '自由搭建')
  if (sessionId === null) {
    useDrafts.setState((state) => {
      const drafts = new Map(state.drafts),
        previous = drafts.get(null)
      if (previous) {
        drafts.set(id, previous)
        drafts.delete(null)
      }
      return { drafts }
    })
  }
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
}

/**
 * 提交指定会话的最新草稿；null 表示新建会话。
 * 同步接收成功才清空草稿，附件原件由会话接管；保存失败仍通过保存入口重试。
 */
export const sendMessage = (targetSessionId: string | null) => {
  if (get().importingHistory || !get().ready) {
    return false
  }
  const prepared = prepareDraftMessage(getDraft(targetSessionId), useUploads.getState().tasks)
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
    sessionId = createSession(now)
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
      imageSizeChecked: isImage,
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

/** 探究面板快捷发送：已有 API Key 时直接发出，无 Key 时填入草稿供查看。 */
export const sendInquiryMessage = (targetSessionId: string | null, text: string): boolean => {
  const trimmed = text.trim()
  if (!trimmed || get().importingHistory || !get().ready) {
    return false
  }
  const previousDraft = getDraft(targetSessionId).text
  setDraftText(targetSessionId, trimmed)
  const sent = sendMessage(targetSessionId)
  if (!sent) {
    setDraftText(targetSessionId, previousDraft ? `${previousDraft}\n${trimmed}` : trimmed)
  }
  return sent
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
  const apiKey = useSettings.getState().apiKey ?? ''
  if (!apiKey) {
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
  void uploadAttachment(apiKey, photoId, file, file.name, true).catch(() => {})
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
  if (question?.role !== 'user' || path[index]?.role !== 'assistant') {
    return
  }
  const history = path.slice(0, index - 1)
  const reply = createReply()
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
  const { thinking, search } = useSettings.getState()
  const reply: AssistantMessage = {
    ...previous,
    // 未记录请求配置的回复，续写时使用默认模型和当前开关。
    model: previous.model ?? MODEL,
    thinking: previous.thinking ?? thinking,
    search: previous.search ?? search,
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
  const reply: AssistantMessage = { ...previous, status: 'pending', error: undefined }
  updateReply(sessionId, reply)
  persist(sessionId)
  void streamReply(sessionId, reply, { history: path.slice(0, index - 1), question })
}

type Request = { history: Message[]; question: UserMessage; prefix?: AssistantMessage }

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
const ensureServerId = async (apiKey: string, file: FileAttachment): Promise<string | null> => {
  if (file.serverId) {
    return file.serverId
  }
  const task = useUploads.getState().tasks[file.id]
  if (task?.status === 'done') {
    return task.serverId
  }
  const blob = await db.loadFile(file.id)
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
const prepareFiles = async (sessionId: string, request: Request, signal: AbortSignal) => {
  const epoch = historyEpoch
  // 服务端判定 file_id 失效时会清掉会话里的 serverId，先用最新消息替换请求快照，
  // 否则快照里仍是旧 id，补传会直接复用它。
  request = refreshRequest(sessionId, request)
  const apiKey = useSettings.getState().apiKey ?? ''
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
  if (checked.size > 0) {
    saveServerIds(sessionId, checked)
    request = refreshRequest(sessionId, request)
  }
  const uploads = Promise.allSettled(
    request.question.files.map(async (file) => {
      const serverId = await ensureServerId(apiKey, file)
      if (serverId && serverId !== file.serverId) {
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
      const serverId = await Promise.race([ensureServerId(apiKey, file), aborted])
      if (serverId) {
        serverIds.set(file.id, serverId)
        saveServerIds(sessionId, new Map([[file.id, serverId]]))
      }
    } catch {
      throwIfAborted(signal)
    }
  }

  // 用补齐后的会话重新取历史与提问，保证请求里都是 serverId
  const session = getSession(sessionId)
  const resolve = <T extends Message>(message: T): T =>
    (session?.messages.find((m) => m.id === message.id) as T | undefined) ?? message
  return {
    history: request.history.map(resolve),
    question: resolve(request.question),
    prefix: request.prefix,
  }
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

/**
 * 请求并消费流：先补齐附件的 serverId，再发请求；流式增量按动画帧刷新内存，完成、失败或停止后落盘。
 * 补传失败时回复记为 upload 错误，可重试。
 * 服务端判定 file_id 失效时重新补传后重发，退避重试且次数有上限，超过则按原始报错收尾。
 */
const streamReply = async (sessionId: string, initial: AssistantMessage, request: Request) => {
  const { inquiryMode, schoolStage } = useSettings.getState()
  const realLabMeta = request.question.realLab
  const realLabMode = Boolean(realLabMeta)
  const base = drawingFor(sessionId)?.workspace
  const graph = base?.graphs[base.active] ?? emptyGraph()
  const inspection = inspectCircuit(graph)
  const snapshot = JSON.stringify({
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
  const controller = new AbortController()
  if (!getSession(sessionId)?.title) {
    titleRequests.add(controller)
  }
  set((state) => ({ streaming: { ...state.streaming, [sessionId]: controller } }))
  let reply = initial
  let publishedWorkspace: Workspace | undefined
  const startedAt = performance.now()
  let requestCount = 0
  let firstRequestMs: number | undefined
  let firstResponseMs: number | undefined
  let frame = 0
  const flush = () => {
    cancelAnimationFrame(frame)
    frame = 0
    updateReply(sessionId, reply, Boolean(publishedWorkspace))
  }
  streamFlushes.set(sessionId, flush)

  try {
    for (let attempt = 0; ; attempt += 1) {
      /** 附件补齐前出错属于上传失败，请求还没有发出 */
      let preparing = true
      let receivedContent = false
      let workingWorkspace = base ?? emptyWorkspace()
      let usedCircuitTool = false
      let explanationOnly = false
      const upload = request.question.files.length > 0 && !realLabMode ? new UploadedCircuits(inquiryMode) : undefined
      const newPhoto = !request.prefix && request.question.files.some(file => file.isImage)
      const readCurrentPhoto = Boolean(upload && newPhoto)
      let requestWithFiles = readCurrentPhoto ? { ...request, history: [] } : request
      let optionAnswer: string | undefined
      const pendingStep = () => {
        if (newPhoto && upload?.awaitingRead) {
          return uploadSteps.read
        }
        if (upload?.awaitingDrawing) {
          return uploadSteps.draw
        }
        return upload?.needsAnswer && !optionAnswer ? uploadSteps.answer : undefined
      }
      const toolOptions = { inquiryMode, realLabMode, upload }
      const finishDrawing = (settled: AssistantMessage) => {
        const step = pendingStep()
        if (step && settled.stopReason !== 'refusal' && settled.stopReason !== 'max_tokens' && !requestsDrawingClarification(settled)) {
          throw new Error(step.error)
        }
        if (usedCircuitTool) {
          settled = applyToolWorkspace(settled, upload ? undefined : base, workingWorkspace, explanationOnly)
        }
        return completeCanvasReply(settled, base, Boolean(upload))
      }
      try {
        const prepared = await prepareFiles(sessionId, requestWithFiles, controller.signal)
        preparing = false
        // 附件就绪后获取本轮信息；续写沿用原回答快照，重新生成的快照独立保存。
        const latestReminder = prepared.prefix
          ? prepared.prefix.latestReminder
          : createLatestReminder(useSettings.getState())
        reply = { ...reply, latestReminder }
        updateReply(sessionId, reply)
        persist(sessionId)
        const photoMessages = readCurrentPhoto ? toRequestMessages([], prepared.question) : undefined
        const loopMessages: MessageParam[] = []
        const messagesForAnswer = (context: Request) => toRequestMessages(
          context.history,
          {
            ...context.question,
            content:
              prepared.question.content +
              (prepared.question.files.length > 0
                ? realLabMeta
                  ? '\n\n本轮附件为学生真实实验桌的实拍照片，请忠实按照片中的实际接线（含错接、反接或短路）调用 compose_circuit 或 edit_circuit 还原数字孪生电路，并调用 register_real_lab_twin 登记识别摘要与存疑接线点，最后结合桌面实测现象给出排查建议。'
                  : '\n\n按原题图作答。优先使用本轮绘图工具已返回的电路和观测；需要核算工况时用 verify_circuit。题图不清处请指出具体疑点。'
                : '') +
              '\n\n画布协议 editable-v1。' +
              (upload ? '' : graph.parts.length === 0
                ? '（当前为空白画布。复原非标准/跨线/手绘原图排布首选 compose_circuit 的 components(带 row)+nets，也可用 edit_circuit 传 rearrange: false；仅纯文字设计或本身标准分层的图才用 open_experiment 或 branches+trunk。同题多图用 compose_circuits。）'
                : '（修改现图用 edit_circuit，只读验图用 verify_circuit，解释已标记的故障用 explain_fault。）') +
              '以下是当前选中电路的数据快照：\n' +
              snapshot,
          },
          prepared.prefix,
          initial.thinking ?? false,
          latestReminder
        )
        let answerMessages: MessageParam[] | undefined
        const basePrompt = await loadTeachingSkill(controller.signal, schoolStage)
        const uploadedLayoutAddendum = upload
          ? [
              '本轮先看完整题面再解题。调用 read_uploaded_circuits 登记每幅原图（含所有错误选项）和各排元件；只含表盘或文字的选项不单独建电路。若图不清晰，用 clarify 指出需要确认的接点。纯文字设计题可登记题意需要的布局。',
              '已验图的单幅图直接作答。按原图的元件朝向、接线与开关初态逐问分析；需要比较读数或改变状态时可调用 verify_circuit。等效画法留在「换种画法」。',
              inquiryMode ? '按探究模式提出预测问题。' : '图形选择题验图后必须调用 answer_uploaded_options，逐个说明应选或不选的具体依据。这个工具直接显示最终回答。不要在正文重复或附加绘图代码。',
            ].join('\n')
          : ''
        const systemPrompt = [
          basePrompt,
          realLabMeta
            ? buildRealLabSystemAddendum(realLabMeta.symptom, realLabMeta.symptomNote, inquiryMode)
            : '',
          inquiryMode ? buildInquirySystemAddendum(graph) : '',
          uploadedLayoutAddendum,
        ]
          .filter(Boolean)
          .join('\n')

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
        for (let round = 0; round <= MAX_TOOL_ROUNDS; round += 1) {
          const roundStart = reply.blocks.length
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
          const clientTools = allowClientTools ? getCircuitClientTools(toolOptions) : []
          const readingMessages = upload && (upload.awaitingRead || upload.awaitingDrawing) ? photoMessages : undefined
          let contextMessages = readingMessages
          if (!contextMessages) {
            requestWithFiles = request
            answerMessages ??= messagesForAnswer(photoMessages && request.history.length > 0
              ? await prepareFiles(sessionId, requestWithFiles, controller.signal)
              : prepared)
            contextMessages = answerMessages
          }
          const requestTools = readingMessages ? clientTools : [...serverTools(initial.search ?? false), ...clientTools]
          requestCount++
          firstRequestMs ??= Math.round(performance.now() - startedAt)
          const events = streamMessage(
            useSettings.getState().apiKey ?? '',
            {
              model: initial.model ?? MODEL,
              system: readingMessages ? photoReadingPrompt : systemPrompt,
              messages: [...contextMessages, ...loopMessages],
              thinking: { type: initial.thinking ? 'enabled' : 'disabled' },
              ...(readingMessages && initial.thinking ? { output_config: { effort: 'low' as const } } : {}),
              safety_check: SAFETY_CHECK,
              tools: requestTools,
              ...(!readingMessages && titleRequests.has(controller) ? { title: { enabled: true } } : {}),
            },
            controller.signal
          )
          const blockIndexes = new Map<number, number>()
          const roundBlocks = new Map<number, RoundBlock>()
          for await (const event of prepared.question.files.length ? uploadedToolStream(events, clientTools) : events) {
            if (event.type === 'message_start') firstResponseMs ??= Math.round(performance.now() - startedAt)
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
                reply = { ...reply, blocks: reply.blocks.slice(0, roundStart), stopReason: undefined }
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
            if (upload && !requestTools?.some(tool => tool.name === call.name)) {
              parseError = '请使用本轮提供的工具，先核对读图或验图结果，再进行下一步。'
            }
            if (parseError) {
              toolResults.push({
                type: 'tool_result',
                tool_use_id: call.id,
                content: JSON.stringify({ error: parseError }),
                is_error: true,
              })
              continue
            }
            const outcome = executeCircuitTool(call.name, parsedInput, workingWorkspace, toolOptions)
            if (outcome.finalText !== undefined) {
              optionAnswer = outcome.finalText
              reply = { ...reply, stopReason: 'end_turn', blocks: [...reply.blocks.slice(0, roundStart), { type: 'text', text: optionAnswer }] }
              break
            }
            if (!outcome.isError && !outcome.readOnly) {
              workingWorkspace = outcome.workspace
              usedCircuitTool = true
              explanationOnly = Boolean(outcome.isExplanationOnly)
              if (upload && !upload.awaitingRead && !upload.awaitingDrawing) {
                const current = drawingFor(sessionId)?.workspace
                if (current !== (publishedWorkspace ?? base)) {
                  const sameGraphs = current && publishedWorkspace &&
                    current.graphs.length === publishedWorkspace.graphs.length &&
                    publishedWorkspace.graphs.every((graph, index) => graph === current.graphs[index])
                  if (!sameGraphs) {
                    throw new Error('生成期间画布已有新修改，请按当前接线重新提问。')
                  }
                  workingWorkspace = { ...workingWorkspace, active: current.active, version: current.version + 1 }
                }
                if (newPhoto && !publishedWorkspace) {
                  reply = { ...reply, photoTiming: {
                    firstRequestMs, firstResponseMs,
                    drawingMs: Math.round(performance.now() - startedAt), requestsToDrawing: requestCount,
                  } }
                }
                publishedWorkspace = workingWorkspace
                updateReply(sessionId, { ...reply, workspace: publishedWorkspace })
                persist(sessionId)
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
          if (upload && toolResults.every(result => result.is_error)) {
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
          loopMessages.push(
            { role: 'assistant', content: roundAssistantContent },
            { role: 'user', content: toolResults }
          )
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
        if (error instanceof ApiError && error.kind === 'interrupted' && reply.stopReason && reply.stopReason !== 'tool_use') {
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
    titleRequests.delete(controller)
    streamFlushes.delete(sessionId)
    if (reply.photoTiming && request.prefix === undefined) {
      reply = { ...reply, photoTiming: { ...reply.photoTiming, totalMs: Math.round(performance.now() - startedAt) } }
    }
    flush()
    set((state) => ({
      streaming: Object.fromEntries(
        Object.entries(state.streaming).filter(([id]) => id !== sessionId)
      ),
    }))
    persist(sessionId)
  }
}
