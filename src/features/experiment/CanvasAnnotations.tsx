import { useLayoutEffect, type Dispatch, type SetStateAction } from 'react'
import { useIsMobile } from '../../app/viewport.js'
import type { CircuitGraph } from './editorGraph.js'
import styles from './CircuitCanvas.module.css'
import ui from './Editor.module.css'

type Note = { text: string; change?: boolean }
export type GraphNotes = ReadonlyMap<number, Note[]>
export type SetGraphNotes = Dispatch<SetStateAction<GraphNotes>>

export function useGraphNotes(
  setNotes: SetGraphNotes,
  index: number,
  visible: boolean,
  {
    changed,
    removed,
    arrows,
    crossed,
    schematic,
    steady,
    crowded,
    feedback,
  }: {
    changed: boolean
    removed: string
    arrows: boolean
    crossed: boolean
    schematic: string
    steady: boolean
    crowded: boolean
    feedback: string
  }
) {
  const isMobile = useIsMobile()
  useLayoutEffect(() => {
    if (!visible) {
      return
    }
    const notes: Note[] = []
    if (changed) {
      notes.push({ text: '紫色标出本次修改。', change: true })
    }
    if (removed) {
      notes.push({ text: '已移除 ' + removed + '。', change: true })
    }
    if (arrows && !isMobile) {
      notes.push({ text: '箭头表示电流方向。' })
    }
    if (crossed && !isMobile) {
      notes.push({ text: '电路图跨线处留隙，两条导线各自通过。' })
    }
    if (schematic) {
      notes.push({ text: schematic + ' 所在回路仅检查接线，动态现象按题设分析。' })
    }
    if (steady) {
      notes.push({ text: '按直流稳态判断：电容充电完毕，理想线圈忽略绕组电阻。' })
    }
    if (crowded) {
      notes.push({ text: '此处接线空间不足，请拉开元件或接线点以看清走线。' })
    }
    if (feedback) {
      for (const sentence of feedback.split(/(?<=[。！？])(?![。！？])/u)) {
        const text = sentence.trim()
        if (text) {
          notes.push({ text })
        }
      }
    } else if (!isMobile) {
      notes.push(
        { text: '点两个端子连线，点元件切换开关或设置参数。' },
        { text: '点导线可查看状态、加节点或删除导线。' },
        { text: '将未接线元件拖到高亮导线上，松手即可接入。' }
      )
    }
    setNotes((previous) => new Map(previous).set(index, notes))
    return () =>
      setNotes((previous) => {
        const next = new Map(previous)
        next.delete(index)
        return next
      })
  }, [
    setNotes,
    index,
    visible,
    isMobile,
    changed,
    removed,
    arrows,
    crossed,
    schematic,
    steady,
    crowded,
    feedback,
  ])
}

export function CanvasAnnotations({
  notesByGraph,
  indices,
  graphs,
}: {
  notesByGraph: GraphNotes
  indices: number[]
  graphs: CircuitGraph[]
}) {
  const byText = new Map<string, { note: Note; owners: number[] }>()
  for (const index of indices) {
    for (const note of notesByGraph.get(index) ?? []) {
      const entry = byText.get(note.text)
      if (entry) {
        if (entry.owners.at(-1) !== index) {
          entry.owners.push(index)
        }
      } else {
        byText.set(note.text, { note, owners: [index] })
      }
    }
  }
  // Group sentences that apply to the same diagrams so their titles are spoken only once.
  const rows = new Map<string, { owners: number[]; notes: Note[] }>()
  for (const { note, owners } of byText.values()) {
    const key = owners.join(',')
    const row = rows.get(key)
    if (row) {
      row.notes.push(note)
    } else {
      rows.set(key, { owners, notes: [note] })
    }
  }
  return [...rows]
    .sort(([, a], [, b]) => b.owners.length - a.owners.length)
    .map(([key, row]) => {
      const label =
        graphs.length > 1 && (indices.length === 1 || row.owners.length < indices.length)
      return (
        <div key={key} className={`${ui.hint} ${styles.annotation}`} role="status">
          {label && <strong>{row.owners.map((index) => graphs[index].title).join('、')}　</strong>}
          {row.notes.map((note) => (
            <span key={note.text} className={note.change ? ui.changeKey : undefined}>
              {note.text}{' '}
            </span>
          ))}
        </div>
      )
    })
}
