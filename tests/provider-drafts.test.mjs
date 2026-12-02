import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { setImmediate } from 'node:timers/promises'
import { test } from 'node:test'

const src = new URL('../src/', import.meta.url).href
globalThis.__API_ORIGIN__ = 'https://native.invalid'
const hooks = registerHooks({
  resolve(id, context, next) {
    if (context.parentURL?.startsWith(src) && id.startsWith('.') && id.endsWith('.js')) {
      return next(id.slice(0, -3) + '.ts', context)
    }
    return next(id, context)
  },
  load(url, context, next) {
    if (url === src + 'services/api/client.ts') {
      const source = stripTypeScriptTypes(readFileSync(new URL(url), 'utf8'), { mode: 'transform' })
      return { format: 'module', shortCircuit: true, source }
    }
    return next(url, context)
  },
})
const {
  addDraftFiles, clearAllDrafts, getDraft, prepareDraftMessage, retryDraftAttachment,
} = await import('../src/services/chat/drafts.ts')
const { useSettings } = await import('../src/services/settings.ts')
const { useUploads } = await import('../src/services/attachments.ts')
hooks.deregister()
delete globalThis.__API_ORIGIN__

const draft = () => getDraft('session')
const prepare = () => prepareDraftMessage(draft(), useUploads.getState().tasks, useSettings.getState().provider)
const profile = { baseUrl: 'https://custom.invalid/v1', apiKey: 'custom-key', model: 'vision' }

test('custom drafts keep the original image and document locally across switches', async t => {
  useSettings.setState({ provider: 'custom', apiKey: 'native-key', customProvider: profile })
  t.after(clearAllDrafts)
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ id: 'unexpected' }))
  const files = [new File(['image'], 'photo.png'), new File(['notes'], 'notes.txt')]
  assert.equal(addDraftFiles('session', files), null)
  assert.equal(prepare().files[0].mimeType, 'image/png')
  for (const [i, attachment] of prepare().files.entries()) {
    assert.equal(attachment.blob, files[i])
    assert.equal(attachment.serverId, null)
    retryDraftAttachment('session', attachment.id)
  }
  useSettings.setState({ provider: 'deepseek' })
  assert.deepEqual(prepare().files.map(file => file.serverId), [null, null])
  await setImmediate()
  assert.equal(fetch.mock.callCount(), 0)
})

test('DeepSeek upload progress, failure and retry stay with DeepSeek when switching', async t => {
  useSettings.setState({ provider: 'deepseek', apiKey: 'native-key', customProvider: profile })
  t.after(clearAllDrafts)
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('busy', { status: 503 }))
  const original = new File(['notes'], 'notes.txt')
  assert.equal(addDraftFiles('session', [original]), null)
  const [{ id }] = draft().attachments
  assert.equal(prepare(), null)
  assert.equal(prepareDraftMessage(draft(), {}, 'deepseek'), null)
  await setImmediate()
  assert.equal(useUploads.getState().tasks[id].status, 'error')
  assert.equal(prepare(), null)
  useSettings.setState({ provider: 'custom' })
  retryDraftAttachment('session', id)
  assert.equal(prepare().files[0].blob, original)
  assert.equal(fetch.mock.callCount(), 1)
  useSettings.setState({ provider: 'deepseek' })
  fetch.mock.mockImplementation(async () => Response.json({ id: 'native-file-id' }))
  retryDraftAttachment('session', id)
  await setImmediate()
  assert.equal(prepare().files[0].serverId, 'native-file-id')
  for (const call of fetch.mock.calls) {
    const [url, init] = call.arguments
    assert.equal(url, 'https://native.invalid/anthropic/v1/files')
    assert.equal(new Headers(init.headers).get('x-api-key'), 'native-key')
  }
  useSettings.setState({ provider: 'custom' })
  assert.equal(prepare().files[0].serverId, null)
})
