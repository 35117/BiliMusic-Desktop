import {Type} from '../../shared/icons'
import {useId, useState, type CSSProperties} from 'react'
import {parseTextScaleInput, TEXT_SCALE_DEFAULT, TEXT_SCALE_MIN, TEXT_SCALE_SLIDER_MAX} from '../../domain/textScale'
import {setTextScale, useTextScaleStore} from '../../services/textScale'
import './text-size-settings.css'

export function TextSizeSettings({large = false}: Readonly<{large?: boolean}>) {
  const sliderId = useId()
  const hintId = useId()
  const percent = useTextScaleStore(state => state.percent)
  const [draft, setDraft] = useState<string | null>(null)
  const slider = Math.min(percent, TEXT_SCALE_SLIDER_MAX)
  const enlarged = percent > TEXT_SCALE_SLIDER_MAX

  function commitDraft() {
    const next = draft === null ? undefined : parseTextScaleInput(draft)
    setDraft(null)
    if (next !== undefined) setTextScale(next)
  }

  return (
    <div className={large ? 'large-setting-row text-size-setting' : 'settings-card text-size-setting'} data-enlarged={enlarged || undefined}>
      {!large && (
        <div className="settings-icon">
          <Type aria-hidden="true" />
        </div>
      )}
      <label className="text-size-label" htmlFor={sliderId}>
        文字大小
      </label>
      <div className="text-size-controls">
        <input
          id={sliderId}
          className="text-size-slider"
          data-focus="settings-text-scale"
          type="range"
          min={TEXT_SCALE_MIN}
          max={TEXT_SCALE_SLIDER_MAX}
          step={1}
          value={slider}
          aria-valuetext={`${percent}%`}
          aria-describedby={enlarged ? hintId : undefined}
          style={{'--range-fill': `${(100 * (slider - TEXT_SCALE_MIN)) / (TEXT_SCALE_SLIDER_MAX - TEXT_SCALE_MIN)}%`} as CSSProperties}
          onChange={event => setTextScale(Number(event.currentTarget.value))}
        />
        {percent >= TEXT_SCALE_SLIDER_MAX ? (
          <div className="text-size-custom">
            <input
              aria-label="文字大小百分比"
              aria-describedby={enlarged ? hintId : undefined}
              data-focus="settings-text-scale-custom"
              type="text"
              inputMode="numeric"
              value={draft ?? String(percent)}
              onChange={event => setDraft(event.currentTarget.value)}
              onBlur={commitDraft}
              onKeyDown={event => {
                if (event.key === 'Enter') event.currentTarget.blur()
              }}
            />
            <span aria-hidden="true">%</span>
          </div>
        ) : (
          <output htmlFor={sliderId}>{percent}%</output>
        )}
        <button className="ui-btn ui-btn-secondary" type="button" data-focus="settings-text-scale-reset" aria-label="重置文字大小为 100%" onClick={() => setTextScale(TEXT_SCALE_DEFAULT)}>
          重置
        </button>
      </div>
      {enlarged && (
        <p className="text-size-hint" id={hintId}>
          超过 150% 时，部分定高区域的文字可能裁切。
        </p>
      )}
    </div>
  )
}
