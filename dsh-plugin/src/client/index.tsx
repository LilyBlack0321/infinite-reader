import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { PANEL_ID, PLUGIN_ID, RIGHT_TAB_KIND } from '../types.ts'
import { en, zh, type InfiniteReaderLocaleKey } from './locales.ts'
import './panel.css'
import { ReaderIcon } from './ReaderIcon.tsx'
import { ReaderPanel } from './ReaderPanel.tsx'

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

function makeTranslate(raw: LocalizedProps['t']) {
  return (key: InfiniteReaderLocaleKey, params?: Record<string, string | number>) =>
    raw(key, params)
}

export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'infinite-reader: locale')
  const t = ctx.locale.bind(NS)

  const openInSidebar = () => {
    const sidebarRight = ctx.get('sidebarRight') as { openTab?: (kind: string) => void } | undefined
    sidebarRight?.openTab?.(RIGHT_TAB_KIND)
  }

  function MainPanel({ t: slotT }: LocalizedProps) {
    return (
      <ReaderPanel
        compact={false}
        t={makeTranslate(slotT)}
        onOpenInSidebar={ctx.get('sidebarRight') ? openInSidebar : undefined}
      />
    )
  }

  function SidebarTabBody({ t: slotT, inputActions }: MaybeChatProps) {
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
        t={makeTranslate(slotT)}
        onQuoteInChat={onQuoteInChat}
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
