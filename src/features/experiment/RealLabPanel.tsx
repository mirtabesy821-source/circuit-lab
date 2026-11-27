import { useState } from 'react'
import { useFileView } from '../../components/files/useFileView.js'
import type { CircuitGraph, Piece, RealLabStage, Wire } from './editorGraph.js'
import type { inspectCircuit } from './inspectCircuit.js'
import {
  detectVirtualRealConflict,
  generateRemediationChecklist,
  symptomLabel,
} from './realLab.js'
import ui from './TeachingPanels.module.css'

type RealLabPanelProps = {
  graph: CircuitGraph
  inspection: ReturnType<typeof inspectCircuit>
  inquiryMode: boolean
  onCommitGraph: (next: CircuitGraph, record?: boolean) => void
  onAskAi: (prompt: string) => void
  onOpenCapture: () => void
  onStartBlindCheck: () => void
  onClose: () => void
}

const STAGES: { id: RealLabStage; label: string }[] = [
  { id: 'verify', label: '1. 核对孪生' },
  { id: 'simulate', label: '2. 屏幕试改' },
  { id: 'remediate', label: '3. 桌面整改' },
  { id: 'completed', label: '4. 点亮打卡' },
]

function cloneParts(parts: Piece[]): Piece[] {
  return parts.map((p) => ({
    ...p,
    ...(p.params ? { params: { ...p.params } } : {}),
  }))
}

function cloneWires(wires: Wire[]): Wire[] {
  return wires.map(([a, b]) => [a, b])
}

export function RealLabPanel({
  graph,
  inspection,
  inquiryMode,
  onCommitGraph,
  onAskAi,
  onOpenCapture,
  onStartBlindCheck,
  onClose,
}: RealLabPanelProps) {
  const realLab = graph.realLab
  const [showPhoto, setShowPhoto] = useState(true)
  const fileView = useFileView(realLab?.photoFileId ?? '', realLab?.photoName ?? 'real-lab.jpg')

  if (!realLab) {
    return null
  }

  const stage = realLab.stage
  const conflict = detectVirtualRealConflict(graph, inspection, realLab.symptom)
  const checklist = realLab.baseline
    ? generateRemediationChecklist(realLab.baseline, graph)
    : undefined
  const activeChecks = new Set(realLab.hardwareChecks ?? [])

  const updateTwin = (patch: Partial<typeof realLab>, extraGraph?: Partial<CircuitGraph>) => {
    onCommitGraph(
      {
        ...graph,
        ...extraGraph,
        realLab: {
          ...realLab,
          ...patch,
        },
      },
      false
    )
  }

  const confirmBaseline = () => {
    const baseline = {
      parts: cloneParts(graph.parts),
      wires: cloneWires(graph.wires),
    }
    const nextStage: RealLabStage = conflict.hasConflict ? 'hardware_check' : 'simulate'
    updateTwin(
      { baseline, stage: nextStage },
      { checked: nextStage === 'simulate' ? !inquiryMode : graph.checked }
    )
  }

  const toggleHardwareCheck = (id: string) => {
    const next = new Set(activeChecks)
    if (next.has(id)) {
      next.delete(id)
    } else {
      next.add(id)
    }
    updateTwin({ hardwareChecks: [...next] })
  }

  const stageIndex =
    stage === 'hardware_check' ? 1 : STAGES.findIndex((item) => item.id === stage)

  return (
    <section className={ui.realLabCard} aria-label="虚实融合实验台">
      <div className={ui.panelHeader}>
        <span className={ui.panelBadge} data-tone="real">
          虚实融合实验台
        </span>
        <span className={ui.panelBadge} data-tone="warn">
          现象 · {symptomLabel(realLab.symptom)}
        </span>
        {realLab.symptomNote && <span className={ui.panelSub}>{realLab.symptomNote}</span>}
        <div className={ui.headerActions}>
          <button
            type="button"
            className={ui.btn}
            onClick={() => setShowPhoto((v) => !v)}
          >
            {showPhoto ? '收起实拍原图' : '展开实拍原图'}
          </button>
          <button type="button" className={ui.btn} onClick={onOpenCapture}>
            重拍实物
          </button>
          <button
            type="button"
            className={ui.closeBtn}
            aria-label="关闭实拍排障面板"
            title="关闭实拍排障面板"
            onClick={onClose}
          >
            ×
          </button>
        </div>
      </div>

      <div className={ui.stepsBar} aria-label="排障进度">
        {STAGES.map((item, idx) => (
          <span
            key={item.id}
            className={ui.stepPill}
            data-active={stage === item.id || (stage === 'hardware_check' && item.id === 'simulate') || undefined}
            data-done={idx < stageIndex || stage === 'completed' || undefined}
          >
            {item.id === 'simulate' && stage === 'hardware_check' ? '2. 实体器材排障' : item.label}
          </span>
        ))}
      </div>

      <div className={ui.twinBody}>
        {showPhoto && fileView.url && (
          <div className={ui.photoBox}>
            <img className={ui.photoThumb} src={fileView.url} alt="实验台实拍原图" />
            {fileView.link && (
              <a className={ui.photoLink} {...fileView.link}>
                查看大图对照 ↗
              </a>
            )}
          </div>
        )}

        <div className={ui.twinInfo}>
          {stage === 'verify' && (
            <>
              <p className={ui.questionText}>
                {realLab.recognizedSummary ??
                  '请花 10 秒对照桌面真实接线，如有遮挡导致的偏差请直接在画布微调导线。'}
              </p>
              {realLab.uncertainNotes && realLab.uncertainNotes.length > 0 && (
                <ul className={ui.uncertainList}>
                  {realLab.uncertainNotes.map((note, idx) => (
                    <li key={idx}>存疑处：{note}</li>
                  ))}
                </ul>
              )}
              <div className={ui.actionRow}>
                <button type="button" className={ui.btnPrimary} onClick={confirmBaseline}>
                  确认与桌面一致，开始诊断
                </button>
              </div>
            </>
          )}

          {stage === 'hardware_check' && (
            <>
              <div className={ui.observationBox} data-status="conflict">
                <strong>{conflict.title || '虚实交叉提示：接线拓扑正常，请排查实体器材！'}</strong>
                <p>
                  {conflict.summary ||
                    '数字孪生回路已形成正常通路，请按下方高频顺序逐项检查真实器材接触与电量。'}
                </p>
              </div>
              <div className={ui.checkList}>
                {conflict.checklist.map((item) => (
                  <label key={item.id} className={ui.checkItem}>
                    <input
                      type="checkbox"
                      checked={activeChecks.has(item.id)}
                      onChange={() => toggleHardwareCheck(item.id)}
                    />
                    <span>
                      <strong>{item.title}</strong>：{item.detail}
                    </span>
                  </label>
                ))}
              </div>
              <div className={ui.actionRow}>
                <button
                  type="button"
                  className={ui.btnPrimary}
                  onClick={() => updateTwin({ stage: 'completed', completedAt: Date.now() })}
                >
                  排查完成，桌面已点亮 ✓
                </button>
                <button
                  type="button"
                  className={ui.btn}
                  onClick={() => updateTwin({ stage: 'simulate' }, { checked: !inquiryMode })}
                >
                  仍需调整屏幕接线
                </button>
              </div>
            </>
          )}

          {stage === 'simulate' && (
            <>
              <div
                className={ui.observationBox}
                data-status={inspection.findings.length === 0 ? 'match' : 'conflict'}
              >
                <strong>
                  {inspection.findings.length === 0
                    ? '屏幕孪生电路已无明显接线故障！'
                    : `检测到 ${inspection.findings.length} 处接线或通断问题`}
                </strong>
                <p>
                  {inquiryMode
                    ? '探究模式已开启：先结合动画和断路/短路线索自己在画布上试改导线验证通路，再生成桌面整改清单。'
                    : '请先在下方数字孪生画布中安全拆改导线并闭合开关验证，确认灯泡亮起后再生成桌面整改操作单。'}
                </p>
              </div>
              <div className={ui.actionRow}>
                <button
                  type="button"
                  className={ui.btnPrimary}
                  onClick={() => updateTwin({ stage: 'remediate' })}
                >
                  生成桌面整改清单 →
                </button>
                {conflict.hasConflict && (
                  <button
                    type="button"
                    className={ui.btn}
                    onClick={() => updateTwin({ stage: 'hardware_check' })}
                  >
                    查看实体器材排查项
                  </button>
                )}
                <button
                  type="button"
                  className={ui.btn}
                  onClick={() =>
                    onAskAi(
                      `我正在对比桌面实拍的数字孪生电路（实测现象：${symptomLabel(realLab.symptom)}），请结合当前画布线索提示我下一步怎么在屏幕上试改验证？`
                    )
                  }
                >
                  让 AI 给试改线索
                </button>
              </div>
            </>
          )}

          {stage === 'remediate' && (
            <>
              <p className={ui.questionText}>
                {checklist?.hasChanges
                  ? `对照刚确认的桌面接线，共需调整 ${checklist.removedCount} 根拆线 / ${checklist.addedCount} 根接线，请按顺序在实验台上操作：`
                  : '你尚未修改孪生画布上的导线；如果只是漏合开关或想核对实体接触，可返回试改或直接检查器材。'}
              </p>
              {checklist && checklist.steps.length > 0 && (
                <ol className={ui.remedyList}>
                  {checklist.steps.map((step, i) => (
                    <li key={i} className={ui.remedyItem} data-kind={step.kind}>
                      {step.text}
                    </li>
                  ))}
                </ol>
              )}
              <div className={ui.actionRow}>
                <button
                  type="button"
                  className={ui.btnPrimary}
                  onClick={() => updateTwin({ stage: 'completed', completedAt: Date.now() })}
                >
                  真实桌面已点亮 · 完成打卡 ✓
                </button>
                <button
                  type="button"
                  className={ui.btn}
                  onClick={() => updateTwin({ stage: 'simulate' })}
                >
                  继续在画布试改
                </button>
              </div>
            </>
          )}

          {stage === 'completed' && (
            <>
              <div className={ui.observationBox} data-status="match">
                <strong>虚实协同排障完成！</strong>
                <p>
                  已完成从“实拍建孪生 → 屏幕安全试改 → 真实桌面点亮”的完整闭环。接下来可以用变形图检验自己是否真正掌握了电路拓扑。
                </p>
              </div>
              <div className={ui.actionRow}>
                <button type="button" className={ui.btnPrimary} onClick={onStartBlindCheck}>
                  进入变形图盲测验收
                </button>
                <button type="button" className={ui.btn} onClick={onOpenCapture}>
                  拍摄下一组实验
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </section>
  )
}
