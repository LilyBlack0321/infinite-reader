import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { mcpApi, type OAuthGrantSummary } from '../api/mcp'
import { getLocale, t } from '../i18n'
import { useReader } from '../store/useReader'
import { Icon } from './icons'
import { buildMcpSnippet, formatGrantTimestamp, type McpSnippetTab } from './mcpConfig'
import './mcp-dialog.css'

function formatDate(ts: number): string {
  return new Date(formatGrantTimestamp(ts)).toLocaleDateString(getLocale(), {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  })
}

export function McpDialog() {
  const open = useReader((s) => s.mcpOpen)
  const userKey = useReader((s) => (s.session.status === 'user' ? s.session.user.id : 'none'))
  const isUser = useReader((s) => s.session.status === 'user')
  return open && isUser ? <McpDialogInner key={userKey} /> : null
}

function McpDialogInner() {
  const closeMcp = useReader((s) => s.closeMcp)
  const online = useReader((s) => s.online)
  const scene = useReader((s) => s.scene)
  const dialog = useRef<HTMLDialogElement>(null)
  const copyTimer = useRef<number | null>(null)
  const loadAbort = useRef<AbortController | null>(null)
  const requestSeq = useRef(0)

  const [tab, setTab] = useState<McpSnippetTab>('url')
  const [copied, setCopied] = useState(false)
  const [grants, setGrants] = useState<OAuthGrantSummary[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(() => online)
  const [loadingMore, setLoadingMore] = useState(false)
  const [revokingId, setRevokingId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const copyValue = buildMcpSnippet(window.location.origin, tab)

  useEffect(() => {
    const el = dialog.current
    if (!el) return
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    if (!el.open) el.showModal()
    return () => {
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current)
      requestSeq.current += 1
      loadAbort.current?.abort()
      if (el.open) el.close()
      if (previous?.isConnected) previous.focus({ preventScroll: true })
    }
  }, [])

  useEffect(() => {
    if (!scene) return
    scene.suspendInteraction(true)
    return () => scene.suspendInteraction(false)
  }, [scene])

  useEffect(() => {
    if (!online) {
      loadAbort.current?.abort()
      return
    }
    const seq = ++requestSeq.current
    loadAbort.current?.abort()
    const controller = new AbortController()
    loadAbort.current = controller
    const load = async () => {
      try {
        await Promise.resolve()
        if (controller.signal.aborted || seq !== requestSeq.current) return
        setLoading(true)
        setLoadingMore(false)
        setCursor(null)
        setError(null)
        const page = await mcpApi.listGrants({}, controller.signal)
        if (controller.signal.aborted || seq !== requestSeq.current) return
        setGrants(page.grants)
        setCursor(page.cursor)
      } catch (err) {
        if (controller.signal.aborted || seq !== requestSeq.current) return
        setError(err instanceof Error ? err.message : t('无法加载已授权应用列表。'))
      } finally {
        if (seq === requestSeq.current) setLoading(false)
      }
    }
    void load()
    return () => {
      loadAbort.current?.abort()
    }
  }, [online])

  const refreshGrants = async () => {
    if (!online || loading || loadingMore) return
    const seq = ++requestSeq.current
    loadAbort.current?.abort()
    const controller = new AbortController()
    loadAbort.current = controller
    setLoading(true)
    setLoadingMore(false)
    setCursor(null)
    setError(null)
    try {
      const page = await mcpApi.listGrants({}, controller.signal)
      if (controller.signal.aborted || seq !== requestSeq.current) return
      setGrants(page.grants)
      setCursor(page.cursor)
    } catch (err) {
      if (controller.signal.aborted || seq !== requestSeq.current) return
      setError(err instanceof Error ? err.message : t('无法加载已授权应用列表。'))
    } finally {
      if (seq === requestSeq.current) setLoading(false)
    }
  }

  const selectTab = (next: McpSnippetTab) => {
    setTab(next)
    setCopied(false)
    if (copyTimer.current !== null) {
      window.clearTimeout(copyTimer.current)
      copyTimer.current = null
    }
  }

  const copySnippet = async () => {
    try {
      await navigator.clipboard.writeText(copyValue)
      setCopied(true)
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current)
      copyTimer.current = window.setTimeout(() => setCopied(false), 2000)
    } catch {
      const target = dialog.current?.querySelector('.mcp-dialog-snippet code, .mcp-dialog-snippet pre')
      if (target) {
        const range = document.createRange()
        range.selectNodeContents(target)
        const sel = window.getSelection()
        sel?.removeAllRanges()
        sel?.addRange(range)
      }
    }
  }

  const loadMore = async () => {
    if (!cursor || loading || loadingMore || !online) return
    const seq = ++requestSeq.current
    loadAbort.current?.abort()
    const controller = new AbortController()
    loadAbort.current = controller
    setLoadingMore(true)
    setError(null)
    try {
      const page = await mcpApi.listGrants({ cursor }, controller.signal)
      if (controller.signal.aborted || seq !== requestSeq.current) return
      setGrants((prev) => {
        const seen = new Set(prev.map((g) => g.id))
        return [...prev, ...page.grants.filter((g) => !seen.has(g.id))]
      })
      setCursor(page.cursor)
    } catch (err) {
      if (!controller.signal.aborted && seq === requestSeq.current) {
        setError(err instanceof Error ? err.message : t('无法加载已授权应用列表。'))
      }
    } finally {
      if (seq === requestSeq.current) setLoadingMore(false)
    }
  }

  const revoke = async (grantId: string) => {
    if (revokingId || !online) return
    setRevokingId(grantId)
    setError(null)
    try {
      await mcpApi.revokeGrant(grantId)
      setGrants((prev) => prev.filter((g) => g.id !== grantId))
    } catch (err) {
      setError(err instanceof Error ? err.message : t('撤销授权失败，请重试。'))
    } finally {
      setRevokingId(null)
    }
  }

  return createPortal(
    <dialog
      ref={dialog}
      className="mcp-dialog"
      data-ui
      aria-labelledby="mcp-dialog-title"
      aria-describedby="mcp-dialog-desc"
      onCancel={(e) => {
        e.preventDefault()
        closeMcp()
      }}
      onClick={(e) => {
        if (e.target !== e.currentTarget) return
        const r = e.currentTarget.getBoundingClientRect()
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) closeMcp()
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="mcp-dialog-head">
        <div className="mcp-dialog-title-wrap">
          <span className="mcp-dialog-icon" aria-hidden="true"><Icon.plug size={18} /></span>
          <div>
            <h2 id="mcp-dialog-title">{t('MCP / 外部应用')}</h2>
            <div className="mcp-dialog-sub">{t('OAuth 2.1 · 只读查询与语义检索')}</div>
          </div>
        </div>
        <button type="button" className="mcp-dialog-close" aria-label={t('Close')} onClick={closeMcp}>
          <Icon.close size={16} />
        </button>
      </div>

      <p id="mcp-dialog-desc" className="mcp-dialog-desc">
        {t('在 Claude Desktop、Claude Code、Cursor 等支持 OAuth 2.1 的客户端中添加下方 MCP 地址，浏览器会自动完成登录与权限勾选，无需手动复制 Token。')}
      </p>

      <div className="mcp-dialog-tabs" role="tablist" aria-label={t('连接方式')}>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'url'}
          className={`mcp-dialog-tab${tab === 'url' ? ' is-active' : ''}`}
          onClick={() => selectTab('url')}
        >
          {t('MCP 地址')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'claude'}
          className={`mcp-dialog-tab${tab === 'claude' ? ' is-active' : ''}`}
          onClick={() => selectTab('claude')}
        >
          Claude Code
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'json'}
          className={`mcp-dialog-tab${tab === 'json' ? ' is-active' : ''}`}
          onClick={() => selectTab('json')}
        >
          Cursor / Desktop
        </button>
      </div>

      <div className="mcp-dialog-snippet">
        {tab === 'json' ? <pre>{copyValue}</pre> : <code>{copyValue}</code>}
        <button type="button" className="mcp-dialog-copy" onClick={() => void copySnippet()}>
          {copied ? <Icon.checkCircle size={14} /> : <Icon.copy size={14} />}
          <span>{copied ? t('已复制') : t('复制')}</span>
        </button>
      </div>

      <p className="mcp-dialog-note">
        {t('library:read 为免费只读查询；library:search 执行混合语义检索并按现有规则消耗 Credits。不支持删除书籍或下载原书文件。')}
      </p>

      <section className="mcp-dialog-section" aria-labelledby="mcp-grants-title">
        <div className="mcp-dialog-section-head">
          <h3 id="mcp-grants-title">{t('已授权应用')}</h3>
          <button
            type="button"
            className="mcp-dialog-link-btn"
            disabled={loading || loadingMore || !online}
            onClick={() => void refreshGrants()}
          >
            {t('刷新')}
          </button>
        </div>

        {error && <p className="mcp-dialog-error" role="alert">{error}</p>}

        {!online ? (
          <p className="mcp-dialog-empty">{t('当前处于离线状态，联网后可查看或撤销已授权应用。')}</p>
        ) : loading ? (
          <p className="mcp-dialog-empty">{t('正在加载已授权应用…')}</p>
        ) : grants.length === 0 ? (
          <p className="mcp-dialog-empty">
            {t('暂无已授权的外部应用。在客户端连接上方 MCP 地址并完成登录后，授权记录会显示在这里。')}
          </p>
        ) : (
          <ul className="mcp-grant-list">
            {grants.map((grant) => (
              <li key={grant.id} className="mcp-grant-card">
                <div className="mcp-grant-main">
                  <div className="mcp-grant-name">{grant.clientName}</div>
                  <div className="mcp-grant-meta">
                    {grant.clientDomain
                      ? grant.clientDomain
                      : t('动态注册（未验证域名）')}
                    {' · '}
                    {t('授权于 {0}', formatDate(grant.createdAt))}
                    {grant.expiresAt ? ` · ${t('过期于 {0}', formatDate(grant.expiresAt))}` : ''}
                  </div>
                  <div className="mcp-grant-scopes">
                    {grant.scope.map((scope) => (
                      <span key={scope} className="mcp-scope-pill">{scope}</span>
                    ))}
                  </div>
                </div>
                <button
                  type="button"
                  className="mcp-grant-revoke"
                  aria-label={t('撤销授权：{0}', grant.clientName)}
                  disabled={revokingId !== null || !online}
                  onClick={() => void revoke(grant.id)}
                >
                  {revokingId === grant.id ? t('撤销中…') : t('撤销')}
                </button>
              </li>
            ))}
          </ul>
        )}

        {online && !loading && cursor && (
          <button
            type="button"
            className="mcp-dialog-more"
            disabled={loadingMore}
            onClick={() => void loadMore()}
          >
            {loadingMore ? t('正在加载…') : t('加载更多')}
          </button>
        )}
      </section>
    </dialog>,
    document.body,
  )
}
