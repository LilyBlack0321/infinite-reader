import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { INK } from '../book/pageRender'
import { cropAfterDrag, hexColor, suggestedTextColor } from '../book/pageStyle'
import type { PageBackground } from '../engine/pageBackground'
import type { ReaderScene } from '../engine/scene'
import { ArtworkControls, ArtworkSlider, SavedLooks } from './ArtworkControls'
import './page-background.css'
import { t } from '../i18n'
import { PAGE_COLORS, pageColorOf } from '../settings'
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

function CropPreview({ library, image }: { library: PageBackground; image: HTMLImageElement }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const drag = useRef<{ id: number; left: number; top: number; x: number; y: number } | null>(null)
  const { aspect, width, height, x, y, spread } = library.frame
  const { value } = library.snapshot()
  const horizontal = width < 1 - 1e-6
  const vertical = height < 1 - 1e-6
  const movable = horizontal || vertical
  useEffect(() => {
    const c = canvas.current
    if (!c) return
    const g = c.getContext('2d')!
    const w = image.naturalWidth, h = image.naturalHeight
    g.clearRect(0, 0, c.width, c.height)
    g.drawImage(image, x * w, (1 - height - y) * h, width * w, height * h, 0, 0, c.width, c.height)
  }, [image, aspect, width, height, x, y])
  return <>
    <div className="paper-crop">
      <div className="paper-frame" data-spread={spread} style={{ width: Math.min(290, 138 * aspect), aspectRatio: aspect, backgroundColor: value.color }}>
        <canvas ref={canvas} width={Math.round(360 * aspect)} height={360} data-movable={movable}
          aria-label={t('Background crop preview')}
          onPointerDown={e => {
            if (!movable || !e.isPrimary || e.button !== 0) return
            e.currentTarget.setPointerCapture(e.pointerId)
            drag.current = { id: e.pointerId, left: e.clientX, top: e.clientY, x: value.x, y: value.y }
          }}
          onLostPointerCapture={() => { drag.current = null }}
          onPointerMove={e => {
            const start = drag.current
            if (!start || start.id !== e.pointerId) return
            const rect = e.currentTarget.getBoundingClientRect()
            const nx = cropAfterDrag(start.x, (e.clientX - start.left) / rect.width, width)
            const ny = cropAfterDrag(start.y, (e.clientY - start.top) / rect.height, height)
            if (nx !== value.x || ny !== value.y) library.set({ x: nx, y: ny })
          }} />
      </div>
    </div>
    <div className="paper-crop-help">
      <span>{movable ? t('Drag to position the image') : t('Zoom in to reposition')}</span>
      <button type="button" disabled={value.x === 50 && value.y === 50 && value.zoom === 100}
        onClick={() => library.set({ x: 50, y: 50, zoom: 100 })}>{t('Reset crop')}</button>
    </div>
  </>
}

function TextColor({ scene }: { scene: ReaderScene }) {
  const library = scene.pageBackground
  const { value: v, picture } = library.snapshot()
  const paper = v.mode === 'preset' ? pageColorOf(scene.pageColor).swatch : v.color
  const ink = v.ink ?? INK
  const suggestion = v.mode === 'image' && picture && v.opacity > 0 ? null : suggestedTextColor(paper, ink)
  const choose = (color: string | null) => library.set({ ink: color, preset: scene.pageColor })
  if (scene.pagination?.fixedLayout) return <p>{t('Switch to reflow to change the font color.')}</p>
  return <div className="paper-text" role="group" aria-label={t('Font color')}>
    <Paint label={t('Font color')} color={ink} change={choose} />
    <div className="paper-inks">
      {['#000000', '#4b3325', '#24405a', '#22483b', '#f5e8c9', '#ffffff'].map(color =>
        <button key={color} type="button" title={color} aria-label={t('Font color {0}', color)}
          aria-pressed={v.ink?.toLowerCase() === color} onClick={() => choose(color)}>
          <span style={{ backgroundColor: color }} />
        </button>)}
      <button type="button" className="paper-ink-reset" disabled={!v.ink} onClick={() => choose(null)}>
        {t('Reset text')}
      </button>
    </div>
    {suggestion && <div className="paper-contrast">
      <span>{t('Low contrast with the paper')}</span>
      <button type="button" onClick={() => choose(suggestion)}>
        {suggestion === '#ffffff' ? t('Use white text') : t('Use black text')}
      </button>
    </div>}
  </div>
}

function PaperEditor({ scene }: { scene: ReaderScene }) {
  const library = scene.pageBackground
  const { value: v, picture } = useSyncExternalStore(library.subscribe, library.snapshot)
  const custom = v.mode !== 'preset'
  const image = v.mode === 'image'
  const frame = library.frame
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
    {custom && <Paint label={t('Paper base')} color={v.color} change={color => library.set({ color })} />}
    <TextColor scene={scene} />
    {custom && <>
      {image && <>
        <ArtworkControls library={library} maxSide={2048} patch={{ mode: 'image', spread: 'auto', tile: false, zoom: 100, x: 50, y: 50 }} />
        {picture && <>
          <div className="art-actions paper-modes" role="group" aria-label={t('Image layout')}>
            <button type="button" aria-pressed={!v.tile && !frame.paired} onClick={() => library.set({ tile: false, spread: false })}>{t('Fill page')}</button>
            <button type="button" aria-pressed={frame.paired} onClick={() => library.set({ tile: false, spread: true })}>{t('Two-page spread')}</button>
            <button type="button" aria-pressed={v.tile} onClick={() => library.set({ tile: true })}>{t('Tile image')}</button>
          </div>
          {frame.paired && !frame.spread && <p>{t('The full crop spans both pages when reading in two-page mode.')}</p>}
          {!v.tile && <CropPreview library={library} image={picture.image} />}
          <ArtworkSlider label={t('Image opacity')} value={v.opacity} change={opacity => library.set({ opacity })} />
          <ArtworkSlider label={t('Image scale')} min={100} max={400} value={v.zoom} change={zoom => library.set({ zoom })} />
          {frame.width < 1 - 1e-6 && !v.tile && <ArtworkSlider label={t('Horizontal crop')} value={v.x} change={x => library.set({ x })} />}
          {frame.height < 1 - 1e-6 && !v.tile && <ArtworkSlider label={t('Vertical crop')} value={v.y} change={y => library.set({ y })} />}
        </>}
      </>}
      <ArtworkSlider label={t('Paper grain')} value={v.grain} change={grain => library.set({ grain })} />
    </>}
    <details className="paper-looks">
      <summary>{t('Save or apply a reading style')}</summary>
      <SavedLooks library={library} />
    </details>
    {(custom || !!v.ink || scene.pageColor !== 'original') && <button type="button" className="art-reset" onClick={() => {
      scene.setPageColor('original')
      library.reset()
    }}>{t('Restore original paper')}</button>}
  </div>
}
