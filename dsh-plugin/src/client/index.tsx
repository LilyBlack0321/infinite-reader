import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useEffect, useState } from 'react'
import { PANEL_ID, PLUGIN_ID, RIGHT_TAB_KIND, type HandoverAskResponse } from '../types.ts'
import { readerClientApi } from './api.ts'
import { en, zh, type InfiniteReaderLocaleKey } from './locales.ts'
import './panel.css'
import { ReaderIcon } from './ReaderIcon.tsx'
import { ReaderPanel, type HandoverAskEvent } from './ReaderPanel.tsx'

const NS = 'infiniteReader'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    infiniteReader: InfiniteReaderLocaleKey
  }
}

export const inject = ['slots', 'locale', 'layout', 'sidebarRightTabs']

type LocalizedProps = PropsLocale<'infiniteReader'>

interface MaybeChatProps extends LocalizedProps {
  readonly inputActions?: {
    insertQuote?(text: string, summary?: { label: string }): boolean
  }
}

interface MaybeUiWorkspace {
  openSession?(sessionId: string): void
}

interface MaybeSidebarRight {
  openTab?(kind: string): void
  openTabIn?(sessionId: string, kind: string): string | undefined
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

  let pendingSidebarBookUrl: string | null = null
  const pendingListeners = new Set<(url: string) => void>()

  const pushSidebarBookUrl = (bookId: string) => {
    const url = `/api/infinite-reader/app/book/${encodeURIComponent(bookId)}`
    pendingSidebarBookUrl = url
    for (const listener of pendingListeners) listener(url)
  }

  const consumePendingSidebarBookUrl = (): string | null => {
    const next = pendingSidebarBookUrl
    pendingSidebarBookUrl = null
    return next
  }

  const openInSidebar = () => {
    const sidebarRight = ctx.get('sidebarRight') as MaybeSidebarRight | undefined
    sidebarRight?.openTab?.(RIGHT_TAB_KIND)
  }

  const handleHandoverAsk = async (
    payload: HandoverAskEvent,
    options: { fromMainPanel: boolean },
  ): Promise<{ response: HandoverAskResponse; promptError?: string }> => {
    const response = await readerClientApi.handoverAsk({
      bookId: payload.bookId,
      bookTitle: payload.bookTitle,
      author: payload.author ?? null,
    })

    const uiWorkspace = ctx.get('uiWorkspace') as MaybeUiWorkspace | undefined
    const sidebarRight = ctx.get('sidebarRight') as MaybeSidebarRight | undefined
    const sessions = ctx.get('sessions') as MaybeSessions | undefined

    if (options.fromMainPanel) {
      pushSidebarBookUrl(payload.bookId)
    }

    uiWorkspace?.openSession?.(response.sessionId)

    if (options.fromMainPanel) {
      openSidebarTabWithRetry(sidebarRight, response.sessionId, RIGHT_TAB_KIND)
    }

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
        if (conversation?.send) {
          await conversation.send(promptText)
        } else {
          promptError = 'DSH session prompt API is unavailable.'
        }
      }
    } catch (err) {
      promptError = err instanceof Error ? err.message : String(err)
    }

    return { response, ...(promptError ? { promptError } : {}) }
  }

  function MainPanel({ t: slotT }: LocalizedProps) {
    return (
      <ReaderPanel
        compact={false}
        t={makeTranslate(slotT)}
        onOpenInSidebar={ctx.get('sidebarRight') ? openInSidebar : undefined}
        onHandoverAsk={(payload) => handleHandoverAsk(payload, { fromMainPanel: true })}
      />
    )
  }

  function SidebarTabBody({ t: slotT, inputActions }: MaybeChatProps) {
    const [initialUrl] = useState<string>(() => consumePendingSidebarBookUrl() ?? '/api/infinite-reader/app/shelf')
    const [overrideUrl, setOverrideUrl] = useState<string | null>(null)

    useEffect(() => {
      const listener = (url: string) => {
        pendingSidebarBookUrl = null
        setOverrideUrl(url)
      }
      pendingListeners.add(listener)
      return () => {
        pendingListeners.delete(listener)
      }
    }, [])

    const onQuoteInChat = inputActions?.insertQuote
      ? (text: string, label: string) => {
          try {
            return Boolean(inputActions.insertQuote?.(text, label ? { label } : undefined))
          } catch {
            return false
          }
        }
      : undefined

    return (
      <ReaderPanel
        compact
        initialAppUrl={overrideUrl ?? initialUrl}
        t={makeTranslate(slotT)}
        onQuoteInChat={onQuoteInChat}
        onHandoverAsk={(payload) => handleHandoverAsk(payload, { fromMainPanel: false })}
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
