import { useEffect, useRef, useSyncExternalStore } from 'react'
import type { ReaderScene } from '../engine/scene'
import { shapes, styledDesign } from '../book/bookmarkStyle'
import { BOOKMARK_DESIGNS, DEFAULT_BOOKMARK_DESIGN } from '../book/bookmark'
import { drawBookmarkArt } from '../engine/bookmarkArt'
import bird from '../assets/bookmarks/crimson-sunbird.webp'
import { t } from '../i18n'
import { ArtworkControls, ArtworkSlider, SavedLooks } from './ArtworkControls'
import './bookmark-options.css'

export function BookmarkPreview({ scene }: { scene: ReaderScene }) {
  const { value, picture } = useSyncExternalStore(scene.bookmarkStyles.subscribe, scene.bookmarkStyles.snapshot)
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const c = canvas.current
    if (!c) return
    if (picture) return drawBookmarkArt(c, picture.image, value)
    const img = new Image()
    img.onload = () => drawBookmarkArt(c, img, value)
    img.src = bird
    return () => { img.onload = null }
  }, [picture, value])
  const d = styledDesign(value)
  return <canvas className="bookmark-preview" ref={canvas} width={480} height={922}
    style={{ opacity: value.opacity / 100, aspectRatio: String(d.width / d.height) }} />
}

export function BookmarkName({ scene }: { scene: ReaderScene }) {
  const { picture } = useSyncExternalStore(scene.bookmarkStyles.subscribe, scene.bookmarkStyles.snapshot)
  const design = BOOKMARK_DESIGNS[DEFAULT_BOOKMARK_DESIGN]
  return picture ? <strong>{t('Custom bookmark')}</strong> : <>
    <strong>{t(design.zhName)}</strong>
    <span>{design.latinName}</span>
  </>
}

export function BookmarkOptions({ scene }: { scene: ReaderScene }) {
  const library = scene.bookmarkStyles
  const { value: v, picture } = useSyncExternalStore(library.subscribe, library.snapshot)
  const titles = { rounded: t('Rounded corners'), rectangle: t('Rectangle'), oval: t('Oval'),
    tail: t('Swallowtail'), ribbon: t('Pointed ribbon') }
  return <details className="appearance-section art-editor bookmark-editor">
    <summary>{t('Bookmark style')}</summary>
    <div className="bookmark-options-top">
      <div className="bookmark-sample"><BookmarkPreview scene={scene} /></div>
      <div>
        <p>{t('Changes apply to this book. Save a copy to use it in other books.')}</p>
        <ArtworkControls library={library} maxSide={1280} patch={{ border: false }} />
      </div>
    </div>
    <div className="art-actions bookmark-shapes">
      {shapes.map(shape => <button type="button" key={shape} aria-pressed={v.shape === shape}
        title={titles[shape]} aria-label={titles[shape]} onClick={() => library.set({ shape })}>
        <i data-shape={shape} />
      </button>)}
    </div>
    <ArtworkSlider label={t('Bookmark width')} value={v.width} min={45} max={135} change={width => library.set({ width })} />
    <ArtworkSlider label={t('Bookmark height')} value={v.height} min={60} max={140} change={height => library.set({ height })} />
    {v.shape === 'rounded' && <ArtworkSlider label={t('Corner radius')} max={50} value={v.radius} change={radius => library.set({ radius })} />}
    <ArtworkSlider label={t('Bookmark opacity')} min={10} value={v.opacity} change={opacity => library.set({ opacity })} />
    <label className="bookmark-check"><input type="checkbox" checked={v.border}
      onChange={e => library.set({ border: e.currentTarget.checked })} />{t('Bookmark border')}</label>
    {picture && <label className="bookmark-check"><input type="checkbox" checked={v.fit}
      onChange={e => library.set({ fit: e.currentTarget.checked })} />{t('Show full image')}</label>}
    {!scene.phone && <>
      <label className="bookmark-check"><input type="checkbox" checked={v.overText !== null}
        onChange={e => library.set({ overText: e.currentTarget.checked ? 15 : null })} />{t('Adjust fading over text')}</label>
      {v.overText !== null && <ArtworkSlider label={t('Over text')} value={v.overText} change={overText => library.set({ overText })} />}
    </>}
    <SavedLooks library={library} />
    <button type="button" className="art-reset" onClick={() => library.reset()}>{t('Restore original bookmark')}</button>
  </details>
}
