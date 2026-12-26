import { Hono } from "hono";
import { z } from "zod";
import { type AppEnv, requireAuth } from "../auth";
import { queryReadingNotes } from "../agent/notes";
import { requireCredits } from "../lib/billing";
import { HttpError, enforceRateLimit, newId, parseBody, safeJson } from "../lib/util";
import { enqueueUnsyncedShelfBooks } from "../pipeline";
import { retrieveChunks, retrieveShelfChunks } from "../rag";

export const agentTools = new Hono<AppEnv>();
agentTools.use("*", requireAuth);

interface OwnedBookRow {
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

async function resolveOwnedBook(env: Env, userId: string, bookId: string): Promise<OwnedBookRow | null> {
  return env.DB.prepare(
    `SELECT id, title, author, description, language, status, chapter_count, chunk_count, indexed_chunks,
            format, page_count, pdf_profile, progress, updated_at
     FROM books WHERE id = ?1 AND user_id = ?2 AND status != 'deleting'`,
  )
    .bind(bookId, userId)
    .first<OwnedBookRow>();
}

const searchBookSchema = z.object({
  query: z.string().trim().min(1).max(2000),
  topK: z.number().int().min(1).max(12).optional(),
});

const searchShelfSchema = z.object({
  query: z.string().trim().min(1).max(2000),
  bookIds: z.array(z.string().trim().min(1).max(100)).max(16).optional(),
  excludeBookId: z.string().trim().min(1).max(100).optional(),
  topK: z.number().int().min(1).max(12).optional(),
});

const notesQuerySchema = z.object({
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

agentTools.get("/books", async (c) => {
  const user = c.get("user");
  await enforceRateLimit(c.env.DB, `agent-tools:read:${user.id}`, 120, 60);
  const query = (c.req.query("query") ?? "").trim().toLowerCase().slice(0, 200);
  const rows = await c.env.DB.prepare(
    `SELECT id, title, author, description, language, status, chapter_count, chunk_count, indexed_chunks,
            format, page_count, pdf_profile, progress, updated_at
     FROM books WHERE user_id = ?1 AND status != 'deleting' ORDER BY updated_at DESC LIMIT 100`,
  )
    .bind(user.id)
    .all<OwnedBookRow>();
  const filtered = query
    ? rows.results.filter((b) =>
        [b.title, b.author ?? "", b.description ?? ""].some((field) => field.toLowerCase().includes(query)),
      )
    : rows.results;
  return c.json({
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
  });
});

agentTools.get("/books/:id/outline", async (c) => {
  const user = c.get("user");
  await enforceRateLimit(c.env.DB, `agent-tools:read:${user.id}`, 120, 60);
  const book = await resolveOwnedBook(c.env, user.id, c.req.param("id"));
  if (!book) throw new HttpError(404, "not_found", "Book not found");
  const rawFrom = Number(c.req.query("fromChapter") ?? 0);
  if (!Number.isInteger(rawFrom) || rawFrom < 0) {
    throw new HttpError(400, "invalid_request", "fromChapter must be a non-negative integer");
  }
  const rows = await c.env.DB.prepare(
    `SELECT chapter_index AS chapter, chapter_title AS title, chapter_href AS href,
            MIN(char_start) AS start, MAX(char_end) AS end
     FROM chunks WHERE book_id = ?1 AND chapter_index >= ?2
     GROUP BY chapter_index ORDER BY chapter_index LIMIT 81`,
  )
    .bind(book.id, rawFrom)
    .all<{ chapter: number; title: string | null; href: string | null; start: number; end: number }>();
  return c.json({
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
  });
});

agentTools.get("/books/:id/passage", async (c) => {
  const user = c.get("user");
  await enforceRateLimit(c.env.DB, `agent-tools:read:${user.id}`, 120, 60);
  const book = await resolveOwnedBook(c.env, user.id, c.req.param("id"));
  if (!book) throw new HttpError(404, "not_found", "Book not found");

  const chapterHref = c.req.query("chapterHref")?.trim();
  const chapterRaw = c.req.query("chapter");
  const startRaw = c.req.query("start") ?? "0";
  const start = Number(startRaw);
  if (!Number.isInteger(start) || start < 0) {
    throw new HttpError(400, "invalid_request", "start must be a non-negative integer");
  }

  let chapter: number | undefined;
  if (chapterHref) {
    const cleanHref = chapterHref.split("#")[0]!;
    const matches = await c.env.DB.prepare(
      "SELECT DISTINCT chapter_index FROM chunks WHERE book_id = ?1 AND chapter_href = ?2 LIMIT 2",
    )
      .bind(book.id, cleanHref)
      .all<{ chapter_index: number }>();
    if (matches.results.length !== 1) {
      throw new HttpError(400, "invalid_request", "Section path unavailable or ambiguous");
    }
    chapter = matches.results[0]!.chapter_index;
  } else if (chapterRaw !== undefined) {
    const parsed = Number(chapterRaw);
    if (!Number.isInteger(parsed) || parsed < 0) {
      throw new HttpError(400, "invalid_request", "chapter must be a non-negative integer");
    }
    chapter = parsed;
  }
  if (chapter === undefined) {
    throw new HttpError(400, "invalid_request", "Supply chapter or chapterHref");
  }

  const rows = await c.env.DB.prepare(
    `SELECT id, ordinal, chapter_index, chapter_title, chapter_href, char_start, char_end, text
     FROM chunks WHERE book_id = ?1 AND chapter_index = ?2 AND char_end > ?3
     ORDER BY char_start LIMIT 5`,
  )
    .bind(book.id, chapter, start)
    .all<ChunkRow>();
  const selected = rows.results.slice(0, 4);
  return c.json({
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
  });
});

agentTools.post("/books/:id/search", async (c) => {
  const user = c.get("user");
  await enforceRateLimit(c.env.DB, `agent-tools:search:${user.id}`, 30, 60);
  const body = await parseBody(c, searchBookSchema);
  const book = await resolveOwnedBook(c.env, user.id, c.req.param("id"));
  if (!book) throw new HttpError(404, "not_found", "Book not found");
  await requireCredits(c.env, user, "retrieval_embedding");
  c.set("costBookId", book.id);
  const chunks = await retrieveChunks(
    c.env,
    book.id,
    body.query,
    { operationId: newId(), userId: user.id, bookId: book.id },
    body.topK ?? 6,
    user.id,
  );
  return c.json({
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
  });
});

agentTools.post("/shelf/search", async (c) => {
  const user = c.get("user");
  await enforceRateLimit(c.env.DB, `agent-tools:search:${user.id}`, 30, 60);
  const body = await parseBody(c, searchShelfSchema);
  await requireCredits(c.env, user, "retrieval_embedding");
  const search = await retrieveShelfChunks(
    c.env,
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
    enqueueUnsyncedShelfBooks(c.env, c.executionCtx, user.id);
  }
  return c.json({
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
  });
});

agentTools.post("/notes", async (c) => {
  const user = c.get("user");
  await enforceRateLimit(c.env.DB, `agent-tools:read:${user.id}`, 120, 60);
  const body = await parseBody(c, notesQuerySchema);
  const allBooks = Boolean(body.allBooks && !body.bookId);
  let targetBook: { id: string; title: string } | null = null;
  if (!allBooks) {
    if (!body.bookId) {
      throw new HttpError(400, "invalid_request", "Supply bookId or set allBooks: true");
    }
    const book = await resolveOwnedBook(c.env, user.id, body.bookId);
    if (!book) throw new HttpError(404, "not_found", "Book not found");
    targetBook = { id: book.id, title: book.title };
  }
  const result = await queryReadingNotes(c.env, {
    userId: user.id,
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
  return c.json(result);
});
