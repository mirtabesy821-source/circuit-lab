import { teachingNames, portsFor, RHEOSTAT_WIPER_Y, type TeachingKind } from './teachingParts.js'
import type { OperatingState } from './inspectCircuit.js'
import ui from './Editor.module.css'

const leads = <path d="M-38 0 H-17 M17 0 H38" />
const mark = (value: string, x = 0, y = 5) => (
  <text x={x} y={y} textAnchor="middle" fontSize="13" fill="currentColor" stroke="none">
    {value}
  </text>
)
const meterLetters = { ammeter: 'A', voltmeter: 'V', galvanometer: 'G', motor: 'M' }
const resistor = (
  <>
    <path d="M-38 0 H-24 M24 0 H38" />
    <rect x="-24" y="-6" width="48" height="12" />
  </>
)

export function TeachingSymbol({
  kind,
  physical,
  closed,
  connectedPins,
  rotation,
  flipped,
  setting,
  active,
  operatingState,
  meterState,
  meterFraction,
}: {
  kind: TeachingKind
  physical: boolean
  closed: boolean
  connectedPins?: readonly boolean[]
  rotation?: 270
  flipped?: boolean
  setting?: number
  active: boolean
  operatingState?: OperatingState
  meterState?: string
  meterFraction?: number
}) {
  const wiperX = ((setting ?? 50) - 50) * 0.44
  const upright = `scale(${flipped ? -1 : 1} 1) rotate(${rotation ? 90 : 0})`
  const functional =
    active &&
    operatingState !== 'undervoltage' &&
    operatingState !== 'burned' &&
    operatingState !== 'blown'
  const intactFuse = closed && operatingState !== 'blown'
  const buzzer = (
    <>
      <circle r="11" fill={physical ? '#485b70' : 'none'} />
      <path d="M-4 4 Q0 -8 4 4" />
      {functional && <path d="M11 -13 Q19 -8 17 -2 M15 -18 Q26 -12 23 -2" />}
    </>
  )
  if (physical) {
    if (kind === 'earth') {
      return <path d="M-38 0 H0 V9 M-12 9 H12 M-8 14 H8 M-4 19 H4" />
    }
    const ports = portsFor(kind)
    return (
      <g stroke="#485b70" strokeWidth="1.6">
        {ports.map(({ x, y }, i) => (
          <path key={i} d={`M${x} ${y} H${x < 0 ? -24 : 24} V${Math.max(y, -24)}`} />
        ))}
        <rect
          x="-25"
          y={kind === 'resistor' ? -11 : -25}
          width="50"
          height={kind === 'resistor' ? 22 : 48}
          rx="5"
          fill="#e2e8ee"
        />
        {kind in meterLetters && kind !== 'motor' ? (
          <>
            <g data-meter-face="" transform={upright}>
              <path d="M-17 5 V-15 Q0 -21 17 -15 V5 Z" fill="#fdfbf1" />
              <path d="M-13 -8 Q0 -15 13 -8 M-11 -8 l1 3 M0 -13 v4 M11 -8 l-1 3" />
              {(meterFraction !== undefined || meterState) && (
                <path
                  d="M0 1 V-11"
                  transform={`rotate(${
                    meterFraction !== undefined
                      ? Math.max(-42, Math.min(42, meterFraction * 36))
                      : meterState === '反向偏转'
                        ? -34
                        : meterState === '正向偏转' || meterState === '有电压'
                          ? 34
                          : 0
                  } 0 1)`}
                  stroke="#aa4539"
                />
              )}
              {mark(meterLetters[kind as keyof typeof meterLetters], 0, 16)}
            </g>
            <g transform={rotation && 'rotate(90 -29 -5)'}>{mark('+', -29, -5)}</g>
            <g transform={rotation && 'rotate(90 29 -5)'}>{mark('−', 29, -5)}</g>
          </>
        ) : kind === 'rheostat' || kind === 'inductor' || kind === 'transformer' ? (
          <>
            <rect x="-17" y="-10" width="34" height="21" fill="#bd926a" />
            {[-12, -7, -2, 3, 8, 13].map((x) => (
              <path key={x} d={`M${x} -10 v21`} />
            ))}
            {kind === 'rheostat' && <path d={`M-22 -17 H22 M${wiperX} -21 V-8`} strokeWidth="3" />}
          </>
        ) : kind === 'resistor' || kind === 'thermistor' || kind === 'photoresistor' ? (
          <>
            <path d="M-24 0 H24" />
            <rect x="-15" y="-5" width="30" height="10" rx="4" fill="#d7bb8a" />
            {[-7, 0, 7].map((x, i) => (
              <path
                key={x}
                stroke={['#87533d', '#55556f', '#936630'][i]}
                strokeWidth="3"
                d={`M${x} -5 v10`}
              />
            ))}
          </>
        ) : kind === 'led' ? (
          <circle
            cy="-1"
            r="10"
            fill={operatingState === 'burned' ? '#7c828a' : functional ? '#ffbc44' : '#d5a39a'}
          />
        ) : kind === 'fuse' ? (
          <>
            <path d={intactFuse ? 'M-18 -12 H18' : 'M-18 -12 H-4 M4 -12 H18'} />
            {mark('F', 0, 8)}
          </>
        ) : kind === 'resistanceBox' ? (
          <>
            {[-13, 0, 13].map((x) => (
              <circle key={x} cx={x} cy="-8" r="4" fill="#485b70" />
            ))}
            {mark((setting ?? 10) + ' Ω', 0, 14)}
          </>
        ) : kind === 'buzzer' ? (
          buzzer
        ) : kind === 'changeover' ? (
          <path d={`M-24 0 H-10 L24 ${closed ? -14 : 14}`} strokeWidth="3" />
        ) : (
          mark(
            (
              {
                motor: 'M',
                relay: 'K',
                diode: 'D',
                led: 'LED',
                capacitor: 'C',
                fuse: 'F',
              } as Partial<Record<TeachingKind, string>>
            )[kind] ?? teachingNames[kind]
          )
        )}
        {ports.map(({ x, y }, i) => (
          <circle key={i} cx={x < 0 ? -24 : 24} cy={Math.max(y, -24)} r="2.6" fill="#fff" />
        ))}
      </g>
    )
  }
  switch (kind) {
    case 'ammeter':
    case 'voltmeter':
    case 'galvanometer':
    case 'motor':
      return (
        <>
          {leads}
          <circle r="17" />
          <g data-meter-face="" transform={upright}>
            {kind === 'ammeter' || kind === 'voltmeter' ? (
              <text
                y="7"
                textAnchor="middle"
                fill="currentColor"
                stroke="none"
                fontFamily="Georgia, serif"
                fontWeight="600"
                fontSize="21"
              >
                {meterLetters[kind]}
              </text>
            ) : (
              mark(meterLetters[kind])
            )}
          </g>
          {kind !== 'motor' && (
            <g className={kind === 'galvanometer' ? undefined : ui.meterPolarity}>
              <g transform={rotation && 'rotate(90 -26 -5)'}>{mark('+', -26, -5)}</g>
              <g transform={rotation && 'rotate(90 26 -5)'}>{mark('−', 26, -5)}</g>
            </g>
          )}
        </>
      )
    case 'resistor':
      return resistor
    case 'buzzer':
      return (
        <>
          {buzzer}
          <path d="M-38 0 H-11 M11 0 H38" />
        </>
      )
    case 'resistanceBox':
      return (
        <>
          {resistor}
          {mark((setting ?? 10) + ' Ω', 0, -12)}
        </>
      )
    case 'thermistor':
      return (
        <>
          {resistor}
          <path d="M-13 12 h6 L9 -13" />
          {mark('t°', 17, -11)}
        </>
      )
    case 'photoresistor':
      return (
        <>
          {resistor}
          <path d="M-13 -23 l8 12 m-5 -2 l5 2 v-5 M-2 -23 l8 12 m-5 -2 l5 2 v-5" />
        </>
      )
    case 'rheostat': {
      const [leftFixed, rightFixed, leftWiper, rightWiper] = connectedPins ?? []
      const limiter = leftFixed !== rightFixed && leftWiper !== rightWiper
      const leads = [
        'M-38 0 H-24',
        'M24 0 H38',
        `M-38 ${RHEOSTAT_WIPER_Y} H0`,
        `M0 ${RHEOSTAT_WIPER_Y} H38`,
      ]
      return (
        <>
          {leads.map((d, i) => (
            <path
              key={d}
              d={d}
              className={limiter && !connectedPins?.[i] ? ui.symbolEditDetail : undefined}
            />
          ))}
          <rect x="-24" y="-6" width="48" height="12" />
          <path d={`M${wiperX} ${RHEOSTAT_WIPER_Y} V-14`} />
          <path
            d="M-4 -16 L0 -6 L4 -16 Z"
            transform={`translate(${wiperX})`}
            fill="currentColor"
            stroke="none"
          />
          <text
            x={wiperX + (limiter && leftWiper ? 9 : -9)}
            y="-12"
            textAnchor="middle"
            fill="currentColor"
            stroke="none"
            fontFamily="Georgia, serif"
            fontSize="11"
          >
            P
          </text>
        </>
      )
    }
    case 'capacitor':
      return <path d="M-38 0 H-4 M4 0 H38 M-4 -14 V14 M4 -14 V14" />
    case 'inductor':
      return <path d="M-38 0 H-20 q0 -16 10 0 q0 -16 10 0 q0 -16 10 0 q0 -16 10 0 H38" />
    case 'transformer':
      return (
        <path d="M-38 -16 H-13 q12 4 0 8 q12 4 0 8 q12 4 0 8 q12 4 0 8 H-38 M38 -16 H13 q-12 4 0 8 q-12 4 0 8 q-12 4 0 8 q-12 4 0 8 H38 M-2 -21 V21 M2 -21 V21" />
      )
    case 'diode':
    case 'led':
      return (
        <>
          <path d="M-38 0 H-10 M-10 -10 L8 0 -10 10 Z M8 -11 V11 M8 0 H38" />
          {kind === 'led' && <path d="M-2 -12 l8 -10 m-5 2 l5 -2 v5 M6 -8 l8 -10 m-5 2 l5 -2 v5" />}
        </>
      )
    case 'fuse':
      return (
        <>
          {resistor}
          <path d={intactFuse ? 'M-22 0 H22' : 'M-22 0 H-6 M6 0 H22'} />
        </>
      )
    case 'changeover':
      return (
        <>
          <path d={`M-38 0 H-13 L17 ${closed ? -14 : 14} M17 -14 H38 M17 14 H38`} />
          {[
            [-13, 0],
            [17, -14],
            [17, 14],
          ].map(([x, y]) => (
            <circle key={y} cx={x} cy={y} r="2.4" />
          ))}
        </>
      )
    case 'relay':
      return (
        <>
          <path d="M-38 -14 H-18 v6 M-38 14 H-18 v-6" />
          <rect x="-24" y="-8" width="12" height="16" />
          <path d="M-12 0 H0" strokeDasharray="2 3" />
          <path d="M38 0 H1 L20 18 M20 18 H38 M20 -18 H38" />
          <circle cx="1" r="2" />
          <circle cx="20" cy="-18" r="2" />
          <circle cx="20" cy="18" r="2" />
        </>
      )
    case 'earth':
      return <path d="M-38 0 H0 V9 M-12 9 H12 M-8 14 H8 M-4 19 H4" />
  }
}
