import { useId, useState } from 'react'
import type { ReaderScene } from '../engine/scene'
import { t } from '../i18n'
import { DEFAULT_WHEEL_MODE, DESKTOP_TEXT, PHONE_TEXT, textLimits, type TextLayout, type WheelMode } from '../settings'
import { Icon } from './icons'
import './reading-options.css'

export function TypesettingOptions({ scene }: { scene: ReaderScene }) {
  const id = useId()
  const [values, setValues] = useState(scene.textLayout)
  const defaults = scene.phone ? PHONE_TEXT : DESKTOP_TEXT
  const limits = textLimits(scene.phone)
  const update = (layout: TextLayout) => {
    scene.setTextLayout(layout)
    setValues(scene.textLayout)
  }
  const row = (key: keyof TextLayout, label: string) => {
    const value = values[key]
    const { min, max, step } = limits[key]
    const change = (n: number) => update({ ...values, [key]: n })
    const formatted = key === 'lineHeight' ? value.toFixed(1) + '×' : String(value)
    return <div className={'type-row' + (scene.phone && key === 'fontSize' ? ' phone-type-size' : '')} data-type={key}>
      <label htmlFor={id + key}>{label}</label>
      <output htmlFor={id + key}>{formatted}</output>
      <button type="button" aria-label={key === 'fontSize' ? t('Smaller text') : t('Decrease {0}', label)}
        disabled={value <= min} onClick={() => change(value - step)}><Icon.minus size={15} /></button>
      <input id={id + key} type="range" min={min} max={max} step={step} value={value}
        aria-valuetext={formatted} onChange={e => change(e.currentTarget.valueAsNumber)} />
      <button type="button" aria-label={key === 'fontSize' ? t('Larger text') : t('Increase {0}', label)}
        disabled={value >= max} onClick={() => change(value + step)}><Icon.plus size={15} /></button>
    </div>
  }
  return <section className="appearance-section type-options">
    <div className="type-heading">
      <h2>{t('Body text')}</h2>
      {!scene.pagination?.fixedLayout && <button type="button" disabled={values.fontSize === defaults.fontSize &&
        values.lineHeight === defaults.lineHeight && values.paragraphGap === defaults.paragraphGap}
        onClick={() => update(defaults)}>{t('Reset typography')}</button>}
    </div>
    {scene.pagination?.fixedLayout ? <p>{t('Switch to reflow to adjust text size and spacing.')}</p> : <>
      {row('fontSize', t('Text size'))}
      {row('lineHeight', t('Line spacing'))}
      {row('paragraphGap', t('Paragraph spacing'))}
    </>}
  </section>
}

export function WheelOptions({ scene }: { scene: ReaderScene }) {
  const [mode, setMode] = useState(scene.wheelMode)
  const [remember, setRemember] = useState(scene.rememberBookView)
  const hint = useId()
  const mac = DEFAULT_WHEEL_MODE === 'pan'
  const option = (value: WheelMode, label: string) => <button type="button" data-wheel={value}
    aria-pressed={mode === value} onClick={() => { scene.setWheelMode(value); setMode(value) }}>{label}</button>
  return <section className="appearance-section wheel-options">
    <div className="wheel-row">
      <h2>{t('Mouse wheel')}</h2>
      <div role="group" aria-label={t('Mouse wheel')}>
        {mac && option('pan', t('Pan book'))}
        {option('zoom', t('Zoom book'))}
        {option('turn', t('Turn pages'))}
      </div>
    </div>
    {mode === 'turn' && <p>{t('Scroll down to go forward and up to go back. Hold {0} to zoom.', mac ? '⌘' : 'Ctrl')}</p>}
    <button type="button" className="remember-book-view" role="switch" aria-checked={remember} aria-describedby={hint}
      onClick={() => { scene.setRememberBookView(!remember); setRemember(scene.rememberBookView) }}>
      {t('Remember book position and zoom')}
      <span className="shelf-switch-track" aria-hidden="true"><span className="shelf-switch-thumb" /></span>
    </button>
    <p id={hint}>{t('Saved per book. Press 0 to reset the view.')}</p>
  </section>
}
