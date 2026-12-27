import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useEffect, useState } from 'react'
import { PANEL_ID, PLUGIN_ID, RIGHT_TAB_KIND } from '../types.ts'
import { readerClientApi } from './api.ts'
import { en, zh, type InfiniteReaderLocaleKey } from './locales.ts'
import './panel.css'
import { ReaderIcon } from './ReaderIcon.tsx'
import { ReaderPanel, type HandoverAskEvent, type HandoverAskResult } from './ReaderPanel.tsx'

const NS = 'infiniteReader'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    infiniteReader: InfiniteReaderLocaleKey
  }
}

export const inject = ['slots', 'locale', 'layout', 'sidebarRightTabs']

type LocalizedProps = PropsLocale<'infiniteReader'>

interface MaybeChatProps extends LocalizedProps {
  readonly sessionId?: string
  readonly inputActions?: {
    insertQuote?(text: string, summary?: { label: string }): boolean
  }
}

interface MaybeUiWorkspace {
  openSession?(sessionId: string): void
}

interface MaybeSidebarRight {
  readonly mounted?: {
    getSnapshot?(): string | undefined
    subscribe?(listener: () => void): () => void
  }
  openTab?(kind: string): void
  openTabIn?(sessionId: string, kind: string): string | undefined
}

interface MaybeLayout {
  readonly panelInfo?: {
    getSnapshot?(): { readonly activePanelId?: string | null }
    subscribe?(listener: () => void): () => void
  }
}

interface MaybeSessionBinding {
  readonly session?: {
    prompt?(
      content: ReadonlyArray<{ readonly type: 'text'; readonly text: string }>,
      mode: 'queue' | 'steer',
    ): Promise<unknown>
    beginSubmission?(input: {
      readonly mode: 'queue' | 'steer'
      readonly text: string
      readonly attachments: readonly []
    }): { readonly requestId: string; abandon(): void }
  }
}

interface MaybeSessionReference {
  readonly ready: Promise<MaybeSessionBinding>
}

interface MaybeSessions {
  using?<T>(
    target: string,
    options: { readonly source: 'mainView' },
    operation: (ref: MaybeSessionReference) => T | Promise<T>,
  ): Promise<T>
}

interface MaybeConversation {
  send?(text: string): Promise<void>
}

function makeTranslate(raw: LocalizedProps['t']) {
  return (key: InfiniteReaderLocaleKey, params?: Record<string, string | number>) =>
    raw(key, params)
}

function formatHandoverPrompt(payload: HandoverAskEvent): string {
  const metaLines: string[] = [
    `[Infinite Reader 伴读上下文]`,
    `书籍：《${payload.bookTitle}》${payload.author ? ` — ${payload.author}` : ''}`,
    `bookId: ${payload.bookId}`,
  ]
  if (payload.readingPosition) {
    const pos = payload.readingPosition
    const chapterParts = [
      pos.chapterTitle ? `章节：${pos.chapterTitle}` : '',
      pos.chapterHref ? `href：${pos.chapterHref}` : '',
      `clientSectionIndex: ${pos.chapter}（客户端章节序号，可能与 get_outline 零基索引不同，查书请优先使用 href）, offset: ${pos.start}`,
    ].filter(Boolean)
    if (chapterParts.length > 0) metaLines.push(chapterParts.join(' · '))
  }
  metaLines.push(
    `工具提示：如需查阅本书原文、目录、语义检索或划线笔记，请直接调用 infinite_reader_* 工具（传入 bookId "${payload.bookId}"）。`,
  )

  const sections: string[] = [metaLines.join('\n')]
  if (payload.selection?.text?.trim()) {
    const clipped =
      payload.selection.text.length > 2400
        ? `${payload.selection.text.slice(0, 2399)}…`
        : payload.selection.text
    const chapterPrefix = payload.selection.chapterTitle ? `摘录（${payload.selection.chapterTitle}）：\n` : '摘录：\n'
    const blockquote = clipped.split(/\r?\n/).map((line) => `> ${line}`).join('\n')
    sections.push(`${chapterPrefix}${blockquote}`)
  }
  sections.push(payload.question.trim())
  return sections.join('\n\n')
}

function buildBookAppUrl(payload: Pick<HandoverAskEvent, 'bookId' | 'selection' | 'readingPosition'>): string {
  const base = `/api/infinite-reader/app/book/${encodeURIComponent(payload.bookId)}`
  const anchor = payload.selection?.anchor as { chapter?: unknown; start?: unknown; end?: unknown } | undefined
  if (
    anchor
    && typeof anchor.chapter === 'number' && Number.isSafeInteger(anchor.chapter) && anchor.chapter >= 0
    && typeof anchor.start === 'number' && Number.isSafeInteger(anchor.start) && anchor.start >= 0
    && typeof anchor.end === 'number' && Number.isSafeInteger(anchor.end) && anchor.end > anchor.start
  ) {
    return `${base}#passage=${anchor.chapter}:${anchor.start}:${anchor.end}`
  }
  const pos = payload.readingPosition
  if (
    pos
    && typeof pos.chapter === 'number' && Number.isSafeInteger(pos.chapter) && pos.chapter >= 0
    && typeof pos.start === 'number' && Number.isSafeInteger(pos.start) && pos.start >= 0
  ) {
    return `${base}#passage=${pos.chapter}:${pos.start}:${pos.start + 1}`
  }
  return base
}

function openSidebarTabWithRetry(
  sidebarRight: MaybeSidebarRight | undefined,
  sessionId: string,
  kind: string,
): void {
  if (!sidebarRight) return
  if (sidebarRight.openTabIn) {
    const delays = [0, 60, 180, 400, 800, 1400]
    let attempt = 0
    const tryOpen = () => {
      try {
        const opened = sidebarRight.openTabIn?.(sessionId, kind)
        if (opened) return
      } catch {
        /* wait for sidebar store adoption after openSession */
      }
      attempt += 1
      if (attempt < delays.length) {
        setTimeout(tryOpen, delays[attempt])
      } else {
        try {
          sidebarRight.openTab?.(kind)
        } catch {
          /* ignore */
        }
      }
    }
    tryOpen()
    return
  }
  try {
    sidebarRight.openTab?.(kind)
  } catch {
    /* ignore */
  }
}

export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'infinite-reader: locale')
  const t = ctx.locale.bind(NS)

  const sessionBooks = new Map<string, string>()
  const latestSessionUrls = new Map<string, string>()
  const sessionUrlListeners = new Map<string, Set<(url: string) => void>>()
  const autoOpenedSessions = new Set<string>()
  let sessionsLoaded = false
  let sessionsInFlight: Promise<void> | null = null

  const refreshSessionBooks = (): Promise<void> => {
    if (sessionsInFlight) return sessionsInFlight
    const task = readerClientApi.sessions()
      .then((res) => {
        sessionBooks.clear()
        for (const [sid, info] of Object.entries(res?.sessions ?? {})) {
          if (info?.bookId) sessionBooks.set(sid, info.bookId)
        }
        sessionsLoaded = true
      })
      .catch(() => {
        /* ignore when signed out or host unavailable */
      })
      .finally(() => {
        if (sessionsInFlight === task) sessionsInFlight = null
      })
    sessionsInFlight = task
    return task
  }

  const resolveSessionAppUrl = (sessionId: string | undefined): string | null => {
    if (!sessionId) return '/api/infinite-reader/app/shelf'
    const exact = latestSessionUrls.get(sessionId)
    if (exact) return exact
    const bookId = sessionBooks.get(sessionId)
    if (bookId) return `/api/infinite-reader/app/book/${encodeURIComponent(bookId)}`
    return null
  }

  const notifySessionUrl = (sessionId: string, url: string) => {
    const listeners = sessionUrlListeners.get(sessionId)
    if (!listeners) return
    for (const listener of listeners) listener(url)
  }

  const openInSidebar = () => {
    const sidebarRight = ctx.get('sidebarRight') as MaybeSidebarRight | undefined
    sidebarRight?.openTab?.(RIGHT_TAB_KIND)
  }

  const openSession = (sessionId: string) => {
    const uiWorkspace = ctx.get('uiWorkspace') as MaybeUiWorkspace | undefined
    const sidebarRight = ctx.get('sidebarRight') as MaybeSidebarRight | undefined
    autoOpenedSessions.add(sessionId)
    const targetUrl = resolveSessionAppUrl(sessionId)
    if (targetUrl) notifySessionUrl(sessionId, targetUrl)
    uiWorkspace?.openSession?.(sessionId)
    // Open the matching book page beside the conversation only when the user opens the session.
    openSidebarTabWithRetry(sidebarRight, sessionId, RIGHT_TAB_KIND)
  }

  const isSessionOnScreen = (sessionId: string): boolean => {
    const layout = ctx.get('layout') as MaybeLayout | undefined
    const sidebarRight = ctx.get('sidebarRight') as MaybeSidebarRight | undefined
    const activePanelId = layout?.panelInfo?.getSnapshot?.().activePanelId
    if (activePanelId !== null && activePanelId !== undefined) return false
    return sidebarRight?.mounted?.getSnapshot?.() === sessionId
  }

  // Auto-open the book's reader page in the right sidebar whenever a mapped book session is selected
  // from DSH's native workspace sidebar (without interfering with regular coding sessions).
  ctx.effect(() => {
    const sidebarRight = ctx.get('sidebarRight') as MaybeSidebarRight | undefined
    const layout = ctx.get('layout') as MaybeLayout | undefined
    let disposed = false

    const syncMountedSession = async () => {
      if (disposed) return
      const activePanelId = layout?.panelInfo?.getSnapshot?.().activePanelId
      if (activePanelId !== null && activePanelId !== undefined) return
      const sessionId = sidebarRight?.mounted?.getSnapshot?.()
      if (!sessionId || autoOpenedSessions.has(sessionId)) return
      if (!latestSessionUrls.has(sessionId) && !sessionBooks.has(sessionId)) {
        await refreshSessionBooks()
        if (disposed) return
      }
      if (!latestSessionUrls.has(sessionId) && !sessionBooks.has(sessionId)) return
      if (sidebarRight?.mounted?.getSnapshot?.() !== sessionId) return
      const curPanel = layout?.panelInfo?.getSnapshot?.().activePanelId
      if (curPanel !== null && curPanel !== undefined) return
      autoOpenedSessions.add(sessionId)
      openSidebarTabWithRetry(sidebarRight, sessionId, RIGHT_TAB_KIND)
    }

    void refreshSessionBooks().then(() => syncMountedSession())
    const offMounted = sidebarRight?.mounted?.subscribe?.(() => { void syncMountedSession() })
    const offPanel = layout?.panelInfo?.subscribe?.(() => { void syncMountedSession() })
    return () => {
      disposed = true
      offMounted?.()
      offPanel?.()
    }
  }, 'infinite-reader: sync right sidebar with book sessions')

  const handleHandoverAsk = async (
    payload: HandoverAskEvent,
  ): Promise<HandoverAskResult> => {
    const response = await readerClientApi.handoverAsk({
      bookId: payload.bookId,
      bookTitle: payload.bookTitle,
      author: payload.author ?? null,
    })

    sessionBooks.set(response.sessionId, payload.bookId)
    latestSessionUrls.set(response.sessionId, buildBookAppUrl(payload))

    const sessions = ctx.get('sessions') as MaybeSessions | undefined
    const alreadyOpen = isSessionOnScreen(response.sessionId)
    const promptText = formatHandoverPrompt(payload)
    let promptError: string | undefined
    try {
      if (sessions?.using) {
        await sessions.using(response.sessionId, { source: 'mainView' }, async (ref) => {
          const binding = await ref.ready
          const promptFn = binding.session?.prompt
          if (!promptFn) {
            throw new Error('session.prompt unavailable')
          }
          const result = (await promptFn.call(binding.session, [{ type: 'text', text: promptText }], 'queue')) as
            | { readonly ok?: boolean; readonly error?: { readonly message?: string } }
            | undefined
          if (result && result.ok === false) {
            throw new Error(result.error?.message || 'Prompt rejected by DSH session')
          }
        })
      } else {
        const conversation = ctx.get('conversation') as MaybeConversation | undefined
        if (conversation?.send && alreadyOpen) {
          await conversation.send(promptText)
        } else {
          promptError = 'DSH session prompt API is unavailable.'
        }
      }
    } catch (err) {
      promptError = err instanceof Error ? err.message : String(err)
    }

    // Only switch after the prompt is durably queued so failures never discard the user's question/highlight.
    // openSession() also opens the matching book page (with #passage=...) in the right sidebar.
    if (!promptError && !alreadyOpen) {
      openSession(response.sessionId)
    }
    const hasWorkspaceWarn = Boolean(response.warning?.split(',').some((w) => w.startsWith('workspace_')))

    return {
      response,
      alreadyOpen: alreadyOpen || (!promptError && !hasWorkspaceWarn),
      ...(promptError ? { promptError } : {}),
    }
  }

  function MainPanel({ t: slotT }: LocalizedProps) {
    return (
      <ReaderPanel
        compact={false}
        t={makeTranslate(slotT)}
        onOpenInSidebar={ctx.get('sidebarRight') ? openInSidebar : undefined}
        onOpenSession={ctx.get('uiWorkspace') ? openSession : undefined}
        onHandoverAsk={handleHandoverAsk}
      />
    )
  }

  function SidebarTabBody({ t: slotT, inputActions, sessionId }: MaybeChatProps) {
    const [appUrl, setAppUrl] = useState<string | null>(() => {
      const immediate = resolveSessionAppUrl(sessionId)
      if (immediate) return immediate
      return sessionsLoaded ? '/api/infinite-reader/app/shelf' : null
    })

    useEffect(() => {
      if (!sessionId) {
        setAppUrl((prev) => prev ?? '/api/infinite-reader/app/shelf')
        return
      }
      let cancelled = false
      let listeners = sessionUrlListeners.get(sessionId)
      if (!listeners) {
        listeners = new Set()
        sessionUrlListeners.set(sessionId, listeners)
      }
      const onTargetUrl = (url: string) => {
        if (!cancelled) setAppUrl(url)
      }
      listeners.add(onTargetUrl)
      if (!resolveSessionAppUrl(sessionId)) {
        void refreshSessionBooks().then(() => {
          if (cancelled) return
          setAppUrl(resolveSessionAppUrl(sessionId) ?? '/api/infinite-reader/app/shelf')
        })
      }
      return () => {
        cancelled = true
        listeners?.delete(onTargetUrl)
        if (listeners && listeners.size === 0) sessionUrlListeners.delete(sessionId)
      }
    }, [sessionId])

    const onQuoteInChat = inputActions?.insertQuote
      ? (text: string, label: string) => {
          try {
            return Boolean(inputActions.insertQuote?.(text, label ? { label } : undefined))
          } catch {
            return false
          }
        }
      : undefined

    if (!appUrl) return null

    return (
      <ReaderPanel
        compact
        initialAppUrl={appUrl}
        t={makeTranslate(slotT)}
        onOpenSession={ctx.get('uiWorkspace') ? openSession : undefined}
        onQuoteInChat={onQuoteInChat}
        onHandoverAsk={handleHandoverAsk}
      />
    )
  }

  ctx.effect(() =>
    ctx.sidebarRightTabs.register({
      id: PLUGIN_ID,
      kind: RIGHT_TAB_KIND,
      keepMounted: true,
      title: () => t('panelTitle'),
      guide: [
        {
          id: PANEL_ID,
          order: 30,
          title: () => t('panelTitle'),
          description: () => t('guideDescription'),
        },
      ],
    }),
  'infinite-reader: right sidebar tab type')

  ctx.effect(() =>
    ctx.slots.inject('main', () =>
      ctx.slots.register(
        { name: 'main', key: PANEL_ID as MainPanelId, locale: NS },
        MainPanel,
      ),
    ),
  'infinite-reader: main panel')

  ctx.effect(() =>
    ctx.slots.inject('sidebar.panellist', () =>
      ctx.slots.register(
        {
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 20,
          label: () => t('panelTitle'),
          locale: NS,
        },
        ReaderIcon,
      ),
    ),
  'infinite-reader: sidebar entry')

  ctx.effect(() =>
    ctx.slots.inject('sidebar.right.pane.tab', () =>
      ctx.slots.register(
        { name: 'sidebar.right.pane.tab', key: PLUGIN_ID, locale: NS },
        SidebarTabBody,
      ),
    ),
  'infinite-reader: right sidebar tab body')
}
