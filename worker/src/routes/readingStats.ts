import { Hono } from "hono";
import { z } from "zod";
import {
  READING_STATS_DAILY_CAP_SECONDS,
  READING_STATS_EVENT_RETENTION_MS,
  READING_STATS_MAX_BATCH,
  READING_STATS_MAX_EVENT_SECONDS,
  isReasonableEventDay,
} from "../../../shared/readingStats";
import { type AppEnv, requireAuth } from "../auth";
import { queryBookReadingStats, queryMonthReadingStats, readingStatsBookIdSchema } from "../lib/libraryQueries";
import { primaryDatabase } from "../lib/readReplication";
import { HttpError, enforceRateLimit, now, parseBody } from "../lib/util";

export const readingStats = new Hono<AppEnv>();
readingStats.use("*", requireAuth);

const idField = z.string().min(8).max(64).regex(/^[A-Za-z0-9:_-]+$/);
const bookIdField = readingStatsBookIdSchema;

const eventSchema = z.object({
  eventId: idField,
  bookId: bookIdField,
  day: z.string().length(10),
  seconds: z.number().finite().int().min(1).max(READING_STATS_MAX_EVENT_SECONDS),
  bookTitle: z.string().max(300).optional(),
});

const eventsBodySchema = z.object({
  events: z.array(eventSchema).min(1).max(READING_STATS_MAX_BATCH),
});

function sanitizeTitle(title: string | undefined): string {
  return (title ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 200);
}

readingStats.post("/events", async (c) => {
  const user = c.get("user");
  const primary = primaryDatabase(c.env.DB);
  await enforceRateLimit(primary, `reading-stats:${user.id}`, 240, 3600);

  const body = await parseBody(c, eventsBodySchema);
  const t = now();

  const candidateEvents = body.events.filter((ev) => !ev.bookId.startsWith("bk_") && isReasonableEventDay(ev.day, t));
  const uniqueBookIds = [...new Set(candidateEvents.map((ev) => ev.bookId))];
  const ownedTitles = new Map<string, string>();
  const foreignBookIds = new Set<string>();
  const priorStatTitles = new Map<string, string>();

  if (uniqueBookIds.length > 0) {
    const placeholders = uniqueBookIds.map((_, i) => `?${i + 1}`).join(",");
    const bookRows = await primary
      .prepare(`SELECT id, user_id, title FROM books WHERE id IN (${placeholders})`)
      .bind(...uniqueBookIds)
      .all<{ id: string; user_id: string; title: string }>();
    for (const row of bookRows.results) {
      if (row.user_id === user.id) ownedTitles.set(row.id, sanitizeTitle(row.title));
      else foreignBookIds.add(row.id);
    }

    const missingBookIds = uniqueBookIds.filter((id) => !ownedTitles.has(id) && !foreignBookIds.has(id));
    if (missingBookIds.length > 0) {
      const mPlaceholders = missingBookIds.map((_, i) => `?${i + 2}`).join(",");
      const priorRows = await primary
        .prepare(
          `SELECT book_id, MAX(book_title) AS title
           FROM reading_daily_stats
           WHERE user_id = ?1 AND book_id IN (${mPlaceholders})
           GROUP BY book_id`,
        )
        .bind(user.id, ...missingBookIds)
        .all<{ book_id: string; title: string }>();
      for (const row of priorRows.results) {
        priorStatTitles.set(row.book_id, sanitizeTitle(row.title));
      }
    }
  }

  let accepted = 0;
  let deduplicated = 0;
  let rejected = body.events.length - candidateEvents.length;

  for (const ev of candidateEvents) {
    if (foreignBookIds.has(ev.bookId)) {
      rejected++;
      continue;
    }
    const resolvedTitle = ownedTitles.get(ev.bookId) ?? priorStatTitles.get(ev.bookId);
    if (resolvedTitle === undefined) {
      rejected++;
      continue;
    }
    const titleToStore = resolvedTitle || sanitizeTitle(ev.bookTitle);
    const seconds = Math.min(READING_STATS_MAX_EVENT_SECONDS, Math.max(1, Math.trunc(ev.seconds)));

    // Single SQLite transaction batch: INSERT OR IGNORE claims the event id; the follow-up upsert
    // runs only when changes() === 1 so retries or concurrent tabs never double-count seconds.
    const results = await primary.batch([
      primary
        .prepare(`INSERT OR IGNORE INTO reading_stat_events (id, user_id, created_at) VALUES (?1, ?2, ?3)`)
        .bind(ev.eventId, user.id, t),
      primary
        .prepare(
          `INSERT INTO reading_daily_stats (user_id, book_id, day, book_title, seconds, updated_at)
           SELECT ?1, ?2, ?3, ?4, ?5, ?6
           WHERE changes() = 1
           ON CONFLICT(user_id, book_id, day) DO UPDATE SET
             seconds = MIN(?7, reading_daily_stats.seconds + excluded.seconds),
             book_title = CASE WHEN excluded.book_title != '' THEN excluded.book_title ELSE reading_daily_stats.book_title END,
             updated_at = excluded.updated_at`,
        )
        .bind(user.id, ev.bookId, ev.day, titleToStore, seconds, t, READING_STATS_DAILY_CAP_SECONDS),
    ]);
    if (results[0]?.meta.changes === 1) accepted++;
    else deduplicated++;
  }

  // Opportunistic bounded pruning of old idempotency keys without extra cron complexity.
  if (Math.random() < 0.05) {
    c.executionCtx.waitUntil(
      primary
        .prepare(
          `DELETE FROM reading_stat_events
           WHERE id IN (
             SELECT id FROM reading_stat_events WHERE created_at < ?1 LIMIT 100
           )`,
        )
        .bind(t - READING_STATS_EVENT_RETENTION_MS)
        .run()
        .catch(() => undefined),
    );
  }

  return c.json({ ok: true, accepted, deduplicated, rejected });
});

readingStats.get("/month", async (c) => {
  const user = c.get("user");
  const rawMonth = c.req.query("month");
  const rawTz = Number(c.req.query("tz") ?? 0);
  return c.json(await queryMonthReadingStats(c.env.DB, user.id, rawMonth, rawTz));
});

readingStats.get("/books/:bookId", async (c) => {
  const user = c.get("user");
  const bookId = c.req.param("bookId");
  const rawMonth = c.req.query("month");
  return c.json(await queryBookReadingStats(c.env.DB, user.id, bookId, rawMonth));
});
