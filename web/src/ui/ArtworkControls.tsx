import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ArtworkLibrary } from '../book/artworkLibrary'
import { ARTWORK_TYPES } from '../book/localArtwork'
import { t } from '../i18n'
import './artwork-controls.css'

export function ArtworkControls<T extends object>({ library, maxSide, patch }: {
  library: ArtworkLibrary<T>; maxSide: number; patch: Partial<T>
}) {
  const { picture, busy, error } = useSyncExternalStore(library.subscribe, library.snapshot)
  const input = useRef<HTMLInputElement>(null)
  return <>
    <div className="art-actions">
      <input type="file" hidden ref={input} accept={ARTWORK_TYPES} onChange={e => {
        const file = e.currentTarget.files?.[0]
        e.currentTarget.value = ''
        if (file) void library.upload(file, maxSide, patch)
      }} />
      <button type="button" disabled={busy} onClick={() => input.current?.click()}>
        {picture ? t('Replace image') : t('Choose local image')}
      </button>
      {picture && <button type="button" disabled={busy} onClick={() => library.set({}, null)}>{t('Remove image')}</button>}
    </div>
    <p>{t('PNG, JPEG or WebP · Up to 12 MB · Stored in this browser')}</p>
    {error && <p role="alert">{error === 'image' ? t('Cannot open this image. Try a smaller PNG, JPEG or WebP.') : t('Local storage is unavailable or full.')}</p>}
  </>
}

export function ArtworkSlider({ label, value, min = 0, max = 100, change }: {
  label: string; value: number; min?: number; max?: number; change: (value: number) => void
}) {
  return <label className="art-slider">
    <span>{label}</span>
    <input type="range" min={min} max={max} value={value} onChange={e => change(e.currentTarget.valueAsNumber)} />
    <output>{value}%</output>
  </label>
}

export function SavedLooks<T extends object>({ library }: { library: ArtworkLibrary<T> }) {
  const [names, setNames] = useState<string[]>([])
  const [name, setName] = useState('')
  const [error, setError] = useState(false)
  const [remove, setRemove] = useState('')
  const { busy } = useSyncExternalStore(library.subscribe, library.snapshot)
  useEffect(() => {
    void library.names().then(setNames, () => setError(true))
  }, [library])
  const edit = async (key: string, drop: boolean) => {
    try {
      if (drop) await library.remove(key)
      else await library.save(key)
      setNames(await library.names())
      setName('')
      setRemove('')
      setError(false)
    } catch { setError(true) }
  }
  return <div className="art-saved">
    <div className="art-actions">
      <input type="text" value={name} maxLength={32} placeholder={t('Style name')} aria-label={t('Style name')}
        onChange={e => setName(e.currentTarget.value)} />
      <button type="button" disabled={busy || !name.trim() || names.includes(name.trim())}
        onClick={() => void edit(name.trim(), false)}>{t('Save a copy')}</button>
    </div>
    {error && <p role="alert">{t('Local storage is unavailable or full.')}</p>}
    {names.map(key => <div className="art-actions" key={key}>
      <button type="button" disabled={busy} onClick={() => { setRemove(''); void library.apply(key) }}>{key}</button>
      {remove === key && <button type="button" onClick={() => setRemove('')}>{t('Cancel')}</button>}
      <button type="button" aria-label={remove === key ? t('Confirm deletion') : t('Delete style {0}', key)}
        onClick={() => remove === key ? void edit(key, true) : setRemove(key)}>
        {remove === key ? t('Confirm deletion') : '×'}
      </button>
    </div>)}
  </div>
}
