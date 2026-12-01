import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

const sourceRoot = new URL('../src/', import.meta.url).href
const resolver = registerHooks({
  resolve(id, context, next) {
    if (context.parentURL?.startsWith(sourceRoot) && id.startsWith('.') && id.endsWith('.js')) {
      return next(id.slice(0, -3) + '.ts', context)
    }
    return next(id, context)
  },
})
const { classifyCalloutText, normalizeMarkdownInput } =
  await import('../src/services/markdown/callouts.ts')
const { toMdAst } = await import('../src/services/markdown/parse.ts')
resolver.deregister()

function collectTextNodes(node, out = []) {
  if (!node || typeof node !== 'object') {
    return out
  }
  if (node.type === 'text') {
    out.push(node.value)
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      collectTextNodes(child, out)
    }
  }
  return out
}

function collectStrongNodes(node, out = []) {
  if (!node || typeof node !== 'object') {
    return out
  }
  if (node.type === 'strong') {
    out.push(collectTextNodes(node).join(''))
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      collectStrongNodes(child, out)
    }
  }
  return out
}

test('toMdAst removes raw bold asterisks adjacent to Chinese text, fixes spaceless headings and preserves math/code', () => {
  const sample = [
    '###解题思路',
    '',
    '- **依据：**在串联电路中电流处处相等，功率公式为 $P = I^2 R$。',
    '- ~~错误写法~~与未闭合的 **加粗前缀',
    '',
    '```js',
    'const keep = "**not-bold**" // ###keep',
    '```',
  ].join('\n')

  const ast = toMdAst(sample, { sources: undefined, disableLink: false })
  assert.equal(ast.children[0].type, 'heading')
  assert.equal(ast.children[0].depth, 3)

  const strongs = collectStrongNodes(ast)
  assert.ok(strongs.includes('依据：'), 'CJK-adjacent **依据：** becomes a strong node')

  const texts = collectTextNodes(ast)
  for (const t of texts) {
    assert.ok(!t.includes('**'), `unexpected raw ** in text node: ${t}`)
    assert.ok(!t.includes('###'), `unexpected raw ### in text node: ${t}`)
    assert.ok(!t.includes('~~'), `unexpected raw ~~ in text node: ${t}`)
  }

  const code = ast.children.find((n) => n.type === 'code')
  assert.ok(code && code.value.includes('**not-bold**') && code.value.includes('###keep'))
  assert.ok(normalizeMarkdownInput('$$\nx=1\n$$').includes('$$'))
})

test('old option explanations keep their numbers, emphasize verdicts and preserve inline formulas', () => {
  const ast = toMdAst('答案是 A（只有①③正确）。\n① 电流与水流相似 —— 正确。见 $I$。\n② 开关类似水轮机 —— 错误。\n\n`① —— 正确`', { disableLink: false })
  assert.equal(ast.children.length, 4)
  assert.deepEqual(collectStrongNodes(ast.children[1]), ['①', '正确'])
  assert.deepEqual(collectStrongNodes(ast.children[2]), ['②', '错误'])
  assert.ok(ast.children[1].children.some((node) => node.type === 'inlineMath'))
  assert.equal(ast.children[3].children[0].value, '① —— 正确')
})

test('classifyCalloutText identifies mnemonic, warning and summary callouts accurately', () => {
  assert.deepEqual(classifyCalloutText('口诀：串联分压、并联分流。'), {
    kind: 'mnemonic',
    badge: '记忆口诀',
  })
  assert.deepEqual(classifyCalloutText('💡 记忆口诀：电流表串接，电压表并接。'), {
    kind: 'mnemonic',
    badge: '记忆口诀',
  })
  assert.deepEqual(classifyCalloutText('【易错点】不要把局部短接当成电源短路。'), {
    kind: 'warning',
    badge: '重点注意',
  })
  assert.deepEqual(classifyCalloutText('注意：闭合开关前滑片应移至阻值最大处。'), {
    kind: 'warning',
    badge: '重点注意',
  })
  assert.deepEqual(classifyCalloutText('总结：两灯并联时各支路互不影响。'), {
    kind: 'summary',
    badge: '核心总结',
  })
  assert.deepEqual(classifyCalloutText('核心结论：选项 C 正确。'), {
    kind: 'summary',
    badge: '核心总结',
  })
  assert.equal(classifyCalloutText('在串联电路中只有一条电流路径。'), null)
})
