import { t } from '../i18n'
import { useEffect, useMemo, useRef, useState } from 'react'
import { decodeTxt, encodings, splitTxt, txtName, type Encoding, type SplitMode } from '../book/txt'
import { MIME, position, type Novel } from '../md3/model'
import { fingerprint, identifyNovel } from '../book/novelIndex'
import { useLegadoSession } from '../md3/client'
import { directory } from '../storage/directory'
import { localBookStorage } from '../storage'
import { useReader } from '../store/useReader'
import { Icon } from './icons'
import { TxtEditor } from './TxtEditor'
import { estimateTxtPages } from '../shelf/bookMetrics'

export function TxtImport({ file }: { file: File }) {
  const opening = t('开篇'), body = t('正文')
  const legado = useLegadoSession()
  const dialog = useRef<HTMLDialogElement>(null)
  const [source, setSource] = useState<{ bytes: Uint8Array; id: string; existing?: string }>()
  const [failure, setFailure] = useState(/\.txt$/i.test(file.name) ? '' : '请选择 .txt 文件')
  const [encoding, setEncoding] = useState<Encoding | 'auto'>('auto')
  const [mode, setMode] = useState<SplitMode>('auto')
  const [saving, setSaving] = useState(false)
  const close = () => useReader.setState({ txtFile: null })
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    let active = true
    if (/\.txt$/i.test(file.name)) {
      // Fetch the reader while the user checks the preview or crops a cover.
      // Opening still owns error reporting and is the only place that mounts it.
      void import('./ReaderWorkspace').catch(() => {})
      void import('../book/loader').catch(() => {})
      void Promise.all([file.arrayBuffer().then(async buffer => ({
        bytes: new Uint8Array(buffer), id: 'bk_txt_' + await fingerprint(buffer),
      })), localBookStorage.listBooks()]).then(([data, books]) => {
        if (active) setSource({ ...data, existing: books.find(b => b.id === data.id)?.title })
      }).catch(() => { if (active) setFailure('读取失败，请检查文件后重试') })
    }
    return () => { active = false; el.close() }
  }, [file])
  const decoded = useMemo(() => {
    if (!source || source.existing) return null
    try { return decodeTxt(source.bytes, encoding) }
    catch (err) { return { error: (err as Error).message } }
  }, [source, encoding])
  const parsed = useMemo(() => {
    if (!decoded || 'error' in decoded) return null
    // Only generate missing headings at import. Saved titles also anchor reading positions.
    return { ...splitTxt(decoded.text, mode, { opening, body }), encoding: decoded.encoding, preview: decoded.text.trimStart().slice(0, 260) }
  }, [decoded, mode, opening, body])
  useEffect(() => {
    if (!parsed || saving) return
    const stop = new AbortController()
    // Warm only the opening chapters, never scan the whole file for fonts.
    const { title, author } = txtName(file.name, t('Untitled'))
    const sample = parsed.parts.slice(0, 3).map(p => p.title + p.body).join('').slice(0, 12000)
    void import('../book/loader').then(m => m.warmTxtPreview(sample + title + author, stop.signal)).catch(() => {})
    return () => stop.abort()
  }, [parsed, file.name, saving])
  const valid = parsed?.parts?.length
  const problem = failure || (decoded && 'error' in decoded && decoded.error)
  return <dialog ref={dialog} className="md3-dialog txt-dialog" data-ui aria-label={t('导入 TXT')}
    onCancel={e => { e.preventDefault(); if (!saving) close() }}
    onKeyDown={e => e.stopPropagation()} onWheel={e => e.stopPropagation()}>
    <div className="md3-inner">
      <header><div><small>{t('INFINITE READER　/　LOCAL')}</small><h2>{t('导入 TXT')}</h2></div>
        <button type="button" className="close" aria-label={t('Close')} disabled={saving} onClick={close}><Icon.close /></button>
      </header>
      {source?.existing ? <div className="md3-stack">
        <p>{t('书架里已有相同的 TXT《{0}》。原有封面、批注和进度都会保留。', source.existing)}</p>
        <button type="button" className="primary" onClick={() => {
          close()
          void useReader.getState().openFromLibrary(source.id)
        }}>{t('继续阅读原书')}</button>
      </div> : <TxtEditor initial={txtName(file.name, t('Untitled'))} disabled={!valid} submit={t('加入书架并阅读')} save={async display => {
        if (!parsed?.parts || !source) return
        setSaving(true)
        try {
          const { id } = source
          const exists = (await localBookStorage.listBooks()).some(b => b.id === id)
          let imported: { blob: Blob; novel: Novel } | undefined
          if (!exists) {
            const { title: name, author } = display
            const { parts } = parsed
            const novel: Novel = { version: 1, name, author, parts, initial: position({ name, author }, parts[0], 0) }
            // The book ID hashes the raw TXT. The layout cache hashes the
            // actual saved bytes, so reopening this file finds the same index.
            const bytes = new TextEncoder().encode(JSON.stringify(novel))
            const blob = new Blob([bytes], { type: MIME })
            identifyNovel(novel, bytes.buffer)
            await localBookStorage.saveBook({
              ...display, id, format: 'txt', language: 'zh-CN', addedAt: Date.now(), chapterCount: parts.length,
              filename: file.name, size: file.size, txtEncoding: encodings[parsed.encoding], lastPercent: 0,
              estimatedPages: estimateTxtPages(parts),
            }, blob)
            imported = { blob, novel }
          }
          await useReader.getState().refreshLibrary()
          close()
          await useReader.getState().openFromLibrary(id, { imported })
          if (exists) useReader.getState().say(t('本机已有相同文件，已打开原书并保留进度。'))
        } finally { setSaving(false) }
      }}>
        <div className="txt-options">
          <label>{t('文本编码')}<select aria-label={t('文本编码')} disabled={saving} value={encoding} onChange={e => setEncoding(e.target.value as Encoding | 'auto')}>
            <option value="auto">{t('自动')}{parsed?.encoding ? ' · ' + encodings[parsed.encoding] : ''}</option>
            {Object.entries(encodings).map(([key, value]) => <option key={key} value={key}>{value}</option>)}
          </select></label>
          <label>{t('分章方式')}<select aria-label={t('分章方式')} disabled={saving} value={mode} onChange={e => setMode(e.target.value as SplitMode)}>
            <option value="auto">{t('自动识别章节')}</option><option value="sections">{t('仅按长度分段')}</option>
          </select></label>
        </div>
        {problem ? <p role="alert" className="warn">{t(problem)}</p> :
          parsed?.parts ? <div className="md3-card">
            <small>{parsed.headings ? t('识别到 {0} 个章节标题', parsed.headings) : t('按长度分段')} · {t('共 {0} 节', parsed.parts.length)}</small>
            <p className="txt-preview">{parsed.preview}</p>
            {parsed.parts.length > 1 && <details><summary>{t('目录预览')}</summary>
              <ol>{parsed.parts.slice(0, 30).map(part => <li key={part.index}>{part.title}</li>)}</ol>
              {parsed.parts.length > 30 && <small>{t('仅预览前 30 节')}</small>}</details>}
          </div> : <p role="status">{t('正在读取文件…')}</p>}
        <small>{legado ? t('正文保存在本机。导入后点「接读」，可按书名关联 WebDAV 进度。') : directory ? t('正文保存在数据目录中。') : t('仅保存在当前浏览器。')}</small>
      </TxtEditor>}
    </div>
  </dialog>
}
