import type { PdfPresentation, ReadingMode } from '../../../shared/pdfProfile.ts'
import { isPdfBytes } from '../../../shared/pdfProfile.ts'
import { mergeReadingProgress } from '../../../shared/progress.ts'
import { flushAnnotation } from '../storage'
import { fetchBookCanonicalDoc, fetchBookDocAsset, uploadPdfCover } from '../storage/apiAdapter'
import { projectAnnotationsForReflow } from '../book/pdf/annotationBridge'
import type { PdfBookSession } from '../book/pdf/session'
import { desktopPositionKey, desktopViewKey, phonePositionKey, readDesktopView, restoreReadingPosition, textLayoutKey } from '../book/readingPosition'
import { mergeReadTimes, orderLibrary, touchLibrary } from '../book/libraryOrder'
import { t } from '../i18n/runtime.ts'
import { DEFAULT_NOTE_FONT, noteFontIdOf, type NoteFontId } from '../book/noteFontCatalog'
import { DEFAULT_QUOTE_FONT, DEFAULT_READER_FONT, isLocalFont, readerFontIdOf, quoteFontIdOf, type ReaderFontId, type QuoteFontId } from '../book/fontCatalog'
import type { LocalFace } from '../book/localFontInfo'
import { create } from 'zustand'
import { ApiError, onBillingError } from '../api/http'
import { assetUrl, isDshSameOriginEmbedded, requestDshHostLogin, requestDshHostLogout, stripAppBase, withAppBase } from '../embed'
import { authApi, type User } from '../api/auth'
import { billingApi, formatBillingNotice } from '../api/billing'
import type { BillingStatus } from '../../../shared/billing'
import { localMonthKey, type ReadingStatsSummary } from '../../../shared/readingStats'
import { readingStatsApi } from '../readingStats/api'
import { overlayPendingOnMonth, readLocalReadingSummary, readPendingReadingEvents } from '../readingStats/localStore'
import { drainPendingReadingEvents, flushReadingStats, setReadingStatsListener } from '../readingStats/runtime'
import {
    DEFAULT_NOTE_TEXT_COLOR,
    JUDOU_DEFAULT_SYMBOL,
    MARK_COLORS,
    resolveJudou,
    noteLayoutSignature,
    noteTextColorOf,
    uid,
    type Annotation,
    type Locator,
    type MarkColor,
    type MarkKind,
    type NoteTextColor
} from '../book/annotations'
import { sanitizeNoteTags } from '../book/noteTags'
import {
  BOOKMARK_STATE_KEY,
  bookmarkEquals,
  createBookmark,
  extractBookmarkFromState,
  suggestedBookmarkDeskSpot,
  type Bookmark,
} from '../book/bookmark'
import type { BookMeta, DesktopView, ParsedBook } from '../book/types'
import type { Paginated } from '../book/layout'
import type { ReaderScene } from '../engine/scene'
import { deskIdOf, endpaperIdOf, loadPrefs, savePrefs, screenAwakeMinutesOf, TILT_MAX, TILT_MIN, type DeskId, type EndpaperId, type ScreenAwakeMinutes } from '../settings'
import { BOOK_UNAVAILABLE, bookIdFromPath } from '../route/bookPath'
import { resolveHashLocator } from '../ui/citationTarget'
import { runHistoryNav } from '../route/historyLock'
import {
  clearCloudOfflineCache,
  downloadCloudBookOffline,
  flushStorage,
  getAnnotationSaveState,
  getPendingCloudSyncCount,
  getStorageMode,
  isLocalBookId,
  listCloudOfflineBooks,
  localBookStorage,
  onSyncError,
  removeCloudOfflineBook,
  replayCloudStorage,
  setCloudUserId,
  setStorageMode,
  storage,
  subscribeCloudOfflineCache,
  subscribePendingCloudSync,
} from '../storage'
import type { OfflineBookInfo } from '../storage/offlineCache'
import { clearOfflineUser, isBrowserOnline, loadOfflineUser, saveOfflineUser } from '../storage/offlineSession'
import { cloudBookSize, desktopPageHeight, estimateBookPages, readCachedPageCount, rememberBookPageCount } from '../shelf/bookMetrics'
import { warmServiceWorkerUrls } from '../pwa/register'
import { MIME, NOVEL_EDGE_FAN, parseNovel, type Novel, type WindowJoin } from '../book/novel'
import { identifyNovel } from '../book/novelIndex'
import { extendNovel, planReadAhead } from '../book/readAhead'

type TxtTarget = { chapter: number; start: number; join?: WindowJoin; edgeDirection?: 1 | -1; localPage?: number }

export type Session =
  | { status: 'checking' }
  | { status: 'anon' }
  | { status: 'user'; user: User }
  | { status: 'local' }

const viewScope = (session: Session) => session.status === 'user' ? session.user.id : 'local'

function bookViewMemory(meta: BookMeta, session: Session) {
  const scope = viewScope(session)
  return {
    read: () => readDesktopView(scope, meta.id),
    save(view: DesktopView) {
      try { localStorage.setItem(desktopViewKey(scope, meta.id), JSON.stringify(view)) }
      catch { /* Storage may be disabled or full. */ }
    },
  }
}

export interface CurrentBook {
  meta: BookMeta
  parsed: ParsedBook
  pdfSession?: PdfBookSession
  readingMode?: ReadingMode
  pdfPresentation?: PdfPresentation
}

export interface PdfPasswordPrompt {
  blob: Blob
  name?: string
  knownId?: string
  opts?: { sample?: boolean }
  incorrect: boolean
}

type Panel = 'none' | 'library' | 'toc'

/** hold: a deep link is still resolving. keep: a lookup failed and the id should stay for a retry. */
export type UrlLock = 'none' | 'hold' | 'keep'

interface Popover {
  kind: 'selection' | 'mark'
  rect: { left: number; top: number; width: number; height: number }
  locator?: Locator
  text?: string
  id?: string
}

export type OfflineDownloadStage = 'file' | 'annotations' | 'fonts'

interface ReaderState {
  scene: ReaderScene | null
  library: BookMeta[]
  current: CurrentBook | null
  loading: { progress: number; label: string; delayed?: boolean } | null
  error: string | null
  annotations: Annotation[]
  bookmark: Bookmark | null
  panel: Panel
  popover: Popover | null
  editingNote: { id: string; rect: { left: number; top: number; width: number; height: number } } | null
  ask: { kind: 'book' } | { kind: 'passage'; locator: Locator; text: string; rect: Popover['rect'] } | null
  notebookOpen: boolean
  notebookTargetId: string | null
  notebookCount: number
  open: boolean
  turned: number
  leafCount: number
  phoneControls: boolean
  immersive: boolean
  setImmersive(active: boolean): void
  zoom: number
  tilt: number
  desk: DeskId
  readerFont: ReaderFontId
  temporaryFont?: LocalFace
  temporaryQuoteFont?: LocalFace
  fontManagerOpen?: 'reader' | 'quote'
  quoteFont: QuoteFontId
  endpaper: EndpaperId
  screenAwakeMinutes: ScreenAwakeMinutes
  showSpineDouban: boolean
  turnHintSeen: boolean
  tiltHintSeen: boolean
  lastColor: MarkColor
  lastKind: MarkKind
  toast: string | null
  session: Session
  online: boolean
  offlineBooks: Record<string, OfflineBookInfo>
  offlineDownloads: Record<string, OfflineDownloadStage>
  bulkOfflineDownloading: boolean
  pendingSyncCount: number
  billing: BillingStatus | null
  billingOpen: boolean
  billingTab: 'plans' | 'topup' | 'history'
  billingNotice: string | null
  readingStatsOpen: boolean
  readingStatsSummary: ReadingStatsSummary | null
  mcpOpen: boolean
  providers: { email: boolean; google: boolean }
  showLogin: boolean
  authError: string | null
  /** While a /book/<id> link is resolving, or after a transient miss, don't strip it from the address. */
  urlLock: UrlLock
  pdfPasswordPrompt: PdfPasswordPrompt | null
  txtFile: File | null
  pdfJumpHistory: number[]
  pdfOcrOpen: boolean

  initSession(): Promise<void>
  refreshOfflineBooks(): Promise<void>
  downloadBookOffline(id: string, opts?: { silent?: boolean }): Promise<boolean>
  removeBookOffline(id: string): Promise<void>
  downloadAllOffline(): Promise<void>
  cancelOfflineDownloads(): void
  /** Open the book named in the address, or the ?sample= book, once the session can read it. */
  resolveRoute(): Promise<void>
  /** Open a stored book by the id already in the address. Unknown ids stay on the shelf. */
  openFromRoute(id: string): Promise<void>
  /** Drop the loaded book and show the shelf. Cover-close does not call this. */
  returnToShelf(): void
  loggedIn(user: User): Promise<void>
  logout(): Promise<void>
  goOffline(): void
  setShowLogin(v: boolean): Promise<void>
  refreshBilling(): Promise<BillingStatus | null>
  openBilling(opts?: { tab?: 'plans' | 'topup' | 'history'; notice?: string | null }): void
  closeBilling(): void
  refreshReadingStatsSummary(): Promise<void>
  openReadingStats(): void
  closeReadingStats(): void
  openMcp(): void
  closeMcp(): void
  setScene(s: ReaderScene | null): void
  saveReadingProgress(): Promise<void>
  markBookFinished(id: string): Promise<void>
  resetBookProgress(id: string): Promise<void>
  placeBookmarkHere(): void
  removeBookmark(): void
  jumpToBookmark(): void
  toggleBookmarkDesk(): void
  toggleBookmarkQuick(): void
  updateBookmarkFromScene(bookmark: Bookmark | null): void
  setTilt(rad: number, animate?: boolean): void
  setReaderFont(id: ReaderFontId, temporary?: LocalFace): Promise<void>
  setQuoteFont(id: QuoteFontId, temporary?: LocalFace): Promise<void>
  setReadingFonts(reader: ReaderFontId, quote: QuoteFontId, temporary?: LocalFace, temporaryQuote?: LocalFace): Promise<void>
  setDesk(id: DeskId): void
  setEndpaper(id: EndpaperId): void
  setScreenAwakeMinutes(minutes: ScreenAwakeMinutes): void
  setShowSpineDouban(show: boolean): void
  /** the scene moved the tilt itself (drag, glide, T): mirror it into the store, persist once settled */
  syncTilt(rad: number, persist: boolean): void
  dismissTurnHint(): void
  dismissTiltHint(): void
  refreshLibrary(): Promise<'ok' | 'anon' | 'error'>
  patchBookDouban(bookId: string, douban: BookMeta['douban']): void
  openBlob(blob: Blob, name?: string, knownId?: string, opts?: { sample?: boolean; password?: string; novel?: Novel }): Promise<void>
  seekTxt(target: TxtTarget): void
  readAheadTxt(dir: 1 | -1): void
  submitPdfPassword(password: string): Promise<void>
  cancelPdfPassword(): void
  setPdfReadingMode(mode: ReadingMode): Promise<void>
  updatePdfPresentation(patch: Partial<PdfPresentation>): Promise<void>
  jumpToPdfPage(pdfPage: number, recordBack?: boolean): void
  jumpToPdfLabel(query: string): boolean
  jumpBackPdf(): void
  openPdfOcr(): void
  closePdfOcr(): void
  applyCompletedPdfOcr(bookId: string, opts?: { closeDialog?: boolean; quiet?: boolean }): Promise<void>
  openSample(name?: string): Promise<void>
  openFromLibrary(id: string, opts?: { quiet?: boolean; imported?: { blob: Blob; novel: Novel } }): Promise<void>
  removeBook(id: string): Promise<void>
  setPanel(p: Panel): void
  setPopover(p: Popover | null): void
  mark(kind: MarkKind, color: MarkColor, withNote?: boolean): Promise<void>

  toggleJudou(locator: Locator): Promise<void>
  restyle(id: string, patch: Partial<Pick<Annotation, 'kind' | 'color'>>): Promise<void>
  removeMark(id: string): Promise<void>
  updateNoteText(id: string, text: string): Promise<void>
  updateNoteTextColor(id: string, color: NoteTextColor): Promise<void>
  updateNoteFont(id: string, font: NoteFontId): Promise<void>
  updateNoteTags(id: string, tags: string[]): Promise<void>
  reflowNotes(focusNoteId?: string): Promise<void>
  editNote(id: string, anchor?: Popover['rect']): Promise<void>
  finishNoteEditing(keepNoteInView?: boolean): void
  moveNote(id: string, x: number, y: number, rot: number): void
  addNoteToMark(id: string): Promise<void>
  removeNote(id: string): Promise<void>
  startAsk(): void
  openAsk(): void
  closeAsk(): void
  openNotebook(id?: string): void
  closeNotebook(): void
  say(msg: string): void
  goToToc(chapter: number, block?: number): void
  revealAnnotation(annotation: Annotation): void
}

let toastTimer = 0
let libraryTimer = 0
let doubanPollCount = 0
let billingTimers: number[] = []
let localJudouWrite = Promise.resolve()
let suppressProgressDepth = 0

/** Hold reading-progress saves suppressed until the returned release function is called (idempotent). */
export function beginProgressSuppression(): () => void {
  suppressProgressDepth++
  let released = false
  return () => {
    if (released) return
    released = true
    suppressProgressDepth = Math.max(0, suppressProgressDepth - 1)
  }
}

/** Run a temporary jump (such as Peek source) without overwriting saved reading position or progress. */
export function withSuppressedProgress<T>(fn: () => T): T {
  const release = beginProgressSuppression()
  try {
    return fn()
  } finally {
    release()
  }
}
const offlineDownloadControllers = new Map<string, AbortController>()
let bulkOfflineController: AbortController | null = null
let reconnecting = false

function isQuotaError(err: unknown): boolean {
  return err instanceof DOMException && (err.name === 'QuotaExceededError' || err.name === 'NS_ERROR_DOM_QUOTA_REACHED')
}

function requestPersistentStorage() {
  if (typeof navigator === 'undefined' || !navigator.storage?.persist) return
  void navigator.storage.persist().catch(() => undefined)
}

function clearBillingTimers() {
  for (const id of billingTimers) window.clearTimeout(id)
  billingTimers = []
}
let noteLayoutVersion = 0
let fontSelectionVersion = 0
let pendingLocalFonts = 0
const readingAhead = new WeakMap<Paginated, { dir: 1 | -1 }>()
const seekingNovel = new WeakMap<ReaderScene, object>()

function idleChapter() {
  return new Promise<void>(resolve => {
    // A sustained animation can leave no idle frames. Make progress even
    // then, before the turn reaches the edge of the window.
    if (typeof requestIdleCallback === 'function') requestIdleCallback(() => resolve(), { timeout: 40 })
    else setTimeout(resolve, 24)
  })
}
const noteFontSelections = new Map<string, symbol>()
/** Read times recorded in this page session, merged over a refresh that may not see them yet. */
const sessionReadAt = new Map<string, number>()
let lastSessionReadAt = 0

function nextReadAt() {
  lastSessionReadAt = Math.max(Date.now(), lastSessionReadAt + 1)
  return lastSessionReadAt
}

function clearSessionReads() {
  sessionReadAt.clear()
  lastSessionReadAt = 0
}

function recordRead(books: BookMeta[], id: string, at: number) {
  sessionReadAt.set(id, Math.max(sessionReadAt.get(id) ?? 0, at))
  return touchLibrary(books, id, at)
}

function bookAndNoteText(parsed: ParsedBook, annotations: Annotation[]) {
  const chapters = parsed.textWindow ? parsed.chapters.slice(parsed.textWindow.first, parsed.textWindow.last + 1) : parsed.chapters
  return '笔记·续写下你的想法Note continued Write your thoughts' + parsed.meta.title + parsed.meta.author + chapters.map((ch) => ch.blocks.map((b) => b.text).join('')).join('') +
    annotations.map((a) => a.note ? a.note.text + (a.note.tags ?? []).join('') : '').join('')
}

/** Attach PDF reading-mode & physical-page provenance to new locators without changing EPUB locators. */
function enrichLocatorForBook(current: CurrentBook, locator: Locator): Locator {
  if (current.meta.format !== 'pdf') return locator
  const mode: ReadingMode = current.readingMode === 'original' ? 'original' : 'reflow'
  let pdfPage = locator.pdfPage
  if (!pdfPage) {
    if (mode === 'original') {
      pdfPage = current.pdfSession?.logicalPages[locator.chapter]?.pdfPage
        ?? current.parsed.chapters[locator.chapter]?.blocks[0]?.sourcePage
    } else {
      const ch = current.parsed.chapters[locator.chapter]
      if (ch) {
        const overlapping = ch.blocks.find(
          (b) => b.sourcePage !== undefined && b.start < locator.end && b.start + b.text.length > locator.start,
        )
        const nearest = overlapping
          ?? ch.blocks.find((b) => b.sourcePage !== undefined && b.start >= locator.start)
          ?? [...ch.blocks].reverse().find((b) => b.sourcePage !== undefined)
        pdfPage = nearest?.sourcePage
      }
    }
  }
  return { ...locator, mode, ...(pdfPage ? { pdfPage } : {}) }
}

/** Project canonical annotations for the active view (PDF Reflow bridges Original annotations by pdfPage + quote). */
function viewAnnotationsForBook(current: CurrentBook | null, annotations: readonly Annotation[]): Annotation[] {
  if (current?.meta.format === 'pdf' && current.readingMode === 'reflow') {
    return projectAnnotationsForReflow(annotations, current.parsed)
  }
  return [...annotations]
}

function pendingBookLoading() {
  return bookIdFromPath(location.pathname) ? { progress: 0, label: t("Opening") } : null
}

function releaseUrlLock() {
  if (useReader.getState().urlLock === 'hold') useReader.setState({ urlLock: 'none' })
}

function showUnavailable() {
  runHistoryNav(() => {
    const st = useReader.getState()
    st.scene?.clearBook()
    useReader.setState({
      current: null,
      annotations: [],
      open: false,
      loading: null,
      panel: 'none',
      popover: null,
      ask: null,
      editingNote: null,
      error: BOOK_UNAVAILABLE,
      urlLock: 'none',
    })
    if (bookIdFromPath(location.pathname)) history.replaceState({ bookId: null, open: false }, '', withAppBase('/shelf'))
    st.say(BOOK_UNAVAILABLE)
  })
}

function waitForScene() {
  if (useReader.getState().scene) return Promise.resolve()
  return new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => finish(new Error(t("Could not open the book"))), 30_000)
    const finish = (error?: Error) => {
      window.clearTimeout(timer)
      unsub()
      if (error) reject(error)
      else resolve()
    }
    const unsub = useReader.subscribe((s) => {
      if (s.scene) finish()
      else if (s.error) finish(new Error(s.error))
    })
    const state = useReader.getState()
    if (state.scene) finish()
    else if (state.error) finish(new Error(state.error))
  })
}

/** Local files stay in IndexedDB. Uploads still require a signed-in API session. */
export function canImportBook() {
  if (import.meta.env.VITE_BACKEND === 'local') return getStorageMode() === 'local' && useReader.getState().session.status === 'local'
  return useReader.getState().session.status === 'user' && getStorageMode() === 'api'
}

export const bookFileAccept = '.epub,.pdf,application/epub+zip,application/pdf' +
  (import.meta.env.VITE_BACKEND === 'local' ? ',.txt,text/plain' : '')

export function openBookFile(file: File) {
  if (import.meta.env.VITE_BACKEND === 'local' && /\.txt$/i.test(file.name)) {
    useReader.setState({ txtFile: file })
  } else {
    void useReader.getState().openBlob(file, file.name)
  }
}

onSyncError((err) => {
  const offline = err instanceof ApiError && err.status === 0
  if (offline && !isBrowserOnline()) {
    useReader.setState({ online: false })
    return
  }
  const unavailable = err instanceof ApiError && err.status >= 500
  useReader.getState().say(offline ? t("Offline - changes will not sync") : unavailable ? t("Cloud sync is temporarily unavailable. Changes have not reached the server.") : t("Could not sync a change"))
})

onBillingError((err) => {
  const st = useReader.getState()
  if (st.session.status !== 'user') return
  const tab = err.code === 'insufficient_credits' && st.billing?.plan === 'pro' ? 'topup' : 'plans'
  st.openBilling({ tab, notice: formatBillingNotice(err) })
  void st.refreshBilling()
})

export const useReader = create<ReaderState>((set, get) => ({
  txtFile: null,
  scene: null,
  library: [],
  current: null,
  loading: null,
  error: null,
  annotations: [],
  bookmark: null,
  panel: 'none',
  popover: null,
  editingNote: null,
  ask: null,
  notebookOpen: false,
  notebookTargetId: null,
  notebookCount: 0,
  open: false,
  turned: 0,
  leafCount: 0,
  phoneControls: false,
  immersive: false,
  setImmersive(active) {
    const { current, scene, immersive, loading, showLogin } = get()
    if (active === immersive || !current || (active && (loading || showLogin))) return
    if (active) {
      get().finishNoteEditing(false)
      get().closeAsk()
      get().closeNotebook()
      scene?.clearSelection()
      set({ immersive: true, phoneControls: false, panel: 'none', popover: null })
    } else {
      set({ immersive: false, phoneControls: !!scene?.phone })
    }
  },
  zoom: 1,
  tilt: loadPrefs().tilt,
  desk: loadPrefs().desk,
  readerFont: loadPrefs().readerFont,
  quoteFont: loadPrefs().quoteFont,
  endpaper: loadPrefs().endpaper,
  screenAwakeMinutes: loadPrefs().screenAwakeMinutes,
  showSpineDouban: loadPrefs().showSpineDouban,
  turnHintSeen: loadPrefs().turnHintSeen,
  tiltHintSeen: loadPrefs().tiltHintSeen,
  lastColor: 'yellow',
  lastKind: 'highlight',
  toast: null,
  session: { status: 'checking' },
  online: isBrowserOnline(),
  offlineBooks: {},
  offlineDownloads: {},
  bulkOfflineDownloading: false,
  pendingSyncCount: 0,
  billing: null,
  billingOpen: false,
  billingTab: 'plans',
  billingNotice: null,
  readingStatsOpen: false,
  readingStatsSummary: null,
  mcpOpen: false,
  providers: { email: true, google: false },
  showLogin: false,
  authError: null,
  urlLock: 'hold',
  pdfPasswordPrompt: null,
  pdfJumpHistory: [],
  pdfOcrOpen: false,

  async initSession() {
    clearBillingTimers()
    set({ urlLock: 'hold' })
    const params = new URLSearchParams(location.search)
    const authError = params.get('auth_error')
    const billingReturn = params.get('billing')
    const billingSessionId = params.get('session_id')
    if (authError) {
      set({ authError, showLogin: true })
      history.replaceState(null, '', stripAppBase(location.pathname) === '/' ? withAppBase('/shelf') : location.pathname)
    } else if (billingReturn === 'success' || billingReturn === 'canceled') {
      params.delete('billing')
      params.delete('session_id')
      const qs = params.toString()
      history.replaceState(null, '', `${location.pathname}${qs ? '?' + qs : ''}`)
    }
    try {
      if (import.meta.env.VITE_BACKEND === 'local') {
        setCloudUserId(null)
        setStorageMode('local')
        set({ session: { status: 'local' }, offlineBooks: {}, offlineDownloads: {}, bulkOfflineDownloading: false, pendingSyncCount: 0, loading: pendingBookLoading() })
        await get().refreshLibrary()
        await get().resolveRoute()
        return
      }
      const enterOfflineUser = async (user: User) => {
        setStorageMode('api')
        setCloudUserId(user.id)
        clearSessionReads()
        set({
          urlLock: 'hold',
          online: isBrowserOnline(),
          session: { status: 'user', user },
          showLogin: false,
          authError: null,
          current: null,
          annotations: [],
          open: false,
          library: [],
          loading: pendingBookLoading(),
        })
        await get().refreshOfflineBooks()
        await get().refreshLibrary()
        await get().resolveRoute()
      }
      const cachedUser = loadOfflineUser()
      if (!isBrowserOnline() && !isDshSameOriginEmbedded() && cachedUser) {
        await enterOfflineUser(cachedUser)
        return
      }
      try {
        const user = await authApi.me(AbortSignal.timeout(8000))
        set({ online: true })
        await get().loggedIn(user)
        if (billingReturn === 'success') {
          const startCredits = get().billing?.credits.total ?? 0
          get().say(t("Payment received! Your Credits are being updated."))
          const validSession = billingSessionId && /^cs_[A-Za-z0-9_]{8,128}$/.test(billingSessionId) ? billingSessionId : null
          const scheduleFallbackPolls = () => {
            // Poll across several intervals so both fast card webhooks and delayed Alipay/WeChat callbacks land cleanly.
            let confirmed = false
            billingTimers = [1500, 4000, 8500].map((delay) =>
              window.setTimeout(() => {
                if (get().session.status !== 'user' || confirmed) return
                void (async () => {
                  const next = validSession
                    ? await billingApi.syncSession(validSession).then((res) => {
                        if (get().session.status === 'user') set({ billing: res.billing })
                        return res
                      }).catch(() => null)
                    : null
                  const updated = next?.billing ?? (await get().refreshBilling())
                  void get().refreshLibrary()
                  if (!confirmed && (next?.status === 'synced' || (updated && updated.credits.total > startCredits))) {
                    confirmed = true
                    clearBillingTimers()
                    get().say(t("Payment confirmed! Your Credits are ready."))
                  }
                })()
              }, delay),
            )
          }
          if (validSession) {
            void billingApi.syncSession(validSession)
              .then((res) => {
                if (get().session.status !== 'user') return
                set({ billing: res.billing })
                void get().refreshLibrary()
                if (res.status === 'synced' || res.billing.credits.total > startCredits) {
                  get().say(t("Payment confirmed! Your Credits are ready."))
                } else {
                  scheduleFallbackPolls()
                }
              })
              .catch(() => {
                if (get().session.status === 'user') scheduleFallbackPolls()
              })
          } else {
            scheduleFallbackPolls()
          }
        } else if (billingReturn === 'canceled') {
          get().say(t("Checkout was cancelled."))
        }
      } catch (err) {
        if (err instanceof ApiError && (err.status === 401 || err.code === 'terms_required')) {
          clearOfflineUser()
          setCloudUserId(null)
          if (err.code === 'terms_required') set({ authError: 'terms_required', showLogin: true })
          // Only an already-visible sign-in form needs provider configuration.
          if (get().showLogin) void authApi.providers().then(providers => set({ providers })).catch(() => undefined)
          setStorageMode('local')
          const id = bookIdFromPath(location.pathname)
          // A sample or local book already in this browser reopens. A server id that is not here
          // stays on the address and lands on sign-in, without requesting the file.
          if (id) {
            const listed = await get().refreshLibrary()
            if (listed === 'ok' && get().library.some((b) => b.id === id)) {
              set({ session: { status: 'local' }, offlineBooks: {}, pendingSyncCount: 0, loading: { progress: 0, label: t("Opening") } })
              await get().resolveRoute()
              return
            }
            // A server id that is not on this device keeps the address and asks for sign-in.
            set({ session: { status: 'anon' }, library: [], offlineBooks: {}, pendingSyncCount: 0 })
            void authApi.providers().then(providers => set({ providers })).catch(() => undefined)
            return
          }
          // `/shelf` is the shelf. Signed-out visitors see books already in this browser.
          await get().refreshLibrary()
          set({ session: { status: 'local' }, offlineBooks: {}, pendingSyncCount: 0 })
          await get().resolveRoute()
        } else if (cachedUser) {
          await enterOfflineUser(cachedUser)
        } else {
          setCloudUserId(null)
          setStorageMode('local')
          set({ session: { status: 'local' }, offlineBooks: {}, pendingSyncCount: 0, loading: pendingBookLoading() })
          await get().refreshLibrary()
          await get().resolveRoute()
        }
      }
    } finally {
      releaseUrlLock()
    }
  },

  async resolveRoute() {
    if (get().session.status === 'anon' || get().session.status === 'checking') return
    const id = bookIdFromPath(location.pathname)
    if (id) {
      await get().openFromRoute(id)
      return
    }
    const sample = new URLSearchParams(location.search).get('sample')
    if (sample !== null) await get().openSample(sample || undefined)
  },

  async openFromRoute(id) {
    const session = get().session
    if (session.status === 'checking' || session.status === 'anon') return
    if (get().current?.meta.id === id && get().open) return
    if (get().current?.meta.id === id) {
      get().scene?.setOpen(true)
      return
    }
    const held = get().urlLock === 'hold'
    if (!held) set({ urlLock: 'hold' })
    if (!get().loading) set({ loading: { progress: 0, label: t("Opening") } })
    try {
      const listed = await get().refreshLibrary()
      if (get().session.status === 'anon' || get().session.status === 'checking' || listed === 'anon') return
      if (listed !== 'ok') {
        set({ urlLock: 'keep', loading: null })
        get().say(t("Could not open the book"))
        return
      }
      // Only ids already in this library (or a local sample book on this device) are opened. Another account's id is not requested.
      const inLibrary = get().library.some((b) => b.id === id)
      const inLocalSample = !inLibrary && isLocalBookId(id) && (await localBookStorage.listBooks()).some((b) => b.id === id)
      if (!inLibrary && !inLocalSample) {
        showUnavailable()
        return
      }
      await get().openFromLibrary(id, { quiet: true })
      if (get().session.status === 'anon' || get().session.status === 'checking') return
      if (get().current?.meta.id !== id || !get().open) {
        if (!isBrowserOnline() && inLibrary) {
          set({ urlLock: 'keep', loading: null, error: t("当前处于离线状态，这本书尚未缓存到本地。") })
          get().say(t("当前处于离线状态，这本书尚未缓存到本地。"))
        } else {
          showUnavailable()
        }
      }
    } finally {
      if (!held) releaseUrlLock()
    }
  },

  returnToShelf() {
    flushReadingStats(false)
    get().current?.pdfSession?.dispose()
    get().scene?.clearBook()
    set({
      current: null,
      immersive: false,
      annotations: [],
      bookmark: null,
      open: false,
      loading: null,
      panel: 'none',
      popover: null,
      ask: null,
      editingNote: null,
      error: null,
      urlLock: 'none',
      pdfPasswordPrompt: null,
      pdfJumpHistory: [],
      pdfOcrOpen: false,
    })
    void get().refreshReadingStatsSummary()
  },

  async loggedIn(user) {
    saveOfflineUser(user)
    setCloudUserId(user.id)
    setStorageMode('api')
    clearSessionReads()
    get().scene?.clearBook()
    set({
      urlLock: 'hold',
      online: isBrowserOnline(),
      session: { status: 'user', user },
      showLogin: false,
      authError: null,
      current: null,
      annotations: [],
      bookmark: null,
      open: false,
      library: [],
      loading: pendingBookLoading(),
    })
    try {
      void get().refreshBilling()
      void get().refreshReadingStatsSummary()
      await get().refreshOfflineBooks()
      await get().refreshLibrary()
      await get().resolveRoute()
    } finally {
      releaseUrlLock()
    }
  },

  async logout() {
    clearBillingTimers()
    flushReadingStats(true)
    get().cancelOfflineDownloads()
    const currentSession = get().session
    const prevUserId = currentSession.status === 'user' ? currentSession.user.id : null
    if (prevUserId) await drainPendingReadingEvents(prevUserId, { keepalive: true }).catch(() => undefined)
    await flushStorage().catch(() => undefined)
    if (requestDshHostLogout()) return
    await authApi.logout().catch(() => undefined)
    clearOfflineUser()
    setCloudUserId(null)
    if (prevUserId) await clearCloudOfflineCache(prevUserId).catch(() => undefined)
    clearSessionReads()
    get().current?.pdfSession?.dispose()
    get().scene?.clearBook()
    const providers = await authApi.providers().catch(() => ({ email: true, google: false }))
    setStorageMode('local')
    // The book id stays in the address so the next sign-in can reopen it.
    set({ session: { status: 'anon' }, billing: null, billingOpen: false, billingNotice: null, readingStatsOpen: false, readingStatsSummary: null, mcpOpen: false, offlineBooks: {}, offlineDownloads: {}, bulkOfflineDownloading: false, pendingSyncCount: 0, providers, current: null, annotations: [], bookmark: null, open: false, library: [], panel: 'none', popover: null, ask: null, notebookOpen: false, notebookTargetId: null, notebookCount: 0, editingNote: null, urlLock: 'none', loading: null, pdfPasswordPrompt: null, pdfJumpHistory: [], pdfOcrOpen: false })
  },

  async refreshOfflineBooks() {
    const session = get().session
    if (session.status !== 'user' || getStorageMode() !== 'api') {
      set({ offlineBooks: {}, pendingSyncCount: 0 })
      return
    }
    const [offlineBooks, pendingSyncCount] = await Promise.all([
      listCloudOfflineBooks(session.user.id),
      getPendingCloudSyncCount(),
    ])
    const latest = get().session
    if (latest.status === 'user' && latest.user.id === session.user.id) {
      set({ offlineBooks, pendingSyncCount })
    }
  },

  async downloadBookOffline(id, opts) {
    const session = get().session
    if (session.status !== 'user' || getStorageMode() !== 'api' || isLocalBookId(id)) return false
    if (!isBrowserOnline()) {
      if (!opts?.silent) get().say(t("当前处于离线状态，联网后才能下载离线副本。"))
      return false
    }
    if (offlineDownloadControllers.has(id)) return false
    const controller = new AbortController()
    offlineDownloadControllers.set(id, controller)
    const setStage = (stage: OfflineDownloadStage) => {
      set((s) => ({ offlineDownloads: { ...s.offlineDownloads, [id]: stage } }))
    }
    const clearStage = () => {
      set((s) => {
        const next = { ...s.offlineDownloads }
        delete next[id]
        return { offlineDownloads: next }
      })
    }
    setStage('file')
    try {
      const meta = get().library.find((b) => b.id === id)
      const { blob, annotations } = await downloadCloudBookOffline(id, {
        hasCover: Boolean(meta?.coverDataUrl),
        signal: controller.signal,
        onStage: setStage,
      })
      if (controller.signal.aborted) return false
      setStage('fonts')
      try {
        const head = new Uint8Array(await blob.slice(0, 1024).arrayBuffer())
        if (isPdfBytes(head)) {
          const { loadPdfJs } = await import('../book/pdf/client')
          const pdfjs = await loadPdfJs()
          if (pdfjs.GlobalWorkerOptions.workerSrc) {
            warmServiceWorkerUrls([pdfjs.GlobalWorkerOptions.workerSrc])
          }
        } else {
          const [{ parseEpub }, { ensureBookFonts }, { ensureFonts }] = await Promise.all([
            import('../book/epub'),
            import('../book/fonts'),
            import('../book/loader'),
          ])
          if (!controller.signal.aborted) {
            await ensureFonts()
            const parsed = await parseEpub(blob)
            const { readerFont, quoteFont } = get()
            const text = bookAndNoteText(parsed, annotations)
            const fonts = await ensureBookFonts(readerFont, text, annotations, { id: quoteFont, book: parsed }, { allowOfflineFallback: true })
            warmServiceWorkerUrls(fonts.filter(f => !f.blob).map(f => f.url))
          }
        }
      } catch {
        /* EPUB + annotations are already safely stored; font pre-warming is best-effort. */
      }
      requestPersistentStorage()
      await get().refreshOfflineBooks()
      if (!opts?.silent) get().say(t("已离线保存，断网也可阅读"))
      return true
    } catch (err) {
      if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) return false
      if (err instanceof ApiError && err.status === 401) {
        clearOfflineUser()
        set({ session: { status: 'anon' } })
        return false
      }
      if (!opts?.silent) {
        get().say(isQuotaError(err) ? t("设备存储空间不足，无法离线保存本书。") : err instanceof Error ? err.message : t("离线保存失败，请重试。"))
      }
      return false
    } finally {
      offlineDownloadControllers.delete(id)
      clearStage()
    }
  },

  async removeBookOffline(id) {
    const session = get().session
    if (session.status !== 'user' || getStorageMode() !== 'api' || isLocalBookId(id)) return
    const active = offlineDownloadControllers.get(id)
    if (active) active.abort()
    await removeCloudOfflineBook(session.user.id, id)
    await get().refreshOfflineBooks()
    get().say(t("已移除本书的离线缓存"))
  },

  async downloadAllOffline() {
    const session = get().session
    if (session.status !== 'user' || getStorageMode() !== 'api') return
    if (get().bulkOfflineDownloading) return
    if (!isBrowserOnline()) {
      get().say(t("当前处于离线状态，联网后才能下载离线副本。"))
      return
    }
    const targets = get().library.filter((b) => !isLocalBookId(b.id) && !get().offlineBooks[b.id])
    if (!targets.length) {
      get().say(t("全部云端书籍均已离线缓存"))
      return
    }
    const batch = new AbortController()
    bulkOfflineController = batch
    set({ bulkOfflineDownloading: true })
    let ok = 0
    try {
      for (const book of targets) {
        if (batch.signal.aborted || get().session.status !== 'user') break
        if (await get().downloadBookOffline(book.id, { silent: true })) ok++
      }
      if (!batch.signal.aborted) {
        if (ok === targets.length) get().say(t("已完成 {0} 本书的离线缓存", ok))
        else if (ok > 0) get().say(t("已完成 {0}/{1} 本书的离线缓存", ok, targets.length))
        else get().say(t("离线保存失败，请重试。"))
      }
    } finally {
      if (bulkOfflineController === batch) bulkOfflineController = null
      set({ bulkOfflineDownloading: false })
    }
  },

  cancelOfflineDownloads() {
    bulkOfflineController?.abort()
    bulkOfflineController = null
    for (const ctl of offlineDownloadControllers.values()) ctl.abort()
    offlineDownloadControllers.clear()
    set({ bulkOfflineDownloading: false, offlineDownloads: {} })
  },

  goOffline() {
    clearOfflineUser()
    setCloudUserId(null)
    setStorageMode('local')
    clearSessionReads()
    get().current?.pdfSession?.dispose()
    get().scene?.clearBook()
    set({ urlLock: 'hold', session: { status: 'local' }, offlineBooks: {}, offlineDownloads: {}, bulkOfflineDownloading: false, pendingSyncCount: 0, showLogin: false, current: null, annotations: [], open: false, loading: pendingBookLoading() })
    void (async () => {
      try {
        await get().refreshLibrary()
        await get().resolveRoute()
      } finally {
        releaseUrlLock()
      }
    })()
  },

  async setShowLogin(v) {
    if (v && requestDshHostLogin()) return
    set({ showLogin: v })
    if (v) set({ providers: await authApi.providers().catch(() => ({ email: false, google: false })) })
  },

  async refreshBilling() {
    if (get().session.status !== 'user' || getStorageMode() !== 'api') {
      set({ billing: null })
      return null
    }
    try {
      const billing = await billingApi.status(AbortSignal.timeout(8000))
      if (get().session.status === 'user' && billing && typeof billing.mode === 'string' && billing.credits && billing.limits) {
        set({ billing })
      }
      return billing
    } catch {
      return null
    }
  },

  openBilling(opts = {}) {
    if (get().session.status !== 'user') {
      void get().setShowLogin(true)
      return
    }
    set((s) => ({
      billingOpen: true,
      billingTab: opts.tab ?? (s.billing?.plan === 'pro' && s.billing.credits.total <= 10 ? 'topup' : 'plans'),
      billingNotice: opts.notice === undefined ? null : opts.notice,
    }))
    void get().refreshBilling()
  },

  closeBilling() {
    set({ billingOpen: false, billingNotice: null })
  },

  async refreshReadingStatsSummary() {
    const month = localMonthKey()
    const session = get().session
    if (session.status !== 'user' || getStorageMode() !== 'api') {
      if (session.status === 'local') {
        set({ readingStatsSummary: readLocalReadingSummary(month) })
      } else {
        set({ readingStatsSummary: null })
      }
      return
    }
    const userId = session.user.id
    const pending = readPendingReadingEvents(userId)
    if (!isBrowserOnline()) {
      const localPending = overlayPendingOnMonth(
        {
          month,
          totalSeconds: 0,
          prevMonthSeconds: 0,
          readingDays: 0,
          longestDaySeconds: 0,
          bookCount: 0,
          days: [],
          books: [],
          highlightsCount: 0,
          notesCount: 0,
        },
        pending,
      )
      set({
        readingStatsSummary: {
          month: localPending.month,
          totalSeconds: localPending.totalSeconds,
          readingDays: localPending.readingDays,
        },
      })
      return
    }
    try {
      await drainPendingReadingEvents(userId)
      const server = await readingStatsApi.month(month, new Date().getTimezoneOffset(), AbortSignal.timeout(8000))
      const merged = overlayPendingOnMonth(server, readPendingReadingEvents(userId))
      const latest = get().session
      if (latest.status === 'user' && latest.user.id === userId) {
        set({
          readingStatsSummary: {
            month: merged.month,
            totalSeconds: merged.totalSeconds,
            readingDays: merged.readingDays,
          },
        })
      }
    } catch {
      /* keep previous summary on transient error */
    }
  },

  openReadingStats() {
    flushReadingStats(false)
    set({ readingStatsOpen: true })
    void get().refreshReadingStatsSummary()
  },

  closeReadingStats() {
    set({ readingStatsOpen: false })
  },

  openMcp() {
    set({ mcpOpen: true })
  },

  closeMcp() {
    set({ mcpOpen: false })
  },

  setScene: (scene) => {
    set({ scene })
    scene?.setTilt(get().tilt, false)
    scene?.setDesk(get().desk)
    scene?.setEndpaper(get().endpaper)
  },
  async saveReadingProgress() {
    if (suppressProgressDepth > 0) return
    const { current, scene, session } = get()
    if (!current || !scene) return
    const progress: typeof scene.savedProgress & Pick<BookMeta, 'txtPosition' | 'maxLeaf' | 'maxPercent' | 'finishedAt'> = scene.savedProgress
    const existing = get().library.find(b => b.id === current.meta.id)
    const atEnd = scene.atBookEnd
    let reachedEnd = atEnd
    if (current.parsed.textWindow) {
      const first = scene.txtPosition
      const chapters = current.parsed.chapters
      if (first) {
        progress.txtPosition = { chapter: first.chapter, start: first.start }
        const fraction = first.start / Math.max(1, chapters[first.chapter].textLength)
        progress.lastPercent = atEnd ? 100 : Math.round(100 * (first.chapter + fraction) / chapters.length)
        reachedEnd = atEnd || progress.lastPercent >= 100
      } else {
        progress.lastPercent = atEnd ? 100 : existing?.lastPercent ?? 0
        reachedEnd = atEnd || progress.lastPercent >= 100
      }
    } else {
      reachedEnd = atEnd || progress.lastPercent >= 100
      if (reachedEnd) progress.lastPercent = 100
    }
    // Another book can change the global text settings before this one is reopened.
    // Retain a source offset for reflowable desktop books.
    const pag = scene.pagination
    const desktopText = !scene.phone && current.meta.format !== 'pdf'
    const page = scene.phone ? pag?.pages[scene.visiblePages.right] : desktopText
      ? [scene.visiblePages.left, scene.visiblePages.right].map(i => pag?.pages[i]).find(p => p && !p.special && !p.blank)
      : undefined
    if (page && !current.parsed.textWindow) {
      const scope = session.status === 'user' ? session.user.id : 'local'
      try {
        const key = scene.phone ? phonePositionKey : desktopPositionKey
        const localPosition = { leaf: progress.lastLeaf,
          layout: desktopText && pag ? textLayoutKey(pag.config) : undefined,
          chapter: page.chapter, start: page.start, title: page.special === 'title' }
        localStorage.setItem(key(scope, current.meta.id), JSON.stringify(localPosition))
      } catch { /* Reading still works when browser storage is unavailable. */ }
    }
    // Opening or turning a page leads the shelf with this book and keeps its ring current.
    const lastReadAt = nextReadAt()
    const merged = mergeReadingProgress(
      existing
        ? {
            location: existing.lastLeaf !== undefined ? { leaf: existing.lastLeaf } : undefined,
            percent: existing.lastPercent,
            maxLeaf: existing.maxLeaf,
            maxPercent: existing.maxPercent,
            finishedAt: existing.finishedAt,
            updatedAt: existing.lastReadAt ?? 0,
          }
        : null,
      {
        location: { leaf: progress.lastLeaf },
        percent: progress.lastPercent,
        ...(reachedEnd ? { finished: true } : {}),
      },
      lastReadAt,
    )
    progress.maxLeaf = merged.maxLeaf
    progress.maxPercent = merged.maxPercent
    progress.finishedAt = merged.finishedAt
    set({
      library: recordRead(get().library, current.meta.id, lastReadAt).map((book) =>
        book.id === current.meta.id ? { ...book, ...progress } : book),
    })
    await storage.updateBook(current.meta.id, { ...progress, lastReadAt })
  },
  async markBookFinished(id) {
    const lastReadAt = nextReadAt()
    const existing = get().library.find((b) => b.id === id)
    const finishedAt = existing?.finishedAt && existing.finishedAt > 0 ? existing.finishedAt : lastReadAt
    set({
      library: get().library.map((book) =>
        book.id === id ? { ...book, maxPercent: 100, finishedAt, lastReadAt } : book),
    })
    if (storage.setBookCompletion) {
      await storage.setBookCompletion(id, 'finish')
    } else {
      await storage.updateBook(id, { maxPercent: 100, finishedAt, lastReadAt })
    }
  },
  async resetBookProgress(id) {
    const { session } = get()
    const scope = session.status === 'user' ? session.user.id : 'local'
    try {
      localStorage.removeItem(desktopPositionKey(scope, id))
      localStorage.removeItem(phonePositionKey(scope, id))
    } catch { /* Browser storage may be unavailable. */ }
    const lastReadAt = nextReadAt()
    set({
      library: get().library.map((book) =>
        book.id === id
          ? { ...book, lastLeaf: 0, lastPercent: 0, maxLeaf: 0, maxPercent: 0, finishedAt: null, txtPosition: undefined, lastReadAt }
          : book),
    })
    if (storage.setBookCompletion) {
      await storage.setBookCompletion(id, 'reset')
    } else {
      await storage.updateBook(id, { lastLeaf: 0, lastPercent: 0, maxLeaf: 0, maxPercent: 0, finishedAt: null, txtPosition: undefined, lastReadAt })
    }
  },
  async setReaderFont(value, temporary) {
    await get().setReadingFonts(value, get().quoteFont, temporary, get().temporaryQuoteFont)
  },
  async setQuoteFont(value, temporary) {
    await get().setReadingFonts(get().readerFont, value, get().temporaryFont, temporary)
  },
  async setReadingFonts(value, quoteValue, temporaryFont, temporaryQuoteFont) {
    const readerFont = readerFontIdOf(value)
    const quoteFont = quoteFontIdOf(quoteValue)
    if (get().loading || (temporaryFont && temporaryFont.info.id !== readerFont) ||
        (temporaryQuoteFont && temporaryQuoteFont.info.id !== quoteFont)) return
    // On the shelf, successive selections may finish loading out of order.
    const version = ++fontSelectionVersion
    const { current, scene, readerFont: previous, quoteFont: previousQuote } = get()
    const commit = () => {
      set({ readerFont, quoteFont, temporaryFont, temporaryQuoteFont })
      savePrefs({ ...(!temporaryFont && { readerFont }), ...(!temporaryQuoteFont && { quoteFont }) })
    }
    if (readerFont === previous && quoteFont === previousQuote) {
      if (!!temporaryFont !== !!get().temporaryFont || !!temporaryQuoteFont !== !!get().temporaryQuoteFont) commit()
      return
    }
    const reflow = !!(current && scene?.pagination && !scene.pagination.fixedLayout &&
      (readerFont !== previous || !current.parsed.textWindow))
    const usesLocal = [previous, previousQuote, readerFont, quoteFont].some(isLocalFont)
    if (usesLocal) pendingLocalFonts++
    if (reflow) set({ loading: { progress: 0.1, label: t("正在加载阅读字体…") }, popover: null })
    try {
      if (isLocalFont(readerFont)) await (await import('../book/localFonts')).loadLocalFont(readerFont, temporaryFont?.blob)
      if (isLocalFont(quoteFont)) await (await import('../book/localFonts')).loadLocalFont(quoteFont, temporaryQuoteFont?.blob)
      if (version !== fontSelectionVersion || get().current !== current || get().scene !== scene) return
      if (!current || !scene?.pagination || !reflow) {
        if (!get().loading) commit()
        return
      }
      set({ editingNote: null })
      ++noteLayoutVersion
      const config = scene.readingLayout(scene.pagination.config)
      scene.clearSelection()
      scene.suspendInteraction(true)
      const [{ ensureBookFonts, readerFontFamily, quoteFontFamily }, { paginate }] = await Promise.all([import('../book/fonts'), import('../book/layout')])
      const viewAnns = viewAnnotationsForBook(current, get().annotations)
      const text = bookAndNoteText(current.parsed, viewAnns) + current.meta.title + current.meta.author
      const fonts = await ensureBookFonts(readerFont, text, viewAnns, { id: quoteFont, book: current.parsed })
      if (get().current !== current || get().scene !== scene) return
      const pag = await paginate(current.parsed, { ...config, family: readerFontFamily(readerFont), quoteFamily: quoteFontFamily(quoteFont) },
        (p) => { if (get().current === current) set({ loading: { progress: 0.25 + p * 0.7, label: t("正在重新排版…") } }) }, viewAnns)
      if (get().current !== current || get().scene !== scene) return
      pag.fonts = fonts
      scene.reflow(pag)
      const turned = scene.turnedLeaves
      set({ turned, leafCount: scene.leafCount })
      commit()
      await get().saveReadingProgress()
    } catch (error) {
      get().say(error instanceof Error ? error.message : t("字体加载失败，请重试。"))
    } finally {
      if (usesLocal && --pendingLocalFonts === 0) {
        void import('../book/localFonts').then(m => {
          if (!pendingLocalFonts) m.releaseOtherFonts(get().readerFont, get().quoteFont)
        })
      }
      if (reflow && scene && get().current === current && get().scene === scene) {
        scene.suspendInteraction(false)
        set({ loading: null })
      }
    }
  },
  setDesk: (id) => {
    const desk = deskIdOf(id)
    set({ desk })
    savePrefs({ desk })
    get().scene?.setDesk(desk)
  },
  setEndpaper: (id) => {
    const endpaper = endpaperIdOf(id)
    set({ endpaper })
    savePrefs({ endpaper })
    get().scene?.setEndpaper(endpaper)
  },
  setScreenAwakeMinutes: (minutes) => {
    const screenAwakeMinutes = screenAwakeMinutesOf(minutes)
    set({ screenAwakeMinutes })
    savePrefs({ screenAwakeMinutes })
  },

  setShowSpineDouban: (show) => {
    const showSpineDouban = !!show
    set({ showSpineDouban })
    savePrefs({ showSpineDouban })
  },
  setTilt: (rad, animate = true) => {
    const tilt = Math.min(TILT_MAX, Math.max(TILT_MIN, rad))
    set({ tilt })
    savePrefs({ tilt })
    get().scene?.setTilt(tilt, animate)
  },
  syncTilt: (rad, persist) => {
    const tilt = Math.min(TILT_MAX, Math.max(TILT_MIN, rad))
    set({ tilt })
    if (persist) savePrefs({ tilt })
  },
  dismissTiltHint: () => {
    if (get().tiltHintSeen) return
    set({ tiltHintSeen: true })
    savePrefs({ tiltHintSeen: true })
  },
  dismissTurnHint: () => {
    if (get().turnHintSeen) return
    set({ turnHintSeen: true })
    savePrefs({ turnHintSeen: true })
  },

  async refreshLibrary() {
    try {
      const session = get().session
      const library = orderLibrary(mergeReadTimes(await storage.listBooks(), sessionReadAt)).map(book => {
        const item = session.status === 'user' && !isLocalBookId(book.id)
          ? { ...book, bookSize: cloudBookSize(session.user.id, book.id) } : book
        if (item.pageCount) return item
        const cached = readCachedPageCount(item.id)
        return cached ? { ...item, pageCount: cached } : item
      })
      set({ library })
      window.clearTimeout(libraryTimer)
      const busyBook = library.some((b) => b.status && b.status !== 'ready' && b.status !== 'failed')
      const pendingDouban = library.some((b) => b.douban?.status === 'pending')
      if (busyBook && isBrowserOnline()) {
        doubanPollCount = 0
        libraryTimer = window.setTimeout(() => void get().refreshLibrary(), 4000)
      } else if (pendingDouban && isBrowserOnline() && doubanPollCount < 20) {
        doubanPollCount++
        libraryTimer = window.setTimeout(() => void get().refreshLibrary(), 5000)
      } else {
        doubanPollCount = 0
      }
      return 'ok' as const
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        clearOfflineUser()
        setCloudUserId(null)
        set({ session: { status: 'anon' }, library: [], offlineBooks: {}, pendingSyncCount: 0 })
        return 'anon' as const
      }
      return 'error' as const
    }
  },

  patchBookDouban(bookId, douban) {
    set({ library: get().library.map((book) => (book.id === bookId ? { ...book, douban } : book)) })
  },

  async openBlob(blob, name, knownId, opts) {
    // Samples and books already stored are not uploads. Anything else must not be saved while signed out.
    if (!knownId && !opts?.sample && !canImportBook()) {
      if (import.meta.env.VITE_BACKEND === 'local') return
      await get().setShowLogin(true)
      return
    }
    // Sample books stay in browser IndexedDB even when signed in, so they never upload or consume cloud shelf quota.
    const keepLocal = Boolean(opts?.sample || (knownId && isLocalBookId(knownId)))
    set({ loading: { progress: 0, label: t("Opening") }, error: null, panel: 'none', popover: null, ask: null, notebookOpen: false, notebookTargetId: null, editingNote: null, pdfPasswordPrompt: null })
    try {
      const { prepareBook } = await import('../book/loader')
      const selected = get().readerFont
      if (isLocalFont(selected)) {
        try { await (await import('../book/localFonts')).loadLocalFont(selected, get().temporaryFont?.blob) }
        catch {
          set({ readerFont: DEFAULT_READER_FONT, temporaryFont: undefined })
          savePrefs({ readerFont: DEFAULT_READER_FONT })
          get().say(t('本地字体不可用，已恢复默认阅读字体。'))
        }
      }
      const selectedQuote = get().quoteFont
      if (isLocalFont(selectedQuote)) {
        try { await (await import('../book/localFonts')).loadLocalFont(selectedQuote, get().temporaryQuoteFont?.blob) }
        catch {
          set({ quoteFont: DEFAULT_QUOTE_FONT, temporaryQuoteFont: undefined })
          savePrefs({ quoteFont: DEFAULT_QUOTE_FONT })
          get().say(t('本地引用字体不可用，已恢复默认引用字体。'))
        }
      }
      const { DEFAULT_LAYOUT } = await import('../book/layout')
      const existingScene = get().scene
      const display = knownId ? get().library.find(b => b.id === knownId) : undefined
      let localNovel: ParsedBook | undefined
      let target: BookMeta['txtPosition']
      if (import.meta.env.VITE_BACKEND === 'local' && knownId && knownId.startsWith('bk_txt_') && blob.type === MIME) {
        let novel = opts?.novel
        if (!novel) {
          const bytes = await blob.arrayBuffer()
          const stored: Novel = JSON.parse(new TextDecoder().decode(bytes))
          identifyNovel(stored, bytes)
          novel = stored
        }
        const saved = display?.txtPosition
        target = saved && novel.parts[saved.chapter] && Number.isFinite(saved.start)
          ? saved : { chapter: 0, start: 0 }
        localNovel = parseNovel(novel, target.chapter)
        if (display) {
          localNovel.meta.title = display.title
          localNovel.meta.author = display.author
          if (/^data:image\/(png|jpeg|webp);base64,/.test(display.coverDataUrl ?? '')) {
            localNovel.cover = await fetch(display.coverDataUrl!).then(r => r.blob()).catch(() => undefined)
          }
        }
      }
      const prepared = await prepareBook(
        blob,
        { ...DEFAULT_LAYOUT, ...loadPrefs().desktopText, pageH: desktopPageHeight(DEFAULT_LAYOUT.pageH, display?.bookSize) },
        (p, label) => {
          if (!get().error) set({ loading: { progress: p, label } })
        },
        {
          localNovel,
          readerFont: get().readerFont,
          quoteFont: get().quoteFont,
          filename: name,
          password: opts?.password,
          phone: existingScene?.phone ?? false,
          viewportW: typeof window !== 'undefined' ? window.innerWidth : undefined,
          viewportH: typeof window !== 'undefined' ? window.innerHeight : undefined,
        },
      )
      // A concurrently loading reader module may have failed while fonts were downloading.
      if (get().error) throw new Error(get().error!)
      // identify by title+author+size so re-dropping the same file reuses annotations
      const idSeed = `${prepared.parsed.meta.title}|${prepared.parsed.meta.author}|${blob.size}`
      let h = 5381
      for (let i = 0; i < idSeed.length; i++) h = ((h << 5) + h + idSeed.charCodeAt(i)) >>> 0
      const hashId = 'bk_' + h.toString(36)
      const targetStorage = keepLocal ? localBookStorage : storage
      const known = await targetStorage.listBooks()
      const existing = known.find((b) => b.id === (knownId ?? hashId)) ?? (name ? known.find((b) => b.size === blob.size && b.filename === name) : undefined)
      let meta: BookMeta
      if (existing) {
        meta = {
          ...existing,
          format: existing.format ?? prepared.parsed.meta.format,
          pageCount: existing.pageCount ?? prepared.parsed.meta.pageCount,
          pdfProfile: existing.pdfProfile ?? prepared.parsed.meta.pdfProfile,
          pdfMeta: existing.pdfMeta ?? prepared.parsed.meta.pdfMeta,
        }
      } else {
        set({ loading: { progress: 1, label: t("Saving") } })
        meta = await targetStorage.saveBook(
          {
            id: hashId,
            title: prepared.parsed.meta.title || name || t("Untitled"),
            author: prepared.parsed.meta.author,
            language: prepared.parsed.meta.language,
            format: prepared.parsed.meta.format ?? 'epub',
            pageCount: prepared.parsed.meta.pageCount ?? (prepared.loaded.pag.pages.length || undefined),
            pdfProfile: prepared.parsed.meta.pdfProfile,
            pdfMeta: prepared.parsed.meta.pdfMeta,
            defaultView: prepared.parsed.meta.format === 'pdf' ? 'original' : prepared.parsed.meta.defaultView,
            addedAt: Date.now(),
            coverDataUrl: prepared.coverDataUrl,
            lastLeaf: 0,
            size: blob.size,
            filename: name,
            chapterCount: prepared.parsed.chapters.length || undefined,
          },
          blob,
        )
        if (meta.format === 'pdf' && prepared.coverBlob && !keepLocal && getStorageMode() === 'api') {
          void uploadPdfCover(meta.id, prepared.coverBlob)
        }
      }
      const id = meta.id
      const owner = get().session
      if (owner.status === 'user' && !isLocalBookId(id)) meta = { ...meta, bookSize: cloudBookSize(owner.user.id, id) }
      const annotations = await storage.listAnnotations(id)
      const isFixedPdf = Boolean(prepared.loaded.pag.fixedLayout)
      const pageH = desktopPageHeight(DEFAULT_LAYOUT.pageH, meta.bookSize)
      if (!isFixedPdf && (annotations.some((a) => a.note) || pageH !== prepared.loaded.pag.config.pageH)) {
        const [{ ensureBookFonts }, { paginate }] = await Promise.all([import('../book/fonts'), import('../book/layout')])
        const fonts = await ensureBookFonts(get().readerFont, bookAndNoteText(prepared.parsed, annotations), annotations, { id: get().quoteFont, book: prepared.parsed }, { allowOfflineFallback: true })
        prepared.loaded.pag = await paginate(prepared.parsed, { ...prepared.loaded.pag.config, pageH }, undefined, annotations)
        prepared.loaded.pag.fonts = fonts
      }
      const desktopPageCount = prepared.parsed.meta.format === 'pdf'
        ? (prepared.parsed.meta.pageCount ?? prepared.loaded.pag.pages.length)
        : prepared.loaded.pag.pages.length
      if (desktopPageCount > 0 && !localNovel) {
        rememberBookPageCount(id, desktopPageCount)
        if (meta.pageCount !== desktopPageCount) {
          meta = { ...meta, pageCount: desktopPageCount }
          if (keepLocal) void storage.updateBook(id, { pageCount: desktopPageCount }).catch(() => undefined)
        }
      }
      let turned = meta.lastLeaf ?? 0
      await waitForScene()
      const scene = get().scene
      if (!scene) throw new Error(t("Could not open the book"))
      if (scene.phone && !isFixedPdf) {
        const [{ paginate }, { reflowTarget }] = await Promise.all([import('../book/layout'), import('../engine/reflowTarget')])
        const desktop = prepared.loaded.pag
        const pag = await paginate(prepared.parsed, scene.readingLayout(desktop.config), undefined, annotations)
        pag.fonts = desktop.fonts
        turned = reflowTarget(desktop, pag, [2 * turned - 1, 2 * turned])
        prepared.loaded = { ...prepared.loaded, progressPag: desktop, pag }
      }
      if (!isFixedPdf && !localNovel) {
        const session = get().session
        const scope = session.status === 'user' ? session.user.id : 'local'
        const key = scene.phone ? phonePositionKey : desktopPositionKey
        try {
          const saved = JSON.parse(localStorage.getItem(key(scope, id)) ?? 'null')
          const pag = prepared.loaded.pag
          if (scene.phone || saved?.layout !== textLayoutKey(pag.config)) {
            const page = restoreReadingPosition(saved, meta.lastLeaf ?? 0, pag)
            if (page !== null) turned = scene.phone ? page : Math.ceil(page / 2)
          }
        } catch { /* Missing or stale device positions fall back to the saved leaf. */ }
      }
      const initialPassage = bookIdFromPath(location.pathname) === id ? resolveHashLocator(location.hash, prepared.parsed.chapters) : null
      if (target && localNovel) {
        turned = scene.pageToLeafTurned(prepared.loaded.pag.pageForOffset(target.chapter, target.start))
      } else if (initialPassage) {
        turned = scene.pageToLeafTurned(prepared.loaded.pag.pageForOffset(initialPassage.chapter, initialPassage.start))
      }
      get().current?.pdfSession?.dispose()
      scene?.setAnnotations(annotations)
      scene?.setTextAtlasResults([], prepared.parsed.chapters)
      scene?.setBookmark(null, true)
      // Choosing a book opens it, so the address can carry this book's existing id.
      scene?.loadBook({ ...prepared.loaded, id, turned, chapters: prepared.parsed.chapters,
        txtPosition: target, bookSize: meta.bookSize, viewMemory: bookViewMemory(meta, owner),
        estimatedPages: localNovel ? estimateBookPages(meta).pages : undefined,
        onNovelPages: async pageCount => {
          const book = get().library.find(b => b.id === id)
          if (!book || book.pageCount === pageCount || book.bookSize?.height !== meta.bookSize?.height) return
          await storage.updateBook(id, { pageCount }).catch(() => undefined)
          set({ library: get().library.map(b => b.id === id && b.bookSize?.height === meta.bookSize?.height
            ? { ...b, pageCount } : b) })
        },
      }, true, !!localNovel)
      set({
        current: {
          meta,
          parsed: prepared.parsed,
          pdfSession: prepared.pdfSession,
          readingMode: meta.format === 'pdf' ? 'original' : (prepared.readingMode ?? 'reflow'),
          pdfPresentation: prepared.pdfSession ? { ...prepared.pdfSession.presentation } : undefined,
        },
        annotations,
        bookmark: null,
        turned: scene?.turnedLeaves ?? turned,
        loading: null,
        leafCount: scene?.leafCount ?? 0,
        open: true,
        phoneControls: false,
        immersive: get().immersive && get().current?.meta.id === id,
        urlLock: 'none',
        error: null,
        pdfJumpHistory: [],
      })
      // Opening counts as reading, so a book that is never turned still leads the shelf.
      void get().saveReadingProgress().catch(() => undefined)
      if (storage.getBookState) {
        void storage.getBookState(id).then((state) => {
          if (get().current?.meta.id !== id) return
          const restored = extractBookmarkFromState(state)
          if (!restored) return
          set({ bookmark: restored })
          get().scene?.setBookmark(restored, true)
        }).catch(() => undefined)
      }
      await get().refreshLibrary()
      // If a cloud PDF already has an OCR/canonical doc (online or offline cached), attach it in the background
      // so Original 3D scanned pages immediately gain DeepSeek OCR sourceBbox selection & annotation overlays.
      if (
        prepared.pdfSession &&
        meta.format === 'pdf' &&
        (prepared.readingMode ?? 'original') === 'original' &&
        !keepLocal &&
        getStorageMode() === 'api' &&
        (meta.hasOcrDoc || meta.hasTextDoc)
      ) {
        const activeSession = prepared.pdfSession
        const sess = get().session
        const userId = sess.status === 'user' ? sess.user.id : null
        void fetchBookCanonicalDoc(id, { userId }).then((doc) => {
          if (!doc || get().current?.pdfSession !== activeSession) return
          activeSession.setCanonicalDoc(doc)
          if (activeSession.hasOcrOverlayBoxes) {
            get().scene?.refreshPdfOverlays()
          }
        }).catch(() => undefined)
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'PdfPasswordError') {
        const incorrect = Boolean((err as { incorrect?: boolean }).incorrect)
        set({
          loading: null,
          error: null,
          pdfPasswordPrompt: { blob, name, knownId, opts, incorrect },
        })
        return
      }
      console.error(err)
      const msg = err instanceof ApiError && err.status === 401 ? t("Your session expired. Please sign in again.") : err instanceof Error ? err.message : String(err)
      set({ loading: null, error: msg })
      get().say(msg)
      if (err instanceof ApiError && err.status === 401) set({ session: { status: 'anon' } })
    }
  },

  async submitPdfPassword(password) {
    const prompt = get().pdfPasswordPrompt
    if (!prompt) return
    set({ pdfPasswordPrompt: null })
    await get().openBlob(prompt.blob, prompt.name, prompt.knownId, { ...prompt.opts, password })
  },

  cancelPdfPassword() {
    set({ pdfPasswordPrompt: null, loading: null })
  },

  async setPdfReadingMode(mode) {
    const { current, scene, annotations, readerFont, quoteFont } = get()
    const pdfSession = current?.pdfSession
    if (!current || !scene || !pdfSession || current.readingMode === mode) return
    const curPag = scene.pagination
    const vis = scene.visiblePages
    const activePage = curPag?.pages[vis.right] ?? curPag?.pages[vis.left]
    let currentPdfPage = 1
    if (activePage?.pdfSpec) {
      currentPdfPage = activePage.pdfSpec.pdfPage
    } else if (activePage && current.parsed.chapters[activePage.chapter]) {
      const blk = current.parsed.chapters[activePage.chapter].blocks.find(
        (b) => b.start + b.text.length >= activePage.start && b.sourcePage,
      )
      if (blk?.sourcePage) currentPdfPage = blk.sourcePage
    }

    get().finishNoteEditing(false)
    set({ loading: { progress: 0.1, label: mode === 'reflow' ? t('正在准备重排视图…') : t('正在切换原版视图…') }, popover: null })
    try {
      const { makeCover } = await import('../engine/cover')
      const { DEFAULT_LAYOUT, paginate } = await import('../book/layout')
      const { ensureBookFonts, readerFontFamily, quoteFontFamily } = await import('../book/fonts')
      pdfSession.readingMode = mode

      if (mode === 'original') {
        const { parsed, pag } = pdfSession.buildOriginalView({
          phone: scene.phone,
          viewportW: window.innerWidth,
          viewportH: window.innerHeight,
          fallbackTitle: current.meta.title,
          fallbackAuthor: current.meta.author,
          annotations,
        })
        const cover = makeCover(parsed.meta.title, parsed.meta.author, pdfSession.coverBitmap ?? null, DEFAULT_LAYOUT.family)
        const targetPage = pdfSession.pageIndexForPdfPage(currentPdfPage)
        const targetTurned = scene.phone || pag.desktopSingleSheet ? targetPage : Math.floor(targetPage / 2) + (targetPage % 2 === 0 ? 0 : 1)
        scene.setAnnotations(annotations)
        scene.loadBook({ id: current.meta.id, bookSize: current.meta.bookSize, title: parsed.meta.title, author: parsed.meta.author, pag, images: new Map(), cover, turned: targetTurned, chapters: parsed.chapters, pdfSession }, true)
        set({
          current: { ...current, parsed, readingMode: 'original', pdfPresentation: { ...pdfSession.presentation } },
          turned: scene.turnedLeaves,
          leafCount: scene.leafCount,
          loading: null,
        })
        return
      }

      const isCloud = getStorageMode() === 'api' && !isLocalBookId(current.meta.id)
      const session = get().session
      const userId = session.status === 'user' ? session.user.id : null
      const doc = await pdfSession.ensureCanonicalDoc({
        fetchCloudDoc: isCloud ? () => fetchBookCanonicalDoc(current.meta.id, { userId }) : undefined,
        onProgress: (p) => set({ loading: { progress: 0.1 + p * 0.45, label: t('正在整理正文结构…') } }),
      })
      if (!doc) {
        pdfSession.readingMode = 'original'
        set({ loading: null })
        get().say(t('该扫描版 PDF 暂无可用文本层，完成 OCR 识别后即可切换重排视图。'))
        return
      }
      const parsed = pdfSession.buildReflowParsedBook(
        current.meta.title,
        current.meta.author,
        isCloud ? (assetId) => fetchBookDocAsset(current.meta.id, assetId, { userId }) : undefined,
      )
      if (!parsed || parsed.chapters.length === 0) {
        pdfSession.readingMode = 'original'
        set({ loading: null })
        get().say(t('该 PDF 暂无法提取可重排的正文内容。'))
        return
      }
      const cfg = scene.readingLayout({
        ...DEFAULT_LAYOUT,
        pageH: desktopPageHeight(DEFAULT_LAYOUT.pageH, current.meta.bookSize),
        family: readerFontFamily(readerFont),
        quoteFamily: quoteFontFamily(quoteFont),
      })
      const reflowAnnotations = projectAnnotationsForReflow(annotations, parsed)
      const fonts = await ensureBookFonts(readerFont, bookAndNoteText(parsed, reflowAnnotations), reflowAnnotations, { id: quoteFont, book: parsed }, { allowOfflineFallback: true })
      const pag = await paginate(parsed, cfg, (p) => set({ loading: { progress: 0.55 + p * 0.35, label: t('Typesetting') } }), reflowAnnotations)
      pag.fonts = fonts

      // Detect map figures for Atlas support; decode figure bitmaps lazily inside PageTextures.
      const { identifyBookMap } = await import('../atlas/catalog')
      const images = new Map<string, ImageBitmap>()
      const maps = new Map<string, Awaited<ReturnType<typeof identifyBookMap>> extends infer M ? NonNullable<M> : never>()
      const imgPaths = new Set<string>()
      for (const ch of parsed.chapters) for (const b of ch.blocks) if (b.img) imgPaths.add(b.img.path)
      for (const p of imgPaths) {
        const blob = await parsed.getImage(p)
        if (!blob) continue
        try {
          const foundMap = await identifyBookMap(blob)
          if (foundMap) maps.set(p, foundMap)
        } catch {
          /* skip undecodable asset */
        }
      }

      const cover = makeCover(parsed.meta.title, parsed.meta.author, pdfSession.coverBitmap ?? null, cfg.family)

      let targetTurned = 0
      outer: for (const ch of parsed.chapters) {
        for (const blk of ch.blocks) {
          if ((blk.sourcePage ?? 0) >= currentPdfPage) {
            const pgIdx = pag.pageForOffset(ch.index, blk.start)
            targetTurned = scene.phone ? pgIdx : Math.floor(pgIdx / 2) + (pgIdx % 2 === 0 ? 0 : 1)
            break outer
          }
        }
      }
      scene.setAnnotations(reflowAnnotations)
      scene.loadBook({ id: current.meta.id, bookSize: current.meta.bookSize, title: parsed.meta.title, author: parsed.meta.author, pag, images, getImage: parsed.getImage, maps, cover, turned: targetTurned, chapters: parsed.chapters }, true)
      set({
        current: { ...current, parsed, readingMode: 'reflow' },
        turned: scene.turnedLeaves,
        leafCount: scene.leafCount,
        loading: null,
      })
    } catch (err) {
      set({ loading: null })
      get().say(err instanceof Error ? err.message : t('切换视图失败，请重试。'))
    }
  },

  async updatePdfPresentation(patch) {
    const { current, scene, annotations } = get()
    const pdfSession = current?.pdfSession
    if (!current || !scene || !pdfSession) return
    const curPag = scene.pagination
    const vis = scene.visiblePages
    const activePage = curPag?.pages[vis.right] ?? curPag?.pages[vis.left]
    const currentPdfPage = activePage?.pdfSpec?.pdfPage ?? 1

    pdfSession.presentation = { ...pdfSession.presentation, ...patch }
    if (current.readingMode !== 'original') {
      set({ current: { ...current, pdfPresentation: { ...pdfSession.presentation } } })
      return
    }
    const { makeCover } = await import('../engine/cover')
    const { DEFAULT_LAYOUT } = await import('../book/layout')
    const { parsed, pag } = pdfSession.buildOriginalView({
      phone: scene.phone,
      viewportW: window.innerWidth,
      viewportH: window.innerHeight,
      fallbackTitle: current.meta.title,
      fallbackAuthor: current.meta.author,
      annotations,
    })
    const cover = makeCover(parsed.meta.title, parsed.meta.author, pdfSession.coverBitmap ?? null, DEFAULT_LAYOUT.family)
    const targetPage = pdfSession.pageIndexForPdfPage(currentPdfPage)
    const targetTurned = scene.phone || pag.desktopSingleSheet ? targetPage : Math.floor(targetPage / 2) + (targetPage % 2 === 0 ? 0 : 1)
    scene.setAnnotations(annotations)
    scene.loadBook({ id: current.meta.id, bookSize: current.meta.bookSize, title: parsed.meta.title, author: parsed.meta.author, pag, images: new Map(), cover, turned: targetTurned, chapters: parsed.chapters, pdfSession }, true)
    set({
      current: { ...current, parsed, pdfPresentation: { ...pdfSession.presentation } },
      turned: scene.turnedLeaves,
      leafCount: scene.leafCount,
    })
  },

  jumpToPdfPage(pdfPage, recordBack = true) {
    const { current, scene, pdfJumpHistory } = get()
    const pdfSession = current?.pdfSession
    if (!scene || !pdfSession || !scene.pagination?.fixedLayout) return
    const vis = scene.visiblePages
    const curPage = scene.pagination.pages[vis.right] ?? scene.pagination.pages[vis.left]
    const curPdfPage = curPage?.pdfSpec?.pdfPage
    const targetIdx = pdfSession.pageIndexForPdfPage(pdfPage)
    if (recordBack && curPdfPage && curPdfPage !== pdfPage) {
      set({ pdfJumpHistory: [...pdfJumpHistory.slice(-19), curPdfPage] })
    }
    scene.goToLeaf(scene.pageToLeafTurned(targetIdx))
  },

  jumpToPdfLabel(query) {
    const { current, scene } = get()
    const pdfSession = current?.pdfSession
    if (!scene || !pdfSession || !scene.pagination?.fixedLayout) return false
    const idx = pdfSession.pageIndexForLabelOrNumber(query)
    if (idx === null) return false
    const targetSpec = scene.pagination.pages[idx]?.pdfSpec
    if (targetSpec) get().jumpToPdfPage(targetSpec.pdfPage, true)
    else scene.goToLeaf(scene.pageToLeafTurned(idx))
    return true
  },

  jumpBackPdf() {
    const history = get().pdfJumpHistory
    if (!history.length) return
    const prev = history[history.length - 1]!
    set({ pdfJumpHistory: history.slice(0, -1) })
    get().jumpToPdfPage(prev, false)
  },

  openPdfOcr() {
    if (get().current?.meta.format !== 'pdf') return
    set({ pdfOcrOpen: true, popover: null })
  },

  closePdfOcr() {
    set({ pdfOcrOpen: false })
  },

  async applyCompletedPdfOcr(bookId, opts) {
    const closeDialog = opts?.closeDialog ?? true
    const { current, session } = get()
    if (closeDialog) set({ pdfOcrOpen: false })
    void get().refreshBilling()
    void get().refreshLibrary()
    if (!current || current.meta.id !== bookId || !current.pdfSession) return
    const userId = session.status === 'user' ? session.user.id : null
    const freshDoc = await fetchBookCanonicalDoc(bookId, { userId, forceNetwork: true })
    if (freshDoc) {
      current.pdfSession.setCanonicalDoc(freshDoc)
      const wasReflow = current.readingMode === 'reflow'
      set({
        current: {
          ...current,
          meta: { ...current.meta, hasOcrDoc: true, defaultView: 'original' },
        },
      })
      if (wasReflow) {
        await get().setPdfReadingMode('original')
      } else {
        get().scene?.refreshPdfOverlays()
      }
      if (!opts?.quiet) {
        get().say(t('OCR 识别已完成，原版页面现已支持划词、划线与 AI 问答'))
      }
    }
  },

  async openSample(name = 'alice') {
    set({ loading: { progress: 0, label: t("Loading book") }, error: null })
    const file = name === 'zh' ? 'zh-sample.epub' : 'alice.epub'
    try {
      const res = await fetch(assetUrl('/samples/' + file))
      if (!res.ok) throw new Error(t("Could not open the book"))
      await get().openBlob(await res.blob(), file, undefined, { sample: true })
    } catch (error) {
      const message = error instanceof Error ? error.message : t("Could not open the book")
      set({ loading: null, error: message })
      get().say(message)
    }
  },

  async openFromLibrary(id, opts) {
    // File retrieval is part of opening: show feedback before waiting for R2/IndexedDB.
    const downloading = { progress: 0, label: t("Loading book") }
    set({ loading: downloading, error: null, panel: 'none', popover: null, ask: null, notebookOpen: false, notebookTargetId: null, editingNote: null })
    try {
      const blob = opts?.imported?.blob ?? await storage.getBookFile(id)
      if (blob) await get().openBlob(blob, undefined, id, { novel: opts?.imported?.novel })
      else if (!opts?.quiet) get().say(t("Book file not found"))
    } catch (err) {
      if (!opts?.quiet) get().say(err instanceof Error ? err.message : t("Could not open the book"))
      if (err instanceof ApiError && err.status === 401) set({ session: { status: 'anon' } })
    } finally {
      // openBlob owns parsing progress; only clear the download state this call created.
      if (get().loading === downloading) set({ loading: null })
    }
  },

  async removeBook(id) {
    sessionReadAt.delete(id)
    await storage.deleteBook(id)
    set({ library: get().library.filter((book) => book.id !== id) })
    if (get().current?.meta.id === id) {
      get().current?.pdfSession?.dispose()
      get().scene?.clearBook()
      set({ current: null, annotations: [], bookmark: null, open: false, pdfJumpHistory: [] })
    }
    try {
      const scope = viewScope(get().session)
      localStorage.removeItem(desktopViewKey(scope, id))
      localStorage.removeItem(desktopPositionKey(scope, id))
    } catch { /* Storage may be disabled. */ }
    await get().refreshLibrary()
  },

  setPanel: (panel) => {
    if (panel !== 'none') get().finishNoteEditing(false)
    set({ panel, popover: null })
  },
  setPopover: (popover) => set({ popover }),

  placeBookmarkHere() {
    const { current, scene, bookmark } = get()
    if (!current || !scene) return
    const anchor = scene.currentBookmarkAnchor(1)
    if (!anchor) return
    const next = createBookmark(anchor, {
      designId: bookmark?.designId,
      edge: bookmark?.edge ?? 'head',
      edgePos: bookmark?.edgePos,
      placement: 'tucked',
    })
    set({ bookmark: next })
    scene.setBookmark(next, !bookmark)
    void storage.putBookState?.(current.meta.id, { [BOOKMARK_STATE_KEY]: next }).catch(() => undefined)
    get().say(t('已夹入书签'))
  },

  removeBookmark() {
    const { current, scene, bookmark } = get()
    if (!current || !bookmark) return
    set({ bookmark: null })
    scene?.setBookmark(null)
    void storage.putBookState?.(current.meta.id, { [BOOKMARK_STATE_KEY]: null }).catch(() => undefined)
    get().say(t('已取下书签'))
  },

  jumpToBookmark() {
    const { scene, bookmark } = get()
    if (!scene || !bookmark) return
    if (get().current?.parsed.textWindow) return get().seekTxt({ chapter: bookmark.chapter, start: bookmark.start })
    const pageIdx = scene.bookmarkPageIndex(bookmark)
    if (pageIdx === null) return
    scene.goToLeaf(scene.pageToLeafTurned(pageIdx))
  },

  toggleBookmarkDesk() {
    const { current, scene, bookmark } = get()
    if (!current || !scene || !bookmark) return
    const nextPlacement = bookmark.placement === 'desk' ? 'tucked' : 'desk'
    const spot = suggestedBookmarkDeskSpot(1, 6.4, 0, bookmark.designId, scene.bookmarkDesign)
    const next: Bookmark = nextPlacement === 'desk'
      ? { ...bookmark, placement: 'desk', x: spot.x, y: spot.y, rot: spot.rot, updatedAt: Date.now() }
      : { ...bookmark, placement: 'tucked', updatedAt: Date.now() }
    set({ bookmark: next })
    scene.setBookmark(next, false)
    void storage.putBookState?.(current.meta.id, { [BOOKMARK_STATE_KEY]: next }).catch(() => undefined)
  },

  toggleBookmarkQuick() {
    const { current, scene, bookmark } = get()
    if (!current || !scene) return
    if (!bookmark || !scene.isBookmarkOnCurrentSpread(bookmark)) {
      get().placeBookmarkHere()
      return
    }
    get().toggleBookmarkDesk()
  },

  updateBookmarkFromScene(next) {
    const { current, bookmark } = get()
    if (!current || bookmarkEquals(bookmark, next)) return
    set({ bookmark: next })
    void storage.putBookState?.(current.meta.id, { [BOOKMARK_STATE_KEY]: next }).catch(() => undefined)
  },

  async mark(kind, color, withNote) {
    const { popover, current, scene } = get()
    if (!popover || !popover.locator || !current) return
    const now = Date.now()
    // merge into an existing identical range instead of stacking
    const a: Annotation = {
      id: uid(),
      bookId: current.meta.id,
      locator: enrichLocatorForBook(current, popover.locator),
      quote: popover.text ?? '',
      kind,
      color,
      createdAt: now,
      updatedAt: now,
    }
    if (withNote && scene) {
      a.note = { text: '', textColor: DEFAULT_NOTE_TEXT_COLOR, font: DEFAULT_NOTE_FONT, x: 0, y: 0, rot: 0 }
    }
    const annotations = [...get().annotations, a]
    set({ annotations, lastColor: color, lastKind: kind, popover: null })
    scene?.clearSelection()
    scene?.setAnnotations(viewAnnotationsForBook(current, annotations))
    // Opening the editor must not wait for persistence or repaginate the book.
    if (withNote && get().current === current) void get().editNote(a.id, popover.rect)
    await storage.putAnnotation(a)
  },

  async toggleJudou(locator) {
    const { current, scene, lastColor } = get()
    if (!current) return
    const toggle = async () => {
      if (get().current !== current) return
      const modeJudouCandidates = current.meta.format === 'pdf'
        ? get().annotations.filter((a) => !a.locator.mode || a.locator.mode === (current.readingMode ?? 'original'))
        : get().annotations
      const target = resolveJudou(current.parsed.chapters[locator.chapter], locator, modeJudouCandidates)
      if (!target) return
      if (locator.start !== locator.end) scene?.clearSelection()
      set({ popover: null })
      if (target.existing) return get().removeMark(target.existing.id)
      const now = Date.now()
      const mark: Annotation = {
        id: uid(), bookId: current.meta.id, locator: enrichLocatorForBook(current, target.locator), quote: target.quote,
        kind: 'judou', color: lastColor, symbol: JUDOU_DEFAULT_SYMBOL, createdAt: now, updatedAt: now,
      }
      const localBook = getStorageMode() === 'local' || isLocalBookId(current.meta.id)
      const saving = storage.putAnnotation(mark)
      if (localBook) {
        await saving
        if (get().current !== current) return
        if (getAnnotationSaveState(mark.id, current.meta.id) === 'error') {
          get().say(t("保存失败，请重试"))
          return
        }
      }
      const annotations = [...get().annotations, mark]
      set({ annotations })
      get().scene?.setAnnotations(viewAnnotationsForBook(current, annotations))
      return saving
    }
    if (getStorageMode() === 'api' && !isLocalBookId(current.meta.id)) return toggle()
    // Apply rapid local toggles in order so the second press sees the first committed mark.
    localJudouWrite = localJudouWrite.then(toggle, toggle)
    return localJudouWrite
  },

  async restyle(id, patch) {
    const annotations = get().annotations.map((a) => (a.id === id ? { ...a, ...patch, updatedAt: Date.now() } : a))
    set({ annotations, lastColor: patch.color ?? get().lastColor, lastKind: patch.kind ?? get().lastKind })
    get().scene?.setAnnotations(viewAnnotationsForBook(get().current, annotations))
    const a = annotations.find((x) => x.id === id)
    if (a) await storage.putAnnotation(a)
  },

  async removeMark(id) {
    const { current } = get()
    if (!current) return
    const deletion = storage.deleteAnnotation(id, current.meta.id)
    // Cloud deletes are already in the durable outbox. Local deletes need the IndexedDB commit.
    if (getStorageMode() === 'local' || isLocalBookId(current.meta.id)) {
      try { await deletion } catch {
        if (get().current === current) get().say(t("保存失败，请重试"))
        return
      }
    }
    if (get().current !== current) return
    const { annotations: previous, popover, editingNote } = get()
    const hadNote = !!previous.find((a) => a.id === id)?.note
    const annotations = previous.filter((a) => a.id !== id)
    set({ annotations, popover: popover?.id === id ? null : popover, editingNote: editingNote?.id === id ? null : editingNote })
    get().scene?.setAnnotations(viewAnnotationsForBook(current, annotations))
    await deletion
    if (hadNote && get().current === current) await get().reflowNotes()
  },

  async updateNoteText(id, text) {
    if (get().annotations.find(a => a.id === id)?.note?.text === text) return
    const annotations = get().annotations.map((a) => (a.id === id && a.note ? { ...a, note: { ...a.note, text }, updatedAt: Date.now() } : a))
    set({ annotations })
    get().scene?.setAnnotations(viewAnnotationsForBook(get().current, annotations))
    const a = annotations.find((x) => x.id === id)
    if (a) await storage.putAnnotation(a)
  },

  async updateNoteTextColor(id, color) {
    const existing = get().annotations.find(a => a.id === id)
    const textColor = noteTextColorOf(color)
    if (!existing?.note || noteTextColorOf(existing.note.textColor) === textColor) return
    const note = { ...existing.note }
    if (textColor === 'default') delete note.textColor
    else note.textColor = textColor
    const updated = { ...existing, note, updatedAt: Date.now() }
    const annotations = get().annotations.map(a => a.id === id ? updated : a)
    set({ annotations })
    get().scene?.setAnnotations(viewAnnotationsForBook(get().current, annotations))
    await storage.putAnnotation(updated)
  },

  async updateNoteFont(id, value) {
    const font = noteFontIdOf(value), current = get().current
    noteFontSelections.delete(id)
    const existing = get().annotations.find(a => a.id === id)
    if (!existing?.note || noteFontIdOf(existing.note.font) === font) return
    const request = Symbol()
    noteFontSelections.set(id, request)
    try {
      const { ensureInlineNoteFont } = await import('../book/fonts')
      await ensureInlineNoteFont(font, existing.note.text + (existing.note.tags ?? []).join(' '))
      if (get().current !== current || noteFontSelections.get(id) !== request) return
      // Text and tags may have changed while the font was loading.
      const latest = get().annotations.find(a => a.id === id)
      if (!latest?.note) return
      const note = { ...latest.note }
      if (font === 'inherit') delete note.font
      else note.font = font
      const updated = { ...latest, note, updatedAt: Date.now() }
      const annotations = get().annotations.map(a => a.id === id ? updated : a)
      set({ annotations })
      get().scene?.setAnnotations(viewAnnotationsForBook(current, annotations))
      await storage.putAnnotation(updated)
      if (get().editingNote?.id !== id) await get().reflowNotes(id)
    } catch (error) {
      if (get().current === current && noteFontSelections.get(id) === request) get().say(error instanceof Error ? error.message : t("笔记字体加载失败，请重试。"))
    } finally { if (noteFontSelections.get(id) === request) noteFontSelections.delete(id) }
  },

  async updateNoteTags(id, tags) {
    const clean = sanitizeNoteTags(tags)
    let changed = false
    const annotations = get().annotations.map((a) => {
      if (a.id !== id || !a.note) return a
      const prev = a.note.tags ?? []
      if (prev.length === clean.length && prev.every((tag, i) => tag === clean[i])) return a
      changed = true
      const note = { ...a.note }
      if (clean.length) note.tags = clean
      else delete note.tags
      return { ...a, note, updatedAt: Date.now() }
    })
    if (!changed) return
    set({ annotations })
    get().scene?.setAnnotations(viewAnnotationsForBook(get().current, annotations))
    const a = annotations.find((x) => x.id === id)
    if (a) await storage.putAnnotation(a)
  },

  async reflowNotes(focusNoteId) {
    const { current, scene, annotations, readerFont } = get()
    if (!current || !scene?.pagination || scene.pagination.fixedLayout) return
    const version = ++noteLayoutVersion
    const previous = scene.pagination
    const config = scene.readingLayout(previous.config)
    const viewAnns = viewAnnotationsForBook(current, annotations)
    try {
      const [{ ensureBookFonts }, { paginate }] = await Promise.all([import('../book/fonts'), import('../book/layout')])
      // Body fonts are already loaded for the existing pagination. Only notes can
      // introduce new characters here; avoid scanning the entire book again.
      const noteText = '笔记·续写下你的想法Note continued Write your thoughts' + viewAnns.map(a => a.note ? a.note.text + (a.note.tags ?? []).join('') : '').join('')
      const noteFonts = await ensureBookFonts(readerFont, noteText, viewAnns, undefined, { allowOfflineFallback: true })
      const fonts = [...new Map([...(previous.fonts ?? []), ...noteFonts].map(font => [font.url, font])).values()]
      const pag = await paginate(current.parsed, config, undefined, viewAnns, previous)
      if (version !== noteLayoutVersion || get().current !== current || get().scene !== scene) return
      pag.fonts = fonts
      scene.clearSelection()
      scene.reflow(pag, get().editingNote?.id ?? focusNoteId)
      set({ turned: scene.turnedLeaves, leafCount: scene.leafCount })
      await get().saveReadingProgress()
    } catch (error) {
      if (version === noteLayoutVersion && get().current === current) get().say(error instanceof Error ? error.message : t("Could not lay out notes. Please retry."))
    }
  },

  async editNote(id, anchor) {
    const { annotations, scene, editingNote, popover } = get()
    if (!annotations.some(a => a.id === id && a.note) || editingNote?.id === id) return
    // Cancel an older pending note layout before it can replace the book under
    // this editor. New/changed note content is laid out on Done, not on entry.
    ++noteLayoutVersion
    if (editingNote) void flushAnnotation(editingNote.id)
    let rect = scene?.noteScreenRect(id)
    if (!rect) {
      scene?.revealNote(id)
      rect = scene?.noteScreenRect(id)
    }
    const fallback = anchor ?? popover?.rect ?? { left: window.innerWidth / 2 - 160, top: window.innerHeight / 2 - 80, width: 320, height: 160 }
    set({ popover: null, editingNote: { id, rect: rect ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : fallback } })
  },

  finishNoteEditing: (keepNoteInView = true) => {
    const { editingNote, annotations, scene } = get()
    const id = editingNote?.id
    if (!id) return
    void flushAnnotation(id)
    set({ editingNote: null })
    // Compare with what is on the page, covering both editor entry paths and
    // changes reverted before Done. Unchanged notes retain the book and textures.
    if (scene?.pagination?.noteSignature === noteLayoutSignature(viewAnnotationsForBook(get().current, annotations))) return
    void get().reflowNotes(keepNoteInView ? id : undefined)
  },

  moveNote(id, x, y, rot) {
    const annotations = get().annotations.map((a) => (a.id === id && a.note ? { ...a, note: { ...a.note, x, y, rot }, updatedAt: Date.now() } : a))
    set({ annotations })
    const a = annotations.find((q) => q.id === id)
    if (a) void storage.putAnnotation(a)
  },

  async addNoteToMark(id) {
    const { scene, popover } = get()
    const target = get().annotations.find((a) => a.id === id)
    if (!target || !scene) return
    // A repeated click must reopen the note, never replace a draft with empty text.
    if (target.note) { await get().editNote(id); return }
    const pos = { x: 0, y: 0, rot: 0 }
    const annotations = get().annotations.map((a) => (a.id === id ? { ...a, note: { text: '', textColor: DEFAULT_NOTE_TEXT_COLOR, font: DEFAULT_NOTE_FONT, ...pos }, updatedAt: Date.now() } : a))
    set({ annotations, popover: null })
    scene.setAnnotations(viewAnnotationsForBook(get().current, annotations))
    const a = annotations.find((x) => x.id === id)!
    void get().editNote(id, popover?.rect)
    await storage.putAnnotation(a)
  },

  async removeNote(id) {
    const annotations = get().annotations.map((a) => {
      if (a.id !== id) return a
      const { note: _n, ...rest } = a
      void _n
      return { ...rest, updatedAt: Date.now() }
    })
    set({ annotations, editingNote: null })
    get().scene?.setAnnotations(viewAnnotationsForBook(get().current, annotations))
    const a = annotations.find((x) => x.id === id)
    if (a) await storage.putAnnotation(a)
    await get().reflowNotes()
  },

  startAsk() {
    get().finishNoteEditing(false)
    const { popover, scene, annotations } = get()
    if (!popover) return
    const annotation = popover.kind === 'mark' ? annotations.find(a => a.id === popover.id) : undefined
    const locator = popover.kind === 'mark' ? (scene?.projectedLocatorFor(popover.id!) ?? annotation?.locator) : popover.locator
    const text = popover.kind === 'mark' ? annotation?.quote : popover.text
    if (!locator || !text) return
    scene?.clearSelection()
    scene?.showPseudoSelection(locator)
    set({ ask: { kind: 'passage', locator, text, rect: popover.rect }, popover: null, editingNote: null, panel: 'none', phoneControls: false })
    const room = window.innerWidth - 440
    const over = popover.rect.left + popover.rect.width + 24 - room
    if (over > 0 && window.innerWidth > 900) scene?.nudgePx(-over)
  },

  openAsk() {
    get().finishNoteEditing(false)
    if (!get().current) return
    get().scene?.clearSelection()
    get().scene?.showPseudoSelection(null)
    set({ ask: { kind: 'book' }, popover: null, editingNote: null, panel: 'none', phoneControls: false })
  },

  closeAsk() {
    get().scene?.showPseudoSelection(null)
    set({ ask: null })
  },

  openNotebook(id) {
    get().finishNoteEditing(false)
    if (!get().current) return
    get().closeAsk()
    get().scene?.clearSelection()
    set({ notebookOpen: true, notebookTargetId: id ?? null, popover: null, editingNote: null, panel: 'none', phoneControls: false, immersive: false })
  },

  closeNotebook() {
    set({ notebookOpen: false, notebookTargetId: null })
  },

  say(msg) {
    set({ toast: msg })
    window.clearTimeout(toastTimer)
    toastTimer = window.setTimeout(() => set({ toast: null }), 2600)
  },

  async readAheadTxt(dir) {
    const { current, scene, loading, annotations, readerFont, editingNote } = get()
    const pag = scene?.pagination
    if (!scene || !pag?.chapterWindow || !current?.parsed.textWindow || loading || editingNote) return
    if (readingAhead.get(pag)?.dir === dir) return
    const plan = planReadAhead(pag, scene.turnedLeaves, dir)
    if (!plan) return
    const job = { dir }
    readingAhead.set(pag, job)
    const release = () => { if (readingAhead.get(pag) === job) readingAhead.delete(pag) }
    const version = noteLayoutVersion
    const stale = () => {
      const s = get()
      return job !== readingAhead.get(pag) || version !== noteLayoutVersion || s.current !== current ||
        s.scene !== scene || scene.pagination !== pag || !!s.loading || !!s.editingNote ||
        s.annotations !== annotations || !s.open || scene.viewportNeedsReflow
    }
    // Short chapters may share a time slice. Waiting an entire frame for
    // each one can strand a burst at the window edge despite cheap layout.
    let deadline = 0
    const pause = async () => {
      if (performance.now() >= deadline) {
        await idleChapter()
        deadline = performance.now() + 4
      }
      if (stale()) throw new DOMException('Read ahead cancelled', 'AbortError')
    }
    try {
      await pause()
      const parsed = extendNovel(current.parsed, plan)
      const [{ ensureReaderFont }, { paginate }] = await Promise.all([import('../book/fonts'), import('../book/layout')])
      const { first, last, novel } = current.parsed.textWindow
      const added = novel.parts.slice(dir > 0 ? last + 1 : plan.first, dir > 0 ? plan.last + 1 : first)
      const fonts = await ensureReaderFont(readerFont, added.map(p => p.title + p.body).join(''), { allowOfflineFallback: true })
      if (stale()) return
      const next = await paginate(parsed, pag.config, undefined, annotations, pag, pause)
      next.fonts = [...new Map([...(pag.fonts ?? []), ...fonts].map(f => [f.url, f])).values()]
      const shift = next.chapterFirstPage[plan.anchor] - pag.chapterFirstPage[plan.anchor]
      if (stale() || !planReadAhead(pag, scene.turnedLeaves, dir)) return
      if (scene.slideNovelWindow(next, parsed.chapters, shift)) {
        // Preserve the last reported position, not the destination of the
        // flying leaves. onTurned must still save that destination on landing.
        const reported = get().turned + shift / (scene.phone ? 1 : 2)
        const turned = Math.max(0, Math.min(scene.leafCount - (scene.phone ? 1 : 0), reported))
        set({ current: { ...current, parsed }, turned, leafCount: scene.leafCount })
      }
    } catch {
      // A failed speculative font or chapter load must not interrupt reading.
      // The boundary handler retains its normal on-demand path.
    } finally {
      release()
    }
  },

  async seekTxt(target) {
    const { current, scene, loading, readerFont, quoteFont, annotations } = get()
    if (!current?.parsed.textWindow || !scene?.pagination) return
    // A second explicit destination supersedes a slow font load, but
    // cannot displace opening another book or a settings/note reflow.
    const previous = seekingNovel.get(scene)
    if ((loading && previous !== loading) || (previous && target.join)) return
    const { first, last, novel } = current.parsed.textWindow
    const { chapter, start, join, edgeDirection } = target
    if (!novel.parts[chapter]) return
    // The outer chapters are facing-page buffers. A seek into either one
    // needs its own neighbours, even when part of it is already visible.
    const replace = !!previous || !!join || chapter < first || chapter > last ||
      (chapter === first && first > 0) || (chapter === last && last + 1 < novel.parts.length)
    const turn = edgeDirection ? { direction: edgeDirection, count: NOVEL_EDGE_FAN }
      : join && !scene.phone ? { direction: join.direction, count: 1 } : undefined
    // A physical turn keeps the old spread and controls on screen. Give
    // it its own cancellation token without entering the app's loading UI.
    const pending = replace && !turn ? { progress: 0.3, label: t('正在重新排版…'), delayed: true } : null
    const request = replace ? pending ?? {} : undefined
    if (request) seekingNovel.set(scene, request)
    const version = replace ? ++noteLayoutVersion : noteLayoutVersion
    const stale = () => version !== noteLayoutVersion || seekingNovel.get(scene) !== request || get().loading !== pending ||
      get().current !== current || get().scene !== scene
    set({ panel: 'none', popover: null, phoneControls: false, loading: pending })
    let parsed = current.parsed
    let pag = scene.pagination
    try {
      if (replace) {
        scene.suspendInteraction(true)
        parsed = parseNovel(novel, chapter, join, current.parsed,
          turn && { ...turn, counts: pag.novelIndex?.counts })
        parsed.meta = current.parsed.meta
        parsed.cover = current.parsed.cover
        const [{ ensureBookFonts }, { paginate }] = await Promise.all([import('../book/fonts'), import('../book/layout')])
        if (stale()) return
        const fonts = await ensureBookFonts(readerFont, bookAndNoteText(parsed, annotations), annotations,
          { id: quoteFont, book: parsed }, { allowOfflineFallback: true })
        if (stale()) return
        pag = await paginate(parsed, scene.readingLayout(pag.config), undefined, annotations, pag)
        if (stale()) return
        pag.fonts = fonts
      }
      // Continuation pages of an inline note can share one source offset.
      // Honour the previewed page only while the layout still matches it.
      const preview = target.localPage === undefined ? undefined : pag.pages[pag.chapterFirstPage[chapter] + target.localPage]
      const index = join?.edge === 'last' ? pag.pages.findLastIndex(p => !p.special && p.chapter === chapter)
        : preview && !preview.special && preview.chapter === chapter && preview.start === start
          ? preview.index : pag.pageForOffset(chapter, start)
      if (index < 0) throw Error(t('未找到目标章节'))
      // An automatic backward turn lands on the right page. Save the start
      // of the spread, but keep explicit TOC and bookmark offsets exact.
      const left = !scene.phone && index % 2 === 0 ? pag.pages[index - 1] : undefined
      const page = left && !left.special ? left : pag.pages[index]
      const anchor = join ? { chapter: page.chapter, start: page.start } : { chapter, start }
      scene.seekTextPage(index, anchor, replace ? { pag, chapters: parsed.chapters } : undefined, turn)
      set({ current: replace ? { ...current, parsed } : current, turned: scene.turnedLeaves,
        leafCount: scene.leafCount, open: true, loading: null })
      const length = parsed.chapters[chapter].textLength
      if (!join && !edgeDirection && start > 0 && start < length) {
        scene.revealLocator({ chapter, start, end: Math.min(start + 12, length) })
      }
      void get().saveReadingProgress().catch(() => undefined)
    } catch (error) {
      if (!stale()) get().say(error instanceof Error ? error.message : t('无法打开目标章节'))
    } finally {
      if (request && seekingNovel.get(scene) === request) {
        seekingNovel.delete(scene)
        if (get().scene === scene && (!get().loading || get().loading === pending)) scene.suspendInteraction(false)
        if (pending && get().loading === pending) set({ loading: null })
      }
    }
  },

  goToToc(chapter, block) {
    get().finishNoteEditing(false)
    const { scene, current } = get()
    if (!scene || !current) return
    const pag = scene.pagination
    if (!pag) return
    const ch = current.parsed.chapters[chapter]
    const offset = block !== undefined ? ch.blocks[block]?.start ?? 0 : 0
    if (current.parsed.textWindow) return get().seekTxt({ chapter, start: offset })
    const page = pag.pageForOffset(chapter, offset)
    scene.goToLeaf(scene.pageToLeafTurned(page))
    set({ panel: 'none' })
  },

  revealAnnotation(annotation) {
    get().finishNoteEditing(false)
    const { scene, current } = get()
    if (!scene || !current) return
    if (current.parsed.textWindow) return get().seekTxt({ ...annotation.locator })
    // 1. Prefer the active view's already-projected locator (works for EPUB, same-mode PDF, and bridged PDF).
    const projected = scene.projectedLocatorFor(annotation.id)
    if (projected) {
      scene.revealLocator(projected)
      return
    }
    if (current.meta.format === 'pdf') {
      if (current.readingMode === 'original' || scene.pagination?.fixedLayout) {
        if (annotation.locator.mode !== 'reflow') {
          scene.revealLocator(annotation.locator)
          return
        }
        if (annotation.locator.pdfPage) {
          scene.revealPdfPageAnnotation(annotation.locator.pdfPage, annotation.id)
          return
        }
      } else {
        const bridged = projectAnnotationsForReflow([annotation], current.parsed)[0]
        if (bridged) {
          scene.revealLocator(bridged.locator)
          return
        }
        if (annotation.locator.pdfPage) {
          for (const ch of current.parsed.chapters) {
            const blk = ch.blocks.find((b) => (b.sourcePage ?? 0) >= annotation.locator.pdfPage!)
            if (blk) {
              scene.revealLocator({
                chapter: ch.index,
                start: blk.start,
                end: blk.start + Math.max(1, Math.min(blk.text.length, 40)),
              })
              return
            }
          }
        }
      }
    }
    scene.revealLocator(annotation.locator)
  },
}))

export function colorOf(c: MarkColor) {
  return MARK_COLORS[c]
}

if (typeof window !== 'undefined') {
  setReadingStatsListener(({ month }) => {
    if (month !== localMonthKey()) return
    const st = useReader.getState()
    if (st.session.status === 'local' || getStorageMode() !== 'api') {
      useReader.setState({ readingStatsSummary: readLocalReadingSummary(month) })
    } else if (!st.current) {
      void st.refreshReadingStatsSummary()
    }
  })
  subscribeCloudOfflineCache(() => {
    void useReader.getState().refreshOfflineBooks()
  })
  subscribePendingCloudSync(() => {
    void getPendingCloudSyncCount().then((pendingSyncCount) => {
      if (useReader.getState().pendingSyncCount !== pendingSyncCount) {
        useReader.setState({ pendingSyncCount })
      }
    }).catch(() => undefined)
  })
  window.addEventListener('offline', () => {
    useReader.setState({ online: false })
  })
  window.addEventListener('online', () => {
    useReader.setState({ online: true })
    const state = useReader.getState()
    if (state.session.status !== 'user' || getStorageMode() !== 'api' || reconnecting) return
    reconnecting = true
    const currentUserId = state.session.user.id
    void (async () => {
      try {
        const before = await getPendingCloudSyncCount()
        const user = await authApi.me(AbortSignal.timeout(8000))
        if (user.id !== currentUserId) {
          await useReader.getState().loggedIn(user)
          return
        }
        saveOfflineUser(user)
        setCloudUserId(user.id)
        await replayCloudStorage()
        await drainPendingReadingEvents(user.id)
        const after = await getPendingCloudSyncCount()
        await useReader.getState().refreshOfflineBooks()
        void useReader.getState().refreshLibrary()
        void useReader.getState().refreshBilling()
        void useReader.getState().refreshReadingStatsSummary()
        if (before > 0 && after < before) {
          useReader.getState().say(t("已恢复联网，离线更改已同步"))
        }
      } catch (err) {
        if (err instanceof ApiError && (err.status === 401 || err.code === 'terms_required')) {
          clearOfflineUser()
          useReader.getState().say(t("登录已过期，重新登录后将自动同步离线更改"))
          void useReader.getState().setShowLogin(true)
        }
      } finally {
        reconnecting = false
      }
    })()
  })
}
