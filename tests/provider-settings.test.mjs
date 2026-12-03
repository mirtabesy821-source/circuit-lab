import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { customChatUrl } from '../src/services/api/customEndpoint.ts'

function installStorage(t, items = {}) {
  const values = new Map(Object.entries(items))
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
      removeItem: (key) => values.delete(key),
    },
  })
  t.after(() => {
    if (original) {
      Object.defineProperty(globalThis, 'localStorage', original)
    } else {
      delete globalThis.localStorage
    }
  })
  return values
}

let loadCount = 0
async function loadSettings() {
  const module = new URL('../src/services/settings.ts', import.meta.url)
  module.searchParams.set('load', String(++loadCount))
  const hook = registerHooks({
    resolve(id, context, next) {
      if (context.parentURL === module.href && id.startsWith('./') && id.endsWith('.js')) {
        return next(id.slice(0, -3) + '.ts', context)
      }
      return next(id, context)
    },
  })
  try {
    return await import(module.href)
  } finally {
    hook.deregister()
  }
}

test('custom chat URLs preserve complete routes, gateway prefixes and query parameters', () => {
  for (const [input, expected] of [
    ['  https://provider.invalid  ', 'https://provider.invalid/v1/chat/completions'],
    ['http://localhost:8080/', 'http://localhost:8080/v1/chat/completions'],
    ['https://provider.invalid/gateway/v2///', 'https://provider.invalid/gateway/v2/chat/completions'],
    [
      'https://provider.invalid/gateway?deployment=chat&version=1',
      'https://provider.invalid/gateway/chat/completions?deployment=chat&version=1',
    ],
    [
      'https://provider.invalid/custom/chat/completions/?deployment=chat',
      'https://provider.invalid/custom/chat/completions?deployment=chat',
    ],
  ]) {
    assert.equal(customChatUrl(input), expected)
    assert.equal(customChatUrl(expected), expected)
  }
})

test('custom chat URLs reject missing hosts, relative URLs, other protocols, credentials and fragments', () => {
  for (const input of [
    '', '/v1', 'https://', 'file:///v1', 'ftp://provider.invalid/v1',
    'https://test-user@provider.invalid', 'https://:test-password@provider.invalid',
    'https://provider.invalid/v1#chat',
  ]) {
    assert.throws(() => customChatUrl(input), TypeError, input)
  }
})

test('fresh settings start on DeepSeek and legacy credentials and preferences survive loading', async (t) => {
  const values = installStorage(t)
  const fresh = await loadSettings()
  assert.equal(fresh.useSettings.getState().provider, 'deepseek')
  assert.equal(fresh.isProviderReady(), false)
  const saved = {
    'chat-demo:api-key': 'old-test-key',
    'chat-demo:model': 'deepseek-v4-pro',
    'chat-demo:locale': 'zh-CN',
    'chat-demo:thinking': 'false',
    'chat-demo:search': 'true',
  }
  for (const [key, value] of Object.entries(saved)) {
    values.set(key, value)
  }
  const legacy = await loadSettings()
  const state = legacy.useSettings.getState()
  assert.equal(state.provider, 'deepseek')
  assert.equal(state.customProvider, null)
  assert.equal(state.apiKey, saved['chat-demo:api-key'])
  assert.equal(state.model, 'deepseek-v4-pro')
  assert.equal(state.locale, 'zh-CN')
  assert.equal(state.thinking, false)
  assert.equal(state.search, true)
  assert.equal(legacy.isProviderReady(), true)
  assert.deepEqual(Object.fromEntries(values), saved)
})

test('custom and DeepSeek settings reload independently and a local endpoint can omit its key', async (t) => {
  installStorage(t)
  let settings = await loadSettings()
  settings.setChatModel('deepseek-v4-pro')
  settings.setApiKey('native-test-key')
  const custom = { baseUrl: 'http://localhost:11434/v1', model: 'local-model', apiKey: '' }
  settings.setCustomProvider({ baseUrl: ' ' + custom.baseUrl, model: custom.model + ' ', apiKey: ' ' })
  settings = await loadSettings()
  assert.deepEqual(settings.useSettings.getState().customProvider, custom)
  assert.equal(settings.useSettings.getState().provider, 'custom')
  assert.equal(settings.getLocalApiKey(), 'native-test-key')
  settings.setApiKey(null)
  assert.equal(settings.isProviderReady(), true)

  settings.setProvider('deepseek')
  settings = await loadSettings()
  assert.equal(settings.useSettings.getState().provider, 'deepseek')
  assert.equal(settings.useSettings.getState().model, 'deepseek-v4-pro')
  assert.equal(settings.isProviderReady(), false)
  assert.deepEqual(settings.useSettings.getState().customProvider, custom)
  settings.setCustomProvider({ ...custom, apiKey: '  custom-test-key ' })
  settings = await loadSettings()
  assert.equal(settings.useSettings.getState().provider, 'custom')
  assert.equal(settings.useSettings.getState().customProvider.apiKey, 'custom-test-key')
  assert.equal(settings.getLocalApiKey(), null)
})

test('invalid edits keep the previous profile, active provider and persisted settings', async (t) => {
  const values = installStorage(t)
  const settings = await loadSettings()
  const valid = { baseUrl: 'https://provider.invalid/v1', model: 'test-model', apiKey: 'test-key' }
  settings.setCustomProvider(valid)
  for (const active of ['custom', 'deepseek']) {
    settings.setProvider(active)
    const previous = Object.fromEntries(values)
    for (const invalid of [{ baseUrl: '/v1' }, { model: '   ' }]) {
      assert.throws(() => settings.setCustomProvider({ ...valid, ...invalid }), TypeError)
      assert.equal(settings.useSettings.getState().provider, active)
      assert.deepEqual(settings.useSettings.getState().customProvider, valid)
      assert.deepEqual(Object.fromEntries(values), previous)
    }
    const restored = (await loadSettings()).useSettings.getState()
    assert.equal(restored.provider, active)
    assert.deepEqual(restored.customProvider, valid)
  }
})
