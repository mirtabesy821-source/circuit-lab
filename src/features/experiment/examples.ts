import type { ExperimentRequest, ExperimentResponse } from './contract.js'

export const experimentExamples = {
  household: {
    request: { text: '我家有微波炉，冰箱和电视，他们组成的电路是什么样的。' },
    response: { action: 'open_appliance_circuit', appliances: ['microwave', 'fridge', 'tv'] },
  },
  parallel: {
    request: { text: '两盏灯并联，一个总开关控制' },
    response: { action: 'open_experiment', circuit: 'two_lamps_parallel', switchPosition: 'main' },
  },
  series: {
    request: { text: '两盏灯串联，一个总开关控制' },
    response: { action: 'open_experiment', circuit: 'two_lamps_series', switchPosition: 'main' },
  },
  compare: {
    request: { text: '两灯同时亮灭，所以一定是串联' },
    response: {
      action: 'compare_experiments',
      circuits: ['two_lamps_series', 'two_lamps_parallel'],
      switchPosition: 'main',
    },
  },
  clarify: {
    request: { text: '帮我搭两盏灯' },
    response: { action: 'clarify', question: '断开一盏灯后，你希望另一盏继续亮吗？' },
  },
  unsupported: {
    request: { text: '帮我接一个电动机' },
    response: { action: 'unsupported', message: '这节课可以实验两盏灯的串联和并联。' },
  },
} as const satisfies Record<string, { request: ExperimentRequest; response: ExperimentResponse }>

export type ExperimentExampleResponse = ExperimentResponse | { action: 'example_not_found' }

const normalizeExample = (text: string) =>
  text.replace(/[\s、，。！？,.!?]/g, '').replace('它们', '他们')

export const interpretExperimentExample = ({
  text,
  clarification,
}: ExperimentRequest): ExperimentExampleResponse => {
  const input = normalizeExample(text)
  const { request, response } = experimentExamples.clarify

  if (
    clarification?.question === response.question &&
    normalizeExample(clarification.originalText) === normalizeExample(request.text)
  ) {
    if (input === '希望') {
      return experimentExamples.parallel.response
    }
    if (input === '不希望') {
      return experimentExamples.series.response
    }
  }

  const example = Object.values(experimentExamples).find(
    ({ request }) => normalizeExample(request.text) === input
  )
  return example ? example.response : { action: 'example_not_found' }
}
