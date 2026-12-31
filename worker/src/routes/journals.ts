import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import {
  MAX_JOURNAL_CONTENT_BYTES,
  MAX_JOURNAL_CONTENT_CHARS,
  MAX_JOURNAL_TAG_CHARS,
  MAX_JOURNAL_TAGS,
  MAX_JOURNAL_TITLE_CHARS,
  MAX_JOURNAL_TOTAL_BYTES,
  countJournalWords,
  journalThreadId,
  sanitizeJournalTags,
  type ReadingJournal,
} from "../../../shared/journal";
import { type AppEnv, requireAuth } from "../auth";
import { clearBookAgents } from "../agent/client";
import { HttpError, newId, now, parseBody, safeJson } from "../lib/util";
import { ownedBook } from "./books";

export const journals = new Hono<AppEnv>();
journals.use("*", requireAuth);

const idField = z.string().min(4).max(64).regex(/^[A-Za-z0-9_-]+$/);
const tagsField = z.array(z.string().max(MAX_JOURNAL_TAG_CHARS * 2)).max(MAX_JOURNAL_TAGS * 2);

const createSchema = z.object({
  id: idField.optional(),
  title: z.string().max(MAX_JOURNAL_TITLE_CHARS).default(""),
  contentMd: z.string().max(MAX_JOURNAL_CONTENT_CHARS).default(""),
  tags: tagsField.default([]),
});

const patchSchema = z.object({
  title: z.string().max(MAX_JOURNAL_TITLE_CHARS).optional(),
  contentMd: z.string().max(MAX_JOURNAL_CONTENT_CHARS).optional(),
  tags: tagsField.optional(),
  expectedUpdatedAt: z.number().int().min(0).optional(),
});

const journalBodyLimit = bodyLimit({
  maxSize: MAX_JOURNAL_TOTAL_BYTES + 32 * 1024,
  onError: () => {
    throw new HttpError(413, "too_large", "Reading note is too large");
  },
});

interface JournalRow {
  id: string;
  book_id: string;
  user_id: string;
  title: string;
  content_md: string | null;
  content_r2_key: string | null;
  tags_json: string;
  word_count: number;
  agent_thread_id: string;
  created_at: number;
  updated_at: number;
}

export function journalR2Key(userId: string, bookId: string, journalId: string) {
  return `users/${userId}/journals/${bookId}/${journalId}.md`;
}

export async function deleteJournalAssets(bucket: R2Bucket, userId: string, bookId: string) {
  const prefix = `users/${userId}/journals/${bookId}/`;
  let cursor: string | undefined;
  do {
    const listed = await bucket.list({ prefix, cursor });
    if (listed.objects.length) {
      await bucket.delete(listed.objects.map((o) => o.key));
    }
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);
}

async function hydrateContent(bucket: R2Bucket, row: JournalRow): Promise<string> {
  if (row.content_md !== null && row.content_md !== undefined) return row.content_md;
  if (row.content_r2_key) {
    const obj = await bucket.get(row.content_r2_key);
    if (obj) return await obj.text();
  }
  return "";
}

async function rowToJournal(bucket: R2Bucket, row: JournalRow): Promise<ReadingJournal> {
  const contentMd = await hydrateContent(bucket, row);
  const parsedTags = safeJson(row.tags_json);
  const tags = Array.isArray(parsedTags) ? sanitizeJournalTags(parsedTags.map(String)) : [];
  return {
    id: row.id,
    bookId: row.book_id,
    title: row.title,
    contentMd,
    tags,
    wordCount: row.word_count,
    agentThreadId: row.agent_thread_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function ownedJournal(
  userId: string,
  bookId: string,
  id: string,
  db: D1Database,
): Promise<JournalRow> {
  const row = await db
    .prepare("SELECT * FROM reading_journals WHERE id = ?1 AND book_id = ?2 AND user_id = ?3")
    .bind(id, bookId, userId)
    .first<JournalRow>();
  if (!row) throw new HttpError(404, "not_found", "Reading note not found");
  return row;
}

const encoder = new TextEncoder();

async function storeContent(
  env: Env,
  userId: string,
  bookId: string,
  journalId: string,
  contentMd: string,
): Promise<{ contentMd: string | null; contentR2Key: string | null }> {
  const bytes = encoder.encode(contentMd).byteLength;
  if (bytes > MAX_JOURNAL_TOTAL_BYTES) {
    throw new HttpError(413, "too_large", "Reading note is too large");
  }
  const key = journalR2Key(userId, bookId, journalId);
  if (bytes > MAX_JOURNAL_CONTENT_BYTES) {
    await env.BOOKS.put(key, contentMd, {
      httpMetadata: { contentType: "text/markdown; charset=utf-8" },
    });
    return { contentMd: null, contentR2Key: key };
  }
  // Clean up any previous R2 spill when the note shrinks back below the D1 threshold.
  await env.BOOKS.delete(key).catch(() => undefined);
  return { contentMd, contentR2Key: null };
}

journals.get("/:bookId/journals", async (c) => {
  const book = await ownedBook(c, c.req.param("bookId"));
  const rows = await c.env.DB.prepare(
    "SELECT * FROM reading_journals WHERE book_id = ?1 AND user_id = ?2 ORDER BY updated_at DESC, created_at DESC",
  )
    .bind(book.id, c.get("user").id)
    .all<JournalRow>();
  const items = await Promise.all(rows.results.map((r) => rowToJournal(c.env.BOOKS, r)));
  return c.json({ journals: items });
});

journals.post("/:bookId/journals", journalBodyLimit, async (c) => {
  const book = await ownedBook(c, c.req.param("bookId"));
  const user = c.get("user");
  const body = await parseBody(c, createSchema);
  const id = body.id ?? newId();
  const exists = await c.env.DB.prepare("SELECT 1 AS x FROM reading_journals WHERE id = ?1").bind(id).first();
  if (exists) throw new HttpError(409, "conflict", "Reading note id already exists");

  const t = now();
  const title = body.title.replace(/[\r\n]+/g, " ").trim().slice(0, MAX_JOURNAL_TITLE_CHARS);
  const tags = sanitizeJournalTags(body.tags);
  const wordCount = countJournalWords(body.contentMd);
  const threadId = journalThreadId(id);
  const stored = await storeContent(c.env, user.id, book.id, id, body.contentMd);

  await c.env.DB.prepare(
    `INSERT INTO reading_journals (id, book_id, user_id, title, content_md, content_r2_key, tags_json, word_count, agent_thread_id, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)`,
  )
    .bind(id, book.id, user.id, title, stored.contentMd, stored.contentR2Key, JSON.stringify(tags), wordCount, threadId, t)
    .run();

  const row = await ownedJournal(user.id, book.id, id, c.env.DB);
  return c.json({ journal: await rowToJournal(c.env.BOOKS, row) }, 201);
});

journals.patch("/:bookId/journals/:id", journalBodyLimit, async (c) => {
  const book = await ownedBook(c, c.req.param("bookId"));
  const user = c.get("user");
  const cur = await ownedJournal(user.id, book.id, c.req.param("id"), c.env.DB);
  const body = await parseBody(c, patchSchema);

  if (body.expectedUpdatedAt !== undefined && cur.updated_at !== body.expectedUpdatedAt) {
    return c.json(
      {
        error: { code: "conflict", message: "This reading note was updated elsewhere." },
        journal: await rowToJournal(c.env.BOOKS, cur),
      },
      409,
    );
  }

  const nextTitle = body.title === undefined
    ? cur.title
    : body.title.replace(/[\r\n]+/g, " ").trim().slice(0, MAX_JOURNAL_TITLE_CHARS);
  const nextTags = body.tags === undefined
    ? (Array.isArray(safeJson(cur.tags_json)) ? sanitizeJournalTags((safeJson(cur.tags_json) as unknown[]).map(String)) : [])
    : sanitizeJournalTags(body.tags);
  const contentChanged = body.contentMd !== undefined;
  const nextStored = contentChanged
    ? await storeContent(c.env, user.id, book.id, cur.id, body.contentMd!)
    : { contentMd: cur.content_md, contentR2Key: cur.content_r2_key };
  const nextWordCount = contentChanged ? countJournalWords(body.contentMd!) : cur.word_count;
  const updatedAt = Math.max(now(), cur.updated_at + 1);

  await c.env.DB.prepare(
    `UPDATE reading_journals
     SET title = ?2, content_md = ?3, content_r2_key = ?4, tags_json = ?5, word_count = ?6, updated_at = ?7
     WHERE id = ?1 AND book_id = ?8 AND user_id = ?9`,
  )
    .bind(cur.id, nextTitle, nextStored.contentMd, nextStored.contentR2Key, JSON.stringify(nextTags), nextWordCount, updatedAt, book.id, user.id)
    .run();

  const fresh = await ownedJournal(user.id, book.id, cur.id, c.env.DB);
  return c.json({ journal: await rowToJournal(c.env.BOOKS, fresh) });
});

journals.delete("/:bookId/journals/:id", async (c) => {
  const book = await ownedBook(c, c.req.param("bookId"));
  const user = c.get("user");
  const cur = await ownedJournal(user.id, book.id, c.req.param("id"), c.env.DB);
  await clearBookAgents(c.env, user.id, book.id, cur.agent_thread_id);
  await c.env.DB.prepare("DELETE FROM chat_messages WHERE book_id = ?1 AND user_id = ?2 AND thread_id = ?3")
    .bind(book.id, user.id, cur.agent_thread_id)
    .run();
  if (cur.content_r2_key) {
    await c.env.BOOKS.delete(cur.content_r2_key).catch(() => undefined);
  } else {
    await c.env.BOOKS.delete(journalR2Key(user.id, book.id, cur.id)).catch(() => undefined);
  }
  await c.env.DB.prepare("DELETE FROM reading_journals WHERE id = ?1 AND book_id = ?2 AND user_id = ?3")
    .bind(cur.id, book.id, user.id)
    .run();
  return c.json({ ok: true });
});
