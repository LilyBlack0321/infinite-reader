import { useState, useSyncExternalStore } from 'react'
import { BookmarkName, BookmarkPreview } from './BookmarkOptions'
import type { ReaderScene } from '../engine/scene'
import { t } from '../i18n'
import { useReader } from '../store/useReader'
import { Icon } from './icons'

/** Subtle top-edge peeking oval bird bookmark for mobile single-page reading. */
export function PhoneBookmark() {
  const phone = useReader((s) => s.scene?.phone ?? false)
  const current = useReader((s) => s.current)
  const bookmark = useReader((s) => s.bookmark)
  const scene = useReader((s) => s.scene)
  const loading = useReader((s) => s.loading)
  const showLogin = useReader((s) => s.showLogin)
  useReader((s) => s.turned)
  const placeBookmarkHere = useReader((s) => s.placeBookmarkHere)
  const jumpToBookmark = useReader((s) => s.jumpToBookmark)
  const removeBookmark = useReader((s) => s.removeBookmark)
  const [open, setOpen] = useState(false)

  if (!scene || !phone || !current || !bookmark || loading || showLogin) return null
  const onCurrent = Boolean(scene?.isBookmarkOnCurrentSpread(bookmark))

  return (
    <div className="phone-bookmark-layer" data-ui>
      <PhonePeek scene={scene} onCurrent={onCurrent} open={() => setOpen(true)} />
      {open && (
        <div className="phone-bookmark-backdrop" role="presentation" onClick={() => setOpen(false)}>
          <div className="phone-bookmark-sheet" role="dialog" aria-label={t('书签')} onClick={(e) => e.stopPropagation()}>
            <button type="button" className="phone-bookmark-close ib" aria-label={t('Close')} onClick={() => setOpen(false)}>
              <Icon.close size={18} />
            </button>
            <div className="phone-bookmark-card">
              <BookmarkPreview scene={scene} />
            </div>
            <div className="phone-bookmark-meta">
              <BookmarkName scene={scene} />
            </div>
            <div className="phone-bookmark-actions">
              {!onCurrent && (
                <button type="button" className="primary" onClick={() => { jumpToBookmark(); setOpen(false) }}>
                  {t('翻到书签页')}
                </button>
              )}
              {!onCurrent && (
                <button type="button" onClick={() => { placeBookmarkHere(); setOpen(false) }}>
                  {t('移到当前页')}
                </button>
              )}
              <button type="button" className="danger" onClick={() => { removeBookmark(); setOpen(false) }}>
                {t('取下书签')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function PhonePeek({ scene, onCurrent, open }: { scene: ReaderScene; onCurrent: boolean; open: () => void }) {
  const { value } = useSyncExternalStore(scene.bookmarkStyles.subscribe, scene.bookmarkStyles.snapshot)
  const scale = value.height / 100
  return <button type="button" className={'phone-bookmark-peek' + (onCurrent ? ' is-current' : '')}
    style={{ width: 48 * value.width / 100, height: 92 * scale, top: (onCurrent ? -44 : -54) * scale }}
    aria-label={onCurrent ? t('View bookmark') : t('翻到书签页')} onClick={open}>
    <BookmarkPreview scene={scene} />
  </button>
}
