import { chapterIndices } from '../../../shared/chapters'
import { canvasKindLabel, type CanvasItem } from '../../../shared/canvas'
import { SlidesDialog } from './SlidesDialog'
import { api } from '../api/http'
import { noteMarkdownSummary } from '../book/noteMarkdown'
import { t } from '../i18n'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { MARK_COLORS } from '../book/annotations'
import { activeTocIndex } from '../book/activeToc'
import { inferFlatTocLevels } from '../book/tocHierarchy'
import type { TocItem } from '../book/types'
import { bookFileAccept, canImportBook, openBookFile, useReader } from '../store/useReader'
import { getStorageMode, isLocalBookId } from '../storage/mode'
import { Icon } from './icons'
import { MindmapDialog } from './MindmapDialog'
import { useReadyMindmaps } from '../api/mindmaps'

function Drawer({ title, tabs, onClose, children, side = 'left', bodyRef }: {
  title?: React.ReactNode
  tabs?: React.ReactNode
  onClose: () => void
  children: React.ReactNode
  side?: 'left' | 'right'
  bodyRef?: RefObject<HTMLDivElement | null>
}) {
  return (
    <aside className={'drawer ' + side + (tabs ? ' drawer-tabbed' : '')} data-ui onMouseDown={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()}>
      <header>
        {tabs ?? <h2>{title}</h2>}
        <button className="ib sm" onClick={onClose} title={t("Close")}>
          <Icon.close size={16} />
        </button>
      </header>
      <div className="body" ref={bodyRef}>{children}</div>
    </aside>
  )
}

export function LibraryDrawer() {
  const local = import.meta.env.VITE_BACKEND === 'local'
  const { library, current, openFromLibrary, removeBook, openSample, setPanel, session, online, offlineBooks, setShowLogin, say } = useReader()
  const input = useRef<HTMLInputElement>(null)
  const canAdd = canImportBook()
  const isCloud = session.status === 'user' && getStorageMode() === 'api'
  return (
    <Drawer title={t("Library")} onClose={() => setPanel('none')}>
      <div className="lib-actions">
        <button
          className="btn primary"
          onClick={() => {
            if (!canImportBook()) {
              void setShowLogin(true)
              return
            }
            if (!local && !online) {
              say(t("当前处于离线状态，联网后才能上传新书。"))
              return
            }
            input.current?.click()
          }}
        >
          <Icon.upload size={16} /> {t("Add book")}</button>
        <button className="btn" onClick={() => void openSample()}>
          {t("Sample: Alice")}</button>
        <input
          ref={input}
          type="file"
          accept={bookFileAccept}
          hidden
          disabled={!canAdd}
          onChange={(e) => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (f) openBookFile(f)
          }}
        />
      </div>
      <p className="hint">{local ? t("也可以将 EPUB、PDF 或 TXT 文件拖到阅读界面。") : canAdd ? t("Drop an .epub or .pdf file anywhere on the desk to add it.") : t("Sign in to add a book.")}</p>
      <ul className="books">
        {library.map((b) => {
          const cloudBook = isCloud && !isLocalBookId(b.id)
          const cached = !cloudBook || Boolean(offlineBooks[b.id])
          return (
            <li key={b.id} className={current?.meta.id === b.id ? 'cur' : ''} data-offline={!online && !cached ? 'unavailable' : undefined}>
              <button className="bk" onClick={() => void openFromLibrary(b.id)}>
                <span className="cv" style={b.coverDataUrl ? { backgroundImage: `url(${b.coverDataUrl})` } : undefined}>
                  {!b.coverDataUrl && <em>{b.title.slice(0, 1)}</em>}
                </span>
                <span className="meta">
                  <b>{b.title}</b>
                  <i>{b.author}</i>
                  {cloudBook && cached && <em className="st ready">{t("可离线")}</em>}
                  {cloudBook && !online && !cached && <em className="st">{t("需联网")}</em>}
                  {b.status && b.status !== 'ready' && <em className={'st ' + b.status}>{b.status === 'failed' ? t("Indexing failed") : t("Indexing for AI{0}", b.indexPercent ? ' ' + b.indexPercent + '%' : '…')}</em>}
                </span>
              </button>
              <button className="ib sm del" title={t("Remove from library")} disabled={cloudBook && !online} onClick={() => { if (window.confirm(local ? t('删除《{0}》的本机副本、批注和进度？原始文件会保留。', b.title) : t("Delete “{0}” and its EPUB, highlights, notes, AI conversations and search data permanently?", b.title))) void removeBook(b.id).catch(() => useReader.getState().say(t("Could not delete this book. Please try again."))) }}>
                <Icon.trash size={15} />
              </button>
            </li>
          )
        })}
        {!library.length && <li className="empty">{t("Nothing here yet.")}</li>}
      </ul>
    </Drawer>
  )
}

interface TocNode {
  item: TocItem
  index: number
  children: TocNode[]
}

/** Build semantic nested lists without changing the original order or navigation targets. */
function tocTree(items: TocItem[]): TocNode[] {
  const root: TocNode[] = []
  const stack: TocNode[] = []
  items.forEach((item, index) => {
    while (stack.length && stack[stack.length - 1].item.level >= item.level) stack.pop()
    const node: TocNode = { item, index, children: [] }
    if (stack.length) stack[stack.length - 1].children.push(node)
    else root.push(node)
    stack.push(node)
  })
  return root
}

function TocList({ nodes, activeIndex, activeRef, goToToc, onMindmap, readyTargets, onSlides, slideChapters, readySlides, nested = false }: {
  activeIndex: number
  activeRef: RefObject<HTMLDivElement | null>
  onSlides: (item: TocItem) => void
  slideChapters: Set<number>
  readySlides: Set<string>
  nodes: TocNode[]
  goToToc: (chapter: number, block?: number) => void
  onMindmap: (item: TocItem) => void
  readyTargets?: Set<string>
  nested?: boolean
}) {
  return (
    <ul className={nested ? 'toc-children' : 'toc'} aria-label={nested ? undefined : t("Contents")}>
      {nodes.map(({ item, index, children }) => {
        const isCurrent = index === activeIndex
        const ready = !!item.href && !!readyTargets?.has(item.href)
        const label = `${ready ? t("查看已生成的思维导图") : readyTargets ? t("生成思维导图") : t("生成／查看思维导图")}：${item.title}`
        return (
        <li key={index}>
          <div className={'toc-row' + (isCurrent ? ' is-current' : '')} ref={isCurrent ? activeRef : undefined}>
            <button type="button" className={children.length ? 'toc-parent' : undefined}
              aria-current={isCurrent ? 'location' : undefined}
              onClick={() => goToToc(item.chapter, item.block)}>{item.title}</button>
          <button type="button" className={'toc-mindmap' + (ready ? ' is-ready' : '')} title={label} aria-label={label} onClick={() => onMindmap(item)}>
            <span className="toc-mindmap-visual" aria-hidden="true">
              <Icon.mindmap size={18} />
              {ready && <span className="toc-mindmap-check"><svg viewBox="0 0 12 12"><path d="m2.5 6 2.2 2.2 4.8-4.8" /></svg></span>}
            </span>
          </button>
          {slideChapters.has(index) && <button type="button" className={'toc-mindmap toc-slides' + (item.href && readySlides.has(item.href) ? ' is-ready' : '')}
            title={t('生成／查看章节幻灯片与播客') + '：' + item.title} aria-label={t('生成／查看章节幻灯片与播客') + '：' + item.title} onClick={() => onSlides(item)}>
            <span className="toc-mindmap-visual"><Icon.slides size={18} /></span>
          </button>}</div>
          {children.length > 0 && <TocList nodes={children} activeIndex={activeIndex} activeRef={activeRef} goToToc={goToToc} onMindmap={onMindmap} readyTargets={readyTargets} onSlides={onSlides} slideChapters={slideChapters} readySlides={readySlides} nested />}
        </li>
      )})}
    </ul>
  )
}

export interface CanvasDrawerProps {
  items: CanvasItem[]
  onJump(item: CanvasItem): void
  onEdit(item: CanvasItem): void
  onPin(item: CanvasItem): void
  onCopyMarkdown(item: CanvasItem): void
  onDelete(item: CanvasItem): void
}

export function TocDrawer({ canvas, journalCount = 0, onOpenNotebook }: { canvas?: CanvasDrawerProps; journalCount?: number; onOpenNotebook?: () => void }) {
  const { current, annotations, goToToc, revealAnnotation, scene, setPanel, session, turned, open } = useReader()
  const [tab, setTab] = useState<'toc' | 'marks' | 'canvas'>('toc')
  const [map, setMap] = useState<{ bookId: string; target: string; title: string } | null>(null)
  const readyTargets = useReadyMindmaps(current?.meta.status ? current.meta.id : undefined, session.status === 'user' ? session.user.id : undefined)
  const [deck, setDeck] = useState<{ bookId: string; target: string; title: string } | null>(null)
  const [slideIndex, setSlideIndex] = useState<{ key: string; targets: Set<string> } | null>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const activeRef = useRef<HTMLDivElement>(null)
  const indexKey = `${session.status === 'user' ? session.user.id : ''}:${current?.meta.id ?? ''}`
  const pag = scene?.pagination
  const activeIndex = useMemo(() => {
    if (!current || !open || !pag) return -1
    const pages = scene.phone ? [pag.pages[turned]] : [pag.pages[2 * turned - 1], pag.pages[2 * turned]]
    return activeTocIndex(current.parsed.toc, current.parsed.chapters, pages)
  }, [current, open, pag, scene, turned])

  useLayoutEffect(() => {
    if (tab !== 'toc' || activeIndex < 0) return
    const container = bodyRef.current
    const target = activeRef.current
    if (!container || !target) return
    const containerRect = container.getBoundingClientRect()
    const targetRect = target.getBoundingClientRect()
    const nextTop = container.scrollTop + (targetRect.top - containerRect.top) - (container.clientHeight - targetRect.height) / 2
    container.scrollTop = Math.max(0, nextTop)
  }, [tab, current?.meta.id, activeIndex])

  useEffect(() => {
    if (session.status !== 'user' || !current?.meta.status) return
    let cancelled = false
    void api<{ readyTargets: string[] }>(`/books/${encodeURIComponent(current.meta.id)}/slides-index`).then(index => {
      if (!cancelled) setSlideIndex({ key: indexKey, targets: new Set(index.readyTargets) })
    }).catch(() => undefined)
    return () => { cancelled = true }
  }, [indexKey, current?.meta.status, current?.meta.id, session.status])
  if (!current) return null
  const slideChapters = new Set(chapterIndices(current.parsed.toc))
  const readySlides = slideIndex?.key === indexKey ? slideIndex.targets : new Set<string>()
  // Clause marks are a reading aid along the text, not a saved highlight; a dense passage must not bury notes.
  const marks = annotations.filter((a) => a.kind !== 'judou').sort((a, b) => {
    if (a.locator.pdfPage && b.locator.pdfPage && a.locator.pdfPage !== b.locator.pdfPage) {
      return a.locator.pdfPage - b.locator.pdfPage
    }
    return a.locator.chapter - b.locator.chapter || a.locator.start - b.locator.start
  })
  return (
    <Drawer bodyRef={bodyRef} onClose={() => setPanel('none')} tabs={
      <div className="tabs">
        <button className={tab === 'toc' ? 'on' : ''} onClick={() => setTab('toc')}>
          {t("Contents")}</button>
        <button className={tab === 'marks' ? 'on' : ''} onClick={() => setTab('marks')}>
          {t("Marks & notes")} <span className="n">{marks.length}</span>
        </button>
        <button className={tab === 'canvas' ? 'on' : ''} data-canvas-tab onClick={() => setTab('canvas')}>
          {t("书桌画布")} <span className="n">{canvas?.items.length ?? 0}</span>
        </button>
      </div>
    }>
      {tab === 'toc' ? (
        <TocList nodes={tocTree(inferFlatTocLevels(current.parsed.toc))} activeIndex={activeIndex} activeRef={activeRef} goToToc={goToToc} readyTargets={readyTargets} slideChapters={slideChapters} readySlides={readySlides} onSlides={item => {
          if (session.status !== 'user' || !current.meta.status) { useReader.getState().say(t('请登录并从书架打开已上传的书籍，再生成幻灯片。')); return }
          if (!item.href) { useReader.getState().say(t('请重新打开书籍以加载完整目录。')); return }
          setDeck({ bookId: current.meta.id, target: item.href, title: item.title })
        }} onMindmap={item => {
          if (useReader.getState().session.status !== 'user' || !current.meta.status) { useReader.getState().say(t("请登录并从书架打开已上传的书籍，再生成思维导图。")); return }
          const target = item.href
          if (!target) { useReader.getState().say(t("请重新打开书籍以加载完整目录。")); return }
          setMap({ bookId: current.meta.id, target, title: item.title })
        }} />
      ) : tab === 'marks' ? (
        <>
          {onOpenNotebook && (
            <button type="button" className="journal-drawer-card" onClick={() => { setPanel('none'); onOpenNotebook() }}>
              <span className="journal-drawer-card-left">
                <Icon.notebook size={18} />
                <span>
                  <strong>{t('独立读书笔记')}</strong>
                  <span>{t('写长篇笔记并与 Agent 核查纠偏')}</span>
                </span>
              </span>
              <span className="journal-drawer-card-badge">{journalCount > 0 ? t('{0} 篇', journalCount) : t('新建')}</span>
            </button>
          )}
          <ul className="marks">
            {marks.map((a) => (
              <li key={a.id}>
                <button
                  onClick={() => {
                    setPanel('none')
                    revealAnnotation(a)
                  }}
                >
                  <span className="dot" style={{ background: MARK_COLORS[a.color].fill }} />
                  <span className="q">“{a.quote.length > 140 ? a.quote.slice(0, 137) + '…' : a.quote}”</span>
                  {a.note?.text && <span className="nt">{noteMarkdownSummary(a.note.text)}</span>}
                </button>
              </li>
            ))}
            {!marks.length && <li className="empty">{t("Select text to highlight, underline or attach an inline note.")}</li>}
          </ul>
        </>
      ) : (
        <ul className="canvas-list" data-canvas-list>
          {(canvas?.items ?? []).map((item) => {
            const pageIdx = pag ? (pag.fixedLayout && item.anchor.pdfPage
              ? Math.max(0, pag.pages.findIndex(p => p.pdfSpec?.pdfPage === item.anchor.pdfPage))
              : pag.pageForOffset(item.anchor.chapter, item.anchor.start)) : -1
            const pageLabel = pageIdx >= 0 ? (pag?.pages[pageIdx]?.label || String(pageIdx + 1)) : ''
            return (
              <li key={item.id} className="canvas-list-item">
                <button type="button" className="canvas-list-main" onClick={() => { setPanel('none'); canvas?.onJump(item) }}>
                  <span className="canvas-list-meta">
                    <span className="canvas-kind-pill">{t(canvasKindLabel(item.cardKind))}</span>
                    {pageLabel && <span>p.{pageLabel.replace(/^p\./i, '')}</span>}
                    {item.pinned && <span className="canvas-pin-pill">{t('已钉住')}</span>}
                    {item.status === 'running' && <span>{t('正在绘制…')}</span>}
                    {item.status === 'failed' && <span>{t('生成失败')}</span>}
                  </span>
                  <span className="canvas-list-title">{item.title || t(canvasKindLabel(item.cardKind))}</span>
                  {item.anchor.quote && <span className="canvas-list-quote">“{item.anchor.quote.slice(0, 90)}”</span>}
                </button>
                <div className="canvas-list-actions">
                  <button type="button" disabled={!item.scene} onClick={() => { setPanel('none'); canvas?.onEdit(item) }}>{t('编辑')}</button>
                  <button type="button" className={item.pinned ? 'is-active' : ''} onClick={() => canvas?.onPin(item)}>{item.pinned ? t('取消钉住') : t('钉住')}</button>
                  <button type="button" onClick={() => canvas?.onCopyMarkdown(item)}>{t('复制 MD')}</button>
                  <button type="button" className="danger" onClick={() => canvas?.onDelete(item)}>{t('删除')}</button>
                </div>
              </li>
            )
          })}
          {!(canvas?.items.length) && (
            <li className="empty">{t('划选正文后点击工具栏的「Agent 指令」，即可在书桌画布绘制表格、时间轴或关系图。')}</li>
          )}
        </ul>
      )}
      {deck && deck.bookId === current.meta.id && <SlidesDialog key={indexKey + deck.target} {...deck} scene={scene} onClose={() => setDeck(null)} onReady={() => setSlideIndex(previous => ({ key: indexKey, targets: new Set([...(previous?.key === indexKey ? previous.targets : []), deck.target]) }))} />}
      {map && map.bookId === current.meta.id && <MindmapDialog key={map.bookId + map.target} {...map} scene={scene} onClose={() => setMap(null)} />}
    </Drawer>
  )
}
