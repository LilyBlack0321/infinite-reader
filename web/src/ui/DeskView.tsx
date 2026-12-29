import { t } from '../i18n'
import type { TextAtlasResult } from '../../../shared/textAtlas'
import { TagNotesDialog } from './TagNotesDialog'
import { FootnotePopover, type OpenFootnote } from './FootnotePopover'
import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { ReaderScene } from '../engine/scene'
import { useReader } from '../store/useReader'
import { novelEdgeTarget, phonePoint, windowTurn } from '../md3/model'
import { moved, useSync } from '../md3/sync'
import { AtlasDialog, type AtlasSelection } from './AtlasDialog'
import { ImagePreviewDialog } from './ImagePreviewDialog'
import { getStorageMode } from '../storage/mode'
import { bookIdFromPath } from '../route/bookPath'
import { resolveHashLocator } from './citationTarget'
import type { CanvasSide } from '../../../shared/canvas'

export interface CanvasSceneHandlers {
  onMoved(id: string, side: CanvasSide, offsetX: number, offsetY: number, rotation: number): void
  onEdit(id: string): void
  onCommand(id: string): void
  onPin(id: string): void
  onCollapse(id: string): void
  onJump(id: string): void
  onDelete(id: string): void
}
import { mapAnchors, mergeLocatedMaps, type LocatedMap } from '../atlas/savedMaps'

const NON_TEXT_INPUTS = new Set(['range', 'checkbox', 'radio', 'button', 'submit', 'reset', 'color', 'file', 'hidden', 'image'])

import { AtlasDock, type AtlasDockHandle } from './AtlasDock'
export function DeskView({ recentTextMaps, excludedPlaceIds, atlasDockRef, canvasHandlersRef, onPlaceDeleted }: { excludedPlaceIds?: string[]; recentTextMaps?: TextAtlasResult[]; atlasDockRef: Ref<AtlasDockHandle>; canvasHandlersRef?: { current: CanvasSceneHandlers | null }; onPlaceDeleted: (id: string) => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const localDockRef = useRef<AtlasDockHandle>(null)
  useImperativeHandle(atlasDockRef, () => ({
    presentTextResult: (result) => localDockRef.current?.presentTextResult(result) ?? false,
    focusTextPlace: (place) => localDockRef.current?.focusTextPlace(place) ?? false,
  }), [])
  const [imageOverlay, setImageOverlay] = useState<(AtlasSelection & { kind: 'preview' | 'atlas'; scene: ReaderScene }) | null>(null)
  const [footnote, setFootnote] = useState<OpenFootnote | null>(null)
  const [tagView, setTagView] = useState<{ tag: string; bookId: string; anchor: HTMLButtonElement } | null>(null)
  const current = useReader((s) => s.current)
  const session = useReader((s) => s.session)
  const scene = useReader((s) => s.scene)
  const [recognized, setRecognized] = useState<{ book: AtlasSelection['book']; entries: LocatedMap[] } | null>(null)
  const rememberMap = useCallback((selection: AtlasSelection, map: NonNullable<AtlasSelection['map']>) => {
    setRecognized(previous => ({ book: selection.book, entries: mergeLocatedMaps(previous?.book === selection.book ? previous.entries : [], mapAnchors(selection.book, selection.path, map)) }))
  }, [])
  const handleTextAtlasChange = useCallback((results: TextAtlasResult[]) => {
    const state = useReader.getState()
    state.scene?.setTextAtlasResults(results, state.current?.parsed.chapters)
  }, [])
  const handleSelectedPlaceChange = useCallback((id: string | null) => {
    useReader.getState().scene?.setSelectedTextPlace(id)
  }, [])

  useEffect(() => {
    const el = ref.current!
    const st = useReader.getState
    let resizeTimer = 0
    let resizePending = false, resizing = false, disposed = false
    const scheduleResize = () => {
      window.clearTimeout(resizeTimer)
      resizeTimer = window.setTimeout(flushResize, 240)
    }
    const flushResize = () => {
      if (disposed || !resizePending || resizing) return
      if (!scene.viewportNeedsReflow) { resizePending = false; return }
      const focused = document.activeElement
      const textInput = focused?.closest('textarea, [contenteditable="true"]') ||
        (focused instanceof HTMLInputElement && !NON_TEXT_INPUTS.has(focused.type))
      // Keep the request while loading/typing; replay it once the blocker ends.
      if (st().loading || st().editingNote || textInput) return
      resizePending = false
      resizing = true
      void st().reflowNotes().finally(() => {
        resizing = false
        if (!disposed && resizePending) scheduleResize()
      })
    }
    const openImage = (path: string, map: AtlasSelection['map']) => {
      const current = st().current
      if (!current) return
      st().finishNoteEditing(false)
      st().setPopover(null)
      scene.clearSelection()
      setImageOverlay({ kind: 'preview', bookId: current.meta.id, book: current.parsed, path, map, scene, canRecognize: st().session.status === 'user' && getStorageMode() === 'api' && Boolean(current.meta.status) })
    }
    const scene: ReaderScene = new ReaderScene(el, {
      novelEdge(dir, fraction) {
        const { current, loading } = st()
        const md3 = current?.parsed.md3
        if (loading || !md3 || !scene.pagination) return
        const pag = scene.pagination
        const adjacent = pag.pages[2 * scene.turnedLeaves + (dir < 0 ? -2 : 1)]
        const nearest = adjacent && !adjacent.special ? adjacent : {
          chapter: dir < 0 ? md3.first : Math.min(md3.last + 1, md3.novel.parts.length - 1),
          start: 0, end: 0,
        }
        const exact = adjacent && !adjacent.special
          ? pag.novelIndex?.target(dir, fraction, adjacent.chapter, adjacent.index - pag.chapterFirstPage[adjacent.chapter])
          : pag.novelIndex?.target(dir, fraction, dir < 0 ? md3.first : md3.last + 1, dir < 0 ? -1 : 0)
        const { chapter, start, percent } = exact ?? novelEdgeTarget(md3.novel, dir, fraction, nearest)
        const part = md3.novel.parts[chapter]
        const offset = Math.max(0, start - part.title.length - 1)
        const excerpt = (part.body.slice(offset, offset + 150).trim() || part.body.slice(-80).trim()).replace(/\s+/g, ' ')
        // Only use a global folio that has already been resolved. Hovering
        // must never start pagination or load another chapter window.
        const page = !exact && chapter >= md3.first && chapter <= md3.last
          ? pag.pages[pag.pageForOffset(chapter, start)] : undefined
        const folio = exact?.folio ?? page?.label.match(/^(\d+) · /)?.[1]
        return {
          label: [percent + '%', folio && t('第 {0} 页', folio), part.title].filter(Boolean).join(' · '),
          excerpt: (offset > 0 && excerpt ? '…' : '') + excerpt,
          seek: () => { void st().seekMd3({ chapter, start, localPage: exact?.localPage, edgeDirection: dir, remember: true }) },
        }
      },
      onNovelEnd(dir) {
        const parts = st().current?.parsed.md3?.novel.parts
        if (!parts) return
        const chapter = dir > 0 ? parts.length - 1 : 0
        const part = parts[chapter]
        st().seekMd3({ chapter, start: dir > 0 && part.body ? part.title.length + 1 + part.body.length : 0, remember: true })
      },
      onChapterBoundary(dir) {
        const { current, loading, seekMd3 } = st()
        const md3 = current?.parsed.md3
        if (!md3 || !scene.pagination) return false
        if (loading) return true
        const { pages, chapterFirstPage } = scene.pagination
        const last = pages.length - (pages.at(-1)?.special === 'blank' ? 2 : 1)
        const join = windowTurn(md3, chapterFirstPage[md3.first], last, scene.turnedLeaves, scene.phone, dir)
        if (!join) {
          st().readAheadMd3(dir)
          return false
        }
        seekMd3({ chapter: join.chapter, start: 0, remember: true, join })
        return true
      },
      onReaderTap() {
        st().finishNoteEditing(false)
        st().setPopover(null)
        if (st().immersive) st().setImmersive(false)
        else useReader.setState({ phoneControls: !st().phoneControls })
      },
      onViewportChange() {
        resizePending = true
        scheduleResize()
      },
      selectionText(locator) {
        const chapter = st().current?.parsed.chapters[locator.chapter]
        return chapter?.blocks.filter(block => !block.footnoteDefinition && block.start < locator.end && block.start + block.text.length > locator.start)
          .map(block => block.text.slice(Math.max(0, locator.start - block.start), Math.max(0, locator.end - block.start))).join('\n') ?? ''
      },
      onImageClick: openImage,
      onTextPlaceClick(place) {
        st().finishNoteEditing(false)
        st().setPopover(null)
        if (st().immersive) st().setImmersive(false)
        localDockRef.current?.focusTextPlace(place)
      },
      onFootnoteClick(note, anchor) {
        st().finishNoteEditing(false)
        st().setPopover(null)
        setFootnote({ note, anchor })
      },
      onPdfLinkClick(link) {
        st().finishNoteEditing(false)
        st().setPopover(null)
        if (link.targetPdfPage) {
          st().jumpToPdfPage(link.targetPdfPage)
        } else if (link.url && window.confirm(st().current ? `${link.url}` : link.url)) {
          window.open(link.url, '_blank', 'noopener,noreferrer')
        }
      },
      onSelection(sel) {
        if (!sel) {
          if (st().popover) st().setPopover(null)
          return
        }
        const r = sel.rect
        st().setPopover({ kind: 'selection', locator: sel.locator, text: sel.text, rect: { left: r.left, top: r.top, width: r.width, height: r.height } })
      },
      onJudou(locator) {
        void st().toggleJudou(locator)
      },
      onTurned(turned, open) {
        const s = st()
        const md3 = s.current?.parsed.md3
        if (md3 && s.current && open && !s.loading && s.turned !== turned) {
          const id = s.current.meta.id
          const pages = scene.pagination?.pages
          const page = [scene.visiblePages.left, scene.visiblePages.right].map(i => pages?.[i])
            .find(p => p && !p.special && !p.blank && p.lines.some(line => line.words.some(w => w.s >= 0)))
          if (page) moved(id, phonePoint(md3.novel, page.chapter, page.start, useSync.getState().books[id].record.mode))
        }
        useReader.setState({ turned, open })
        if (s.current) void st().saveReadingProgress()
      },
      onMarkClick(id, rect) {
        st().setPopover({ kind: 'mark', id, rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height } })
      },
      onNoteTagClick(tag, anchor) {
        const current = st().current
        if (!current) return
        st().finishNoteEditing(false)
        st().setPopover(null)
        setTagView({ tag, bookId: current.meta.id, anchor })
      },
      onNoteClick(id, rect) {
        void st().editNote(id, { left: rect.left, top: rect.top, width: rect.width, height: rect.height })
      },
      onNoteMoved(id, x, y, rot) {
        st().moveNote(id, x, y, rot)
      },
      onCanvasCardMoved(id, side, offsetX, offsetY, rotation) {
        canvasHandlersRef?.current?.onMoved(id, side, offsetX, offsetY, rotation)
      },
      onCanvasCardEdit(id) {
        canvasHandlersRef?.current?.onEdit(id)
      },
      onCanvasCardCommand(id) {
        canvasHandlersRef?.current?.onCommand(id)
      },
      onCanvasCardPin(id) {
        canvasHandlersRef?.current?.onPin(id)
      },
      onCanvasCardCollapse(id) {
        canvasHandlersRef?.current?.onCollapse(id)
      },
      onCanvasCardJump(id) {
        canvasHandlersRef?.current?.onJump(id)
      },
      onCanvasCardDelete(id) {
        canvasHandlersRef?.current?.onDelete(id)
      },
      onBookmarkChange(bm) {
        st().updateBookmarkFromScene(bm)
      },
      onBookmarkJump() {
        st().jumpToBookmark()
      },
      onToggleBookmark() {
        st().toggleBookmarkQuick()
      },
      onBlankDeskClick() {
        st().finishNoteEditing(false)
      },
      onOpenChange(open) {
        st().finishNoteEditing(false)
        useReader.setState({ open, popover: null, editingNote: null })
      },
      onZoom(zoom) {
        useReader.setState({ zoom })
      },
      onTilt(tilt, persist, gesture) {
        st().syncTilt(tilt, persist)
        if (gesture) st().dismissTiltHint()
      },
      onContextLost() {
        st().say(t('Graphics context was lost. Trying to recover…'))
      },
    })
    useReader.getState().setScene(scene)
    ;(window as unknown as { __reader: ReaderScene; __store: typeof useReader }).__reader = scene
    ;(window as unknown as { __store: typeof useReader }).__store = useReader
    const unsubscribe = useReader.subscribe((state, previous) => {
      if ((state.loading !== previous.loading || state.editingNote !== previous.editingNote || state.current !== previous.current) &&
        (resizePending || scene.viewportNeedsReflow)) {
        resizePending = true
        scheduleResize()
      }
    })
    const onBlur = () => {
      if (resizePending || scene.viewportNeedsReflow) { resizePending = true; scheduleResize() }
    }
    document.addEventListener('focusout', onBlur)
    return () => {
      disposed = true
      window.clearTimeout(resizeTimer)
      unsubscribe()
      document.removeEventListener('focusout', onBlur)
      scene.dispose()
      useReader.getState().setScene(null)
    }
  }, [])

  useEffect(() => {
    const followPassageLink = () => {
      const { current, scene, loading, closeAsk } = useReader.getState()
      if (!current || !scene || loading || bookIdFromPath(location.pathname) !== current.meta.id) return
      const target = resolveHashLocator(location.hash, current.parsed.chapters)
      if (!target) return
      closeAsk()
      scene.clearSelection()
      scene.revealLocator(target)
    }
    followPassageLink()
    window.addEventListener('hashchange', followPassageLink)
    return () => window.removeEventListener('hashchange', followPassageLink)
  }, [current])

  return <><div ref={ref} className="desk" />
    {current && scene && <AtlasDock key={`${current.meta.id}:${session.status === 'user' ? session.user.id : session.status}:${getStorageMode()}`} bookId={current.meta.id} book={current.parsed}
      canRecognize={session.status === 'user' && getStorageMode() === 'api' && Boolean(current.meta.status)} recent={recognized?.book === current.parsed ? recognized.entries : undefined}
      recentTextMaps={recentTextMaps} excludedPlaceIds={excludedPlaceIds} dockRef={localDockRef} onPlaceDeleted={onPlaceDeleted}
      onTextAtlasChange={handleTextAtlasChange} onSelectedPlaceChange={handleSelectedPlaceChange} />}
    {tagView && tagView.bookId === current?.meta.id && <TagNotesDialog tag={tagView.tag} bookId={tagView.bookId} anchor={tagView.anchor} onClose={() => setTagView(null)} />}
    {footnote && <FootnotePopover opened={footnote} onClose={() => setFootnote(null)} />}
    {imageOverlay && current?.parsed === imageOverlay.book && (imageOverlay.kind === 'preview'
      ? <ImagePreviewDialog key={`${imageOverlay.bookId}:${imageOverlay.path}`} book={imageOverlay.book} path={imageOverlay.path} scene={imageOverlay.scene} onClose={() => setImageOverlay(null)} onOpenMap={() => setImageOverlay((image) => image ? { ...image, kind: 'atlas' } : null)} />
      : <AtlasDialog key={`${imageOverlay.bookId}:${imageOverlay.path}`} selection={imageOverlay} scene={imageOverlay.scene} onRecognized={rememberMap} onClose={() => setImageOverlay(null)} onSignIn={() => { setImageOverlay(null); useReader.setState({ showLogin: true }) }} />)}
  </>
}
