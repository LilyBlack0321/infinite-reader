import { useCallback, useEffect, useRef, useState } from 'react'
import {
  PROXY_PREFIX,
  type CacheStatusResponse,
  type HandoverAskResponse,
  type PluginStatusResponse,
  type PluginUpdateResponse,
} from '../types.ts'
import { ProxyApiError, readerClientApi } from './api.ts'
import type { InfiniteReaderLocaleKey } from './locales.ts'

export type TranslateFn = (key: InfiniteReaderLocaleKey, params?: Record<string, string | number>) => string

export interface HandoverAskEvent {
  readonly bookId: string
  readonly bookTitle: string
  readonly author?: string | null
  readonly question: string
  readonly selection?: { readonly text?: string; readonly chapterTitle?: string; readonly anchor?: Record<string, unknown> }
  readonly context?: { readonly before?: string; readonly after?: string; readonly chapterTitle?: string }
  readonly readingPosition?: { readonly chapter: number; readonly start: number; readonly chapterHref?: string; readonly chapterTitle?: string }
}

export interface HandoverAskResult {
  readonly response: HandoverAskResponse
  readonly alreadyOpen?: boolean
  readonly promptError?: string
}

export interface ReaderPanelProps {
  readonly compact: boolean
  readonly t: TranslateFn
  readonly initialAppUrl?: string
  readonly onOpenInSidebar?: () => void
  readonly onOpenSession?: (sessionId: string) => void
  readonly onQuoteInChat?: (text: string, label: string) => boolean
  readonly onHandoverAsk?: (payload: HandoverAskEvent) => Promise<HandoverAskResult>
}

const EMBEDDED_APP_URL = '/api/infinite-reader/app/shelf'

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    /* fall through to legacy textarea copy */
  }
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.setAttribute('readonly', '')
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(ta)
    return ok
  } catch {
    return false
  }
}

function formatPublishedDate(raw: string | null): string | null {
  if (!raw) return null
  const ms = Date.parse(raw)
  if (!Number.isFinite(ms)) return null
  try {
    return new Date(ms).toLocaleDateString(undefined, { year: 'numeric', month: '2-digit', day: '2-digit' })
  } catch {
    return raw.slice(0, 10)
  }
}

function BrandMark() {
  return (
    <span className="ir-brand-mark ir-brand-mark--sm" aria-hidden="true">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
        <path d="M3 6.5A2.5 2.5 0 0 1 5.5 4H10a2 2 0 0 1 2 2v13.5a2 2 0 0 0-2-2H5.5A2.5 2.5 0 0 0 3 20V6.5Z" stroke="#F6F1E6" strokeWidth="1.75" strokeLinejoin="round" />
        <path d="M21 6.5A2.5 2.5 0 0 0 18.5 4H14a2 2 0 0 0-2 2v13.5a2 2 0 0 1 2-2h4.5a2.5 2.5 0 0 1 2.5 2.5V6.5Z" stroke="#F6F1E6" strokeWidth="1.75" strokeLinejoin="round" />
        <path d="M6.5 9.2h2.8M6.5 12.2h2.8M14.7 9.2h2.8M14.7 12.2h2.8" stroke="#D8B77C" strokeWidth="1.4" strokeLinecap="round" />
      </svg>
    </span>
  )
}

/**
 * Unified Infinite Reader panel used in both the left main slot and the right sidebar tab.
 * Both surfaces render the same full 3D app via the Host's persistent same-origin Bearer proxy.
 */
export function ReaderPanel({ compact, t, initialAppUrl, onOpenSession, onHandoverAsk }: ReaderPanelProps) {
  const [status, setStatus] = useState<PluginStatusResponse | null>(null)
  const [loadingStatus, setLoadingStatus] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [sessionNotice, setSessionNotice] = useState<{ sessionId: string; text: string } | null>(null)
  const appUrl = initialAppUrl || EMBEDDED_APP_URL

  const [loginModalOpen, setLoginModalOpen] = useState(false)
  const [cacheOpen, setCacheOpen] = useState(false)
  const [cacheInfo, setCacheInfo] = useState<CacheStatusResponse | null>(null)
  const [cacheBusy, setCacheBusy] = useState(false)
  const [updateInfo, setUpdateInfo] = useState<PluginUpdateResponse | null>(null)
  const [updateModalOpen, setUpdateModalOpen] = useState(false)
  const [updateBusy, setUpdateBusy] = useState(false)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [shelfFrameLoaded, setShelfFrameLoaded] = useState(false)
  const [frameKey, setFrameKey] = useState(0)
  const frameRef = useRef<HTMLIFrameElement | null>(null)

  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [codeSent, setCodeSent] = useState(false)
  const [agreed, setAgreed] = useState(false)
  const [authBusy, setAuthBusy] = useState(false)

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

  const loadStatus = useCallback(async () => {
    setLoadingStatus(true)
    setError(null)
    try {
      const st = await readerClientApi.status()
      setStatus(st)
      if (st.email && !email) setEmail(st.email)
    } catch (err) {
      handleApiError(err)
    } finally {
      setLoadingStatus(false)
    }
  }, [email, handleApiError])

  const checkForUpdates = useCallback(async (force = false, notifyIfLatest = false) => {
    setUpdateBusy(true)
    try {
      const info = await readerClientApi.checkUpdate(force)
      setUpdateInfo(info)
      if (notifyIfLatest) {
        if (info.updateAvailable && info.latestVersion) {
          setCacheOpen(false)
          setUpdateModalOpen(true)
        } else if (info.error) {
          flashNotice(t('updateCheckFailed'))
        } else {
          flashNotice(t('updateUpToDate', { version: info.currentVersion }))
        }
      }
    } catch {
      if (notifyIfLatest) flashNotice(t('updateCheckFailed'))
    } finally {
      setUpdateBusy(false)
    }
  }, [flashNotice, t])

  useEffect(() => {
    void loadStatus()
    void checkForUpdates(false, false)
    // Initial status & update fetch only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const reloadFrame = useCallback(() => {
    setShelfFrameLoaded(false)
    setFrameKey((k) => k + 1)
  }, [])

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
        reloadFrame()
      }
    } catch (err) {
      handleApiError(err)
    } finally {
      setAuthBusy(false)
    }
  }

  const onSignOut = useCallback(async () => {
    setAuthBusy(true)
    setError(null)
    try {
      const next = await readerClientApi.logout()
      setStatus(next)
      reloadFrame()
    } catch (err) {
      handleApiError(err)
    } finally {
      setAuthBusy(false)
    }
  }, [handleApiError, reloadFrame])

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

  const onCopyText = useCallback(async (key: string, value: string) => {
    const ok = await copyToClipboard(value)
    if (ok) {
      setCopiedKey(key)
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800)
    }
  }, [])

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
      // Only handle messages posted by THIS panel's iframe; background retained sessions share window.parent.
      if (!frameRef.current?.contentWindow || event.source !== frameRef.current.contentWindow) return
      const data = event.data as { source?: unknown; type?: unknown; payload?: unknown } | null
      if (!data || data.source !== 'infinite-reader') return
      if (data.type === 'request-login') {
        setError(null)
        setLoginModalOpen(true)
      } else if (data.type === 'request-logout' && status?.connected) {
        void onSignOut()
      } else if (data.type === 'handover-ask' && onHandoverAsk) {
        if (typeof window !== 'undefined' && event.origin !== window.location.origin) return
        const payload = data.payload as Partial<HandoverAskEvent> | null
        if (
          !payload ||
          typeof payload.bookId !== 'string' || !payload.bookId.trim() ||
          typeof payload.bookTitle !== 'string' || !payload.bookTitle.trim() ||
          typeof payload.question !== 'string' || !payload.question.trim()
        ) {
          return
        }
        setError(null)
        setSessionNotice(null)
        flashNotice(t('handoverInProgress'))
        void onHandoverAsk({
          bookId: payload.bookId.trim(),
          bookTitle: payload.bookTitle.trim(),
          author: typeof payload.author === 'string' ? payload.author : null,
          question: payload.question.trim(),
          selection: payload.selection,
          context: payload.context,
          readingPosition: payload.readingPosition,
        }).then(({ response, alreadyOpen, promptError }) => {
          if (promptError) {
            setError(t('handoverPromptFailed', { reason: promptError }))
            return
          }
          if (alreadyOpen) {
            flashNotice(t('handoverSentAlreadyOpen', { title: response.title }))
            return
          }
          const baseText = response.reused
            ? t('handoverSentInWorkspaceReused', { title: response.title })
            : response.warning?.includes('cloud_history_unavailable')
              ? t('handoverHistoryWarning')
              : response.importedCount > 0
                ? t('handoverSentInWorkspace', { title: response.title, count: response.importedCount })
                : t('handoverSentInWorkspaceEmpty', { title: response.title })
          const wsWarn = response.warning?.split(',').find((w) => w.startsWith('workspace_'))
          const text = wsWarn ? `${baseText} (${wsWarn})` : baseText
          setNotice(null)
          setSessionNotice({ sessionId: response.sessionId, text })
        }).catch((err: unknown) => {
          setError(t('handoverFailed', { reason: err instanceof Error ? err.message : String(err) }))
        })
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [baseUrl, flashNotice, onHandoverAsk, onSignOut, status?.connected, t])

  useEffect(() => {
    if (!status?.connected || typeof EventSource === 'undefined') return
    const es = new EventSource(`${PROXY_PREFIX}/_events`)
    const onChatSynced = (event: MessageEvent) => {
      try {
        const parsed = JSON.parse(String(event.data)) as { bookId?: unknown } | null
        if (!parsed || typeof parsed.bookId !== 'string' || !parsed.bookId) return
        frameRef.current?.contentWindow?.postMessage(
          { source: 'infinite-reader-host', type: 'chat-synced', bookId: parsed.bookId },
          window.location.origin,
        )
      } catch {
        /* ignore malformed event */
      }
    }
    es.addEventListener('chat-synced', onChatSynced)
    return () => {
      es.removeEventListener('chat-synced', onChatSynced)
      es.close()
    }
  }, [status?.connected])

  useEffect(() => {
    if (!loginModalOpen && !updateModalOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setLoginModalOpen(false)
        setUpdateModalOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [loginModalOpen, updateModalOpen])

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
          {updateInfo?.updateAvailable && updateInfo.latestVersion && updateInfo.downloadUrl && (
            <button
              type="button"
              className="ir-btn ir-btn--sm ir-btn--update"
              onClick={() => {
                setCacheOpen(false)
                setUpdateModalOpen(true)
              }}
            >
              {compact
                ? t('updateBadgeCompact', { version: updateInfo.latestVersion })
                : t('updateBadge', { version: updateInfo.latestVersion })}
            </button>
          )}
          <button
            type="button"
            className="ir-btn ir-btn--sm"
            aria-expanded={cacheOpen}
            onClick={() => void toggleCachePanel()}
          >
            {t('cacheButton')}
          </button>
          {status?.connected && (
            <button
              type="button"
              className="ir-btn ir-btn--sm"
              onClick={() => {
                reloadFrame()
                void loadStatus()
                void checkForUpdates(true, false)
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
          {updateInfo?.currentVersion && (
            <div className="ir-cache-footer">
              <span className="ir-muted">{t('pluginVersionLabel', { version: updateInfo.currentVersion })}</span>
              <button
                type="button"
                className="ir-link-btn"
                disabled={updateBusy}
                onClick={() => void checkForUpdates(true, true)}
              >
                {updateBusy
                  ? t('updateChecking')
                  : updateInfo.updateAvailable && updateInfo.latestVersion
                    ? t('updateBadge', { version: updateInfo.latestVersion })
                    : t('updateCheck')}
              </button>
            </div>
          )}
        </div>
      )}

      {error && !loginModalOpen && <div className="ir-error" style={{ margin: '8px 12px 0' }}>{error}</div>}
      {sessionNotice && !loginModalOpen && (
        <div className="ir-notice ir-notice--action" style={{ margin: '8px 12px 0' }} role="status">
          <span>{sessionNotice.text}</span>
          <div className="ir-notice-actions">
            {onOpenSession && (
              <button
                type="button"
                className="ir-btn ir-btn--sm ir-btn--primary"
                onClick={() => {
                  const sid = sessionNotice.sessionId
                  setSessionNotice(null)
                  onOpenSession(sid)
                }}
              >
                {t('handoverOpenSession')}
              </button>
            )}
            <button
              type="button"
              className="ir-modal-close"
              aria-label={t('closeModal')}
              onClick={() => setSessionNotice(null)}
            >
              ×
            </button>
          </div>
        </div>
      )}
      {notice && !sessionNotice && !loginModalOpen && <div className="ir-notice" style={{ margin: '8px 12px 0' }}>{notice}</div>}

      <div className="ir-shelf-embed">
        {!shelfFrameLoaded && (
          <div className="ir-shelf-embed-loading">{t('loadingShelf')}</div>
        )}
        <iframe
          ref={frameRef}
          key={frameKey}
          className="ir-shelf-frame"
          src={appUrl}
          title={t('shelfPreviewTitle')}
          allow="clipboard-read; clipboard-write; fullscreen"
          onLoad={() => setShelfFrameLoaded(true)}
        />
      </div>

      {updateModalOpen && updateInfo?.updateAvailable && updateInfo.latestVersion && updateInfo.downloadUrl && (() => {
        const pkgUrl = updateInfo.downloadUrl
        const desktopCmd = `"/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" plugin --profile desktop add ${pkgUrl}`
        const webCmd = `dsh plugin --profile web add ${pkgUrl}`
        const pubDate = formatPublishedDate(updateInfo.publishedAt)
        const rows = [
          { key: 'url', label: t('updateUrlLabel'), value: pkgUrl },
          { key: 'desktop', label: t('updateDesktopCmdLabel'), value: desktopCmd },
          { key: 'web', label: t('updateWebCmdLabel'), value: webCmd },
        ]
        return (
          <div
            className="ir-modal-backdrop"
            role="presentation"
            onClick={(e) => {
              if (e.target === e.currentTarget) setUpdateModalOpen(false)
            }}
          >
            <section
              className="ir-auth-card ir-modal-card ir-update-card"
              role="dialog"
              aria-modal="true"
              aria-labelledby="ir-update-modal-title"
            >
              <div className="ir-modal-head">
                <div className="ir-welcome-brand">
                  <BrandMark />
                  <div className="ir-auth-card-head">
                    <h3 id="ir-update-modal-title">{t('updateModalTitle')}</h3>
                    <div className="ir-update-meta">
                      <span className="ir-pill ir-pill--update">
                        {t('updateVersionRange', { current: updateInfo.currentVersion, latest: updateInfo.latestVersion })}
                      </span>
                      {pubDate && <span className="ir-muted">{t('updateReleaseDate', { date: pubDate })}</span>}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  className="ir-modal-close"
                  aria-label={t('closeModal')}
                  onClick={() => setUpdateModalOpen(false)}
                >
                  ×
                </button>
              </div>

              <p className="ir-muted" style={{ margin: 0 }}>{t('updateGuide')}</p>

              {updateInfo.notes && (
                <div className="ir-update-notes">
                  <strong>{t('updateNotesLabel')}</strong>
                  <p>{updateInfo.notes}</p>
                </div>
              )}

              <div className="ir-update-rows">
                {rows.map((row) => (
                  <div className="ir-update-row" key={row.key}>
                    <span className="ir-muted">{row.label}</span>
                    <div className="ir-update-copy-box">
                      <code className="ir-update-code">{row.value}</code>
                      <button
                        type="button"
                        className="ir-btn ir-btn--sm"
                        onClick={() => void onCopyText(row.key, row.value)}
                      >
                        {copiedKey === row.key ? t('copied') : t('copy')}
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              <div className="ir-row" style={{ justifyContent: 'space-between' }}>
                <button
                  type="button"
                  className="ir-link-btn"
                  disabled={updateBusy}
                  onClick={() => void checkForUpdates(true, true)}
                >
                  {updateBusy ? t('updateChecking') : t('updateCheck')}
                </button>
                <button
                  type="button"
                  className="ir-btn ir-btn--sm"
                  onClick={() => setUpdateModalOpen(false)}
                >
                  {t('closeModal')}
                </button>
              </div>
            </section>
          </div>
        )
      })()}

      {loginModalOpen && !status?.connected && (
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
                <BrandMark />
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
    </div>
  )
}
