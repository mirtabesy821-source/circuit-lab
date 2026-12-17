import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { experiments } from '@rspack/core'

const root = new URL('../', import.meta.url)
const read = path => readFileSync(new URL(path, root), 'utf8').replaceAll('\r\n', '\n')
const source = new URL('src/', root).href
const resolver = registerHooks({
  resolve(id, context, next) {
    if (context.parentURL?.startsWith(source) && id.startsWith('.') && id.endsWith('.js')) {
      return next(id.slice(0, -3) + '.ts', context)
    }
    return next(id, context)
  },
})
const { quickExperiment } = await import('../src/features/experiment/quickExperiment.ts')
resolver.deregister()

// The original homepage has its own bundled React runtime. Share the UI and snapshot the initial circuits only.
const kinds = ['parallel', 'series', 'fault', 'slider', 'meter']
const samples = Object.fromEntries(kinds.map(kind => [kind, quickExperiment(kind)]))
const { code } = experiments.swc.transformSync(read('src/components/session/QuickStart.tsx'), {
  jsc: {
    parser: { syntax: 'typescript', tsx: true },
    transform: { react: { runtime: 'classic' } },
    target: 'es2022',
  },
  module: { type: 'commonjs' },
})
assert.doesNotMatch(code, /require\(|<\/script/i)
const path = '循图问电-动态助手.html'
const original = read(path)
let html = original
function embed(name, content) {
  const start = '/* quick-lab-' + name + ':start */'
  const end = '/* quick-lab-' + name + ':end */'
  const from = html.indexOf(start)
  const to = html.indexOf(end)
  assert(from >= 0 && to > from, '找不到首页实验区标记 ' + name)
  html = html.slice(0, from + start.length) + '\n' + content.trim() + '\n' + html.slice(to)
}
embed('css', read('src/components/session/quickStart.css'))
embed('ui', `const firstLab = ((React, inspect, exports) => {
${code}
const samples = ${JSON.stringify(samples)};
function start(kind) {
  const workspace = xiaoluTerminalLayout.settle(structuredClone(samples[kind]));
  return i8(null, workspace, undefined, workspace.graphs[0].title);
}
return { ...exports, inspect, start };
})(a, N, {});`)
if (process.argv.includes('--check')) {
  assert.equal(html === original, true, '首页实验区未同步，请运行 node scripts/sync-quick-experiments.mjs')
} else if (original !== html) {
  writeFileSync(new URL(path, root), html)
}
