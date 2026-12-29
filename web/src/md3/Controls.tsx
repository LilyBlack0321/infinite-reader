import { t } from '../i18n'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { useReader } from '../store/useReader'
import { Icon } from '../ui/icons'
import type { BookMeta } from '../book/types'
import { loadPrefs, PREFS_KEY, savePrefs, SYNC_MINUTES, type SyncMinutes } from '../settings'
import { ChapterImportError, importTxt, PhoneAuthError, readNovel, rpc, useLegadoSession, type PhoneAuth } from './client'
import { compare, desktopOffset, isTxt, snippet, sourceMatches, type Novel, type PhoneBook, type Progress, type TitleMode } from './model'
import { accountChanged, flush, initRecord, moved, phoneChanged, resetMatch, resumePending, setLegadoEnabled, setMode, syncBook, syncTarget, unlink, useSync, type Account } from './sync'
import { directory, directoryError, directoryStatus, directorySupported } from '../storage/directory'
import './md3.css'

const scheduleChanged = 'reader-sync-schedule'

// Keep the bridge's original messages for retry and conflict checks.
function syncError(message: string) {
  const prefix = message.match(/^HTTP \d{3} · /)?.[0] ?? ''
  return prefix + t(message.slice(prefix.length))
}

function flushCurrent() {
  const book = useReader.getState().current
  if (book?.parsed.md3) flush(book.meta.id, book.parsed.md3.novel)
}

export function Md3Lifecycle() {
  const session = useLegadoSession()
  const [minutes, setMinutes] = useState(() => loadPrefs().syncMinutes)
  useEffect(() => {
    const alert = (e: Event) => useReader.getState().say(t((e as CustomEvent).detail || '无法保存至数据目录'))
    const refresh = async () => {
      const reader = useReader.getState()
      if (!directorySupported || reader.current || reader.loading || document.hidden) return
      try {
        const status = await directoryStatus()
        if (status.library?.id !== directory?.id && !useReader.getState().current) location.reload()
        else if (directory) await reader.refreshLibrary()
      } catch { useReader.getState().say(t('数据目录暂时无法访问')) }
    }
    if (directoryError) useReader.getState().say(t(directoryError))
    window.addEventListener('reader-directory-error', alert)
    window.addEventListener('focus', refresh)
    return () => {
      window.removeEventListener('reader-directory-error', alert)
      window.removeEventListener('focus', refresh)
    }
  }, [])
  useEffect(() => {
    const refresh = () => setMinutes(loadPrefs().syncMinutes)
    const changed = (event: StorageEvent) => {
      if (event.key === PREFS_KEY || event.key === null) {
        setLegadoEnabled(loadPrefs().legadoEnabled, false)
        refresh()
      }
    }
    window.addEventListener(scheduleChanged, refresh)
    window.addEventListener('storage', changed)
    return () => {
      window.removeEventListener(scheduleChanged, refresh)
      window.removeEventListener('storage', changed)
    }
  }, [])
  useEffect(() => {
    if (!session || !minutes) return
    const timer = window.setInterval(() => {
      if (!document.hidden) flushCurrent()
    }, minutes * 60_000)
    return () => window.clearInterval(timer)
  }, [session, minutes])
  useEffect(() => {
    if (!session) return
    let active = true
    const resume = async () => {
      const account = await rpc<Account | null>('status').catch(() => null)
      if (!active || session.signal.aborted) return
      accountChanged(account)
      await resumePending().catch(() => {})
      if (!active || session.signal.aborted) return
    }
    let leaving = false
    const leave = () => {
      if (leaving) return
      leaving = true
      flushCurrent()
    }
    const visibility = () => {
      if (document.hidden) leave()
      else {
        leaving = false
        void resume()
      }
    }
    void resume()
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('pagehide', leave)
    window.addEventListener('online', resume)
    return () => {
      active = false
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('pagehide', leave)
      window.removeEventListener('online', resume)
    }
  }, [session])
  return null
}

function Phone({ done, reading = false }: { done: (id: string) => void; reading?: boolean }) {
  const library = useReader(s => s.library)
  const phone = useSync(s => s.phone)
  const [address, setAddress] = useState(() => localStorage.getItem('ir:md3:phone') || '')
  const [auth, setAuth] = useState<PhoneAuth>()
  const [token, setToken] = useState('')
  const [books, setBooks] = useState<PhoneBook[]>()
  const [verifyAll, setVerifyAll] = useState(false)
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('')
  const [failedChapter, setFailedChapter] = useState('')
  const [task, setTask] = useState<AbortController>()
  const [progress, setProgress] = useState<{ name: string; count: number; total: number }>()
  const [failed, setFailed] = useState<PhoneBook>()
  useEffect(() => () => task?.abort(), [task])
  const connection = { address: address.trim(), ...(auth && { auth, token: token.trim() }) }
  const match = (book: PhoneBook) => library.find(x => x.md3Url === book.bookUrl) ??
    library.find(x => sourceMatches(x, book.name, book.author ?? ''))
  const reset = () => {
    setBooks(undefined)
    setVerifyAll(false)
    setFailed(undefined)
    setStatus('')
    setQuery('')
  }
  const handleError = (error: unknown) => {
    setFailedChapter(error instanceof ChapterImportError ? error.title : '')
    if (error instanceof PhoneAuthError) {
      reset()
      setAuth(error.auth)
      setToken('')
    }
    setStatus((error as Error).message)
  }
  const connect = async (event: FormEvent) => {
    event.preventDefault()
    const controller = new AbortController()
    setTask(controller)
    reset()
    try {
      const data = await rpc<PhoneBook[]>('shelf', connection, controller.signal)
      setBooks(data.filter(isTxt))
      localStorage.setItem('ir:md3:phone', address.trim())
    } catch (error) { handleError(error) }
    finally { setTask(undefined) }
  }
  const download = async (book: PhoneBook, restart = false) => {
    const controller = new AbortController()
    setTask(controller)
    setStatus('')
    setFailed(undefined)
    setProgress({ name: book.name, count: 0, total: book.totalChapterNum })
    try {
      const local = match(book)
      const verifyId = local && (verifyAll || local.md3Url !== book.bookUrl) ? local.id : undefined
      const id = await importTxt(connection, book, controller.signal,
        (count, total) => setProgress({ name: book.name, count, total }), restart, verifyId)
      await useReader.getState().refreshLibrary()
      done(id)
    } catch (error) {
      if (controller.signal.aborted) {
        setFailedChapter('')
        setStatus('已暂停，重新导入可从断点继续。')
      } else handleError(error)
      if (!(error instanceof PhoneAuthError)) setFailed(book)
    } finally { setTask(undefined); setProgress(undefined) }
  }
  const list = books?.filter(b => (b.name + (b.author ?? '')).toLowerCase().includes(query.toLowerCase().trim()))
  const needsToken = auth && !books
  const submit = <button className="primary" disabled={!!task}>{task && !progress ? t('正在连接…') : t('读取书架')}</button>
  return <>
    <p>{t('手机与电脑连接同一局域网。直连接读时请保持手机 Web 服务开启，仅导入 TXT 时可在导入后关闭。')}</p>
    {phone && <div className="md3-card">
      <div className="md3-line"><strong>{t('局域网优先')}</strong><button onClick={() => phoneChanged()}>{t('断开手机')}</button></div>
      <small>{phone.connection.address} · {t('仅本页面有效，刷新或关闭后断开。')}</small>
    </div>}
    <small>{t('适用于阅读 3.0、MD3、Sigma 和 Max（含兼容的 Beta 版）。')}</small>
    <form className="md3-stack" onSubmit={connect} autoComplete="off">
      <div className="md3-line">
        <input aria-label={t('手机 Web 服务地址')} placeholder={t('例如 192.168.1.6:1122')} value={address} disabled={!!task} required
          onChange={e => { setAddress(e.target.value); setAuth(undefined); setToken(''); reset() }} />
        {!needsToken && submit}
      </div>
      {needsToken && <div className="md3-stack md3-card">
        <label>{t('手机验证方式')}
          <select value={auth} disabled={!!task} onChange={e => { setAuth(e.target.value as PhoneAuth); setStatus('') }}>
            <option value="legado">{t('阅读 3.0 · LegadoTeam')}</option>
            <option value="bearer">{t('阅读 Max · Bearer')}</option>
          </select>
        </label>
        <label>{t('手机访问令牌')}
          <input type="password" autoComplete="off" value={token} required maxLength={1024} disabled={!!task}
            placeholder={t('粘贴手机 Web 服务令牌')} onChange={e => { setToken(e.target.value); setStatus('') }} />
        </label>
        <small>{auth === 'legado' ? t('在手机「其它设置」中复制当前访问令牌。') : t('从手机 Web 服务中复制配对令牌。')}{' '}
          {t('令牌仅保留在本页内存中。HTTP 明文传输，请使用可信网络。')}</small>
        {submit}
      </div>}
    </form>
    {status && <p className="warn" role="alert">{failedChapter && failedChapter + ' · '}{syncError(status)}</p>}
    {/连接失败|连接超时/.test(status) && <small>{t('请在电脑浏览器中打开手机显示的地址。若无法打开，请检查手机 Web 服务是否仍在运行、IP 和端口是否变化，以及 Wi-Fi 是否开启了设备隔离。')}</small>}
    {failed && <div className="md3-line"><button onClick={() => download(failed)}>{t('继续导入')}</button>
      <button onClick={() => download(failed, true)}>{t('清除断点重试')}</button></div>}
    {progress ? <div className="md3-card" role="status">
      <div className="md3-line"><strong>{progress.name}</strong><span>{t('{0} 章', progress.count + ' / ' + progress.total)}</span>
        <button onClick={() => task?.abort()}>{t('暂停')}</button></div>
      <progress max={progress.total || 1} value={progress.count} />
    </div> : list && <>
      {books?.length && !phone ? <div className="md3-card md3-stack">
        <button disabled={!!task} onClick={() => {
          phoneChanged({ connection, books: books.map(b => ({ name: b.name, author: b.author ?? '', bookUrl: b.bookUrl })) })
        }}>{t('本次优先局域网同步')}</button>
        <small>{t('已关联的书优先直连手机。手机离线时可用已关联的 WebDAV。手机自身的云同步仍可能上传进度。仅在可信网络中使用。')}</small>
      </div> : null}
      {!reading && <input type="search" placeholder={t('搜索手机上的本地 TXT')} aria-label={t('搜索手机书架')} value={query} onChange={e => setQuery(e.target.value)} />}
      <small>{books?.length === 0 ? t('已连接，未找到本地 TXT。请先在手机上将 TXT 加入书架。') : t('找到 {0} 本本地 TXT', list.length)}</small>
      {!reading && list.some(b => match(b)?.md3Url === b.bookUrl) && <label className="md3-check">
        <input type="checkbox" checked={verifyAll} onChange={e => {
          setVerifyAll(e.target.checked); setFailed(undefined); setStatus('')
        }} />
        {t('更新前核对全部旧章（切换阅读版本时建议勾选）')}
      </label>}
      {!reading && <div className="md3-list">{list.map(b => {
        const local = match(b)
        const changed = local && local.md3Url !== b.bookUrl
        return <div className="md3-line" key={b.bookUrl}>
          <div><strong>{b.name}</strong><small>{b.author || t('佚名')} · {b.totalChapterNum === 1 ? t('1 章') : t('{0} 章', b.totalChapterNum)}</small>
            {changed && <small>{t('本机有同名书，逐章核对一致后保留批注和进度。')}</small>}</div>
          <button disabled={!!task} onClick={() => download(b)}>{local ? changed || verifyAll ? t('核对并更新') : t('更新章节') : t('导入')}</button>
        </div>
      })}</div>}
    </>}
  </>
}

function Cloud({ done }: { done: () => void }) {
  const account = useSync(s => s.account)
  const [canRemember, setCanRemember] = useState(false)
  useEffect(() => {
    void rpc<{ remember: boolean }>('features').then(f => setCanRemember(f.remember)).catch(() => {})
  }, [])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const connect = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    setBusy(true)
    setError('')
    try {
      accountChanged(await rpc<Account>('connect', Object.fromEntries(form)))
      void resumePending().catch(() => {})
      done()
    } catch (err) { setError((err as Error).message) }
    finally { setBusy(false) }
  }
  const [minutes, setMinutes] = useState(() => loadPrefs().syncMinutes)
  const schedule = <>
    <label>{t('连续阅读时定时同步')}
      <select aria-label={t('连续阅读时定时同步')} value={minutes} onChange={e => {
        const syncMinutes = Number(e.target.value) as SyncMinutes
        savePrefs({ syncMinutes })
        setMinutes(syncMinutes)
        window.dispatchEvent(new Event(scheduleChanged))
      }}>
        {SYNC_MINUTES.map(n => <option key={n} value={n}>{n ? n === 1 ? t('每 1 分钟') : t('每 {0} 分钟', n) : t('关闭定时同步')}</option>)}
      </select>
    </label>
    <small>{t('翻页先保存在本机。仅同步已关联且有变化的进度。返回书架、切到后台或关闭标签页时也会尝试同步。')}</small>
  </>
  return account ? <>
    <div className="md3-card"><strong>{t('已连接 · {0}', account.account)}</strong><small>{new URL(account.url).host}{account.path}</small></div>
    <p>{t('在「接读位置」按书核对进度并启用同步。')}{' '}{account.remembered ? t('应用密码已用当前 Windows 账户加密保存。') : t('仅当前服务会话有效，关闭网页不会断开。')}</p>
    {schedule}
    <button onClick={() => { void rpc('disconnect').then(() => accountChanged(null)).catch(err => setError(err.message)) }}>{account.remembered ? t('断开并忘记密码') : t('断开连接')}</button>
    {error && <p role="alert" className="warn">{syncError(error)}</p>}
  </> : <form onSubmit={connect} className="md3-stack" autoComplete="off">
    <p>{t('使用和手机相同的 WebDAV 目录。默认只在本机服务运行期间保留应用密码。')}</p>
    <label>{t('WebDAV 地址')}<input type="url" name="url" defaultValue="https://dav.jianguoyun.com/dav/" required /></label>
    <label>{t('备份子目录')}<input name="folder" defaultValue="legado" placeholder={t('可留空，无需填写 bookProgress')} /></label>
    <label>{t('账号')}<input name="account" required /></label>
    <label>{t('应用密码')}<input name="password" type="password" autoComplete="off" required /></label>
    {canRemember && <label className="md3-check"><input type="checkbox" name="remember" />{t('在此电脑记住应用密码（Windows 加密）')}</label>}
    {canRemember && <p>{t('仅建议在私人电脑上勾选。同一 Windows 账户下的程序可能使用此密码。云端进度文件含书名、章节和阅读时间。')}</p>}
    {schedule}
    {error && <p className="warn" role="alert">{syncError(error)}</p>}
    <button className="primary" disabled={busy}>{busy ? t('正在验证…') : t('测试并连接')}</button>
  </form>
}

function Place({ point, novel, mode, label, cloudPos }: { point: Progress; novel: Novel; mode: TitleMode; label: string; cloudPos?: number }) {
  return <div className="md3-card">
    <small>{t('{0} · 目录第 {1} 项 · 位置 {2}', label, point.durChapterIndex + 1, cloudPos ?? point.durChapterPos)}</small>
    <strong>{point.durChapterTitle || novel.parts[point.durChapterIndex]?.title || t('未知章节')}</strong>
    <p>{snippet(novel, point, mode) ?? t('本机尚无此章节')}</p>
  </div>
}

function LocalMatch({ id, novel }: { id: string; novel: Novel }) {
  const cloud = useSync(s => !!s.account)
  const meta = useReader(s => s.current?.meta ?? s.library.find(book => book.id === id))
  const { busy, authors, candidate, remote } = useSync(s => s.books[id])
  const [name, setName] = useState(candidate?.name ?? meta?.title ?? novel.name)
  const [author, setAuthor] = useState(candidate?.author ?? meta?.author ?? novel.author)
  const [indent, setIndent] = useState(candidate?.indent ?? 2)
  const [titleMode, setTitleMode] = useState<TitleMode>(candidate?.titleMode ?? 'visible')
  const search = (who?: string) => {
    const byName = who === undefined && !author.trim()
    const link = { name: name.trim(), author: who ?? author.trim(), indent, titleMode }
    if (who !== undefined) setAuthor(who)
    void syncBook(id, novel, 'peek', { link, byName })
  }
  if (candidate && remote) return <div className="md3-line">
    <div>
      <strong>{t('《{0}》 · {1}', candidate.name, candidate.author || t('无作者'))}</strong>
      <small>{candidate.titleMode === 'visible' ? t('显示标题') : t('隐藏标题')} · {t('段首缩进 {0} 字符', candidate.indent)}</small>
    </div>
    <button disabled={busy} onClick={() => { setAuthor(candidate.author); resetMatch(id) }}>{t('修改匹配')}</button>
  </div>
  return <form className="md3-stack md3-match" onSubmit={e => { e.preventDefault(); search() }}
    onChange={() => resetMatch(id)} autoComplete="off">
    <div className="md3-pair">
      <label>{cloud ? t('云端书名') : t('手机书名')}<input name="cloudName" required disabled={busy} value={name} onChange={e => setName(e.target.value)} /></label>
      <label>{cloud ? t('云端作者') : t('手机作者')}<input name="cloudAuthor" placeholder={t('留空按书名查找')} disabled={busy} value={author} onChange={e => setAuthor(e.target.value)} /></label>
    </div>
    <div className="md3-pair">
      <label>{t('手机章节标题')}<select disabled={busy} value={titleMode} onChange={e => setTitleMode(e.target.value as TitleMode)}>
        <option value="visible">{t('显示标题')}</option><option value="hidden">{t('隐藏标题')}</option>
      </select></label>
      <label>{t('手机段首缩进')}<select disabled={busy} value={indent} onChange={e => setIndent(Number(e.target.value))}>
        {[0, 1, 2, 3, 4].map(n => <option key={n} value={n}>{n ? n === 1 ? t('1 字符') : t('{0} 字符', n) : t('无缩进')}</option>)}
      </select></label>
    </div>
    <button className="primary" disabled={!name.trim() || busy}>{busy ? t('正在核对…') : cloud ? t('查找云端进度') : t('查找手机进度')}</button>
    {authors && <div className="md3-stack"><small>{t('找到多本同名书，请选择作者')}</small>
      {authors.map(who => <button type="button" disabled={busy} key={who} onClick={() => search(who)}>{who || t('无作者')}</button>)}
    </div>}
  </form>
}

function Positions({ id, novel, cloud, close }: { id: string; novel: Novel; cloud: () => void; close: () => void }) {
  const account = useSync(s => s.account)
  const phone = useSync(s => s.phone)
  const status = useSync(s => s.books[id])
  const { record, message, error, busy, remote } = status
  const local = !novel.bookUrl
  const link = record.localLink ?? status.candidate
  const source = link ?? novel
  const target = syncTarget(novel, record, { account, phone }, link)
  const linked = !!target.id && record.binding === target.id
  const direct = target.lan && remote?.transport !== 'dav'
  const standalone = record.binding?.startsWith('lan:') || target.id?.startsWith('lan:')
  const [confirm, setConfirm] = useState<string>()
  const go = (point: Progress, remember = false) => {
    const reader = useReader.getState()
    const chapter = point.durChapterIndex
    const start = desktopOffset(novel.parts[chapter], point, record.mode)
    if (remember) moved(id, { ...point, durChapterTime: Date.now() })
    close()
    if (reader.current?.meta.id === id) reader.seekMd3({ chapter, start })
    else void reader.openFromLibrary(id, { md3Target: { chapter, start } })
  }
  const take = async () => {
    await syncBook(id, novel, 'take')
    const next = useSync.getState().books[id]
    if (!next.error && next.message === '已同步') go(next.record.point)
  }
  const same = remote?.value && compare(record.point, remote.value) === 0
  return <>
    <div className="md3-line"><strong>{local ? t('本地 TXT') : novel.name}</strong><small role="status">{busy ? t('正在同步…') : t(message)}</small></div>
    {target.lan && <small>{!target.lan.fallback ? t('仅局域网 · 请保持手机 Web 服务开启。') : direct ? t('局域网优先 · 已关联 WebDAV') : t('手机未连接 · 已切换到 WebDAV')}</small>}
    {!record.binding && phone && account && !local && <small>{t('首次关联先核对 WebDAV，之后优先同步手机书架中匹配的书。')}</small>}
    {local && !record.binding && (account || phone) && <LocalMatch id={id} novel={novel} />}
    {!local && <label>{t('手机章节标题')}
      <select value={record.mode} disabled={busy || !!record.binding}
        onChange={e => setMode(id, e.target.value as TitleMode)}>
        <option value="visible">{t('显示标题，不分段（默认）')}</option>
        <option value="hidden">{t('隐藏普通章标题')}</option>
      </select>
    </label>}
    <Place point={record.point} novel={novel} mode={record.mode} label={t('本机')} />
    {account && (!local || link) && <small>{account.path}{(source.name + '_' + source.author).replace(/[\\/:*?"<>|]/g, '_')}.json</small>}
    {target.id && remote && (remote.value ? <Place point={remote.value} novel={novel} mode={record.mode} label={direct ? t('手机') : t('云端')} cloudPos={remote.cloudPos} /> : <p>{t('云端还没有这本书的进度。')}</p>)}
    {error && <p role="alert" className="warn">{syncError(error)}</p>}
    {!record.binding && <p>{local ? remote ? t('请对照手机核对章节和竖线处的文字。分章、正文或替换规则不同，请勿启用同步。') :
      t('可按书名查找进度，确认后才同步。') : t('请核对竖线位置。手机标题分段或替换时建议仅在本机阅读。')}</p>}
    {record.binding && !linked && <p>{standalone ? t('请读取手机书架并开启局域网同步。若要改用 WebDAV，请先解除关联。') : t('请连接已关联的 WebDAV 账号，或连接手机后启用局域网同步。')}</p>}
    <div className="md3-line actions">
      <button onClick={() => go(record.point)} disabled={busy}>{t('打开本机位置')}</button>
      {!account && !record.binding?.startsWith('lan:') && <button className="primary" onClick={cloud}>{t('连接 WebDAV')}</button>}
      {target.id && (linked || (!local && !record.binding)) && <button disabled={busy} onClick={() => syncBook(id, novel, linked ? 'sync' : 'peek')}>{linked ? t('立即同步') : direct ? t('读取手机进度') : t('读取云端进度')}</button>}
      {!record.binding && target.id && remote && <button className="primary" disabled={busy} onClick={() => syncBook(id, novel, 'bind')}>{t('核对无误，启用同步')}</button>}
      {linked && remote?.value && !same && <button className="primary" disabled={busy} onClick={take}>{direct ? t('从手机继续') : t('从云端继续')}</button>}
      {linked && remote && !same && <button disabled={busy} onClick={() => setConfirm(remote.version)}>{t('上传本机位置')}</button>}
    </div>
    {confirm && confirm === remote?.version && linked && <div className="md3-card">
      <p>{direct ? t('确认用上方本机位置写入手机？手机已有更靠后的进度时，可能不会自动回退。') : t('确认用上方本机位置写入云端？手机已有更靠后的进度时，可能不会自动回退。')}</p>
      <div className="md3-line"><button onClick={() => setConfirm(undefined)}>{t('Cancel')}</button>
        <button className="primary" disabled={busy} onClick={() => { setConfirm(undefined); void syncBook(id, novel, 'push') }}>{t('确认写入')}</button></div>
    </div>}
    {record.history.length > 0 && <details><summary>{t('最近的接读位置')}</summary>{record.history.map((item, i) =>
      <button className="history" key={i} onClick={() => go(item, true)}>{item.durChapterTitle} · {item.durChapterPos}　{t('恢复到本机')}</button>)}</details>}
    {record.binding && <button className="text" disabled={busy} onClick={() => unlink(id)}>{t('解除关联并取消待上传任务')}</button>}
  </>
}

type Tab = 'phone' | 'progress' | 'cloud'
const canSync = (book: BookMeta) => !!book.md3Url || book.format === 'txt'

function Panel({ initial, close }: { initial: Tab; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const current = useReader(s => s.current)
  const library = useReader(s => s.library)
  const account = useSync(s => s.account)
  const [tab, setTab] = useState(initial)
  const phone = useSync(s => s.phone)
  const [id, setId] = useState(current?.meta.id || library.find(canSync)?.id || '')
  const [ready, setReady] = useState<{ id: string; novel: Novel }>()
  const [error, setError] = useState('')
  const [imported, setImported] = useState(false)
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  useEffect(() => {
    if (!id || tab !== 'progress') return
    let active = true
    const prepare = async () => {
      const novel = current?.parsed.md3?.novel ?? await readNovel(id)
      const record = await initRecord(id, novel)
      if (!active) return
      setReady({ id, novel })
      if ((account || phone) && (novel.bookUrl || record.binding)) await syncBook(id, novel, 'peek')
    }
    void prepare().catch(err => { if (active) setError(err.message) })
    return () => { active = false }
  }, [id, tab, account, current, phone])
  return createPortal(<dialog ref={dialog} className="md3-dialog" data-ui aria-label={t('阅读 3.0')} onCancel={close}
    onClick={e => { if (e.target === dialog.current) close() }} onKeyDown={e => e.stopPropagation()}>
    <div className="md3-inner">
      <header><div><small>{t('INFINITE READER　/　LOCAL')}</small><h2>{t('阅读 3.0')}</h2></div>
        <button aria-label={t('Close')} className="close" onClick={close}><Icon.close /></button>
      </header>
      <nav>{([['phone', current ? t('连接手机') : t('导入小说')], ['progress', t('接读位置')], ['cloud', 'WebDAV']] as const).map(([key, label]) =>
        <button key={key} aria-pressed={key === tab} onClick={() => setTab(key)}>{label}</button>)}</nav>
      <section className="md3-stack">
        {tab === 'phone' && <Phone reading={!!current} done={value => { setId(value); setReady(undefined); setImported(true); setTab('progress') }} />}
        {tab === 'cloud' && <Cloud done={() => setTab(id ? 'progress' : 'phone')} />}
        {tab === 'progress' && <>
          {imported && <p role="status">{phone ? t('已保存到本机，局域网同步时请保持手机 Web 服务开启。') : t('已保存到本机，可以关闭手机 Web 服务。')}</p>}
          {!current && id && <select aria-label={t('选择本地小说')} value={id} onChange={e => { setId(e.target.value); setImported(false); setError('') }}>
            {library.filter(canSync).map(b => <option value={b.id} key={b.id}>{b.title}{b.author && ' · ' + b.author}{b.md3Url ? t('（手机导入）') : t('（本地 TXT）')}</option>)}
          </select>}
          {!id ? <p>{t('请先在电脑添加 TXT 或从手机导入。')}</p> : error ? <p className="warn">{syncError(error)}</p> :
            ready?.id === id ? <Positions key={id} id={id} novel={ready.novel} cloud={() => setTab('cloud')} close={close} /> : <p>{t('读取中…')}</p>}
        </>}
      </section>
    </div>
  </dialog>, document.body)
}

export function Md3Controls({ reading = false }: { reading?: boolean }) {
  const [tab, setTab] = useState<Tab>()
  const phone = useSync(s => s.phone)
  const current = useReader(s => s.current)
  const account = useSync(s => s.account)
  const books = useSync(s => s.books)
  const status = current && books[current.meta.id]
  const pending = Object.values(books).filter(x => x.record.dirty).length
  return <div className={reading ? 'md3-tools reading' : 'md3-tools'} data-ui onPointerDown={e => e.stopPropagation()}>
    {reading ? (
      <button onClick={() => setTab('progress')}><i data-on={status?.message === '已同步'} />{t('接读 · {0}', status?.busy ? t('同步中') :
        status?.message === '已同步' && status.record.base?.transport === 'lan' ? t('手机已同步') : t(status?.message ?? '仅本机'))}</button>
    ) : <>
      <button onClick={() => setTab('progress')}><i data-on={!!account || !!phone} />{pending ? t('{0} 本待同步', pending) : phone ? t('局域网优先') : account ? t('WebDAV 已连接') : t('进度同步')}</button>
      <button className="md3-import" onClick={() => setTab('phone')}><Icon.plus size={15} />{t('从阅读 3.0 导入')}</button>
    </>}
    {tab && <Panel initial={tab} close={() => setTab(undefined)} />}
  </div>
}
