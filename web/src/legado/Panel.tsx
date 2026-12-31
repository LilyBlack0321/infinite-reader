import { useEffect, useRef, useState } from 'react'
import { t } from '../i18n'
import { useReader } from '../store/useReader'
import { Icon } from '../ui/icons'
import { binding, checkBinding, existing, importPhone, saveLink } from './books'
import { failure, send, type Status } from './client'
import { Setup } from './Setup'
import { exclusive, resolveReview, review, type Review } from './sync'
import type { Link, PhoneBook, Position } from './position'

function excerpt(r: Review, pos: Position) {
  const part = r.novel.parts[pos.chapter]
  const text = part.title + '\n' + part.body
  return <div className="txt-card">
    <strong>{part.title}</strong>
    <p>{text.slice(Math.max(0, pos.start - 16), pos.start)}<mark>▏</mark>{text.slice(pos.start, pos.start + 48)}</p>
  </div>
}

export default function Panel({ initial, close }: { initial?: string; close(): void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const controller = useRef(new AbortController())
  const books = useReader(s => s.library).filter(b => b.format === 'txt' && b.id.startsWith('bk_txt_'))
  const [id, setId] = useState(initial || '')
  const [status, setStatus] = useState<Status>()
  const [phone, setPhone] = useState<PhoneBook[]>([])
  const [key, setKey] = useState('')
  const [query, setQuery] = useState('')
  const [name, setName] = useState('')
  const [author, setAuthor] = useState('')
  const [hidden, setHidden] = useState(false)
  const [auto, setAuto] = useState(false)
  const [link, setLink] = useState<Link>()
  const [busy, setBusy] = useState(!!initial)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [preview, setPreview] = useState<Review>()
  const [progress, setProgress] = useState<[number, number]>()
  const selected = phone.find(b => b.key === key)
  const filter = query.trim().toLowerCase()
  const matches = filter ? phone.filter(b => (b.name + ' ' + b.author).toLowerCase().includes(filter)) : phone
  useEffect(() => {
    const el = dialog.current!
    controller.current = new AbortController()
    el.showModal()
    return () => { controller.current.abort(); el.close() }
  }, [])
  useEffect(() => {
    let obsolete = false
    if (!id) return
    const meta = useReader.getState().library.find(b => b.id === id)
    void binding(id).then(value => {
      if (obsolete) return
      setLink(value)
      setName(value?.book.name ?? meta?.title ?? '')
      setAuthor(value?.book.author ?? meta?.author ?? '')
      setHidden(!!value?.hidden)
      setAuto(!!value?.auto)
    }).catch(e => { if (!obsolete) setError(failure(e)) }).finally(() => { if (!obsolete) setBusy(false) })
    return () => { obsolete = true }
  }, [id])
  const active = () => !controller.current.signal.aborted
  function reset() { setError(''); setNote(''); setPreview(undefined) }
  async function run(fn: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    setNote('')
    try { await fn() } catch (e) { if (active()) setError(failure(e)) }
    finally { setBusy(false); setProgress(undefined) }
  }
  function paired(next?: Status) {
    reset()
    setPhone([])
    setKey('')
    setQuery('')
    setStatus(next)
    if (!initial) {
      setId('')
      setName('')
      setAuthor('')
      setLink(undefined)
      setHidden(false)
      setAuto(false)
    }
  }
  async function list() {
    selectPhone('')
    setPhone([])
    const rows = await send({ action: 'listPhoneBooks' })
    setPhone(rows)
    setQuery('')
    setNote(t('legado.bookCount', rows.length))
  }
  async function inspect() {
    setPreview(undefined)
    const current = useReader.getState().current
    const novel = (current?.meta.id === id && current.parsed.textWindow?.novel) || await existing(id)
    const book = { name: name.trim(), author: author.trim(), key: selected?.key ?? link?.book.key }
    const raw = typeof (novel.parts[0] as { isVolume?: boolean })?.isVolume === 'boolean'
    const candidate: Link = link ? { ...link, hidden, auto } :
      { book, hidden, raw, auto, seen: {}, base: null }
    if (!link && selected) {
      const toc = await send({ action: 'getChapters', key: selected.key })
      if (toc.length !== novel.parts.length || toc.some((row, i) => row.title !== novel.parts[i].title)) throw Error('mismatch')
    }
    const result = await review(id, novel, candidate)
    setPreview(result)
    requestAnimationFrame(() => dialog.current?.querySelector('section')?.scrollIntoView({ block: 'nearest' }))
  }
  const choose = (action: 'push' | 'pull') => void run(async () => {
    if (!preview) return
    await resolveReview(preview, action, active, link)
    if (!active()) return
    useReader.getState().say(action === 'pull' ? t('legado.resumed') : t('legado.verified'))
    close()
  })
  const selectPhone = (value: string) => {
    reset()
    setKey(value)
    const item = phone.find(b => b.key === value)
    const book = books.find(b => b.id === id)
    setName(item?.name ?? book?.title ?? '')
    setAuthor(item?.author ?? book?.author ?? '')
  }
  return <dialog ref={dialog} data-ui className="txt-dialog legado-dialog" aria-label={t('legado.shelf')}
    onCancel={e => { e.preventDefault(); if (!busy || progress) close() }}
    onKeyDown={e => e.stopPropagation()} onWheel={e => e.stopPropagation()}>
    <div className="txt-inner">
      <header><div><small>{'INFINITE READER　/　LEGADO'}</small><h2>{initial ? t('legado.resume') : t('legado.shelf')}</h2></div>
        <button className="close" disabled={busy && !progress} onClick={close} aria-label={t('Close')}><Icon.close /></button>
      </header>
      <Setup status={status} onChange={paired} busy={busy} />
      {status && <fieldset disabled={busy} className="txt-stack">
        {!initial && <>
          <label>{t('legado.localShelf')}<select value={id} onChange={e => {
            reset()
            setLink(undefined)
            setHidden(false)
            setAuto(false)
            setKey('')
            setBusy(!!e.target.value)
            setId(e.target.value)
          }}>
            <option value="">{status.phone ? t('legado.newBook') : t('legado.chooseTxt')}</option>
            {books.map(b => <option key={b.id} value={b.id}>{b.title} · {b.author}</option>)}
          </select></label>
          {!link && status.phone && <>
            <div className="legado-row">
              <button onClick={() => void run(list)}>{t('legado.loadShelf')}</button>
              {!!phone.length && <input value={query} aria-label={t('legado.search')} placeholder={t('legado.search')}
                onChange={e => { setQuery(e.target.value); selectPhone('') }} />}
            </div>
            {!!phone.length && <label>{t('legado.phoneTxt')}<select value={key} onChange={e => selectPhone(e.target.value)}>
              <option value="">{id && status.dav ? t('legado.davOnly') : t('legado.selectBook')}</option>
              {matches.map(b => <option key={b.key} value={b.key}>{b.name} · {b.author} {b.count ? ' · ' + b.count : ''}</option>)}
            </select></label>}
          </>}
        </>}
        {id && !link && !selected && status.dav && <>
          <p>{t('legado.matchHelp')}</p>
          <div className="legado-row">
            <label>{t('书名')}<input value={name} onChange={e => { reset(); setName(e.target.value) }} /></label>
            <label>{t('作者')}<input value={author} onChange={e => { reset(); setAuthor(e.target.value) }} /></label>
          </div>
        </>}
        {link && <p>{link.book.name} · {link.book.author}　{link.book.key ? t('legado.preferLan') : 'WebDAV'}</p>}
        {(selected || link || (id && status.dav)) && <label className="legado-check"><input type="checkbox" checked={hidden} onChange={e => {
          reset(); setHidden(e.target.checked)
        }} />{t('legado.hideHeading')}</label>}
        {!id && status.phone && <button className="primary" disabled={!selected} onClick={() => void run(async () => {
          if (!selected) return
          const read = await importPhone(selected, hidden, controller.current.signal, (n, total) => setProgress([n, total]))
          if (active()) { close(); await read() }
        })}>{t('legado.import')}</button>}
        {id && (link || selected || status.dav) && <>
          <label className="legado-check"><input type="checkbox" checked={auto}
            onChange={e => { reset(); setAuto(e.target.checked) }} />{t('legado.auto')}</label>
          <p>{t('legado.autoHelp')}</p>
          <div className="legado-row">
            <button className="primary" disabled={!name.trim()} onClick={() => void run(inspect)}>{t('legado.compare')}</button>
            {link && <button disabled={hidden !== link.hidden && auto} onClick={() => void run(async () => {
              await exclusive(id, async () => {
                await checkBinding(id, link)
                await saveLink(id, hidden === link.hidden ? { ...link, auto } :
                  { ...link, auto: false, hidden, base: null, seen: {} })
              })
              useReader.getState().say(t('legado.saved'))
              close()
            })}>{t('legado.save')}</button>}
            {link && !initial && <button onClick={() => void run(async () => {
              await exclusive(id, async () => {
                await checkBinding(id, link)
                await saveLink(id, null)
              })
              setLink(undefined)
              setAuto(false)
              setPreview(undefined)
              setNote(t('legado.unlinked'))
            })}>{t('legado.unlink')}</button>}
          </div>
        </>}
        {preview && <section className="txt-stack">
          <hr /><small>{t('legado.localPosition')}</small>{excerpt(preview, preview.local)}
          <small>{preview.remote.source === 'phone' ? t('legado.phone') : 'WebDAV'}</small>
          {preview.target ? excerpt(preview, preview.target) : <p>{t('legado.missing')}</p>}
          <p>{status.writable ? t('legado.choose') : t('legado.readOnlyHelp')}</p>
          <div className="legado-row">
            {preview.target && <button className="primary" onClick={() => choose('pull')}>{t('legado.pull')}</button>}
            <button disabled={!status.writable} onClick={() => choose('push')}>{t('legado.push')}</button>
          </div>
        </section>}
      </fieldset>}
      {progress && <div className="legado-row"><progress value={progress[0]} max={progress[1]} />
        <span>{progress.join(' / ')}</span><button onClick={close}>{t('legado.cancel')}</button></div>}
      <p className={error ? 'warn' : ''} role="status">{error || (busy ? t('处理中…') : note)}</p>
    </div>
  </dialog>
}
