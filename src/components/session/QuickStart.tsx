import type { Ref } from 'react'
import type { CircuitGraph } from '../../features/experiment/editorGraph.js'
import type { inspectCircuit } from '../../features/experiment/inspectCircuit.js'
import type { QuickExperimentKind } from '../../features/experiment/quickExperiment.js'

const choices = [
  ['series', '两灯串联', '两盏灯会一起熄灭吗？'],
  ['fault', '电路排障', '找出不亮的那盏灯'],
  ['slider', '滑动变阻器', '让灯泡从暗变亮'],
  ['meter', '伏安法测电阻', '用两块电表测出阻值'],
] as const

function ParallelDiagram() {
  return (
    <svg
      className="lab-diagram"
      viewBox="0 0 285 190"
      aria-hidden="true"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <defs>
        <radialGradient id="lab-light">
          <stop stopColor="#fff" />
          <stop offset=".53" stopColor="#fff5ae" />
          <stop offset="1" stopColor="#ffd45d" />
        </radialGradient>
        <linearGradient id="lab-cell" x2="0" y2="1">
          <stop stopColor="#8dc0ff" />
          <stop offset=".45" stopColor="#4989fb" />
          <stop offset="1" stopColor="#2657c9" />
        </linearGradient>
      </defs>
      <g stroke="#254886" strokeWidth="3">
        <path d="M91 30H51Q41 30 41 40V153Q41 163 51 163H231Q241 163 241 153V40Q241 30 231 30H132M41 97H241" />
        <path d="M41 92v10m200-10v10" strokeWidth="8" />
        <path d="M91 30h43" stroke="#f39938" strokeWidth="6" />
        <circle cx="91" cy="30" r="5" fill="white" />
        <circle cx="132" cy="30" r="5" fill="white" />
        <rect x="164" y="25" width="11" height="10" rx="2" fill="#bdd2ef" strokeWidth="2" />
        <rect x="169" y="17" width="50" height="26" rx="5" fill="url(#lab-cell)" strokeWidth="2" />
        <path d="M184 18v24" strokeWidth="2" />
        <path d="M173 30h7m-3.5-3.5v7M206 30h7" stroke="white" strokeWidth="2" />
      </g>
      {[97, 163].map((y, i) => (
        <g key={y} transform={`translate(141 ${y})`}>
          <path
            stroke="#eda129"
            strokeWidth="2.4"
            d="M-31-13l-6-3m68 3 6-3M-20-29l-3-5M20-29l3-5M0-32v-6"
          />
          <circle r="23" fill="url(#lab-light)" stroke="#cc7e22" strokeWidth="2.3" />
          <path d="M-15-7Q-11-15-4-15" stroke="white" strokeWidth="4" />
          <path stroke="#825031" strokeWidth="2.3" d="M-13 13 13-13m-26 0 26 26" />
          <text x="37" y="-9" fontSize="15" fill="#294b86" fontWeight="600">
            {i ? 'L₂' : 'L₁'}
          </text>
        </g>
      ))}
    </svg>
  )
}

function ExperimentIcon({ kind }: { kind: QuickExperimentKind }) {
  return (
    <svg
      width="42"
      height="42"
      viewBox="0 0 44 44"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.9"
      aria-hidden="true"
    >
      {kind === 'series' && (
        <>
          <path d="M5 22v10h14m6 0h14V22M19 27v10m6-8v6M5 22v-6h34v6" />
          {[13, 31].map((x) => (
            <g key={x} transform={`translate(${x} 16)`}>
              <circle r="7" fill="#ffedab" />
              <path d="m-3-3 6 6m-6 0 6-6" />
            </g>
          ))}
        </>
      )}
      {kind === 'fault' && (
        <>
          <circle cx="19" cy="19" r="13" fill="#ffede7" />
          <path d="m29 29 9 9" strokeWidth="4" />
          <path d="M6 20h9m1 0 7-7m1 7h8" />
          <circle cx="15" cy="20" r="1.5" />
          <circle cx="24" cy="20" r="1.5" />
        </>
      )}
      {kind === 'slider' && (
        <>
          <path d="M3 26h38M22 9h15" />
          <rect x="7" y="20" width="30" height="12" rx="2" fill="#bcf0e4" />
          <path d="M22 9v15m-4-4 4 4 4-4M12 25v6m5-4v4m5-4v4m5-4v4m5-6v6" />
        </>
      )}
      {kind === 'meter' && (
        <>
          <rect x="5" y="7" width="34" height="30" rx="6" fill="#e6eaff" />
          <path d="M10 19q12-13 24 0m-12 6 7-10M11 32h5m-2.5-2.5v5M28 32h5" />
          <circle cx="22" cy="25" r="1.8" fill="currentColor" />
        </>
      )}
    </svg>
  )
}

export function QuickStart({
  start,
  companionRef,
}: {
  start: (kind: QuickExperimentKind) => void
  companionRef?: Ref<HTMLSpanElement>
}) {
  return (
    <div className="lab-start">
      <header className="lab-welcome">
        <span data-lab-anchor="" ref={companionRef} />
        <div>
          <h1>一起做个电路实验吧</h1>
          <p>
            <span className="lab-greeting">你好，我是小路。</span>
            不用登录，选好实验就能动手。
          </p>
        </div>
      </header>
      <button type="button" className="lab-feature" onClick={() => start('parallel')}>
        <span>
          <strong>两灯并联</strong>
          <span>取下 L₁，L₂ 还会亮吗？</span>
          <span className="lab-action">
            开始实验
            <svg
              width="18"
              height="18"
              viewBox="0 0 20 20"
              stroke="currentColor"
              strokeWidth="1.8"
              fill="none"
              aria-hidden="true"
            >
              <path d="M2 10h15m-6-6 6 6-6 6" />
            </svg>
          </span>
        </span>
        <ParallelDiagram />
      </button>
      <div className="lab-choices">
        {choices.map(([kind, title, hint]) => (
          <button key={kind} type="button" data-lab-kind={kind} onClick={() => start(kind)}>
            <ExperimentIcon kind={kind} />
            <span>
              <strong>{title}</strong>
              <span>{hint}</span>
            </span>
            <svg
              width="16"
              height="16"
              viewBox="0 0 16 16"
              stroke="currentColor"
              strokeWidth="1.6"
              fill="none"
              aria-hidden="true"
            >
              <path d="m6 3 5 5-5 5" />
            </svg>
          </button>
        ))}
      </div>
    </div>
  )
}

type GuideProps = {
  kind: QuickExperimentKind
  graph: CircuitGraph
  inspect: typeof inspectCircuit
  back: () => void
  dismiss: () => void
  companionRef?: Ref<HTMLSpanElement>
}

function nextStep({ graph, kind, inspect }: GuideProps) {
  const part = (id: string) => graph.parts.find((p) => p.id === id)
  const control = part('S')
  if (!control || control.kind !== 'switch') {
    return '电路已改动，试试检查接线，看看电流能否形成通路。'
  }
  if (!control.closed) {
    return kind === 'fault'
      ? '点击开关 S 合闸，找出不亮的灯，再断开开关检查接线。'
      : '点击开关 S 合闸，观察' + (kind === 'meter' ? '电压表和电流表的读数。' : '灯泡的亮度。')
  }
  const { metrics, findings } = inspect(graph)
  const lit = (id: string) => (metrics.get(id)?.brightness ?? 0) > 0
  if (kind === 'series' || kind === 'parallel') {
    const lamps = graph.parts.filter((p) => p.kind === 'lamp')
    const removed = lamps.find((lamp) => !lamp.closed)
    const other = lamps.find((lamp) => lamp.closed)
    if (lamps.length === 2 && removed && other) {
      const result = lit(other.id) ? '仍然亮着，它所在的支路仍然闭合。' : '熄灭了。试着找出断开的通路。'
      return `取下 ${removed.id} 后，${other.id} ${result}`
    }
    if (lamps.length === 2 && !other) {
      return '点击两只灯座装回灯泡，再试试只取下一盏灯。'
    }
  }
  if (kind === 'fault' && !lit('L2') && lit('L1')) {
    return 'L2 没亮。断开 S，检查 L2 右端和右下接线点之间是否缺少导线。'
  }
  if (findings.length) {
    return '点击画布上的编号查看接线提示，断开 S 后再调整线路。'
  }
  if (kind === 'meter') {
    const u = metrics.get('V')?.meterDisplay
    const i = metrics.get('A')
    return u && i?.meterDisplay && i.current
      ? `电压 ${u}，电流 ${i.meterDisplay}。用 R = U/I 算一算，再调节 Rp 验证。`
      : '点击电表查看读数，检查电流表是否串联、电压表是否并联。'
  }
  if (kind === 'slider') {
    return part('Rp')?.setting === 100
      ? '点击变阻器 Rp，在面板中向左移动滑片，观察灯泡的亮度。'
      : '看看灯泡亮度的变化。将滑片移回右端，再比较一次。'
  }
  if (kind === 'fault') {
    return lit('L1') && lit('L2')
      ? '两盏灯都亮了！两条支路都已接通。'
      : '断开 S，对照两条支路检查接线。'
  }
  return lit('L1') && lit('L2')
    ? '两盏灯都亮了！点击 L1 取下灯泡，观察 L2 会怎样。'
    : '检查接线和灯泡两端的电压，看看为什么没有全部点亮。'
}

export function ExperimentGuide(props: GuideProps) {
  return (
    <div className="lab-guide">
      <span data-lab-anchor="" ref={props.companionRef} />
      <span role="status">{nextStep(props)}</span>
      <button type="button" onClick={props.back}>
        换个实验
      </button>
      <button type="button" onClick={props.dismiss} aria-label="关闭实验提示">
        ×
      </button>
    </div>
  )
}
