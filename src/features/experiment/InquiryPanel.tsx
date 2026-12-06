import { useState } from 'react'
import type { CircuitGraph, InquiryPrompt } from './editorGraph.js'
import type { inspectCircuit } from './inspectCircuit.js'
import {
  capturePredictionSnapshot,
  evaluatePredictionObservation,
} from './inquiryMode.js'
import ui from './TeachingPanels.module.css'
import { GuidedInquiryCard } from './GuidedInquiryCard.js'

type InquiryPanelProps = {
  activePrompt: InquiryPrompt
  graph: CircuitGraph
  inspection: ReturnType<typeof inspectCircuit>
  inquiryMode: boolean
  selectedWireText?: string
  selectedEvidence?: string
  onReviewAnswer?: (text: string) => boolean
  hasVariants: boolean
  isBlindTest: boolean
  pulseLocked?: boolean
  onCommitGraph: (next: CircuitGraph, record?: boolean) => void
  onRequestHint: (nextLevel: number) => void
  onSubmitExplanation: (text: string) => void
  onToggleBlindTest: (enable: boolean) => void
  onClose: () => void
}

export function InquiryPanel({
  activePrompt,
  graph,
  inspection,
  inquiryMode,
  selectedWireText,
  selectedEvidence,
  onReviewAnswer,
  hasVariants,
  isBlindTest,
  pulseLocked,
  onCommitGraph,
  onRequestHint,
  onSubmitExplanation,
  onToggleBlindTest,
  onClose,
}: InquiryPanelProps) {
  const [selectedChoice, setSelectedChoice] = useState('')
  const [reason, setReason] = useState('')
  const [explanationInput, setExplanationInput] = useState('')

  const prediction = activePrompt.prediction
  const locked = Boolean(inquiryMode && activePrompt.lockControls && !prediction)
  const hintLevel = activePrompt.hintLevel ?? 0
  const observation = prediction
    ? evaluatePredictionObservation(graph, inspection, activePrompt)
    : undefined

  const submitPrediction = () => {
    const choice = selectedChoice
    if (!choice) {
      return
    }
    const snap = capturePredictionSnapshot(graph)
    onCommitGraph(
      {
        ...graph,
        inquiry: {
          ...activePrompt,
          checkedAfterPrediction: false,
          prediction: {
            choice,
            ...(reason.trim() ? { reason: reason.trim() } : {}),
            submittedAt: Date.now(),
            ...snap,
          },
        },
      },
      false
    )
    setSelectedChoice('')
    setReason('')
  }

  const unlockWithoutPrediction = () => {
    onCommitGraph(
      {
        ...graph,
        inquiry: {
          ...activePrompt,
          lockControls: false,
        },
      },
      false
    )
  }

  const submitExplain = () => {
    const text = explanationInput.trim()
    if (!text || !observation || observation.status === 'waiting') {
      return
    }
    onCommitGraph(
      {
        ...graph,
        inquiry: {
          ...activePrompt,
          explained: true,
          explanationNote: text,
        },
      },
      false
    )
    onSubmitExplanation(
      `【POE 解释验证】针对《${graph.title}》的问题“${activePrompt.question}”，我的预测是「${prediction?.choice ?? '未记录'}」，我的闭合通路解释是：${text}。请点评我的判断是否准确，若有偏差请用线索追问我。`
    )
    setExplanationInput('')
  }

  const steps = activePrompt.steps
  const answered = activePrompt.answers?.length ?? 0
  if (steps?.length && (!activePrompt.thenPredict || answered < steps.length)) {
    return <GuidedInquiryCard key={answered + ':' + (activePrompt.coachNote ?? '')} prompt={activePrompt} steps={steps} selectedEvidence={selectedEvidence} onReviewAnswer={onReviewAnswer}
      blindTest={isBlindTest} onBlindTest={() => onToggleBlindTest(!isBlindTest)} onClose={onClose}
      onUpdate={inquiry => onCommitGraph({ ...graph, inquiry }, false)} />
  }
  return (
    <section
      className={ui.inquiryCard}
      aria-label="课堂探究引导"
      data-locked={locked || undefined}
      data-pulse={pulseLocked || undefined}
    >
      <div className={ui.panelHeader}>
        <span className={ui.panelBadge} data-tone={isBlindTest ? 'blind' : undefined}>
          {isBlindTest ? '变形盲测' : locked ? 'POE 预测锁' : 'POE 探究引导'}
        </span>
        {activePrompt.misconception && (
          <span className={ui.panelBadge} data-tone="warn">
            反例辨析 · {activePrompt.misconception}
          </span>
        )}
        <span className={ui.panelSub}>
          {isBlindTest
            ? '已隐藏电流流向与故障提示，请独立识图作答'
            : locked
              ? '先提交预测，再解锁开关与灯泡验证'
              : activePrompt.targetAction ?? '操作观察后，用闭合通路解释现象'}
        </span>
        <div className={ui.headerActions}>
          <button
            type="button"
            className={ui.btn}
            onClick={() => {
              const next = Math.min(3, hintLevel + 1)
              onCommitGraph(
                {
                  ...graph,
                  inquiry: { ...activePrompt, hintLevel: next },
                },
                false
              )
              onRequestHint(next)
            }}
          >
            {hintLevel > 0 ? `再给提示 (${hintLevel}/3)` : '阶梯提示 (1/3)'}
          </button>
          {isBlindTest ? (
            <button
              type="button"
              className={ui.btnPrimary}
              onClick={() => onToggleBlindTest(false)}
            >
              揭晓电流与答案
            </button>
          ) : (
            <button
              type="button"
              className={ui.btn}
              onClick={() => onToggleBlindTest(true)}
            >
              {hasVariants ? '换变形图盲测' : '进入盲测检验'}
            </button>
          )}
          <button
            type="button"
            className={ui.closeBtn}
            aria-label="关闭探究引导"
            title="关闭探究引导"
            onClick={onClose}
          >
            ×
          </button>
        </div>
      </div>

      <p className={ui.questionText}>{activePrompt.question}</p>

      {!prediction ? (
        <>
          <div className={ui.optionRow} role="group" aria-label="选择预测结果">
            {activePrompt.options.map((opt) => (
              <button
                key={opt}
                type="button"
                className={ui.optionChip}
                aria-pressed={selectedChoice === opt}
                onClick={() => setSelectedChoice(opt)}
              >
                {opt}
              </button>
            ))}
          </div>
          <div className={ui.inputRow}>
            <input
              type="text"
              className={ui.textInput}
              maxLength={120}
              placeholder="一句话理由（选填），例如：只有一条电流路径…"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  submitPrediction()
                }
              }}
            />
            <button type="button" className={ui.btnPrimary} disabled={!selectedChoice} onClick={submitPrediction}>
              提交预测并解锁开关
            </button>
            {locked && (
              <button type="button" className={ui.btn} onClick={unlockWithoutPrediction}>
                跳过预测
              </button>
            )}
          </div>
        </>
      ) : (
        <>
          {observation && (
            <div className={ui.observationBox} data-status={observation.status}>
              <strong>{observation.headline}</strong>
              <p>{observation.detail}</p>
            </div>
          )}
          {observation?.status !== 'waiting' && <div className={ui.inputRow}>
            <input
              type="text"
              className={ui.textInput}
              maxLength={180}
              placeholder="用闭合通路解释观察到的现象…"
              value={explanationInput}
              onChange={(e) => setExplanationInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  submitExplain()
                }
              }}
            />
            {selectedWireText && (
              <button
                type="button"
                className={ui.btn}
                onClick={() =>
                  setExplanationInput((prev) =>
                    prev ? `${prev}（证据：${selectedWireText}）` : `我观察到 ${selectedWireText}`
                  )
                }
              >
                + 引用所选导线
              </button>
            )}
            <button
              type="button"
              className={ui.btnPrimary}
              disabled={!explanationInput.trim()}
              onClick={submitExplain}
            >
              提交解释给 AI 点评
            </button>
            <button
              type="button"
              className={ui.btn}
              onClick={() =>
                onCommitGraph(
                  {
                    ...graph,
                    inquiry: {
                      ...activePrompt,
                      prediction: undefined,
                      explained: false,
                      explanationNote: undefined,
                    },
                  },
                  false
                )
              }
            >
              重新预测
            </button>
          </div>}
        </>
      )}
    </section>
  )
}
