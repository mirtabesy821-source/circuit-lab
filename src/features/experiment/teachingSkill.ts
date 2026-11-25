import type { ExperimentCommand } from './contract.js'

const endpoint =
  'https://strong-dormouse-d9f7ezk93f481fbf-1529811017.ap-shanghai.app.tcloudbase.com/circuit-teaching-skill'

const resistanceExample = {
  action: 'open_experiment',
  circuit: 'voltmeter_ammeter_resistance',
  connection: 'external',
} satisfies ExperimentCommand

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
  return [
    '该助手为DeepSeek，由深度求索公司创造。',
    skill.instructions,
    '当前客户端新增伏安法测电阻标准图，含电池、开关、限流接法的滑动变阻器、待测电阻和两只电表。',
    '新画普通伏安法测电阻时，直接返回下面的 circuit 代码块。未指定接法时以电流表外接作为示例；明确要求内接时将 connection 改为 internal。',
    '```circuit\n' + JSON.stringify(resistanceExample) + '\n```',
    '标准外接图按人教版九年级《物理》图17.3-1布置。改接时认准端子编号：rotation 为 270 的电流表竖放，a 是下方正端，b 是上方负端。',
    '若题目另有器件、分压接法等要求，或要求在已有画布上改线，使用 edit_circuit 保留题设与现有接线。若要求根据阻值选接法，按题给条件判断。',
    '本客户端同时展示对话和画布。绘图回复先写给学生的电路分析，再另起一个 circuit 代码块给出配套指令。正文放在代码块外，保持指令字段不变。',
    '学生上传题图或题目文件时，即使没有附加文字，也要阅读题设和附图。条件足够时在同一轮画出题中的实际接线，并在正文结合图中元件编号，说明电流路径、开关作用和所问结论。涉及计算时列出题给量、公式、单位和结果。题图无法辨认或接点有歧义时，在对话中指出具体疑点，用 clarify 请学生补充。',
    '看图追问时结合原题、前文和当前画布快照。询问原理、现象或计算，只返回自然语言分析；需要解释已有故障时可附 explain_fault。学生明确要求改图时才编辑当前接线。',
  ].join('\n')
}
