import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseEnv, promisify } from 'node:util'
import { rspack } from '@rspack/core'

process.env.NODE_ENV = 'production'
const { createConfig } = await import('../rspack.config.ts')
const root = fileURLToPath(new URL('../', import.meta.url))
process.chdir(root)
const htmlName = '循图问电.html'

async function compile(config) {
  const compiler = rspack(config)
  try {
    const stats = await promisify(compiler.run.bind(compiler))()
    if (stats.hasErrors()) throw new Error(stats.toString({ all: false, errors: true }))
  } finally {
    await promisify(compiler.close.bind(compiler))()
  }
}

function makePage(assets) {
  const one = (ext) => {
    const matching = assets.filter(({ name }) => name.endsWith(ext))
    assert.equal(matching.length, 1, '单文件构建需要恰好一个 ' + ext)
    return matching[0]
  }
  const js = one('.js'), css = one('.css'), template = one('.html')
  const notices = assets.filter(({ name }) => /licen[sc]e/i.test(name))
  const embedded = new Set([js, css, template, ...notices])
  assert.deepEqual(assets.filter((a) => !embedded.has(a)).map((a) => a.name), [], '存在未嵌入的资源')
  const source = (asset) => asset.source.source().toString()
  const scriptTag = /<script\b[^>]*src="[^"]+\.js"[^>]*><\/script>/i
  const cssTag = /<link\b[^>]*href="[^"]+\.css"[^>]*>/i
  const html = source(template)
  assert(scriptTag.test(html) && cssTag.test(html) && html.includes('</body>'))
  assert(!/<\/style/i.test(source(css)))
  const escapeScript = (s) => s.replace(/<\/script/gi, '<\\/script')
  const licenses = escapeScript(notices.map(source).join('\n'))
  const scripts = '<script type="text/plain" id="licenses">' + licenses + '</script>\n<script>' +
    escapeScript(source(js)) + '</script>\n</body>'
  return html.replace(cssTag, () => '<style>' + source(css) + '</style>')
    .replace(scriptTag, '').replace('</body>', () => scripts).replaceAll('\r\n', '\n')
}

function savePage(path, page) {
  if (existsSync(path) && readFileSync(path).equals(page)) return
  const temp = path + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(temp, page, { flag: 'wx' })
    renameSync(temp, path)
  } finally {
    rmSync(temp, { force: true })
  }
}

if (!process.argv.includes('--standalone')) await compile(createConfig())
const config = createConfig({ standalone: true })
config.optimization = { splitChunks: false, runtimeChunk: false }
let page
config.plugins.push(new rspack.optimize.LimitChunkCountPlugin({ maxChunks: 1 }), {
  apply(compiler) {
    compiler.hooks.shouldEmit.tap('StandaloneHtml', (compilation) => {
      if (!compilation.errors.length) page = Buffer.from(makePage(compilation.getAssets()))
      return false
    })
  },
})
await compile(config)
assert(page, '单文件构建没有生成 HTML')
const destinations = new Set([resolve(root, htmlName)])
if (existsSync('.env.standalone')) {
  const { HTML_COPY_PATH } = parseEnv(readFileSync('.env.standalone', 'utf8'))
  assert(HTML_COPY_PATH && isAbsolute(HTML_COPY_PATH), 'HTML_COPY_PATH 必须为绝对路径')
  destinations.add(resolve(HTML_COPY_PATH))
}
for (const path of destinations) savePage(path, page)
console.log('已生成 ' + [...destinations].join('、') + '（' + page.length + ' 字节）')
