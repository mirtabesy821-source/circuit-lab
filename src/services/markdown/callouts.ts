export type CalloutKind = 'mnemonic' | 'warning' | 'summary'

export type CalloutInfo = {
  kind: CalloutKind
  badge: string
}

/** Normalize common AI formatting quirks outside code fences and display math blocks. */
export function normalizeMarkdownInput(input: string): string {
  const lines = input.split(/\r?\n/)
  const out: string[] = []
  let inFence = false
  let fenceChar = ''
  let inMath = false
  for (const line of lines) {
    const trimmed = line.trimStart()
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/)
    if (!inMath && fenceMatch) {
      const marker = fenceMatch[1][0]
      if (!inFence) {
        inFence = true
        fenceChar = marker
      } else if (marker === fenceChar) {
        inFence = false
        fenceChar = ''
      }
      out.push(line)
      continue
    }
    if (!inFence && trimmed.startsWith('$$')) {
      if (trimmed === '$$' || !trimmed.slice(2).includes('$$')) {
        inMath = !inMath
      }
      out.push(line)
      continue
    }
    if (inFence || inMath) {
      out.push(line)
      continue
    }
    // Fix headings missing a space after hashes (e.g., "###总结" -> "### 总结").
    out.push(line.replace(/^(\s{0,3}#{1,6})([^\s#].*)$/, '$1 $2'))
  }
  return out.join('\n')
}

/** Classify a block's leading text into mnemonic, warning, or summary callout styles. */
export function classifyCalloutText(leadingText: string): CalloutInfo | null {
  const firstLine = leadingText.split(/\r?\n/, 1)[0] ?? ''
  const cleaned = firstLine
    .replace(/^(?:⚠️?|[\s>【[「『（(📌💡❗✅🔥⭐👉•·\-—])+/u, '')
    .trimStart()
  if (!cleaned) {
    return null
  }
  if (/^(记忆口诀|判断口诀|解题口诀|口诀|顺口溜|巧记|速记)(?:[：:\s】\]」』）)]|$)/u.test(cleaned)) {
    return { kind: 'mnemonic', badge: '记忆口诀' }
  }
  if (
    /^(特别注意|需要注意|注意事项|注意|易错点|易错提醒|常见误区|避坑提示|避坑|警示|切记|温馨提示|重要提示|提醒)(?:[：:\s】\]」』）)]|$)/u.test(
      cleaned
    )
  ) {
    return { kind: 'warning', badge: '重点注意' }
  }
  if (
    /^(要点总结|规律总结|答案总结|核心结论|解题结论|最终答案|归纳总结|总结|小结|归纳|结论)(?:[：:\s】\]」』）)]|$)/u.test(
      cleaned
    )
  ) {
    return { kind: 'summary', badge: '核心总结' }
  }
  return null
}
