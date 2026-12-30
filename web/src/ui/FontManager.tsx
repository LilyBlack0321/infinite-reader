import { useEffect, useId, useMemo, useRef, useState, type CSSProperties } from 'react'
import { t } from '../i18n'
import { loadPrefs, savePrefs } from '../settings'
import { formatEdgeExcerpt } from '../engine/edgeExcerpt'
import { useReader } from '../store/useReader'
import { DEFAULT_QUOTE_FONT, DEFAULT_READER_FONT, READER_FONTS, type ReaderFontId } from '../book/fontCatalog'
import { FONT_ACCEPT, groupFaces, localFontWeight, type FontInfo, type LocalFace, type SystemFace } from '../book/localFontInfo'
import { deleteFont, inspectFont, listFonts, readFont, renameFont, saveFont } from '../book/localFonts'
import { Icon } from './icons'
import './font-manager.css'

const reader = useReader.getState
const close = () => useReader.setState({ fontManagerOpen: undefined })
type Source = 'mine' | 'system' | 'builtIn'
type Row = { name: string; saved?: FontInfo; system?: SystemFace[]; builtIn?: typeof READER_FONTS[number] }
const sizeOf = (n: number) => n < 1048576 ? Math.ceil(n / 1024) + ' KB' : (n / 1048576).toFixed(1) + ' MB'

function passage() {
  const scene = reader().scene
  if (!scene?.pagination || scene.pagination.fixedLayout) return ''
  const { left, right } = scene.visiblePages
  const lines = [left, right].flatMap(i => scene.pagination!.pages[i]?.lines ?? [])
  return formatEdgeExcerpt(lines.map(l => ({ words: l.words.filter(w => w.s >= 0) }))).slice(0, 100)
}

// Only decode visible samples. Preview faces are separate from the installed
// reading face so closing the dialog cannot affect the current pagination.
function Specimen({ row, system, text, size }: { row: Row; system?: SystemFace; text: string; size: number }) {
  const ref = useRef<HTMLDivElement>(null)
  const family = 'IR-preview-' + useId().replace(/[^a-z0-9_-]/gi, '')
  const [visible, show] = useState(false)
  const [failed, fail] = useState(false)
  const { builtIn, saved } = row
  const subset = builtIn ? text : ''
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => show(entry.isIntersecting))
    observer.observe(ref.current!)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    if (!visible) return
    let cancelled = false, face: FontFace | undefined
    async function load() {
      fail(false)
      if (builtIn) {
        const { ensureReaderFont } = await import('../book/fonts')
        await ensureReaderFont(builtIn.id, subset)
        return
      }
      const data = system ? 'local("' + CSS.escape(system.postscriptName) + '")'
        : await (await readFont(saved!.id))?.arrayBuffer()
      if (!data || cancelled) {
        if (!cancelled) fail(true)
        return
      }
      face = await new FontFace(family, data, typeof data === 'string' ? {} : { weight: localFontWeight(data) }).load()
      if (!cancelled) document.fonts.add(face)
    }
    const delay = setTimeout(() => void load().catch(() => { if (!cancelled) fail(true) }), 100)
    return () => {
      cancelled = true
      clearTimeout(delay)
      if (face) document.fonts.delete(face)
    }
  }, [visible, builtIn, saved, family, system, subset])
  return <div className="fm-sample" ref={ref} style={{ fontSize: size, fontFamily: '"' + (builtIn?.family ?? family) + '", "EB Garamond Variable", serif' }}>
    {failed ? <small>{t('无法预览此字体')}</small> : text}
  </div>
}

function FontRow({ row, sample, size, busy, apply, edit, applySystem }: {
  row: Row; sample: string; size: number; busy: boolean
  apply: (id: ReaderFontId) => void
  edit: (font: FontInfo) => void
  applySystem: (face: SystemFace, save: boolean) => void
}) {
  const active = useReader(s => s.fontManagerOpen === 'quote'
    ? s.temporaryQuoteFont ? undefined : s.quoteFont
    : s.temporaryFont ? undefined : s.readerFont)
  const [variant, choose] = useState('')
  const { saved, system, builtIn } = row
  const face = system?.find(f => f.postscriptName === variant) ??
    system?.find(f => /^(regular|normal|常规|标准)$/i.test(f.style)) ?? system?.[0]
  const id = saved?.id ?? builtIn?.id
  const selected = !!id && id === active
  return <article className="fm-item" data-selected={selected}>
    <div className="fm-line">
      <strong>{row.name}</strong>
      {selected && <span className="fm-tag">{t('使用中')}</span>}
      {face && system && system.length > 1 && <select value={face.postscriptName} aria-label={t('字形')}
        onChange={e => choose(e.target.value)} disabled={busy}>
        {system.map(f => <option key={f.postscriptName} value={f.postscriptName}>{f.style}</option>)}
      </select>}
      {saved && <button className="fm-more" disabled={busy} aria-label={t('管理「{0}」', row.name)} onClick={() => edit(saved)}>•••</button>}
    </div>
    <Specimen row={row} system={face} text={sample} size={size} />
    <div className="fm-line fm-actions">
      <small>{saved ? saved.format + ' · ' + sizeOf(saved.size) : face?.fullName ?? t(builtIn!.detail)}</small>
      {id && !selected && <button disabled={busy} onClick={() => apply(id)}>{t('应用字体')}</button>}
      {face && <>
        <button disabled={busy} onClick={() => applySystem(face, false)}>{t('本次使用')}</button>
        <button disabled={busy} onClick={() => applySystem(face, true)}>{t('保存并应用')}</button>
      </>}
    </div>
  </article>
}

function FontDetails({ info, busy, back, change }: {
  info: FontInfo; busy: boolean; back: () => void; change: (name?: string) => void
}) {
  const [name, rename] = useState(info.name)
  const [confirm, ask] = useState(false)
  return <section className="fm-details">
    <h3>{info.original}</h3>
    <p>{info.format} · {sizeOf(info.size)}</p>
    <label>{t('字体显示名称')}
      <input disabled={busy || confirm} value={name} maxLength={128} onChange={e => rename(e.target.value)} />
    </label>
    {confirm && <p role="alert">{t('从浏览器删除此字体？正在使用时会恢复默认字体，电脑上的原文件将保留。')}</p>}
    <div className="fm-line">
      <button className="fm-danger" disabled={busy} onClick={() => confirm ? change() : ask(true)}>
        {confirm ? t('确认删除字体') : t('删除字体')}
      </button>
      <button onClick={back} disabled={busy}>{t('Cancel')}</button>
      {!confirm && <button className="fm-primary" disabled={busy || !name.trim() || name.trim() === info.name}
        onClick={() => change(name.trim())}>{t('保存名称')}</button>}
    </div>
  </section>
}

export default function FontManager() {
  const quote = useReader(s => s.fontManagerOpen === 'quote')
  const dialog = useRef<HTMLDialogElement>(null)
  const file = useRef<HTMLInputElement>(null)
  const [tab, select] = useState<Source>('mine')
  const [fonts, update] = useState<FontInfo[]>([])
  const [system, setSystem] = useState<SystemFace[]>()
  const [editing, edit] = useState<FontInfo>()
  const [query, search] = useState('')
  const [limit, setLimit] = useState(40)
  const [custom, setSample] = useState('')
  const [size, resize] = useState(22)
  const [message, notify] = useState('')
  const [busy, setBusy] = useState(false)
  const [drag, setDrag] = useState(false)
  const [excerpt] = useState(passage)
  const [previewWeight] = useState(() => {
    const layout = reader().scene?.textLayout ?? loadPrefs().desktopText
    return quote ? layout.quoteWeight : layout.fontWeight
  })
  const sample = custom.trim() || t('落霞与孤鹜齐飞，秋水共长天一色。') + '  Aa 123'
  const queryLocal = (window as Window & { queryLocalFonts?: () => Promise<SystemFace[]> }).queryLocalFonts
  const supported = !!queryLocal && window.isSecureContext
  const sources = { mine: t('我的字体'), system: t('系统字体'), builtIn: t('内置字体') }
  const storageError = t('无法访问本地字体库，请检查浏览器的存储权限和剩余空间。')

  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    void listFonts().then(update).catch(() => notify(storageError))
    return () => el.close()
  }, [storageError])

  const rows = useMemo<Row[]>(() => {
    const q = query.trim().toLowerCase()
    if (tab === 'system') return groupFaces(system ?? [], q).map(([name, system]) => ({ name, system }))
    if (tab === 'builtIn') return READER_FONTS.filter(f => [t(f.label), f.family].some(s => s.toLowerCase().includes(q)))
      .map(builtIn => ({ name: t(builtIn.label), builtIn }))
    return fonts.filter(f => [f.name, f.original].some(s => s.toLowerCase().includes(q)))
      .sort((a, b) => a.name.localeCompare(b.name)).map(saved => ({ name: saved.name, saved }))
  }, [tab, query, fonts, system])

  function switchTab(next: Source) {
    select(next)
    search('')
    setLimit(40)
    notify('')
    edit(undefined)
  }

  async function run(action: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    notify('')
    try { await action() }
    catch (e) { notify(e instanceof Error && !(e instanceof DOMException) ? e.message : storageError) }
    finally { setBusy(false) }
  }

  function authorize() {
    if (!queryLocal) return
    void run(async () => {
      try { setSystem(await queryLocal.call(window)) }
      catch {
        setSystem(undefined)
        notify(t('未获得系统字体访问权限。请检查网站权限，或直接导入字体文件。'))
      }
    })
  }

  async function apply(id: ReaderFontId, temporary?: LocalFace) {
    if (quote) await reader().setQuoteFont(id, temporary)
    else await reader().setReaderFont(id, temporary)
    if ((quote ? reader().quoteFont : reader().readerFont) !== id) throw Error(t('字体加载失败，请重试。'))
    close()
  }

  function applySystem(face: SystemFace, save: boolean) {
    void run(async () => {
      let file: Blob
      try { file = await face.blob() }
      catch { throw Error(t('无法读取此系统字体，请选择其他字形或导入文件。')) }
      const value = await inspectFont(file, face.fullName)
      if (save && await saveFont(value)) update(await listFonts())
      await apply(value.info.id, save ? undefined : value)
    })
  }

  function importFiles(files: File[]) {
    if (!files.length || busy) return
    switchTab('mine')
    void run(async () => {
      let added = 0, skipped = 0
      const failures: string[] = []
      // Avoid decoding a batch of large CJK files in parallel.
      for (const f of files) {
        notify(t('正在添加 {0}…', f.name))
        try {
          const value = await inspectFont(f, f.name.replace(/\.(?:otf|ttf|woff2?)$/i, ''))
          if (await saveFont(value)) added++
          else skipped++
        } catch (e) {
          failures.push(f.name + ' · ' + (e instanceof Error && !(e instanceof DOMException) ? e.message : storageError))
        }
      }
      update(await listFonts())
      notify([t('已添加 {0} 款，重复 {1} 款，失败 {2} 款。', added, skipped, failures.length), ...failures].join('\n'))
    })
  }

  function change(info: FontInfo, name?: string) {
    void run(async () => {
      if (name) {
        if (fonts.some(f => f.id !== info.id && f.name === name)) throw Error(t('此名称已在使用中。'))
        await renameFont(info.id, name)
      } else {
        const state = reader()
        const body = state.readerFont === info.id, citation = state.quoteFont === info.id
        if (body || citation) {
          await state.setReadingFonts(body ? DEFAULT_READER_FONT : state.readerFont, citation ? DEFAULT_QUOTE_FONT : state.quoteFont,
            body ? undefined : state.temporaryFont, citation ? undefined : state.temporaryQuoteFont)
          if (reader().readerFont === info.id || reader().quoteFont === info.id) throw Error(t('字体加载失败，请重试。'))
        }
        await deleteFont(info.id)
        // A temporary face can mask the saved preference until the next reload.
        const saved = loadPrefs()
        if (saved.readerFont === info.id) savePrefs({ readerFont: DEFAULT_READER_FONT })
        if (saved.quoteFont === info.id) savePrefs({ quoteFont: DEFAULT_QUOTE_FONT })
      }
      update(await listFonts())
      edit(undefined)
    })
  }

  return <dialog ref={dialog} className="font-manager" data-ui aria-labelledby="fm-title"
    onKeyDown={e => e.stopPropagation()} onWheel={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()}
    onCancel={e => { e.preventDefault(); if (!busy) { if (editing) edit(undefined); else close() } }}
    onDragOver={e => { e.preventDefault(); if (!busy) setDrag(true) }}
    onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrag(false) }}
    onDrop={e => { e.preventDefault(); setDrag(false); importFiles([...e.dataTransfer.files]) }}>
    <header className="fm-line">
      <span className="fm-mark" aria-hidden>Aa</span>
      <h2 id="fm-title">{quote ? t('管理引用字体') : t('管理阅读字体')}</h2>
      <button onClick={close} disabled={busy} aria-label={t('Close')}><Icon.close size={18} /></button>
    </header>
    <div className="fm-tabs">
      {(Object.keys(sources) as Source[]).map(key => <button key={key} disabled={busy}
        aria-pressed={tab === key} onClick={() => switchTab(key)}>{sources[key]}</button>)}
    </div>
    <input ref={file} hidden type="file" multiple accept={FONT_ACCEPT} onChange={e => {
      importFiles([...(e.target.files ?? [])])
      e.target.value = ''
    }} />
    {message && <div className="fm-message" role="status">{message}</div>}
    {editing ? <FontDetails info={editing} busy={busy} back={() => edit(undefined)} change={name => change(editing, name)} />
      : tab === 'system' && !system ? <div className="fm-empty">
        <h3>{t('使用系统字体')}</h3>
        <p>{supported ? t('授权后可浏览电脑上的字体。字体列表只在本机处理。')
          : t('此浏览器或页面不支持读取系统字体。可以使用桌面版 Chrome 或 Edge，也可以直接导入文件。')}</p>
        {supported && <button className="fm-primary" disabled={busy} onClick={authorize}>{t('允许访问系统字体')}</button>}
        <button disabled={busy} onClick={() => file.current?.click()}>{t('导入字体文件')}</button>
      </div> : tab === 'mine' && !fonts.length ? <div className="fm-empty">
        <button className="fm-drop" disabled={busy} onClick={() => file.current?.click()}>
          <Icon.upload size={26} /><strong>{t('点击或拖入字体文件')}</strong>
          <small>TTF · OTF · WOFF · WOFF2</small>
        </button>
        <p>{t('字体仅保存在当前浏览器，不会上传。清除网站数据也会移除字体。')}</p>
      </div> : <>
        <div className="fm-tools">
          <div className="fm-line">
            <input type="search" placeholder={t('搜索字体')} aria-label={t('搜索字体')} value={query}
              onChange={e => { search(e.target.value); setLimit(40) }} />
            {tab === 'mine' && <button className="fm-primary" disabled={busy} onClick={() => file.current?.click()}>
              <Icon.plus size={15} />{t('导入字体文件')}</button>}
            {tab === 'system' && <button disabled={busy} onClick={authorize}>{t('刷新列表')}</button>}
          </div>
          <div className="fm-line fm-controls">
            <input placeholder={t('自定义预览文字')} aria-label={t('自定义预览文字')} value={custom} maxLength={100}
              onChange={e => setSample(e.target.value)} />
            {excerpt && <button onClick={() => setSample(custom === excerpt ? '' : excerpt)}>
              {custom === excerpt ? t('示例文字') : t('当前正文')}</button>}
            <input type="range" min="14" max="40" aria-label={t('预览字号')} value={size} onChange={e => resize(Number(e.target.value))} />
            <small>{size} px</small>
          </div>
          {tab === 'system' && <small>{t('本次使用仅限当前页面。保存并应用会在浏览器中保留所选字体的副本。')}</small>}
        </div>
        <section className="fm-list" key={tab + query} style={{ '--fm-weight': previewWeight } as CSSProperties}>
          {!rows.length && <p>{t('没有找到匹配的字体。')}</p>}
          {rows.slice(0, limit).map(row => <FontRow key={row.saved?.id ?? row.name} row={row} sample={sample}
            size={size} busy={busy} edit={f => { notify(''); edit(f) }} applySystem={applySystem}
            apply={id => void run(() => apply(id))} />)}
          {limit < rows.length && <button className="fm-more-rows" onClick={() => setLimit(limit + 40)}>{t('显示更多字体')}</button>}
        </section>
      </>}
    <footer className="fm-line">
      <small>{t('已保存 {0} 款', fonts.length)} · {sizeOf(fonts.reduce((sum, f) => sum + f.size, 0))}</small>
      <button disabled={busy} onClick={() => void run(() => apply(quote ? DEFAULT_QUOTE_FONT : DEFAULT_READER_FONT))}>{t('恢复默认字体')}</button>
    </footer>
    {drag && <div className="fm-drag">{t('松开以添加字体')}</div>}
  </dialog>
}
