import { useState, useSyncExternalStore } from 'react'
import { hexColor } from '../book/pageStyle'
import type { ReaderScene } from '../engine/scene'
import { ArtworkControls, ArtworkSlider, SavedLooks } from './ArtworkControls'
import './page-background.css'
import { t } from '../i18n'
import { PAGE_COLORS } from '../settings'
import { useReader } from '../store/useReader'
import { SurfaceOptions } from './SurfaceOptions'

export function PageColorOptions() {
  const scene = useReader(s => s.scene)
  return scene ? <PaperEditor scene={scene} /> : null
}

function Paint({ label, color, change }: { label: string; color: string; change: (color: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  return <div className="paper-paint">
    <label>{label}<input type="color" value={color} onChange={e => { setDraft(null); change(e.currentTarget.value) }} /></label>
    <input type="text" aria-label={t('{0} hex code', label)} spellCheck={false} maxLength={7}
      value={draft ?? color} aria-invalid={draft !== null && !hexColor(draft)}
      onBlur={() => setDraft(null)} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }}
      onChange={e => {
        const text = e.currentTarget.value
        const next = text.startsWith('#') ? text : '#' + text
        setDraft(next)
        if (hexColor(next)) change(next)
      }} />
  </div>
}

function PaperEditor({ scene }: { scene: ReaderScene }) {
  const library = scene.pageBackground
  const { value: v, picture } = useSyncExternalStore(library.subscribe, library.snapshot)
  const custom = v.mode !== 'preset'
  const image = v.mode === 'image'
  const [red, green, blue] = [1, 3, 5].map(start => parseInt(v.color.slice(start, start + 2), 16))
  const suggestedInk = 0.299 * red + 0.587 * green + 0.114 * blue < 128 ? '#f4eedf' : '#28231d'
  const option = (mode: typeof v.mode, label: string) => <button type="button" aria-pressed={v.mode === mode}
    onClick={() => library.set({ mode })}>{label}</button>
  return <div className="appearance-section art-editor paper-editor">
    <SurfaceOptions label={t('Page color')} value={custom ? '' : scene.pageColor} items={PAGE_COLORS}
      onChange={id => { if (id) scene.setPageColor(id) }} />
    <div className="art-actions paper-modes">
      {option('preset', t('Paper presets'))}
      {option('color', t('Solid color'))}
      {option('image', t('Page image'))}
    </div>
    {custom && <>
      <Paint label={t('Paper base')} color={v.color} change={color => library.set({ color })} />
      {image && <>
        <ArtworkControls library={library} maxSide={2048} patch={{ mode: 'image', zoom: 100, x: 50, y: 50 }} />
        {picture && <>
          <div className="art-actions paper-modes">
            <button type="button" aria-pressed={!v.tile} onClick={() => library.set({ tile: false })}>{t('Fill page')}</button>
            <button type="button" aria-pressed={v.tile} onClick={() => library.set({ tile: true })}>{t('Tile image')}</button>
          </div>
          <ArtworkSlider label={t('Image opacity')} value={v.opacity} change={opacity => library.set({ opacity })} />
          <ArtworkSlider label={t('Image scale')} min={100} max={400} value={v.zoom} change={zoom => library.set({ zoom })} />
          {!v.tile && <>
            <ArtworkSlider label={t('Horizontal crop')} value={v.x} change={x => library.set({ x })} />
            <ArtworkSlider label={t('Vertical crop')} value={v.y} change={y => library.set({ y })} />
          </>}
        </>}
      </>}
      <ArtworkSlider label={t('Paper grain')} value={v.grain} change={grain => library.set({ grain })} />
      <label className="paper-check"><input type="checkbox" checked={!!v.ink}
        onChange={e => library.set({ ink: e.currentTarget.checked ? suggestedInk : null })} />{t('Recolor dark print')}</label>
      {v.ink && <Paint label={t('Ink color')} color={v.ink} change={ink => library.set({ ink })} />}
      <SavedLooks library={library} />
      <button type="button" className="art-reset" onClick={() => {
        scene.setPageColor('original')
        library.reset()
      }}>{t('Restore original paper')}</button>
    </>}
  </div>
}
