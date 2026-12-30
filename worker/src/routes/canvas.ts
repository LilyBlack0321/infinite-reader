import { Hono } from "hono";
import { z } from "zod";
import {
  DEFAULT_CARD_ROTATION,
  DEFAULT_CARD_WORLD_WIDTH,
  MAX_CANVAS_SCENE_BYTES,
  compileCanvasSpec,
  compileCustomSceneWithDiagnostics,
  type CanvasAnchor,
  type CanvasCardKind,
  type CanvasCitation,
  type CanvasItem,
  type CanvasSceneData,
  type CanvasSide,
  type CanvasSpec,
  type CanvasStatus,
} from "../../../shared/canvas";
import { type AppEnv, requireAuth } from "../auth";
import { sanitizeCanvasSpec } from "../agent/canvasTools";
import { agentRequest, clearBookAgents } from "../agent/client";
import type { AskRequest } from "../agent/protocol";
import { effectiveBillingMode, requireCredits } from "../lib/billing";
import { HttpError, enforceRateLimit, newId, now, parseBody, safeJson } from "../lib/util";
import { enqueueUnindexedBooks, enqueueUnsyncedShelfBooks } from "../pipeline";
import { ownedBook } from "./books";

export const canvas = new Hono<AppEnv>();
canvas.use("*", requireAuth);

const idField = z.string().min(4).max(64).regex(/^[A-Za-z0-9_-]+$/);
const num = z.number().finite().min(-1000).max(1000);
const cardKindSchema = z.enum(["table", "timeline", "diagram", "freeform", "matrix", "cycle", "bar_chart", "venn", "mermaid", "scene"]);
const sideSchema = z.enum(["left", "right", "free"]);

const anchorSchema = z.object({
  chapter: z.number().int().min(0),
  start: z.number().int().min(0),
  end: z.number().int().min(0),
  mode: z.enum(["original", "reflow"]).optional(),
  pdfPage: z.number().int().min(1).optional(),
  quote: z.string().max(20000),
});

const sceneSchema = z.object({
  elements: z.array(z.looseObject({})).max(1200),
  appState: z.looseObject({
    viewBackgroundColor: z.string().max(40).optional(),
    currentItemFontFamily: z.number().int().optional(),
    currentItemRoughness: z.number().int().optional(),
  }),
  width: z.number().finite().positive().max(20000),
  height: z.number().finite().positive().max(20000),
});

const createSchema = z.object({
  id: idField.optional(),
  annotationId: idField.nullish(),
  anchor: anchorSchema,
  title: z.string().max(200).default(""),
  cardKind: cardKindSchema.default("table"),
  side: sideSchema.default("right"),
  offsetX: num.default(0.9),
  offsetY: num.default(0),
  width: z.number().finite().min(3).max(20).default(DEFAULT_CARD_WORLD_WIDTH),
  rotation: z.number().finite().min(-0.8).max(0.8).default(DEFAULT_CARD_ROTATION),
  z: z.number().int().min(-10000).max(100000).default(0),
  pinned: z.boolean().default(false),
  collapsed: z.boolean().default(false),
  status: z.enum(["running", "ready", "failed"]).default("running"),
});

const patchSchema = z.object({
  title: z.string().max(200).optional(),
  annotationId: idField.nullable().optional(),
  side: sideSchema.optional(),
  offsetX: num.optional(),
  offsetY: num.optional(),
  width: z.number().finite().min(3).max(20).optional(),
  rotation: z.number().finite().min(-0.8).max(0.8).optional(),
  z: z.number().int().min(-10000).max(100000).optional(),
  pinned: z.boolean().optional(),
  collapsed: z.boolean().optional(),
  scene: sceneSchema.optional(),
  userEdited: z.boolean().optional(),
});

const runSchema = z.object({
  operationId: z.string().regex(/^[\w-]{1,100}$/).default(newId),
  instruction: z.string().trim().min(1).max(4000),
  preferredKind: cardKindSchema.optional(),
  expandWithBook: z.boolean().optional(),
  model: z.string().max(100).optional(),
  topK: z.number().int().min(1).max(12).default(8),
  selection: z
    .object({
      text: z.string().max(20000).optional(),
      chapterTitle: z.string().max(500).optional(),
      anchor: z.unknown().optional(),
    })
    .nullish(),
  context: z
    .object({
      before: z.string().max(20000).optional(),
      after: z.string().max(20000).optional(),
      chapterTitle: z.string().max(500).optional(),
    })
    .nullish(),
  readingPosition: z
    .object({
      chapter: z.number().int().min(0),
      start: z.number().int().min(0),
      chapterHref: z.string().max(2000).optional(),
      chapterTitle: z.string().max(500).optional(),
    })
    .optional(),
});

const importCitationSchema = z.object({
  n: z.number().int().min(1).max(999),
  kind: z.enum(["book", "web"]).optional(),
  bookId: z.string().max(100).optional(),
  bookTitle: z.string().max(500).optional(),
  chapterIndex: z.number().int().min(0).max(10000).optional(),
  chapterTitle: z.string().max(500).nullish(),
  chapterHref: z.string().max(2000).nullish(),
  charStart: z.number().int().min(0).optional(),
  charEnd: z.number().int().min(0).optional(),
  snippet: z.string().max(1000).optional(),
  url: z.string().max(2000).optional(),
  title: z.string().max(500).optional(),
});

const importSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("ready"),
    spec: z.unknown(),
    citations: z.array(importCitationSchema).max(64).default([]),
    model: z.string().max(120).optional(),
  }),
  z.object({
    status: z.literal("failed"),
    error: z.string().trim().min(1).max(500),
  }),
]);

interface CanvasRow {
  id: string;
  book_id: string;
  user_id: string;
  annotation_id: string | null;
  anchor_json: string;
  title: string;
  card_kind: string;
  spec_json: string | null;
  scene_json: string | null;
  scene_r2_key: string | null;
  citations_json: string;
  agent_thread_id: string | null;
  side: string;
  offset_x: number;
  offset_y: number;
  width: number;
  rotation: number;
  z: number;
  pinned: number;
  collapsed: number;
  status: string;
  error: string | null;
  user_edited: number;
  created_at: number;
  updated_at: number;
}

export function canvasR2Key(userId: string, bookId: string, itemId: string) {
  return `users/${userId}/canvas/${bookId}/${itemId}.json`;
}

export async function deleteCanvasAssets(bucket: R2Bucket, userId: string, bookId: string) {
  const prefix = `users/${userId}/canvas/${bookId}/`;
  let cursor: string | undefined;
  do {
    const listed = await bucket.list({ prefix, cursor });
    if (listed.objects.length) {
      await bucket.delete(listed.objects.map((o) => o.key));
    }
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);
}

async function hydrateScene(bucket: R2Bucket, row: CanvasRow): Promise<CanvasSceneData | null> {
  if (row.scene_json) {
    return safeJson(row.scene_json) as CanvasSceneData | null;
  }
  if (row.scene_r2_key) {
    const obj = await bucket.get(row.scene_r2_key);
    if (obj) return safeJson(await obj.text()) as CanvasSceneData | null;
  }
  return null;
}

async function rowToItem(bucket: R2Bucket, row: CanvasRow): Promise<CanvasItem> {
  return {
    id: row.id,
    bookId: row.book_id,
    annotationId: row.annotation_id,
    anchor: (safeJson(row.anchor_json) as CanvasAnchor | null) ?? { chapter: 0, start: 0, end: 0, quote: "" },
    title: row.title,
    cardKind: (row.card_kind as CanvasCardKind) || "table",
    spec: row.spec_json ? (safeJson(row.spec_json) as CanvasSpec | null) : null,
    scene: await hydrateScene(bucket, row),
    citations: (safeJson(row.citations_json) as CanvasCitation[] | null) ?? [],
    agentThreadId: row.agent_thread_id,
    side: (row.side as CanvasSide) || "right",
    offsetX: row.offset_x,
    offsetY: row.offset_y,
    width: row.width,
    rotation: row.rotation,
    z: row.z,
    pinned: Boolean(row.pinned),
    collapsed: Boolean(row.collapsed),
    status: (row.status as CanvasStatus) || "ready",
    error: row.error,
    userEdited: Boolean(row.user_edited),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function ownedItem(c: Parameters<typeof ownedBook>[0] & { req: { param: (k: string) => string } }, bookId: string, id: string) {
  const row = await c.env.DB.prepare(
    "SELECT * FROM canvas_items WHERE id = ?1 AND book_id = ?2 AND user_id = ?3",
  )
    .bind(id, bookId, c.get("user").id)
    .first<CanvasRow>();
  if (!row) throw new HttpError(404, "not_found", "Canvas item not found");
  return row;
}

export async function persistCanvasScene(
  env: Env,
  params: {
    userId: string;
    bookId: string;
    itemId: string;
    title: string;
    cardKind: CanvasCardKind;
    spec: CanvasSpec | null;
    scene: CanvasSceneData;
    citations?: CanvasCitation[];
    userEdited: boolean;
  },
) {
  const encoded = JSON.stringify(params.scene);
  let sceneJson: string | null = encoded;
  let sceneR2Key: string | null = null;
  if (encoded.length > MAX_CANVAS_SCENE_BYTES) {
    sceneR2Key = canvasR2Key(params.userId, params.bookId, params.itemId);
    await env.BOOKS.put(sceneR2Key, encoded, { httpMetadata: { contentType: "application/json; charset=utf-8" } });
    sceneJson = null;
  } else {
    // Clean up stale R2 object if a previously large scene shrunk back under the inline threshold.
    await env.BOOKS.delete(canvasR2Key(params.userId, params.bookId, params.itemId)).catch(() => undefined);
  }
  const t = now();
  await env.DB.prepare(
    `UPDATE canvas_items
     SET title = ?4,
         card_kind = ?5,
         spec_json = ?6,
         scene_json = ?7,
         scene_r2_key = ?8,
         citations_json = COALESCE(?9, citations_json),
         status = 'ready',
         error = NULL,
         user_edited = ?10,
         updated_at = ?11
     WHERE id = ?1 AND book_id = ?2 AND user_id = ?3`,
  )
    .bind(
      params.itemId,
      params.bookId,
      params.userId,
      params.title,
      params.cardKind,
      params.spec ? JSON.stringify(params.spec) : null,
      sceneJson,
      sceneR2Key,
      params.citations ? JSON.stringify(params.citations) : null,
      params.userEdited ? 1 : 0,
      t,
    )
    .run();
}

canvas.get("/:bookId/canvas", async (c) => {
  const book = await ownedBook(c, c.req.param("bookId"));
  const sinceRaw = Number(c.req.query("since") ?? 0);
  const since = Number.isFinite(sinceRaw) && sinceRaw > 0 ? sinceRaw : 0;
  const rows = await c.env.DB.prepare(
    "SELECT * FROM canvas_items WHERE book_id = ?1 AND user_id = ?2 AND updated_at > ?3 ORDER BY z, created_at",
  )
    .bind(book.id, c.get("user").id, since)
    .all<CanvasRow>();
  const items = await Promise.all(rows.results.map((r) => rowToItem(c.env.BOOKS, r)));
  return c.json({ items });
});

canvas.post("/:bookId/canvas", async (c) => {
  const book = await ownedBook(c, c.req.param("bookId"));
  const user = c.get("user");
  const b = await parseBody(c, createSchema);
  const id = b.id ?? newId();
  const threadId = `canvas:${id}`;
  const t = now();
  const exists = await c.env.DB.prepare("SELECT 1 AS x FROM canvas_items WHERE id = ?1").bind(id).first();
  if (exists) throw new HttpError(409, "conflict", "Canvas item id already exists");
  await c.env.DB.prepare(
    `INSERT INTO canvas_items (
      id, book_id, user_id, annotation_id, anchor_json, title, card_kind,
      citations_json, agent_thread_id, side, offset_x, offset_y, width, rotation,
      z, pinned, collapsed, status, user_edited, created_at, updated_at
    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, '[]', ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, 0, ?18, ?18)`,
  )
    .bind(
      id,
      book.id,
      user.id,
      b.annotationId ?? null,
      JSON.stringify(b.anchor),
      b.title,
      b.cardKind,
      threadId,
      b.side,
      b.offsetX,
      b.offsetY,
      b.width,
      b.rotation,
      b.z,
      b.pinned ? 1 : 0,
      b.collapsed ? 1 : 0,
      b.status,
      t,
    )
    .run();
  const row = await ownedItem(c, book.id, id);
  return c.json({ item: await rowToItem(c.env.BOOKS, row) }, 201);
});

canvas.patch("/:bookId/canvas/:id", async (c) => {
  const book = await ownedBook(c, c.req.param("bookId"));
  const user = c.get("user");
  const cur = await ownedItem(c, book.id, c.req.param("id"));
  const b = await parseBody(c, patchSchema);
  if (b.scene) {
    const raw = JSON.stringify(b.scene);
    if (raw.length > 2 * 1024 * 1024) throw new HttpError(413, "too_large", "Canvas scene exceeds 2 MB");
    await persistCanvasScene(c.env, {
      userId: user.id,
      bookId: book.id,
      itemId: cur.id,
      title: b.title ?? cur.title,
      cardKind: (cur.card_kind as CanvasCardKind) || "table",
      spec: cur.spec_json ? (safeJson(cur.spec_json) as CanvasSpec | null) : null,
      scene: b.scene as unknown as CanvasSceneData,
      userEdited: b.userEdited ?? true,
    });
  }
  await c.env.DB.prepare(
    `UPDATE canvas_items
     SET title = ?2,
         annotation_id = ?3,
         side = ?4,
         offset_x = ?5,
         offset_y = ?6,
         width = ?7,
         rotation = ?8,
         z = ?9,
         pinned = ?10,
         collapsed = ?11,
         updated_at = ?12
     WHERE id = ?1 AND book_id = ?13 AND user_id = ?14`,
  )
    .bind(
      cur.id,
      b.title ?? cur.title,
      b.annotationId === undefined ? cur.annotation_id : b.annotationId,
      b.side ?? cur.side,
      b.offsetX ?? cur.offset_x,
      b.offsetY ?? cur.offset_y,
      b.width ?? cur.width,
      b.rotation ?? cur.rotation,
      b.z ?? cur.z,
      b.pinned === undefined ? cur.pinned : b.pinned ? 1 : 0,
      b.collapsed === undefined ? cur.collapsed : b.collapsed ? 1 : 0,
      now(),
      book.id,
      user.id,
    )
    .run();
  const row = await ownedItem(c, book.id, cur.id);
  return c.json({ item: await rowToItem(c.env.BOOKS, row) });
});

canvas.delete("/:bookId/canvas/:id", async (c) => {
  const book = await ownedBook(c, c.req.param("bookId"));
  const user = c.get("user");
  const cur = await ownedItem(c, book.id, c.req.param("id"));
  if (cur.agent_thread_id) {
    await clearBookAgents(c.env, user.id, book.id, cur.agent_thread_id).catch(() => undefined);
  }
  await c.env.BOOKS.delete(canvasR2Key(user.id, book.id, cur.id)).catch(() => undefined);
  await c.env.DB.prepare("DELETE FROM canvas_items WHERE id = ?1 AND book_id = ?2 AND user_id = ?3")
    .bind(cur.id, book.id, user.id)
    .run();
  return c.json({ ok: true });
});

canvas.post("/:bookId/canvas/:id/run", async (c) => {
  const book = await ownedBook(c, c.req.param("bookId"));
  const user = c.get("user");
  const cur = await ownedItem(c, book.id, c.req.param("id"));
  const b = await parseBody(c, runSchema);
  c.set("costBookId", book.id);
  if (!c.env.DEEPSEEK_API_KEY) throw new HttpError(503, "llm_not_configured", "DEEPSEEK_API_KEY is not set");
  if (effectiveBillingMode(c.env, user.email) === "enforce") {
    const existingOp = await c.env.DB.prepare("SELECT 1 AS x FROM ai_usage WHERE operation_id = ?1 AND user_id = ?2 LIMIT 1")
      .bind(b.operationId, user.id)
      .first();
    if (!existingOp) await requireCredits(c.env, user, "canvas_agent");
  }
  if (book.status === "ready" && book.chunk_count > 0 && book.indexed_chunks < book.chunk_count) {
    c.executionCtx.waitUntil(enqueueUnindexedBooks(c.env, c.executionCtx, user.id, book.id).catch(() => undefined));
  }
  if (c.env.SHELF_VECTORIZE) {
    c.executionCtx.waitUntil(enqueueUnsyncedShelfBooks(c.env, c.executionCtx, user.id).catch(() => undefined));
  }
  await enforceRateLimit(c.env.DB, `canvas:${user.id}`, 20, 60);

  const threadId = cur.agent_thread_id || `canvas:${cur.id}`;
  await c.env.DB.prepare(
    "UPDATE canvas_items SET status = 'running', error = NULL, agent_thread_id = ?2, updated_at = ?3 WHERE id = ?1 AND book_id = ?4 AND user_id = ?5",
  )
    .bind(cur.id, threadId, now(), book.id, user.id)
    .run();

  const existingSpec = cur.spec_json ? (safeJson(cur.spec_json) as CanvasSpec | null) : undefined;
  const anchor = (safeJson(cur.anchor_json) as CanvasAnchor | null) ?? undefined;
  const input: AskRequest = {
    bookId: book.id,
    question: b.instruction,
    operationId: b.operationId,
    threadId,
    model: b.model,
    topK: b.topK,
    mode: "canvas",
    canvasItemId: cur.id,
    preferredKind: b.preferredKind,
    existingSpec,
    selection: b.selection ?? (anchor ? { text: anchor.quote, anchor } : null),
    context: b.context ?? null,
    readingPosition: b.readingPosition,
  };
  const scope = { userId: user.id, bookId: book.id, threadId };
  return agentRequest(c.env, scope, "/start", { scope, input });
});

canvas.get("/:bookId/canvas/:id/status", async (c) => {
  const book = await ownedBook(c, c.req.param("bookId"));
  const user = c.get("user");
  let cur = await ownedItem(c, book.id, c.req.param("id"));
  let pending: { operationId: string; messageId: string; userMessageId: string } | null = null;
  if (cur.status === "running" && cur.agent_thread_id) {
    const res = await agentRequest(
      c.env,
      { userId: user.id, bookId: book.id, threadId: cur.agent_thread_id },
      "/status",
    );
    if (res.ok) {
      const data = await res.json<{ pending: typeof pending }>();
      pending = data.pending ?? null;
      // Re-read row in case DO finished/healed it during reconcile().
      cur = await ownedItem(c, book.id, cur.id);
      if (!pending && cur.status === "running") {
        const hasScene = Boolean(cur.scene_json || cur.scene_r2_key);
        await c.env.DB.prepare(
          "UPDATE canvas_items SET status = ?2, error = ?3, updated_at = ?4 WHERE id = ?1 AND book_id = ?5 AND user_id = ?6",
        )
          .bind(cur.id, hasScene ? "ready" : "failed", hasScene ? null : "Task interrupted", now(), book.id, user.id)
          .run();
        cur = await ownedItem(c, book.id, cur.id);
      }
    }
  }
  return c.json({ item: await rowToItem(c.env.BOOKS, cur), pending });
});

canvas.get("/:bookId/canvas/:id/stream", async (c) => {
  const book = await ownedBook(c, c.req.param("bookId"));
  const user = c.get("user");
  const cur = await ownedItem(c, book.id, c.req.param("id"));
  const operationId = c.req.query("operationId") ?? "";
  if (!/^[\w-]{1,100}$/.test(operationId)) {
    throw new HttpError(400, "invalid_request", "Invalid operationId");
  }
  const threadId = cur.agent_thread_id || `canvas:${cur.id}`;
  return agentRequest(
    c.env,
    { userId: user.id, bookId: book.id, threadId },
    `/stream?operationId=${encodeURIComponent(operationId)}`,
  );
});

canvas.post("/:bookId/canvas/:id/cancel", async (c) => {
  const book = await ownedBook(c, c.req.param("bookId"));
  const user = c.get("user");
  const cur = await ownedItem(c, book.id, c.req.param("id"));
  const b = await parseBody(c, z.object({ operationId: z.string().regex(/^[\w-]{1,100}$/) }));
  const threadId = cur.agent_thread_id || `canvas:${cur.id}`;
  const res = await agentRequest(c.env, { userId: user.id, bookId: book.id, threadId }, "/cancel", { operationId: b.operationId });
  if (!cur.scene_json && !cur.scene_r2_key) {
    await c.env.DB.prepare("UPDATE canvas_items SET status = 'failed', error = 'Cancelled', updated_at = ?2 WHERE id = ?1")
      .bind(cur.id, now())
      .run();
  } else {
    await c.env.DB.prepare("UPDATE canvas_items SET status = 'ready', error = NULL, updated_at = ?2 WHERE id = ?1")
      .bind(cur.id, now())
      .run();
  }
  return res;
});

/**
 * Prepare a canvas card for host-side LLM execution (e.g. DSH `ctx.llm`),
 * validating ownership and marking `running` without charging cloud LLM Credits.
 */
canvas.post("/:bookId/canvas/:id/prepare", async (c) => {
  const book = await ownedBook(c, c.req.param("bookId"));
  const user = c.get("user");
  const cur = await ownedItem(c, book.id, c.req.param("id"));
  await enforceRateLimit(c.env.DB, `canvas:prepare:${user.id}`, 60, 60);
  if (book.status === "ready" && book.chunk_count > 0 && book.indexed_chunks < book.chunk_count) {
    c.executionCtx.waitUntil(enqueueUnindexedBooks(c.env, c.executionCtx, user.id, book.id).catch(() => undefined));
  }
  if (c.env.SHELF_VECTORIZE) {
    c.executionCtx.waitUntil(enqueueUnsyncedShelfBooks(c.env, c.executionCtx, user.id).catch(() => undefined));
  }
  const hasScene = Boolean(cur.scene_json || cur.scene_r2_key);
  await c.env.DB.prepare(
    "UPDATE canvas_items SET status = 'running', error = NULL, updated_at = ?2 WHERE id = ?1 AND book_id = ?3 AND user_id = ?4",
  )
    .bind(cur.id, now(), book.id, user.id)
    .run();
  const row = await ownedItem(c, book.id, cur.id);
  return c.json({ item: await rowToItem(c.env.BOOKS, row), hasScene });
});

/**
 * Compile and persist a CanvasSpec produced by an external host LLM (e.g. DSH `ctx.llm`)
 * into D1/R2 without charging cloud LLM Credits.
 */
canvas.post("/:bookId/canvas/:id/import", async (c) => {
  const book = await ownedBook(c, c.req.param("bookId"));
  const user = c.get("user");
  const cur = await ownedItem(c, book.id, c.req.param("id"));
  await enforceRateLimit(c.env.DB, `canvas:import:${user.id}`, 60, 60);
  const b = await parseBody(c, importSchema);

  if (b.status === "failed") {
    const hasScene = Boolean(cur.scene_json || cur.scene_r2_key);
    await c.env.DB.prepare(
      "UPDATE canvas_items SET status = ?2, error = ?3, updated_at = ?4 WHERE id = ?1 AND book_id = ?5 AND user_id = ?6",
    )
      .bind(cur.id, hasScene ? "ready" : "failed", hasScene ? null : b.error.slice(0, 300), now(), book.id, user.id)
      .run();
    const row = await ownedItem(c, book.id, cur.id);
    return c.json({ status: hasScene ? "ready" : "failed", item: await rowToItem(c.env.BOOKS, row) });
  }

  // Deduplicate citations by n and verify any cross-book references belong to this user.
  const otherIds = [...new Set(
    b.citations
      .map((ct) => ct.bookId?.trim())
      .filter((id): id is string => Boolean(id && id !== book.id)),
  )];
  const ownedOtherIds = new Set<string>([book.id]);
  for (const otherId of otherIds) {
    const ok = await c.env.DB.prepare(
      "SELECT id FROM books WHERE id = ?1 AND user_id = ?2 AND status != 'deleting'",
    )
      .bind(otherId, user.id)
      .first();
    if (ok) ownedOtherIds.add(otherId);
  }

  const seenN = new Set<number>();
  const cleanCitations: CanvasCitation[] = [];
  for (const ct of [...b.citations].sort((a, d) => a.n - d.n)) {
    if (seenN.has(ct.n)) continue;
    if (ct.kind === "web") {
      if (!ct.url) continue;
      seenN.add(ct.n);
      cleanCitations.push({
        n: ct.n,
        kind: "web",
        url: ct.url,
        ...(ct.title ? { title: ct.title } : {}),
        ...(ct.snippet ? { snippet: ct.snippet.slice(0, 320) } : {}),
      });
      continue;
    }
    const targetBookId = ct.bookId?.trim() || book.id;
    if (!ownedOtherIds.has(targetBookId)) continue;
    seenN.add(ct.n);
    cleanCitations.push({
      n: ct.n,
      kind: "book",
      bookId: targetBookId,
      ...(ct.bookTitle ? { bookTitle: ct.bookTitle } : {}),
      ...(ct.chapterIndex !== undefined ? { chapterIndex: ct.chapterIndex } : {}),
      ...(ct.chapterTitle !== undefined ? { chapterTitle: ct.chapterTitle } : {}),
      ...(ct.chapterHref !== undefined ? { chapterHref: ct.chapterHref } : {}),
      ...(ct.charStart !== undefined ? { charStart: ct.charStart } : {}),
      ...(ct.charEnd !== undefined ? { charEnd: ct.charEnd } : {}),
      ...(ct.snippet ? { snippet: ct.snippet.slice(0, 320) } : {}),
    });
  }

  const validated = sanitizeCanvasSpec(b.spec, new Set(cleanCitations.map((ct) => ct.n)));
  if (!validated.ok) {
    throw new HttpError(400, "invalid_canvas_spec", validated.error);
  }

  const { spec } = validated;
  const compiled = spec.kind === "scene"
    ? compileCustomSceneWithDiagnostics(spec, cur.id)
    : { scene: compileCanvasSpec(spec, cur.id), warnings: [] as string[] };

  await persistCanvasScene(c.env, {
    userId: user.id,
    bookId: book.id,
    itemId: cur.id,
    title: spec.title,
    cardKind: spec.kind,
    spec,
    scene: compiled.scene,
    citations: cleanCitations,
    userEdited: false,
  });

  const row = await ownedItem(c, book.id, cur.id);
  return c.json({
    status: "ready",
    item: await rowToItem(c.env.BOOKS, row),
    spec,
    scene: compiled.scene,
    citations: cleanCitations,
    warnings: compiled.warnings,
  });
});
