import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type {
  BookOutlineResponse,
  BookPassageResponse,
  BookSearchResponse,
  ReaderBookItem,
  ReadingNotesResponse,
  ShelfSearchResponse,
} from '../types.ts'
import type { InfiniteReaderClient } from './client.ts'

function asJson(value: unknown) {
  return value as ReturnType<typeof JSON.parse>
}

function textResult(data: unknown): [{ type: 'text'; text: string }] {
  return [{ type: 'text', text: JSON.stringify(data, null, 2) }]
}

/** Register Infinite Reader cloud-backed reading and retrieval tools on `ctx.tools`. */
export function registerReaderTools(ctx: Context, client: InfiniteReaderClient): () => void {
  const disposers: Array<() => void> = []

  disposers.push(
    ctx.tools.register(
      defineTool({
        name: 'infinite_reader_list_books',
        description:
          'List books on the user\'s Infinite Reader (ereader.space) cloud shelf with reading progress, format, and searchability flags.',
        parameters: {
          query: { type: 'string', description: 'Optional case-insensitive title/author filter.' },
        },
        output: {
          schema: { type: 'json' },
          render: (_args, value) => textResult(value),
        },
        presentCall: (args) => ({
          card: 'generic',
          title: args.query ? `Infinite Reader shelf: "${args.query}"` : 'List Infinite Reader shelf',
          kind: 'search',
          rawInput: args,
        }),
        async execute(args, exec) {
          const qs = args.query ? `?query=${encodeURIComponent(args.query)}` : ''
          const data = await client.requestJson<{ totalBooks: number; books: ReaderBookItem[] }>(
            `/api/agent-tools/books${qs}`,
            { signal: exec.signal },
          )
          return asJson({ ...data, baseUrl: client.config.baseUrl })
        },
      }),
    ),
  )

  disposers.push(
    ctx.tools.register(
      defineTool({
        name: 'infinite_reader_get_outline',
        description:
          'Read metadata and chapter outline (zero-based server chapter indexes) for a book in Infinite Reader.',
        parameters: {
          bookId: { type: 'string', required: true, description: 'Book ID from infinite_reader_list_books.' },
          fromChapter: { type: 'integer', description: 'Starting zero-based chapter index (default 0).' },
        },
        output: {
          schema: { type: 'json' },
          render: (_args, value) => textResult(value),
        },
        presentCall: (args) => ({
          card: 'generic',
          title: `Outline: ${args.bookId}`,
          kind: 'read',
          rawInput: args,
        }),
        async execute(args, exec) {
          const qs = args.fromChapter !== undefined ? `?fromChapter=${args.fromChapter}` : ''
          return asJson(
            await client.requestJson<BookOutlineResponse>(
              `/api/agent-tools/books/${encodeURIComponent(args.bookId)}/outline${qs}`,
              { signal: exec.signal },
            ),
          )
        },
      }),
    ),
  )

  disposers.push(
    ctx.tools.register(
      defineTool({
        name: 'infinite_reader_read_passage',
        description:
          'Read up to 4 consecutive text chunks from a book chapter in Infinite Reader. Use nextStart to paginate.',
        parameters: {
          bookId: { type: 'string', required: true, description: 'Book ID from infinite_reader_list_books.' },
          chapter: { type: 'integer', description: 'Zero-based chapter index from infinite_reader_get_outline.' },
          chapterHref: { type: 'string', description: 'Exact chapter href from outline or search result.' },
          start: { type: 'integer', description: 'Character start offset within the chapter (default 0).' },
        },
        output: {
          schema: { type: 'json' },
          render: (_args, value) => textResult(value),
        },
        presentCall: (args) => ({
          card: 'generic',
          title: `Read book passage: ${args.bookId}`,
          kind: 'read',
          rawInput: args,
        }),
        async execute(args, exec) {
          const params = new URLSearchParams()
          if (args.chapterHref) params.set('chapterHref', args.chapterHref)
          if (args.chapter !== undefined) params.set('chapter', String(args.chapter))
          if (args.start !== undefined) params.set('start', String(args.start))
          return asJson(
            await client.requestJson<BookPassageResponse>(
              `/api/agent-tools/books/${encodeURIComponent(args.bookId)}/passage?${params.toString()}`,
              { signal: exec.signal },
            ),
          )
        },
      }),
    ),
  )

  disposers.push(
    ctx.tools.register(
      defineTool({
        name: 'infinite_reader_search_book',
        description:
          'Semantically search one indexed book in Infinite Reader (uses the account\'s hosted Cloudflare Vectorize & Credits billing).',
        parameters: {
          bookId: { type: 'string', required: true, description: 'Book ID from infinite_reader_list_books.' },
          query: { type: 'string', required: true, description: 'Semantic search query.' },
          topK: { type: 'integer', description: 'Number of passages to return (1-12, default 6).' },
        },
        output: {
          schema: { type: 'json' },
          render: (_args, value) => textResult(value),
        },
        presentCall: (args) => ({
          card: 'generic',
          title: `Search book: "${args.query}"`,
          kind: 'search',
          rawInput: args,
        }),
        async execute(args, exec) {
          return asJson(
            await client.requestJson<BookSearchResponse>(
              `/api/agent-tools/books/${encodeURIComponent(args.bookId)}/search`,
              {
                method: 'POST',
                body: JSON.stringify({ query: args.query, ...(args.topK !== undefined ? { topK: args.topK } : {}) }),
                signal: exec.signal,
              },
            ),
          )
        },
      }),
    ),
  )

  disposers.push(
    ctx.tools.register(
      defineTool({
        name: 'infinite_reader_search_shelf',
        description:
          'Semantically search across all indexed books on the user\'s Infinite Reader shelf (uses hosted Cloudflare Vectorize & Credits billing).',
        parameters: {
          query: { type: 'string', required: true, description: 'Semantic search query across the shelf.' },
          bookIds: { type: 'array', items: { type: 'string' }, description: 'Optional subset of book IDs (max 16).' },
          excludeBookId: { type: 'string', description: 'Optional book ID to exclude.' },
          topK: { type: 'integer', description: 'Number of passages to return (1-12, default 8).' },
        },
        output: {
          schema: { type: 'json' },
          render: (_args, value) => textResult(value),
        },
        presentCall: (args) => ({
          card: 'generic',
          title: `Search shelf: "${args.query}"`,
          kind: 'search',
          rawInput: args,
        }),
        async execute(args, exec) {
          return asJson(
            await client.requestJson<ShelfSearchResponse>('/api/agent-tools/shelf/search', {
              method: 'POST',
              body: JSON.stringify({
                query: args.query,
                ...(args.bookIds ? { bookIds: args.bookIds } : {}),
                ...(args.excludeBookId ? { excludeBookId: args.excludeBookId } : {}),
                ...(args.topK !== undefined ? { topK: args.topK } : {}),
              }),
              signal: exec.signal,
            }),
          )
        },
      }),
    ),
  )

  disposers.push(
    ctx.tools.register(
      defineTool({
        name: 'infinite_reader_get_notes',
        description:
          'Read the user\'s personal inline notes, tags, and highlights from Infinite Reader (one book or across the whole shelf).',
        parameters: {
          bookId: { type: 'string', description: 'Book ID; omit when allBooks is true.' },
          allBooks: { type: 'boolean', description: 'Set true to search notes across all books.' },
          query: { type: 'string', description: 'Optional keyword filter.' },
          tag: { type: 'string', description: 'Optional note tag filter.' },
          includeHighlights: { type: 'boolean', description: 'Include highlight-only marks without written notes.' },
          offset: { type: 'integer', description: 'Pagination offset (default 0).' },
          limit: { type: 'integer', description: 'Max entries to return (1-50).' },
        },
        output: {
          schema: { type: 'json' },
          render: (_args, value) => textResult(value),
        },
        presentCall: (args) => ({
          card: 'generic',
          title: args.allBooks ? 'Read all Infinite Reader notes' : `Read notes: ${args.bookId ?? 'book'}`,
          kind: 'read',
          rawInput: args,
        }),
        async execute(args, exec) {
          return asJson(
            await client.requestJson<ReadingNotesResponse>('/api/agent-tools/notes', {
              method: 'POST',
              body: JSON.stringify(args),
              signal: exec.signal,
            }),
          )
        },
      }),
    ),
  )

  return () => {
    while (disposers.length > 0) {
      disposers.pop()?.()
    }
  }
}
