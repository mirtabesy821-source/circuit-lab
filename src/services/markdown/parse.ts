import type { Node as MdAstNode, Nodes, Parent, RootContent, Root, Text } from 'mdast'
import { findAndReplace } from 'mdast-util-find-and-replace'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { gfmFromMarkdown } from 'mdast-util-gfm'
import { mathFromMarkdown } from 'mdast-util-math'
import { gfm } from 'micromark-extension-gfm'
import { math } from 'micromark-extension-llm-math'
import type { Source } from '../chat/view.js'
import { normalizeMarkdownInput } from './callouts.js'

/** 正文里的 [citation:N]，已换成对应来源 */
export interface CitationNode extends MdAstNode {
  type: 'citation'
  source: Source
}

declare module 'mdast' {
  interface RootContentMap {
    citation: CitationNode
  }

  interface PhrasingContentMap {
    citation: CitationNode
  }
}

const text = (value: string): Text => ({ type: 'text', value })

/**
 * 解析正文，并把渲染器不单独处理的节点提前换掉，渲染时无需再读原文：
 * - 传入 sources 时，[citation:N] 换成角标节点，找不到来源的直接去掉
 * - disableLink 时链接只保留文字
 * - 删除线保留原样的 ~ 定界符，脚注、引用式链接与定义显示原文
 */
export function toMdAst(
  input: string,
  { sources, disableLink }: { sources: Source[] | undefined; disableLink: boolean }
): Root {
  const normalized = normalizeMarkdownInput(input)
  const ast = fromMarkdown(normalized, {
    extensions: [
      // codeIndented 语法导致有前导空格的列表无法正常渲染
      { ...gfm(), disable: { null: ['codeIndented'] } },
      math({ singleDollarTextMath: true }),
    ],
    mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
  })
  if (sources) {
    const sourcesByIndex = new Map(sources.map((source) => [source.index, source]))
    findAndReplace(
      ast,
      [
        /\[citation:(\d+)\]/g,
        (_: string, index: string): CitationNode | '' => {
          const source = sourcesByIndex.get(Number(index))
          return source ? { type: 'citation', source } : ''
        },
      ],
      { ignore: ['linkReference'] }
    )
  }
  const raw = (node: Nodes) =>
    normalized.slice(node.position?.start.offset, node.position?.end.offset)
  // 将因中文标点紧贴而未被 CommonMark 解析的 **加粗** 转为 strong 节点，并清理残留 **
  const repairBoldText = (value: string): Nodes[] => {
    if (!value.includes('**')) {
      return [text(value)]
    }
    const out: Nodes[] = []
    let cursor = 0
    for (const match of value.matchAll(/\*\*([^*\n]+?)\*\*/g)) {
      const start = match.index ?? 0
      if (start > cursor) {
        const before = value.slice(cursor, start).replace(/\*\*/g, '')
        if (before) {
          out.push(text(before))
        }
      }
      out.push({ type: 'strong', children: [text(match[1])] })
      cursor = start + match[0].length
    }
    if (cursor < value.length) {
      const tail = value.slice(cursor).replace(/\*\*/g, '')
      if (tail) {
        out.push(text(tail))
      }
    }
    return out.length ? out : [text('')]
  }
  // 先处理子节点，再按需把当前节点换成若干节点
  const simplify = (node: Nodes): Nodes[] => {
    if ('children' in node) {
      ;(node as Parent).children = node.children.flatMap(simplify) as RootContent[]
    }
    switch (node.type) {
      case 'text':
        return repairBoldText(node.value)
      case 'link':
        return disableLink ? node.children : [node]
      case 'delete':
        return [node]
      case 'footnoteReference':
      case 'imageReference':
      case 'linkReference':
        return [text(raw(node))]
      case 'footnoteDefinition':
      case 'definition':
        return [{ type: 'paragraph', children: [text(raw(node))] }]
      default:
        return [node]
    }
  }
  simplify(ast)
  return ast
}
