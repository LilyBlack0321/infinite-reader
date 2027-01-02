import { z } from "zod";
import {
  isValidMonth,
  monthBounds,
  monthEpochRange,
  utcMonthKey,
  type BookReadingStatsResponse,
  type ReadingStatsBookSummary,
  type ReadingStatsDay,
  type ReadingStatsMonthResponse,
} from "../../../shared/readingStats";
import { queryReadingNotes } from "../agent/notes";
import { atlasPrefix } from "../atlas/cache";
import { textExclusionPrefix } from "../atlas/textExclusions";
import type { User } from "../auth";
import { requireCredits } from "./billing";
import { primaryDatabase } from "./readReplication";
import { HttpError, enforceRateLimit, newId, now, safeJson } from "./util";
import { enqueueUnsyncedShelfBooks } from "../pipeline";
import { retrieveChunks, retrieveShelfChunks } from "../rag";

export interface OwnedBookRow {
  id: string;
  title: string;
  author: string | null;
  description: string | null;
  language: string | null;
  status: string;
  chapter_count: number;
  chunk_count: number;
  indexed_chunks: number;
  format: string | null;
  page_count: number | null;
  pdf_profile: string | null;
  progress: string | null;
  updated_at: number;
}

interface ChunkRow {
  id: string;
  ordinal: number;
  chapter_index: number;
  chapter_title: string | null;
  chapter_href: string | null;
  char_start: number;
  char_end: number;
  text: string;
}

interface DailyStatRow {
  book_id: string;
  day: string;
  seconds: number;
  title: string;
  book_exists: number;
}

export const searchBookSchema = z.object({
  query: z.string().trim().min(1).max(2000),
  topK: z.number().int().min(1).max(12).optional(),
});

export const searchShelfSchema = z.object({
  query: z.string().trim().min(1).max(2000),
  bookIds: z.array(z.string().trim().min(1).max(100)).max(16).optional(),
  excludeBookId: z.string().trim().min(1).max(100).optional(),
  topK: z.number().int().min(1).max(12).optional(),
});

export const notesQuerySchema = z.object({
  bookId: z.string().trim().min(1).max(100).optional(),
  allBooks: z.boolean().optional(),
  query: z.string().trim().min(1).max(500).optional(),
  tag: z.string().trim().min(1).max(100).optional(),
  chapter: z.number().int().min(0).optional(),
  chapterHref: z.string().trim().min(1).max(2000).optional(),
  start: z.number().int().min(0).optional(),
  end: z.number().int().min(0).optional(),
  includeHighlights: z.boolean().optional(),
  offset: z.number().int().min(0).optional(),
  limit: z.number().int().min(1).max(50).optional(),
});

export const readingStatsBookIdSchema = z.string().min(1).max(128).regex(/^[A-Za-z0-9:_-]+$/);

const ARTIFACT_LIST_LIMIT = 100;

export async function resolveOwnedBook(env: Env, userId: string, bookId: string): Promise<OwnedBookRow | null> {
  return env.DB.prepare(
    `SELECT id, title, author, description, language, status, chapter_count, chunk_count, indexed_chunks,
            format, page_count, pdf_profile, progress, updated_at
     FROM books WHERE id = ?1 AND user_id = ?2 AND status != 'deleting'`,
  )
    .bind(bookId, userId)
    .first<OwnedBookRow>();
}

/** Pure CQRS Query (`library:read`): list books on the user's shelf. */
export async function listShelfBooks(env: Env, userId: string, rawQuery?: string) {
  await enforceRateLimit(env.DB, `agent-tools:read:${userId}`, 120, 60);
  const query = (rawQuery ?? "").trim().toLowerCase().slice(0, 200);
  const rows = await env.DB.prepare(
    `SELECT id, title, author, description, language, status, chapter_count, chunk_count, indexed_chunks,
            format, page_count, pdf_profile, progress, updated_at
     FROM books WHERE user_id = ?1 AND status != 'deleting' ORDER BY updated_at DESC LIMIT 100`,
  )
    .bind(userId)
    .all<OwnedBookRow>();
  const filtered = query
    ? rows.results.filter((b) =>
        [b.title, b.author ?? "", b.description ?? ""].some((field) => field.toLowerCase().includes(query)),
      )
    : rows.results;
  return {
    totalBooks: rows.results.length,
    books: filtered.slice(0, 50).map((b) => ({
      bookId: b.id,
      title: b.title,
      author: b.author,
      description: b.description?.slice(0, 200) ?? null,
      language: b.language,
      status: b.status,
      chapterCount: b.chapter_count,
      format: b.format === "pdf" ? "pdf" : "epub",
      ...(b.page_count ? { pageCount: b.page_count } : {}),
      ...(b.pdf_profile ? { pdfProfile: b.pdf_profile } : {}),
      searchable: b.status === "ready" && b.indexed_chunks > 0,
      readable: b.chunk_count > 0,
      progress: safeJson(b.progress),
      updatedAt: b.updated_at,
    })),
  };
}

/** Pure CQRS Query (`library:read`): fetch chapter outline and character ranges for an owned book. */
export async function getBookOutline(env: Env, userId: string, bookId: string, fromChapter = 0) {
  await enforceRateLimit(env.DB, `agent-tools:read:${userId}`, 120, 60);
  const book = await resolveOwnedBook(env, userId, bookId);
  if (!book) throw new HttpError(404, "not_found", "Book not found");
  if (!Number.isInteger(fromChapter) || fromChapter < 0) {
    throw new HttpError(400, "invalid_request", "fromChapter must be a non-negative integer");
  }
  const rows = await env.DB.prepare(
    `SELECT chapter_index AS chapter, chapter_title AS title, chapter_href AS href,
            MIN(char_start) AS start, MAX(char_end) AS end
     FROM chunks WHERE book_id = ?1 AND chapter_index >= ?2
     GROUP BY chapter_index ORDER BY chapter_index LIMIT 81`,
  )
    .bind(book.id, fromChapter)
    .all<{ chapter: number; title: string | null; href: string | null; start: number; end: number }>();
  return {
    book: {
      bookId: book.id,
      title: book.title,
      author: book.author,
      description: book.description,
      status: book.status,
      chapterCount: book.chapter_count,
    },
    chapters: rows.results.slice(0, 80),
    nextChapter: rows.results.length > 80 ? rows.results[80]!.chapter : null,
  };
}

/** Pure CQRS Query (`library:read`): read paginated passages from a chapter of an owned book. */
export async function readBookPassage(
  env: Env,
  userId: string,
  input: { bookId: string; chapter?: number; chapterHref?: string; start?: number },
) {
  await enforceRateLimit(env.DB, `agent-tools:read:${userId}`, 120, 60);
  const book = await resolveOwnedBook(env, userId, input.bookId);
  if (!book) throw new HttpError(404, "not_found", "Book not found");

  const start = input.start ?? 0;
  if (!Number.isInteger(start) || start < 0) {
    throw new HttpError(400, "invalid_request", "start must be a non-negative integer");
  }

  let chapter: number | undefined;
  const chapterHref = input.chapterHref?.trim();
  if (chapterHref) {
    const cleanHref = chapterHref.split("#")[0]!;
    const matches = await env.DB.prepare(
      "SELECT DISTINCT chapter_index FROM chunks WHERE book_id = ?1 AND chapter_href = ?2 LIMIT 2",
    )
      .bind(book.id, cleanHref)
      .all<{ chapter_index: number }>();
    if (matches.results.length !== 1) {
      throw new HttpError(400, "invalid_request", "Section path unavailable or ambiguous");
    }
    chapter = matches.results[0]!.chapter_index;
  } else if (input.chapter !== undefined) {
    if (!Number.isInteger(input.chapter) || input.chapter < 0) {
      throw new HttpError(400, "invalid_request", "chapter must be a non-negative integer");
    }
    chapter = input.chapter;
  }
  if (chapter === undefined) {
    throw new HttpError(400, "invalid_request", "Supply chapter or chapterHref");
  }

  const rows = await env.DB.prepare(
    `SELECT id, ordinal, chapter_index, chapter_title, chapter_href, char_start, char_end, text
     FROM chunks WHERE book_id = ?1 AND chapter_index = ?2 AND char_end > ?3
     ORDER BY char_start LIMIT 5`,
  )
    .bind(book.id, chapter, start)
    .all<ChunkRow>();
  const selected = rows.results.slice(0, 4);
  return {
    bookId: book.id,
    bookTitle: book.title,
    passages: selected.map((r) => ({
      chunkId: r.id,
      ordinal: r.ordinal,
      chapter: r.chapter_index,
      chapterTitle: r.chapter_title,
      chapterHref: r.chapter_href,
      start: r.char_start,
      end: r.char_end,
      text: r.text,
    })),
    nextStart: rows.results.length > 4 ? selected.at(-1)!.char_end : null,
  };
}

/** Pure CQRS Query (`library:read`): query highlights and inline notes across one or all owned books. */
export async function getReadingNotes(
  env: Env,
  userId: string,
  body: z.infer<typeof notesQuerySchema>,
) {
  await enforceRateLimit(env.DB, `agent-tools:read:${userId}`, 120, 60);
  const allBooks = Boolean(body.allBooks && !body.bookId);
  let targetBook: { id: string; title: string } | null = null;
  if (!allBooks) {
    if (!body.bookId) {
      throw new HttpError(400, "invalid_request", "Supply bookId or set allBooks: true");
    }
    const book = await resolveOwnedBook(env, userId, body.bookId);
    if (!book) throw new HttpError(404, "not_found", "Book not found");
    targetBook = { id: book.id, title: book.title };
  }
  return queryReadingNotes(env, {
    userId,
    currentBookId: targetBook?.id ?? "",
    targetBook,
    allBooks,
    query: body.query,
    tag: body.tag,
    chapter: body.chapter,
    chapterHref: body.chapterHref,
    start: body.start,
    end: body.end,
    includeHighlights: body.includeHighlights,
    offset: body.offset,
    limit: body.limit,
  });
}

/** Metered CQRS Query (`library:search`): hybrid semantic + keyword search within one owned book. */
export async function searchBookPassages(
  env: Env,
  user: User,
  input: { bookId: string; query: string; topK?: number },
  onBookResolved?: (bookId: string) => void,
) {
  await enforceRateLimit(env.DB, `agent-tools:search:${user.id}`, 30, 60);
  const book = await resolveOwnedBook(env, user.id, input.bookId);
  if (!book) throw new HttpError(404, "not_found", "Book not found");
  await requireCredits(env, user, "retrieval_embedding");
  onBookResolved?.(book.id);
  const chunks = await retrieveChunks(
    env,
    book.id,
    input.query,
    { operationId: newId(), userId: user.id, bookId: book.id },
    input.topK ?? 6,
    user.id,
  );
  return {
    bookId: book.id,
    bookTitle: book.title,
    passages: chunks.map((r) => ({
      chunkId: r.id,
      bookId: r.bookId,
      bookTitle: r.bookTitle,
      ordinal: r.ordinal,
      chapter: r.chapterIndex,
      chapterTitle: r.chapterTitle,
      chapterHref: r.chapterHref,
      start: r.charStart,
      end: r.charEnd,
      score: r.score,
      text: r.text,
    })),
  };
}

/** Metered CQRS Query (`library:search`): cross-book semantic search across the user's shelf. */
export async function searchShelfPassages(
  env: Env,
  user: User,
  ctx: Pick<ExecutionContext, "waitUntil">,
  body: z.infer<typeof searchShelfSchema>,
) {
  await enforceRateLimit(env.DB, `agent-tools:search:${user.id}`, 30, 60);
  await requireCredits(env, user, "retrieval_embedding");
  const search = await retrieveShelfChunks(
    env,
    user.id,
    body.query,
    { operationId: newId(), userId: user.id, bookId: null },
    {
      topK: body.topK ?? 8,
      bookIds: body.bookIds,
      excludeBookId: body.excludeBookId,
    },
  );
  if (search.needsSync) {
    ctx.waitUntil(enqueueUnsyncedShelfBooks(env, ctx, user.id).catch(() => undefined));
  }
  return {
    passages: search.chunks.map((r) => ({
      chunkId: r.id,
      bookId: r.bookId,
      bookTitle: r.bookTitle,
      ordinal: r.ordinal,
      chapter: r.chapterIndex,
      chapterTitle: r.chapterTitle,
      chapterHref: r.chapterHref,
      start: r.charStart,
      end: r.charEnd,
      score: r.score,
      text: r.text,
    })),
    searchedBooks: search.searchedBooks,
    unindexedBooks: search.unindexedBooks,
  };
}

/** Shared monthly reading statistics query (used by both REST `/api/reading-stats/month` and MCP). */
export async function queryMonthReadingStats(
  db: D1Database,
  userId: string,
  rawMonth?: string,
  rawTz?: number,
): Promise<ReadingStatsMonthResponse> {
  const primary = primaryDatabase(db);
  const month = rawMonth ?? utcMonthKey(now());
  if (!isValidMonth(month)) {
    throw new HttpError(400, "invalid_request", "month must be formatted as YYYY-MM");
  }
  const tzOffset = typeof rawTz === "number" && Number.isFinite(rawTz) ? Math.max(-840, Math.min(840, Math.trunc(rawTz))) : 0;

  const bounds = monthBounds(month);
  const epoch = monthEpochRange(month, tzOffset);

  const [rowsRes, prevRes, highlightsRes, notesRes] = await primary.batch([
    primary
      .prepare(
        `SELECT
           s.book_id,
           s.day,
           s.seconds,
           COALESCE(NULLIF(b.title, ''), NULLIF(s.book_title, ''), 'Untitled') AS title,
           CASE WHEN b.id IS NOT NULL AND b.status != 'deleting' THEN 1 ELSE 0 END AS book_exists
         FROM reading_daily_stats s
         LEFT JOIN books b ON b.id = s.book_id AND b.user_id = s.user_id
         WHERE s.user_id = ?1 AND s.day >= ?2 AND s.day <= ?3 AND s.seconds > 0
         ORDER BY s.day ASC, s.seconds DESC, s.book_id ASC`,
      )
      .bind(userId, bounds.startDay, bounds.endDay),
    primary
      .prepare(
        `SELECT COALESCE(SUM(seconds), 0) AS total
         FROM reading_daily_stats
         WHERE user_id = ?1 AND day >= ?2 AND day <= ?3`,
      )
      .bind(userId, bounds.prevStartDay, bounds.prevEndDay),
    primary
      .prepare(
        `SELECT COUNT(*) AS count
         FROM annotations
         WHERE user_id = ?1 AND kind IN ('highlight', 'underline')
           AND created_at >= ?2 AND created_at < ?3`,
      )
      .bind(userId, epoch.startMs, epoch.endMs),
    primary
      .prepare(
        `SELECT COUNT(*) AS count
         FROM notes
         WHERE user_id = ?1 AND TRIM(text) != ''
           AND created_at >= ?2 AND created_at < ?3`,
      )
      .bind(userId, epoch.startMs, epoch.endMs),
  ]);

  const rows = (rowsRes.results ?? []) as DailyStatRow[];
  const dayMap = new Map<string, ReadingStatsDay>();
  const bookMap = new Map<string, { bookId: string; title: string; seconds: number; days: Set<string>; bookExists: boolean }>();
  let totalSeconds = 0;

  for (const row of rows) {
    totalSeconds += row.seconds;
    const bookExists = row.book_exists === 1;
    let day = dayMap.get(row.day);
    if (!day) {
      day = { day: row.day, totalSeconds: 0, books: [] };
      dayMap.set(row.day, day);
    }
    day.totalSeconds += row.seconds;
    day.books.push({ bookId: row.book_id, title: row.title, seconds: row.seconds, bookExists });

    let book = bookMap.get(row.book_id);
    if (!book) {
      book = { bookId: row.book_id, title: row.title, seconds: 0, days: new Set(), bookExists };
      bookMap.set(row.book_id, book);
    }
    book.seconds += row.seconds;
    book.days.add(row.day);
  }

  const days = [...dayMap.values()].sort((a, b) => a.day.localeCompare(b.day));
  let longestDaySeconds = 0;
  for (const d of days) if (d.totalSeconds > longestDaySeconds) longestDaySeconds = d.totalSeconds;

  const books: ReadingStatsBookSummary[] = [...bookMap.values()]
    .sort((a, b) => b.seconds - a.seconds || a.title.localeCompare(b.title))
    .map((b) => ({
      bookId: b.bookId,
      title: b.title,
      seconds: b.seconds,
      days: b.days.size,
      share: totalSeconds > 0 ? b.seconds / totalSeconds : 0,
      bookExists: b.bookExists,
    }));

  const prevRow = (prevRes.results?.[0] ?? null) as { total?: number } | null;
  const hlRow = (highlightsRes.results?.[0] ?? null) as { count?: number } | null;
  const noteRow = (notesRes.results?.[0] ?? null) as { count?: number } | null;

  return {
    month,
    totalSeconds,
    prevMonthSeconds: Number(prevRow?.total ?? 0),
    readingDays: days.length,
    longestDaySeconds,
    bookCount: books.length,
    days,
    books,
    highlightsCount: Number(hlRow?.count ?? 0),
    notesCount: Number(noteRow?.count ?? 0),
  };
}

/** Shared single-book reading statistics query (used by both REST `/api/reading-stats/books/:bookId` and MCP). */
export async function queryBookReadingStats(
  db: D1Database,
  userId: string,
  bookId: string,
  rawMonth?: string,
): Promise<BookReadingStatsResponse> {
  const primary = primaryDatabase(db);
  if (!readingStatsBookIdSchema.safeParse(bookId).success) {
    throw new HttpError(400, "invalid_request", "Invalid bookId");
  }
  const month = rawMonth ?? utcMonthKey(now());
  if (!isValidMonth(month)) {
    throw new HttpError(400, "invalid_request", "month must be formatted as YYYY-MM");
  }
  const bounds = monthBounds(month);

  const [totalRes, monthRes] = await primary.batch([
    primary
      .prepare(
        `SELECT COALESCE(SUM(seconds), 0) AS total_seconds, MAX(day) AS last_day
         FROM reading_daily_stats
         WHERE user_id = ?1 AND book_id = ?2 AND seconds > 0`,
      )
      .bind(userId, bookId),
    primary
      .prepare(
        `SELECT COALESCE(SUM(seconds), 0) AS month_seconds, COUNT(DISTINCT day) AS month_days
         FROM reading_daily_stats
         WHERE user_id = ?1 AND book_id = ?2 AND day >= ?3 AND day <= ?4 AND seconds > 0`,
      )
      .bind(userId, bookId, bounds.startDay, bounds.endDay),
  ]);

  const totalRow = (totalRes.results?.[0] ?? null) as { total_seconds?: number; last_day?: string | null } | null;
  const monthRow = (monthRes.results?.[0] ?? null) as { month_seconds?: number; month_days?: number } | null;

  return {
    bookId,
    totalSeconds: Number(totalRow?.total_seconds ?? 0),
    monthSeconds: Number(monthRow?.month_seconds ?? 0),
    monthDays: Number(monthRow?.month_days ?? 0),
    lastReadDay: totalRow?.last_day ?? null,
  };
}

/** Pure CQRS Query (`library:read`): rate-limited reading stats wrapper for MCP. */
export async function getReadingStats(
  env: Env,
  userId: string,
  input: { month?: string; tzOffsetMinutes?: number; bookId?: string },
) {
  await enforceRateLimit(env.DB, `agent-tools:read:${userId}`, 120, 60);
  if (input.bookId) {
    return queryBookReadingStats(env.DB, userId, input.bookId, input.month);
  }
  return queryMonthReadingStats(env.DB, userId, input.month, input.tzOffsetMinutes);
}

/** Pure CQRS Query (`library:read`): lightweight metadata index of saved artifacts for one owned book. */
export async function listReadingArtifacts(env: Env, userId: string, bookId: string) {
  await enforceRateLimit(env.DB, `agent-tools:read:${userId}`, 120, 60);
  const book = await resolveOwnedBook(env, userId, bookId);
  if (!book) throw new HttpError(404, "not_found", "Book not found");

  const limitPlusOne = ARTIFACT_LIST_LIMIT + 1;
  const [mindmapsRes, slidesRes, podcastsRes, canvasRes, journalsRes, booklistRow, atlasPage] = await Promise.all([
    env.DB.prepare(
      `SELECT target, status, started_at, result IS NOT NULL AS saved
       FROM mindmaps
       WHERE user_id = ?1 AND book_id = ?2
       ORDER BY started_at DESC
       LIMIT ?3`,
    )
      .bind(userId, book.id, limitPlusOne)
      .all<{ target: string; status: string; started_at: number; saved: number }>(),
    env.DB.prepare(
      `SELECT target, status, completed_parts, total_parts, updated_at
       FROM chapter_slides
       WHERE book_id = ?1 AND user_id = ?2
       ORDER BY updated_at DESC
       LIMIT ?3`,
    )
      .bind(book.id, userId, limitPlusOne)
      .all<{ target: string; status: string; completed_parts: number; total_parts: number; updated_at: number }>(),
    env.DB.prepare(
      `SELECT p.target, p.status, p.completed_turns, p.total_turns, p.updated_at,
              CASE WHEN s.token_hash IS NOT NULL THEN 1 ELSE 0 END AS shared
       FROM chapter_podcasts p
       LEFT JOIN podcast_shares s
         ON s.operation_id = p.operation_id AND s.book_id = p.book_id AND s.user_id = p.user_id
       WHERE p.book_id = ?1 AND p.user_id = ?2
       ORDER BY p.updated_at DESC
       LIMIT ?3`,
    )
      .bind(book.id, userId, limitPlusOne)
      .all<{ target: string; status: string; completed_turns: number; total_turns: number; updated_at: number; shared: number }>(),
    env.DB.prepare(
      `SELECT id, title, card_kind, status, updated_at
       FROM canvas_items
       WHERE book_id = ?1 AND user_id = ?2
       ORDER BY updated_at DESC
       LIMIT ?3`,
    )
      .bind(book.id, userId, limitPlusOne)
      .all<{ id: string; title: string; card_kind: string; status: string; updated_at: number }>(),
    env.DB.prepare(
      `SELECT id, title, tags_json, word_count, created_at, updated_at
       FROM reading_journals
       WHERE book_id = ?1 AND user_id = ?2
       ORDER BY updated_at DESC
       LIMIT ?3`,
    )
      .bind(book.id, userId, limitPlusOne)
      .all<{ id: string; title: string; tags_json: string; word_count: number; created_at: number; updated_at: number }>(),
    env.DB.prepare(
      `SELECT status, completed_parts, total_parts, updated_at
       FROM booklists
       WHERE book_id = ?1 AND user_id = ?2`,
    )
      .bind(book.id, userId)
      .first<{ status: string; completed_parts: number; total_parts: number; updated_at: number }>(),
    env.BOOKS.list({ prefix: atlasPrefix(userId, book.id), limit: 100 }),
  ]);

  const exclusionPrefix = textExclusionPrefix(userId, book.id);
  const atlasCachedObjectCount = atlasPage.objects.filter((obj) => !obj.key.startsWith(exclusionPrefix)).length;

  return {
    bookId: book.id,
    bookTitle: book.title,
    mindmaps: {
      items: mindmapsRes.results.slice(0, ARTIFACT_LIST_LIMIT).map((r) => ({
        target: r.target,
        status: r.status,
        saved: r.saved === 1,
        startedAt: r.started_at,
      })),
      truncated: mindmapsRes.results.length > ARTIFACT_LIST_LIMIT,
    },
    slides: {
      items: slidesRes.results.slice(0, ARTIFACT_LIST_LIMIT).map((r) => ({
        target: r.target,
        status: r.status,
        completedParts: r.completed_parts,
        totalParts: r.total_parts,
        updatedAt: r.updated_at,
      })),
      truncated: slidesRes.results.length > ARTIFACT_LIST_LIMIT,
    },
    podcasts: {
      items: podcastsRes.results.slice(0, ARTIFACT_LIST_LIMIT).map((r) => ({
        target: r.target,
        status: r.status,
        completedTurns: r.completed_turns,
        totalTurns: r.total_turns,
        updatedAt: r.updated_at,
        shared: r.shared === 1,
      })),
      truncated: podcastsRes.results.length > ARTIFACT_LIST_LIMIT,
    },
    canvasItems: {
      items: canvasRes.results.slice(0, ARTIFACT_LIST_LIMIT).map((r) => ({
        id: r.id,
        title: r.title,
        cardKind: r.card_kind,
        status: r.status,
        updatedAt: r.updated_at,
      })),
      truncated: canvasRes.results.length > ARTIFACT_LIST_LIMIT,
    },
    journals: {
      items: journalsRes.results.slice(0, ARTIFACT_LIST_LIMIT).map((r) => {
        const parsedTags = safeJson<unknown>(r.tags_json);
        return {
          id: r.id,
          title: r.title,
          tags: Array.isArray(parsedTags) ? parsedTags : [],
          wordCount: r.word_count,
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        };
      }),
      truncated: journalsRes.results.length > ARTIFACT_LIST_LIMIT,
    },
    booklist: booklistRow
      ? {
          status: booklistRow.status,
          completedParts: booklistRow.completed_parts,
          totalParts: booklistRow.total_parts,
          updatedAt: booklistRow.updated_at,
        }
      : null,
    atlas: {
      cachedObjectCount: atlasCachedObjectCount,
      truncated: atlasPage.truncated,
    },
  };
}
