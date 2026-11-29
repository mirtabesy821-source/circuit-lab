import { useRef } from 'react'
import { partNames, type Edit, type Piece } from './editorGraph.js'
import type { inspectCircuit } from './inspectCircuit.js'
import {
  formatCurrent,
  formatNum,
  formatPower,
  formatResistance,
  formatVoltage,
  hasCustomParams,
  LAMP_SPEC_PRESETS,
  paramFieldsFor,
  resolvedParams,
  displayPartName,
  usesBenchSupply,
  type ParamFieldSpec,
  type PartParams,
} from './partParams.js'
import { adjustmentFor } from './teachingParts.js'
import ui from './Editor.module.css'

type PartInspectorProps = {
  parts: Piece[]
  selectedId: string | undefined
  inspection: ReturnType<typeof inspectCircuit>
  onSelect: (id: string) => void
  onChange: (edits: Edit[], record?: boolean) => void
  onRemove?: () => void
  onClose: () => void
}

function toggleLabel(part: Piece) {
  switch (part.kind) {
    case 'switch':
      return part.closed ? '闭合 · 点击断开' : '断开 · 点击闭合'
    case 'lamp':
      return part.closed ? '已装入 · 点击取下' : '已取下 · 点击装入'
    case 'fuse':
      return part.closed ? '完好 · 点击熔断' : '已熔断 · 点击更换'
    case 'changeover':
      return part.closed ? '接 b 端 · 切到 c 端' : '接 c 端 · 切到 b 端'
    default:
      return undefined
  }
}

export function PartInspector({
  parts,
  selectedId,
  inspection,
  onSelect,
  onChange,
  onRemove,
  onClose,
}: PartInspectorProps) {
  const configurable = parts.filter((p) => p.kind !== 'junction')
  const part = configurable.find((p) => p.id === selectedId)
  const sliding = useRef(false)
  if (!part) {
    return null
  }
  const fields = paramFieldsFor(part.kind)
  const displayName = displayPartName(part, parts)
  const resolved = resolvedParams(part)
  const isSchematic = inspection.schematic.has(part.id)
  const metric = !isSchematic ? inspection.metrics.get(part.id) : undefined
  const switchText = toggleLabel(part)
  const customized = hasCustomParams(part) || part.name !== partNames[part.kind]

  const getFieldValue = (field: ParamFieldSpec): string | number => {
    if (field.key === 'setting') {
      return part.setting ?? adjustmentFor(part.kind)?.initial ?? 0
    }
    if (field.key === 'range') {
      return resolved.range ?? 'auto'
    }
    if (part.kind === 'voltmeter' && field.key === 'internalResistance') {
      return resolved.internalResistance ?? 0
    }
    const v = resolved[field.key]
    return typeof v === 'number' ? v : 0
  }

  const commitField = (field: ParamFieldSpec, value: string | number, record = true) => {
    if (field.key === 'setting') {
      onChange([{ op: 'adjust', id: part.id, value: Math.round(Number(value)) }], record)
      return
    }
    const patch: Partial<PartParams> = {
      [field.key]: field.key === 'range' ? value : Number(value),
    }
    onChange([{ op: 'configure', id: part.id, params: patch }], record)
  }

  const endSlide = () => {
    sliding.current = false
  }

  return (
    <section className={ui.inspector} aria-label="元器件参数设置">
      <div className={ui.inspectorHeader}>
        <div className={ui.partTabs} role="tablist" aria-label="选择元器件">
          {configurable.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={item.id === part.id}
              className={ui.partTab}
              onClick={() => onSelect(item.id)}
            >
              <span>{item.id}</span>
              <small>{displayPartName(item, parts)}</small>
            </button>
          ))}
        </div>
        <div className={ui.inspectorActions}>
          <button
            type="button"
            onClick={() =>
              onChange([
                { op: 'move', id: part.id, x: part.x, y: part.y, flipped: !part.flipped },
              ])
            }
          >
            {part.flipped ? '取消翻转' : '水平翻转'}
          </button>
          <button
            type="button"
            onClick={() =>
              onChange([
                {
                  op: 'move',
                  id: part.id,
                  x: part.x,
                  y: part.y,
                  rotation: part.rotation === 270 ? null : 270,
                },
              ])
            }
          >
            {part.rotation === 270 ? '横放' : '竖放'}
          </button>
          <button
            type="button"
            disabled={!customized}
            onClick={() => {
              const edits: Edit[] = [
                { op: 'configure', id: part.id, params: null, name: partNames[part.kind] },
              ]
              const adj = adjustmentFor(part.kind)
              if (adj) {
                edits.push({ op: 'adjust', id: part.id, value: adj.initial })
              }
              onChange(edits)
            }}
          >
            恢复默认
          </button>
          {onRemove && (
            <button type="button" onClick={onRemove}>
              删除元件
            </button>
          )}
          <button
            type="button"
            className={ui.inspectorClose}
            aria-label="收起参数设置"
            onClick={onClose}
          >
            ×
          </button>
        </div>
      </div>

      <div className={ui.inspectorBody}>
        <div className={ui.paramGrid}>
          <div className={ui.paramField}>
            <span className={ui.paramLabel}>
              <strong>{part.id}</strong> · {usesBenchSupply(part, parts) ? '直流电源' : partNames[part.kind]}
            </span>
            <div className={ui.paramInputRow}>
              <input
                key={part.id + ':name:' + displayName}
                type="text"
                aria-label="元件名称"
                maxLength={24}
                defaultValue={displayName}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.currentTarget.blur()
                  }
                }}
                onBlur={(e) => {
                  const trimmed = e.currentTarget.value.trim()
                  if (!trimmed) {
                    e.currentTarget.value = displayName
                    return
                  }
                  if (trimmed !== displayName) {
                    onChange([{ op: 'configure', id: part.id, name: trimmed }])
                  }
                }}
              />
              {switchText && (
                <button
                  type="button"
                  aria-pressed={part.closed}
                  onClick={() => onChange([{ op: 'set', id: part.id, closed: !part.closed }])}
                >
                  {switchText}
                </button>
              )}
            </div>
          </div>

          {fields.map((field) => {
            const val = getFieldValue(field)
            if (field.choices) {
              return (
                <div key={field.key} className={ui.paramField}>
                  <span className={ui.paramLabel}>
                    {field.label}
                    {field.unit ? ` (${field.unit})` : ''}
                  </span>
                  <div className={ui.segmented} role="group" aria-label={field.label}>
                    {field.choices.map((choice) => (
                      <button
                        key={String(choice.value)}
                        type="button"
                        aria-pressed={val === choice.value}
                        onClick={() => {
                          if (val !== choice.value) {
                            commitField(field, choice.value)
                          }
                        }}
                      >
                        {choice.label}
                      </button>
                    ))}
                  </div>
                </div>
              )
            }

            const numVal = Number(val)
            const sliderValue =
              field.sliderMin !== undefined && field.sliderMax !== undefined
                ? Math.max(field.sliderMin, Math.min(field.sliderMax, numVal))
                : undefined
            const inputStep = field.step ?? 1
            const inputMin =
              part.kind === 'voltmeter' && field.key === 'internalResistance' ? 0 : (field.min ?? 0)

            return (
              <div key={field.key} className={ui.paramField}>
                <label className={ui.paramLabel} htmlFor={`param-${part.id}-${field.key}`}>
                  {field.label}
                  {field.optionalZeroLabel && numVal === 0 && (
                    <small> · {field.optionalZeroLabel}</small>
                  )}
                </label>
                <div className={ui.paramInputRow}>
                  <input
                    id={`param-${part.id}-${field.key}`}
                    key={`${part.id}:${field.key}:${numVal}`}
                    type="number"
                    min={inputMin}
                    max={field.max}
                    step={inputStep}
                    defaultValue={numVal}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.currentTarget.blur()
                      }
                    }}
                    onBlur={(e) => {
                      const next = e.currentTarget.valueAsNumber
                      if (!Number.isFinite(next)) {
                        e.currentTarget.value = String(numVal)
                        return
                      }
                      const normalized = field.integer ? Math.round(next) : next
                      if (normalized !== numVal) {
                        commitField(field, normalized)
                      }
                    }}
                  />
                  {field.unit && <span className={ui.paramUnit}>{field.unit}</span>}
                  {sliderValue !== undefined && (
                    <input
                      type="range"
                      aria-label={field.label + '滑块'}
                      min={field.sliderMin}
                      max={field.sliderMax}
                      step={field.sliderStep ?? inputStep}
                      value={sliderValue}
                      onChange={(e) => {
                        const firstTick = !sliding.current
                        sliding.current = true
                        commitField(field, Number(e.target.value), firstTick)
                      }}
                      onPointerUp={endSlide}
                      onKeyUp={endSlide}
                      onBlur={endSlide}
                    />
                  )}
                </div>
                {field.presets && (
                  <div className={ui.presetRow}>
                    {field.presets.map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        aria-pressed={Math.abs(numVal - preset.value) < 1e-6}
                        onClick={() => {
                          if (numVal !== preset.value) {
                            commitField(field, preset.value)
                          }
                        }}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )
          })}
        </div>

        {part.kind === 'lamp' && (
          <div className={ui.specRow}>
            <span className={ui.paramLabel}>常用规格：</span>
            <div className={ui.presetRow}>
              {LAMP_SPEC_PRESETS.map((spec) => (
                <button
                  key={spec.label}
                  type="button"
                  aria-pressed={
                    Math.abs((resolved.ratedVoltage ?? 3) - spec.ratedVoltage) < 0.05 &&
                    Math.abs((resolved.resistance ?? 10) - spec.resistance) < 0.2
                  }
                  onClick={() =>
                    onChange([
                      {
                        op: 'configure',
                        id: part.id,
                        params: {
                          ratedVoltage: spec.ratedVoltage,
                          resistance: spec.resistance,
                        },
                      },
                    ])
                  }
                >
                  {spec.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {(part.kind === 'rheostat' ||
          part.kind === 'lamp' ||
          part.kind === 'transformer' ||
          metric) && (
          <div className={ui.telemetryBar}>
            {part.kind === 'rheostat' && (
              <span className={ui.telemetryItem}>
                分段阻值 R_aP={formatResistance(((resolved.maxResistance ?? 20) * (part.setting ?? 50)) / 100)}
                {' · '}R_Pb={formatResistance(((resolved.maxResistance ?? 20) * (100 - (part.setting ?? 50))) / 100)}
              </span>
            )}
            {part.kind === 'lamp' && (
              <span className={ui.telemetryItem}>
                额定功率 {formatPower((resolved.ratedVoltage ?? 3) ** 2 / (resolved.resistance ?? 10))}
              </span>
            )}
            {part.kind === 'transformer' && (
              <span className={ui.telemetryItem}>
                匝数比 n₁:n₂ = {resolved.primaryTurns ?? 200}:{resolved.secondaryTurns ?? 100}
              </span>
            )}
            {metric?.meterDisplay && (
              <span className={ui.telemetryItem}>实测 {metric.meterDisplay}</span>
            )}
            {metric?.resistance !== undefined && part.kind === 'rheostat' && (
              <span className={ui.telemetryItem}>
                接入电阻 {formatResistance(metric.resistance)}
              </span>
            )}
            {metric?.voltage !== undefined && !metric.meterDisplay && (
              <span className={ui.telemetryItem}>
                {part.kind === 'cell' ? '端电压 ' : '电压 '}
                {formatVoltage(metric.voltage)}
              </span>
            )}
            {metric?.current !== undefined && !metric.meterDisplay && (
              <span className={ui.telemetryItem}>电流 {formatCurrent(metric.current)}</span>
            )}
            {metric?.power !== undefined && (
              <span className={ui.telemetryItem}>功率 {formatPower(metric.power)}</span>
            )}
            {metric?.charge !== undefined && (
              <span className={ui.telemetryItem}>电量 {formatNum(metric.charge, 1)} μC</span>
            )}
            {metric?.statusNote ? (
              <span className={metric.overloaded ? ui.telemetryWarn : ui.telemetryNote}>
                {metric.overloaded ? '⚠ ' : ''}
                {metric.statusNote}
              </span>
            ) : (
              metric?.overloaded &&
              metric.overloadReason && (
                <span className={ui.telemetryWarn}>⚠ {metric.overloadReason}</span>
              )
            )}
          </div>
        )}
      </div>
    </section>
  )
}
