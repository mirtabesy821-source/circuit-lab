import { useId, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { saveCanvasEdit, sendInquiryMessage } from '../../services/chat/store.js'
import { getDraft, setDraftText } from '../../services/chat/drafts.js'
import { isProviderReady, setInquiryMode, useSettings } from '../../services/settings.js'
import { showToast } from '../../components/base/toastState.js'
import { useDismiss } from '../../components/base/anchored.js'
import { CircuitSymbol } from './CircuitSymbols.js'
import { VIEW_WIDTH, VIEW_GAP, type Point } from './board.js'
import { PartInspector } from './PartInspector.js'
import { measureOnCanvas, MeterTraceCard } from './MeterTrace.js'
import { displayPartName, hasCustomParams, partSummaryTag, resolvedParams, usesBenchSupply } from './partParams.js'
import {
  applyEdits,
  editGraph,
  emptyWorkspace,
  editablePosition,
  insertOnWire,
  isAuxiliaryWire,
  partDisplayAliases,
  markChanges,
  terminals,
  pairKey,
  type CircuitGraph,
  type Edit,
  type Piece,
  type Wire,
  type Workspace,
} from './editorGraph.js'
import { inspectCircuit } from './inspectCircuit.js'
import { nearestWirePoint, physicalWirePoints, routeCircuit, routingSheet } from './wireRoute.js'
import { centeredFrame, drawingBounds } from './canvasFrame.js'
import { schematicWiperJoins } from './wiperDisplay.js'
import { layoutWireDrag } from './dragLayout.js'
import { captionText } from './partCaption.js'
import { positionFaultNote } from './faultNoteLayout.js'
import { compactCircuitLayout, layoutTextbookCircuit } from './textbookLayout.js'
import { addToCanvas, paletteType, readDropped } from './PartPalette.js'
import { generateSchematicVariants } from './schematicVariants.js'
import { describeWireStatus, zeroCurrentVoltmeterWires } from './wireStatus.js'
import { formatPinShort, pinBadge, resolveWireEndpointLabels } from './pinLabels.js'
import { buildDefaultInquiryPrompt, buildHintDraftText } from './inquiryMode.js'
import { InquiryPanel } from './InquiryPanel.js'
import { guideForCircuit } from './guidedInquiry.js'
import { RealLabPanel } from './RealLabPanel.js'
import { CanvasAnnotations, useGraphNotes, type GraphNotes, type SetGraphNotes } from './CanvasAnnotations.js'
import styles from './CircuitCanvas.module.css'
import ui from './Editor.module.css'

const viewNames = { physical: '实物图', schematic: '电路图', compare: '双图对照' } as const
const viewModes = ['physical', 'schematic', 'compare'] as const
const ZOOM_STEPS = [0.5, 0.75, 1, 1.5, 2, 2.5, 3] as const
type ViewMode = (typeof viewModes)[number]
type Drawing = Exclude<ViewMode, 'compare'>
type Presentation = { view?: ViewMode; zoom: number; markerView: Drawing }
type CircuitProps = {
  overview: boolean
  centerDrawing: boolean
  openOption?: () => void
  sessionId: string | null
  annotationFooter: HTMLElement | null
  setGraphNotes: SetGraphNotes
  workspace: Workspace
  initialDrawing: boolean
  index: number
  onAsk: () => void
  onOpenRealLab?: () => void
}
type Selection =
  | { type: 'part'; id: string }
  | { type: 'wire'; from: string; to: string; drawing: Drawing; hit: WireHit }
type WireHit = NonNullable<ReturnType<typeof nearestWirePoint>>
function inspectDrawing(graph: CircuitGraph) {
  const inspection = inspectCircuit(graph)
  return { ...inspection, meterWires: zeroCurrentVoltmeterWires(graph, inspection) }
}

function dragPart(graph: CircuitGraph, moved: Piece, previous: ReturnType<typeof routeCircuit>, preview = false) {
  const { width, height } = routingSheet([...graph.parts, moved])
  return layoutWireDrag(graph.parts, graph.wires, moved, height, width, { previous, preview })
}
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
  if (p.closed && result.findings.some(f => f.id === 'bypass:' + p.id)) {
    return '被短接'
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
function ViewSwitch({ view, onChange }: { view: ViewMode; onChange: (mode: ViewMode) => void }) {
  return (
    <div className={styles.viewSwitch} role="group" aria-label="画布视图">
      {viewModes.map(mode => (
        <button key={mode} type="button" aria-pressed={view === mode} onClick={() => onChange(mode)}>
          {viewNames[mode]}
        </button>
      ))}
    </div>
  )
}

function Circuit({
  overview,
  centerDrawing,
  openOption,
  sessionId,
  annotationFooter,
  setGraphNotes,
  workspace,
  index,
  presentation,
  updatePresentation,
  onAsk,
  onOpenRealLab,
  initialDrawing,
}: CircuitProps & {
  presentation: Presentation
  updatePresentation: (changes: Partial<Presentation>) => void
}) {
  const graph = workspace.graphs[index]
  const displayAliases = useMemo(() => partDisplayAliases(graph.parts), [graph.parts])
  const inquiryMode = useSettings((state) => state.inquiryMode)
  const schoolStage = useSettings((state) => state.schoolStage)
  const inquiryEpoch = useSettings((state) => state.inquiryEpoch)
  const disconnectedPins = useMemo(
    () => new Set(graph.changes?.removedWires.flat()),
    [graph.changes]
  )
  const lookupWires = useMemo(
    () => (graph.changes ? [...graph.wires, ...graph.changes.removedWires] : graph.wires),
    [graph.wires, graph.changes]
  )
  const removedItems = graph.changes && [
    ...graph.changes.removedParts,
    ...graph.changes.removedWires.map((wire) =>
      resolveWireEndpointLabels(wire[0], wire[1], graph.parts, lookupWires, displayAliases).join(' ↔ ')
    ),
  ]
  const inspection = useMemo(() => inspectDrawing(graph), [graph])
  const effectiveInquiry = useMemo(() => {
    if (graph.inquiry || !inquiryMode) {return graph.inquiry}
    const prediction = buildDefaultInquiryPrompt(graph, inspection, schoolStage)
    return prediction && guideForCircuit(graph, inspection, prediction)
  }, [graph, inspection, inquiryMode, schoolStage])
  const clueSet = useMemo(() => new Set(effectiveInquiry?.clueIds ?? []), [effectiveInquiry?.clueIds])
  const [pulseLocked, setPulseLocked] = useState(false)
  const [dismissedInquiryKey, setDismissedInquiryKey] = useState<string>()
  const schematicStudy = inspection.schematic.size > 0
  const { zoom, markerView } = presentation
  const view = presentation.view ?? (schematicStudy ? 'schematic' : 'physical')
  const [stageWidth, setStageWidth] = useState(VIEW_WIDTH)
  const [stageHeight, setStageHeight] = useState(560)
  const [editBounds, setEditBounds] = useState({ width: 0, height: 0 })
  const [manualFrame, setManualFrame] = useState<{
    view: Drawing; variant: number; width: number; height: number; bounds: NonNullable<ReturnType<typeof drawingBounds>>
  }>()
  const initial = useRef(graph)
  const [selected, select] = useState<Selection>()
  const [meterId, setMeterId] = useState<string>()
  const [startPin, setStartPin] = useState<string>()
  const [preview, setPreview] = useState<{ id: string; point: Point; canInsert: boolean; target?: Wire }>()
  const [undo, setUndo] = useState<CircuitGraph[]>([])
  const [feedback, setFeedback] = useState('')
  const [drop, setDrop] = useState(false)
  const [hiddenFault, setHiddenFault] = useState<string>()
  const [inspectorOpen, setInspectorOpen] = useState(false)
  const [legendOpen, setLegendOpen] = useState(false)
  const [toolsOpen, setToolsOpen] = useState(false)
  const toolsRef = useRef<HTMLDivElement>(null)
  useDismiss(toolsOpen, [toolsRef], () => setToolsOpen(false))
  const topologyKey = useMemo(
    () =>
      graph.parts
        .map((p) => `${p.id}:${p.kind}`)
        .sort()
        .join(',') +
      '|' +
      graph.wires
        .map(([a, b]) => pairKey(a, b))
        .sort()
        .join(','),
    [graph.parts, graph.wires]
  )
  const [variantState, setVariantState] = useState<{ key: string; index: number }>({
    key: topologyKey,
    index: 0,
  })
  const inquiryCardKey = `${inquiryEpoch}:${schoolStage}:${topologyKey}:${effectiveInquiry?.question ?? ''}`
  const showInquiry =
    inquiryMode && dismissedInquiryKey !== inquiryCardKey && Boolean(effectiveInquiry)
  const hasAuxiliary =
    graph.parts.some((p) => p.auxiliary) || Boolean(graph.auxiliaryWires?.length)
  const predictionLocked = Boolean(
    showInquiry && effectiveInquiry?.lockControls && !effectiveInquiry.prediction
  )
  const guidedStep = showInquiry && effectiveInquiry?.steps?.[effectiveInquiry.answers?.length ?? 0]
  const blindTest = Boolean(inquiryMode && graph.inquiry?.blindTest)
  const variantIndex = variantState.key === topologyKey ? variantState.index : 0
  const variants = useMemo(() => generateSchematicVariants(graph), [graph])
  const activeVariant = variants[variantIndex] ?? variants[0]
  const isVariantActive = variantIndex > 0 && activeVariant.id !== 'standard'
  const schematicGraph = isVariantActive ? activeVariant.graph : graph
  const schematicInspection = useMemo(
    () => (isVariantActive ? inspectDrawing(schematicGraph) : inspection),
    [isVariantActive, schematicGraph, inspection]
  )
  const observedMeter = blindTest || overview || guidedStep ? undefined : meterId
  const trace = useMemo(() => measureOnCanvas(graph, inspection, observedMeter, displayAliases),
    [graph, inspection, observedMeter, displayAliases])
  const schematicTrace = useMemo(() => isVariantActive
    ? measureOnCanvas(schematicGraph, schematicInspection, observedMeter, displayAliases) : trace,
    [isVariantActive, schematicGraph, schematicInspection, observedMeter, displayAliases, trace])
  const visibleTrace = view === 'schematic' ? schematicTrace : trace
  const hasMeterTrace = Boolean(visibleTrace)
  const noteId = useId()
  const activeMarker = useRef<SVGGElement>(null)
  const sceneRef = useRef<SVGSVGElement>(null)
  const noteRef = useRef<HTMLElement>(null)
  const leaderRef = useRef<SVGLineElement>(null)
  const viewportRef = useRef<HTMLDivElement>(null)
  const stageMetaRef = useRef<HTMLDivElement>(null)
  const dockRef = useRef<HTMLDivElement>(null)
  const meterCardRef = useRef<HTMLDivElement>(null)
  const pendingCenter = useRef<{ point: Point; drawing: Drawing }>()
  const drag = useRef<{
    id: string
    origin: Piece
    start: Point
    pointer: number
    moved: boolean
    drawing: Drawing
    canInsert: boolean
  }>()
  const ignoreClick = useRef(false)
  const { live, directions } = inspection
  const findings = useMemo(
    () =>
      graph.checked
        ? inspection.findings
        : inspection.findings.filter(
            (f) => !f.id.startsWith('open:') && !f.id.startsWith('selector:')
          ),
    [inspection, graph.checked]
  )
  // The viewport can grow for editing. Wire routes and captions belong to the drawing itself.
  const physicalSheet = useMemo(() => routingSheet(graph.parts), [graph.parts])
  const schematicSheet = useMemo(() => isVariantActive ? routingSheet(schematicGraph.parts) : physicalSheet,
    [isVariantActive, schematicGraph.parts, physicalSheet])
  const settledRoutes = useMemo(
    () => routeCircuit(graph.parts, graph.wires, physicalSheet.height, physicalSheet.width),
    [graph.parts, graph.wires, physicalSheet]
  )
  const variantRoutes = useMemo(() => isVariantActive
    ? routeCircuit(schematicGraph.parts, schematicGraph.wires, schematicSheet.height, schematicSheet.width)
    : undefined, [isVariantActive, schematicGraph, schematicSheet])
  const physicalPaths = useMemo(
    () => settledRoutes.routes.map(route => physicalWirePoints(route.points, physicalSheet.height, physicalSheet.width)),
    [settledRoutes, physicalSheet]
  )
  const contentBounds = useMemo(() => {
    if (!centerDrawing || view === 'compare' || overview) {
      return
    }
    const schematic = view === 'schematic', routed = (schematic && variantRoutes) || settledRoutes
    return drawingBounds(schematic ? schematicGraph.parts : graph.parts, routed.labels,
      schematic ? routed.routes.map(r => r.points) : physicalPaths, view)
  }, [centerDrawing, view, overview, variantRoutes, settledRoutes, schematicGraph.parts, graph.parts, physicalPaths])
  const activeBounds = contentBounds && manualFrame?.view === view && manualFrame.variant === variantIndex &&
    manualFrame.width === stageWidth && manualFrame.height === stageHeight ? manualFrame.bounds : contentBounds
  const frame = activeBounds && centeredFrame(activeBounds, { width: stageWidth, height: stageHeight })
  function retainFrame() {
    if (activeBounds && view !== 'compare') {
      setManualFrame({ view, variant: variantIndex, width: stageWidth, height: stageHeight, bounds: activeBounds })
    }
  }
  const naturalSheetWidth = Math.max(editBounds.width, physicalSheet.width, schematicSheet.width)
  const minViewHeight = view === 'compare' ? 0 : 280
  const physicalHeight = Math.max(minViewHeight, editBounds.height, physicalSheet.height)
  const schematicHeight = isVariantActive ? Math.max(minViewHeight, schematicSheet.height) : physicalHeight
  const widthScale = Math.min(1.4, stageWidth / naturalSheetWidth)
  const singleHeight = view === 'schematic' ? schematicHeight : physicalHeight
  const singleScale = view === 'compare' ? widthScale : Math.min(widthScale, stageHeight / singleHeight)
  const singleTargetWidth = Math.round(stageWidth / widthScale)
  const availableCompareHeight = stageHeight
  const sideW = naturalSheetWidth * 2 + VIEW_GAP
  const sideH = Math.max(physicalHeight, schematicHeight)
  const sideScale = Math.min(1.4, stageWidth / sideW, availableCompareHeight / sideH)
  const stackW = naturalSheetWidth
  const stackH = physicalHeight + VIEW_GAP + schematicHeight
  const stackScale = Math.min(1.4, stageWidth / stackW, availableCompareHeight / stackH)
  const sideBySide =
    view === 'compare' && stageWidth >= 680 && sideScale >= stackScale * 0.92 && sideScale >= 0.56
  const stacked = view === 'compare' && !sideBySide
  // Stacked drawings on a narrow canvas share the full width and scroll vertically together.
  const compareScale = sideBySide ? sideScale : Math.min(singleScale, Math.max(0.55, stackScale))
  const scale = frame?.scale ?? (view === 'compare' && stageWidth >= 680 ? compareScale : singleScale)
  const tagScale = Math.min(1.75, Math.max(1, 0.92 / (scale * zoom)))
  const sheetWidth =
    view === 'compare' ? naturalSheetWidth : Math.max(singleTargetWidth, naturalSheetWidth)
  const height = view === 'schematic' ? schematicHeight : physicalHeight
  const fitZoom = Math.min(1, zoom)
  const width = frame ? frame.width / fitZoom : sideBySide ? sheetWidth * 2 + VIEW_GAP : sheetWidth
  const sceneHeight = frame ? frame.height / fitZoom : stacked
    ? physicalHeight + VIEW_GAP + schematicHeight
    : view === 'compare'
      ? Math.max(physicalHeight, schematicHeight)
      : height
  const viewLeft = frame ? frame.x + (frame.width - width) / 2 : 0
  const viewTop = frame ? frame.y + (frame.height - sceneHeight) / 2 : 0
  const editWidth = Math.max(sheetWidth, frame ? viewLeft + width : 0)
  const editHeight = (drawing: Drawing) => Math.max(drawing === 'schematic' ? schematicHeight : physicalHeight,
    frame ? viewTop + sceneHeight : 0)
  const surfaceWidth = Math.round(width * scale * zoom)
  const surfaceHeight = Math.round(sceneHeight * scale * zoom)
  const zoomed = zoom > 1
  const fitsWidth = !sideBySide && zoom === 1 && Math.abs(surfaceWidth - stageWidth) <= 1
  const viewportMode = zoomed ? 'zoomed' : surfaceWidth > stageWidth + 1 ? 'scroll-x' : 'natural'
  const drawings = useMemo<{ name: Drawing; x: number; y: number }[]>(() => {
    if (view !== 'compare') {
      return [{ name: view, x: 0, y: 0 }]
    }
    if (sideBySide) {
      return [
        { name: 'physical', x: 0, y: 0 },
        { name: 'schematic', x: sheetWidth + VIEW_GAP, y: 0 },
      ]
    }
    return [
      { name: 'physical', x: 0, y: 0 },
      { name: 'schematic', x: 0, y: physicalHeight + VIEW_GAP },
    ]
  }, [view, sideBySide, sheetWidth, physicalHeight])
  const noteDrawing = view === 'compare' ? markerView : view
  const physicalParts = useMemo(() => {
    const part = preview && graph.parts.find(p => p.id === preview.id)
    return part && preview
      ? dragPart(graph, { ...part, ...preview.point }, settledRoutes, true)
      : graph.parts
  }, [graph, preview, settledRoutes])
  const schematicParts = isVariantActive ? schematicGraph.parts : physicalParts
  const physicalRouted = useMemo(() => {
    if (physicalParts === graph.parts) {
      return settledRoutes
    }
    const { width, height } = routingSheet(physicalParts)
    if (preview?.canInsert) {
      // Move the loose part's pins and captions without pushing its drop targets away.
      const { pins, labels } = routeCircuit(physicalParts, [], height, width)
      return { ...settledRoutes, pins, labels }
    }
    return routeCircuit(physicalParts, graph.wires, height, width, {
      fast: true, settled: settledRoutes.routes,
    })
  }, [physicalParts, graph.parts, graph.wires, settledRoutes, preview?.canInsert])
  const schematicRouted = variantRoutes ?? physicalRouted
  const noteRoutes = noteDrawing === 'schematic' ? schematicRouted.routes : physicalRouted.routes
  const wiperJoins = useMemo(() => schematicWiperJoins(schematicParts, schematicGraph.wires, schematicRouted.routes,
    schematicGraph.currentLabels), [schematicParts, schematicGraph.wires, schematicRouted.routes, schematicGraph.currentLabels])
  const pins = physicalRouted.pins
  const focus = findings.find((f) => f.id === graph.focus) ?? findings[0]
  const noteOpen = !blindTest && graph.checked && focus && hiddenFault !== focus.id
  const explanation = graph.explanation?.fault === focus?.id ? graph.explanation : undefined
  useLayoutEffect(() => {
    const viewport = viewportRef.current
    const probe = overview ? viewport : stageMetaRef.current
    if (!probe || !viewport) {
      return
    }
    const sheet = viewport.closest('[data-canvas-sheet]')
    const dock = dockRef.current
    const measure = () => {
      const w = Math.floor(viewport.getBoundingClientRect().width)
      if (w > 0) {
        setStageWidth((previous) => (previous === w ? previous : w))
      }
      if (overview) {
        setStageHeight(Math.max(1, probe.clientHeight))
        return
      }
      if (sheet) {
        const rect = sheet.getBoundingClientRect()
        if (rect.height > 0) {
          // Fit a single diagram below its toolbar at 100%, even when a saved sheet is scrolled.
          const panel = probe.closest('section')
          const start = panel && workspace.graphs.length > 1 ? panel.getBoundingClientRect().top : rect.top - sheet.scrollTop
          const dockHeight = dock?.getBoundingClientRect().height ?? 0
          const dockReserve = dockHeight ? Math.min(68, Math.ceil(dockHeight) + 10) : 0
          const h = Math.max(
            120,
            Math.floor(sheet.clientHeight - (viewport.getBoundingClientRect().top - start) - dockReserve - 24)
          )
          setStageHeight((previous) => (previous === h ? previous : h))
        }
      }
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(probe)
    if (sheet) {
      observer.observe(sheet)
    }
    if (dock) {
      observer.observe(dock)
    }
    if (meterCardRef.current) {
      observer.observe(meterCardRef.current)
    }
    return () => observer.disconnect()
  }, [overview, workspace.graphs.length, hasMeterTrace])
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
  function changeZoom(step: -1 | 1) {
    rememberCenter(view)
    let index = ZOOM_STEPS.findIndex((z) => Math.abs(z - zoom) < 0.01)
    if (index < 0) {
      index = ZOOM_STEPS.reduce(
        (best, value, i) =>
          Math.abs(value - zoom) < Math.abs(ZOOM_STEPS[best] - zoom) ? i : best,
        0
      )
    }
    const nextIndex = Math.max(0, Math.min(ZOOM_STEPS.length - 1, index + step))
    updatePresentation({ zoom: ZOOM_STEPS[nextIndex] })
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
      positionFaultNote(
        scene,
        card,
        marker,
        leader,
        noteRoutes,
        drawings,
        viewport,
        surface,
        !preview
      )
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
  }, [noteOpen, focus, explanation, noteRoutes, drawings, noteDrawing, zoom, preview])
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
      commit(applyEdits(graph, edits, { pruneDangling: true }), record)
    } catch (e) {
      setFeedback(e instanceof Error ? e.message : String(e))
    }
  }
  function placePart(id: string, point: Point) {
    const part = graph.parts.find(p => p.id === id)
    if (!part) {
      setFeedback('画布已更新，找不到元件 ' + id)
      return
    }
    const parts = dragPart(graph, { ...part, ...point }, settledRoutes)
    if (parts === graph.parts) {
      return
    }
    // Folding wire runs inward must leave the same space available for the next drag.
    setEditBounds({ width: naturalSheetWidth, height: Math.max(editBounds.height, physicalSheet.height) })
    retainFrame()
    commit(markChanges(graph, { ...graph, parts }))
  }
  function connect(pin: string, drawing: Drawing) {
    if (guidedStep) {
      select({ type: 'part', id: pin.split('.')[0] })
      setStartPin(undefined)
      return
    }
    if (drawing === 'schematic' && isVariantActive) {
      setFeedback('当前处于电路图不同画法练习模式，点击“恢复原画法”后可自由改线。')
      return
    }
    if (!startPin) {
      if (selected?.type === 'wire') {
        select(undefined)
      }
      setStartPin(pin)
      setFeedback('')
      return
    }
    if (startPin !== pin) {
      change([{ op: 'connect', from: startPin, to: pin }])
    }
    setStartPin(undefined)
  }
  function insert(wire: Wire, hit: WireHit, partId?: string) {
    try {
      const next = insertOnWire(graph, wire, hit, partId)
      retainFrame()
      commit(next)
      select({ type: 'part', id: partId ?? next.parts[next.parts.length - 1].id })
      setStartPin(undefined)
    } catch (e) {
      setFeedback(e instanceof Error ? e.message : String(e))
    }
  }
  function remove() {
    if (!selected) {
      return
    }
    if (selected.type === 'part') {
      change([{ op: 'remove', id: selected.id }])
    } else {
      const targetKey = pairKey(selected.from, selected.to)
      if (!graph.wires.some(([a, b]) => pairKey(a, b) === targetKey)) {
        setFeedback('当前处于电路图不同画法练习模式，请先“恢复原画法”再删除导线。')
        return
      }
      change([{ op: 'disconnect', from: selected.from, to: selected.to }])
    }
    select(undefined)
    setStartPin(undefined)
  }
  function start(e: PointerEvent<SVGGElement>, p: Piece, drawing: Drawing) {
    if (drawing === 'schematic' && isVariantActive) {
      return
    }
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
      drawing,
      canInsert: terminals(p).every(pin => !physicalDegree.has(pin)),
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
    const center = { x: gesture.origin.x + dx, y: gesture.origin.y + dy }
    const point = editablePosition(
      center,
      gesture.origin.kind,
      gesture.origin.rotation,
      editWidth,
      editHeight(gesture.drawing)
    )
    let target: { wire: Wire; hit: WireHit } | undefined
    const sheet = drawingAt(now)
    if (gesture.moved && gesture.canInsert && sheet.name === gesture.drawing) {
      const pointer = { x: now.x - sheet.x, y: now.y - sheet.y }
      const radius = 12 / (scale * zoom)
      for (const [i, route] of settledRoutes.routes.entries()) {
        const points = sheet.name === 'physical' ? physicalPaths[i] : route.points
        const hit = nearestWirePoint(points, center, radius) ?? nearestWirePoint(points, pointer, radius)
        if (hit && (!target || hit.distance < target.hit.distance)) {
          target = { wire: graph.wires[i], hit }
        }
      }
    }
    if (end) {
      drag.current = undefined
      setPreview(undefined)
      ignoreClick.current = gesture.moved
      if (gesture.moved) {
        if (target) {
          insert(target.wire, target.hit, gesture.id)
        } else {
          select({ type: 'part', id: gesture.id })
          placePart(gesture.id, point)
        }
      }
    } else if (gesture.moved) {
      setPreview({ id: gesture.id, point, canInsert: gesture.canInsert, target: target?.wire })
    }
  }
  function activate(p: Piece) {
    const realPart = graph.parts.find((item) => item.id === p.id) ?? p
    select({ type: 'part', id: realPart.id })
    if (guidedStep) {return}
    if (['voltmeter', 'ammeter', 'galvanometer'].includes(realPart.kind)) {
      if (blindTest) {
        setInspectorOpen(false)
        setFeedback('盲测中，退出盲测后可查看电表测量状态。')
        return
      }
      if (overview) {
        openOption?.()
      }
      setMeterId(realPart.id)
      setInspectorOpen(false)
      setStartPin(undefined)
    } else if (['switch', 'lamp', 'changeover', 'fuse'].includes(realPart.kind)) {
      if (predictionLocked) {
        setFeedback('探究模式：请先在上方预测卡选择你的预测，再操作开关或灯泡验证！')
        setPulseLocked(false)
        requestAnimationFrame(() => setPulseLocked(true))
        return
      }
      change([{ op: 'set', id: realPart.id, closed: !realPart.closed }])
    } else if (realPart.kind !== 'junction') {
      openInspector()
    }
  }
  function openInspector() {
    if (overview) {
      openOption?.()
    }
    setInspectorOpen(true)
  }
  const physicalDegree = useMemo(() => {
    const map = new Map<string, number>()
    for (const pin of graph.wires.flat()) {
      map.set(pin, (map.get(pin) ?? 0) + 1)
    }
    return map
  }, [graph.wires])
  const schematicDegree = useMemo(() => {
    if (!isVariantActive) {
      return physicalDegree
    }
    const map = new Map<string, number>()
    for (const pin of schematicGraph.wires.flat()) {
      map.set(pin, (map.get(pin) ?? 0) + 1)
    }
    return map
  }, [isVariantActive, physicalDegree, schematicGraph.wires])
  const configurableParts = graph.parts.filter((p) => p.kind !== 'junction')
  const selectedPart =
    selected?.type === 'part' ? graph.parts.find((p) => p.id === selected.id) : undefined
  const selectedWireDrawing = view === 'compare' && selected?.type === 'wire' ? selected.drawing : view
  const selectedWireContext = useMemo(() => {
    if (selected?.type !== 'wire') {
      return undefined
    }
    const wireGraph = selected.drawing === 'schematic' && isVariantActive ? schematicGraph : graph
    const wireInspection =
      selected.drawing === 'schematic' && isVariantActive ? schematicInspection : inspection
    const targetKey = pairKey(selected.from, selected.to)
    const matched = wireGraph.wires.find(([a, b]) => pairKey(a, b) === targetKey)
    if (!matched) {
      return undefined
    }
    return {
      status: describeWireStatus(matched, wireGraph, wireInspection, wireInspection.meterWires),
      deletable: graph.wires.some(([a, b]) => pairKey(a, b) === targetKey),
    }
  }, [selected, isVariantActive, schematicGraph, graph, schematicInspection, inspection])
  const crowded = physicalRouted.crowded || schematicRouted.crowded
  const stamp = (id: string, drawing: Drawing) => {
    updatePresentation({ markerView: drawing })
    setHiddenFault(undefined)
    commit({ ...graph, checked: true, focus: id }, false)
    setStartPin(undefined)
  }
  const dispatchInquiryText = (text: string) => {
    const sent = sendInquiryMessage(sessionId, text)
    if (!sent) {
      showToast(isProviderReady()
        ? '问题已填入右侧输入框，可稍后发送'
        : '请先在设置中配置模型服务，问题已填入右侧输入框')
    }
    onAsk()
  }
  const toggleBlindTest = (enable: boolean) => {
    if (enable && variants.length > 1 && !isVariantActive) {
      setVariantState({ key: topologyKey, index: 1 })
      select(undefined)
      setStartPin(undefined)
      if (view === 'physical') {
        rememberCenter('schematic')
        updatePresentation({ view: 'schematic', markerView: 'schematic' })
      }
    }
    const baseInquiry = effectiveInquiry ?? {
      question: '在盲测状态下独立判断电路通断与控制关系。',
      options: ['正常形成工作通路', '存在断路受阻', '存在短路或反接故障'],
      lockControls: false,
    }
    commit(
      {
        ...graph,
        inquiry: { ...baseInquiry, blindTest: enable, ...(enable && baseInquiry.steps?.length
          ? { answers: [], hintLevel: 0, clueIds: [], coachNote: undefined, explained: false } : {}) },
      },
      false
    )
    setFeedback(
      enable
        ? '已进入盲测模式：已隐藏电流流向、故障标注与电表示数，请独立识图判断。'
        : '已退出盲测，恢复电流方向与实时状态显示。'
    )
  }
  const annotationFeedback = feedback || (startPin
    ? '已选 ' + formatPinShort(startPin, graph.parts, graph.wires) + '，请点另一个接线柱完成连线。'
    : '')
  useGraphNotes(setGraphNotes, index, !initialDrawing, {
    changed: Boolean(graph.changes),
    removed: removedItems?.join('、') ?? '',
    arrows: directions.size > 0,
    crossed: view !== 'physical' && schematicRouted.routes.some(r => r.full !== r.visible),
    schematic: [...inspection.schematic].join('、'),
    steady: graph.parts.some(p => !inspection.schematic.has(p.id) && ['capacitor', 'inductor'].includes(p.kind)),
    crowded,
    feedback: annotationFeedback,
  })
  return (
    <section
      className={styles.circuit}
      aria-label={graph.title}
      data-empty={initialDrawing}
      data-graph-index={index}
      data-multi={workspace.graphs.length > 1 || undefined}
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
          setMeterId(undefined)
        }
        if ((e.key === 'Delete' || e.key === 'Backspace') && selected) {
          e.preventDefault()
          remove()
        }
      }}
    >
      {workspace.graphs.length > 1 && (
        <header className={styles.heading}>
          <h3>{graph.title}</h3>
          <div className={ui.toolbar}>
            {overview ? (
              <button type="button" onClick={openOption}>单独查看</button>
            ) : (
              <button aria-pressed={workspace.active === index} onClick={() => commit(graph, false)}>
                {workspace.active === index ? '当前编辑' : '编辑此图'}
              </button>
            )}
          </div>
        </header>
      )}
      {!overview && <div className={styles.viewBar} ref={stageMetaRef} data-canvas-tools="">
        <div className={styles.viewControls}>
          {!openOption && (
            <ViewSwitch view={view} onChange={(mode) => {
              if (mode !== view) {
                rememberCenter(mode)
                updatePresentation({ view: mode, markerView: mode === 'compare' ? markerView : mode })
              }
            }} />
          )}
          {variants.length > 1 && (
            <div className={styles.variantGroup}>
              <button
                type="button"
                className={styles.variantButton}
                aria-pressed={isVariantActive}
                title={activeVariant.description}
                onClick={() => {
                  const nextIndex = (variantIndex + 1) % variants.length
                  setVariantState({ key: topologyKey, index: nextIndex })
                  select(undefined)
                  setStartPin(undefined)
                  if (view === 'physical' && nextIndex > 0) {
                    rememberCenter('schematic')
                    updatePresentation({ view: 'schematic', markerView: 'schematic' })
                  }
                  const nextVariant = variants[nextIndex]
                  setFeedback(
                    nextIndex === 0
                      ? '已恢复标准电路图画法。'
                      : `已切换为「${nextVariant.label}」：${nextVariant.description}`
                  )
                }}
              >
                {isVariantActive ? `换画法 (${variantIndex + 1}/${variants.length})` : '换种画法'}
              </button>
              {isVariantActive && (
                <>
                  <span className={styles.variantBadge} title={activeVariant.description}>
                    {activeVariant.label}
                  </span>
                  <button
                    type="button"
                    className={styles.variantReset}
                    onClick={() => {
                      setVariantState({ key: topologyKey, index: 0 })
                      select(undefined)
                      setFeedback('已恢复标准电路图画法。')
                    }}
                  >
                    恢复
                  </button>
                </>
              )}
            </div>
          )}
        </div>
        <div className={styles.canvasTools}>
          <button
            type="button"
            className={styles.toolIconButton}
            aria-label="撤销上一步"
            title="撤销上一步"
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
            <svg width={15} height={15} viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M6.2 4.2 3 7.2l3.2 3M3.4 7.2h5.9a3.4 3.4 0 1 1 0 6.8H7.5"
                stroke="currentColor"
                strokeWidth="1.45"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
          <button
            type="button"
            className={styles.toolPrimaryButton}
            disabled={!graph.parts.length}
            onClick={() => {
              setHiddenFault(undefined)
              commit({ ...graph, checked: true, ...(graph.inquiry?.prediction
                ? { inquiry: { ...graph.inquiry, checkedAfterPrediction: true } } : {}) }, false)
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
            <svg width={14} height={14} viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.4" />
              <path
                d="m5.5 8.1 1.7 1.7 3.4-3.6"
                stroke="currentColor"
                strokeWidth="1.45"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <span>检查接线</span>
          </button>
          <div className={styles.toolsMenuWrap} ref={toolsRef}>
            <button
              type="button"
              className={styles.toolMenuButton}
              aria-expanded={toolsOpen}
              aria-haspopup="menu"
              onClick={() => setToolsOpen((value) => !value)}
            >
              <span>工具</span>
              <svg width={12} height={12} viewBox="0 0 12 12" fill="none" aria-hidden="true">
                <path
                  d="m3 4.5 3 3 3-3"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
            {toolsOpen && (
              <div className={styles.toolsPopover} role="menu" aria-label="画布工具">
                <button
                  type="button"
                  role="menuitem"
                  disabled={!configurableParts.length}
                  onClick={() => {
                    setToolsOpen(false)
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
                <button
                  type="button"
                  role="menuitem"
                  disabled={!graph.parts.length}
                  onClick={() => {
                    setToolsOpen(false)
                    const current = graph.changes ? { ...graph, changes: undefined } : graph
                    let arranged = layoutTextbookCircuit(current)
                    if (arranged === current) {
                      arranged = compactCircuitLayout(current)
                    }
                    if (arranged === current) {
                      const issue = inspection.findings.find(
                        (f) => f.id.startsWith('switch-short:') || f.id.startsWith('short:')
                      )
                      if (issue) {
                        setHiddenFault(undefined)
                        commit({ ...graph, checked: true, focus: issue.id }, false)
                        setFeedback('请先核对标出的接线，再整理布局。')
                      } else {
                        setFeedback('当前布局已较为规范，无需再次整理。')
                      }
                      return
                    }
                    setManualFrame(undefined)
                    commit(arranged)
                    select(undefined)
                    setStartPin(undefined)
                    setFeedback('已整理元件与导线的位置。可点撤销恢复原布局。')
                  }}
                >
                  整理布局
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={!graph.parts.length}
                  onClick={() => {
                    setToolsOpen(false)
                    const resetInquiry = graph.inquiry
                      ? {
                          ...graph.inquiry,
                          prediction: undefined,
                          answers: undefined,
                          hintLevel: 0,
                          clueIds: [],
                          checkedAfterPrediction: false,
                          coachNote: undefined,
                          blindTest: false,
                          explained: false,
                          explanationNote: undefined,
                        }
                      : undefined
                    if (graph.realLab?.baseline) {
                      commit(
                        markChanges(graph, {
                          ...graph,
                          parts: graph.realLab.baseline.parts.map((p) => ({
                            ...p,
                            ...(p.params ? { params: { ...p.params } } : {}),
                          })),
                          wires: graph.realLab.baseline.wires.map(([a, b]) => [a, b]),
                          checked: false,
                          focus: undefined,
                          explanation: undefined,
                          ...(resetInquiry ? { inquiry: resetInquiry } : {}),
                        })
                      )
                    } else {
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
                              ...(orig?.auxiliary ?? p.auxiliary ? { auxiliary: orig?.auxiliary ?? p.auxiliary } : {}),
                              ...(orig?.nodeLabel ?? p.nodeLabel ? { nodeLabel: orig?.nodeLabel ?? p.nodeLabel } : {}),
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
                          ...(resetInquiry ? { inquiry: resetInquiry } : {}),
                        })
                      )
                    }
                    select(undefined)
                    setStartPin(undefined)
                  }}
                >
                  复位电路
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={!selected}
                  data-danger={Boolean(selected) || undefined}
                  onClick={() => {
                    setToolsOpen(false)
                    remove()
                  }}
                >
                  删除所选
                </button>
                {inquiryMode && !showInquiry && Boolean(effectiveInquiry) && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setToolsOpen(false)
                      setDismissedInquiryKey(undefined)
                    }}
                  >
                    展开探究引导
                  </button>
                )}
              </div>
            )}
          </div>
          <button
            type="button"
            className={styles.legendToggle}
            aria-expanded={legendOpen}
            title="显示/收起电流颜色图例"
            onClick={() => setLegendOpen((value) => !value)}
          >
            <span className={styles.legendDots} aria-hidden="true">
              <i style={{ background: 'var(--live)' }} />
              <i style={{ background: 'var(--short-color)' }} />
              <i style={{ background: 'var(--blocked-color)' }} />
            </span>
            <span>图例</span>
          </button>
          <div
            className={styles.zoom}
            role="group"
            aria-label={`画布缩放，当前 ${Math.round(zoom * 100)}%`}
          >
            <button
              type="button"
              aria-label="缩小画布"
              disabled={zoom <= ZOOM_STEPS[0]}
              onClick={() => changeZoom(-1)}
            >
              −
            </button>
            {zoom !== 1 && (
              <button
                type="button"
                className={styles.zoomReset}
                title="恢复适合窗口"
                onClick={() => {
                  updatePresentation({ zoom: 1 })
                  viewportRef.current?.scrollTo(0, 0)
                }}
              >
                {Math.round(zoom * 100)}%
              </button>
            )}
            <button
              type="button"
              aria-label="放大画布"
              disabled={zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1]}
              onClick={() => changeZoom(1)}
            >
              +
            </button>
          </div>
        </div>
      </div>}
      {!overview && (legendOpen || Boolean(graph.realLab) || showInquiry || hasAuxiliary) && (
        <div className={styles.stageMeta}>
          {hasAuxiliary && (
            <div className={styles.auxBanner} role="note" aria-label="补齐演示回路说明">
              <span className={styles.auxBannerItem}>
                <svg className={styles.legendSwatch} viewBox="0 0 26 10" aria-hidden="true">
                  <line
                    x1="1"
                    y1="5"
                    x2="24"
                    y2="5"
                    stroke="var(--wire)"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                  />
                </svg>
                实线：原题电路
              </span>
              <span className={`${styles.auxBannerItem} ${styles.auxBannerNote}`}>
                <svg className={styles.legendSwatch} viewBox="0 0 26 10" aria-hidden="true">
                  <line
                    x1="1"
                    y1="5"
                    x2="24"
                    y2="5"
                    stroke="var(--aux-color)"
                    strokeWidth="2"
                    strokeDasharray="5 3"
                    strokeLinecap="round"
                  />
                </svg>
                虚线蓝：程序自动补齐（非原题，可点击补齐开关/电源通电演示）
              </span>
            </div>
          )}
          {legendOpen && (
            <div className={styles.legendBar} role="note" aria-label="电流状态颜色图例" data-canvas-tools="">
              <div className={styles.legendItems}>
                <span className={styles.legendItem}>
                  <svg className={styles.legendSwatch} viewBox="0 0 26 10" aria-hidden="true">
                    <line
                      x1="1"
                      y1="5"
                      x2="21"
                      y2="5"
                      stroke="var(--live)"
                      strokeWidth="2.4"
                      strokeLinecap="round"
                    />
                    <path
                      d="M16 2 L22 5 L16 8"
                      fill="none"
                      stroke="var(--live)"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                  正常电流
                </span>
                <span className={styles.legendItem}>
                  <svg className={styles.legendSwatch} viewBox="0 0 26 10" aria-hidden="true">
                    <line
                      x1="1"
                      y1="5"
                      x2="21"
                      y2="5"
                      stroke="var(--short-color)"
                      strokeWidth="2.6"
                      strokeLinecap="round"
                    />
                    <path
                      d="M16 2 L22 5 L16 8"
                      fill="none"
                      stroke="var(--short-color)"
                      strokeWidth="1.9"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                  短路 / 短接
                </span>
                <span className={styles.legendItem}>
                  <svg className={styles.legendSwatch} viewBox="0 0 26 10" aria-hidden="true">
                    <line
                      x1="1"
                      y1="5"
                      x2="17"
                      y2="5"
                      stroke="var(--blocked-color)"
                      strokeWidth="2.2"
                      strokeDasharray="4 3"
                      strokeLinecap="round"
                    />
                    <path
                      d="M19 2.5 L24 7.5 M24 2.5 L19 7.5"
                      fill="none"
                      stroke="var(--blocked-color)"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                    />
                  </svg>
                  断路受阻
                </span>
                <span className={styles.legendItem}>
                  <svg className={styles.legendSwatch} viewBox="0 0 26 10" aria-hidden="true">
                    <line
                      x1="1"
                      y1="5"
                      x2="24"
                      y2="5"
                      stroke="var(--wire)"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                    />
                  </svg>
                  未通电
                </span>
                {graph.changes && (
                  <span className={styles.legendItem}>
                    <svg className={styles.legendSwatch} viewBox="0 0 26 10" aria-hidden="true">
                      <line
                        x1="1"
                        y1="5"
                        x2="24"
                        y2="5"
                        stroke="var(--change-color)"
                        strokeWidth="2.4"
                        strokeLinecap="round"
                      />
                    </svg>
                    本次修改
                  </span>
                )}
                {hasAuxiliary && (
                  <span className={styles.legendItem}>
                    <svg className={styles.legendSwatch} viewBox="0 0 26 10" aria-hidden="true">
                      <line
                        x1="1"
                        y1="5"
                        x2="24"
                        y2="5"
                        stroke="var(--aux-color)"
                        strokeWidth="2"
                        strokeDasharray="5 3"
                        strokeLinecap="round"
                      />
                    </svg>
                    自动补齐（非原题）
                  </span>
                )}
              </div>
              <span className={styles.legendHint}>
                {blindTest ? '盲测中：已隐藏电流流向与诊断提示' : '点击任意导线可查看当前状态'}
              </span>
              <button
                type="button"
                className={styles.legendClose}
                aria-label="收起图例"
                onClick={() => setLegendOpen(false)}
              >
                ×
              </button>
            </div>
          )}
          {graph.realLab && (
            <RealLabPanel
              graph={graph}
              inspection={inspection}
              inquiryMode={inquiryMode}
              onCommitGraph={commit}
              onAskAi={dispatchInquiryText}
              onOpenCapture={() => onOpenRealLab?.()}
              onStartBlindCheck={() => {
                setInquiryMode(true)
                setDismissedInquiryKey(undefined)
                toggleBlindTest(true)
              }}
              onClose={() => commit({ ...graph, realLab: undefined }, false)}
            />
          )}
          {showInquiry && effectiveInquiry && (
            <InquiryPanel
              key={inquiryCardKey}
              activePrompt={effectiveInquiry}
              graph={graph}
              inspection={inspection}
              inquiryMode={inquiryMode}
              selectedEvidence={selected?.type === 'part' ? selected.id : selected?.type === 'wire' ? pairKey(selected.from, selected.to) : undefined}
              onReviewAnswer={isProviderReady() ? text => {
                if (!graph.inquiry) {commit({ ...graph, inquiry: effectiveInquiry }, false)}
                return sendInquiryMessage(sessionId, '【探究作答】' + text)
              } : undefined}
              selectedWireText={
                selectedWireContext
                  ? `${selectedWireContext.status.endpointsText}（${selectedWireContext.status.badgeText}）`
                  : undefined
              }
              hasVariants={variants.length > 1}
              isBlindTest={blindTest}
              pulseLocked={pulseLocked}
              onCommitGraph={commit}
              onRequestHint={(level) => dispatchInquiryText(buildHintDraftText(graph, level))}
              onSubmitExplanation={dispatchInquiryText}
              onToggleBlindTest={toggleBlindTest}
              onClose={() => {
                setDismissedInquiryKey(inquiryCardKey)
                if (graph.inquiry?.blindTest) {
                  commit({ ...graph, inquiry: { ...graph.inquiry, blindTest: false } }, false)
                }
              }}
            />
          )}
        </div>
      )}
      {visibleTrace && (
        <div ref={meterCardRef}>
          <MeterTraceCard trace={visibleTrace}
            onClose={() => setMeterId(undefined)}
            onSettings={() => {
              select({ type: 'part', id: visibleTrace.id })
              openInspector()
            }}
          />
        </div>
      )}
      <div
        className={styles.viewport}
        ref={viewportRef}
        data-mode={viewportMode}
        style={frame && zoomed ? { maxHeight: stageHeight } : undefined}
      >
        <div
          className={ui.surface}
          data-drop={drop}
          style={{
            width: fitsWidth ? '100%' : surfaceWidth,
            marginInline: !fitsWidth && surfaceWidth < stageWidth ? 'auto' : undefined,
          }}
        >
          {noteOpen && (
            <svg className={ui.noteLeader} aria-hidden="true">
              <line ref={leaderRef} />
            </svg>
          )}
          <svg
            ref={sceneRef}
            className={styles.scene}
            viewBox={`${viewLeft} ${viewTop} ${width} ${sceneHeight}`}
            preserveAspectRatio="xMinYMin meet"
            style={
              fitsWidth
                ? { width: '100%', height: 'auto' }
                : { width: surfaceWidth, height: surfaceHeight }
            }
            role="group"
            aria-label={viewNames[view] + '画布'}
            onClick={(e) => {
              if (e.target === e.currentTarget) {
                select(undefined)
                setStartPin(undefined)
                setMeterId(undefined)
              }
            }}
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
                    editWidth,
                    editHeight(origin.name)
                  ),
                  index
                )
                retainFrame()
              } catch (err) {
                showToast(String(err))
              }
            }}
          >
            {view === 'compare' && (
              <line
                className={styles.compareDivider}
                x1={sideBySide ? sheetWidth + VIEW_GAP / 2 : 16}
                y1={sideBySide ? 16 : physicalHeight + VIEW_GAP / 2}
                x2={sideBySide ? sheetWidth + VIEW_GAP / 2 : width - 16}
                y2={sideBySide ? sceneHeight - 16 : physicalHeight + VIEW_GAP / 2}
              />
            )}
            {drawings.map(({ name: drawing, x, y }) => {
              const physical = drawing === 'physical'
              const variantView = !physical && isVariantActive
              const activeGraph = variantView ? schematicGraph : graph
              const activeParts = physical ? physicalParts : schematicParts
              const activeInspection = variantView ? schematicInspection : inspection
              const activeTrace = variantView ? schematicTrace : trace
              const activeRouted = physical ? physicalRouted : schematicRouted
              const activeSheet = variantView ? schematicSheet : physicalSheet
              const activeDegree = physical ? physicalDegree : schematicDegree
              const activePins = activeRouted.pins
              const activeRoutes = activeRouted.routes
              const activeLabels = activeRouted.labels
              const activeMeasurement = activeRouted.measurement
              const activeLive = activeInspection.live
              const activeDirections = activeInspection.directions
              const activeShortDirections = activeInspection.shortDirections
              const activeBypassWires = activeInspection.bypassWires
              const activeBlockedDirections = activeInspection.blockedDirections
              const activeBlockedPins = activeInspection.blockedPins
              return (
              <g
                key={drawing}
                role="group"
                aria-label={viewNames[drawing]}
                data-drawing={drawing}
                data-measurement={drawing === 'schematic' && activeMeasurement}
                transform={`translate(${x} ${y})`}
              >
                {view === 'compare' && (
                  <text className={styles.viewTitle} x="30" y="23">
                    {variantView ? `电路图 · ${activeVariant.label}` : viewNames[drawing]}
                  </text>
                )}
                {drawing === 'schematic' &&
                  activeParts.some((p) => p.kind === 'ac') &&
                  activeParts
                    .filter((p) => p.id === 'Jleft0' || p.id === 'Jright0')
                    .map((p) => (
                      <text key={p.id} className={styles.polarity} x={p.x} y={p.y - 11}>
                        {p.id === 'Jleft0' ? '火线 L' : '零线 N'}
                      </text>
                    ))}
                {activeGraph.wires.map(([a, b], i) => {
                  const key = pairKey(a, b)
                  const route = activeRoutes[i]
                  const path = physical ? route.lead.d : route.full
                  const folded = !physical && wiperJoins.folded.has(i)
                  const visiblePath = folded ? undefined : physical ? path : route.visible
                  const arrow = folded ? undefined : physical ? route.lead.arrow : route.arrow
                  const points = physical ? physicalPaths[i] : route.points
                  function selectWire(at: Point) {
                    const hit = nearestWirePoint(points, at)
                    if (hit) {
                      if (overview) {
                        openOption?.()
                      }
                      select({ type: 'wire', from: a, to: b, drawing, hit })
                      setStartPin(undefined)
                    }
                  }
                  const liveDir = blindTest ? undefined : activeDirections.get(key)
                  const shortDir = blindTest ? undefined : activeShortDirections.get(key)
                  const meterWire = !blindTest && activeInspection.meterWires.has(key)
                  const blockedDir = blindTest || meterWire ? undefined : activeBlockedDirections.get(key)
                  const direction = liveDir ?? shortDir ?? blockedDir
                  const flowKind = blindTest
                    ? undefined
                    : shortDir || (liveDir && activeBypassWires.has(key))
                      ? 'short'
                      : liveDir
                        ? 'live'
                        : meterWire
                          ? 'voltmeter'
                          : blockedDir
                            ? 'blocked'
                            : undefined
                  const currentLabel = activeGraph.currentLabels?.[key]
                  const currentMark = !physical && arrow && currentLabel
                    ? currentLabelPoint(arrow, activeSheet.width, activeSheet.height)
                    : undefined
                  const chosen =
                    selected?.type === 'wire' &&
                    pairKey(selected.from, selected.to) === key &&
                    (!isVariantActive || selected.drawing === drawing)
                  const changedWire = !variantView && Boolean(graph.changes?.wires.includes(key))
                  const [fromLabel, toLabel] = resolveWireEndpointLabels(
                    a,
                    b,
                    activeParts,
                    activeGraph.wires,
                    displayAliases
                  )
                  const flowText =
                    flowKind === 'short'
                      ? '，短路电流从 '
                      : flowKind === 'blocked'
                        ? '，探路电流到达断点方向从 '
                        : '，电流从 '
                  const auxWire = isAuxiliaryWire([a, b], activeParts, activeGraph.auxiliaryWires)
                  return (
                    <g
                      key={key}
                      tabIndex={0}
                      role="button"
                      aria-label={
                        (auxWire ? '程序自动补齐导线（非原题） · ' : '') +
                        '导线 ' +
                        fromLabel +
                        ' 到 ' +
                        toLabel +
                        (currentLabel ? '，标记电流 ' + currentLabel : '') +
                        (direction
                          ? flowText +
                            (direction === 1 ? fromLabel + ' 流向 ' + toLabel : toLabel + ' 流向 ' + fromLabel)
                          : '')
                      }
                      aria-pressed={chosen}
                      className={ui.wire}
                      data-auxiliary={auxWire || undefined}
                      data-live={!blindTest && activeLive.has(key)}
                      data-flow={flowKind}
                      data-clue={clueSet.has(key) || undefined}
                      data-changed={changedWire || undefined}
                      data-chosen={chosen}
                      data-drop-target={(!variantView && drag.current?.drawing === drawing &&
                        preview?.target === activeGraph.wires[i]) || undefined}
                      onClick={(e) => {
                        const svg = e.currentTarget.ownerSVGElement
                        if (!svg) {
                          return
                        }
                        const at = coords(svg, e.clientX, e.clientY)
                        selectWire({ x: at.x - x, y: at.y - y })
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          const a = points[0], b = points[1] ?? a
                          selectWire(arrow ?? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
                        }
                      }}
                    >
                      <path d={path} stroke="transparent" strokeWidth="13" />
                      {activeTrace?.wires.has(key) && (
                        <path d={visiblePath} data-trace={activeTrace.wires.get(key)}
                          className={styles.traceWire} aria-hidden="true" />
                      )}
                      <path d={folded ? path : visiblePath} className={ui.wireHalo} />
                      {changedWire && flowKind && (
                        <path d={visiblePath} className={ui.changeHalo} />
                      )}
                      {physical && <path d={path} className={ui.insulation} />}
                      <path d={visiblePath} className={ui.line} />
                      {flowKind && direction && (
                        <path
                          d={visiblePath}
                          className={ui.flowStream}
                          data-reverse={direction < 0 || undefined}
                          style={(() => {
                            const wireAmps =
                              flowKind === 'live' ? activeInspection.wireCurrents.get(key) : undefined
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
                {activeParts.map((p) => {
                  const junction = p.kind === 'junction',
                    active = activeLive.has(p.id),
                    state = blindTest ? '' : partState(p, activeInspection),
                    partMetric = !activeInspection.schematic.has(p.id)
                      ? activeInspection.metrics.get(p.id)
                      : undefined,
                    visualActive =
                      !blindTest &&
                      active &&
                      partMetric?.operatingState !== 'undervoltage' &&
                      partMetric?.operatingState !== 'burned' &&
                      partMetric?.operatingState !== 'blown'
                  const chosen = selected?.type === 'part' && selected.id === p.id
                  const partName = displayPartName(p, activeParts)
                  const displayId = displayAliases.get(p.id) ?? p.id
                  const measuredAs = activeTrace?.measured.get(p.id)
                  const voltageTag = measuredAs === 'direct' ? '被测' : measuredAs === 'series' ? '串联段' : undefined
                  const tagWidth = voltageTag ? voltageTag.length * 12 + 8 : 0
                  const name = [partName.includes(p.id) ? partName.replace(p.id, displayId) : partName + ' ' + displayId, state]
                    .filter(Boolean)
                    .join(' · ')
                  const caption = activeLabels.get(p.id)?.[drawing]
                  const label = caption && captionText(caption, state)
                  const partPins = terminals(p)
                  const labelAbove = p.kind === 'voltmeter' && !p.rotation
                  const hitTop = labelAbove && caption ? -48 : p.kind === 'resistor' ? -16 : -30
                  const hitBottom = labelAbove || !caption ? 24 : 44
                  const connectedPins = partPins.map((pin) => activeDegree.has(pin))
                  const limitedRheostat =
                    drawing === 'schematic' &&
                    p.kind === 'rheostat' &&
                    connectedPins[0] !== connectedPins[1] &&
                    connectedPins[2] !== connectedPins[3]
                  const hideUnusedRheostatWiper =
                    drawing === 'schematic' &&
                    p.kind === 'rheostat' &&
                    (connectedPins[0] || connectedPins[1]) &&
                    connectedPins[2] !== connectedPins[3]
                  const isMeter = ['voltmeter', 'ammeter', 'galvanometer'].includes(p.kind)
                  const badgeText = !physical && state === '被短接' ? state :
                    p.kind === 'junction'
                      ? undefined
                      : blindTest && isMeter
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
                      return { x: 0, y: -53 }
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
                  // On vertical symbols the probes sit above and below; on horizontal symbols they sit at the sides.
                  const scaledTagWidth = tagWidth * tagScale
                  const tagOnRight = p.x < scaledTagWidth + 10 || (badgeText && badgeOffset.x < 0)
                  const tagX = p.rotation ? (tagOnRight ? 8 : -scaledTagWidth - 8) : -scaledTagWidth / 2
                  const tagTop = p.kind === 'rheostat' ? -72 : badgeText ? -48 : -35
                  const tagY = Math.max(2 - p.y, (p.rotation ? -32 : tagTop) - 17 * (tagScale - 1))
                  return (
                    <g
                      key={p.id}
                      transform={`translate(${p.x} ${p.y})`}
                      className={ui.component}
                      data-auxiliary={p.auxiliary || undefined}
                      data-chosen={chosen}
                      data-joining={Boolean(startPin)}
                      data-voltage-target={voltageTag && measuredAs}
                    >
                      {(activeTrace?.id === p.id || measuredAs) && (
                        <rect className={styles.measuredPart}
                          data-measured-part={p.id}
                          data-meter={activeTrace?.id === p.id || undefined}
                          data-voltmeter={activeTrace?.voltage && activeTrace.id === p.id || undefined}
                          x={p.rotation ? -22 : -31} y={p.rotation ? -31 : -22}
                          width={p.rotation ? 44 : 62} height={p.rotation ? 62 : 44}
                          rx="9" aria-hidden="true" />
                      )}
                      {p.auxiliary && !junction && (
                        <rect
                          className={ui.auxRing}
                          x={p.rotation === 270 ? -24 : -34}
                          y={p.rotation === 270 ? -36 : -24}
                          width={p.rotation === 270 ? 48 : 68}
                          height={p.rotation === 270 ? 72 : 48}
                          rx="8"
                        >
                          <title>程序自动补齐（非原题） · {displayId}</title>
                        </rect>
                      )}
                      {clueSet.has(p.id) && (
                        <rect
                          className={ui.clueRing}
                          x={junction ? -9 : -37}
                          y={junction ? -9 : Math.min(-28, hitTop) - 2}
                          width={junction ? 18 : 74}
                          height={junction ? 18 : hitBottom - Math.min(-28, hitTop) + 4}
                          rx={junction ? 9 : 10}
                        >
                          <title>探究线索 · {displayId}</title>
                        </rect>
                      )}
                      {!p.auxiliary && graph.changes?.parts.includes(p.id) && (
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
                          aria-description={voltageTag ? (measuredAs === 'series' ? '电压表测量的串联段中的元件' : '电压表正在测量此元件两端的电压') :
                            isMeter && !blindTest ? '查看测量对象和读数' : undefined}
                          aria-pressed={
                            p.kind === 'switch' || p.kind === 'lamp' || p.kind === 'changeover'
                              ? p.closed
                              : chosen
                          }
                          className={styles.part}
                          data-part={p.id}
                          data-active={visualActive}
                          data-chosen={chosen}
                          onPointerDown={(e) => start(e, p, drawing)}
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
                              if (variantView) {
                                setFeedback('当前处于电路图不同画法练习模式，点击“恢复原画法”后可移动元件。')
                                return
                              }
                              e.preventDefault()
                              placePart(p.id, editablePosition({
                                x: p.x + (e.key === 'ArrowLeft' ? -5 : e.key === 'ArrowRight' ? 5 : 0),
                                y: p.y + (e.key === 'ArrowUp' ? -5 : e.key === 'ArrowDown' ? 5 : 0),
                              }, p.kind, p.rotation, editWidth, editHeight(drawing)))
                            }
                          }}
                        >
                          <title>
                            {p.id} · {name}
                            {isMeter && !blindTest ? ' · 点击查看测量对象和读数' : ''}
                            {p.auxiliary ? ' · 程序自动补齐（非原题）' : ''}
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
                              benchSupply={usesBenchSupply(p, activeParts)}
                              physical={physical}
                              closed={p.closed}
                              active={visualActive}
                              brightness={partMetric?.brightness}
                              overloaded={partMetric?.overloaded}
                              operatingState={partMetric?.operatingState}
                              meterState={activeInspection.meters.get(p.id)}
                              meterFraction={partMetric?.meterFraction}
                              connectedPins={connectedPins}
                              wiperAnchor={physical ? undefined : wiperJoins.anchors.get(p.id)}
                              maxResistance={
                                p.kind === 'rheostat' ? resolvedParams(p).maxResistance : undefined
                              }
                            />
                          </g>
                          {badgeText && (
                            <text
                              className={ui.valueBadge}
                              data-overloaded={partMetric?.overloaded || state === '被短接' || undefined}
                              x={badgeOffset.x}
                              y={badgeOffset.y}
                            >
                              {badgeText}
                            </text>
                          )}
                          {caption && label && (
                            <text
                              className={styles.partLabel}
                              data-auxiliary={p.auxiliary || undefined}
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
                      {voltageTag && (
                        <g className={styles.voltageTag} aria-hidden="true"
                          transform={`translate(${Math.min(tagX, activeSheet.width - p.x - scaledTagWidth - 2)} ${tagY}) scale(${tagScale})`}>
                          <rect width={tagWidth} height="17" rx="4" />
                          <text x={tagWidth / 2} y="12.5">{voltageTag}</text>
                        </g>
                      )}
                      {partPins.map((pin, i) => {
                        const point = activePins.get(pin)
                        if (!point) {
                          throw new Error('缺少接线端 ' + pin)
                        }
                        const x = point.x - p.x,
                          y = point.y - p.y
                        const badge = pinBadge(pin, p, { x, y }, displayId)
                        return (
                          <g
                            key={pin}
                            transform={`translate(0 ${y})`}
                            role="button"
                            tabIndex={0}
                            aria-label={'接线柱 ' + (badge.text || pin)}
                            aria-pressed={startPin === pin}
                            className={ui.pin}
                            data-joining={Boolean(startPin)}
                            data-joined={connectedPins[i]}
                            data-spare={!connectedPins[i] && (i < 2 ? limitedRheostat : hideUnusedRheostatWiper)}
                            data-junction={junction}
                            data-dot={
                              Boolean(p.nodeLabel) ||
                              (activeDegree.get(pin) ?? 0) >= (junction ? 3 : 2)
                            }
                            onClick={() => connect(pin, drawing)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault()
                                connect(pin, drawing)
                              }
                            }}
                          >
                            <title>{(badge.text || pin) + ' · 点选接线'}</title>
                            <circle
                              className={styles.pinTarget}
                              cx={x}
                              r={junction ? 9 : 8}
                              fill="transparent"
                            />
                            <circle className={ui.socket} cx={x} r={junction ? 3.4 : 3.6} />
                            {activeTrace?.pins.has(pin) && (
                              <circle className={styles.tracePin} data-trace={activeTrace.pins.get(pin)}
                                cx={x} r={junction ? 4 : 5} aria-hidden="true" />
                            )}
                            {!variantView && disconnectedPins.has(pin) && (
                              <circle className={ui.changeRing} cx={x} r="6" />
                            )}
                            {!junction && Boolean(badge.text) && (
                                <text
                                className={ui.pinLabel}
                                data-edit-detail={
                                  (!physical &&
                                    (p.auxiliary ||
                                      (!variantView && p.meterPolarity === 'unmarked' && activeInspection.meters.get(p.id) !== '反向偏转') ||
                                      (connectedPins[i] &&
                                        ['cell', 'switch', 'lamp', 'resistor', 'rheostat', 'changeover'].includes(p.kind)))) ||
                                  undefined
                                }
                                data-polarity={badge.polarity}
                                textAnchor={p.rotation === 270 ? 'start' : 'middle'}
                                x={p.rotation === 270 ? x + 6 : x}
                                y={
                                  p.rotation === 270
                                    ? 4
                                    : !physical && p.kind === 'rheostat' && i < 2
                                      ? 14
                                      : -9
                                }
                              >
                                {badge.text}
                              </text>
                            )}
                            {junction && p.nodeLabel && (() => {
                              let hasLeft = false
                              let hasRight = false
                              let hasUp = false
                              let hasDown = false
                              for (const [wa, wb] of activeGraph.wires) {
                                if (wa !== pin && wb !== pin) {
                                  continue
                                }
                                const otherPos = activePins.get(wa === pin ? wb : wa)
                                if (!otherPos) {
                                  continue
                                }
                                if (otherPos.x < point.x - 2) {
                                  hasLeft = true
                                } else if (otherPos.x > point.x + 2) {
                                  hasRight = true
                                }
                                if (otherPos.y < point.y - 2) {
                                  hasUp = true
                                } else if (otherPos.y > point.y + 2) {
                                  hasDown = true
                                }
                              }
                              const tagOffset = !hasDown
                                ? { dx: 0, dy: 16 }
                                : !hasUp
                                  ? { dx: 0, dy: -10 }
                                  : !hasRight
                                    ? { dx: 12, dy: 4 }
                                    : !hasLeft
                                      ? { dx: -12, dy: 4 }
                                      : { dx: -11, dy: 15 }
                              return (
                                <text
                                  className={styles.nodeTag}
                                  x={x + tagOffset.dx}
                                  y={tagOffset.dy}
                                >
                                  {p.nodeLabel}
                                </text>
                              )
                            })()}
                          </g>
                        )
                      })}
                      {junction && (
                        <g
                          className={ui.junctionHandle}
                          data-exposed={!connectedPins[0] || chosen || undefined}
                          role="button"
                          tabIndex={0}
                          aria-label={'移动或选中接线点 ' + p.id}
                          onPointerDown={(e) => start(e, p, drawing)}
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
                {!blindTest &&
                  [...activeBlockedPins].map((pin) => {
                  const pt = activePins.get(pin)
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
                {!blindTest &&
                  !variantView &&
                  findings.map((f, i) => {
                    const p = activePins.get(f.pin)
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
                {selected?.type === 'wire' && selected.drawing === drawing && selectedWireContext &&
                  !variantView && !preview && (
                    <g>
                      <circle className={ui.insertPoint} cx={selected.hit.point.x} cy={selected.hit.point.y} r="3.5" />
                      <foreignObject
                        x={Math.max(2, Math.min(sheetWidth - 74, selected.hit.point.x - 36))}
                        y={selected.hit.point.y < 34 ? selected.hit.point.y + 8 : selected.hit.point.y - 32}
                        width="72" height="26"
                      >
                        <button type="button" className={ui.insertButton}
                          onClick={() => insert([selected.from, selected.to], selected.hit)}>
                          添加节点
                        </button>
                      </foreignObject>
                    </g>
                  )}
              </g>
            )
            })}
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
                <small>接线柱 {formatPinShort(focus.pin, graph.parts, graph.wires)}</small>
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
                        `标注 ${findings.indexOf(focus) + 1}（${formatPinShort(focus.pin, graph.parts, graph.wires)}）为什么会出现“${focus.title}”？应该怎么接？`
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
      <div className={ui.dock} ref={dockRef}>
        {!overview && !guidedStep && selectedWireContext && (
          <section className={ui.wireCard} aria-label="导线状态">
            <div className={ui.wireCardHeader}>
              <span
                className={ui.wireCardBadge}
                data-category={selectedWireContext.status.category}
              >
                {selectedWireContext.status.badgeText}
              </span>
              {selectedWireContext.status.changed && (
                <span className={ui.wireCardChanged}>本次修改</span>
              )}
              <span className={ui.wireCardEndpoints}>
                {selectedWireContext.status.endpointsText}
              </span>
              <div className={ui.wireCardActions}>
                <button
                  type="button"
                  disabled={!selectedWireContext.deletable}
                  onClick={remove}
                  title={
                    selectedWireContext.deletable
                      ? '删除这根导线'
                      : '当前处于电路图不同画法练习模式，恢复原画法后可删除导线'
                  }
                >
                  删除导线
                </button>
                <button
                  type="button"
                  aria-label="关闭导线状态"
                  onClick={() => select(undefined)}
                >
                  ×
                </button>
              </div>
            </div>
            <div className={ui.wireCardMeta}>
              <span>
                颜色状态：<strong>{selectedWireDrawing === 'physical' && selectedWireContext.status.category === 'voltmeter'
                  ? '橙色实线'
                  : selectedWireContext.status.colorName}</strong>
              </span>
              <span>
                流过电流：<strong>{selectedWireContext.status.currentText}</strong>
              </span>
              {selectedWireContext.status.directionText && (
                <span>
                  流向：<strong>{selectedWireContext.status.directionText}</strong>
                </span>
              )}
              {selectedWireContext.status.potentialText && (
                <span>{selectedWireContext.status.potentialText}</span>
              )}
            </div>
            <p className={ui.wireCardBody}>{selectedWireContext.status.summary}</p>
            {selectedWireContext.status.suggestion && (
              <p className={ui.wireCardTip}>提示：{selectedWireContext.status.suggestion}</p>
            )}
          </section>
        )}
        {!overview && inspectorOpen && selectedPart && selectedPart.kind !== 'junction' && (
          <PartInspector
            parts={graph.parts}
            selectedId={selectedPart.id}
            inspection={inspection}
            onSelect={(id) => select({ type: 'part', id })}
            onChange={change}
            onRemove={remove}
            onClose={() => setInspectorOpen(false)}
          />
        )}
      </div>
      {!initialDrawing && annotationFooter && (startPin || (!inspectorOpen && selectedPart)) && createPortal(
        <div className={`${ui.hint} ${styles.annotation}`} role="group" aria-label={graph.title} style={{ order: index + 1 }}>
          {workspace.graphs.length > 1 && <strong>{graph.title}　</strong>}
          {startPin && (
            <button type="button" aria-description={annotationFeedback} onClick={() => setStartPin(undefined)}>
              取消接线
            </button>
          )}
          {!inspectorOpen && selectedPart && selectedPart.kind !== 'junction' && (
            <button type="button" onClick={openInspector}>
              设置 {displayAliases.get(selectedPart.id) ?? selectedPart.id} 参数
            </button>
          )}
          {!inspectorOpen && selectedPart && (
            <button type="button" onClick={remove}>
              {selectedPart.kind === 'junction' ? '删除接线点' : '删除 ' + (displayAliases.get(selectedPart.id) ?? selectedPart.id)}
            </button>
          )}
        </div>,
        annotationFooter
      )}
    </section>
  )
}

// A new AI reply starts its own undo history, while the student's chosen view stays open.
function CircuitPanel({
  replyId,
  view,
  onViewChange,
  ...props
}: CircuitProps & { replyId: string; view?: ViewMode; onViewChange: (mode: ViewMode) => void }) {
  const [presentation, setPresentation] = useState<Omit<Presentation, 'view'>>({
    zoom: 1,
    markerView: view === 'schematic' ? 'schematic' : 'physical',
  })
  return (
    <Circuit
      key={replyId}
      {...props}
      presentation={{ ...presentation, view, zoom: props.overview ? 1 : presentation.zoom }}
      updatePresentation={({ view: nextView, ...changes }) => {
        if (nextView) {
          onViewChange(nextView)
        }
        setPresentation(current => ({ ...current, ...changes }))
      }}
    />
  )
}

export function CircuitCanvas({
  sessionId,
  annotationFooter,
  workspace,
  replyId,
  centerDrawing,
  schematic = false,
  onAsk,
  onOpenRealLab,
}: {
  sessionId: string | null
  annotationFooter: HTMLElement | null
  workspace?: Workspace
  replyId: string
  centerDrawing: boolean
  schematic?: boolean
  onAsk: () => void
  onOpenRealLab?: () => void
}) {
  const blank = useMemo(emptyWorkspace, [])
  const [notesByGraph, setGraphNotes] = useState<GraphNotes>(() => new Map())
  const displayed = workspace ?? blank
  const multi = displayed.graphs.length > 1
  const [chosenView, setChosenView] = useState<ViewMode>()
  const view = chosenView ?? (schematic ? 'schematic' : multi ? 'physical' : undefined)
  const [scopeState, setScopeState] = useState<{
    key: string
    scope: 'all' | number
  }>({ key: `${replyId}:${displayed.graphs.length}`, scope: 'all' })
  const scopeKey = `${replyId}:${displayed.graphs.length}`
  const scope = scopeState.key === scopeKey ? scopeState.scope : 'all'
  const indices =
    multi && typeof scope === 'number' && scope >= 0 && scope < displayed.graphs.length
      ? [scope]
      : displayed.graphs.map((_, index) => index)
  const overview = indices.length > 1 && view !== 'compare'
  function selectScope(next: 'all' | number) {
    if (typeof next === 'number' && workspace && workspace.active !== next) {
      saveCanvasEdit(sessionId, editGraph(workspace, next, workspace.graphs[next]), workspace)
    }
    setScopeState({ key: scopeKey, scope: next })
  }
  return (
    <>
      {multi && (
        <div className={styles.multiBar} data-canvas-tools="">
          <nav className={styles.scopeButtons} aria-label="多电路切换">
            <button type="button" aria-pressed={scope === 'all'} onClick={() => selectScope('all')}>
              全部显示 ({displayed.graphs.length})
            </button>
            {displayed.graphs.map((g, i) => (
              <button key={i} type="button" aria-pressed={scope === i} onClick={() => selectScope(i)}>
                {i + 1}. {g.title}
              </button>
            ))}
          </nav>
          {scope === 'all' && view && <ViewSwitch view={view} onChange={setChosenView} />}
        </div>
      )}
      <div className={styles.panels} data-option-grid={overview || undefined}>
        {indices.map((index) => (
          <CircuitPanel
            key={index}
            replyId={replyId}
            centerDrawing={centerDrawing}
            view={view}
            onViewChange={setChosenView}
            overview={overview}
            openOption={multi && scope === 'all' ? () => selectScope(index) : undefined}
            onAsk={onAsk}
            onOpenRealLab={onOpenRealLab}
            sessionId={sessionId}
            annotationFooter={annotationFooter}
            setGraphNotes={setGraphNotes}
            workspace={displayed}
            initialDrawing={!workspace}
            index={index}
          />
        ))}
      </div>
      {workspace && annotationFooter && createPortal(
        <CanvasAnnotations notesByGraph={notesByGraph} indices={indices} graphs={displayed.graphs} />,
        annotationFooter
      )}
    </>
  )
}
