import { t } from '../i18n'
import { LanguageSwitch } from '../i18n/LanguageSwitch'
import { FontOptions } from './FontOptions'
import { useEffect, useId, useRef, useState } from 'react'
import { isDshEmbedded } from '../embed'
import { DESK_SURFACES } from '../settings'
import { bookFileAccept, canImportBook, openBookFile, useReader } from '../store/useReader'
import { AccountChip } from './Login'
import { SurfaceOptions } from './SurfaceOptions'
import { DshPluginDialog } from './DshPluginDialog'
import { Icon } from './icons'

/** One compact home for shelf actions; only one dropdown opens at a time. */
export function ShelfControls({ onOpenCosts }: { onOpenCosts?: () => void }) {
  const { desk, setDesk, showSpineDouban, setShowSpineDouban, session, online, setShowLogin, say } = useReader()
  const local = import.meta.env.VITE_BACKEND === 'local'
  const guest = session.status === 'local' || session.status === 'checking'
  const [open, setOpen] = useState<'account' | 'theme' | null>(null)
  const [dshOpen, setDshOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const themeToggle = useRef<HTMLButtonElement>(null)
  const themePanel = useRef<HTMLDivElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const themeId = useId()
  const surface = DESK_SURFACES.find((s) => s.id === desk) ?? DESK_SURFACES[0]

  useEffect(() => {
    if (open !== 'theme') return
    themePanel.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus()
    const away = (e: PointerEvent) => {
      if (e.target instanceof Node && !root.current?.contains(e.target)) setOpen(null)
    }
    window.addEventListener('pointerdown', away, true)
    return () => window.removeEventListener('pointerdown', away, true)
  }, [open])

  const closeTheme = () => {
    setOpen(null)
    themeToggle.current?.focus()
  }

  return (
    <div
      className={`shelf-controls${guest ? ' shelf-controls-guest' : ''}`}
      role="group"
      aria-label={t("Shelf actions")}
      ref={root}
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(null)
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape' && open === 'theme') {
          e.preventDefault()
          closeTheme()
        }
      }}
    >
      <div className="shelf-language-control" onFocus={() => setOpen(null)}><LanguageSwitch /></div>
      {!isDshEmbedded() && (
        <button
          type="button"
          className="shelf-control shelf-dsh-btn"
          aria-label={t("DSH 插件")}
          title={t("下载或安装 DeepSeek Harness 插件")}
          onClick={() => {
            setOpen(null)
            setDshOpen(true)
          }}
        >
          <Icon.plug size={16} />
          <span className="shelf-theme-name">{t("DSH 插件")}</span>
        </button>
      )}
      <button
        type="button"
        className="shelf-control shelf-theme-toggle"
        ref={themeToggle}
        aria-label={`${t("Appearance")} · ${t(surface.label)}`}
        aria-expanded={open === 'theme'}
        aria-haspopup="dialog"
        aria-controls={open === 'theme' ? themeId : undefined}
        title={t("Appearance")}
        onClick={() => setOpen(open === 'theme' ? null : 'theme')}
      >
        <Icon.palette size={17} />
        <span className="shelf-theme-name">{t("Appearance")}</span>
        <span className="shelf-chevron" aria-hidden="true"><Icon.up size={12} /></span>
      </button>
      {open === 'theme' && (
        <div className="shelf-theme-pop" id={themeId} ref={themePanel} role="dialog" aria-label={t("Appearance")}>
          <SurfaceOptions label={t("Desk theme")} value={desk} items={DESK_SURFACES} onChange={setDesk} />
          <FontOptions />
          <section className="appearance-section shelf-douban-pref">
            <h2>{t("Bookshelf")}</h2>
            <button
              type="button"
              role="switch"
              aria-checked={showSpineDouban}
              className={`shelf-switch-row${showSpineDouban ? ' is-on' : ''}`}
              onClick={() => setShowSpineDouban(!showSpineDouban)}
            >
              <span className="shelf-switch-label">{t("书脊显示豆瓣评分贴纸")}</span>
              <span className="shelf-switch-track" aria-hidden="true">
                <span className="shelf-switch-thumb" />
              </span>
            </button>
            <p className="shelf-switch-note">{t("关闭后仅隐藏仿真书脊上的圆笺，底部信息条与书籍信息仍会保留。")}</p>
          </section>
        </div>
      )}
      {(!guest || (local && session.status === 'local')) && <button
        type="button"
        className="shelf-control shelf-upload"
        aria-label={t("Add book")}
        title={local ? t("添加 EPUB、PDF 或 TXT") : t("Add EPUB or PDF")}
        onClick={() => {
          setOpen(null)
          if (!canImportBook()) {
            void setShowLogin(true)
            return
          }
          if (!local && !online) {
            say(t("当前处于离线状态，联网后才能上传新书。"))
            return
          }
          fileInput.current?.click()
        }}
      >
        <Icon.plus size={17} />
        <span>{t("Add book")}</span>
      </button>}
      {session.status !== 'checking' && <span className="shelf-control-divider" aria-hidden="true" />}
      <AccountChip embedded onOpenCosts={onOpenCosts} open={open === 'account'} onOpenChange={(value) => setOpen(value ? 'account' : null)} />
      <input
        ref={fileInput}
        type="file"
        accept={bookFileAccept}
        aria-label={local ? t("添加 EPUB、PDF 或 TXT") : t("Add EPUB or PDF")}
        hidden
        disabled={!canImportBook()}
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) openBookFile(file)
        }}
      />
      {dshOpen && <DshPluginDialog onClose={() => setDshOpen(false)} />}
    </div>
  )
}
