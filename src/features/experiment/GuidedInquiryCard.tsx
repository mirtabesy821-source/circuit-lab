import { useState } from 'react'
import type { InquiryPrompt, InquiryStep } from './editorGraph.js'
import { assessInquiryAnswer } from './guidedInquiry.js'
import ui from './TeachingPanels.module.css'

export function GuidedInquiryCard({ prompt, steps, selectedEvidence, onReviewAnswer, onUpdate, onClose, onBlindTest, blindTest }: {
  prompt: InquiryPrompt
  steps: InquiryStep[]
  selectedEvidence?: string
  onReviewAnswer?: (text: string) => boolean
  onUpdate: (next: InquiryPrompt) => void
  onClose: () => void
  onBlindTest: () => void
  blindTest: boolean
}) {
  const [text, setText] = useState('')
  const [feedback, setFeedback] = useState('')
  const answers = prompt.answers ?? []
  const step = steps[answers.length]
  const level = prompt.hintLevel ?? 0
  function submit(value: string, evidence?: string) {
    const next = assessInquiryAnswer(steps, answers, value, evidence)
    if (!next) {
      setFeedback(step.retry)
      return
    }
    if (evidence && step.options?.length) {
      setFeedback('找到了图上的依据。结合这处接线，再选一次你的判断。')
      return
    }
    onUpdate({ ...prompt, answers: next, hintLevel: 0, clueIds: [], coachNote: undefined, explained: !prompt.thenPredict && next.length === steps.length })
  }
  return (
    <section className={ui.inquiryCard} aria-label="分步解题">
      <header className={ui.panelHeader}>
        <strong>{step ? (blindTest ? '独立读图' : '一起解题') : '我的解题过程'}</strong>
        {step && <span className={ui.panelSub}>第 {answers.length + 1} 步，共 {steps.length} 步</span>}
        <button type="button" className={ui.closeBtn} aria-label="收起解题引导" onClick={onClose}>×</button>
      </header>
      <div className={ui.panelSub}>{prompt.question}</div>
      {prompt.coachNote && <div className={ui.observationBox} role="status">{prompt.coachNote}</div>}
      {step ? <>
        <p className={ui.questionText}>{step.question}</p>
        {step.options && <div className={ui.optionRow} aria-label="我的判断">
          {step.options.map(option => <button type="button" key={option} className={ui.optionChip}
            onClick={() => submit(option)}>{option}</button>)}
        </div>}
        <form className={ui.inputRow} onSubmit={event => { event.preventDefault(); if (text.trim()) {submit(text)} }}>
          <input className={ui.textInput} maxLength={350} aria-label="我的回答" value={text}
            placeholder={answers.length === 0 && steps.length > 1 ? '写下判断，也可用逗号分开写出完整推理' : '写下你的回答'}
            onChange={event => setText(event.target.value)} />
          <button type="submit" className={ui.btnPrimary} disabled={!text.trim()}>提交回答</button>
        </form>
        <div className={ui.optionRow}>
          {step.evidenceIds?.length && <button type="button" className={ui.btn} disabled={!selectedEvidence}
            onClick={() => submit('', selectedEvidence)}>用图上所选位置回答</button>}
          {blindTest && <button type="button" className={ui.btn} onClick={onBlindTest}>退出盲测</button>}
          {!blindTest && level < step.hints.length && <button type="button" className={ui.btn}
            onClick={() => {
              setFeedback('')
              onUpdate({ ...prompt, hintLevel: level + 1, clueIds: level + 1 >= 2 ? step.clueIds : [] })
            }}>{level ? '再给一点提示' : '给我一点提示'}</button>}
          {feedback && text.trim() && onReviewAnswer && <button type="button" className={ui.btn} onClick={() => {
            setFeedback(onReviewAnswer(text.trim()) ? '回答已交给 AI，点评会显示在题旁。' : '问题已放入对话草稿，可稍后发送。')
          }}>请 AI 看我的说法</button>}
        </div>
        <div role="status" aria-live="polite">
          {(feedback || level > 0) && <div className={ui.observationBox}>{feedback || step.hints[Math.min(level, step.hints.length) - 1]}</div>}
        </div>
      </> : <>
        <ol className={ui.answerTrail}>{answers.map((answer, i) =>
          <li key={i}><span>{steps[i].question}</span><strong>{answer}</strong></li>
        )}</ol>
        <div className={ui.optionRow}>
          <button type="button" className={ui.btn} onClick={() => onUpdate({ ...prompt, answers: [], explained: false, hintLevel: 0, clueIds: [], coachNote: undefined, blindTest: false })}>再做一次</button>
          <button type="button" className={ui.btn} onClick={onBlindTest}>{blindTest ? '退出盲测' : '进入读图盲测'}</button>
        </div>
      </>}
    </section>
  )
}
