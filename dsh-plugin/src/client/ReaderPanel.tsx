import { useCallback, useEffect, useMemo, useState } from 'react'
import type {
  BookOutlineResponse,
  CacheStatusResponse,
  PassageChunk,
  PluginStatusResponse,
  ReaderBookItem,
  ReadingNoteItem,
} from '../types.ts'
import { ProxyApiError, readerClientApi } from './api.ts'
import type { InfiniteReaderLocaleKey } from './locales.ts'

export type TranslateFn = (key: InfiniteReaderLocaleKey, params?: Record<string, string | number>) => string

export interface ReaderPanelProps {
  readonly compact: boolean
  readonly t: TranslateFn
  readonly onOpenInSidebar?: () => void
  readonly onQuoteInChat?: (text: string, label: string) => boolean
}

type DetailTab = 'outline' | 'search' | 'notes'

export function ReaderPanel({ compact, t, onOpenInSidebar, onQuoteInChat }: ReaderPanelProps) {
  const [status, setStatus] = useState<PluginStatusResponse | null>(null)
  const [loadingStatus, setLoadingStatus] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  // Auth form state
  const [loginModalOpen, setLoginModalOpen] = useState(false)
  const [cacheOpen, setCacheOpen] = useState(false)
  const [cacheInfo, setCacheInfo] = useState<CacheStatusResponse | null>(null)
  const [cacheBusy, setCacheBusy] = useState(false)
  const [shelfFrameLoaded, setShelfFrameLoaded] = useState(false)
  const [frameKey, setFrameKey] = useState(0)
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [codeSent, setCodeSent] = useState(false)
  const [agreed, setAgreed] = useState(false)
  const [authBusy, setAuthBusy] = useState(false)

  // Library state
  const [books, setBooks] = useState<ReaderBookItem[]>([])
  const [loadingBooks, setLoadingBooks] = useState(false)
  const [filter, setFilter] = useState('')
  const [selectedBook, setSelectedBook] = useState<ReaderBookItem | null>(null)
  const [detailTab, setDetailTab] = useState<DetailTab>('outline')
  const [shelfSearchMode, setShelfSearchMode] = useState(false)

  // Outline & passages
  const [outline, setOutline] = useState<BookOutlineResponse | null>(null)
  const [selectedChapter, setSelectedChapter] = useState<number | null>(null)
  const [passages, setPassages] = useState<PassageChunk[]>([])
  const [nextStart, setNextStart] = useState<number | null>(null)
  const [loadingDetail, setLoadingDetail] = useState(false)

  // Search
  const [searchQuery, setSearchQuery] = useState('')
  const [searchResults, setSearchResults] = useState<PassageChunk[]>([])
  const [searching, setSearching] = useState(false)

  // Notes
  const [notes, setNotes] = useState<ReadingNoteItem[]>([])
  const [includeHighlights, setIncludeHighlights] = useState(false)
  const [notesOffset, setNotesOffset] = useState<number | null>(null)

  const flashNotice = useCallback((msg: string) => {
    setNotice(msg)
    setTimeout(() => setNotice((prev) => (prev === msg ? null : prev)), 2500)
  }, [])

  const handleApiError = useCallback(
    (err: unknown) => {
      if (err instanceof ProxyApiError) {
        if (err.status === 401) {
          setStatus((prev) => (prev ? { ...prev, connected: false, user: null, billing: null } : prev))
          setError(t('sessionExpired'))
          return
        }
        if (err.status === 402 || err.code === 'insufficient_credits') {
          setError(t('insufficientCredits'))
          return
        }
      }
      setError(err instanceof Error ? err.message : String(err))
    },
    [t],
  )

  const loadBooks = useCallback(async () => {
    setLoadingBooks(true)
    try {
      const res = await readerClientApi.listBooks()
      setBooks(res.books)
    } catch (err) {
      handleApiError(err)
    } finally {
      setLoadingBooks(false)
    }
  }, [handleApiError])

  const loadStatus = useCallback(async () => {
    setLoadingStatus(true)
    setError(null)
    try {
      const st = await readerClientApi.status()
      setStatus(st)
      if (st.email && !email) setEmail(st.email)
      if (st.connected) {
        await loadBooks()
      } else {
        setBooks([])
        setSelectedBook(null)
      }
    } catch (err) {
      handleApiError(err)
    } finally {
      setLoadingStatus(false)
    }
  }, [email, handleApiError, loadBooks])

  useEffect(() => {
    void loadStatus()
    // Initial status fetch only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const filteredBooks = useMemo(() => {
    const q = filter.trim().toLowerCase()
    if (!q) return books
    return books.filter((b) => [b.title, b.author ?? ''].some((s) => s.toLowerCase().includes(q)))
  }, [books, filter])

  const openBook = useCallback(
    async (book: ReaderBookItem) => {
      setSelectedBook(book)
      setShelfSearchMode(false)
      setDetailTab('outline')
      setOutline(null)
      setSelectedChapter(null)
      setPassages([])
      setNextStart(null)
      setSearchResults([])
      setNotes([])
      setNotesOffset(null)
      setError(null)
      setLoadingDetail(true)
      try {
        const res = await readerClientApi.getOutline(book.bookId)
        setOutline(res)
      } catch (err) {
        handleApiError(err)
      } finally {
        setLoadingDetail(false)
      }
    },
    [handleApiError],
  )

  const openChapter = useCallback(
    async (chapter: number, start = 0, append = false) => {
      if (!selectedBook) return
      setError(null)
      setLoadingDetail(true)
      setSelectedChapter(chapter)
      try {
        const res = await readerClientApi.readPassage(selectedBook.bookId, { chapter, start })
        setPassages((prev) => (append ? [...prev, ...res.passages] : [...res.passages]))
        setNextStart(res.nextStart)
      } catch (err) {
        handleApiError(err)
      } finally {
        setLoadingDetail(false)
      }
    },
    [handleApiError, selectedBook],
  )

  const loadNotes = useCallback(
    async (bookId: string, incl: boolean, offset = 0, append = false) => {
      setError(null)
      setLoadingDetail(true)
      try {
        const res = await readerClientApi.getNotes({ bookId, includeHighlights: incl, offset, limit: 20 })
        setNotes((prev) => (append ? [...prev, ...res.notes] : [...res.notes]))
        setNotesOffset(res.nextOffset)
      } catch (err) {
        handleApiError(err)
      } finally {
        setLoadingDetail(false)
      }
    },
    [handleApiError],
  )

  const runSearch = useCallback(async () => {
    const q = searchQuery.trim()
    if (!q) return
    setError(null)
    setSearching(true)
    try {
      if (shelfSearchMode || !selectedBook) {
        const res = await readerClientApi.searchShelf(q, 8)
        setSearchResults([...res.passages])
      } else {
        const res = await readerClientApi.searchBook(selectedBook.bookId, q, 6)
        setSearchResults([...res.passages])
      }
    } catch (err) {
      handleApiError(err)
    } finally {
      setSearching(false)
    }
  }, [handleApiError, searchQuery, selectedBook, shelfSearchMode])

  const emitQuote = useCallback(
    async (text: string, label: string) => {
      if (onQuoteInChat && onQuoteInChat(text, label)) {
        flashNotice(t('quotedToast'))
        return
      }
      try {
        await navigator.clipboard.writeText(`> ${text.replace(/\n/g, '\n> ')}\n\n— ${label}`)
        flashNotice(t('copied'))
      } catch {
        setError('Clipboard unavailable')
      }
    },
    [flashNotice, onQuoteInChat, t],
  )

  const onSendCode = async () => {
    const addr = email.trim()
    if (!addr) return
    setAuthBusy(true)
    setError(null)
    try {
      await readerClientApi.requestCode(addr)
      setCodeSent(true)
      flashNotice(t('codeSent'))
    } catch (err) {
      handleApiError(err)
    } finally {
      setAuthBusy(false)
    }
  }

  const onVerify = async () => {
    if (!agreed) {
      setError(t('termsRequired'))
      return
    }
    const termsVersion = status?.providers?.termsVersion ?? ''
    if (!termsVersion) {
      setError('Missing terms version from server.')
      return
    }
    setAuthBusy(true)
    setError(null)
    try {
      const next = await readerClientApi.verifyCode({
        email: email.trim(),
        code: code.trim(),
        termsVersion,
        accepted: true,
      })
      setStatus(next)
      setCode('')
      setCodeSent(false)
      if (next.connected) {
        setLoginModalOpen(false)
        setShelfFrameLoaded(false)
        setFrameKey((k) => k + 1)
        await loadBooks()
      }
    } catch (err) {
      handleApiError(err)
    } finally {
      setAuthBusy(false)
    }
  }

  const onSignOut = async () => {
    setAuthBusy(true)
    setError(null)
    try {
      const next = await readerClientApi.logout()
      setStatus(next)
      setBooks([])
      setSelectedBook(null)
      setShelfFrameLoaded(false)
      setFrameKey((k) => k + 1)
    } catch (err) {
      handleApiError(err)
    } finally {
      setAuthBusy(false)
    }
  }

  const formatBytes = (bytes: number) => {
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  }

  const toggleCachePanel = async () => {
    const next = !cacheOpen
    setCacheOpen(next)
    if (next) {
      try {
        setCacheInfo(await readerClientApi.cacheStatus())
      } catch {
        setCacheInfo(null)
      }
    }
  }

  const onClearCache = async () => {
    setCacheBusy(true)
    try {
      const next = await readerClientApi.clearCache()
      setCacheInfo(next)
      flashNotice(t('cacheCleared'))
    } catch (err) {
      handleApiError(err)
    } finally {
      setCacheBusy(false)
    }
  }

  const baseUrl = status?.baseUrl ?? 'https://ereader.space'
  const showShelfOnly = compact && (selectedBook !== null || shelfSearchMode)
  const embeddedAppUrl = '/api/infinite-reader/app/shelf'

  useEffect(() => {
    const allowedOrigins = new Set<string>()
    if (typeof window !== 'undefined' && window.location?.origin) allowedOrigins.add(window.location.origin)
    try {
      allowedOrigins.add(new URL(baseUrl).origin)
    } catch {
      /* ignore invalid baseUrl */
    }
    const onMessage = (event: MessageEvent) => {
      if (!allowedOrigins.has(event.origin)) return
      const data = event.data as { source?: unknown; type?: unknown } | null
      if (!data || data.source !== 'infinite-reader') return
      if (data.type === 'request-login') {
        setError(null)
        setLoginModalOpen(true)
      } else if (data.type === 'request-logout' && status?.connected) {
        void onSignOut()
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [baseUrl, status?.connected])

  useEffect(() => {
    if (!loginModalOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setLoginModalOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [loginModalOpen])

  return (
    <div className={compact ? 'ir-root' : 'ir-root ir-root--main'}>
      <header className="ir-header" {...(!compact ? { 'data-window-drag': '' } : {})}>
        <div className="ir-header-title">
          <span>{t('panelTitle')}</span>
          {status?.billing && (
            <span className="ir-pill ir-pill--accent">
              {status.billing.plan === 'pro' ? t('planPro') : t('planFree')}
              {' · '}
              {Math.floor(status.billing.credits.total).toLocaleString()} {t('creditsLabel')}
            </span>
          )}
        </div>
        <div className="ir-header-meta">
          {!status?.connected && status !== null && (
            <button
              type="button"
              className="ir-btn ir-btn--sm ir-btn--primary"
              onClick={() => {
                setError(null)
                setLoginModalOpen(true)
              }}
            >
              {t('emailSignInCta')}
            </button>
          )}
          {!compact && (
            <button
              type="button"
              className="ir-btn ir-btn--sm"
              aria-expanded={cacheOpen}
              onClick={() => void toggleCachePanel()}
            >
              {t('cacheButton')}
            </button>
          )}
          {status?.connected && (
            <button
              type="button"
              className="ir-btn ir-btn--sm"
              onClick={() => {
                setShelfFrameLoaded(false)
                setFrameKey((k) => k + 1)
                void loadStatus()
              }}
              disabled={loadingStatus}
            >
              {t('refresh')}
            </button>
          )}
        </div>
      </header>

      {cacheOpen && (
        <div className="ir-cache-pop" role="dialog" aria-label={t('cacheTitle')}>
          <div className="ir-row" style={{ justifyContent: 'space-between' }}>
            <strong>{t('cacheTitle')}</strong>
            <button type="button" className="ir-modal-close" aria-label={t('closeModal')} onClick={() => setCacheOpen(false)}>×</button>
          </div>
          {cacheInfo && !cacheInfo.enabled ? (
            <p className="ir-muted" style={{ margin: 0 }}>{t('cacheDisabled')}</p>
          ) : (
            <>
              <div className="ir-muted">
                {cacheInfo
                  ? t('cacheUsage', { used: formatBytes(cacheInfo.totalBytes), limit: formatBytes(cacheInfo.maxBytes) })
                  : t('loading')}
              </div>
              {cacheInfo && (
                <div className="ir-muted">{t('cacheFiles', { count: cacheInfo.entryCount })}</div>
              )}
              <p className="ir-muted" style={{ margin: 0 }}>{t('cacheNote')}</p>
              <button
                type="button"
                className="ir-btn ir-btn--sm"
                disabled={cacheBusy || !cacheInfo || cacheInfo.entryCount === 0}
                onClick={() => void onClearCache()}
              >
                {cacheBusy ? t('cacheClearing') : t('cacheClear')}
              </button>
            </>
          )}
        </div>
      )}

      {error && !loginModalOpen && <div className="ir-error" style={{ margin: '8px 12px 0' }}>{error}</div>}
      {notice && !loginModalOpen && <div className="ir-notice" style={{ margin: '8px 12px 0' }}>{notice}</div>}

      {loadingStatus && !status ? (
        <div className="ir-empty">{t('loading')}</div>
      ) : !status?.connected ? (
        <>
          {!compact ? (
            <div className="ir-shelf-embed">
              {!shelfFrameLoaded && (
                <div className="ir-shelf-embed-loading">{t('loadingShelf')}</div>
              )}
              <iframe
                key={frameKey}
                className="ir-shelf-frame"
                src={embeddedAppUrl}
                title={t('shelfPreviewTitle')}
                allow="clipboard-read; clipboard-write; fullscreen"
                onLoad={() => setShelfFrameLoaded(true)}
              />
            </div>
          ) : (
            <div className="ir-auth-wrap">
              <div className="ir-welcome ir-welcome--compact">
                <section className="ir-welcome-hero">
                  <div className="ir-welcome-brand">
                    <span className="ir-brand-mark" aria-hidden="true">
                      <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
                        <path d="M3 6.5A2.5 2.5 0 0 1 5.5 4H10a2 2 0 0 1 2 2v13.5a2 2 0 0 0-2-2H5.5A2.5 2.5 0 0 0 3 20V6.5Z" stroke="#F6F1E6" strokeWidth="1.75" strokeLinejoin="round" />
                        <path d="M21 6.5A2.5 2.5 0 0 0 18.5 4H14a2 2 0 0 0-2 2v13.5a2 2 0 0 1 2-2h4.5a2.5 2.5 0 0 1 2.5 2.5V6.5Z" stroke="#F6F1E6" strokeWidth="1.75" strokeLinejoin="round" />
                        <path d="M6.5 9.2h2.8M6.5 12.2h2.8M14.7 9.2h2.8M14.7 12.2h2.8" stroke="#D8B77C" strokeWidth="1.4" strokeLinecap="round" />
                      </svg>
                    </span>
                    <div>
                      <h2 className="ir-welcome-title">{t('connectTitle')}</h2>
                      <p className="ir-welcome-subtitle">{t('connectSubtitle')}</p>
                    </div>
                  </div>
                  <div className="ir-feature-list ir-feature-list--compact">
                    <div className="ir-feature-item">
                      <span className="ir-feature-dot" aria-hidden="true" />
                      <div>
                        <strong>{t('featureShelfTitle')}</strong>
                        <span className="ir-muted">{t('featureShelfDesc')}</span>
                      </div>
                    </div>
                    <div className="ir-feature-item">
                      <span className="ir-feature-dot" aria-hidden="true" />
                      <div>
                        <strong>{t('featureSearchTitle')}</strong>
                        <span className="ir-muted">{t('featureSearchDesc')}</span>
                      </div>
                    </div>
                    <div className="ir-feature-item">
                      <span className="ir-feature-dot" aria-hidden="true" />
                      <div>
                        <strong>{t('featureNotesTitle')}</strong>
                        <span className="ir-muted">{t('featureNotesDesc')}</span>
                      </div>
                    </div>
                    <div className="ir-feature-item">
                      <span className="ir-feature-dot" aria-hidden="true" />
                      <div>
                        <strong>{t('featureToolsTitle')}</strong>
                        <span className="ir-muted">{t('featureToolsDesc')}</span>
                      </div>
                    </div>
                  </div>
                  <div className="ir-welcome-footer">
                    <button
                      type="button"
                      className="ir-btn ir-btn--primary"
                      onClick={() => {
                        setError(null)
                        setLoginModalOpen(true)
                      }}
                    >
                      {t('emailSignInCta')}
                    </button>
                    <a className="ir-btn" href={`${baseUrl}/shelf`} target="_blank" rel="noopener noreferrer">
                      {t('tryWebReader')}
                    </a>
                  </div>
                </section>
              </div>
            </div>
          )}

          {loginModalOpen && (
            <div
              className="ir-modal-backdrop"
              role="presentation"
              onClick={(e) => {
                if (e.target === e.currentTarget) setLoginModalOpen(false)
              }}
            >
              <section
                className="ir-auth-card ir-modal-card"
                role="dialog"
                aria-modal="true"
                aria-labelledby="ir-login-modal-title"
              >
                <div className="ir-modal-head">
                  <div className="ir-welcome-brand">
                    <span className="ir-brand-mark ir-brand-mark--sm" aria-hidden="true">
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                        <path d="M3 6.5A2.5 2.5 0 0 1 5.5 4H10a2 2 0 0 1 2 2v13.5a2 2 0 0 0-2-2H5.5A2.5 2.5 0 0 0 3 20V6.5Z" stroke="#F6F1E6" strokeWidth="1.75" strokeLinejoin="round" />
                        <path d="M21 6.5A2.5 2.5 0 0 0 18.5 4H14a2 2 0 0 0-2 2v13.5a2 2 0 0 1 2-2h4.5a2.5 2.5 0 0 1 2.5 2.5V6.5Z" stroke="#F6F1E6" strokeWidth="1.75" strokeLinejoin="round" />
                        <path d="M6.5 9.2h2.8M6.5 12.2h2.8M14.7 9.2h2.8M14.7 12.2h2.8" stroke="#D8B77C" strokeWidth="1.4" strokeLinecap="round" />
                      </svg>
                    </span>
                    <div className="ir-auth-card-head">
                      <h3 id="ir-login-modal-title">{t('authCardTitle')}</h3>
                      <span className="ir-pill ir-pill--subtle">{status?.baseUrl ?? baseUrl}</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="ir-modal-close"
                    aria-label={t('closeModal')}
                    onClick={() => setLoginModalOpen(false)}
                  >
                    ×
                  </button>
                </div>

                <p className="ir-muted" style={{ margin: 0 }}>{t('authReassurance')}</p>
                {error && <div className="ir-error">{error}</div>}
                {notice && <div className="ir-notice">{notice}</div>}

                {status?.providers && !status.providers.email ? (
                  <div className="ir-notice">{t('emailDisabled')}</div>
                ) : !codeSent ? (
                  <>
                    <div className="ir-row">
                      <input
                        className="ir-input"
                        type="email"
                        value={email}
                        autoFocus
                        placeholder={t('emailPlaceholder')}
                        onChange={(e) => setEmail(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && email.trim() && !authBusy) void onSendCode()
                        }}
                      />
                      <button
                        type="button"
                        className="ir-btn ir-btn--primary"
                        disabled={authBusy || !email.trim()}
                        onClick={() => void onSendCode()}
                      >
                        {authBusy ? t('sendingCode') : t('sendCode')}
                      </button>
                    </div>
                    <p className="ir-muted ir-terms-hint">
                      {t('termsBeforeSend')}{' '}
                      <a href={status?.termsUrl ?? `${baseUrl}/terms`} target="_blank" rel="noopener noreferrer">
                        {t('termsLink')}
                      </a>
                      {status?.providers?.termsVersion ? ` (${status.providers.termsVersion})` : ''}
                    </p>
                  </>
                ) : (
                  <>
                    <div className="ir-notice">
                      {t('codeSentTo', { email: email.trim() })}
                    </div>
                    <input
                      className="ir-input"
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      value={code}
                      autoFocus
                      placeholder={t('codePlaceholder')}
                      onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && code.length === 6 && agreed && !authBusy) void onVerify()
                      }}
                    />
                    <label className="ir-checkbox">
                      <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
                      <span>
                        {t('termsPrefix')}{' '}
                        <a href={status?.termsUrl ?? `${baseUrl}/terms`} target="_blank" rel="noopener noreferrer">
                          {t('termsLink')}
                        </a>
                        {status?.providers?.termsVersion ? ` (${status.providers.termsVersion})` : ''}
                      </span>
                    </label>
                    <button
                      type="button"
                      className="ir-btn ir-btn--primary"
                      disabled={authBusy || code.length !== 6 || !agreed}
                      onClick={() => void onVerify()}
                    >
                      {authBusy ? t('verifying') : t('verifySignIn')}
                    </button>
                    <div className="ir-row" style={{ justifyContent: 'space-between' }}>
                      <button
                        type="button"
                        className="ir-link-btn"
                        disabled={authBusy}
                        onClick={() => {
                          setCodeSent(false)
                          setCode('')
                          setError(null)
                        }}
                      >
                        {t('changeEmail')}
                      </button>
                      <button
                        type="button"
                        className="ir-link-btn"
                        disabled={authBusy}
                        onClick={() => void onSendCode()}
                      >
                        {t('resendCode')}
                      </button>
                    </div>
                  </>
                )}
              </section>
            </div>
          )}
        </>
      ) : !compact ? (
        <div className="ir-shelf-embed">
          {!shelfFrameLoaded && (
            <div className="ir-shelf-embed-loading">{t('loadingShelf')}</div>
          )}
          <iframe
            key={frameKey}
            className="ir-shelf-frame"
            src={embeddedAppUrl}
            title={t('shelfPreviewTitle')}
            allow="clipboard-read; clipboard-write; fullscreen"
            onLoad={() => setShelfFrameLoaded(true)}
          />
        </div>
      ) : (
        <div className="ir-body">
          {!showShelfOnly && (
            <aside className={compact ? 'ir-shelf-pane ir-shelf-pane--full' : 'ir-shelf-pane'}>
              <div className="ir-pane-tools">
                <input
                  className="ir-input"
                  type="search"
                  value={filter}
                  placeholder={t('searchShelfPlaceholder')}
                  onChange={(e) => setFilter(e.target.value)}
                />
                <button
                  type="button"
                  className="ir-btn ir-btn--sm"
                  onClick={() => {
                    setShelfSearchMode(true)
                    setSelectedBook(null)
                    setSearchResults([])
                  }}
                >
                  {t('searchAllBooks')}
                </button>
              </div>
              <div className="ir-scroll">
                {loadingBooks ? (
                  <div className="ir-empty">{t('loading')}</div>
                ) : filteredBooks.length === 0 ? (
                  <div className="ir-empty">{books.length === 0 ? t('noBooks') : t('noMatches')}</div>
                ) : (
                  filteredBooks.map((book) => {
                    const pct = typeof book.progress?.percent === 'number' ? Math.max(0, Math.min(100, book.progress.percent)) : 0
                    return (
                      <button
                        key={book.bookId}
                        type="button"
                        className={selectedBook?.bookId === book.bookId ? 'ir-book-card ir-book-card--active' : 'ir-book-card'}
                        onClick={() => void openBook(book)}
                      >
                        <div className="ir-book-title">{book.title}</div>
                        <div className="ir-muted">{book.author ?? book.format.toUpperCase()}</div>
                        <div className="ir-row" style={{ marginTop: 2, flexWrap: 'wrap' }}>
                          <span className="ir-pill">{book.format.toUpperCase()}</span>
                          <span className={book.searchable ? 'ir-pill ir-pill--accent' : 'ir-pill'}>
                            {book.searchable ? t('indexed') : t('notIndexed')}
                          </span>
                          {pct > 0 && <span className="ir-muted">{Math.round(pct)}%</span>}
                        </div>
                        {pct > 0 && (
                          <div className="ir-progress-track">
                            <div className="ir-progress-fill" style={{ width: `${pct}%` }} />
                          </div>
                        )}
                      </button>
                    )
                  })
                )}
              </div>
            </aside>
          )}

          {(!compact || showShelfOnly) && (
            <section className="ir-detail-pane">
              {shelfSearchMode ? (
                <>
                  <div className="ir-tabs">
                    {compact && (
                      <button
                        type="button"
                        className="ir-btn ir-btn--sm"
                        onClick={() => setShelfSearchMode(false)}
                      >
                        {t('backToShelf')}
                      </button>
                    )}
                    <strong>{t('shelfSearchHeading')}</strong>
                  </div>
                  <div className="ir-pane-tools">
                    <div className="ir-row">
                      <input
                        className="ir-input"
                        type="search"
                        value={searchQuery}
                        placeholder={t('semanticQueryPlaceholder')}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void runSearch()
                        }}
                      />
                      <button
                        type="button"
                        className="ir-btn ir-btn--primary"
                        disabled={searching || !searchQuery.trim()}
                        onClick={() => void runSearch()}
                      >
                        {searching ? t('searching') : t('searchAllBooks')}
                      </button>
                    </div>
                  </div>
                  <div className="ir-scroll">
                    {searchResults.length === 0 ? (
                      <div className="ir-empty">{t('noResults')}</div>
                    ) : (
                      searchResults.map((chunk) => (
                        <article key={chunk.chunkId} className="ir-card">
                          <div className="ir-row" style={{ justifyContent: 'space-between' }}>
                            <span className="ir-muted">
                              {chunk.bookTitle ?? ''} · {chunk.chapterTitle ?? `#${chunk.chapter}`}
                            </span>
                            {typeof chunk.score === 'number' && (
                              <span className="ir-pill">{t('scoreLabel')} {chunk.score.toFixed(2)}</span>
                            )}
                          </div>
                          <p className="ir-passage-text">{chunk.text}</p>
                          <div className="ir-row">
                            <button
                              type="button"
                              className="ir-btn ir-btn--sm"
                              onClick={() => void emitQuote(chunk.text, `${chunk.bookTitle ?? ''} ${chunk.chapterTitle ?? ''}`.trim())}
                            >
                              {onQuoteInChat ? t('quoteInChat') : t('copy')}
                            </button>
                          </div>
                        </article>
                      ))
                    )}
                  </div>
                </>
              ) : !selectedBook ? (
                <div className="ir-empty">{t('selectBookHint')}</div>
              ) : (
                <>
                  <div className="ir-tabs">
                    {compact && (
                      <button
                        type="button"
                        className="ir-btn ir-btn--sm"
                        onClick={() => setSelectedBook(null)}
                      >
                        {t('backToShelf')}
                      </button>
                    )}
                    <button
                      type="button"
                      className={detailTab === 'outline' ? 'ir-tab ir-tab--active' : 'ir-tab'}
                      onClick={() => setDetailTab('outline')}
                    >
                      {t('tabOutline')}
                    </button>
                    <button
                      type="button"
                      className={detailTab === 'search' ? 'ir-tab ir-tab--active' : 'ir-tab'}
                      onClick={() => setDetailTab('search')}
                    >
                      {t('tabSearch')}
                    </button>
                    <button
                      type="button"
                      className={detailTab === 'notes' ? 'ir-tab ir-tab--active' : 'ir-tab'}
                      onClick={() => {
                        setDetailTab('notes')
                        void loadNotes(selectedBook.bookId, includeHighlights, 0, false)
                      }}
                    >
                      {t('tabNotes')}
                    </button>
                    <a
                      className="ir-btn ir-btn--sm"
                      style={{ marginLeft: 'auto' }}
                      href={`${baseUrl}/book/${encodeURIComponent(selectedBook.bookId)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {t('openWeb')}
                    </a>
                  </div>

                  {detailTab === 'outline' && (
                    <div className="ir-scroll">
                      <div className="ir-muted">
                        <strong>{selectedBook.title}</strong>
                        {selectedBook.author ? ` · ${selectedBook.author}` : ''}
                      </div>
                      {loadingDetail && !outline ? (
                        <div className="ir-empty">{t('loading')}</div>
                      ) : !outline || outline.chapters.length === 0 ? (
                        <div className="ir-empty">{t('noChapters')}</div>
                      ) : (
                        <>
                          {outline.chapters.map((ch) => (
                            <div key={ch.chapter}>
                              <button
                                type="button"
                                className={selectedChapter === ch.chapter ? 'ir-chapter-row ir-chapter-row--active' : 'ir-chapter-row'}
                                onClick={() => void openChapter(ch.chapter, 0, false)}
                              >
                                {ch.title ?? `Chapter ${ch.chapter + 1}`}
                              </button>
                              {selectedChapter === ch.chapter && passages.length > 0 && (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '8px 0 8px 10px' }}>
                                  {passages.map((p) => (
                                    <article key={p.chunkId} className="ir-card">
                                      <p className="ir-passage-text">{p.text}</p>
                                      <div className="ir-row">
                                        <button
                                          type="button"
                                          className="ir-btn ir-btn--sm"
                                          onClick={() => void emitQuote(p.text, `${selectedBook.title} · ${ch.title ?? ''}`.trim())}
                                        >
                                          {onQuoteInChat ? t('quoteInChat') : t('copy')}
                                        </button>
                                      </div>
                                    </article>
                                  ))}
                                  {nextStart !== null && (
                                    <button
                                      type="button"
                                      className="ir-btn ir-btn--sm"
                                      disabled={loadingDetail}
                                      onClick={() => void openChapter(ch.chapter, nextStart, true)}
                                    >
                                      {loadingDetail ? t('loading') : t('loadMore')}
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>
                          ))}
                        </>
                      )}
                    </div>
                  )}

                  {detailTab === 'search' && (
                    <>
                      <div className="ir-pane-tools">
                        <div className="ir-row">
                          <input
                            className="ir-input"
                            type="search"
                            value={searchQuery}
                            placeholder={t('semanticQueryPlaceholder')}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') void runSearch()
                            }}
                          />
                          <button
                            type="button"
                            className="ir-btn ir-btn--primary"
                            disabled={searching || !searchQuery.trim()}
                            onClick={() => void runSearch()}
                          >
                            {searching ? t('searching') : t('searchBook')}
                          </button>
                        </div>
                      </div>
                      <div className="ir-scroll">
                        {searchResults.length === 0 ? (
                          <div className="ir-empty">{t('noResults')}</div>
                        ) : (
                          searchResults.map((chunk) => (
                            <article key={chunk.chunkId} className="ir-card">
                              <div className="ir-row" style={{ justifyContent: 'space-between' }}>
                                <span className="ir-muted">{chunk.chapterTitle ?? `#${chunk.chapter}`}</span>
                                {typeof chunk.score === 'number' && (
                                  <span className="ir-pill">{t('scoreLabel')} {chunk.score.toFixed(2)}</span>
                                )}
                              </div>
                              <p className="ir-passage-text">{chunk.text}</p>
                              <div className="ir-row">
                                <button
                                  type="button"
                                  className="ir-btn ir-btn--sm"
                                  onClick={() => void emitQuote(chunk.text, `${selectedBook.title} · ${chunk.chapterTitle ?? ''}`.trim())}
                                >
                                  {onQuoteInChat ? t('quoteInChat') : t('copy')}
                                </button>
                              </div>
                            </article>
                          ))
                        )}
                      </div>
                    </>
                  )}

                  {detailTab === 'notes' && (
                    <>
                      <div className="ir-pane-tools">
                        <label className="ir-checkbox">
                          <input
                            type="checkbox"
                            checked={includeHighlights}
                            onChange={(e) => {
                              const next = e.target.checked
                              setIncludeHighlights(next)
                              void loadNotes(selectedBook.bookId, next, 0, false)
                            }}
                          />
                          <span>{t('includeHighlights')}</span>
                        </label>
                      </div>
                      <div className="ir-scroll">
                        {loadingDetail && notes.length === 0 ? (
                          <div className="ir-empty">{t('loading')}</div>
                        ) : notes.length === 0 ? (
                          <div className="ir-empty">{t('noNotes')}</div>
                        ) : (
                          <>
                            {notes.map((n, idx) => (
                              <article key={n.noteId ?? n.annotationId ?? `${idx}`} className="ir-card">
                                {n.quote && <blockquote className="ir-quote-block">{n.quote}</blockquote>}
                                {n.note && <p className="ir-passage-text">{n.note}</p>}
                                {n.tags && n.tags.length > 0 && (
                                  <div className="ir-row" style={{ flexWrap: 'wrap' }}>
                                    {n.tags.map((tag) => (
                                      <span key={tag} className="ir-pill">#{tag}</span>
                                    ))}
                                  </div>
                                )}
                                <div className="ir-row">
                                  <button
                                    type="button"
                                    className="ir-btn ir-btn--sm"
                                    onClick={() => void emitQuote(
                                      [n.quote, n.note].filter(Boolean).join('\n\n'),
                                      selectedBook.title,
                                    )}
                                  >
                                    {onQuoteInChat ? t('quoteInChat') : t('copy')}
                                  </button>
                                </div>
                              </article>
                            ))}
                            {notesOffset !== null && (
                              <button
                                type="button"
                                className="ir-btn ir-btn--sm"
                                disabled={loadingDetail}
                                onClick={() => void loadNotes(selectedBook.bookId, includeHighlights, notesOffset, true)}
                              >
                                {t('loadMore')}
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </>
                  )}
                </>
              )}
            </section>
          )}
        </div>
      )}
    </div>
  )
}
