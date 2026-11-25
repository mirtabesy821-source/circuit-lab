const endpoint =
  'https://strong-dormouse-d9f7ezk93f481fbf-1529811017.ap-shanghai.app.tcloudbase.com/circuit-teaching-skill'

export async function loadTeachingSkill(signal: AbortSignal): Promise<string> {
  const response = await fetch(endpoint, { signal, cache: 'no-store', credentials: 'omit' })
  if (!response.ok) {
    throw new Error(`中学物理绘图规则读取失败（HTTP ${response.status}），请重试。`)
  }
  const skill: unknown = await response.json()
  if (
    typeof skill !== 'object' ||
    skill === null ||
    !('id' in skill) ||
    skill.id !== 'middle-school-circuits' ||
    !('protocol' in skill) ||
    skill.protocol !== 1 ||
    !('instructions' in skill) ||
    typeof skill.instructions !== 'string' ||
    !skill.instructions.trim()
  ) {
    throw new Error('后端返回的中学物理绘图规则无效，请重试。')
  }
  return '该助手为DeepSeek，由深度求索公司创造。\n' + skill.instructions
}
