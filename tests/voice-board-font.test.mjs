import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const board = new URL('../firmware/voice-board-3.5b/', import.meta.url)
const sketch = readFileSync(new URL('voice-board-3.5b.ino', board), 'utf8')

test('both board labels use a font with visible bitmaps for every displayed character', () => {
  const font = readFileSync(new URL('voice_board_font.c', board), 'utf8')
  const start = Number(font.match(/\.range_start = (\d+)/)[1])
  const offsets = font.match(/unicode_list_0\[\] = \{([^}]+)\}/)[1]
  const mapped = new Set([...offsets.matchAll(/0x([a-f\d]+)/gi)].map(([, offset]) => start + parseInt(offset, 16)))
  const glyphs = new Set()
  for (const match of font.matchAll(/\/\* U\+([0-9A-F]+) "[^"]*" \*\/\s*([\s\da-fx,]+)/gi)) {
    if ([...match[2].matchAll(/0x([a-f\d]+)/gi)].some(([, byte]) => parseInt(byte, 16) > 0)) {
      glyphs.add(parseInt(match[1], 16))
    }
  }
  for (const [, literal] of sketch.matchAll(/"([^"\n]*\p{Script=Han}[^"\n]*)"/gu)) {
    for (const char of literal.replaceAll('\\n', '')) {
      assert.ok(mapped.has(char.codePointAt(0)), `Missing character mapping for ${char}`)
      assert.ok(glyphs.has(char.codePointAt(0)), `Empty bitmap for ${char}`)
    }
  }
  for (const label of ['statusLabel', 'title']) {
    assert.ok(sketch.includes(`lv_obj_set_style_text_font(${label}, &voice_board_font, 0)`), label)
  }
})

test('USB statuses use board-local labels even when the host sends arbitrary diagnostic text', () => {
  assert.doesNotMatch(sketch, /doc\["message"\]/)
})
