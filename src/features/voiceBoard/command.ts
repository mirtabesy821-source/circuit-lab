import { markChanges, type Workspace, type Piece } from '../experiment/editorGraph.js'

/** Ask before resolving a singular reference to any of several matching components. */
export function voiceCandidates(text: string, workspace: Workspace): Piece[] {
  const parts = workspace.graphs[workspace.active].parts.filter((p) => p.kind !== 'junction')
  const normalized = text.normalize('NFKC').toUpperCase()
  if (
    parts.some((p) =>
      new RegExp(`(^|[^A-Z0-9_])${p.id.toUpperCase()}(?![A-Z0-9_])`).test(normalized)
    )
  ) {
    return []
  }
  if (/全部|所有|每个|两个|两只|两盏|分别|都|添加|加一|增加|新建|画一个/.test(text)) {
    return []
  }
  const kind = /灯|亮/.test(text)
    ? 'lamp'
    : /开关/.test(text)
      ? 'switch'
      : /电池|电源/.test(text)
        ? 'cell'
        : undefined
  const candidates = kind
    ? parts.filter((p) => p.kind === kind)
    : /这个|那个|它|这只|那只|这盏|那盏/.test(text)
      ? parts
      : []
  return candidates.length > 1 ? candidates : []
}

/** A voice transaction may only edit the active circuit; never replace the whole worksheet. */
export function finishVoiceWorkspace(before: Workspace, after: Workspace): Workspace {
  if (
    after.graphs.length !== before.graphs.length ||
    after.active !== before.active ||
    after.graphs.some(
      (g, i) => i !== before.active && JSON.stringify(g) !== JSON.stringify(before.graphs[i])
    )
  ) {
    throw new Error('语音指令只能修改当前电路，请先选择要编辑的图。')
  }
  const previous = { ...before.graphs[before.active], changes: undefined }
  const current = { ...after.graphs[after.active], changes: undefined }
  if (JSON.stringify(previous) === JSON.stringify(current)) {
    throw new Error('本句没有改变电路，请说清楚要修改什么。')
  }
  return {
    ...after,
    graphs: after.graphs.map((g, i) =>
      i === before.active ? markChanges(before.graphs[i], g) : g
    ),
  }
}

export const voiceCommandRule =
  '本轮是 USB 语音改图。仅使用 edit_circuit 修改当前 activeIndex 的电路，保留其他图。一次可执行多个明确修改，改动由客户端整句提交。指代不清、目标不存在或接法不明确时必须先提问，不得猜测、不得先改一部分。需要澄清时只输出 circuit 代码块 {"action":"clarify","question":"具体问题"}。完成后只陈述结果，不反问。不要新建或替换整张图，不以代码块代替 edit_circuit 工具。'
