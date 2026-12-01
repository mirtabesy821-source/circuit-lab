import { useId, useRef, useState } from 'react'
import { CircuitSymbol } from './CircuitSymbols.js'
import {
  applyEdits,
  editGraph,
  emptyWorkspace,
  nextId,
  partNames,
  type Kind,
  type Workspace,
} from './editorGraph.js'
import { saveCanvasEdit } from '../../services/chat/store.js'
import { showToast } from '../../components/base/toastState.js'
import { useDismiss } from '../../components/base/anchored.js'
import type { Point } from './board.js'
import { teachingNames, type TeachingKind } from './teachingParts.js'
import { usesBenchSupply } from './partParams.js'
import styles from './Editor.module.css'

export const paletteType = 'application/x-circuit-lab-part'
export function addToCanvas(
  sessionId: string | null,
  workspace: Workspace | undefined,
  kind: Kind,
  point?: Point,
  index?: number
) {
  const base = workspace ?? emptyWorkspace(),
    i = index ?? base.active,
    graph = base.graphs[i]
  let position = point
  if (!position) {
    for (let y = 95; !position && y <= 1120; y += 90) {
      for (const x of [104, 234, 364]) {
        if (graph.parts.every((p) => Math.abs(p.x - x) > 95 || Math.abs(p.y - y) > 65)) {
          position = { x, y }
          break
        }
      }
    }
  }
  if (!position) {
    throw new Error('请拖动元件到想放置的位置')
  }
  const part = nextId(graph.parts, kind)
  const next = applyEdits(graph, [{ op: 'add', kind, id: part, ...position }])
  saveCanvasEdit(sessionId, editGraph(base, i, next), workspace)
}
export function readDropped(data: DataTransfer): Kind | undefined {
  const value = data.getData(paletteType)
  if (Object.hasOwn(partNames, value)) {
    return value as Kind
  }
  return undefined
}
export function PartPalette({
  sessionId,
  workspace,
  disabled,
}: {
  sessionId: string | null
  workspace?: Workspace
  disabled: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  const [dragging, setDragging] = useState(false)
  const trayId = useId()
  const paletteRef = useRef<HTMLElement>(null)
  const toggleRef = useRef<HTMLButtonElement>(null)
  const close = () => {
    if (paletteRef.current?.contains(document.activeElement)) {
      toggleRef.current?.focus()
    }
    setExpanded(false)
  }
  useDismiss(expanded, [paletteRef], close)
  const benchSupply = usesBenchSupply({ kind: 'cell' }, workspace?.graphs[workspace.active].parts ?? [])
  const label = (kind: Kind) => kind === 'cell' && benchSupply ? '直流电源' : partNames[kind]
  const group = (kinds: Kind[]) => (
    <div className={styles.tiles}>
      {kinds.map((kind) => (
        <button
          type="button"
          key={kind}
          draggable={!disabled}
          disabled={disabled}
          aria-label={'添加' + label(kind)}
          onDragStart={(e) => {
            e.dataTransfer.setData(paletteType, kind)
            e.dataTransfer.effectAllowed = 'copy'
          }}
          onDrag={() => setDragging(true)}
          onDragEnd={(e) => {
            setDragging(false)
            if (e.dataTransfer.dropEffect === 'copy') {
              close()
            }
          }}
          onClick={() => {
            try {
              addToCanvas(sessionId, workspace, kind)
              close()
            } catch (e) {
              showToast(String(e))
            }
          }}
        >
          <svg
            viewBox={kind === 'rheostat' ? '-42 -48 84 64' : '-42 -28 84 56'}
            aria-hidden="true"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.6"
          >
            {kind === 'junction' ? (
              <path d="M-26 0 H26 M0 0 V20 M0 -4 a4 4 0 1 0 .1 0" />
            ) : (
              <CircuitSymbol
                part={{ id: 'preview', kind, name: partNames[kind], index: 0 }}
                benchSupply={benchSupply}
                physical={kind in { microwave: 1, fridge: 1, tv: 1, washer: 1, fan: 1 }}
                closed={false}
                active={false}
              />
            )}
          </svg>
          <span>{label(kind)}</span>
        </button>
      ))}
    </div>
  )
  return (
    <section
      className={styles.palette}
      aria-label="元件栏"
      ref={paletteRef}
      onBlur={(e) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) {
          setExpanded(false)
        }
      }}
    >
      <button
        ref={toggleRef}
        className={styles.paletteToggle}
        type="button"
        aria-expanded={expanded}
        aria-controls={trayId}
        onClick={() => setExpanded(!expanded)}
      >
        <svg width={14} height={14} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M8 3v10M3 8h10"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </svg>
        <span>添加元件</span>
      </button>
      <div id={trayId} className={styles.tray} hidden={!expanded} data-dragging={dragging}>
        {group(['cell', 'switch', 'lamp', 'junction', 'ac'])}
        <details>
          <summary>实验元件与仪表</summary>
          {group(Object.keys(teachingNames) as TeachingKind[])}
        </details>
        <details>
          <summary>家用电器</summary>
          {group(['microwave', 'fridge', 'tv', 'fan', 'washer'])}
        </details>
        <p>拖入画布，或点选添加。</p>
      </div>
    </section>
  )
}
