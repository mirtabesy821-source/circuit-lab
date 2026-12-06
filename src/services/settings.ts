import { create } from 'zustand'
import type { ChatModel } from './api/types.js'
import { customChatUrl } from './api/customEndpoint.js'
import { usesHostedTrial } from './api/hostedTrial.js'

export type SchoolStage = 'primary' | 'middle' | 'high'
export type Locale = 'zh-CN' | 'en-US'
export type Provider = 'deepseek' | 'custom'
export type CustomProvider = { baseUrl: string; model: string; apiKey: string }

/** 主题偏好；默认跟随系统 */
export type ThemePreference = 'light' | 'dark' | 'system'

/** 本机设置，存 localStorage：API Key、语言、主题、学段、深度思考与智能搜索开关、侧边栏收起状态 */
type Settings = {
  provider: Provider
  customProvider: CustomProvider | null
  model: ChatModel
  apiKey: string | null
  locale: Locale
  themePreference: ThemePreference
  schoolStage: SchoolStage
  thinking: boolean
  search: boolean
  siderCollapsed: boolean
  inquiryMode: boolean
  inquiryEpoch: number
}

const KEYS = {
  provider: 'chat-demo:provider',
  customProvider: 'chat-demo:custom-provider',
  model: 'chat-demo:model',
  apiKey: 'chat-demo:api-key',
  locale: 'chat-demo:locale',
  schoolStage: 'chat-demo:school-stage',
  themePreference: 'chat-demo:theme-preference',
  thinking: 'chat-demo:thinking',
  search: 'chat-demo:search',
  siderCollapsed: 'chat-demo:sider-collapsed',
  inquiryMode: 'chat-demo:inquiry-mode',
} as const

const read = (key: string) => {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

const write = (key: string, value: string | null) => {
  try {
    if (value === null) {
      localStorage.removeItem(key)
    } else {
      localStorage.setItem(key, value)
    }
  } catch {
    // 存储不可用时只在内存中生效
  }
}

const isChineseBrowser = (): boolean =>
  (typeof navigator === 'undefined' ? 'zh' : navigator.language).toLowerCase().startsWith('zh')

const initialLocale = (): Locale => {
  const saved = read(KEYS.locale)
  if (saved === 'zh-CN' || saved === 'en-US') {
    return saved
  }
  return isChineseBrowser() ? 'zh-CN' : 'en-US'
}

const initialSchoolStage = (): SchoolStage => {
  const saved = read(KEYS.schoolStage)
  return saved === 'primary' || saved === 'high' ? saved : 'middle'
}

/** 未保存过时跟随系统 */
const initialThemePreference = (): ThemePreference => {
  const saved = read(KEYS.themePreference)
  return saved === 'light' || saved === 'dark' ? saved : 'system'
}

function normalizeCustomProvider(profile: CustomProvider): CustomProvider {
  const baseUrl = profile.baseUrl.trim(), model = profile.model.trim()
  customChatUrl(baseUrl)
  if (!model) {
    throw new TypeError('Missing model name')
  }
  return { baseUrl, model, apiKey: profile.apiKey.trim() }
}

function readCustomProvider(): CustomProvider | null {
  const raw = read(KEYS.customProvider)
  if (raw === null) {
    return null
  }
  try {
    return normalizeCustomProvider(JSON.parse(raw))
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError) {
      return null
    }
    throw error
  }
}

export const useSettings = create<Settings>(() => ({
  provider: read(KEYS.provider) === 'custom' ? 'custom' : 'deepseek',
  customProvider: readCustomProvider(),
  model: read(KEYS.model) === 'deepseek-v4-pro' ? 'deepseek-v4-pro' : 'deepseek-flash',
  apiKey: read(KEYS.apiKey),
  locale: initialLocale(),
  schoolStage: initialSchoolStage(),
  themePreference: initialThemePreference(),
  thinking: read(KEYS.thinking) !== 'false',
  search: read(KEYS.search) === 'true',
  siderCollapsed: read(KEYS.siderCollapsed) === 'true',
  inquiryMode: read(KEYS.inquiryMode) === 'true',
  inquiryEpoch: 0,
}))

export const isProviderReady = (settings = useSettings.getState()) =>
  settings.provider === 'custom' ? Boolean(settings.customProvider) : Boolean(settings.apiKey) || usesHostedTrial(settings.apiKey)

export const setProvider = (provider: Provider) => {
  write(KEYS.provider, provider)
  useSettings.setState({ provider })
}

export const setCustomProvider = (profile: CustomProvider) => {
  const customProvider = normalizeCustomProvider(profile)
  write(KEYS.customProvider, JSON.stringify(customProvider))
  write(KEYS.provider, 'custom')
  useSettings.setState({ provider: 'custom', customProvider })
}

export const setLocale = (locale: Locale) => {
  write(KEYS.locale, locale)
  useSettings.setState({ locale })
}

export const setChatModel = (model: ChatModel) => {
  write(KEYS.model, model)
  useSettings.setState({ model })
}

export const setSchoolStage = (schoolStage: SchoolStage) => {
  write(KEYS.schoolStage, schoolStage)
  useSettings.setState({ schoolStage })
}

export const setThemePreference = (themePreference: ThemePreference) => {
  write(KEYS.themePreference, themePreference)
  useSettings.setState({ themePreference })
}

export const getLocalApiKey = () => read(KEYS.apiKey)

export const setApiKey = (apiKey: string | null) => {
  write(KEYS.apiKey, apiKey)
  useSettings.setState({ apiKey })
}

export const setThinking = (thinking: boolean) => {
  write(KEYS.thinking, String(thinking))
  useSettings.setState({ thinking })
}

export const setSearch = (search: boolean) => {
  write(KEYS.search, String(search))
  useSettings.setState({ search })
}

export const setSiderCollapsed = (siderCollapsed: boolean) => {
  write(KEYS.siderCollapsed, String(siderCollapsed))
  useSettings.setState({ siderCollapsed })
}

export const setInquiryMode = (inquiryMode: boolean) => {
  write(KEYS.inquiryMode, String(inquiryMode))
  useSettings.setState((state) => ({
    inquiryMode,
    inquiryEpoch: inquiryMode ? state.inquiryEpoch + 1 : state.inquiryEpoch,
  }))
}
