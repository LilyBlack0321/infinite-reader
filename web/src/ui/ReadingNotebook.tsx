import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { canvasItemToMarkdown, canvasKindLabel, type CanvasItem } from '../../../shared/canvas'
import { webSourceUrl } from '../../../shared/citations'
import {
  JOURNAL_PROMPT_DRAFT_MAX_CHARS,
  computeDraftHash,
  countJournalWords,
  deriveJournalTitle,
  formatHighlightSnippet,
  formatJournalExportMarkdown,
  journalSummary,
  journalThreadId,
  sanitizeJournalTags,
  type ReadingJournal,
} from '../../../shared/journal'
import { askClient, clearAskHistory, getAskHistory, type AskEvent, type AskOperation, type BookCitation, type Citation } from '../api/ask'
import { parsePassageAnchor } from '../book/passageAnchor'
import { t } from '../i18n'
import { pathForCrossBookCitation, pathForPassage } from '../route/passage'
import { getStorageMode } from '../storage/mode'
import { beginProgressSuppression, useReader, type CurrentBook } from '../store/useReader'
import { historyMessagesToUi, type AskMsgSnapshot } from './askHistorySync'
import { askReadingPosition } from './askReadingPosition'
import { citationLocator, isSameBookCitation } from './citationTarget'
import { Icon } from './icons'
import { JournalMarkdownEditor, type JournalMarkdownEditorHandle } from './JournalMarkdownEditor'
import type { ReaderScene } from '../engine/scene'
import './reading-notebook.css'

const AnswerText = lazy(() => import('./AnswerText').then((m) => ({ default: m.AnswerText })))

export type JournalSaveStatus = 'idle' | 'saving' | 'saved' | 'local' | 'error' | 'conflict'

export interface JournalDraftInput {
  id: string
  title: string
  contentMd: string
  tags: string[]
}

const QUICK_REVIEW_PROMPTS = [
  '核查这篇笔记里有哪些与原文不符之处',
  '检查论证是否有逻辑漏洞或以偏概全',
  '结合原文，有哪些关键细节可以补充？',
  '润色表达，保留我的原意并标注出处',
]

function groupCitations(list: Citation[], currentBookId: string) {
  const by = new Map<string, { key: string; chapterIndex: number; otherBook: boolean; ns: number[]; first: BookCitation }>()
  for (const c of [...list].sort((a, b) => a.n - b.n)) {
    if (c.kind === 'web') continue
    const otherBook = !isSameBookCitation(c, currentBookId)
    const key = `${otherBook ? c.bookId : currentBookId}:${c.chapterIndex}`
    const g = by.get(key)
    if (g) g.ns.push(c.n)
    else by.set(key, { key, chapterIndex: c.chapterIndex, otherBook, ns: [c.n], first: c })
  }
  return [...by.values()]
}

function formatShortTime(ts: number): string {
  const d = new Date(ts)
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  const hh = String(d.getHours()).padStart(2, '0')
  const min = String(d.getMinutes()).padStart(2, '0')
  return `${mm}-${dd} ${hh}:${min}`
}

function makeTempId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `jn_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`
}

interface PeekTarget {
  label: string
  citation?: BookCitation
  href?: string
  allBookCitations: BookCitation[]
}

export default function ReadingNotebook({
  book,
  scene,
  journals,
  canvasItems,
  initialJournalId,
  saveStatus,
  conflictJournal,
  onSave,
  onCreate,
  onDelete,
  onResolveConflict,
  onClose,
}: {
  book: CurrentBook
  scene: ReaderScene | null
  journals: ReadingJournal[]
  canvasItems: CanvasItem[]
  initialJournalId: string | null
  saveStatus: JournalSaveStatus
  conflictJournal: ReadingJournal | null
  onSave: (journal: ReadingJournal, patch: { title: string; contentMd: string; tags: string[] }) => Promise<ReadingJournal | null>
  onCreate: (draft: JournalDraftInput) => Promise<ReadingJournal | null>
  onDelete: (id: string) => Promise<void>
  onResolveConflict: (choice: 'reload' | 'overwrite') => Promise<void>
  onClose: () => void
}) {
  const annotations = useReader((s) => s.annotations)
  const session = useReader((s) => s.session)
  const billing = useReader((s) => s.billing)
  const openBilling = useReader((s) => s.openBilling)
  const refreshBilling = useReader((s) => s.refreshBilling)
  const setShowLogin = useReader((s) => s.setShowLogin)
  const say = useReader((s) => s.say)

  const isCloudApi = getStorageMode() === 'api'
  const isUploadedBook = Boolean(book.meta.status)
  const canCloudAsk = session.status === 'user' && isCloudApi && isUploadedBook
  const isLocalMock = !isCloudApi
  const aiLocked = canCloudAsk && billing?.mode === 'enforce' && !billing.canUseAi

  const [showLeft, setShowLeft] = useState(true)
  const [showRight, setShowRight] = useState(true)
  const [leftTab, setLeftTab] = useState<'list' | 'materials'>('list')
  const [mobilePane, setMobilePane] = useState<'list' | 'editor' | 'agent'>('editor')
  const [search, setSearch] = useState('')
  const [peek, setPeek] = useState<PeekTarget | null>(null)
  const prePeekLeafRef = useRef<number | null>(null)

  useEffect(() => {
    if (!peek) return
    return beginProgressSuppression()
  }, [peek])

  const [activeId, setActiveId] = useState<string | null>(() => {
    if (initialJournalId && journals.some((j) => j.id === initialJournalId)) return initialJournalId
    return journals[0]?.id ?? null
  })
  const activeJournal = useMemo(
    () => (activeId ? journals.find((j) => j.id === activeId) ?? null : null),
    [activeId, journals],
  )

  // Local editor draft buffer (supports writing immediately on an unsaved blank sheet).
  const [draftId, setDraftId] = useState<string>(() => activeJournal?.id ?? makeTempId())
  const [title, setTitle] = useState(activeJournal?.title ?? '')
  const [contentMd, setContentMd] = useState(activeJournal?.contentMd ?? '')
  const [tags, setTags] = useState<string[]>(activeJournal?.tags ?? [])
  const [tagDraft, setTagDraft] = useState('')
  const [liveSelection, setLiveSelection] = useState('')
  const [pinnedExcerpt, setPinnedExcerpt] = useState('')
  const [includeDraft, setIncludeDraft] = useState(true)

  const editorRef = useRef<JournalMarkdownEditorHandle>(null)
  const dirtyRef = useRef(false)
  const editRevRef = useRef(0)
  const saveTimerRef = useRef<number>(0)
  const savingLockRef = useRef(false)
  const draftStateRef = useRef({ activeJournal, draftId, title, contentMd, tags })
  draftStateRef.current = { activeJournal, draftId, title, contentMd, tags }

  // Freeze 3D desk gestures while the full-screen notebook is covering the book.
  useEffect(() => {
    scene?.suspendInteraction(!peek)
    return () => {
      scene?.suspendInteraction(false)
    }
  }, [scene, peek])

  // Sync draft fields when switching active journal externally (e.g., reload after conflict).
  const syncedUpdatedAtRef = useRef<number>(activeJournal?.updatedAt ?? 0)
  useEffect(() => {
    if (!activeJournal) return
    if (activeJournal.id !== draftId) {
      setDraftId(activeJournal.id)
      setTitle(activeJournal.title)
      setContentMd(activeJournal.contentMd)
      setTags(activeJournal.tags)
      setPinnedExcerpt('')
      setLiveSelection('')
      dirtyRef.current = false
      syncedUpdatedAtRef.current = activeJournal.updatedAt
    } else if (!dirtyRef.current && activeJournal.updatedAt > syncedUpdatedAtRef.current) {
      setTitle(activeJournal.title)
      setContentMd(activeJournal.contentMd)
      setTags(activeJournal.tags)
      syncedUpdatedAtRef.current = activeJournal.updatedAt
    }
  }, [activeJournal, draftId])

  const flushSave = useCallback(async (): Promise<ReadingJournal | null> => {
    window.clearTimeout(saveTimerRef.current)
    const snap = draftStateRef.current
    if (!dirtyRef.current) return snap.activeJournal
    if (savingLockRef.current) return snap.activeJournal
    const hasContent = Boolean(snap.title.trim() || snap.contentMd.trim() || snap.tags.length > 0)
    if (!snap.activeJournal && !hasContent) {
      dirtyRef.current = false
      return null
    }
    savingLockRef.current = true
    const savedRev = editRevRef.current
    try {
      const normalizedTitle = deriveJournalTitle(snap.title, snap.contentMd)
      if (!snap.activeJournal) {
        const created = await onCreate({
          id: snap.draftId,
          title: normalizedTitle,
          contentMd: snap.contentMd,
          tags: snap.tags,
        })
        if (created) {
          if (editRevRef.current === savedRev) dirtyRef.current = false
          syncedUpdatedAtRef.current = created.updatedAt
          setActiveId(created.id)
        }
        return created
      }
      const saved = await onSave(snap.activeJournal, {
        title: snap.title,
        contentMd: snap.contentMd,
        tags: snap.tags,
      })
      if (saved) {
        if (editRevRef.current === savedRev) dirtyRef.current = false
        syncedUpdatedAtRef.current = saved.updatedAt
      }
      return saved
    } finally {
      savingLockRef.current = false
      if (dirtyRef.current && editRevRef.current > savedRev) {
        window.clearTimeout(saveTimerRef.current)
        saveTimerRef.current = window.setTimeout(() => {
          void flushSave()
        }, 650)
      }
    }
  }, [onCreate, onSave])

  const scheduleSave = useCallback(() => {
    dirtyRef.current = true
    editRevRef.current += 1
    window.clearTimeout(saveTimerRef.current)
    saveTimerRef.current = window.setTimeout(() => {
      void flushSave()
    }, 650)
  }, [flushSave])

  useEffect(() => () => {
    window.clearTimeout(saveTimerRef.current)
  }, [])

  const wordCount = useMemo(() => countJournalWords(contentMd), [contentMd])

  const handleClose = async () => {
    await flushSave()
    onClose()
  }

  const handleSelectJournal = async (next: ReadingJournal) => {
    if (next.id === activeId) {
      setMobilePane('editor')
      return
    }
    await flushSave()
    setActiveId(next.id)
    setDraftId(next.id)
    setTitle(next.title)
    setContentMd(next.contentMd)
    setTags(next.tags)
    setTagDraft('')
    setLiveSelection('')
    setPinnedExcerpt('')
    dirtyRef.current = false
    syncedUpdatedAtRef.current = next.updatedAt
    setMobilePane('editor')
  }

  const handleNewJournal = async () => {
    await flushSave()
    const freshId = makeTempId()
    setActiveId(null)
    setDraftId(freshId)
    setTitle('')
    setContentMd('')
    setTags([])
    setTagDraft('')
    setLiveSelection('')
    setPinnedExcerpt('')
    dirtyRef.current = false
    syncedUpdatedAtRef.current = 0
    setMobilePane('editor')
    requestAnimationFrame(() => editorRef.current?.focus())
  }

  const handleDeleteJournal = async (target: ReadingJournal) => {
    if (!window.confirm(t('删除读书笔记《{0}》及其关联讨论？', target.title || t('未命名笔记')))) return
    window.clearTimeout(saveTimerRef.current)
    if (target.id === activeId) {
      dirtyRef.current = false
    }
    await onDelete(target.id)
    if (target.id === activeId) {
      const remaining = journals.filter((j) => j.id !== target.id)
      const next = remaining[0] ?? null
      setActiveId(next?.id ?? null)
      setDraftId(next?.id ?? makeTempId())
      setTitle(next?.title ?? '')
      setContentMd(next?.contentMd ?? '')
      setTags(next?.tags ?? [])
      setPinnedExcerpt('')
      setLiveSelection('')
      syncedUpdatedAtRef.current = next?.updatedAt ?? 0
    }
  }

  const addTag = (raw: string) => {
    const next = sanitizeJournalTags([...tags, raw])
    if (next.length !== tags.length) {
      setTags(next)
      scheduleSave()
    }
    setTagDraft('')
  }

  const removeTag = (target: string) => {
    setTags((prev) => prev.filter((tag) => tag !== target))
    scheduleSave()
  }

  const handleInsertMarkdown = (markdown: string, append = false) => {
    const snippet = markdown.trim()
    if (!snippet) return
    editorRef.current?.insertMarkdown(snippet, { append })
    setMobilePane('editor')
    say(t('已插入到读书笔记'))
  }

  const handleExportMd = async () => {
    await flushSave()
    const nowTs = Date.now()
    const obj: ReadingJournal = {
      id: draftId,
      bookId: book.meta.id,
      title: deriveJournalTitle(title, contentMd) || t('未命名读书笔记'),
      contentMd,
      tags,
      wordCount,
      agentThreadId: journalThreadId(draftId),
      createdAt: activeJournal?.createdAt ?? nowTs,
      updatedAt: activeJournal?.updatedAt ?? nowTs,
    }
    const md = formatJournalExportMarkdown(obj, { bookTitle: book.meta.title, bookAuthor: book.meta.author })
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    const safeName = obj.title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 60) || 'reading-note'
    a.href = url
    a.download = `${safeName}.md`
    a.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    say(t('已导出 Markdown 文件'))
  }

  const jumpToBookCitation = useCallback((cite: BookCitation, allBookCitations: BookCitation[]): boolean => {
    if (!scene) return false
    if (!isSameBookCitation(cite, book.meta.id) && cite.bookId) {
      const href = pathForCrossBookCitation(cite.bookId, cite)
      if (href) window.open(href, '_blank', 'noopener,noreferrer')
      return false
    }
    const loc = citationLocator(cite, book.parsed.chapters, book.meta.id)
    if (!loc) {
      say(t('无法在当前版本定位该引用段落'))
      return false
    }
    if (prePeekLeafRef.current === null) prePeekLeafRef.current = scene.turnedLeaves
    scene.resetView()
    scene.revealLocator(loc, { suppressProgress: true })
    setPeek({
      label: `[${cite.n}] ${cite.chapterTitle || book.meta.title}`,
      citation: cite,
      allBookCitations,
    })
    return true
  }, [book, scene, say])

  const jumpToPassageAnchor = useCallback((rawHref: string): boolean => {
    const parsed = parsePassageAnchor(rawHref)
    if (!parsed || !scene || parsed.bookId !== book.meta.id) return false
    if (prePeekLeafRef.current === null) prePeekLeafRef.current = scene.turnedLeaves
    scene.resetView()
    scene.revealLocator(parsed.locator, { suppressProgress: true })
    setPeek({
      label: t('书中原文锚点'),
      href: parsed.url,
      allBookCitations: [],
    })
    return true
  }, [book.meta.id, scene])

  const stepPeekCitation = (delta: -1 | 1) => {
    if (!peek?.citation || peek.allBookCitations.length < 2) return
    const idx = peek.allBookCitations.findIndex((c) => c.n === peek.citation!.n)
    const next = peek.allBookCitations[(Math.max(0, idx) + delta + peek.allBookCitations.length) % peek.allBookCitations.length]
    if (next) jumpToBookCitation(next, peek.allBookCitations)
  }

  // Materials: highlights & inline notes (excluding judou clause marks) + canvas cards.
  const highlights = useMemo(() => (
    annotations
      .filter((a) => a.kind !== 'judou')
      .sort((a, b) => a.locator.chapter - b.locator.chapter || a.locator.start - b.locator.start)
  ), [annotations])

  const filteredJournals = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return journals
    return journals.filter((j) =>
      j.title.toLowerCase().includes(q)
      || j.contentMd.toLowerCase().includes(q)
      || j.tags.some((tag) => tag.toLowerCase().includes(q)),
    )
  }, [journals, search])

  // ---------- Agent Discussion State (isolated per journal thread) ----------
  const threadId = journalThreadId(draftId)
  const [msgs, setMsgs] = useState<AskMsgSnapshot[]>([])
  const [question, setQuestion] = useState('')
  const [historyStatus, setHistoryStatus] = useState<'loading' | 'ready' | 'error'>(canCloudAsk ? 'loading' : 'ready')
  const [historyAttempt, setHistoryAttempt] = useState(0)
  const abortRef = useRef<AbortController | null>(null)
  const opRef = useRef<AskOperation | null>(null)
  const threadScrollRef = useRef<HTMLDivElement>(null)
  const streaming = msgs.some((m) => m.streaming)
  const activeCanAsk = canCloudAsk || isLocalMock

  const followStream = useCallback(async (
    replyId: string,
    op: AskOperation,
    stream: (signal: AbortSignal) => AsyncGenerator<AskEvent>,
  ) => {
    const ctl = new AbortController()
    abortRef.current = ctl
    opRef.current = op
    const updateReply = (fn: (m: AskMsgSnapshot) => AskMsgSnapshot) =>
      setMsgs((prev) => prev.map((m) => (m.id === replyId ? fn(m) : m)))
    try {
      for await (const ev of stream(ctl.signal)) {
        if (ctl.signal.aborted) break
        if (ev.type === 'meta') {
          updateReply((m) => ({ ...m, citations: ev.citations }))
        } else if (ev.type === 'answer') {
          updateReply((m) => ({ ...m, text: ev.text, status: ev.text ? undefined : m.status }))
        } else if (ev.type === 'delta') {
          updateReply((m) => ({ ...m, text: m.text + ev.text }))
        } else if (ev.type === 'tool') {
          const status = ev.name === 'search_book'
            ? t('正在检索全书核验…')
            : ev.name === 'read_book_passage'
              ? t('正在精读原文比对…')
              : ev.name === 'get_book_outline'
                ? t('正在查阅章节目录…')
                : ev.name === 'get_reading_notes'
                  ? t('正在参考你的批注…')
                  : ev.name === 'search_web'
                    ? t('正在检索外部来源…')
                    : t('正在核查…')
          updateReply((m) => ({ ...m, status }))
        } else if (ev.type === 'error') {
          throw new Error(ev.message)
        }
      }
    } catch (err) {
      if (!ctl.signal.aborted) {
        const msg = err instanceof Error ? err.message : t('Something went wrong.')
        updateReply((m) => ({ ...m, text: m.text ? `${m.text}\n\n${msg}` : msg, error: true }))
      }
    } finally {
      if (abortRef.current === ctl) {
        abortRef.current = null
        opRef.current = null
      }
      updateReply((m) => ({
        ...m,
        streaming: false,
        text: m.text || (ctl.signal.aborted ? t('Response stopped.') : t('No response received. Please try again.')),
      }))
      void refreshBilling()
    }
  }, [refreshBilling])

  // Load isolated discussion history whenever active journal changes.
  useEffect(() => {
    abortRef.current?.abort()
    abortRef.current = null
    opRef.current = null
    if (!canCloudAsk) {
      setMsgs([])
      setHistoryStatus('ready')
      return
    }
    if (!activeJournal) {
      setMsgs([])
      setHistoryStatus('ready')
      return
    }
    const ctl = new AbortController()
    setHistoryStatus('loading')
    void getAskHistory(book.meta.id, ctl.signal, threadId)
      .then((history) => {
        if (ctl.signal.aborted) return
        const restored = historyMessagesToUi(history.messages)
        if (history.pending && !restored.some((m) => m.id === history.pending!.messageId)) {
          restored.push({ id: history.pending.messageId, role: 'ai', text: '', streaming: true, status: t('Reconnecting…') })
        }
        setMsgs(restored)
        setHistoryStatus('ready')
        if (history.pending) {
          const op = { bookId: book.meta.id, operationId: history.pending.operationId, threadId }
          void followStream(history.pending.messageId, op, (signal) => askClient.resume(op, signal))
        }
      })
      .catch(() => {
        if (!ctl.signal.aborted) setHistoryStatus('error')
      })
    return () => {
      ctl.abort()
      abortRef.current?.abort()
    }
  }, [canCloudAsk, book.meta.id, threadId, activeJournal?.id, historyAttempt, followStream])

  useEffect(() => {
    const el = threadScrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [msgs])

  const sendReviewQuestion = async (rawPrompt: string) => {
    const q = rawPrompt.trim()
    if (!q || streaming || !activeCanAsk || aiLocked) return
    await flushSave()

    const operationId = makeTempId()
    const replyId = `ai:${operationId}`
    const excerpt = pinnedExcerpt.trim() || undefined
    const boundedDraft = includeDraft ? contentMd.slice(0, JOURNAL_PROMPT_DRAFT_MAX_CHARS) : undefined
    const draftHash = boundedDraft ? computeDraftHash(boundedDraft) : undefined

    setMsgs((prev) => [
      ...prev,
      { id: `u:${operationId}`, role: 'user', text: q, selection: excerpt },
      { id: replyId, role: 'ai', text: '', streaming: true, status: t('正在核查读书笔记…') },
    ])
    setQuestion('')
    setShowRight(true)
    setMobilePane('agent')

    const readingPosition = askReadingPosition(book.parsed.chapters)
    const op: AskOperation = { bookId: book.meta.id, threadId, operationId }
    void followStream(replyId, op, (signal) => askClient.ask({
      bookId: book.meta.id,
      threadId,
      operationId,
      mode: 'journal',
      question: q,
      journalContext: {
        journalId: draftId,
        title: deriveJournalTitle(title, contentMd) || undefined,
        excerpt,
        contentMd: boundedDraft,
        draftHash,
      },
      readingPosition,
    }, signal))
  }

  const stopReview = async () => {
    const op = opRef.current
    abortRef.current?.abort()
    if (op && canCloudAsk) {
      await askClient.cancel(op).catch(() => undefined)
    }
  }

  const handleClearChat = async () => {
    if (!msgs.length) return
    if (!window.confirm(t('清空当前笔记的讨论记录？（不影响笔记正文）'))) return
    await stopReview()
    setMsgs([])
    if (canCloudAsk) {
      await clearAskHistory(book.meta.id, threadId).catch(() => undefined)
    }
  }

  const handleDiscussSelection = () => {
    const sel = liveSelection.trim()
    if (!sel) return
    setPinnedExcerpt(sel)
    setShowRight(true)
    setMobilePane('agent')
  }

  const saveLabel = saveStatus === 'saving'
    ? t('正在保存…')
    : saveStatus === 'error'
      ? t('保存失败')
      : saveStatus === 'conflict'
        ? t('发现更新冲突')
        : saveStatus === 'local'
          ? t('已本地保存')
          : saveStatus === 'saved'
            ? t('已保存')
            : ''

  return (
    <>
      {peek && (
        <div
          className="notebook-peek-bar"
          data-ui
          role="region"
          aria-label={t('返回读书笔记')}
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onWheel={(e) => e.stopPropagation()}
        >
          <button type="button" className="notebook-peek-return" onClick={() => {
            const restoreLeaf = prePeekLeafRef.current
            prePeekLeafRef.current = null
            setPeek(null)
            if (scene && restoreLeaf !== null && scene.turnedLeaves !== restoreLeaf) {
              scene.goToLeaf(restoreLeaf, { suppressProgress: true })
            }
          }}>
            <Icon.notebook size={14} />
            <span>{t('返回笔记')}</span>
          </button>
          {peek.allBookCitations.length > 1 && (
            <button type="button" className="notebook-peek-close" aria-label={t('上一处引用')} onClick={() => stepPeekCitation(-1)}>
              <Icon.left size={14} />
            </button>
          )}
          <span className="notebook-peek-label">{peek.label}</span>
          {peek.allBookCitations.length > 1 && (
            <button type="button" className="notebook-peek-close" aria-label={t('下一处引用')} onClick={() => stepPeekCitation(1)}>
              <Icon.right size={14} />
            </button>
          )}
          <button
            type="button"
            className="notebook-peek-close"
            title={t('关闭笔记并留在当前页')}
            aria-label={t('关闭笔记并留在当前页')}
            onClick={() => {
              prePeekLeafRef.current = null
              setPeek(null)
              void handleClose()
            }}
          >
            <Icon.close size={14} />
          </button>
        </div>
      )}

      <div
        className={'reading-notebook' + (peek ? ' is-peeking' : '')}
        data-ui
        role="dialog"
        aria-modal={!peek}
        aria-hidden={Boolean(peek)}
        aria-label={t('读书笔记工作台')}
        onPointerDown={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        onWheel={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <header className="rn-header">
          <div className="rn-header-left">
            <span className="rn-brand">
              <Icon.notebook size={16} />
              <span>{t('读书笔记')}</span>
            </span>
            <span className="rn-book-name" title={book.meta.title}>{book.meta.title}</span>
            {saveLabel && (
              <span className={'rn-save-pill' + (saveStatus === 'saving' ? ' is-saving' : saveStatus === 'error' || saveStatus === 'conflict' ? ' is-error' : '')}>
                {saveLabel}
              </span>
            )}
          </div>
          <div className="rn-header-right">
            <button
              type="button"
              className={'rn-btn rn-toggle-pane' + (showLeft ? ' is-active' : '')}
              onClick={() => setShowLeft((v) => !v)}
              title={t('切换笔记列表与素材栏')}
            >
              <Icon.list size={14} />
              <span>{t('列表与素材')}</span>
            </button>
            <button
              type="button"
              className={'rn-btn rn-toggle-pane' + (showRight ? ' is-active' : '')}
              onClick={() => setShowRight((v) => !v)}
              title={t('切换 Agent 讨论栏')}
            >
              <Icon.sparkle size={14} />
              <span>{t('Agent 审校')}</span>
            </button>
            <button type="button" className="rn-btn" onClick={() => void handleExportMd()} disabled={!contentMd.trim() && !title.trim()}>
              <Icon.download size={14} />
              <span>{t('导出 MD')}</span>
            </button>
            <button type="button" className="rn-btn primary" onClick={() => void handleNewJournal()}>
              <Icon.plus size={14} />
              <span>{t('新建')}</span>
            </button>
            <button type="button" className="rn-icon-btn" title={t('返回阅读')} aria-label={t('返回阅读')} onClick={() => void handleClose()}>
              <Icon.close size={17} />
            </button>
          </div>
        </header>

        {conflictJournal && (
          <div className="rn-conflict-bar" role="alert">
            <span>{t('这篇笔记在别处被修改过，请选择保留哪一版本。')}</span>
            <div className="rn-conflict-actions">
              <button type="button" onClick={() => {
                dirtyRef.current = false
                editRevRef.current += 1
                void onResolveConflict('reload')
              }}>{t('加载最新')}</button>
              <button type="button" className="primary" onClick={() => void onResolveConflict('overwrite')}>{t('覆盖保存')}</button>
            </div>
          </div>
        )}

        <nav className="rn-mobile-tabs" aria-label={t('笔记工作区切换')}>
          <button type="button" className={mobilePane === 'list' ? 'on' : ''} onClick={() => setMobilePane('list')}>
            {t('列表')} ({journals.length})
          </button>
          <button type="button" className={mobilePane === 'editor' ? 'on' : ''} onClick={() => setMobilePane('editor')}>
            {t('正文')}
          </button>
          <button type="button" className={mobilePane === 'agent' ? 'on' : ''} onClick={() => setMobilePane('agent')}>
            {t('审校讨论')}
          </button>
        </nav>

        <div className="rn-body" data-pane={mobilePane}>
          {(showLeft || mobilePane === 'list') && (
            <aside className="rn-sidebar" aria-label={t('笔记列表与素材')}>
              <div className="rn-sidebar-tabs">
                <button type="button" className={leftTab === 'list' ? 'on' : ''} onClick={() => setLeftTab('list')}>
                  {t('笔记')} ({journals.length})
                </button>
                <button type="button" className={leftTab === 'materials' ? 'on' : ''} onClick={() => setLeftTab('materials')}>
                  {t('素材')} ({highlights.length + canvasItems.length})
                </button>
              </div>

              {leftTab === 'list' ? (
                <>
                  {journals.length > 2 && (
                    <div className="rn-sidebar-tools">
                      <input
                        type="search"
                        className="rn-search"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        placeholder={t('搜索标题、正文或标签…')}
                        aria-label={t('搜索读书笔记')}
                      />
                    </div>
                  )}
                  <div className="rn-sidebar-scroll">
                    {filteredJournals.map((item) => (
                      <div key={item.id} className={'rn-journal-item' + (item.id === activeId ? ' active' : '')}>
                        <button type="button" className="rn-journal-select" onClick={() => void handleSelectJournal(item)}>
                          <strong>{item.title || t('未命名笔记')}</strong>
                          {item.contentMd.trim() && (
                            <span className="rn-journal-excerpt">{journalSummary(item.contentMd, 72)}</span>
                          )}
                          <span className="rn-journal-meta">
                            <span>{t('{0} 字', item.wordCount)}</span>
                            <span>{formatShortTime(item.updatedAt)}</span>
                          </span>
                        </button>
                        <button
                          type="button"
                          className="rn-journal-del"
                          title={t('删除笔记')}
                          aria-label={t('删除笔记')}
                          onClick={() => void handleDeleteJournal(item)}
                        >
                          <Icon.trash size={13} />
                        </button>
                      </div>
                    ))}
                    {!filteredJournals.length && (
                      <p className="rn-empty">
                        {journals.length
                          ? t('没有匹配的读书笔记。')
                          : t('直接在右侧写下你的第一篇读书笔记，支持自动保存与 Agent 纠偏讨论。')}
                      </p>
                    )}
                  </div>
                </>
              ) : (
                <div className="rn-sidebar-scroll">
                  <div className="rn-material-group-title">{t('划线与批注')} ({highlights.length})</div>
                  {highlights.map((a) => {
                    const href = pathForPassage(book.meta.id, a.locator)
                    return (
                      <div key={a.id} className="rn-material-card">
                        <div className="rn-material-quote">“{a.quote}”</div>
                        {a.note?.text && <div className="rn-material-note">{a.note.text}</div>}
                        <div className="rn-material-actions">
                          <button
                            type="button"
                            onClick={() => handleInsertMarkdown(formatHighlightSnippet(a.quote, a.note?.text, href, t('原文')))}
                          >
                            {t('插入到笔记')}
                          </button>
                        </div>
                      </div>
                    )
                  })}
                  {!highlights.length && <p className="rn-empty">{t('本书暂无划线或内联批注。')}</p>}

                  {canvasItems.length > 0 && (
                    <>
                      <div className="rn-material-group-title">{t('书桌画布卡片')} ({canvasItems.length})</div>
                      {canvasItems.map((card) => (
                        <div key={card.id} className="rn-material-card">
                          <div className="rn-material-quote">{card.title || t(canvasKindLabel(card.cardKind))}</div>
                          <div className="rn-material-actions">
                            <button type="button" onClick={() => handleInsertMarkdown(canvasItemToMarkdown(card), true)}>
                              {t('插入 MD')}
                            </button>
                          </div>
                        </div>
                      ))}
                    </>
                  )}
                </div>
              )}
            </aside>
          )}

          <main className="rn-main">
            <div className="rn-sheet-scroll">
              <div className="rn-sheet-inner">
                <input
                  type="text"
                  className="rn-title-input"
                  value={title}
                  maxLength={120}
                  placeholder={t('笔记标题（留空则自动取首行）')}
                  aria-label={t('笔记标题')}
                  onChange={(e) => {
                    setTitle(e.target.value)
                    scheduleSave()
                  }}
                />
                <div className="rn-tags-row">
                  {tags.map((tag) => (
                    <span key={tag} className="rn-tag-chip">
                      #{tag}
                      <button type="button" aria-label={t('移除标签')} onClick={() => removeTag(tag)}>
                        <Icon.close size={10} />
                      </button>
                    </span>
                  ))}
                  <input
                    type="text"
                    className="rn-tag-input"
                    value={tagDraft}
                    maxLength={24}
                    placeholder={t('+ 添加标签（回车）')}
                    aria-label={t('添加标签')}
                    onChange={(e) => setTagDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing) return
                      if ((e.key === 'Enter' || e.key === ',') && tagDraft.trim()) {
                        e.preventDefault()
                        addTag(tagDraft)
                      }
                    }}
                  />
                </div>
                <JournalMarkdownEditor
                  key={draftId}
                  ref={editorRef}
                  value={contentMd}
                  onChange={(next) => {
                    setContentMd(next)
                    scheduleSave()
                  }}
                  onSelectionChange={setLiveSelection}
                  onOpenAnchor={jumpToPassageAnchor}
                />
              </div>
            </div>
            <div className="rn-selection-bar">
              <div className="rn-sel-meta">
                <span className="rn-word-count">{t('{0} 字', wordCount)}</span>
                {liveSelection && (
                  <span className="rn-sel-preview" title={liveSelection}>
                    {t('已选：{0}', liveSelection)}
                  </span>
                )}
              </div>
              <div className="rn-selection-actions">
                {liveSelection && (
                  <button type="button" className="rn-ask-excerpt-btn" onClick={handleDiscussSelection}>
                    <Icon.sparkle size={12} />
                    <span>{t('核查选中段')}</span>
                  </button>
                )}
              </div>
            </div>
          </main>

          {(showRight || mobilePane === 'agent') && (
            <aside className="rn-agent" aria-label={t('Agent 审校讨论')}>
              <div className="rn-agent-head">
                <div className="rn-agent-title">
                  <Icon.sparkle size={15} />
                  <strong>{t('伴读审校')}</strong>
                  <span>{isLocalMock ? t('离线演示') : t('独立对话')}</span>
                </div>
                <div className="rn-agent-head-actions">
                  <button type="button" className="rn-agent-clear" disabled={!msgs.length} onClick={() => void handleClearChat()}>
                    {t('清空')}
                  </button>
                </div>
              </div>

              <div className="rn-agent-context">
                <div className="rn-agent-context-head">
                  <span>{pinnedExcerpt ? t('正在核查选中段落') : t('讨论范围')}</span>
                  {pinnedExcerpt && (
                    <button type="button" onClick={() => setPinnedExcerpt('')}>
                      {t('改为整篇草稿')}
                    </button>
                  )}
                </div>
                {pinnedExcerpt ? (
                  <blockquote>{pinnedExcerpt.length > 180 ? `${pinnedExcerpt.slice(0, 177)}…` : pinnedExcerpt}</blockquote>
                ) : (
                  <label className="rn-draft-toggle">
                    <input type="checkbox" checked={includeDraft} onChange={(e) => setIncludeDraft(e.target.checked)} />
                    <span>{t('自动附带当前笔记草稿（未变化时复用缓存）')}</span>
                  </label>
                )}
              </div>

              <div className="rn-agent-thread" ref={threadScrollRef} role="log" aria-live="polite">
                {canCloudAsk && historyStatus === 'loading' && (
                  <p className="rn-agent-status">{t('正在加载这篇笔记的讨论记录…')}</p>
                )}
                {canCloudAsk && historyStatus === 'error' && (
                  <div className="rn-agent-status">
                    <p>{t('讨论记录加载失败。')}</p>
                    <button type="button" className="rn-btn" onClick={() => setHistoryAttempt((v) => v + 1)}>
                      {t('Try again')}
                    </button>
                  </div>
                )}
                {historyStatus === 'ready' && !msgs.length && (
                  <div className="rn-agent-welcome">
                    <h3>{t('边写边校，有据可查')}</h3>
                    <p>{t('Agent 会检索本书原文核验你笔记里的事实、引文与逻辑，给出可点击核对的出处和修改建议。')}</p>
                    <div className="rn-quick-list">
                      {QUICK_REVIEW_PROMPTS.map((prompt) => (
                        <button
                          key={prompt}
                          type="button"
                          disabled={!activeCanAsk || aiLocked}
                          onClick={() => void sendReviewQuestion(t(prompt))}
                        >
                          <span>{t(prompt)}</span>
                          <Icon.right size={13} />
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {msgs.map((m) => (
                  <div key={m.id} className={'rn-msg ' + m.role + (m.error ? ' err' : '')}>
                    {m.role === 'ai' ? (
                      <>
                        {m.streaming && m.status && <p className="rn-agent-status" style={{ textAlign: 'left', margin: '0 0 6px' }}>{m.status}</p>}
                        {m.text && (
                          <Suspense fallback={<p>{m.text}</p>}>
                            <AnswerText
                              streaming={m.streaming}
                              interrupted={m.interrupted}
                              text={m.text}
                              citations={m.citations}
                              book={book}
                              onNavigate={(loc) => {
                                if (!scene) return
                                if (prePeekLeafRef.current === null) prePeekLeafRef.current = scene.turnedLeaves
                                scene.resetView()
                                scene.revealLocator(loc, { suppressProgress: true })
                                setPeek({ label: t('书中引用段落'), allBookCitations: [] })
                              }}
                            />
                          </Suspense>
                        )}
                        {!!m.citations?.length && (
                          <div className="rn-agent-cites">
                            {m.citations.filter((c) => c.kind === 'web').map((c) => webSourceUrl(c.url) && (
                              <a key={'w-' + c.n} href={c.url} target="_blank" rel="noopener noreferrer" title={c.snippet}>
                                <b>{c.n}</b><span>{t('Web')}: {c.title}</span>
                              </a>
                            ))}
                            {(() => {
                              const groups = groupCitations(m.citations!, book.meta.id)
                              const allBook = m.citations!.filter((c): c is BookCitation => c.kind !== 'web')
                              return groups.map((g) => (
                                <button
                                  key={g.key}
                                  type="button"
                                  title={g.first.snippet}
                                  onClick={() => jumpToBookCitation(g.first, allBook)}
                                >
                                  <b>{g.ns.join('·')}</b>
                                  <span>{g.otherBook ? `${g.first.bookTitle || t('Another book')} · ` : ''}{g.first.chapterTitle ?? t('Section {0}', g.chapterIndex + 1)}</span>
                                </button>
                              ))
                            })()}
                          </div>
                        )}
                        {!m.streaming && m.text && !m.error && (
                          <div className="rn-msg-actions">
                            <button type="button" onClick={() => handleInsertMarkdown(m.text, true)}>
                              {t('追加到笔记末尾')}
                            </button>
                          </div>
                        )}
                      </>
                    ) : (
                      <>
                        {m.selection && <blockquote>{m.selection.length > 140 ? `${m.selection.slice(0, 137)}…` : m.selection}</blockquote>}
                        {m.text}
                      </>
                    )}
                  </div>
                ))}
              </div>

              {!activeCanAsk && (
                <div className="rn-agent-notice">
                  <span>{!isUploadedBook ? t('当前为本地样书；上传到云端书架后可调用全书 RAG 核查。') : t('登录后即可让 Agent 基于本书原文核查和讨论这篇笔记。')}</span>
                  {isUploadedBook && session.status !== 'user' && (
                    <button type="button" onClick={() => void setShowLogin(true)}>{t('Sign in to chat')}</button>
                  )}
                </div>
              )}

              {aiLocked && (
                <div className="rn-agent-notice">
                  <span>{billing?.plan === 'pro' ? t('你的 Credits 余额不足，充值后可继续讨论。') : t('AI 伴读需要 Pro 订阅或 Credits。')}</span>
                  <button type="button" onClick={() => openBilling({ tab: billing?.plan === 'pro' ? 'topup' : 'plans' })}>
                    {billing?.plan === 'pro' ? t('Buy Credits') : t('Subscribe to unlock')}
                  </button>
                </div>
              )}

              <form
                className="rn-agent-composer"
                onSubmit={(e) => {
                  e.preventDefault()
                  void sendReviewQuestion(question)
                }}
              >
                <textarea
                  rows={2}
                  maxLength={4000}
                  value={question}
                  disabled={!activeCanAsk || aiLocked || historyStatus !== 'ready'}
                  onChange={(e) => setQuestion(e.target.value)}
                  placeholder={pinnedExcerpt ? t('针对选中段落提问或要求核查…') : t('问问 Agent 这篇笔记有哪些疏漏…')}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      void sendReviewQuestion(question)
                    }
                  }}
                />
                {streaming ? (
                  <button type="button" className="rn-send-btn" title={t('Stop response')} aria-label={t('Stop response')} onClick={() => void stopReview()}>
                    <Icon.stop size={15} />
                  </button>
                ) : (
                  <button
                    type="submit"
                    className="rn-send-btn"
                    disabled={!question.trim() || !activeCanAsk || aiLocked || historyStatus !== 'ready'}
                    title={t('Send')}
                    aria-label={t('Send')}
                  >
                    <Icon.send size={15} />
                  </button>
                )}
              </form>
            </aside>
          )}
        </div>
      </div>
    </>
  )
}
