import { t, useLocale } from './i18n'
import { Component, lazy, Suspense, useEffect, useState, type ReactNode } from 'react'
import '@fontsource-variable/eb-garamond'
import '@fontsource-variable/inter'
import { SHELF_BACKGROUNDS } from './ui/shelfBackgrounds'
import { bookIdFromPath } from './route/bookPath'
import { installBookHistory } from './route/bookHistory'
import { Loading, Toast, DropZone, TurnHint, TiltHint } from './ui/Overlays'
import { Shelf, ShelfUp } from './ui/Shelf'
import { AccountChip, LoginCard } from './ui/Login'
import { CostDebugWindow } from './ui/CostDebugWindow'
import { BillingDialog } from './ui/BillingDialog'
import { ReadingStatsDialog } from './ui/ReadingStatsDialog'
import { McpDialog } from './ui/McpDialog'
import { PdfPasswordDialog } from './ui/PdfPasswordDialog'
import { PdfOcrDialog } from './ui/PdfOcrDialog'
import { useReader } from './store/useReader'

const Legado = import.meta.env.VITE_BACKEND === 'local' && window.top === window
  ? lazy(() => import('./legado/Runtime')) : null
const extensionKey = 'ir.legado.enabled'
const TxtImport = lazy(() => import('./ui/TxtImport'))
const FontManager = lazy(() => import('./ui/FontManager'))
const ReaderWorkspace = lazy(() => import('./ui/ReaderWorkspace'))

class ReaderBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch() {
    useReader.setState({ loading: null, error: t("Could not open the book") })
  }
  render() {
    return this.state.failed ? <div className="loading" role="alert" data-ui>
      <p>{t("Could not open the book")}</p>
      <button className="btn" onClick={() => location.reload()}>{t("Try again")}</button>
    </div> : this.props.children
  }
}

let booted = false

export default function App() {
  const locale = useLocale()
  useEffect(() => {
    // Repaginate UI placeholders and regenerate canvas textures without changing content.
    void useReader.getState().reflowNotes()
  }, [locale])
  const [enabled, setEnabled] = useState(() => {
    try { return !!Legado && localStorage.getItem(extensionKey) === '1' } catch { return false }
  })
  const [settings, setSettings] = useState(false)
  useEffect(() => {
    if (!Legado) return
    const changed = (e: StorageEvent) => {
      if (e.key === extensionKey || e.key === null) {
        setEnabled(e.newValue === '1')
        setSettings(false)
      }
    }
    window.addEventListener('storage', changed)
    return () => window.removeEventListener('storage', changed)
  }, [])
  const extension = Legado ? {
    enabled, configure: () => setSettings(true),
    toggle: () => {
      try { localStorage.setItem(extensionKey, enabled ? '0' : '1') } catch { /* Session only */ }
      setEnabled(!enabled)
      setSettings(!enabled)
    },
  } : undefined
  const desk = useReader((s) => s.desk)
  const session = useReader((s) => s.session)
  const showLogin = useReader((s) => s.showLogin)
  const txtFile = useReader(s => s.txtFile)
  const fontManagerOpen = useReader(s => s.fontManagerOpen)
  const current = useReader((s) => s.current)
  const immersive = useReader(s => !!s.current && s.immersive)
  const phone = useReader((s) => s.scene?.phone ?? false)
  useEffect(() => { document.title = current ? `${current.meta.title} · Infinite Reader` : 'Infinite Reader' }, [current])
  const [costs, setCosts] = useState({ location: '', open: false })
  const costLocation = `${session.status === 'user' ? session.user.id : session.status}:${current?.meta.id ?? 'shelf'}`
  // Close on page/account changes without remounting the observation state.
  if (costs.location !== costLocation) setCosts({ location: costLocation, open: false })
  const costsOpen = costs.location === costLocation && costs.open
  const setCostsOpen = (open: boolean) => setCosts({ location: costLocation, open })
  const loading = useReader((s) => s.loading)
  const error = useReader((s) => s.error)
  const checkingShelf = session.status === 'checking' && !bookIdFromPath(location.pathname)
  const shelfVisible = (checkingShelf || session.status === 'user' || session.status === 'local') && !showLogin && !current && !loading
  // Keep the mounted scene when returning to the shelf; create it only on the first book open.
  const [readerStarted, setReaderStarted] = useState(false)
  const needsReader = !!current || !!loading
  if (needsReader && !readerStarted) setReaderStarted(true)
  useEffect(() => {
    if (booted) return
    booted = true
    ;(window as unknown as { __store: typeof useReader }).__store = useReader
    installBookHistory()
    void useReader.getState().initSession()
  }, [])
  return (
    <div className="app" data-phone-reading={phone && !!current || undefined} data-immersive={immersive || undefined} style={{ background: `center / cover url("${SHELF_BACKGROUNDS[desk]}")` }}>
      {readerStarted && <ReaderBoundary><Suspense fallback={null}><ReaderWorkspace /></Suspense></ReaderBoundary>}
      {txtFile && <Suspense fallback={null}><TxtImport file={txtFile} /></Suspense>}
      {Legado && enabled && session.status === 'local' && <Suspense fallback={null}>
        <Legado settings={settings} close={() => setSettings(false)} />
      </Suspense>}
      {fontManagerOpen && <Suspense fallback={null}><FontManager /></Suspense>}
      {!phone && !immersive && <ShelfUp />}
      {shelfVisible && <Shelf extension={session.status === 'local' ? extension : undefined} onOpenCosts={() => setCostsOpen(true)} />}
      {!immersive && !shelfVisible && !(phone && current) && <AccountChip onOpenCosts={() => setCostsOpen(true)} />}
      <LoginCard />
      {!phone && !immersive && <TurnHint />}
      {!phone && !immersive && <TiltHint />}
      {!error && <Loading />}
      <Toast />
      <CostDebugWindow reading={!!current} open={costsOpen && !immersive} onClose={() => setCostsOpen(false)} />
      <BillingDialog />
      <ReadingStatsDialog />
      <McpDialog />
      <PdfPasswordDialog />
      <PdfOcrDialog />
      <DropZone />
    </div>
  )
}
