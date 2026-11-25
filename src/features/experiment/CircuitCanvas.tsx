import { useId, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { saveCanvasEdit } from '../../services/chat/store.js'
import { getDraft, setDraftText } from '../../services/chat/drafts.js'
import { showToast } from '../../components/base/toastState.js'
import { CircuitSymbol } from './CircuitSymbols.js'
import { VIEW_WIDTH, VIEW_GAP, type Point } from './board.js'
import { diagramOnly, isTeachingPart } from './teachingParts.js'
import {
  applyEdits,
  editGraph,
  editablePosition,
  isSupply,
  terminals,
  pairKey,
  type CircuitGraph,
  type Edit,
  type Piece,
  type Workspace,
} from './editorGraph.js'
import { inspectCircuit } from './inspectCircuit.js'
import { routeCircuit } from './wireRoute.js'
import { positionFaultNote } from './faultNoteLayout.js'
import { addToCanvas, paletteType, readDropped } from './PartPalette.js'
import styles from './CircuitCanvas.module.css'
import ui from './Editor.module.css'

const width = 2 * VIEW_WIDTH + VIEW_GAP
const shift = VIEW_WIDTH + VIEW_GAP
type Selection = { type: 'part'; id: string } | { type: 'wire'; from: string; to: string }
function coords(svg: SVGSVGElement, x: number, y: number): Point {
  const matrix = svg.getScreenCTM()
  if (!matrix) {
    throw new Error('无法读取画布坐标')
  }
  return new DOMPoint(x, y).matrixTransform(matrix.inverse())
}
function Circuit({
  sessionId,
  workspace,
  index,
}: {
  sessionId: string
  workspace: Workspace
  index: number
}) {
  const graph = workspace.graphs[index]
  const schematicStudy = diagramOnly(graph.parts)
  const initial = useRef(graph)
  const [selected, select] = useState<Selection>()
  const [startPin, setStartPin] = useState<string>()
  const [preview, setPreview] = useState<{ id: string; point: Point }>()
  const [undo, setUndo] = useState<CircuitGraph[]>([])
  const [feedback, setFeedback] = useState('')
  const [drop, setDrop] = useState(false)
  const [hiddenFault, setHiddenFault] = useState<string>()
  const noteId = useId()
  const activeMarker = useRef<SVGGElement>(null)
  const sceneRef = useRef<SVGSVGElement>(null)
  const noteRef = useRef<HTMLElement>(null)
  const leaderRef = useRef<SVGLineElement>(null)
  const viewportRef = useRef<HTMLDivElement>(null)
  const drag = useRef<{
    id: string
    origin: Point
    start: Point
    pointer: number
    moved: boolean
  }>()
  const ignoreClick = useRef(false)
  const { live, findings } = useMemo(() => inspectCircuit(graph), [graph])
  const parts = preview
    ? graph.parts.map((p) => (p.id === preview.id ? { ...p, ...preview.point } : p))
    : graph.parts
  const height = Math.max(310, ...parts.map((p) => p.y + 85))
  const { pins, routes, crowded } = useMemo(
    () => routeCircuit(parts, graph.wires, height),
    [parts, graph.wires, height]
  )
  const focus = findings.find((f) => f.id === graph.focus) ?? findings[0]
  const noteOpen = graph.checked && focus && hiddenFault !== focus.id
  const explanation = graph.explanation?.fault === focus?.id ? graph.explanation : undefined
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
      positionFaultNote(scene, card, marker, leader, routes, shift, viewport, surface)
    layout()
    let frame = 0
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(layout)
    })
    observer.observe(scene)
    observer.observe(card)
    observer.observe(viewport, { box: 'border-box' })
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
      surface.style.removeProperty('padding-top')
      surface.style.removeProperty('padding-bottom')
    }
  }, [noteOpen, focus, explanation, routes])
  function commit(next: CircuitGraph, record = true) {
    saveCanvasEdit(sessionId, editGraph(workspace, index, next), workspace)
    if (record) {
      setUndo((stack) => [...stack.slice(-24), graph])
    }
    setFeedback('')
  }
  function change(edits: Edit[]) {
    try {
      commit(applyEdits(graph, edits))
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
    const point = editablePosition({ x: gesture.origin.x + dx, y: gesture.origin.y + dy })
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
    if (p.kind === 'switch' || p.kind === 'lamp' || p.kind === 'changeover') {
      change([{ op: 'set', id: p.id, closed: !p.closed }])
    }
  }
  const degree = new Map<string, number>()
  for (const pin of graph.wires.flat()) {
    degree.set(pin, (degree.get(pin) ?? 0) + 1)
  }
  const stamp = (id: string) => {
    setHiddenFault(undefined)
    commit({ ...graph, checked: true, focus: id }, false)
    setStartPin(undefined)
  }
  return (
    <section
      className={styles.circuit}
      aria-label={graph.title}
      data-editing={workspace.active === index}
      onKeyDown={(e) => {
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
          <button disabled={!selected} onClick={remove}>
            删除所选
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
            onClick={() => {
              commit({
                ...graph,
                parts: graph.parts.map((p) => {
                  const orig = initial.current.parts.find((o) => o.id === p.id)
                  return {
                    ...p,
                    x: orig?.x ?? p.x,
                    y: orig?.y ?? p.y,
                    closed: orig?.closed ?? p.kind !== 'switch',
                  }
                }),
                checked: false,
                focus: undefined,
                explanation: undefined,
              })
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
              if (!findings.length) {
                setFeedback(
                  schematicStudy
                    ? '已核对接线端。此图用于分析接法，数值和动态过程需按题设判断。'
                    : '当前接线可形成工作通路。'
                )
              }
            }}
          >
            检查接线
          </button>
        </div>
      </header>
      <div className={styles.viewport} ref={viewportRef}>
        <div className={ui.surface} data-drop={drop} style={{ minHeight: 0 }}>
          {noteOpen && (
            <svg className={ui.noteLeader} aria-hidden="true">
              <line ref={leaderRef} />
            </svg>
          )}
          <svg
            ref={sceneRef}
            className={styles.scene}
            viewBox={`0 0 ${width} ${height}`}
            role="group"
            aria-label="实物图与电路图对照"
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
              try {
                addToCanvas(
                  sessionId,
                  workspace,
                  kind,
                  { x: pt.x > VIEW_WIDTH ? pt.x - shift : pt.x, y: pt.y },
                  index
                )
              } catch (err) {
                showToast(String(err))
              }
            }}
          >
            {[true, false].map((physical) => (
              <g
                key={String(physical)}
                role="group"
                aria-label={physical ? '实物图' : '电路图'}
                transform={`translate(${physical ? 0 : shift} 0)`}
              >
                <text className={styles.viewTitle} x="30" y="23">
                  {physical ? '实物图' : '电路图'}
                </text>
                {!physical &&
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
                  const chosen =
                    selected?.type === 'wire' && pairKey(selected.from, selected.to) === key
                  return (
                    <g
                      key={key}
                      tabIndex={0}
                      role="button"
                      aria-label={'导线 ' + a + ' 到 ' + b}
                      aria-pressed={chosen}
                      className={ui.wire}
                      data-live={live.has(key)}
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
                      <path d={routes[i].full} stroke="transparent" strokeWidth="13" />
                      <path d={routes[i].visible} className={ui.line} />
                    </g>
                  )
                })}
                {parts.map((p) => {
                  const junction = p.kind === 'junction',
                    active = live.has(p.id),
                    state =
                      p.kind === 'switch'
                        ? p.closed
                          ? '闭合'
                          : '断开'
                        : p.kind === 'changeover'
                          ? p.closed
                            ? '接 b'
                            : '接 c'
                          : schematicStudy
                            ? ''
                            : p.kind === 'lamp'
                              ? !p.closed
                                ? '已取下'
                                : active
                                  ? '亮'
                                  : '灭'
                              : isSupply(p) || junction
                                ? ''
                                : active
                                  ? '通电'
                                  : '未通电'
                  const chosen = selected?.type === 'part' && selected.id === p.id
                  const name = [p.name.includes(p.id) ? p.name : p.name + ' ' + p.id, state]
                    .filter(Boolean)
                    .join(' · ')
                  const symbol = p.id.replace(/[0-9]/g, (n) => '₀₁₂₃₄₅₆₇₈₉'[Number(n)])
                  return (
                    <g key={p.id} transform={`translate(${p.x} ${p.y})`} className={ui.component}>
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
                          data-active={active}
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
                                  x:
                                    p.x +
                                    (e.key === 'ArrowLeft' ? -5 : e.key === 'ArrowRight' ? 5 : 0),
                                  y:
                                    p.y +
                                    (e.key === 'ArrowUp' ? -5 : e.key === 'ArrowDown' ? 5 : 0),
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
                            y="-30"
                            width="66"
                            height="74"
                            rx="5"
                          />
                          <CircuitSymbol
                            part={{ ...p, kind: p.kind, index: 0 }}
                            physical={physical}
                            closed={p.closed}
                            active={active}
                          />
                          <text className={styles.partLabel} y="42">
                            {physical
                              ? name
                              : p.kind === 'switch' || p.kind === 'lamp' || isTeachingPart(p.kind)
                                ? symbol
                                : isSupply(p)
                                  ? p.name
                                  : state}
                          </text>
                        </g>
                      )}
                      {terminals(p).map((pin) => {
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
                            data-joined={(degree.get(pin) ?? 0) > 0}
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
                            <circle cx={x} r={junction ? 9 : 8} fill="transparent" />
                            <circle className={ui.socket} cx={x} r={junction ? 3.4 : 3.6} />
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
                {!physical &&
                  graph.checked &&
                  findings.map((f, i) => {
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
                        ref={f.id === focus?.id ? activeMarker : undefined}
                        data-note-obstacle=""
                        aria-expanded={Boolean(noteOpen && f.id === focus?.id)}
                        aria-controls={noteOpen && f.id === focus?.id ? noteId : undefined}
                        className={ui.marker}
                        transform={`translate(${p.x + 12} ${p.y - 16 - findings.slice(0, i).filter((prev) => prev.pin === f.pin).length * 18})`}
                        onClick={() => stamp(f.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            stamp(f.id)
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
              {explanation ? (
                <>
                  <p>{explanation.reason}</p>
                  <p>
                    <b>改法</b> {explanation.correction}
                  </p>
                </>
              ) : (
                <button
                  onClick={() => {
                    stamp(focus.id)
                    if (!getDraft(sessionId).text.trim()) {
                      setDraftText(
                        sessionId,
                        `标注 ${findings.indexOf(focus) + 1}（${focus.pin}）为什么会出现“${focus.title}”？应该怎么接？`
                      )
                    }
                    document.querySelector<HTMLTextAreaElement>('textarea')?.focus()
                  }}
                >
                  在对话框问 AI ↗
                </button>
              )}
            </aside>
          )}
        </div>
      </div>
      <div className={ui.hint} role="status">
        {routes.some((r) => r.full !== r.visible) && <span>跨线处留隙，两条导线各自通过。 </span>}
        {schematicStudy && <span>教学原理图 · 可编辑接线，仪表读数和动态过程需按题设分析。 </span>}
        {crowded && <span>此处接线空间不足，请拉开元件或接线点以看清走线。 </span>}
        {feedback ||
          (startPin
            ? '已选 ' + startPin + '，请点另一个端子完成连线。'
            : '点两个端子连线。选中导线后可删除，点击开关可通断。')}
        {startPin && <button onClick={() => setStartPin(undefined)}>取消接线</button>}
      </div>
    </section>
  )
}

export function CircuitCanvas({
  sessionId,
  workspace,
}: {
  sessionId: string
  workspace: Workspace
}) {
  return workspace.graphs.map((_, index) => (
    <Circuit key={index} sessionId={sessionId} workspace={workspace} index={index} />
  ))
}
