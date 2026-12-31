import { embedTexts } from "./pipeline";
import { startAiCall, type AiUsageContext } from "./lib/aiUsage";
import { requireCredits } from "./lib/billing";
import {
  extractLexicalTerms,
  fuseReciprocalRank,
  normalizeQuery,
  scoreLexicalCandidate,
  selectSqlProbeTerms,
  type LexicalTerm,
} from "./ragHybrid";

export const DEFAULT_RERANKER_MODEL = "@cf/baai/bge-reranker-base";
const MAX_RERANK_CANDIDATES = 20;
const RERANK_MAX_QUERY_CHARS = 400;
const RERANK_MAX_CONTEXT_CHARS = 1000;
const MAX_LEXICAL_SQL_ROWS = 30;

export interface RetrievedChunk {
  id: string;
  bookId: string;
  bookTitle: string;
  ordinal: number;
  chapterIndex: number;
  chapterTitle: string | null;
  chapterHref: string | null;
  charStart: number;
  charEnd: number;
  text: string;
  score: number;
}

export interface ShelfSearchOptions {
  topK?: number;
  bookIds?: string[];
  excludeBookId?: string;
}

export interface ShelfSearchResult {
  chunks: RetrievedChunk[];
  searchedBooks: number;
  unindexedBooks: number;
  needsSync: boolean;
}

type HydratedRow = {
  id: string;
  book_id: string;
  book_title: string;
  ordinal: number;
  chapter_index: number;
  chapter_title: string | null;
  chapter_href: string | null;
  char_start: number;
  char_end: number;
  text: string;
};

const MAX_FALLBACK_BOOKS = 12;

function toRetrievedChunk(r: HydratedRow, score: number): RetrievedChunk {
  return {
    id: r.id,
    bookId: r.book_id,
    bookTitle: r.book_title,
    ordinal: r.ordinal,
    chapterIndex: r.chapter_index,
    chapterTitle: r.chapter_title,
    chapterHref: r.chapter_href,
    charStart: r.char_start,
    charEnd: r.char_end,
    text: r.text,
    score,
  };
}

function resolveRerankerModel(env: Env): string | null {
  const configured = (env as Env & { RERANKER_MODEL?: string }).RERANKER_MODEL;
  if (configured === undefined) return DEFAULT_RERANKER_MODEL;
  const trimmed = configured.trim();
  if (!trimmed || trimmed.toLowerCase() === "off" || trimmed.toLowerCase() === "none") return null;
  return trimmed;
}

function sliceSafeUnicode(text: string, maxUnits: number): string {
  if (text.length <= maxUnits) return text;
  const code = text.charCodeAt(maxUnits - 1);
  // Never split a UTF-16 surrogate pair (e.g. CJK Extension B-I ideographs or emoji) at the truncation boundary.
  return code >= 0xd800 && code <= 0xdbff ? text.slice(0, maxUnits - 1) : text.slice(0, maxUnits);
}

function rerankContextText(chunk: RetrievedChunk): string {
  const prefix = chunk.chapterTitle?.trim();
  const combined = prefix && !chunk.text.startsWith(prefix) ? `${prefix}\n${chunk.text}` : chunk.text;
  return sliceSafeUnicode(combined, RERANK_MAX_CONTEXT_CHARS);
}

/**
 * Reorder candidate chunks with Cloudflare Workers AI cross-encoder reranking.
 * Durably metered via `ai_usage` (`retrieval_rerank`) and billed to user Credits;
 * degrades gracefully to pre-rerank order on upstream errors without failing retrieval.
 */
export async function rerankChunks(
  env: Env,
  queryText: string,
  candidates: readonly RetrievedChunk[],
  topK: number,
  context: AiUsageContext,
): Promise<RetrievedChunk[]> {
  const limit = Math.max(1, Number.isFinite(topK) ? Math.floor(topK) : 6);
  if (candidates.length <= 1) return candidates.slice(0, limit);
  const query = sliceSafeUnicode(queryText.trim(), RERANK_MAX_QUERY_CHARS);
  if (!query) return candidates.slice(0, limit);
  const model = resolveRerankerModel(env);
  if (!model || !env.AI || typeof env.AI.run !== "function") return candidates.slice(0, limit);

  const pool = candidates.slice(0, MAX_RERANK_CANDIDATES);
  if (context.userId) {
    try {
      await requireCredits(env, { id: context.userId }, "retrieval_rerank", { minCredits: 0.001 });
    } catch {
      // If user Credits were just exhausted mid-request, skip paid reranking gracefully.
      return pool.slice(0, limit);
    }
  }
  const contexts = pool.map((c) => ({ text: rerankContextText(c) }));
  const queryChars = Array.from(query).length;
  const inputCharacters = contexts.reduce((sum, item) => sum + queryChars + Array.from(item.text).length, 0);

  let usage: Awaited<ReturnType<typeof startAiCall>>;
  try {
    usage = await startAiCall(env, {
      ...context,
      feature: "retrieval_rerank",
      provider: "cloudflare",
      model,
      inputCharacters,
    });
  } catch {
    // Never make an untracked paid reranker call when durable metering storage is unavailable.
    return pool.slice(0, limit);
  }

  let errorCode: string | undefined;
  try {
    const res = (await env.AI.run(model as keyof AiModels, {
      query,
      contexts,
      top_k: Math.min(limit, pool.length),
    } as never)) as {
      response?: Array<{ id?: unknown; score?: unknown }>;
      usage?: Record<string, unknown>;
    };
    usage.observe(res);

    const rawList = Array.isArray(res?.response) ? res.response : null;
    if (!rawList || rawList.length === 0) {
      errorCode = "rerank_invalid_result";
      return pool.slice(0, limit);
    }

    const validEntries: Array<{ id: number; score: number }> = [];
    const seen = new Set<number>();
    for (const item of rawList) {
      if (
        typeof item?.id === "number" &&
        Number.isInteger(item.id) &&
        item.id >= 0 &&
        item.id < pool.length &&
        typeof item?.score === "number" &&
        Number.isFinite(item.score) &&
        !seen.has(item.id)
      ) {
        seen.add(item.id);
        validEntries.push({ id: item.id, score: item.score });
      }
    }

    if (validEntries.length === 0) {
      errorCode = "rerank_invalid_result";
      return pool.slice(0, limit);
    }

    validEntries.sort((a, b) => b.score - a.score || a.id - b.id);
    const ordered: RetrievedChunk[] = [];
    for (const entry of validEntries) {
      ordered.push({ ...pool[entry.id]!, score: entry.score });
      if (ordered.length >= limit) break;
    }
    if (ordered.length < limit) {
      for (let i = 0; i < pool.length && ordered.length < limit; i++) {
        if (!seen.has(i)) ordered.push(pool[i]!);
      }
    }
    return ordered;
  } catch {
    errorCode ??= "rerank_upstream";
    return pool.slice(0, limit);
  } finally {
    await usage.finish({ status: errorCode ? "failed" : "succeeded", errorCode }).catch(() => undefined);
  }
}

/**
 * Single-book keyword recall scoped strictly to `chunks(book_id, ordinal)` via `idx_chunks_book`.
 * Zero extra storage or FTS5 write amplification; handles exact 2-char CJK names, quotes, and terms.
 */
async function searchBookLexical(
  env: Env,
  bookId: string,
  queryNormalized: string,
  terms: readonly LexicalTerm[],
  candidateLimit: number,
  userId?: string,
): Promise<Array<{ row: HydratedRow; score: number }>> {
  const probeTerms = selectSqlProbeTerms(terms);
  if (probeTerms.length === 0) return [];

  const hasOwnerFilter = userId !== undefined;
  const bindings: unknown[] = hasOwnerFilter ? [bookId, userId] : [bookId];
  const baseParam = bindings.length;
  const hitClauses: string[] = [];
  const whereClauses: string[] = [];

  for (let i = 0; i < probeTerms.length; i++) {
    const p = `?${baseParam + i + 1}`;
    const t = probeTerms[i]!;
    const bodyWeight = Math.max(1, Math.round(t.weight * 10));
    const titleWeight = Math.max(1, Math.round(t.weight * 7));
    bindings.push(t.term);
    hitClauses.push(
      `(CASE WHEN instr(lower(c.text), ${p}) > 0 THEN ${bodyWeight} ELSE 0 END) + ` +
        `(CASE WHEN instr(lower(COALESCE(c.chapter_title, '')), ${p}) > 0 THEN ${titleWeight} ELSE 0 END)`,
    );
    whereClauses.push(`instr(lower(c.text), ${p}) > 0 OR instr(lower(COALESCE(c.chapter_title, '')), ${p}) > 0`);
  }

  const ownerFilter = hasOwnerFilter ? "AND b.user_id = ?2 " : "";
  const sql =
    `SELECT c.id, c.book_id, b.title AS book_title, c.ordinal, c.chapter_index, ` +
    `c.chapter_title, c.chapter_href, c.char_start, c.char_end, c.text, ` +
    `(${hitClauses.join(" + ")}) AS lex_hits ` +
    `FROM chunks c JOIN books b ON b.id = c.book_id ` +
    `WHERE c.book_id = ?1 ${ownerFilter}AND b.status != 'deleting' AND (${whereClauses.join(" OR ")}) ` +
    `ORDER BY lex_hits DESC, c.ordinal ASC LIMIT ${MAX_LEXICAL_SQL_ROWS}`;

  const rows = await env.DB.prepare(sql).bind(...bindings).all<HydratedRow & { lex_hits: number }>();
  if (rows.results.length === 0) return [];

  return rows.results
    .map((row) => ({ row, score: scoreLexicalCandidate(row, queryNormalized, terms) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.row.ordinal - b.row.ordinal)
    .slice(0, candidateLimit);
}

export async function retrieveChunks(
  env: Env,
  bookId: string,
  queryText: string,
  context: AiUsageContext,
  topK = 6,
  userId?: string,
): Promise<RetrievedChunk[]> {
  const limit = Math.max(1, Math.min(20, Number.isFinite(topK) ? Math.floor(topK) : 6));
  const candidateLimit = Math.min(MAX_RERANK_CANDIDATES, Math.max(limit * 3, 16));
  const ownerId = userId !== undefined ? userId : (context.userId ?? undefined);
  const [vec] = await embedTexts(env, [sliceSafeUnicode(queryText, 2000)], { ...context, feature: "retrieval_embedding" });

  const queryNormalized = normalizeQuery(queryText);
  const lexicalTerms = extractLexicalTerms(queryText);

  const [vectorRes, lexicalHits] = await Promise.all([
    env.VECTORIZE.query(vec!, { topK: candidateLimit, namespace: bookId, returnMetadata: "none", returnValues: false }),
    searchBookLexical(env, bookId, queryNormalized, lexicalTerms, candidateLimit, ownerId).catch(() => []),
  ]);

  const matches = vectorRes.matches ?? [];
  const vectorScoreById = new Map<string, number>();
  for (const m of matches) {
    const prev = vectorScoreById.get(m.id);
    if (prev === undefined || m.score > prev) vectorScoreById.set(m.id, m.score);
  }

  const fused = fuseReciprocalRank(
    matches.map((m) => m.id),
    lexicalHits.map((h) => h.row.id),
  ).slice(0, candidateLimit);
  if (fused.length === 0) return [];

  const byId = new Map<string, HydratedRow>();
  for (const hit of lexicalHits) byId.set(hit.row.id, hit.row);

  const missingIds = fused.map((f) => f.id).filter((id) => !byId.has(id));
  if (missingIds.length > 0) {
    const placeholders = missingIds.map(() => "?").join(",");
    const rows = ownerId !== undefined
      ? await env.DB.prepare(
          `SELECT c.id, c.book_id, b.title AS book_title, c.ordinal, c.chapter_index, c.chapter_title, c.chapter_href, c.char_start, c.char_end, c.text
           FROM chunks c JOIN books b ON b.id = c.book_id
           WHERE c.book_id = ?1 AND b.user_id = ?2 AND b.status != 'deleting' AND c.id IN (${placeholders})`,
        )
          .bind(bookId, ownerId, ...missingIds)
          .all<HydratedRow>()
      : await env.DB.prepare(
          `SELECT c.id, c.book_id, b.title AS book_title, c.ordinal, c.chapter_index, c.chapter_title, c.chapter_href, c.char_start, c.char_end, c.text
           FROM chunks c JOIN books b ON b.id = c.book_id
           WHERE c.book_id = ?1 AND b.status != 'deleting' AND c.id IN (${placeholders})`,
        )
          .bind(bookId, ...missingIds)
          .all<HydratedRow>();
    for (const r of rows.results) byId.set(r.id, r);
  }

  const candidates: RetrievedChunk[] = [];
  for (const f of fused) {
    const r = byId.get(f.id);
    if (!r) continue;
    candidates.push(toRetrievedChunk(r, vectorScoreById.get(f.id) ?? f.score));
  }
  if (candidates.length === 0) return [];

  return rerankChunks(env, queryText, candidates, limit, { ...context, bookId });
}

/**
 * Semantic search across a single user's own shelf (strictly isolated by userId).
 * Uses SHELF_VECTORIZE (namespace: userId, metadata: { bookId }) for one-shot retrieval across
 * all synced books, and seamlessly merges legacy per-book namespaces for any books not yet synced.
 */
export async function retrieveShelfChunks(
  env: Env,
  userId: string,
  queryText: string,
  context: AiUsageContext,
  options: ShelfSearchOptions = {},
): Promise<ShelfSearchResult> {
  const topK = Math.max(1, Math.min(12, Math.floor(options.topK ?? 8)));
  const candidateLimit = Math.min(MAX_RERANK_CANDIDATES, Math.max(topK * 3, 16));
  const owned = await env.DB.prepare(
    `SELECT id, title, indexed_chunks, shelf_indexed_chunks
     FROM books WHERE user_id = ?1 AND status = 'ready' ORDER BY updated_at DESC`,
  )
    .bind(userId)
    .all<{ id: string; title: string; indexed_chunks: number; shelf_indexed_chunks: number }>();

  const requestedIds = options.bookIds?.length ? new Set(options.bookIds) : null;
  const scoped = owned.results.filter((b) => {
    if (requestedIds && !requestedIds.has(b.id)) return false;
    if (options.excludeBookId && b.id === options.excludeBookId) return false;
    return true;
  });

  const indexed = scoped.filter((b) => b.indexed_chunks > 0);
  const unindexedBooks = scoped.length - indexed.length;
  if (indexed.length === 0) {
    return { chunks: [], searchedBooks: 0, unindexedBooks, needsSync: false };
  }

  const [vec] = await embedTexts(env, [sliceSafeUnicode(queryText, 2000)], { ...context, feature: "retrieval_embedding" });
  const scoreById = new Map<string, number>();
  const recordMatches = (matches?: VectorizeMatch[]) => {
    for (const m of matches ?? []) {
      const prev = scoreById.get(m.id);
      if (prev === undefined || m.score > prev) scoreById.set(m.id, m.score);
    }
  };

  const hasShelfIndex = Boolean(env.SHELF_VECTORIZE);
  const anySynced = hasShelfIndex && indexed.some((b) => b.shelf_indexed_chunks > 0);
  const unsynced = hasShelfIndex ? indexed.filter((b) => b.shelf_indexed_chunks < b.indexed_chunks) : indexed;
  const allowedBookIds = new Set(indexed.map((b) => b.id));

  const queries: Promise<void>[] = [];
  if (anySynced && env.SHELF_VECTORIZE) {
    let filter: VectorizeVectorMetadataFilter | undefined;
    if (requestedIds) {
      const ids = indexed.map((b) => b.id).slice(0, 16);
      filter = ids.length === 1 ? { bookId: ids[0]! } : { bookId: { $in: ids } };
    } else if (options.excludeBookId) {
      filter = { bookId: { $ne: options.excludeBookId } };
    }
    queries.push(
      env.SHELF_VECTORIZE.query(vec!, {
        topK: Math.min(24, Math.max(candidateLimit, 16)),
        namespace: userId,
        ...(filter ? { filter } : {}),
        returnMetadata: "none",
        returnValues: false,
      }).then((res) => recordMatches(res.matches)),
    );
  }

  const fallbackBooks = unsynced.slice(0, MAX_FALLBACK_BOOKS);
  const perBookTopK = fallbackBooks.length <= 2 ? Math.min(candidateLimit, 12) : Math.min(topK, 6);
  for (const book of fallbackBooks) {
    queries.push(
      env.VECTORIZE.query(vec!, { topK: perBookTopK, namespace: book.id, returnMetadata: "none", returnValues: false })
        .then((res) => recordMatches(res.matches)),
    );
  }

  await Promise.all(queries);
  const ranked = [...scoreById.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, Math.min(30, Math.max(candidateLimit, topK * 3)));

  if (ranked.length === 0) {
    return { chunks: [], searchedBooks: indexed.length, unindexedBooks, needsSync: hasShelfIndex && unsynced.length > 0 };
  }

  const ids = ranked.map(([id]) => id);
  const placeholders = ids.map(() => "?").join(",");
  // Defense in depth: re-verify user ownership and ready status in D1 so stale vectors can never surface.
  const rows = await env.DB.prepare(
    `SELECT c.id, c.book_id, b.title AS book_title, c.ordinal, c.chapter_index, c.chapter_title, c.chapter_href, c.char_start, c.char_end, c.text
     FROM chunks c JOIN books b ON b.id = c.book_id
     WHERE b.user_id = ?1 AND b.status = 'ready' AND c.id IN (${placeholders})`,
  )
    .bind(userId, ...ids)
    .all<HydratedRow>();

  const byId = new Map(rows.results.map((r) => [r.id, r]));
  const candidates: RetrievedChunk[] = [];
  for (const [id, score] of ranked) {
    const row = byId.get(id);
    if (!row || !allowedBookIds.has(row.book_id)) continue;
    candidates.push(toRetrievedChunk(row, score));
    if (candidates.length >= candidateLimit) break;
  }

  const chunks = await rerankChunks(env, queryText, candidates, topK, context);

  return {
    chunks,
    searchedBooks: indexed.length,
    unindexedBooks,
    needsSync: hasShelfIndex && unsynced.length > 0,
  };
}
