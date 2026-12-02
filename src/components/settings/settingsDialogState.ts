import { create } from 'zustand'
import { isProviderReady } from '../../services/settings.js'

/** 设置弹窗的分组：通用设置 / 数据管理 */
export type SettingsSection = 'general' | 'data'

/** 设置弹窗：侧边栏底部、没有 API Key 时的操作与 401 提示都可以打开；section 为打开时选中的分组 */
export const useSettingsDialog = create(() => ({
  open: false,
  section: 'general' as SettingsSection,
  editingAccountKey: false,
}))

export const openSettings = (section: SettingsSection | 'accountKey') =>
  useSettingsDialog.setState({
    open: true,
    section: section === 'accountKey' ? 'data' : section,
    editingAccountKey: section === 'accountKey',
  })

export const closeSettings = () => useSettingsDialog.setState({ open: false })

/** 当前模型服务尚未配置时，打开「数据管理」。 */
export const ensureApiKey = () => {
  if (isProviderReady()) {
    return true
  }
  openSettings('data')
  return false
}
