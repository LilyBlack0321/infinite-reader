import { assetUrl } from '../embed'
import { t, localeUrl } from '../i18n'
import { useEffect, useId, useState } from 'react'
import type { FontInfo } from '../book/localFontInfo'
import { READER_FONTS, readerFontIdOf, quoteFontIdOf } from '../book/fontCatalog'
import { useReader } from '../store/useReader'

export function FontOptions() {
  const id = useId()
  const font = useReader((s) => s.readerFont)
  const quoteFont = useReader((s) => s.quoteFont)
  const loading = useReader((s) => !!s.loading)
  const setFont = useReader((s) => s.setReaderFont)
  const setQuoteFont = useReader((s) => s.setQuoteFont)
  const selected = READER_FONTS.find((f) => f.id === font)
  const temporary = useReader(s => s.temporaryFont?.info)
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
  return <section className="appearance-section font-options">
    <h2><label htmlFor={id}>{t("阅读字体")}</label>
      <button type="button" className="font-manage" aria-haspopup="dialog" disabled={loading}
        onClick={() => useReader.setState({ fontManagerOpen: true })}>{t('管理字体')}</button>
    </h2>
    <select id={id} value={font} disabled={loading} onChange={(e) => void setFont(readerFontIdOf(e.target.value))}>
      <optgroup label={t('内置字体')}>
        {READER_FONTS.map((f) => <option value={f.id} key={f.id}>{t(f.label)}</option>)}
      </optgroup>
      {local.length > 0 && <optgroup label={t('我的字体')}>
        {local.filter(f => f.id !== temporary?.id).map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
      </optgroup>}
      {temporary && <option value={temporary.id}>{temporary.name} · {t('本次使用')}</option>}
      {!selected && !temporary && !local.some(f => f.id === font) && <option value={font}>{t('本地字体')}</option>}
    </select>
    <p>{selected ? t(selected.detail) : temporary ? t('刷新或关闭页面后恢复之前的字体。') : t('仅保存在当前浏览器。')}</p>
    <h2><label htmlFor={`${id}-quote`}>{t("引用字体")}</label></h2>
    <select id={`${id}-quote`} value={quoteFont} disabled={loading} onChange={(e) => void setQuoteFont(quoteFontIdOf(e.target.value))}>
      <option value="wenkai">{t("霞鹜文楷")}</option>
      <option value="inherit">{t("跟随正文")}</option>
    </select>
    <p>{t("为书中引文选择独立字体，或跟随正文。")}</p>
    <a href={assetUrl(localeUrl('/fonts/licenses.html'))} target="_blank" rel="noreferrer">{t("开源字体与许可 ↗")}</a>
  </section>
}
