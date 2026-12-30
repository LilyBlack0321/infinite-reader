/** Shared Host/Client types for the Infinite Reader DSH plugin. */

export const PLUGIN_ID = 'dsh-plugin-infinite-reader'
export const PANEL_ID = 'infinite-reader'
export const RIGHT_TAB_KIND = 'infinite-reader'
export const PROXY_PREFIX = '/api/infinite-reader'
export const CREDENTIAL_SCOPE = 'infinite-reader'
export const CREDENTIAL_ID = 'account'
export const DEFAULT_BASE_URL = 'https://ereader.space'

export interface PluginConfig {
  /** Base origin of the hosted Infinite Reader Worker (default: https://ereader.space). */
  baseUrl: string
  /** Permit http:// loopback origins (localhost / 127.0.0.1 / ::1) for local wrangler dev. */
  allowLoopbackHttp: boolean
  /** Request timeout in milliseconds for API and proxy control calls. */
  requestTimeoutMs: number
  /** Enable persistent Host-side disk caching for offline reading across restarts (default: true). */
  cacheEnabled: boolean
  /** Maximum persistent disk cache budget in MiB (default: 1024). */
  maxCacheMb: number
  /** Run mindmap, text-atlas place extraction, and chapter slides via DSH ctx.llm when available (default: 'dsh'). */
  localAiMode: 'dsh' | 'cloud'
}

export interface PluginUpdateResponse {
  readonly currentVersion: string
  readonly latestVersion: string | null
  readonly updateAvailable: boolean
  readonly downloadUrl: string | null
  readonly latestUrl: string | null
  readonly sha512: string | null
  readonly publishedAt: string | null
  readonly commit: string | null
  readonly notes: string | null
  readonly checkedAt: number
  readonly error: string | null
}

export interface CacheStatusResponse {
  readonly enabled: boolean
  readonly totalBytes: number
  readonly assetBytes: number
  readonly userBytes: number
  readonly shellBytes: number
  readonly entryCount: number
  readonly maxBytes: number
}

export interface StoredAccountGrant {
  readonly baseUrl: string
  readonly token: string
  readonly userId: string
  readonly email: string
  readonly name: string | null
  readonly avatarUrl: string | null
  readonly expiresAt: number | null
  readonly savedAt: number
}

export interface AccountUserSummary {
  readonly id: string
  readonly email: string
  readonly name: string | null
  readonly avatar_url: string | null
  readonly can_view_cost_debug?: boolean
}

export interface BillingSummary {
  readonly mode: 'off' | 'shadow' | 'enforce'
  readonly bypassed: boolean
  readonly plan: 'free' | 'pro'
  readonly canUseAi: boolean
  readonly credits: {
    readonly total: number
    readonly subscription: number
    readonly topup: number
    readonly nextExpiryAt: number | null
  }
}

export interface PluginAuthProviders {
  readonly email: boolean
  readonly google: boolean
  readonly termsVersion: string
}

/** Safe status projection returned to the browser; never contains the raw bearer token. */
export interface PluginStatusResponse {
  readonly connected: boolean
  readonly baseUrl: string
  readonly email: string | null
  readonly userId: string | null
  readonly name: string | null
  readonly expiresAt: number | null
  readonly termsUrl: string
  readonly providers: PluginAuthProviders | null
  readonly user: AccountUserSummary | null
  readonly billing: BillingSummary | null
  readonly errorCode: string | null
  readonly errorMessage: string | null
}

export interface ReaderBookItem {
  readonly bookId: string
  readonly title: string
  readonly author: string | null
  readonly description: string | null
  readonly language: string | null
  readonly status: string
  readonly chapterCount: number
  readonly format: 'epub' | 'pdf'
  readonly pageCount?: number
  readonly pdfProfile?: string
  readonly searchable: boolean
  readonly readable: boolean
  readonly progress: {
    readonly percent?: number
    readonly chapterIndex?: number
    readonly updatedAt?: number
  } | null
  readonly updatedAt: number
}

export interface BookOutlineResponse {
  readonly book: {
    readonly bookId: string
    readonly title: string
    readonly author: string | null
    readonly description: string | null
    readonly status: string
    readonly chapterCount: number
  }
  readonly chapters: ReadonlyArray<{
    readonly chapter: number
    readonly title: string | null
    readonly href: string | null
    readonly start: number
    readonly end: number
  }>
  readonly nextChapter: number | null
}

export interface PassageChunk {
  readonly chunkId: string
  readonly bookId?: string
  readonly bookTitle?: string
  readonly ordinal: number
  readonly chapter: number
  readonly chapterTitle: string | null
  readonly chapterHref: string | null
  readonly start: number
  readonly end: number
  readonly score?: number
  readonly text: string
}

export interface BookPassageResponse {
  readonly bookId: string
  readonly bookTitle: string
  readonly passages: readonly PassageChunk[]
  readonly nextStart: number | null
}

export interface BookSearchResponse {
  readonly bookId: string
  readonly bookTitle: string
  readonly passages: readonly PassageChunk[]
}

export interface ShelfSearchResponse {
  readonly passages: readonly PassageChunk[]
  readonly searchedBooks: number
  readonly unindexedBooks: number
}

export interface ReadingNoteItem {
  readonly noteId: string | null
  readonly annotationId: string | null
  readonly bookId: string
  readonly bookTitle: string
  readonly kind: 'note' | 'highlight' | 'underline'
  readonly hasNote: boolean
  readonly chapter: number | null
  readonly start: number | null
  readonly end: number | null
  readonly href?: string
  readonly quote?: string
  readonly note?: string
  readonly tags?: readonly string[]
  readonly createdAt: number
  readonly updatedAt: number
}

export interface ReadingNotesResponse {
  readonly scope: 'book' | 'shelf'
  readonly bookId: string | null
  readonly bookTitle: string | null
  readonly notes: readonly ReadingNoteItem[]
  readonly matchedCount: number
  readonly returnedCount: number
  readonly hasMore: boolean
  readonly nextOffset: number | null
}

export interface HandoverCitation {
  readonly n: number
  readonly kind?: 'book' | 'web'
  readonly bookTitle?: string | null
  readonly chapterIndex?: number | null
  readonly chapterTitle?: string | null
  readonly title?: string | null
  readonly url?: string | null
}

export interface HandoverCloudMessage {
  readonly id?: string
  readonly role: 'user' | 'assistant' | string
  readonly content: string
  readonly interrupted?: boolean
  readonly model?: string | null
  readonly createdAt?: number
  readonly selection?: { readonly text?: string } | null
  readonly citations?: readonly HandoverCitation[]
}

export interface HandoverAskRequest {
  readonly bookId: string
  readonly bookTitle: string
  readonly author?: string | null
  readonly workspaceId?: string
  readonly forceNew?: boolean
}

export interface HandoverAskResponse {
  readonly sessionId: string
  readonly reused: boolean
  readonly importedCount: number
  readonly title: string
  readonly warning?: string
}
