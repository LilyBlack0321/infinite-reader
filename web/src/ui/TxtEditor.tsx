import { t } from '../i18n'
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { decodeBoundedBitmap } from '../book/bitmapPool'
import { readImageDimensions } from '../book/imageDimensions'
import type { BookMeta, BookSize } from '../book/types'
import { storage } from '../storage'
import { sizePatch } from '../shelf/bookMetrics'
import { useReader } from '../store/useReader'
import { useLegadoSession } from '../md3/client'
import './txt.css'

type Display = Pick<BookMeta, 'title' | 'author' | 'coverDataUrl' | 'customCover'>
const initialCrop = { scale: 1, x: 0.5, y: 0.5 }
const unit = (value: number) => Math.min(1, Math.max(0, value))
const width = 768, height = 1115

export function TxtEditor({ initial, save, children, disabled, submit }: {
  initial: Display & { phoneCover?: string }
  save: (values: Display) => Promise<void>
  children?: ReactNode
  disabled?: boolean
  submit: string
}) {
  const [title, setTitle] = useState(initial.title)
  const legado = useLegadoSession()
  const [author, setAuthor] = useState(initial.author)
  const [image, setImage] = useState<ImageBitmap>()
  const [reset, setReset] = useState(false)
  const [crop, setCrop] = useState(initialCrop)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const canvas = useRef<HTMLCanvasElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const drag = useRef<{ dx: number; dy: number; x: number; y: number } | null>(null)
  const cover = reset ? initial.phoneCover : initial.coverDataUrl
  const factor = image ? Math.max(width / image.width, height / image.height) * crop.scale : 1
  const w = image ? image.width * factor : 0, h = image ? image.height * factor : 0
  useEffect(() => () => image?.close(), [image])
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d')
    if (!ctx || !image) return
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, width, height)
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(image, (width - w) * crop.x, (height - h) * crop.y, w, h)
  }, [crop, image, w, h])

  async function choose(file: File) {
    setError('')
    setBusy(true)
    try {
      if (!/\.(?:png|jpe?g|webp)$/i.test(file.name)) throw Error('请选择 JPG、PNG 或 WebP 图片')
      const dims = await readImageDimensions(file)
      if (!dims || dims.w * dims.h > 64_000_000) throw Error('图片无法识别或分辨率过高，请换一张封面')
      const bitmap = await decodeBoundedBitmap(file, 2400)
      if (!bitmap) throw Error('无法读取这张图片')
      setCrop(initialCrop)
      setImage(bitmap)
    } catch (err) { setError((err as Error).message) }
    finally { setBusy(false) }
  }
  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (busy || disabled) return
    if (!title.trim()) { setError('请填写书名'); return }
    setError('')
    setBusy(true)
    try {
      await save({
        title: title.trim(), author: author.trim(),
        coverDataUrl: image ? canvas.current!.toDataURL('image/jpeg', 0.9) : cover,
        customCover: image ? true : !reset && !!initial.customCover,
      })
    } catch (err) {
      setError((err as Error).name === 'QuotaExceededError' ? '本机存储空间不足，请释放空间后重试' : (err as Error).message)
    } finally { setBusy(false) }
  }
  return <form className="txt-editor" onSubmit={onSubmit}>
    <div className="txt-fields">
      <div className="txt-cover">
        {image ? <canvas ref={canvas} width={width} height={height} aria-label={t('拖动调整封面位置')} tabIndex={0}
          onPointerDown={e => {
            e.currentTarget.setPointerCapture(e.pointerId)
            drag.current = { dx: e.clientX, dy: e.clientY, x: crop.x, y: crop.y }
          }}
          onPointerMove={e => {
            const start = drag.current
            if (!start) return
            const scale = width / e.currentTarget.getBoundingClientRect().width
            setCrop({ ...crop, x: w - width > 1 ? unit(start.x - (e.clientX - start.dx) * scale / (w - width)) : 0.5,
              y: h - height > 1 ? unit(start.y - (e.clientY - start.dy) * scale / (h - height)) : 0.5 })
          }}
          onLostPointerCapture={() => { drag.current = null }}
          onKeyDown={e => {
            if (!e.key.startsWith('Arrow')) return
            e.preventDefault()
            setCrop({ ...crop, x: unit(crop.x + (e.key === 'ArrowLeft' ? 0.05 : e.key === 'ArrowRight' ? -0.05 : 0)),
              y: unit(crop.y + (e.key === 'ArrowUp' ? 0.05 : e.key === 'ArrowDown' ? -0.05 : 0)) })
          }} /> : <button type="button" className="txt-placeholder" aria-label={t('选择封面图片')} disabled={busy}
            onClick={() => picker.current?.click()}>
            {cover ? <img src={cover} alt={t('当前封面')} /> : <><b>{title || t('书名')}</b><span>{author}</span></>}
          </button>}
      </div>
      <div className="txt-meta">
        <label>{t('书名')}<input name="title" value={title} onChange={e => setTitle(e.target.value)} required /></label>
        <label>{t('作者')}<input name="author" value={author} placeholder={t('可留空')} onChange={e => setAuthor(e.target.value)} /></label>
        <div className="txt-actions">
          <button type="button" disabled={busy} onClick={() => picker.current?.click()}>{image || cover ? t('更换封面') : t('上传封面')}</button>
          <input ref={picker} type="file" hidden accept="image/png,image/jpeg,image/webp" aria-label={t('封面文件')}
            onChange={e => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (file) void choose(file)
            }} />
          {(image || (!reset && initial.customCover)) && <button type="button" disabled={busy} onClick={() => {
            setImage(undefined); setReset(true); setError('')
          }}>{legado && initial.phoneCover ? t('恢复手机封面') : t('Reset cover')}</button>}
        </div>
      </div>
    </div>
    {image && <label className="txt-zoom">{t('拖动图片调整位置')}
      <input aria-label={t('封面缩放')} type="range" min="1" max="4" step="0.05" value={crop.scale}
        onChange={e => setCrop({ ...crop, scale: Number(e.target.value) })} />
      <span>{Math.round(crop.scale * 100)}%</span>
    </label>}
    {children}
    {error && <p className="warn book-info-error" role="alert">{t(error)}</p>}
    <button className="primary txt-save" disabled={busy || disabled}>{busy ? t('处理中…') : submit}</button>
  </form>
}

export function EditTxtBook({ book, size, children, close }: {
  book: BookMeta; size: BookSize; children: ReactNode; close: () => void
}) {
  const legado = useLegadoSession()
  const source = book.md3Source ?? { name: book.title, author: book.author }
  return <TxtEditor initial={book} submit={t('保存修改')} save={async display => {
    await storage.updateBook(book.id, { ...display, ...sizePatch(book, size), ...(book.md3Url && { md3Source: source }) })
    await useReader.getState().refreshLibrary()
    close()
  }}>
    <small>{legado && book.md3Url ? t('仅修改本机显示。手机同步仍使用《{0}》{1}', source.name, source.author && ' ' + source.author) :
      [t('本机 TXT'), book.txtEncoding].filter(Boolean).join(' · ')} · {book.chapterCount === 1 ? t('1 章') : t('{0} 章', book.chapterCount)}</small>
    {children}
  </TxtEditor>
}
