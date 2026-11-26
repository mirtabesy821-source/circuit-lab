import { useId, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { saveCanvasEdit } from '../../services/chat/store.js'
import { getDraft, setDraftText } from '../../services/chat/drafts.js'
import { showToast } from '../../components/base/toastState.js'
import { CircuitSymbol } from './CircuitSymbols.js'
import { VIEW_WIDTH, VIEW_GAP, type Point } from './board.js'
import { PartInspector } from './PartInspector.js'
import { hasCustomParams, partSummaryTag } from './partParams.js'
import {
  applyEdits,
  editGraph,
  emptyWorkspace,
  editablePosition,
  partInsets,
  markChanges,
  terminals,
  pairKey,
  type CircuitGraph,
  type Edit,
  type Piece,
  type Workspace,
} from './editorGraph.js'
import { inspectCircuit } from './inspectCircuit.js'
import { routeCircuit } from './wireRoute.js'
import { captionText } from './partCaption.js'
import { positionFaultNote } from './faultNoteLayout.js'
import { layoutTextbookCircuit } from './textbookLayout.js'
import { addToCanvas, paletteType, readDropped } from './PartPalette.js'
import styles from './CircuitCanvas.module.css'
import ui from './Editor.module.css'

const viewNames = { physical: '实物图', schematic: '电路图', compare: '双图对照' } as const
const viewModes = ['physical', 'schematic', 'compare'] as const
type ViewMode = (typeof viewModes)[number]
type Drawing = Exclude<ViewMode, 'compare'>
type Presentation = { view?: ViewMode; zoom: number; markerView: Drawing }
type CircuitProps = {
  sessionId: string | null
  workspace: Workspace
  initialDrawing: boolean
  index: number
  onAsk: () => void
}
type Selection = { type: 'part'; id: string } | { type: 'wire'; from: string; to: string }
function coords(svg: SVGSVGElement, x: number, y: number): Point {
  const matrix = svg.getScreenCTM()
  if (!matrix) {
    throw new Error('无法读取画布坐标')
  }
  return new DOMPoint(x, y).matrixTransform(matrix.inverse())
}
function currentLabelPoint(arrow: Point & { angle: number }, width: number, height: number) {
  const vertical = Math.abs(arrow.angle) === 90
  const dx = vertical ? (arrow.x > width - 26 ? -14 : 14) : 0
  const dy = vertical ? 5 : arrow.y < 23 ? 18 : -8
  return {
    x: Math.max(12, Math.min(width - 12, arrow.x + dx)),
    y: Math.max(16, Math.min(height - 4, arrow.y + dy)),
  }
}
function partState(p: Piece, result: ReturnType<typeof inspectCircuit>) {
  const active = result.live.has(p.id)
  const os = result.metrics.get(p.id)?.operatingState
  if (p.kind === 'switch') {
    return p.closed ? '闭合' : '断开'
  }
  if (p.kind === 'changeover') {
    return p.closed ? '接 b' : '接 c'
  }
  if (result.schematic.has(p.id)) {
    return '仅接线'
  }
  switch (p.kind) {
    case 'ammeter':
    case 'voltmeter':
    case 'galvanometer':
      return result.metrics.get(p.id)?.meterDisplay ?? result.meters.get(p.id) ?? '待测'
    case 'fuse':
      return os === 'blown' ? '过流熔断' : p.closed ? '完好' : '已熔断'
    case 'capacitor':
      return '直流稳态隔断'
    case 'motor':
      return os === 'burned' ? '已烧毁' : os === 'undervoltage' ? '电压不足' : active ? '转动' : '停转'
    case 'led':
      return os === 'burned' ? '已烧毁' : os === 'undervoltage' ? '不亮(欠压)' : active ? '发光' : '熄灭'
    case 'buzzer':
      return os === 'burned' ? '已烧毁' : os === 'undervoltage' ? '电压不足' : active ? '鸣响' : '静音'
    case 'lamp':
      return !p.closed
        ? '已取下'
        : os === 'burned'
          ? '已烧毁'
          : os === 'undervoltage'
            ? '不亮(欠压)'
            : os === 'dim'
              ? '微亮'
              : os === 'bright'
                ? '过亮'
                : active
                  ? '亮'
                  : '灭'
    case 'ac':
    case 'cell':
    case 'earth':
    case 'junction':
      return ''
    default:
      return os === 'burned' ? '过压损坏' : os === 'undervoltage' ? '电压不足' : active ? '通电' : '未通电'
  }
}
function Circuit({
  sessionId,
  workspace,
  index,
  presentation,
  updatePresentation,
  onAsk,
  initialDrawing,
}: CircuitProps & {
  presentation: Presentation
  updatePresentation: (changes: Partial<Presentation>) => void
}) {
  const graph = workspace.graphs[index]
  const disconnectedPins = useMemo(
    () => new Set(graph.changes?.removedWires.flat()),
    [graph.changes]
  )
  const removedItems = graph.changes && [
    ...graph.changes.removedParts,
    ...graph.changes.removedWires.map((wire) => wire.join(' ↔ ')),
  ]
  const inspection = useMemo(() => inspectCircuit(graph), [graph])
  const schematicStudy = inspection.schematic.size > 0
  const { zoom, markerView } = presentation
  const view = presentation.view ?? (schematicStudy ? 'schematic' : 'physical')
  const [frame, setFrame] = useState({ width: VIEW_WIDTH, height: 320 })
  const stacked = view === 'compare' && frame.width < 680
  const initial = useRef(graph)
  const [selected, select] = useState<Selection>()
  const [startPin, setStartPin] = useState<string>()
  const [preview, setPreview] = useState<{ id: string; point: Point }>()
  const [undo, setUndo] = useState<CircuitGraph[]>([])
  const [feedback, setFeedback] = useState('')
  const [drop, setDrop] = useState(false)
  const [hiddenFault, setHiddenFault] = useState<string>()
  const [inspectorOpen, setInspectorOpen] = useState(false)
  const noteId = useId()
  const activeMarker = useRef<SVGGElement>(null)
  const sceneRef = useRef<SVGSVGElement>(null)
  const noteRef = useRef<HTMLElement>(null)
  const leaderRef = useRef<SVGLineElement>(null)
  const viewportRef = useRef<HTMLDivElement>(null)
  const pendingCenter = useRef<{ point: Point; drawing: Drawing }>()
  const drag = useRef<{
    id: string
    origin: Piece
    start: Point
    pointer: number
    moved: boolean
  }>()
  const ignoreClick = useRef(false)
  const { live, directions, shortDirections, bypassWires, blockedDirections, blockedPins } =
    inspection
  const findings = useMemo(
    () =>
      graph.checked
        ? inspection.findings
        : inspection.findings.filter(
            (f) => !f.id.startsWith('open:') && !f.id.startsWith('selector:')
          ),
    [inspection, graph.checked]
  )
  const parts = preview
    ? graph.parts.map((p) => (p.id === preview.id ? { ...p, ...preview.point } : p))
    : graph.parts
  // Keep the coordinate system still while a part is under the pointer.
  const sideBySide = view === 'compare' && !stacked
  const scale = Math.min(1.4, frame.width / (sideBySide ? 2 * VIEW_WIDTH + VIEW_GAP : VIEW_WIDTH))
  const sheetWidth = Math.max(
    sideBySide ? (frame.width / scale - VIEW_GAP) / 2 : frame.width / scale,
    ...graph.parts.map((p) => p.x + partInsets(p.kind, p.rotation).right)
  )
  const height = Math.max(
    215,
    stacked ? (frame.height / scale - VIEW_GAP) / 2 : frame.height / scale,
    ...graph.parts.map((p) => p.y + partInsets(p.kind, p.rotation).bottom)
  )
  const width = sideBySide ? 2 * sheetWidth + VIEW_GAP : sheetWidth
  const sceneHeight = stacked ? 2 * height + VIEW_GAP : height
  const surfaceWidth = Math.floor(width * scale * zoom + 1e-4)
  const surfaceHeight = Math.floor(sceneHeight * scale * zoom + 1e-4)
  const fitsWidth = zoom === 1 && surfaceWidth <= frame.width
  const fitsHeight = zoom === 1 && surfaceHeight <= frame.height
  const drawings = useMemo<{ name: Drawing; x: number; y: number }[]>(() => {
    if (view !== 'compare') {
      return [{ name: view, x: 0, y: 0 }]
    }
    return [
      { name: 'physical', x: 0, y: 0 },
      {
        name: 'schematic',
        x: stacked ? 0 : sheetWidth + VIEW_GAP,
        y: stacked ? height + VIEW_GAP : 0,
      },
    ]
  }, [view, stacked, height, sheetWidth])
  const noteDrawing = view === 'compare' ? markerView : view
  const dragging = Boolean(preview)
  const { pins, routes, crowded, labels, measurement } = useMemo(
    () => routeCircuit(parts, graph.wires, height, sheetWidth, dragging ? { fast: true } : undefined),
    [parts, graph.wires, height, sheetWidth, dragging]
  )
  const focus = findings.find((f) => f.id === graph.focus) ?? findings[0]
  const noteOpen = graph.checked && focus && hiddenFault !== focus.id
  const explanation = graph.explanation?.fault === focus?.id ? graph.explanation : undefined
  useLayoutEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) {
      return
    }
    const measure = (rect?: DOMRectReadOnly) => {
      const box = rect ?? viewport.getBoundingClientRect()
      const width = Math.min(viewport.clientWidth, Math.floor(box.width))
      const height = Math.min(viewport.clientHeight, Math.floor(box.height))
      if (width > 0 && height > 0) {
        setFrame((previous) =>
          previous.width === width && previous.height === height ? previous : { width, height }
        )
      }
    }
    measure()
    const observer = new ResizeObserver(([entry]) => measure(entry?.contentRect))
    observer.observe(viewport)
    return () => observer.disconnect()
  }, [])
  function drawingAt(point: Point) {
    const second = drawings[1]
    return second &&
      (stacked ? point.y >= second.y - VIEW_GAP / 2 : point.x >= second.x - VIEW_GAP / 2)
      ? second
      : drawings[0]
  }
  function rememberCenter(next: ViewMode) {
    const svg = sceneRef.current,
      viewport = viewportRef.current
    if (!svg || !viewport) {
      return
    }
    const frame = viewport.getBoundingClientRect()
    const center = coords(
      svg,
      frame.left + viewport.clientWidth / 2,
      frame.top + viewport.clientHeight / 2
    )
    const source = drawingAt(center)
    const anchor =
      (startPin && pins.get(startPin)) ||
      (selected?.type === 'part' && graph.parts.find((p) => p.id === selected.id))
    pendingCenter.current = {
      drawing: next === 'compare' ? source.name : next,
      point: anchor || { x: center.x - source.x, y: center.y - source.y },
    }
  }
  useLayoutEffect(() => {
    const target = pendingCenter.current,
      viewport = viewportRef.current,
      matrix = sceneRef.current?.getScreenCTM()
    if (!target || !viewport || !matrix) {
      return
    }
    pendingCenter.current = undefined
    const drawing = drawings.find((d) => d.name === target.drawing) ?? drawings[0]
    const point = new DOMPoint(
      target.point.x + drawing.x,
      target.point.y + drawing.y
    ).matrixTransform(matrix)
    const frame = viewport.getBoundingClientRect()
    viewport.scrollBy(
      point.x - frame.left - viewport.clientWidth / 2,
      point.y - frame.top - viewport.clientHeight / 2
    )
  }, [drawings, zoom])
  function changeZoom(amount: number) {
    rememberCenter(view)
    updatePresentation({ zoom: zoom + amount })
  }
  useLayoutEffect(() => {
    const scene = sceneRef.current,
      card = noteRef.current,
      marker = activeMarker.current
    const leader = leaderRef.current,
      viewport = viewportRef.current,
      surface = scene?.parentElement
    if (!noteOpen || !scene || !card || !marker || !leader || !viewport || !surface) {
      return
    }
    const layout = () =>
      positionFaultNote(scene, card, marker, leader, routes, drawings, viewport, surface, !preview)
    layout()
    let frame = 0
    const schedule = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(layout)
    }
    const observer = new ResizeObserver(schedule)
    observer.observe(scene)
    observer.observe(card)
    observer.observe(viewport, { box: 'border-box' })
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
      surface.style.removeProperty('padding-top')
      surface.style.removeProperty('padding-bottom')
    }
  }, [noteOpen, focus, explanation, routes, drawings, noteDrawing, zoom, preview])
  function commit(next: CircuitGraph, record = true) {
    saveCanvasEdit(
      sessionId,
      editGraph(workspace, index, next),
      initialDrawing ? undefined : workspace
    )
    if (record) {
      setUndo((stack) => [...stack.slice(-24), graph])
    }
    setFeedback('')
  }
  function change(edits: Edit[], record = true) {
    try {
      commit(applyEdits(graph, edits), record)
    } catch (e) {
      setFeedback(e instanceof Error ? e.message : String(e))
    }
  }
  function connect(pin: string) {
    if (!startPin) {
      setStartPin(pin)
      setFeedback('')
      return
    }
    if (startPin !== pin) {
      change([{ op: 'connect', from: startPin, to: pin }])
    }
    setStartPin(undefined)
  }
  function remove() {
    if (!selected) {
      return
    }
    if (selected.type === 'part') {
      change([{ op: 'remove', id: selected.id }])
    } else {
      change([{ op: 'disconnect', from: selected.from, to: selected.to }])
    }
    select(undefined)
    setStartPin(undefined)
  }
  function start(e: PointerEvent<SVGGElement>, p: Piece) {
    if (e.button !== 0 || !e.isPrimary) {
      return
    }
    const svg = e.currentTarget.ownerSVGElement
    if (!svg) {
      return
    }
    ignoreClick.current = false
    drag.current = {
      id: p.id,
      origin: p,
      start: coords(svg, e.clientX, e.clientY),
      pointer: e.pointerId,
      moved: false,
    }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  function move(e: PointerEvent<SVGGElement>, end: boolean) {
    const gesture = drag.current,
      svg = e.currentTarget.ownerSVGElement
    if (!gesture || gesture.pointer !== e.pointerId || !svg) {
      return
    }
    const now = coords(svg, e.clientX, e.clientY)
    const dx = now.x - gesture.start.x,
      dy = now.y - gesture.start.y
    gesture.moved ||= Math.hypot(dx, dy) > 4
    const point = editablePosition(
      { x: gesture.origin.x + dx, y: gesture.origin.y + dy },
      gesture.origin.kind,
      gesture.origin.rotation,
      sheetWidth,
      height
    )
    if (end) {
      drag.current = undefined
      setPreview(undefined)
      ignoreClick.current = gesture.moved
      if (gesture.moved) {
        select({ type: 'part', id: gesture.id })
        change([{ op: 'move', id: gesture.id, ...point }])
      }
    } else if (gesture.moved) {
      setPreview({ id: gesture.id, point })
    }
  }
  function activate(p: Piece) {
    select({ type: 'part', id: p.id })
    if (['switch', 'lamp', 'changeover', 'fuse'].includes(p.kind)) {
      change([{ op: 'set', id: p.id, closed: !p.closed }])
    } else if (p.kind !== 'junction') {
      setInspectorOpen(true)
    }
  }
  const degree = new Map<string, number>()
  for (const pin of graph.wires.flat()) {
    degree.set(pin, (degree.get(pin) ?? 0) + 1)
  }
  const configurableParts = graph.parts.filter((p) => p.kind !== 'junction')
  const selectedPart =
    selected?.type === 'part' ? graph.parts.find((p) => p.id === selected.id) : undefined
  const stamp = (id: string, drawing: Drawing) => {
    updatePresentation({ markerView: drawing })
    setHiddenFault(undefined)
    commit({ ...graph, checked: true, focus: id }, false)
    setStartPin(undefined)
  }
  return (
    <section
      className={styles.circuit}
      aria-label={graph.title}
      data-empty={initialDrawing}
      data-editing={workspace.active === index}
      onKeyDown={(e) => {
        if (
          e.target instanceof HTMLInputElement ||
          e.target instanceof HTMLSelectElement ||
          e.target instanceof HTMLTextAreaElement
        ) {
          return
        }
        if (e.key === 'Escape') {
          setStartPin(undefined)
          select(undefined)
        }
        if ((e.key === 'Delete' || e.key === 'Backspace') && selected) {
          e.preventDefault()
          remove()
        }
      }}
    >
      <header className={styles.heading}>
        <h3>{graph.title}</h3>
        <div className={ui.toolbar}>
          {workspace.graphs.length > 1 && (
            <button aria-pressed={workspace.active === index} onClick={() => commit(graph, false)}>
              {workspace.active === index ? '当前编辑' : '编辑此图'}
            </button>
          )}
          <button
            disabled={!configurableParts.length}
            aria-pressed={inspectorOpen && Boolean(selectedPart && selectedPart.kind !== 'junction')}
            onClick={() => {
              if (inspectorOpen && selectedPart && selectedPart.kind !== 'junction') {
                setInspectorOpen(false)
                return
              }
              if (!selectedPart || selectedPart.kind === 'junction') {
                const first = configurableParts[0]
                if (first) {
                  select({ type: 'part', id: first.id })
                }
              }
              setInspectorOpen(true)
            }}
          >
            参数设置
          </button>
          <button disabled={!selected} onClick={remove}>
            删除所选
          </button>
          <button
            disabled={!graph.parts.length}
            onClick={() => {
              const current = graph.changes ? { ...graph, changes: undefined } : graph
              const arranged = layoutTextbookCircuit(current)
              if (arranged === current) {
                const issue = inspection.findings.find((f) => f.id.startsWith('switch-short:') || f.id.startsWith('short:'))
                if (issue) {
                  setHiddenFault(undefined)
                  commit({ ...graph, checked: true, focus: issue.id }, false)
                  setFeedback('请先核对标出的接线，再整理布局。')
                } else {
                  setFeedback('已保留当前布局。自动整理适用于接线完整的单回路和共用两侧节点的并联电路。')
                }
                return
              }
              commit(arranged)
              select(undefined)
              setStartPin(undefined)
              setFeedback('已整理元件与导线的位置。可点“撤销”恢复原布局。')
            }}
          >
            整理布局
          </button>
          <button
            disabled={!undo.length}
            onClick={() => {
              const old = undo.at(-1)
              if (old) {
                commit(old, false)
                setUndo(undo.slice(0, -1))
                select(undefined)
                setStartPin(undefined)
              }
            }}
          >
            撤销
          </button>
          <button
            disabled={!graph.parts.length}
            onClick={() => {
              commit(
                markChanges(graph, {
                  ...graph,
                  parts: graph.parts.map((p) => {
                    const orig = initial.current.parts.find((o) => o.id === p.id)
                    const next: Piece = {
                      ...p,
                      name: orig?.name ?? p.name,
                      x: orig?.x ?? p.x,
                      y: orig?.y ?? p.y,
                      rotation: orig ? orig.rotation : p.rotation,
                      flipped: orig ? orig.flipped : p.flipped,
                      closed: orig?.closed ?? p.kind !== 'switch',
                      setting: orig?.setting,
                    }
                    if (orig?.params) {
                      next.params = orig.params
                    } else {
                      delete next.params
                    }
                    return next
                  }),
                  checked: false,
                  focus: undefined,
                  explanation: undefined,
                })
              )
              select(undefined)
              setStartPin(undefined)
            }}
          >
            复位
          </button>
          <button
            disabled={!graph.parts.length}
            onClick={() => {
              setHiddenFault(undefined)
              commit({ ...graph, checked: true }, false)
              if (!inspection.findings.length) {
                setFeedback(
                  schematicStudy
                    ? '已核对接线端。此图用于分析接法，数值和动态过程需按题设判断。'
                    : live.size
                      ? '当前接线可形成工作通路。'
                      : '接线检查完成，当前没有工作电流。'
                )
              }
            }}
          >
            检查接线
          </button>
        </div>
      </header>
      <div className={styles.viewBar}>
        <div className={styles.viewSwitch} role="group" aria-label="画布视图">
          {viewModes.map((mode) => (
            <button
              key={mode}
              type="button"
              aria-pressed={view === mode}
              onClick={() => {
                if (mode === view) {
                  return
                }
                rememberCenter(mode)
                updatePresentation({
                  view: mode,
                  markerView: mode === 'compare' ? markerView : mode,
                })
              }}
            >
              {viewNames[mode]}
            </button>
          ))}
        </div>
        <div className={styles.zoom} role="group" aria-label={`画布缩放，当前 ${zoom * 100}%`}>
          <button
            type="button"
            aria-label="缩小画布"
            disabled={zoom <= 1}
            onClick={() => changeZoom(-0.5)}
          >
            −
          </button>
          <button
            type="button"
            onClick={() => {
              updatePresentation({ zoom: 1 })
              viewportRef.current?.scrollTo(0, 0)
            }}
          >
            适合窗口
          </button>
          <button
            type="button"
            aria-label="放大画布"
            disabled={zoom >= 3}
            onClick={() => changeZoom(0.5)}
          >
            +
          </button>
        </div>
      </div>
      <div className={styles.viewport} ref={viewportRef}>
        <div
          className={ui.surface}
          data-drop={drop}
          style={{ width: fitsWidth ? '100%' : surfaceWidth }}
        >
          {noteOpen && (
            <svg className={ui.noteLeader} aria-hidden="true">
              <line ref={leaderRef} />
            </svg>
          )}
          <svg
            ref={sceneRef}
            className={styles.scene}
            viewBox={`0 0 ${width} ${sceneHeight}`}
            style={{ height: fitsHeight ? Math.max(1, frame.height - 1) : surfaceHeight }}
            role="group"
            aria-label={viewNames[view] + '画布'}
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes(paletteType)) {
                e.preventDefault()
                setDrop(true)
              }
            }}
            onDragLeave={() => setDrop(false)}
            onDrop={(e) => {
              setDrop(false)
              const kind = readDropped(e.dataTransfer)
              if (!kind) {
                return
              }
              e.preventDefault()
              e.stopPropagation()
              const pt = coords(e.currentTarget, e.clientX, e.clientY)
              const origin = drawingAt(pt)
              try {
                addToCanvas(
                  sessionId,
                  initialDrawing ? undefined : workspace,
                  kind,
                  editablePosition(
                    { x: pt.x - origin.x, y: pt.y - origin.y },
                    kind,
                    undefined,
                    sheetWidth,
                    height
                  ),
                  index
                )
              } catch (err) {
                showToast(String(err))
              }
            }}
          >
            {drawings.map(({ name: drawing, x, y }) => (
              <g
                key={drawing}
                role="group"
                aria-label={viewNames[drawing]}
                data-measurement={drawing === 'schematic' && measurement}
                transform={`translate(${x} ${y})`}
              >
                {view === 'compare' && (
                  <text className={styles.viewTitle} x="30" y="23">
                    {viewNames[drawing]}
                  </text>
                )}
                {drawing === 'schematic' &&
                  parts.some((p) => p.kind === 'ac') &&
                  parts
                    .filter((p) => p.id === 'Jleft0' || p.id === 'Jright0')
                    .map((p) => (
                      <text key={p.id} className={styles.polarity} x={p.x} y={p.y - 11}>
                        {p.id === 'Jleft0' ? '火线 L' : '零线 N'}
                      </text>
                    ))}
                {graph.wires.map(([a, b], i) => {
                  const key = pairKey(a, b)
                  const route = routes[i],
                    physical = drawing === 'physical'
                  const path = physical ? route.lead.d : route.full
                  const arrow = physical ? route.lead.arrow : route.arrow
                  const liveDir = directions.get(key)
                  const shortDir = shortDirections.get(key)
                  const blockedDir = blockedDirections.get(key)
                  const direction = liveDir ?? shortDir ?? blockedDir
                  const flowKind =
                    shortDir || (liveDir && bypassWires.has(key))
                      ? 'short'
                      : liveDir
                        ? 'live'
                        : blockedDir
                          ? 'blocked'
                          : undefined
                  const currentLabel = graph.currentLabels?.[key]
                  const currentMark = !physical && arrow && currentLabel
                    ? currentLabelPoint(arrow, sheetWidth, height)
                    : undefined
                  const chosen =
                    selected?.type === 'wire' && pairKey(selected.from, selected.to) === key
                  const flowText =
                    flowKind === 'short'
                      ? '，短路电流从 '
                      : flowKind === 'blocked'
                        ? '，探路电流到达断点方向从 '
                        : '，电流从 '
                  return (
                    <g
                      key={key}
                      tabIndex={0}
                      role="button"
                      aria-label={
                        '导线 ' +
                        a +
                        ' 到 ' +
                        b +
                        (currentLabel ? '，标记电流 ' + currentLabel : '') +
                        (direction
                          ? flowText + (direction === 1 ? a + ' 流向 ' + b : b + ' 流向 ' + a)
                          : '')
                      }
                      aria-pressed={chosen}
                      className={ui.wire}
                      data-live={live.has(key)}
                      data-flow={flowKind}
                      data-changed={graph.changes?.wires.includes(key)}
                      data-chosen={chosen}
                      onClick={() => {
                        select({ type: 'wire', from: a, to: b })
                        setStartPin(undefined)
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          select({ type: 'wire', from: a, to: b })
                        }
                      }}
                    >
                      <path d={path} stroke="transparent" strokeWidth="13" />
                      {physical && <path d={path} className={ui.insulation} />}
                      <path d={physical ? path : route.visible} className={ui.line} />
                      {flowKind && direction && (
                        <path
                          d={physical ? path : route.visible}
                          className={ui.flowStream}
                          data-reverse={direction < 0 || undefined}
                          style={(() => {
                            const wireAmps =
                              flowKind === 'live' ? inspection.wireCurrents.get(key) : undefined
                            if (wireAmps === undefined || wireAmps <= 0) {
                              return undefined
                            }
                            const secs = Math.max(0.38, Math.min(1.65, 0.85 * (0.3 / wireAmps)))
                            return { animationDuration: secs.toFixed(2) + 's' }
                          })()}
                        />
                      )}
                      {arrow && direction && (
                        <path
                          className={ui.flowArrow}
                          d="M-4 -3.5 L3 0 L-4 3.5"
                          transform={`translate(${arrow.x} ${arrow.y}) rotate(${arrow.angle + (direction < 0 ? 180 : 0)})`}
                        />
                      )}
                      {currentMark && currentLabel && (
                        <text
                          className={styles.currentLabel}
                          data-note-obstacle=""
                          x={currentMark.x}
                          y={currentMark.y}
                        >
                          {currentLabel.replace(/\d/g, (n) => '₀₁₂₃₄₅₆₇₈₉'[Number(n)])}
                        </text>
                      )}
                    </g>
                  )
                })}
                {parts.map((p) => {
                  const junction = p.kind === 'junction',
                    active = live.has(p.id),
                    state = partState(p, inspection),
                    partMetric = !inspection.schematic.has(p.id)
                      ? inspection.metrics.get(p.id)
                      : undefined,
                    visualActive =
                      active &&
                      partMetric?.operatingState !== 'undervoltage' &&
                      partMetric?.operatingState !== 'burned' &&
                      partMetric?.operatingState !== 'blown'
                  const chosen = selected?.type === 'part' && selected.id === p.id
                  const name = [p.name.includes(p.id) ? p.name : p.name + ' ' + p.id, state]
                    .filter(Boolean)
                    .join(' · ')
                  const caption = labels.get(p.id)?.[drawing]
                  const label = caption && captionText(caption, state)
                  const partPins = terminals(p)
                  const labelAbove = p.kind === 'voltmeter' && !p.rotation
                  const hitTop = labelAbove && caption ? -48 : p.kind === 'resistor' ? -16 : -30
                  const hitBottom = labelAbove || !caption ? 24 : 44
                  const connectedPins = partPins.map((pin) => degree.has(pin))
                  const limitedRheostat =
                    drawing === 'schematic' &&
                    p.kind === 'rheostat' &&
                    connectedPins[0] !== connectedPins[1] &&
                    connectedPins[2] !== connectedPins[3]
                  const isMeter = ['voltmeter', 'ammeter', 'galvanometer'].includes(p.kind)
                  const physical = drawing === 'physical'
                  const badgeText =
                    p.kind === 'junction'
                      ? undefined
                      : physical && isMeter && partMetric?.meterDisplay
                        ? undefined
                        : !physical && partMetric?.meterDisplay
                          ? partMetric.meterDisplay
                          : p.kind !== 'resistanceBox' && (hasCustomParams(p) || inspectorOpen)
                            ? partSummaryTag(p)
                            : undefined
                  const badgeOffset = (() => {
                    if (p.rotation === 270) {
                      return { x: p.x < 100 ? 30 : -30, y: -22 }
                    }
                    if (p.kind === 'rheostat') {
                      return { x: 0, y: -28 }
                    }
                    if (p.kind === 'voltmeter') {
                      return { x: 0, y: 27 }
                    }
                    if (physical) {
                      if (p.kind === 'cell' || p.kind === 'lamp') {
                        return { x: 0, y: 23 }
                      }
                      if (p.kind === 'resistor' || p.kind === 'fuse') {
                        return { x: 0, y: -15 }
                      }
                      if (p.kind === 'ac') {
                        return { x: 0, y: -20 }
                      }
                      return { x: 0, y: 55 }
                    }
                    return { x: 0, y: -19 }
                  })()
                  return (
                    <g
                      key={p.id}
                      transform={`translate(${p.x} ${p.y})`}
                      className={ui.component}
                      data-chosen={chosen}
                      data-joining={Boolean(startPin)}
                    >
                      {graph.changes?.parts.includes(p.id) && (
                        <rect
                          className={ui.changeRing}
                          x={junction ? -7 : -34}
                          y={junction ? -7 : Math.min(-26, hitTop)}
                          width={junction ? 14 : 68}
                          height={junction ? 14 : hitBottom - Math.min(-26, hitTop)}
                          rx={junction ? 7 : 8}
                        >
                          <title>本次修改 · {p.id}</title>
                        </rect>
                      )}
                      {!junction && p.kind !== 'junction' && (
                        <g
                          role="button"
                          tabIndex={0}
                          aria-label={name}
                          aria-pressed={
                            p.kind === 'switch' || p.kind === 'lamp' || p.kind === 'changeover'
                              ? p.closed
                              : chosen
                          }
                          className={styles.part}
                          data-part={p.id}
                          data-active={visualActive}
                          data-chosen={chosen}
                          onPointerDown={(e) => start(e, p)}
                          onPointerMove={(e) => move(e, false)}
                          onPointerUp={(e) => move(e, true)}
                          onPointerCancel={() => {
                            drag.current = undefined
                            setPreview(undefined)
                          }}
                          onClick={() => {
                            if (!ignoreClick.current) {
                              activate(p)
                            }
                            ignoreClick.current = false
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault()
                              activate(p)
                            } else if (e.key.startsWith('Arrow')) {
                              e.preventDefault()
                              change([
                                {
                                  op: 'move',
                                  id: p.id,
                                  ...editablePosition(
                                    {
                                      x:
                                        p.x +
                                        (e.key === 'ArrowLeft'
                                          ? -5
                                          : e.key === 'ArrowRight'
                                            ? 5
                                            : 0),
                                      y:
                                        p.y +
                                        (e.key === 'ArrowUp' ? -5 : e.key === 'ArrowDown' ? 5 : 0),
                                    },
                                    p.kind,
                                    p.rotation,
                                    sheetWidth,
                                    height
                                  ),
                                },
                              ])
                            }
                          }}
                        >
                          <title>
                            {p.id} · {name}
                          </title>
                          <rect
                            className={styles.hitbox}
                            x="-33"
                            y={hitTop}
                            width="66"
                            height={hitBottom - hitTop}
                            rx="5"
                          />
                          <g
                            transform={`rotate(${p.rotation ?? 0}) scale(${p.flipped ? -1 : 1} 1)`}
                            data-mirrored={p.flipped || undefined}
                            data-rotated={p.rotation || undefined}
                          >
                            <CircuitSymbol
                              part={{ ...p, kind: p.kind, index: 0 }}
                              physical={drawing === 'physical'}
                              closed={p.closed}
                              active={visualActive}
                              brightness={partMetric?.brightness}
                              overloaded={partMetric?.overloaded}
                              operatingState={partMetric?.operatingState}
                              meterState={inspection.meters.get(p.id)}
                              meterFraction={partMetric?.meterFraction}
                              connectedPins={connectedPins}
                            />
                          </g>
                          {badgeText && (
                            <text
                              className={ui.valueBadge}
                              data-overloaded={partMetric?.overloaded || undefined}
                              x={badgeOffset.x}
                              y={badgeOffset.y}
                            >
                              {badgeText}
                            </text>
                          )}
                          {caption && label && (
                            <text
                              className={styles.partLabel}
                              x={caption.x - p.x}
                              y={caption.y - p.y}
                              style={{fontSize: caption.fontSize}}
                              textLength={label.width}
                              lengthAdjust="spacingAndGlyphs"
                              data-textbook={caption.textbook}
                            >
                              {label.text}
                            </text>
                          )}
                        </g>
                      )}
                      {partPins.map((pin, i) => {
                        const point = pins.get(pin)
                        if (!point) {
                          throw new Error('缺少接线端 ' + pin)
                        }
                        const x = point.x - p.x,
                          y = point.y - p.y
                        return (
                          <g
                            key={pin}
                            transform={`translate(0 ${y})`}
                            role="button"
                            tabIndex={0}
                            aria-label={'接线端 ' + pin}
                            aria-pressed={startPin === pin}
                            className={ui.pin}
                            data-joining={Boolean(startPin)}
                            data-joined={connectedPins[i]}
                            data-spare={limitedRheostat && !connectedPins[i]}
                            data-junction={junction}
                            data-dot={(degree.get(pin) ?? 0) >= (junction ? 3 : 2)}
                            onClick={() => connect(pin)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault()
                                connect(pin)
                              }
                            }}
                          >
                            <title>{pin} · 点选接线</title>
                            <circle
                              className={styles.pinTarget}
                              cx={x}
                              r={junction ? 9 : 8}
                              fill="transparent"
                            />
                            <circle className={ui.socket} cx={x} r={junction ? 3.4 : 3.6} />
                            {disconnectedPins.has(pin) && (
                              <circle className={ui.changeRing} cx={x} r="6" />
                            )}
                            {!junction && (
                              <text className={ui.pinLabel} x={x} y="-9">
                                {pin.slice(-1)}
                              </text>
                            )}
                          </g>
                        )
                      })}
                      {junction && (
                        <g
                          className={ui.junctionHandle}
                          role="button"
                          tabIndex={0}
                          aria-label={'移动或选中接线点 ' + p.id}
                          onPointerDown={(e) => start(e, p)}
                          onPointerMove={(e) => move(e, false)}
                          onPointerUp={(e) => move(e, true)}
                          onPointerCancel={() => {
                            drag.current = undefined
                            setPreview(undefined)
                          }}
                          onClick={() => select({ type: 'part', id: p.id })}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              select({ type: 'part', id: p.id })
                            }
                          }}
                        >
                          <rect x="7" y="-19" width="14" height="14" rx="3" />
                          <path d="M11 -12 H17 M14 -15 V-9" />
                        </g>
                      )}
                    </g>
                  )
                })}
                {[...blockedPins].map((pin) => {
                  const pt = pins.get(pin)
                  if (!pt) {
                    return null
                  }
                  return (
                    <g
                      key={'stop:' + pin}
                      className={ui.blockStop}
                      transform={`translate(${pt.x} ${pt.y})`}
                      aria-hidden="true"
                    >
                      <circle r="5.5" />
                      <path d="M-2.5 -2.5 L2.5 2.5 M-2.5 2.5 L2.5 -2.5" />
                    </g>
                  )
                })}
                {findings.map((f, i) => {
                  const p = pins.get(f.pin)
                  if (!p) {
                    return null
                  }
                  return (
                    <g
                      key={f.id}
                      role="button"
                      tabIndex={0}
                      aria-label={'标注 ' + (i + 1) + ' ' + f.title}
                      ref={f.id === focus?.id && drawing === noteDrawing ? activeMarker : undefined}
                      data-note-obstacle=""
                      aria-expanded={Boolean(
                        noteOpen && f.id === focus?.id && drawing === noteDrawing
                      )}
                      aria-controls={
                        noteOpen && f.id === focus?.id && drawing === noteDrawing
                          ? noteId
                          : undefined
                      }
                      className={ui.marker}
                      transform={`translate(${p.x + 12} ${p.y - 16 - findings.slice(0, i).filter((prev) => prev.pin === f.pin).length * 18})`}
                      onClick={() => stamp(f.id, drawing)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          stamp(f.id, drawing)
                        }
                      }}
                    >
                      <title>{f.title}</title>
                      <circle r="9" />
                      <text y="4">{i + 1}</text>
                    </g>
                  )
                })}
              </g>
            ))}
          </svg>
          {noteOpen && (
            <aside
              ref={noteRef}
              id={noteId}
              role="note"
              aria-label="故障标注"
              className={ui.callout}
              data-fault={focus.id}
            >
              <div className={ui.noteHeader}>
                <span className={ui.noteNumber}>{findings.indexOf(focus) + 1}</span>
                <strong>{focus.title}</strong>
                <small>端子 {focus.pin}</small>
                <button
                  className={ui.closeNote}
                  aria-label="收起解释"
                  onClick={() => {
                    activeMarker.current?.focus({ preventScroll: true })
                    setHiddenFault(focus.id)
                  }}
                >
                  ×
                </button>
              </div>
              <p>{explanation?.reason ?? focus.reason}</p>
              <p>
                <b>改法</b> {explanation?.correction ?? focus.correction}
              </p>
              {!explanation && (
                <button
                  onClick={() => {
                    stamp(focus.id, noteDrawing)
                    if (sessionId && !getDraft(sessionId).text.trim()) {
                      setDraftText(
                        sessionId,
                        `标注 ${findings.indexOf(focus) + 1}（${focus.pin}）为什么会出现“${focus.title}”？应该怎么接？`
                      )
                    }
                    onAsk()
                  }}
                >
                  在对话框问 AI ↗
                </button>
              )}
            </aside>
          )}
        </div>
      </div>
      <div className={ui.dock}>
        {inspectorOpen && selectedPart && selectedPart.kind !== 'junction' && (
          <PartInspector
            parts={graph.parts}
            selectedId={selectedPart.id}
            inspection={inspection}
            onSelect={(id) => select({ type: 'part', id })}
            onChange={change}
            onClose={() => setInspectorOpen(false)}
          />
        )}
        <div className={ui.hint} role="status">
          {graph.changes && (
            <span className={ui.changeKey}>
              紫色标出本次修改。
              {removedItems &&
                removedItems.length > 0 &&
                '已移除 ' + removedItems.join('、') + '。'}{' '}
            </span>
          )}
          {directions.size > 0 && <span>箭头表示电流方向。 </span>}
          {view !== 'physical' && routes.some((r) => r.full !== r.visible) && (
            <span>电路图跨线处留隙，两条导线各自通过。 </span>
          )}
          {schematicStudy && (
            <span>
              {[...inspection.schematic].join('、')} 所在回路仅检查接线，动态现象按题设分析。{' '}
            </span>
          )}
          {graph.parts.some(
            (p) => !inspection.schematic.has(p.id) && ['capacitor', 'inductor'].includes(p.kind)
          ) && <span>按直流稳态判断：电容充电完毕，理想线圈忽略绕组电阻。 </span>}
          {crowded && <span>此处接线空间不足，请拉开元件或接线点以看清走线。 </span>}
          {feedback ||
            (startPin
              ? '已选 ' + startPin + '，请点另一个端子完成连线。'
              : '点两个端子连线，点击元件可切换开关或设置参数，选中导线可删除。')}
          {startPin && <button onClick={() => setStartPin(undefined)}>取消接线</button>}
          {!inspectorOpen && selectedPart && selectedPart.kind !== 'junction' && (
            <button type="button" onClick={() => setInspectorOpen(true)}>
              设置 {selectedPart.id} 参数
            </button>
          )}
        </div>
      </div>
    </section>
  )
}

// A new AI reply starts its own undo history, while the student's chosen view stays open.
function CircuitPanel({
  replyId,
  schematic,
  ...props
}: CircuitProps & { replyId: string; schematic: boolean }) {
  const [presentation, setPresentation] = useState<Presentation>({
    zoom: 1,
    view: schematic ? 'schematic' : undefined,
    markerView: schematic ? 'schematic' : 'physical',
  })
  return (
    <Circuit
      key={replyId}
      {...props}
      presentation={presentation}
      updatePresentation={(changes) => setPresentation((current) => ({ ...current, ...changes }))}
    />
  )
}

export function CircuitCanvas({
  sessionId,
  workspace,
  replyId,
  schematic = false,
  onAsk,
}: {
  sessionId: string | null
  workspace?: Workspace
  replyId: string
  schematic?: boolean
  onAsk: () => void
}) {
  const blank = useMemo(emptyWorkspace, [])
  const displayed = workspace ?? blank
  return displayed.graphs.map((_, index) => (
    <CircuitPanel
      key={index}
      replyId={replyId}
      schematic={schematic}
      onAsk={onAsk}
      sessionId={sessionId}
      workspace={displayed}
      initialDrawing={!workspace}
      index={index}
    />
  ))
}
