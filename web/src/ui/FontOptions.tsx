import { assetUrl } from '../embed'
import { t, localeUrl } from '../i18n'
import { useEffect, useId, useState } from 'react'
import type { FontInfo } from '../book/localFontInfo'
import { READER_FONTS, isLocalFont, readerFontIdOf, quoteFontIdOf, type QuoteFontId } from '../book/fontCatalog'
import { useReader } from '../store/useReader'

export function FontOptions() {
  const id = useId()
  const font = useReader((s) => s.readerFont)
  const quoteFont = useReader((s) => s.quoteFont)
  const loading = useReader((s) => !!s.loading)
  const setFont = useReader((s) => s.setReaderFont)
  const setQuoteFont = useReader((s) => s.setQuoteFont)
  const selected = READER_FONTS.find((f) => f.id === font)
  const temporary = useReader(s => s.temporaryFont)
  const temporaryQuote = useReader(s => s.temporaryQuoteFont)
  const txt = useReader(s => !!s.current?.parsed.textWindow)
  const open = useReader(s => s.fontManagerOpen)
  const [local, setLocal] = useState<FontInfo[]>([])
  useEffect(() => {
    if (open) return
    let active = true
    void import('../book/localFonts').then(m => m.listFonts()).then(list => {
      if (active) setLocal(list)
    }).catch(() => { /* Built-ins still work when site storage is disabled. */ })
    return () => { active = false }
  }, [open])
  function picker(target: 'reader' | 'quote', value: QuoteFontId) {
    const quote = target === 'quote'
    const htmlId = quote ? id + '-quote' : id
    const label = quote ? t('引用字体') : t('阅读字体')
    const active = quote ? temporaryQuote : temporary
    const other = quote ? temporary : temporaryQuote
    const saved = local.filter(f => f.id !== active?.info.id)
    const shared = other && other.info.id !== active?.info.id && !saved.some(f => f.id === other.info.id) ? other : undefined
    const choose = (next: string) => {
      const session = next === shared?.info.id ? shared : undefined
      if (quote) void setQuoteFont(quoteFontIdOf(next), session)
      else void setFont(readerFontIdOf(next), session)
    }
    return <>
      <h2><label htmlFor={htmlId}>{label}</label>
        <button type="button" className="font-manage" aria-label={quote ? t('管理引用字体') : t('管理阅读字体')} aria-haspopup="dialog" disabled={loading}
          onClick={() => useReader.setState({ fontManagerOpen: target })}>{t('管理字体')}</button>
      </h2>
      <select id={htmlId} value={value} disabled={loading} onChange={e => choose(e.target.value)}>
        {quote && <option value="inherit">{t('跟随正文')}</option>}
        <optgroup label={t('内置字体')}>
          {READER_FONTS.map(f => <option value={f.id} key={f.id}>{t(f.label)}</option>)}
        </optgroup>
        {saved.length > 0 && <optgroup label={t('我的字体')}>
          {saved.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
        </optgroup>}
        {[active, shared].map(face => face && <option key={face.info.id} value={face.info.id}>{face.info.name} · {t('本次使用')}</option>)}
        {isLocalFont(value) && !active && !local.some(f => f.id === value) && <option value={value}>{t('本地字体')}</option>}
      </select>
    </>
  }
  return <section className="appearance-section font-options">
    {picker('reader', font)}
    <p>{selected ? t(selected.detail) : temporary ? t('刷新或关闭页面后恢复之前的字体。') : t('仅保存在当前浏览器。')}</p>
    {picker('quote', quoteFont)}
    <p>{txt ? t('纯文本没有引文标记。此设置用于含引文的书籍。')
      : quoteFont === 'inherit' ? t('引文跟随正文的字体和字重。')
      : temporaryQuote ? t('刷新或关闭页面后恢复之前的字体。') : t('为书中引文选择独立字体，或跟随正文。')}</p>
    <a href={assetUrl(localeUrl('/fonts/licenses.html'))} target="_blank" rel="noreferrer">{t("开源字体与许可 ↗")}</a>
  </section>
}
