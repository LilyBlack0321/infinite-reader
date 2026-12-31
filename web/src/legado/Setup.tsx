import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { t } from '../i18n'
import { connect, failure, savedId, supported, type Status } from './client'

const releases = 'https://github.com/LilyBlack0321/infinite-reader-legado/releases/latest'

function Guide({ next }: { next(): void }) {
  const [edge, setEdge] = useState(() => /Edg\//.test(navigator.userAgent))
  const [copied, setCopied] = useState<boolean>()
  const address = edge ? 'edge://extensions/' : 'chrome://extensions/'
  const path = useRef<HTMLElement>(null)
  async function copy() {
    try {
      await navigator.clipboard.writeText(address)
      setCopied(true)
    } catch {
      if (path.current) window.getSelection()?.selectAllChildren(path.current)
      setCopied(false)
    }
  }
  return <div className="txt-stack">
    <ol className="legado-steps">
      <li><strong>{t('legado.download')}</strong>
        <p>{t('legado.zip')}</p>
        <a href={releases} target="_blank" rel="noopener noreferrer">{t('legado.releases')} ↗</a>
      </li>
      <li><strong>{t('legado.load')}</strong>
        <div className="legado-row">
          <select aria-label={t('legado.browser')} value={edge ? 'edge' : 'chrome'}
            onChange={e => { setEdge(e.target.value === 'edge'); setCopied(undefined) }}>
            <option value="edge">{'Edge'}</option><option value="chrome">{'Chrome'}</option>
          </select>
          <code ref={path}>{address}</code>
          <button type="button" onClick={copy}>{copied === undefined ? t('legado.copy') : copied ? t('已复制') : t('legado.manual')}</button>
        </div>
        <p>{t('legado.loadHelp')}</p>
      </li>
      <li><strong>{t('legado.setup')}</strong>
        <p>{t('legado.setupHelp')}</p>
      </li>
    </ol>
    <button className="primary" onClick={next}>{t('legado.pair')} →</button>
  </div>
}

export function Setup({ status, onChange, busy }: {
  status?: Status; onChange(value?: Status): void; busy: boolean
}) {
  const [id, setId] = useState(savedId)
  const [guide, setGuide] = useState(!id)
  const [candidate, setCandidate] = useState(id)
  const checking = !!candidate
  const [error, setError] = useState('')
  const allowed = supported(location)
  const paired = useEffectEvent(onChange)
  useEffect(() => {
    if (!candidate || !allowed) return
    const controller = new AbortController()
    const { signal } = controller
    void connect(candidate, signal).then(result => {
      if (!signal.aborted) paired(result)
    }).catch(e => {
      if (!signal.aborted) setError(failure(e))
    }).finally(() => { if (!signal.aborted) setCandidate('') })
    return () => controller.abort()
  }, [allowed, candidate])
  if (!allowed) return <p className="warn">{t('legado.origin')}</p>
  if (guide) return <Guide next={() => setGuide(false)} />
  if (status) return <div className="legado-connected">
    <div>
      <strong>{t('legado.connected')}{status.extensionVersion && ' · v' + status.extensionVersion}</strong>
      <p>{[status.phone && t('legado.configured'), status.dav && 'WebDAV', status.writable ? t('legado.writable') : t('legado.readOnly')].filter(Boolean).join(' · ')}</p>
    </div>
    <button disabled={busy} onClick={() => { setId(savedId()); onChange() }}>{t('legado.reconnect')}</button>
  </div>
  return <form className="txt-stack" onSubmit={e => { e.preventDefault(); if (!checking) { setError(''); setCandidate(id) } }}>
    <p>{t('legado.pairHelp', location.origin)}</p>
    <div className="legado-row">
      <label>{t('legado.id')}<input autoComplete="off" spellCheck={false} disabled={checking}
        value={id} onChange={e => { setError(''); setId(e.target.value.trim()) }} /></label>
      <button className="primary" type="submit" disabled={checking || !id}>{checking ? t('处理中…') : t('legado.check')}</button>
    </div>
    {error && <p className="warn" role="alert">{error}</p>}
    <p>{t('legado.reload')}</p>
    <button type="button" disabled={checking} onClick={() => setGuide(true)}>{t('legado.guide')}</button>
  </form>
}
