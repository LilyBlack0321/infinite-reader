import { useId, useState } from 'react'
import type { ReaderScene } from '../engine/scene'
import { isLocalFont, localFamily, type ReaderFontId } from '../book/fontCatalog'
import { useReader } from '../store/useReader'
import { t } from '../i18n'
import { DEFAULT_WHEEL_MODE, DESKTOP_TEXT, PHONE_TEXT, textLimits, type TextLayout, type WheelMode } from '../settings'
import { Icon } from './icons'
import './reading-options.css'

export function TypesettingOptions({ scene }: { scene: ReaderScene }) {
  const id = useId()
  const [, refresh] = useState(0)
  const values = scene.textLayout
  const font = useReader(s => s.readerFont)
  const quote = useReader(s => s.quoteFont)
  const separate = quote !== 'inherit' && !scene.pagination?.chapterWindow
  const defaults = scene.phone ? PHONE_TEXT : DESKTOP_TEXT
  const limits = textLimits(scene.phone)
  const update = (layout: TextLayout) => {
    scene.setTextLayout(layout)
    refresh(n => n + 1)
  }
  const row = (key: keyof TextLayout, label: string) => {
    const value = values[key]
    const { min, max, step } = limits[key]
    const change = (n: number) => update({ ...scene.textLayout, [key]: n })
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
  const weight = (key: 'fontWeight' | 'quoteWeight', label: string, face: ReaderFontId) => {
    const fixed = isLocalFont(face)
      ? Array.from(document.fonts).some(f => f.family === localFamily(face) && f.weight === '400')
      : face === 'wenkai' || face === 'xiaowei'
    if (!fixed) return row(key, label)
    return <div className="type-row type-weight" data-type={key} role="group" aria-label={label}>
      <span>{label}</span>
      <button type="button" aria-pressed={values[key] < 600}
        onClick={() => update({ ...scene.textLayout, [key]: defaults[key] })}>{t('Regular')}</button>
      <button type="button" aria-pressed={values[key] >= 600}
        onClick={() => update({ ...scene.textLayout, [key]: 660 })}>{t('Bold')}</button>
    </div>
  }
  return <section className="appearance-section type-options">
    <div className="type-heading">
      <h2>{t('阅读排版')}</h2>
      {!scene.pagination?.fixedLayout && <button type="button" disabled={values.fontSize === defaults.fontSize &&
        (!separate || values.quoteWeight === defaults.quoteWeight) &&
        values.fontWeight === defaults.fontWeight && values.lineHeight === defaults.lineHeight && values.paragraphGap === defaults.paragraphGap}
        onClick={() => update(separate ? defaults : { ...defaults, quoteWeight: values.quoteWeight })}>{t('Reset typography')}</button>}
    </div>
    {scene.pagination?.fixedLayout ? <p>{t('Switch to reflow to adjust typography.')}</p> : <>
      {row('fontSize', t('Text size'))}
      {weight('fontWeight', separate ? t('正文字重') : t('Font weight'), font)}
      {separate && weight('quoteWeight', t('引用字重'), quote)}
      {row('lineHeight', t('Line spacing'))}
      {row('paragraphGap', t('Paragraph spacing'))}
    </>}
  </section>
}

export function WheelOptions({ scene }: { scene: ReaderScene }) {
  const [, refresh] = useState(0)
  const mode = scene.wheelMode
  const remember = scene.rememberBookView
  const hint = useId()
  const mac = DEFAULT_WHEEL_MODE === 'pan'
  const option = (value: WheelMode, label: string) => <button type="button" data-wheel={value}
    aria-pressed={mode === value} onClick={() => { scene.setWheelMode(value); refresh(n => n + 1) }}>{label}</button>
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
      onClick={() => { scene.setRememberBookView(!remember); refresh(n => n + 1) }}>
      {t('Remember book position and zoom')}
      <span className="shelf-switch-track" aria-hidden="true"><span className="shelf-switch-thumb" /></span>
    </button>
    <p id={hint}>{t('Saved per book. Press 0 to reset the view.')}</p>
  </section>
}
