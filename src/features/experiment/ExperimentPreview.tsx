import { useEffect, useState } from 'react'
import { Button } from '../../components/base/Button.js'
import { ExperimentChatInput } from '../../components/chatInput/ChatInput.js'
import type { CircuitId, ExperimentClarification, ExperimentCommand } from './contract.js'
import { experimentExamples, interpretExperimentExample } from './examples.js'
import styles from './ExperimentPreview.module.css'

const circuitNames: Record<CircuitId, string> = {
  two_lamps_series: '两盏灯串联',
  two_lamps_parallel: '两盏灯并联',
}

type PreviewState = {
  submittedText: string
  command?: ExperimentCommand
  clarification?: ExperimentClarification
  responseText?: string
}

export const ExperimentPreview = () => {
  const [text, setText] = useState('')
  const [state, setState] = useState<PreviewState>({ submittedText: '' })
  const { submittedText, command, clarification, responseText } = state
  const circuits = command?.action === 'open_experiment' ? [command.circuit] : command?.circuits

  useEffect(() => {
    document.title = '一句话搭电路'
  }, [])

  const send = (input: string) => {
    setText('')
    setState((previous) => {
      const response = interpretExperimentExample({
        text: input,
        clarification: previous.clarification,
      })

      switch (response.action) {
        case 'open_experiment':
        case 'compare_experiments':
          return { submittedText: input, command: response }
        case 'clarify':
          return {
            submittedText: input,
            command: previous.command,
            clarification: { originalText: input, question: response.question },
          }
        case 'unsupported':
        case 'example_not_found':
          return {
            submittedText: input,
            command: previous.command,
            clarification:
              response.action === 'example_not_found' ? previous.clarification : undefined,
            responseText:
              response.action === 'unsupported'
                ? response.message
                : '这句话未收录在演示样例中。请选择下方的样例。',
          }
      }
    })
  }

  return (
    <main className={styles.page} lang="zh-CN">
      <div className={styles.content}>
        <header className={styles.header}>
          <a href="?">返回聊天</a>
          <h1>一句话搭电路</h1>
          <p>样例演示。输入样例里的话，查看系统会选择哪种电路。</p>
        </header>

        <ExperimentChatInput
          text={text}
          onTextChange={setText}
          onSend={send}
          answering={Boolean(clarification)}
        />

        <div role="status" aria-atomic="true" className={styles.result}>
          {submittedText ? <p className={styles.submitted}>你说：{submittedText}</p> : null}
          {clarification ? <p>{clarification.question}</p> : null}
          {responseText ? <p>{responseText}</p> : null}
          {circuits ? (
            <section aria-label="已选择的电路">
              <h2>已选择的电路</h2>
              <ul>
                {circuits.map((circuit) => (
                  <li key={circuit}>{circuitNames[circuit]}</li>
                ))}
              </ul>
              <p className={styles.note}>接入实验组件后，可在这里操作开关和灯泡接点。</p>
            </section>
          ) : null}
        </div>

        {clarification ? (
          <div className={styles.examples} role="group" aria-label="回答追问的样例">
            <Button variant="outlined" size="s" onClick={() => send('希望')}>
              希望
            </Button>
            <Button variant="outlined" size="s" onClick={() => send('不希望')}>
              不希望
            </Button>
          </div>
        ) : null}

        <section aria-labelledby="experiment-examples">
          <h2 id="experiment-examples">试一条样例</h2>
          <div className={styles.examples}>
            {Object.values(experimentExamples).map(({ request }) => (
              <Button
                key={request.text}
                variant="outlined"
                size="s"
                onClick={() => send(request.text)}
              >
                {request.text}
              </Button>
            ))}
          </div>
        </section>
      </div>
    </main>
  )
}
