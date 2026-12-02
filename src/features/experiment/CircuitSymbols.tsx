import type { Part } from './board.js'
import { isTeachingPart, type TeachingKind } from './teachingParts.js'
import { TeachingSymbol } from './TeachingSymbol.js'
import type { ApplianceId } from './contract.js'
import type { OperatingState } from './inspectCircuit.js'
import styles from './CircuitCanvas.module.css'

function Switch({ physical, closed, bladeBelow }: { physical: boolean; closed: boolean; bladeBelow?: boolean }) {
  return (
    <g transform={bladeBelow ? 'scale(1 -1)' : undefined}>
      <path d={physical ? 'M-38 0 H-19 M19 -8 V0 H38' : 'M-38 0 H-19 M19 0 H38'} />
      {physical && (
        <rect x="-30" y="-7" width="60" height="15" rx="4" fill="#d4d8de" stroke="#727b87" />
      )}
      <g className={physical ? styles.hardware : styles.contacts}>
        {physical && <path d="M-30 0 H-19 M19 -8 V0 H30" fill="none" />}
        <path
          d={closed ? (physical ? 'M-19 0 L19 -8' : 'M-19 0 H19') : 'M-19 0 L10 -25'}
          strokeWidth={physical ? 4 : 2.6}
        />
        {physical && (
          <path d={closed ? 'M0 -4 L14 -7' : 'M-4 -13 L7 -22'} stroke="#bc5640" strokeWidth="7" />
        )}
        <circle cx="-19" cy="0" r={physical ? 4.3 : 3.3} />
        <circle cx="19" cy={physical ? -8 : 0} r={physical ? 4.3 : 3.3} />
      </g>
    </g>
  )
}

function Supply({ physical, ac, bench }: { physical: boolean; ac: boolean; bench: boolean }) {
  if (!physical) {
    if (ac || bench) {
      return (
        <>
          <path d="M-38 0 H-16 M16 0 H38" />
          <circle r="16" className={styles.contacts} />
          {ac ? <path d="M-10 0 Q-5 -13 0 0 T10 0" /> : <path d="M-12 0 H-4 M-8 -4 V4 M4 0 H12" />}
        </>
      )
    }
    return (
      <>
        <path d="M-38 0 H-4 M5 0 H38 M-4 -16 V16" />
        <path d="M5 -8 V8" strokeWidth="4" />
        <g className={styles.polarity}>
          <text x="-17" y="-9">
            +
          </text>
          <text x="16" y="-9">
            −
          </text>
        </g>
      </>
    )
  }
  return (
    <>
      {!ac && !bench && <path d="M-38 0 H-26 M26 0 H38" />}
      {ac || bench ? (
        <g stroke="#536173" strokeWidth="1.6">
          <rect x="-26" y="-18" width="52" height="36" rx="5" fill="#e6e9ee" />
          <rect x="-18" y="-12" width="36" height="15" rx="2" fill="#384a5a" />
          <path d={ac ? 'M-11 -4 Q-6 -13 0 -5 T11 -5' : 'M-11 -7 H11 M-11 -3 H-6 M-2 -3 H3 M7 -3 H11'} stroke="#a8e3d7" />
          <path d="M-38 0 H-30 V10 H-14 M14 10 H30 V0 H38" stroke="currentColor" fill="none" />
          <circle cx="-14" cy="10" r="2.7" fill="#c66150" />
          <circle cx="14" cy="10" r="2.7" fill="#465161" />
        </g>
      ) : (
        <g stroke="#51616c" strokeWidth="1.5">
          <rect x="-28" y="-5" width="6" height="10" rx="1" fill="#a9b5bc" />
          <rect x="-23" y="-12" width="49" height="24" rx="4" fill="#425665" />
          <path
            d="M-20 -11 H-8 V11 H-20 Q-23 11 -23 8 V-8 Q-23 -11 -20 -11"
            fill="#d1a071"
            stroke="none"
          />
          <path d="M-20 0 H-12 M-16 -4 V4 M13 0 H20" stroke="#fff" />
        </g>
      )}
    </>
  )
}

function Lamp({
  physical,
  connected,
  active,
  brightness = 1,
  overloaded,
  operatingState,
}: {
  physical: boolean
  connected: boolean
  active: boolean
  brightness?: number
  overloaded?: boolean
  operatingState?: OperatingState
}) {
  const burned = operatingState === 'burned'
  const lit =
    active &&
    !burned &&
    operatingState !== 'undervoltage' &&
    brightness > 0
  const dim = operatingState === 'dim'
  return (
    <>
      {lit && (
        <circle
          cy={physical ? -19 : 0}
          r={physical ? 17 + 4 * brightness : 18 + 4 * brightness}
          fill={overloaded ? '#ff7a45' : '#ffcf4d'}
          opacity={Math.min(0.48, 0.1 + 0.24 * brightness)}
          stroke={overloaded ? '#d9480f' : 'none'}
          strokeWidth={overloaded ? 1.5 : 0}
        />
      )}
      <path d={connected ? 'M-38 0 H-15' : 'M-38 0 H-31 M-21 0 H-15'} />
      <path d="M15 0 H38" />
      {physical ? (
        <g stroke="#636771" strokeWidth="1.6">
          <rect x="-19" y="-3" width="38" height="12" rx="3" fill="#bbbfc6" />
          <path
            d="M-8 0 V-5 C-8 -9 -14 -11 -14 -19 A14 14 0 1 1 14 -19 C14 -11 8 -9 8 -5 V0Z"
            fill={
              burned
                ? '#c7ccd2'
                : lit
                  ? overloaded
                    ? '#ffb26b'
                    : dim
                      ? '#fff1ad'
                      : '#ffdc72'
                  : '#e8edf0'
            }
          />
          {burned ? (
            <>
              <path d="M-5 -3 L-7 -19 L-3 -15 M3 -15 L7 -19 L5 -3 M-8 -3 H8" />
              <path d="M-3 -22 L3 -16 M-3 -16 L3 -22" stroke="#c92a2a" strokeWidth="1.8" />
            </>
          ) : (
            <path d="M-5 -3 L-7 -19 L-3 -15 L0 -19 L3 -15 L7 -19 L5 -3 M-8 -3 H8" />
          )}
        </g>
      ) : (
        <>
          <circle
            r="15"
            className={lit ? styles.litLamp : styles.contacts}
            fill={burned ? '#dde2e8' : undefined}
            fillOpacity={lit ? Math.min(1, 0.35 + 0.55 * brightness) : undefined}
          />
          {burned ? (
            <path
              d="M-10.6 -10.6 L-3.5 -3.5 M3.5 3.5 L10.6 10.6 M-10.6 10.6 L-3.5 3.5 M3.5 -3.5 L10.6 -10.6"
              stroke="#c92a2a"
            />
          ) : (
            <path d="M-10.6 -10.6 L10.6 10.6 M-10.6 10.6 L10.6 -10.6" />
          )}
        </>
      )}
    </>
  )
}

function Appliance({ kind, active }: { kind: ApplianceId; active: boolean }) {
  switch (kind) {
    case 'microwave':
      return (
        <g>
          <rect x="-29" y="-17" width="58" height="34" rx="4" fill="#d4dbdf" />
          <rect
            x="-24"
            y="-12"
            width="34"
            height="22"
            rx="2"
            fill={active ? '#819999' : '#4d626e'}
          />
          <path d="M-19 5 L-5 -7 M-12 6 L1 -5" stroke="#9babb3" />
          <rect x="16" y="-11" width="8" height="5" rx="1" fill={active ? '#84d2ab' : '#84908e'} />
          <circle cx="20" cy="4" r="3.5" fill="#aab4bc" />
        </g>
      )
    case 'fridge':
      return (
        <g>
          <rect x="-17" y="-24" width="34" height="49" rx="5" fill="#d9e5e2" />
          <path d="M-17 -7 H17 M-11 -17 V-12 M-11 -2 V8" />
          <path d="M-13 25 V27 M13 25 V27" />
        </g>
      )
    case 'tv':
      return (
        <g>
          <rect x="-29" y="-19" width="58" height="35" rx="3" fill="#3e4a58" />
          <rect
            x="-25"
            y="-15"
            width="50"
            height="26"
            rx="1"
            fill={active ? '#81b4c3' : '#637887'}
          />
          <path d="M-21 6 L-4 -11" stroke="#92a7ae" />
          <path d="M0 16 V22 M-12 22 H12" strokeWidth="3" />
        </g>
      )
    case 'fan':
      return (
        <g>
          <path d="M0 10 V24 M-11 25 H11" strokeWidth="3" />
          <circle cy="-5" r="20" fill="#d9e4e4" />
          {[0, 120, 240].map((angle) => (
            <path
              key={angle}
              transform={`rotate(${angle} 0 -5)`}
              d="M0 -5 Q-16 -10 -8 -18 Q0 -24 0 -5Z"
              fill="#81a3a5"
            />
          ))}
          <circle cy="-5" r="3" fill="#536b76" />
        </g>
      )
    case 'washer':
      return (
        <g>
          <rect x="-21" y="-23" width="42" height="47" rx="4" fill="#d8e0e6" />
          <path d="M-20 -12 H20 M-15 -17 H-5" />
          <circle cx="14" cy="-17" r="2" fill="#95acb4" />
          <circle cy="5" r="13" fill="#a8b9c2" />
          <circle cy="5" r="9" fill="#687f8b" />
          <path d="M-7 8 Q0 3 7 7" stroke="#b6d5d9" />
        </g>
      )
  }
}

export function CircuitSymbol({
  part,
  benchSupply = false,
  physical,
  closed,
  active,
  brightness,
  overloaded,
  operatingState,
  connectedPins,
  wiperAnchor,
  meterState,
  meterFraction,
  maxResistance,
}: {
  part: Omit<Part, 'kind'> & { kind: Part['kind'] | TeachingKind; rotation?: 270; flipped?: boolean; bladeBelow?: boolean; setting?: number }
  physical: boolean
  closed: boolean
  active: boolean
  benchSupply?: boolean
  brightness?: number
  overloaded?: boolean
  operatingState?: OperatingState
  connectedPins?: readonly boolean[]
  wiperAnchor?: number
  meterState?: string
  meterFraction?: number
  maxResistance?: number
}) {
  const { kind, name } = part
  if (isTeachingPart(kind)) {
    return (
      <TeachingSymbol
        kind={kind}
        physical={physical}
        closed={closed}
        connectedPins={connectedPins}
        wiperAnchor={wiperAnchor}
        rotation={part.rotation}
        flipped={part.flipped}
        setting={part.setting}
        active={active}
        operatingState={operatingState}
        meterState={meterState}
        meterFraction={meterFraction}
        maxResistance={maxResistance}
      />
    )
  }
  if (kind === 'switch') {
    return <Switch physical={physical} closed={closed} bladeBelow={part.bladeBelow} />
  }
  if (kind === 'ac' || kind === 'cell') {
    return <Supply ac={kind === 'ac'} physical={physical} bench={benchSupply} />
  }
  if (kind === 'lamp') {
    return (
      <Lamp
        physical={physical}
        connected={closed}
        active={active}
        brightness={brightness}
        overloaded={overloaded}
        operatingState={operatingState}
      />
    )
  }
  const working =
    active && operatingState !== 'undervoltage' && operatingState !== 'burned'
  if (physical) {
    const edge = { microwave: 29, fridge: 17, tv: 29, fan: 19, washer: 21 }[kind]
    return (
      <>
        <path d={`M-38 0 H${-edge} M${edge} 0 H38`} />
        <g stroke="#53616b" strokeWidth="1.5">
          <Appliance kind={kind} active={working} />
        </g>
      </>
    )
  }
  return (
    <>
      <path d="M-38 0 H-31 M31 0 H38" />
      <rect className={styles.contacts} x="-31" y="-15" width="62" height="30" />
      <text className={styles.blockLabel} y="5">
        {name}
      </text>
    </>
  )
}
