const { readFileSync } = require('node:fs')
const { join } = require('node:path')

// 每个实例加载同一份可复用技能；缺失或损坏时不发布空规则。
const source = readFileSync(join(__dirname, 'SKILL.md'), 'utf8')
const instructions = /^---\r?\n[\s\S]*?\r?\n---\r?\n([\s\S]+)$/.exec(source)?.[1].trim()
if (!instructions) {
  throw new Error('绘图技能正文缺失')
}
const curriculum = readFileSync(join(__dirname, 'references', 'curriculum.md'), 'utf8').trim()
if (!curriculum) throw new Error('中学电学题型规则缺失')
const payload = JSON.stringify({ id: 'middle-school-circuits', protocol: 1, instructions: instructions + '\n\n' + curriculum })

exports.main = async (event) => {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
  }
  const method = event.httpMethod
  if (method === 'OPTIONS') {
    return { statusCode: 204, headers, body: '', isBase64Encoded: false }
  }
  if (method !== 'GET') {
    return {
      statusCode: 405,
      headers: { ...headers, Allow: 'GET, OPTIONS' },
      body: '',
      isBase64Encoded: false,
    }
  }
  return { statusCode: 200, headers, body: payload, isBase64Encoded: false }
}
