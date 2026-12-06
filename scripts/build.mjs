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

const page = readFileSync(resolve(root, '循图问电-动态助手.html'))
if (!process.argv.includes('--standalone')) {
  await compile(createConfig())
  assert(readFileSync(resolve(root, 'dist/index.html')).equals(page), '站点首页与小路原页不一致')
}
const destinations = new Set([resolve(root, htmlName)])
if (existsSync('.env.standalone')) {
  const { HTML_COPY_PATH } = parseEnv(readFileSync('.env.standalone', 'utf8'))
  assert(HTML_COPY_PATH && isAbsolute(HTML_COPY_PATH), 'HTML_COPY_PATH 必须为绝对路径')
  destinations.add(resolve(HTML_COPY_PATH))
}
for (const path of destinations) savePage(path, page)
console.log('已生成 ' + [...destinations].join('、') + '（' + page.length + ' 字节）')
