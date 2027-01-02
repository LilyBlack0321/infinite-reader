import { DeskView, type CanvasSceneHandlers } from './DeskView'
import { PdfScanNotice } from './PdfControls'
import { Toolbar } from './Toolbar'
import { PhoneBookmark } from './PhoneBookmark'
import { LibraryDrawer, TocDrawer } from './Drawers'
import { MarkPopover, NoteEditor, SelectionPopover } from './Popovers'
import { AskPanel } from './AskPanel'
import { CanvasCommandPopover } from './CanvasCommandPopover'
import { TranslatePopover, type TranslateTarget } from './TranslatePopover'
import type { Annotation, Locator } from '../book/annotations'
import { storage } from '../storage'
import { useScreenWakeLock } from './useScreenWakeLock'
import { useReadingStatsTracker } from '../readingStats/runtime'
import { flushStorage, isLocalBookId } from '../storage'
import { getStorageMode } from '../storage/mode'
import { useReader } from '../store/useReader'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AtlasDockHandle } from './AtlasDock'
import { TextAtlasDialog } from './TextAtlasDialog'
import { mergeTextLocators, TEXT_ATLAS_MAX_CHARS, type TextAtlasLocator, type TextAtlasResult } from '../../../shared/textAtlas'
import { canvasItemToMarkdown, canvasKindLabel, isMermaidFallbackScene, type CanvasAnchor, type CanvasCardKind, type CanvasCitation, type CanvasItem, type CanvasSceneData, type CanvasSide, type CanvasSpec } from '../../../shared/canvas'
import { canvasApi, type CanvasRunEvent } from '../api/canvas'
import { readCachedCanvasItems, writeCachedCanvasItems } from '../api/canvasCache'
import { journalsApi, JournalConflictError } from '../api/journals'
import { readCachedJournals, writeCachedJournals } from '../api/journalCache'
import { countJournalWords, journalThreadId, sanitizeJournalTags, type ReadingJournal } from '../../../shared/journal'
import type { JournalDraftInput, JournalSaveStatus } from './ReadingNotebook'
import { isDshLocalAiEnabled } from '../embed'
import { bakeCanvasCardTexture, compileMermaidSceneInBrowser } from '../engine/excalidrawLoader'
import { webSourceUrl } from '../../../shared/citations'
import { copyTextToClipboard } from '../book/passageAnchor'
import { pathForCrossBookCitation } from '../route/passage'
import { askReadingPosition } from './askReadingPosition'
import { citationLocator, isSameBookCitation } from './citationTarget'
import { t } from '../i18n'
import './canvas.css'

const ExcalidrawCardEditor = lazy(() => import('./ExcalidrawCardEditor'))
const ReadingNotebook = lazy(() => import('./ReadingNotebook'))

function toolStatusLabel(name: string): string {
  switch (name) {
    case 'get_book_outline': return t('正在查阅全书目录…')
    case 'search_book': return t('正在检索全书相关段落…')
    case 'read_book_passage': return t('正在精读原文细节…')
    case 'get_reading_notes': return t('正在读取你的笔记…')
    case 'canvas_draw_table': return t('正在绘制手写表格…')
    case 'canvas_draw_timeline': return t('正在绘制手写时间轴…')
    case 'canvas_draw_diagram': return t('正在绘制手写关系图…')
    case 'canvas_draw_note': return t('正在绘制读书要点卡…')
    case 'canvas_draw_matrix': return t('正在绘制四象限矩阵…')
    case 'canvas_draw_cycle': return t('正在绘制循环图…')
    case 'canvas_draw_bar_chart': return t('正在绘制对比柱状图…')
    case 'canvas_draw_venn': return t('正在绘制概念交集图…')
    case 'canvas_draw_mermaid': return t('正在生成 Mermaid 图表…')
    case 'canvas_draw_scene': return t('正在编排自由图解…')
    default: return t('Agent 正在思考…')
  }
}

interface CommandTarget {
  owner: string
  rect: { left: number; top: number; width: number; height: number }
  annotationId: string | null
  anchor: CanvasAnchor
  existingItemId?: string
}

/** Loaded on the first book open, never needed to browse the shelf. */
export default function ReaderWorkspace() {
  const panel = useReader(s => s.panel)
  const session = useReader(s => s.session)
  const current = useReader(s => s.current)
  const immersive = useReader(s => s.immersive)
  const loading = useReader(s => s.loading)
  const showLogin = useReader(s => s.showLogin)
  const screenAwakeMinutes = useReader(s => s.screenAwakeMinutes)
  const scene = useReader(s => s.scene)
  useScreenWakeLock(!!current && !loading && !showLogin, screenAwakeMinutes)
  const readingActive = !!current && !loading && !showLogin
  const isLocalCurrent = !current || isLocalBookId(current.meta.id) || session.status !== 'user'
  useReadingStatsTracker({
    active: readingActive,
    bookId: current?.meta.id ?? null,
    bookTitle: current?.meta.title ?? '',
    isLocal: isLocalCurrent,
    userId: session.status === 'user' ? session.user.id : null,
  })
  const owner = `${current?.meta.id ?? ''}:${session.status === 'user' ? session.user.id : session.status}`
  const canUseCanvas = !!current?.meta.status && session.status === 'user' && getStorageMode() === 'api'
  const canSyncJournals = canUseCanvas
  const notebookOpen = useReader(s => s.notebookOpen)
  const notebookTargetId = useReader(s => s.notebookTargetId)
  const openNotebook = useReader(s => s.openNotebook)
  const closeNotebook = useReader(s => s.closeNotebook)
  const [journalState, setJournalState] = useState<{ owner: string; items: ReadingJournal[] }>({ owner: '', items: [] })
  const [journalSaveStatus, setJournalSaveStatus] = useState<JournalSaveStatus>('idle')
  const [conflictJournal, setConflictJournal] = useState<{ owner: string; journal: ReadingJournal; pendingPatch: { title: string; contentMd: string; tags: string[] } } | null>(null)
  const journalItems = useMemo(() => (journalState.owner === owner ? journalState.items : []), [journalState, owner])
  const [textMap, setTextMap] = useState<{ owner: string; text: string; locator?: TextAtlasLocator } | null>(null)
  const [savedTextMap, setSavedTextMap] = useState<{ owner: string; results: TextAtlasResult[] } | null>(null)
  const [excluded, setExcluded] = useState<{ owner: string; ids: string[] } | null>(null)
  const [canvasState, setCanvasState] = useState<{ owner: string; items: CanvasItem[] }>({ owner: '', items: [] })
  const [canvasLabels, setCanvasLabels] = useState<Record<string, string>>({})
  const [commandTarget, setCommandTarget] = useState<CommandTarget | null>(null)
  const [translateTarget, setTranslateTarget] = useState<(TranslateTarget & { owner: string; locator?: Locator }) | null>(null)
  const [editingCanvasId, setEditingCanvasId] = useState<string | null>(null)
  const [mobileSheetOpen, setMobileSheetOpen] = useState(false)
  const canvasAborts = useRef<Map<string, AbortController>>(new Map())
  const mermaidUpgrades = useRef<Map<string, string>>(new Map())
  const canvasHandlersRef = useRef<CanvasSceneHandlers | null>(null)
  const atlasDock = useRef<AtlasDockHandle>(null)
  const canvasItems = useMemo(() => (canvasState.owner === owner ? canvasState.items : []), [canvasState, owner])
  const excludedPlaceIds = excluded?.owner === owner ? excluded.ids : undefined
  const isCurrentOwner = () => {
    const state = useReader.getState()
    return state.current?.meta.id === current?.meta.id && state.session.status === 'user' && session.status === 'user' && state.session.user.id === session.user.id
  }

  // Load cached cards immediately (offline-safe), sync cloud list, and recover any running tasks.
  useEffect(() => {
    if (!canUseCanvas || !current) return
    const ctl = new AbortController()
    const targetOwner = owner
    const bookId = current.meta.id
    const aborts = canvasAborts.current

    const applyStream = async (item: CanvasItem, stream: AsyncGenerator<CanvasRunEvent>, itemCtl: AbortController) => {
      let cur = item
      let drew = false
      try {
        for await (const ev of stream) {
          if (itemCtl.signal.aborted) break
          if (ev.type === 'tool') {
            setCanvasLabels((prev) => ({ ...prev, [cur.id]: toolStatusLabel(ev.name) }))
          } else if (ev.type === 'canvas_card') {
            drew = true
            cur = {
              ...cur,
              title: ev.spec.title,
              cardKind: ev.spec.kind,
              spec: ev.spec,
              scene: ev.scene,
              citations: ev.citations,
              status: 'ready',
              error: null,
              userEdited: false,
              updatedAt: Date.now(),
            }
            setCanvasState((prev) => {
              const list = prev.owner === targetOwner ? prev.items : []
              return { owner: targetOwner, items: list.some((x) => x.id === cur.id) ? list.map((x) => (x.id === cur.id ? cur : x)) : [...list, cur] }
            })
          } else if (ev.type === 'error') {
            throw new Error(ev.message)
          }
        }
        if (!drew && !cur.scene) {
          setCanvasState((prev) => prev.owner !== targetOwner ? prev : {
            owner: targetOwner,
            items: prev.items.map((x) => (x.id === cur.id ? { ...x, status: 'failed', error: t('Agent 未生成图形，请换个指令重试。') } : x)),
          })
        }
      } catch (err) {
        if (!itemCtl.signal.aborted) {
          const msg = err instanceof Error ? err.message : t('画布生成失败')
          setCanvasState((prev) => prev.owner !== targetOwner ? prev : {
            owner: targetOwner,
            items: prev.items.map((x) => (x.id === cur.id ? (cur.scene ? { ...x, status: 'ready', error: null } : { ...x, status: 'failed', error: msg }) : x)),
          })
        }
      } finally {
        if (aborts.get(cur.id) === itemCtl) aborts.delete(cur.id)
      }
    }

    void readCachedCanvasItems(targetOwner).then((cached) => {
      if (!ctl.signal.aborted && cached?.length) {
        setCanvasState((prev) => (prev.owner === targetOwner && prev.items.length ? prev : { owner: targetOwner, items: cached }))
      }
    })

    void canvasApi.list(bookId, ctl.signal)
      .then((items) => {
        if (ctl.signal.aborted) return
        setCanvasState({ owner: targetOwner, items })
        void writeCachedCanvasItems(targetOwner, items)
        for (const it of items) {
          if (it.status !== 'running' || aborts.has(it.id)) continue
          void canvasApi.status(bookId, it.id, ctl.signal).then(({ item: fresh, pending }) => {
            if (ctl.signal.aborted) return
            setCanvasState((prev) => prev.owner !== targetOwner ? prev : {
              owner: targetOwner,
              items: prev.items.map((x) => (x.id === fresh.id ? fresh : x)),
            })
            if (pending && !aborts.has(fresh.id)) {
              const itemCtl = new AbortController()
              aborts.set(fresh.id, itemCtl)
              setCanvasLabels((prev) => ({ ...prev, [fresh.id]: t('正在恢复生成进度…') }))
              void applyStream(fresh, canvasApi.stream(bookId, fresh.id, pending.operationId, itemCtl.signal), itemCtl)
            }
          }).catch(() => undefined)
        }
      })
      .catch(() => { /* Offline or unmigrated backend: cached items remain visible. */ })

    return () => {
      ctl.abort()
      for (const ac of aborts.values()) ac.abort()
      aborts.clear()
    }
  }, [canUseCanvas, current, owner])

  // Persist local IndexedDB snapshot whenever the book's canvas items change.
  useEffect(() => {
    if (!canUseCanvas || canvasState.owner !== owner) return
    void writeCachedCanvasItems(owner, canvasState.items)
  }, [canUseCanvas, canvasState, owner])

  // Load standalone reading journals (IndexedDB immediately for local & offline use, then cloud sync when enabled).
  useEffect(() => {
    if (!current) return
    const ctl = new AbortController()
    const targetOwner = owner
    const bookId = current.meta.id

    void readCachedJournals(targetOwner).then((cached) => {
      if (ctl.signal.aborted) return
      const items = cached ?? []
      setJournalState((prev) => (prev.owner === targetOwner && prev.items.length ? prev : { owner: targetOwner, items }))
      useReader.setState({ notebookCount: items.length })
    })

    if (canSyncJournals) {
      void journalsApi.list(bookId, ctl.signal)
        .then((items) => {
          if (ctl.signal.aborted) return
          setJournalState({ owner: targetOwner, items })
          useReader.setState({ notebookCount: items.length })
          void writeCachedJournals(targetOwner, items)
        })
        .catch(() => { /* Keep cached journals visible when offline or unmigrated. */ })
    }

    return () => {
      ctl.abort()
    }
  }, [canSyncJournals, current, owner])

  const persistJournalList = useCallback((targetOwner: string, items: ReadingJournal[]) => {
    const sorted = [...items].sort((a, b) => b.updatedAt - a.updatedAt)
    setJournalState({ owner: targetOwner, items: sorted })
    useReader.setState({ notebookCount: sorted.length })
    void writeCachedJournals(targetOwner, sorted)
  }, [])

  const createJournal = useCallback(async (draft: JournalDraftInput): Promise<ReadingJournal | null> => {
    if (!current) return null
    const targetOwner = owner
    const nowTs = Date.now()
    const localItem: ReadingJournal = {
      id: draft.id,
      bookId: current.meta.id,
      title: draft.title.trim(),
      contentMd: draft.contentMd,
      tags: sanitizeJournalTags(draft.tags),
      wordCount: countJournalWords(draft.contentMd),
      agentThreadId: journalThreadId(draft.id),
      createdAt: nowTs,
      updatedAt: nowTs,
    }
    const existing = journalState.owner === targetOwner ? journalState.items : []
    persistJournalList(targetOwner, [localItem, ...existing.filter((x) => x.id !== localItem.id)])
    if (!canSyncJournals) {
      setJournalSaveStatus('local')
      return localItem
    }
    setJournalSaveStatus('saving')
    try {
      const saved = await journalsApi.create(current.meta.id, draft)
      setJournalState((prev) => {
        if (prev.owner !== targetOwner) return prev
        const next = [saved, ...prev.items.filter((x) => x.id !== saved.id)].sort((a, b) => b.updatedAt - a.updatedAt)
        void writeCachedJournals(targetOwner, next)
        useReader.setState({ notebookCount: next.length })
        return { owner: targetOwner, items: next }
      })
      setJournalSaveStatus('saved')
      return saved
    } catch {
      setJournalSaveStatus('local')
      return localItem
    }
  }, [canSyncJournals, current, journalState, owner, persistJournalList])

  const saveJournal = useCallback(async (
    journal: ReadingJournal,
    patch: { title: string; contentMd: string; tags: string[] },
  ): Promise<ReadingJournal | null> => {
    if (!current) return null
    const targetOwner = owner
    const cleanTags = sanitizeJournalTags(patch.tags)
    const optimistic: ReadingJournal = {
      ...journal,
      title: patch.title.trim(),
      contentMd: patch.contentMd,
      tags: cleanTags,
      wordCount: countJournalWords(patch.contentMd),
      updatedAt: Math.max(Date.now(), journal.updatedAt + 1),
    }
    const currentItems = journalState.owner === targetOwner ? journalState.items : []
    persistJournalList(targetOwner, currentItems.map((x) => (x.id === journal.id ? optimistic : x)))
    if (!canSyncJournals) {
      setJournalSaveStatus('local')
      return optimistic
    }
    setJournalSaveStatus('saving')
    try {
      const saved = await journalsApi.patch(current.meta.id, journal.id, {
        title: optimistic.title,
        contentMd: optimistic.contentMd,
        tags: cleanTags,
        expectedUpdatedAt: journal.updatedAt,
      })
      setJournalState((prev) => {
        if (prev.owner !== targetOwner) return prev
        const next = prev.items.map((x) => (x.id === saved.id ? saved : x)).sort((a, b) => b.updatedAt - a.updatedAt)
        void writeCachedJournals(targetOwner, next)
        return { owner: targetOwner, items: next }
      })
      setConflictJournal((prev) => (prev?.owner === targetOwner && prev.journal.id === journal.id ? null : prev))
      setJournalSaveStatus('saved')
      return saved
    } catch (err) {
      if (err instanceof JournalConflictError) {
        setConflictJournal({ owner: targetOwner, journal: err.serverJournal, pendingPatch: patch })
        setJournalSaveStatus('conflict')
        return null
      }
      setJournalSaveStatus('local')
      return optimistic
    }
  }, [canSyncJournals, current, journalState, owner, persistJournalList])

  const deleteJournal = useCallback(async (id: string) => {
    if (!current) return
    const targetOwner = owner
    const currentItems = journalState.owner === targetOwner ? journalState.items : []
    persistJournalList(targetOwner, currentItems.filter((x) => x.id !== id))
    setConflictJournal((prev) => (prev?.owner === targetOwner && prev.journal.id === id ? null : prev))
    if (canSyncJournals) {
      await journalsApi.remove(current.meta.id, id).catch(() => undefined)
    }
  }, [canSyncJournals, current, journalState, owner, persistJournalList])

  const resolveJournalConflict = useCallback(async (choice: 'reload' | 'overwrite') => {
    if (!current || !conflictJournal || conflictJournal.owner !== owner) return
    const { journal: serverJournal, pendingPatch } = conflictJournal
    const targetOwner = owner
    if (choice === 'reload') {
      const currentItems = journalState.owner === targetOwner ? journalState.items : []
      persistJournalList(targetOwner, currentItems.map((x) => (x.id === serverJournal.id ? serverJournal : x)))
      setConflictJournal(null)
      setJournalSaveStatus('saved')
      return
    }
    setJournalSaveStatus('saving')
    try {
      const saved = await journalsApi.patch(current.meta.id, serverJournal.id, {
        title: pendingPatch.title.trim(),
        contentMd: pendingPatch.contentMd,
        tags: sanitizeJournalTags(pendingPatch.tags),
        expectedUpdatedAt: serverJournal.updatedAt,
      })
      const currentItems = journalState.owner === targetOwner ? journalState.items : []
      persistJournalList(targetOwner, currentItems.map((x) => (x.id === saved.id ? saved : x)))
      setConflictJournal(null)
      setJournalSaveStatus('saved')
    } catch {
      setJournalSaveStatus('error')
    }
  }, [conflictJournal, current, journalState, owner, persistJournalList])

  // Push live canvas items & status labels into ReaderScene (Three.js desk cards).
  useEffect(() => {
    scene?.setCanvasItems(canvasItems, canvasLabels)
  }, [scene, canvasItems, canvasLabels])

  // Upgrade L2 Mermaid placeholder cards into native handwritten Excalidraw elements client-side.
  useEffect(() => {
    if (!canUseCanvas || !current) return
    const bookId = current.meta.id
    const targetOwner = owner
    for (const item of canvasItems) {
      if (item.status !== 'ready' || item.userEdited || item.spec?.kind !== 'mermaid') continue
      if (!isMermaidFallbackScene(item.scene)) continue
      const source = item.spec.source
      if (mermaidUpgrades.current.get(item.id) === source) continue
      mermaidUpgrades.current.set(item.id, source)
      void compileMermaidSceneInBrowser(item.spec)
        .then(async (upgradedScene) => {
          setCanvasState((prev) => prev.owner !== targetOwner ? prev : {
            owner: targetOwner,
            items: prev.items.map((x) => (x.id === item.id ? { ...x, scene: upgradedScene, updatedAt: Date.now() } : x)),
          })
          await canvasApi.patch(bookId, item.id, { scene: upgradedScene, userEdited: false }).catch(() => undefined)
        })
        .catch(() => { /* Keep the readable fallback card if Mermaid syntax cannot be converted. */ })
    }
  }, [canUseCanvas, current, owner, canvasItems])

  const upsertCanvasItem = useCallback((targetOwner: string, item: CanvasItem) => {
    setCanvasState((prev) => {
      const list = prev.owner === targetOwner ? prev.items : []
      const idx = list.findIndex((x) => x.id === item.id)
      const next = idx >= 0 ? list.map((x) => (x.id === item.id ? item : x)) : [...list, item]
      return { owner: targetOwner, items: next }
    })
  }, [])

  const patchLocalItem = useCallback((targetOwner: string, id: string, patch: Partial<CanvasItem>) => {
    setCanvasState((prev) => {
      if (prev.owner !== targetOwner) return prev
      return { owner: targetOwner, items: prev.items.map((x) => (x.id === id ? { ...x, ...patch } : x)) }
    })
  }, [])

  const openCanvasForSelection = async () => {
    const st = useReader.getState()
    if (!canUseCanvas || !current) {
      st.say(t('请登录并打开已上传的书籍，再使用 Agent 指令绘制画布。'))
      return
    }
    const pop = st.popover
    if (!pop || pop.kind !== 'selection' || !pop.locator || !pop.text?.trim()) return
    const beforeIds = new Set(st.annotations.map((a) => a.id))
    const quote = pop.text.trim()
    const rect = { ...pop.rect }
    await st.mark(st.lastKind, st.lastColor, false)
    const created = useReader.getState().annotations.find((a) => !beforeIds.has(a.id))
    if (!created) return
    void flushStorage().catch(() => undefined)
    setCommandTarget({
      owner,
      rect,
      annotationId: created.id,
      anchor: { ...created.locator, quote: created.quote || quote },
    })
  }

  const openCanvasForMark = (markId: string) => {
    const st = useReader.getState()
    if (!canUseCanvas || !current) {
      st.say(t('请登录并打开已上传的书籍，再使用 Agent 指令绘制画布。'))
      return
    }
    const a = st.annotations.find((x) => x.id === markId)
    const pop = st.popover
    if (!a || !pop) return
    const rect = { ...pop.rect }
    st.setPopover(null)
    setCommandTarget({
      owner,
      rect,
      annotationId: a.id,
      anchor: { ...a.locator, quote: a.quote },
    })
  }

  const runCanvasCommand = async (instruction: string, preferredKind: CanvasCardKind) => {
    const target = commandTarget
    if (!target || !current || target.owner !== owner) return
    const st = useReader.getState()
    if (!isDshLocalAiEnabled() && st.billing?.mode === 'enforce' && !st.billing.canUseAi) {
      setCommandTarget(null)
      st.openBilling({ tab: st.billing.plan === 'pro' ? 'topup' : 'plans', notice: t('Canvas Agent requires a Pro subscription or Credits.') })
      return
    }
    const bookId = current.meta.id
    const targetOwner = owner
    setCommandTarget(null)

    let item: CanvasItem
    const existing = target.existingItemId ? canvasItems.find((x) => x.id === target.existingItemId) : undefined
    try {
      if (existing) {
        item = { ...existing, status: 'running', error: null, updatedAt: Date.now() }
        upsertCanvasItem(targetOwner, item)
      } else {
        const placement = scene?.suggestCanvasPlacement(target.anchor) ?? { side: 'right' as CanvasSide, offsetX: 0.9, offsetY: 0, rotation: 0, z: 1 }
        item = await canvasApi.create(bookId, {
          annotationId: target.annotationId,
          anchor: target.anchor,
          title: instruction.slice(0, 48),
          cardKind: preferredKind,
          ...placement,
          status: 'running',
        })
        upsertCanvasItem(targetOwner, item)
      }
    } catch (err) {
      st.say(err instanceof Error ? err.message : t('无法创建画布纸卡'))
      return
    }

    setCanvasLabels((prev) => ({ ...prev, [item.id]: t('Agent 正在思考…') }))
    if (scene && !scene.phone) {
      requestAnimationFrame(() => scene.frameCanvasCard(item.id))
    } else {
      setMobileSheetOpen(true)
    }

    canvasAborts.current.get(item.id)?.abort()
    const ctl = new AbortController()
    canvasAborts.current.set(item.id, ctl)
    const chapter = current.parsed.chapters[target.anchor.chapter]
    const chapterText = chapter ? chapter.blocks.map((b) => b.text).join('\n') : ''
    const readingPosition = askReadingPosition(current.parsed.chapters, undefined, target.anchor)
    let drew = false
    try {
      for await (const ev of canvasApi.run(bookId, item.id, {
        instruction,
        preferredKind,
        selection: {
          text: target.anchor.quote,
          chapterTitle: chapter?.title ?? undefined,
          anchor: target.anchor as unknown as Record<string, unknown>,
        },
        context: chapterText ? {
          before: chapterText.slice(Math.max(0, target.anchor.start - 450), target.anchor.start),
          after: chapterText.slice(target.anchor.end, target.anchor.end + 450),
          chapterTitle: chapter?.title ?? undefined,
        } : undefined,
        readingPosition,
      }, ctl.signal)) {
        if (ctl.signal.aborted) break
        if (ev.type === 'tool') {
          setCanvasLabels((prev) => ({ ...prev, [item.id]: toolStatusLabel(ev.name) }))
        } else if (ev.type === 'canvas_card') {
          drew = true
          const updated: CanvasItem = {
            ...item,
            title: ev.spec.title,
            cardKind: ev.spec.kind,
            spec: ev.spec,
            scene: ev.scene,
            citations: ev.citations,
            status: 'ready',
            error: null,
            userEdited: false,
            updatedAt: Date.now(),
          }
          item = updated
          upsertCanvasItem(targetOwner, updated)
          if (scene && !scene.phone) {
            requestAnimationFrame(() => scene.frameCanvasCard(updated.id))
          }
        } else if (ev.type === 'error') {
          throw new Error(ev.message)
        }
      }
      if (!drew && !item.scene) {
        patchLocalItem(targetOwner, item.id, { status: 'failed', error: t('Agent 未生成图形，请换个指令重试。') })
      } else if (drew) {
        st.say(t('已在书桌绘制「{0}」', item.title || canvasKindLabel(item.cardKind)))
      }
    } catch (err) {
      if (!ctl.signal.aborted) {
        const msg = err instanceof Error ? err.message : t('画布生成失败')
        if (item.scene) {
          patchLocalItem(targetOwner, item.id, { status: 'ready', error: null })
          st.say(msg)
        } else {
          patchLocalItem(targetOwner, item.id, { status: 'failed', error: msg })
        }
      }
    } finally {
      if (canvasAborts.current.get(item.id) === ctl) canvasAborts.current.delete(item.id)
      void st.refreshBilling()
    }
  }

  const jumpToCitation = useCallback((cite: CanvasCitation): boolean => {
    const st = useReader.getState()
    if (!current || !scene) return false
    if (cite.kind === 'web') {
      const safe = cite.url ? webSourceUrl(cite.url) : null
      if (safe) window.open(safe, '_blank', 'noopener,noreferrer')
      return false
    }
    const bookCite = {
      kind: 'book' as const,
      n: cite.n,
      bookId: cite.bookId ?? current.meta.id,
      bookTitle: cite.bookTitle ?? current.meta.title,
      chunkId: '',
      ordinal: 0,
      chapterIndex: cite.chapterIndex ?? 0,
      chapterTitle: cite.chapterTitle ?? null,
      chapterHref: cite.chapterHref ?? null,
      charStart: cite.charStart ?? 0,
      charEnd: cite.charEnd ?? 0,
      snippet: cite.snippet ?? '',
      score: 1,
    }
    if (!isSameBookCitation(bookCite, current.meta.id) && bookCite.bookId) {
      const href = pathForCrossBookCitation(bookCite.bookId, bookCite)
      if (href) window.open(href, '_blank', 'noopener,noreferrer')
      return false
    }
    const loc = citationLocator(bookCite, current.parsed.chapters, current.meta.id)
    if (loc) {
      scene.resetView()
      scene.revealLocator(loc, editingCanvasId ? { suppressProgress: true } : undefined)
      return true
    }
    st.say(t('无法在当前版本定位该引用段落'))
    return false
  }, [current, scene, editingCanvasId])

  const copyCardMarkdown = useCallback((item: CanvasItem) => {
    const md = canvasItemToMarkdown(item)
    void copyTextToClipboard(md).then((ok) => {
      useReader.getState().say(t(ok ? '已复制为 Markdown' : '复制失败，请重试'))
    })
  }, [])

  const exportCardPng = useCallback(async (item: CanvasItem) => {
    const st = useReader.getState()
    if (!item.scene) {
      st.say(t('纸卡尚未生成完成'))
      return
    }
    try {
      const canvas = await bakeCanvasCardTexture(item.scene, 2.5)
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
      if (!blob) throw new Error('PNG export failed')
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      const safeName = (item.title || 'canvas-card').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60)
      a.href = url
      a.download = `${safeName}.png`
      a.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      st.say(t('已导出 PNG 图片'))
    } catch {
      st.say(t('导出 PNG 失败，请重试'))
    }
  }, [])

  const jumpToCard = useCallback((item: CanvasItem) => {
    if (!scene) return
    scene.revealLocator(item.anchor)
    if (!scene.phone) {
      window.setTimeout(() => scene.frameCanvasCard(item.id), 450)
    } else {
      setMobileSheetOpen(true)
    }
  }, [scene])

  useEffect(() => {
    canvasHandlersRef.current = {
      onMoved(id, side: CanvasSide, offsetX, offsetY, rotation) {
        if (!current) return
        patchLocalItem(owner, id, { side, offsetX, offsetY, rotation, updatedAt: Date.now() })
        void canvasApi.patch(current.meta.id, id, { side, offsetX, offsetY, rotation }).catch(() => undefined)
      },
      onEdit(id) {
        if (useReader.getState().immersive) useReader.getState().setImmersive(false)
        setEditingCanvasId(id)
      },
      onCommand(id) {
        const item = canvasItems.find((x) => x.id === id)
        if (!item) return
        if (useReader.getState().immersive) useReader.getState().setImmersive(false)
        const rect = scene?.canvasCardScreenRect(id) ?? new DOMRect(window.innerWidth / 2, window.innerHeight / 2, 1, 1)
        setCommandTarget({
          owner,
          rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
          annotationId: item.annotationId,
          anchor: item.anchor,
          existingItemId: item.id,
        })
      },
      onPin(id) {
        if (!current) return
        const item = canvasItems.find((x) => x.id === id)
        if (!item) return
        const next = !item.pinned
        patchLocalItem(owner, id, { pinned: next, updatedAt: Date.now() })
        void canvasApi.patch(current.meta.id, id, { pinned: next }).catch(() => undefined)
        useReader.getState().say(next ? t('已钉住纸卡，跨页常驻桌面') : t('已取消钉住，仅在所属页显示'))
      },
      onCollapse(id) {
        if (!current) return
        const item = canvasItems.find((x) => x.id === id)
        if (!item) return
        const next = !item.collapsed
        patchLocalItem(owner, id, { collapsed: next, updatedAt: Date.now() })
        void canvasApi.patch(current.meta.id, id, { collapsed: next }).catch(() => undefined)
      },
      onCopyMarkdown(id) {
        const item = canvasItems.find((x) => x.id === id)
        if (item) copyCardMarkdown(item)
      },
      onExportPng(id) {
        const item = canvasItems.find((x) => x.id === id)
        if (item) void exportCardPng(item)
      },
      onResized(id, width) {
        if (!current) return
        patchLocalItem(owner, id, { width, updatedAt: Date.now() })
        void canvasApi.patch(current.meta.id, id, { width }).catch(() => undefined)
      },
      onJump(id) {
        const item = canvasItems.find((x) => x.id === id)
        if (item) jumpToCard(item)
      },
      onDelete(id) {
        if (!current) return
        canvasAborts.current.get(id)?.abort()
        canvasAborts.current.delete(id)
        setCanvasState((prev) => prev.owner === owner ? { owner, items: prev.items.filter((x) => x.id !== id) } : prev)
        void canvasApi.remove(current.meta.id, id).catch(() => undefined)
      },
    }
  }, [current, owner, scene, canvasItems, patchLocalItem, copyCardMarkdown, exportCardPng, jumpToCard])

  const placeDeleted = (id: string) => {
    if (isCurrentOwner()) setExcluded(previous => ({ owner, ids: [...new Set([...(previous?.owner === owner ? previous.ids : []), id])] }))
  }
  const openTextMap = (text: string, locator?: TextAtlasLocator) => {
    if (!current?.meta.status || session.status !== 'user') { useReader.getState().say(t('请登录并打开已上传的书籍，再生成阅读地图。')); return }
    if (text.trim().length < 2 || text.trim().length > TEXT_ATLAS_MAX_CHARS) { useReader.getState().say(t('请选择 2 至 6000 字的原文。')); return }
    setTextMap({ owner, text: text.trim(), locator })
    useReader.getState().setPopover(null)
  }

  const chapterSnippet = (loc?: Locator) => {
    if (!current || !loc) return undefined
    const ch = current.parsed.chapters[loc.chapter]
    if (!ch) return undefined
    const full = ch.blocks.map((b) => b.text).join('\n')
    const start = Math.max(0, loc.start - 260)
    const end = Math.min(full.length, loc.end + 260)
    return full.slice(start, end).trim().slice(0, 1200) || undefined
  }

  const openTranslateForSelection = () => {
    const st = useReader.getState()
    const pop = st.popover
    if (!current || !pop || pop.kind !== 'selection' || !pop.text?.trim()) return
    setTranslateTarget({
      owner,
      rect: { left: pop.rect.left, top: pop.rect.top, width: pop.rect.width, height: pop.rect.height },
      text: pop.text.trim(),
      locator: pop.locator,
      context: chapterSnippet(pop.locator),
      bookTitle: current.meta.title,
    })
    st.setPopover(null)
  }

  const openTranslateForMark = (markId: string) => {
    const st = useReader.getState()
    const ann = st.annotations.find((x) => x.id === markId)
    if (!current || !ann) return
    const rect = st.popover?.rect ?? { left: window.innerWidth / 2, top: window.innerHeight / 2, width: 1, height: 1 }
    setTranslateTarget({
      owner,
      rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
      text: ann.quote.trim(),
      locator: ann.locator,
      annotationId: ann.id,
      context: chapterSnippet(ann.locator),
      bookTitle: current.meta.title,
    })
    st.setPopover(null)
  }

  const placeTranslationOnCanvas = async (spec: CanvasSpec): Promise<boolean> => {
    if (!current || !translateTarget || translateTarget.owner !== owner) return false
    const st = useReader.getState()
    if (!canUseCanvas) {
      st.say(t('请登录并打开已上传的书籍，再放置到 Canvas。'))
      return false
    }
    const target = translateTarget
    const targetOwner = owner
    const bookId = current.meta.id
    let annotationId: string | null = target.annotationId ?? null
    let anchor: CanvasAnchor | null = null

    if (annotationId) {
      const existing = st.annotations.find((x) => x.id === annotationId)
      if (existing) {
        anchor = { ...existing.locator, quote: existing.quote }
      }
    }
    if (!anchor && target.locator) {
      const now = Date.now()
      const id = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `tr_${now}_${Math.random().toString(36).slice(2, 8)}`
      const markAnn: Annotation = {
        id,
        bookId,
        locator: target.locator,
        quote: target.text,
        kind: st.lastKind,
        color: st.lastColor,
        createdAt: now,
        updatedAt: now,
      }
      const annotations = [...st.annotations, markAnn]
      useReader.setState({ annotations, popover: null })
      scene?.clearSelection()
      scene?.setAnnotations(annotations)
      annotationId = markAnn.id
      anchor = { ...markAnn.locator, quote: markAnn.quote }
      void storage.putAnnotation(markAnn).then(() => flushStorage()).catch(() => undefined)
    }
    if (!anchor) return false

    let createdItem: CanvasItem | null = null
    try {
      const placement = scene?.suggestCanvasPlacement(anchor) ?? {
        side: 'right' as CanvasSide,
        offsetX: 0.9,
        offsetY: 0,
        rotation: 0,
        z: 1,
      }
      createdItem = await canvasApi.create(bookId, {
        annotationId,
        anchor,
        title: spec.title,
        cardKind: 'freeform',
        ...placement,
        status: 'running',
      })
      upsertCanvasItem(targetOwner, createdItem)
      const readyItem = await canvasApi.importSpec(bookId, createdItem.id, spec)
      upsertCanvasItem(targetOwner, readyItem)
      useReader.setState({ popover: null })
      scene?.clearSelection()
      if (scene && !scene.phone) {
        requestAnimationFrame(() => scene.frameCanvasCard(readyItem.id))
      } else {
        setMobileSheetOpen(true)
      }
      st.say(t('已放置到书桌画布'))
      return true
    } catch (err) {
      if (createdItem) {
        setCanvasState((prev) => prev.owner !== targetOwner ? prev : {
          owner: targetOwner,
          items: prev.items.filter((x) => x.id !== createdItem!.id),
        })
        void canvasApi.remove(bookId, createdItem.id).catch(() => undefined)
      }
      st.say(err instanceof Error ? err.message : t('放置到 Canvas 失败'))
      return false
    }
  }
  const editingCanvasItem = editingCanvasId ? canvasItems.find((x) => x.id === editingCanvasId) ?? null : null
  const activeCommandExisting = commandTarget?.existingItemId ? canvasItems.find((x) => x.id === commandTarget.existingItemId) : undefined

  return <>
    <DeskView excludedPlaceIds={excludedPlaceIds} recentTextMaps={savedTextMap?.owner === owner ? savedTextMap.results : undefined}
      atlasDockRef={atlasDock} canvasHandlersRef={canvasHandlersRef} onPlaceDeleted={placeDeleted} />
    <PdfScanNotice />
    {!immersive && <PhoneBookmark />}
    <Toolbar />
    {panel === 'library' && <LibraryDrawer />}
    {panel === 'toc' && (
      <TocDrawer
        journalCount={journalItems.length}
        onOpenNotebook={() => openNotebook()}
        canvas={{
          items: canvasItems,
          onJump: jumpToCard,
          onEdit: (item) => setEditingCanvasId(item.id),
          onPin: (item) => canvasHandlersRef.current?.onPin(item.id),
          onCopyMarkdown: copyCardMarkdown,
          onDelete: (item) => canvasHandlersRef.current?.onDelete(item.id),
        }}
      />
    )}
    <SelectionPopover onTextMap={openTextMap} onCanvasCommand={() => void openCanvasForSelection()} onTranslate={openTranslateForSelection} />
    <MarkPopover key={owner} onTextMap={openTextMap} onCanvasCommand={openCanvasForMark} onTranslate={openTranslateForMark} />
    {translateTarget?.owner === owner && (
      <TranslatePopover
        key={`${owner}:${translateTarget.annotationId ?? ''}:${translateTarget.text}`}
        target={translateTarget}
        onPlaceOnCanvas={placeTranslationOnCanvas}
        onClose={() => setTranslateTarget(null)}
      />
    )}
    {commandTarget?.owner === owner && (
      <CanvasCommandPopover
        rect={commandTarget.rect}
        quote={commandTarget.anchor.quote}
        existingTitle={activeCommandExisting?.title}
        existingKind={activeCommandExisting?.cardKind}
        userEdited={activeCommandExisting?.userEdited}
        onSubmit={(instruction, kind) => void runCanvasCommand(instruction, kind)}
        onClose={() => setCommandTarget(null)}
      />
    )}
    {editingCanvasItem && current && (
      <Suspense fallback={<div className="excalidraw-card-editor"><div className="ece-loading">{t('正在加载 Excalidraw 编辑器…')}</div></div>}>
        <ExcalidrawCardEditor
          item={editingCanvasItem}
          scene={scene}
          onJumpCitation={jumpToCitation}
          onClose={(opts) => {
            const targetItem = editingCanvasItem
            setEditingCanvasId(null)
            if (opts?.restoreCardView && targetItem) jumpToCard(targetItem)
          }}
          onSave={async (nextScene: CanvasSceneData) => {
            const updated: CanvasItem = { ...editingCanvasItem, scene: nextScene, userEdited: true, status: 'ready', updatedAt: Date.now() }
            upsertCanvasItem(owner, updated)
            try {
              const saved = await canvasApi.patch(current.meta.id, editingCanvasItem.id, { scene: nextScene, userEdited: true })
              upsertCanvasItem(owner, saved)
              useReader.getState().say(t('已保存画布纸卡'))
            } catch (err) {
              useReader.getState().say(err instanceof Error ? err.message : t('保存画布失败'))
            }
          }}
        />
      </Suspense>
    )}
    {!immersive && scene?.phone && mobileSheetOpen && canvasItems.length > 0 && (
      <div className="canvas-mobile-sheet" data-ui>
        <div className="canvas-command-head">
          <strong>{t('画布纸卡')} ({canvasItems.length})</strong>
          <button type="button" className="ib" onClick={() => setMobileSheetOpen(false)}>{t('收起')}</button>
        </div>
        {canvasItems.map((it) => (
          <div key={it.id} className="canvas-mobile-item">
            <div>
              <strong>{it.title || canvasKindLabel(it.cardKind)}</strong>
              <span>{it.status === 'running' ? (canvasLabels[it.id] ?? t('正在绘制…')) : it.status === 'failed' ? (it.error || t('生成失败')) : canvasKindLabel(it.cardKind)}</span>
            </div>
            <button type="button" className="ece-btn primary" disabled={!it.scene} onClick={() => setEditingCanvasId(it.id)}>
              {t('查看 / 编辑')}
            </button>
          </div>
        ))}
      </div>
    )}
    {textMap?.owner === owner && current && <TextAtlasDialog key={owner + ':' + textMap.text} bookId={current.meta.id} text={textMap.text} locator={textMap.locator} scene={scene}
      excludedPlaceIds={excludedPlaceIds}
      onRecognized={(result, present) => {
        if (!isCurrentOwner()) return false
        const id = result.cacheId ?? result.map?.id
        const prevList = savedTextMap?.owner === owner ? savedTextMap.results : []
        const prior = id ? prevList.find(r => (r.cacheId ?? r.map?.id) === id) : undefined
        const mergedLocators = mergeTextLocators([...(prior?.locators ?? []), ...(result.locators ?? [])], textMap.locator)
        const stored = mergedLocators ? { ...result, locators: mergedLocators } : result
        setSavedTextMap(previous => {
          const currentList = previous?.owner === owner ? previous.results : []
          return { owner, results: [...currentList.filter(r => (r.cacheId ?? r.map?.id) !== id), stored] }
        })
        if (present && immersive) useReader.getState().setImmersive(false)
        return present && !!atlasDock.current?.presentTextResult(stored)
      }} onClose={() => setTextMap(null)} />}
    {notebookOpen && current && (
      <Suspense fallback={<div className="reading-notebook"><div className="ece-loading">{t('正在加载读书笔记工作台…')}</div></div>}>
        <ReadingNotebook
          key={owner}
          book={current}
          scene={scene}
          journals={journalItems}
          canvasItems={canvasItems}
          initialJournalId={notebookTargetId}
          saveStatus={journalSaveStatus}
          conflictJournal={conflictJournal?.owner === owner ? conflictJournal.journal : null}
          onSave={saveJournal}
          onCreate={createJournal}
          onDelete={deleteJournal}
          onResolveConflict={resolveJournalConflict}
          onClose={closeNotebook}
        />
      </Suspense>
    )}
    <NoteEditor />
    <AskPanel />
  </>
}
