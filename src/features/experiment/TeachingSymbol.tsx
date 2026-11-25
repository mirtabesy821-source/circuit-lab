import { teachingNames, portsFor, type TeachingKind } from './teachingParts.js'

const leads = <path d="M-38 0 H-17 M17 0 H38" />
const mark = (value: string, x = 0, y = 5) => (
  <text x={x} y={y} textAnchor="middle" fontSize="13" fill="currentColor" stroke="none">
    {value}
  </text>
)
const meterLetters = { ammeter: 'A', voltmeter: 'V', galvanometer: 'G', motor: 'M' }
const resistor = (
  <>
    <path d="M-38 0 H-17 M17 0 H38" />
    <rect x="-17" y="-6" width="34" height="12" />
  </>
)

export function TeachingSymbol({
  kind,
  physical,
  closed,
}: {
  kind: TeachingKind
  physical: boolean
  closed: boolean
}) {
  if (physical) {
    if (kind === 'earth') {
      return <path d="M-38 0 H0 V9 M-12 9 H12 M-8 14 H8 M-4 19 H4" />
    }
    const ports = portsFor(kind)
    return (
      <g stroke="#485b70" strokeWidth="1.6">
        {ports.map(({ x, y }, i) => (
          <path key={i} d={`M${x} ${y} H${x < 0 ? -24 : 24}`} />
        ))}
        <rect x="-25" y="-25" width="50" height="48" rx="5" fill="#e2e8ee" />
        {kind in meterLetters && kind !== 'motor' ? (
          <>
            <path d="M-17 5 V-15 Q0 -21 17 -15 V5 Z" fill="#fdfbf1" />
            <path d="M-13 -8 Q0 -15 13 -8 M-11 -8 l1 3 M0 -13 v4 M11 -8 l-1 3" />
            {mark(meterLetters[kind as keyof typeof meterLetters], 0, 16)}
            {mark('+', -29, -5)}
            {mark('−', 29, -5)}
          </>
        ) : kind === 'rheostat' || kind === 'inductor' || kind === 'transformer' ? (
          <>
            <rect x="-17" y="-10" width="34" height="21" fill="#bd926a" />
            {[-12, -7, -2, 3, 8, 13].map((x) => (
              <path key={x} d={`M${x} -10 v21`} />
            ))}
            {kind === 'rheostat' && <path d="M-18 -17 H18 M3 -21 V-8" strokeWidth="3" />}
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
          <circle key={i} cx={x < 0 ? -24 : 24} cy={y} r="2.6" fill="#fff" />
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
          {mark(meterLetters[kind])}
          {kind !== 'motor' && (
            <>
              {mark('+', -26, -5)}
              {mark('−', 26, -5)}
            </>
          )}
        </>
      )
    case 'resistor':
      return resistor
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
    case 'rheostat':
      return (
        <>
          {resistor}
          <path d="M-38 -24 H38 M0 -24 V-8 m-4 -5 l4 5 4 -5" />
        </>
      )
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
          <path d="M-17 0 H17" />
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
