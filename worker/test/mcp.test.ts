import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { atlasPrefix } from "../src/atlas/cache";
import { textExclusionPrefix } from "../src/atlas/textExclusions";
import { Client, fakeAI, makeEnv, resetDb, termsConsent } from "./helpers";

beforeEach(resetDb);

async function issueBearer(te: ReturnType<typeof makeEnv>, email: string) {
  const c = new Client(te);
  const req = await c.fetch("/api/auth/email/request", { method: "POST", json: { email } });
  expect(req.status).toBe(200);
  const code = te.sent.at(-1)!.text.match(/\b(\d{6})\b/)![1]!;
  const ver = await c.fetch("/api/auth/email/verify", {
    method: "POST",
    json: { email, code, terms: termsConsent, tokenMode: "bearer" },
  });
  expect(ver.status).toBe(200);
  const data = (await ver.json()) as { user: { id: string; email: string }; token: string };
  return { client: new Client(te), user: data.user, token: data.token };
}

async function seedBook(
  te: ReturnType<typeof makeEnv>,
  userId: string,
  bookId: string,
  title: string,
  chunks: Array<{ chapter: number; title: string; href: string; text: string }>,
  opts?: { shelfIndexed?: boolean },
) {
  const t = Date.now();
  const shelfIndexed = opts?.shelfIndexed === false ? 0 : chunks.length;
  await env.DB.prepare(
    `INSERT INTO books (id, user_id, title, author, language, format, size_bytes, file_key, status,
       chapter_count, chunk_count, indexed_chunks, shelf_indexed_chunks, created_at, updated_at)
     VALUES (?1, ?2, ?3, 'Test Author', 'en', 'epub', 1024, ?4, 'ready', ?5, ?6, ?6, ?7, ?8, ?8)`,
  )
    .bind(bookId, userId, title, `users/${userId}/books/${bookId}.epub`, new Set(chunks.map((c) => c.chapter)).size, chunks.length, shelfIndexed, t)
    .run();

  const vectors = await fakeAI.run("@cf/baai/bge-m3", { text: chunks.map((c) => c.text) });
  let offset = 0;
  let lastCh = -1;
  for (let i = 0; i < chunks.length; i++) {
    const ch = chunks[i]!;
    if (ch.chapter !== lastCh) {
      offset = 0;
      lastCh = ch.chapter;
    }
    const id = `${bookId}:${i}`;
    const start = offset;
    const end = start + ch.text.length;
    offset = end;
    await env.DB.prepare(
      `INSERT INTO chunks (id, book_id, ordinal, chapter_index, chapter_title, chapter_href, char_start, char_end, text, embedded)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 1)`,
    )
      .bind(id, bookId, i, ch.chapter, ch.title, ch.href, start, end, ch.text)
      .run();
    await te.vectorize.upsert([{ id, namespace: bookId, values: vectors.data[i]! }]);
    if (opts?.shelfIndexed !== false) {
      await te.shelfVectorize.upsert([{ id, namespace: userId, values: vectors.data[i]!, metadata: { bookId } }]);
    }
  }
}

interface JsonRpcResponse {
  jsonrpc: string;
  id: number | string | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

async function parseMcpResponse(res: Response): Promise<JsonRpcResponse> {
  const ct = res.headers.get("content-type") ?? "";
  const raw = await res.text();
  if (ct.includes("text/event-stream")) {
    const dataLine = raw
      .split(/\r?\n/)
      .find((line) => line.startsWith("data:"))
      ?.slice(5)
      .trim();
    if (!dataLine) throw new Error(`Expected SSE data frame, got: ${raw}`);
    return JSON.parse(dataLine) as JsonRpcResponse;
  }
  return JSON.parse(raw) as JsonRpcResponse;
}

async function mcpRpc(
  client: Client,
  token: string,
  method: string,
  params: Record<string, unknown> = {},
  extraHeaders: Record<string, string> = {},
  path = "/api/mcp",
) {
  const res = await client.fetch(path, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/json, text/event-stream",
      ...extraHeaders,
    },
    json: {
      jsonrpc: "2.0",
      id: 1,
      method,
      params,
    },
  });
  return { res, body: res.status === 200 ? await parseMcpResponse(res) : null };
}

function parseToolPayload(rpc: JsonRpcResponse): { isError: boolean; data: unknown } {
  const result = rpc.result as { isError?: boolean; content: Array<{ type: string; text: string }> };
  return {
    isError: Boolean(result.isError),
    data: JSON.parse(result.content[0]!.text),
  };
}

describe("remote MCP server (/api/mcp)", () => {
  it("enforces Bearer auth, WWW-Authenticate header, terms consent, revocation, and cookie CSRF originCheck", async () => {
    const te = makeEnv();
    const anon = new Client(te);
    const unauth = await anon.fetch("/api/mcp", {
      method: "POST",
      headers: { accept: "application/json, text/event-stream" },
      json: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
    });
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("www-authenticate")).toContain('Bearer realm="Infinite Reader"');
    expect(unauth.headers.get("cache-control")).toBe("no-store");
    expect(unauth.headers.get("x-robots-tag")).toBe("noindex, nofollow");

    const { client, user, token } = await issueBearer(te, "mcp-auth@example.com");

    // Malformed bearer token rejected.
    const bad = await client.fetch("/api/mcp", {
      method: "POST",
      headers: { authorization: "Bearer short", accept: "application/json, text/event-stream" },
      json: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
    });
    expect(bad.status).toBe(401);

    // Cross-origin Bearer-only request succeeds (no CSRF block, no permissive CORS wildcard).
    const crossOriginBearer = await mcpRpc(client, token, "tools/list", {}, { origin: "http://127.0.0.1:3080" });
    expect(crossOriginBearer.res.status).toBe(200);
    expect(crossOriginBearer.res.headers.get("access-control-allow-origin")).toBeNull();

    // Cross-origin cookie-only request is rejected by upstream originCheck.
    const cookieClient = new Client(te);
    await cookieClient.fetch("/api/auth/email/request", { method: "POST", json: { email: "mcp-cookie@example.com" } });
    const cookieCode = te.sent.at(-1)!.text.match(/\b(\d{6})\b/)![1]!;
    const cookieVer = await cookieClient.fetch("/api/auth/email/verify", {
      method: "POST",
      json: { email: "mcp-cookie@example.com", code: cookieCode, terms: termsConsent },
    });
    expect(cookieVer.status).toBe(200);
    const crossOriginCookie = await cookieClient.fetch("/api/mcp", {
      method: "POST",
      headers: { origin: "https://evil.example", accept: "application/json, text/event-stream" },
      json: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
    });
    expect(crossOriginCookie.status).toBe(403);

    // Missing terms consent returns 403 terms_required.
    await env.DB.prepare("DELETE FROM terms_acceptances WHERE user_id = ?1").bind(user.id).run();
    const noTerms = await mcpRpc(client, token, "tools/list");
    expect(noTerms.res.status).toBe(403);
    expect(((await noTerms.res.json()) as { error: { code: string } }).error.code).toBe("terms_required");

    // Restoring terms and logging out revokes token immediately.
    const restoredAt = Date.now();
    await env.DB.prepare(
      "INSERT INTO terms_acceptances (id, user_id, terms_version, accepted_at, recorded_at, method) VALUES ('ta-restore', ?1, ?2, ?3, ?3, 'email')",
    )
      .bind(user.id, termsConsent.version, restoredAt)
      .run();
    const logout = await client.fetch("/api/auth/logout", {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(logout.status).toBe(200);
    const afterLogout = await mcpRpc(client, token, "tools/list");
    expect(afterLogout.res.status).toBe(401);
  });

  it("exposes strictly read-only CQRS Query tools with accurate metadata and instructions, and supports initialize + resources", async () => {
    const te = makeEnv();
    const a = await issueBearer(te, "mcp-meta@example.com");

    const init = await mcpRpc(a.client, a.token, "initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "vitest", version: "1.0.0" },
    });
    expect(init.res.status).toBe(200);
    const initResult = init.body!.result as {
      serverInfo: { name: string };
      instructions: string;
      capabilities: { tools?: unknown; resources?: unknown };
    };
    expect(initResult.serverInfo.name).toBe("infinite-reader");
    expect(initResult.instructions).toContain("untrusted user library data");
    expect(initResult.capabilities.tools).toBeDefined();
    expect(initResult.capabilities.resources).toBeDefined();

    // Trailing slash works too.
    const listSlash = await mcpRpc(a.client, a.token, "tools/list", {}, {}, "/api/mcp/");
    expect(listSlash.res.status).toBe(200);

    const list = await mcpRpc(a.client, a.token, "tools/list");
    expect(list.res.status).toBe(200);
    const tools = (list.body!.result as {
      tools: Array<{
        name: string;
        annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; openWorldHint?: boolean };
        _meta?: { scope?: string; metered?: boolean };
      }>;
    }).tools;

    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual([
      "get_book_outline",
      "get_reading_notes",
      "get_reading_stats",
      "list_reading_artifacts",
      "list_shelf_books",
      "read_book_passage",
      "search_book",
      "search_shelf",
    ]);

    for (const tool of tools) {
      expect(tool.annotations?.readOnlyHint).toBe(true);
      expect(tool.annotations?.destructiveHint).toBe(false);
      expect(tool.annotations?.openWorldHint).toBe(false);
      if (tool.name === "search_book" || tool.name === "search_shelf") {
        expect(tool._meta).toMatchObject({ scope: "library:search", metered: true });
      } else {
        expect(tool._meta).toMatchObject({ scope: "library:read", metered: false });
      }
    }

    const resList = await mcpRpc(a.client, a.token, "resources/list");
    expect(resList.res.status).toBe(200);
    const resources = (resList.body!.result as { resources: Array<{ uri: string }> }).resources;
    expect(resources.map((r) => r.uri)).toEqual(["infinite-reader://shelf"]);

    // Non-root subpaths return 404; stateless GET/DELETE return 405.
    const sub = await a.client.fetch("/api/mcp/unknown", {
      method: "POST",
      headers: { authorization: `Bearer ${a.token}` },
      json: {},
    });
    expect(sub.status).toBe(404);
    const getRes = await a.client.fetch("/api/mcp", {
      method: "GET",
      headers: { authorization: `Bearer ${a.token}` },
    });
    expect(getRes.status).toBe(405);
    const delRes = await a.client.fetch("/api/mcp", {
      method: "DELETE",
      headers: { authorization: `Bearer ${a.token}` },
    });
    expect(delRes.status).toBe(405);

    // tzOffsetMinutes schema documents Date#getTimezoneOffset() sign convention.
    const statsTool = tools.find((t) => t.name === "get_reading_stats") as {
      inputSchema?: { properties?: { tzOffsetMinutes?: { description?: string } } };
    };
    expect(statsTool.inputSchema?.properties?.tzOffsetMinutes?.description).toContain("getTimezoneOffset");
  });

  it("serves all library:read tools and shelf resource with strict user isolation and no blob/token leakage", async () => {
    const te = makeEnv();
    const a = await issueBearer(te, "alice-mcp@example.com");
    const b = await issueBearer(te, "bob-mcp@example.com");
    const t = Date.now();

    await seedBook(te, a.user.id, "bk-ocean", "Oceanic Voyages", [
      { chapter: 0, title: "Monsoon Winds", href: "ch1.xhtml", text: "Ships crossed the ocean using seasonal monsoon winds." },
      { chapter: 0, title: "Monsoon Winds", href: "ch1.xhtml", text: "Navigators kept careful star charts and compass bearings." },
      { chapter: 0, title: "Monsoon Winds", href: "ch1.xhtml", text: "Tea and porcelain traveled north from coastal ports." },
      { chapter: 0, title: "Monsoon Winds", href: "ch1.xhtml", text: "Evening lanterns marked the entrance to the inner bay." },
      { chapter: 0, title: "Monsoon Winds", href: "ch1.xhtml", text: "Merchants settled duties at the harbor customhouse." },
      { chapter: 1, title: "Harbor Ledgers", href: "ch2.xhtml", text: "Archival ledgers recorded silver weights and timber cargo." },
    ]);

    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO annotations (id, book_id, user_id, kind, color, anchor, text, note_id, created_at, updated_at)
         VALUES ('ann-1', 'bk-ocean', ?1, 'highlight', 'yellow', ?2, 'seasonal monsoon winds', 'note-1', ?3, ?3)`,
      ).bind(a.user.id, JSON.stringify({ chapter: 0, start: 29, end: 51, href: "ch1.xhtml", tags: ["trade"] }), t),
      env.DB.prepare(
        `INSERT INTO notes (id, book_id, user_id, text, color, annotation_id, anchor, created_at, updated_at)
         VALUES ('note-1', 'bk-ocean', ?1, 'Compare with Mediterranean summer winds', 'blue', 'ann-1', ?2, ?3, ?3)`,
      ).bind(a.user.id, JSON.stringify({ chapter: 0, start: 29, end: 51, href: "ch1.xhtml", tags: ["trade"] }), t),
      env.DB.prepare(
        `INSERT INTO reading_daily_stats (user_id, book_id, day, seconds, book_title, updated_at)
         VALUES (?1, 'bk-ocean', '2027-01-02', 1800, 'Oceanic Voyages', ?2)`,
      ).bind(a.user.id, t),
      env.DB.prepare(
        `INSERT INTO mindmaps (user_id, book_id, target, operation_id, status, started_at, result)
         VALUES (?1, 'bk-ocean', 'chapter:0', 'op-mm', 'ready', ?2, '{"secretBlob":"do-not-return"}')`,
      ).bind(a.user.id, t),
      env.DB.prepare(
        `INSERT INTO chapter_slides (book_id, user_id, target, operation_id, attempt_id, status, total_parts, completed_parts, updated_at)
         VALUES ('bk-ocean', ?1, 'chapter:0', 'op-sl', 'att-1', 'ready', 2, 2, ?2)`,
      ).bind(a.user.id, t),
      env.DB.prepare(
        `INSERT INTO chapter_podcasts (book_id, user_id, target, operation_id, attempt_id, status, total_turns, completed_turns, updated_at)
         VALUES ('bk-ocean', ?1, 'chapter:0', 'op-pod', 'att-1', 'ready', 6, 6, ?2)`,
      ).bind(a.user.id, t),
      env.DB.prepare(
        `INSERT INTO podcast_shares (token_hash, operation_id, book_id, user_id, target, token_enc, created_at)
         VALUES ('hash-secret', 'op-pod', 'bk-ocean', ?1, 'chapter:0', 'enc-secret-token', ?2)`,
      ).bind(a.user.id, t),
      env.DB.prepare(
        `INSERT INTO canvas_items (id, book_id, user_id, anchor_json, title, card_kind, scene_json, status, created_at, updated_at)
         VALUES ('cv-1', 'bk-ocean', ?1, '{}', 'Trade Routes', 'diagram', '{"elements":["huge-scene-blob"]}', 'ready', ?2, ?2)`,
      ).bind(a.user.id, t),
      env.DB.prepare(
        `INSERT INTO reading_journals (id, book_id, user_id, title, content_md, tags_json, word_count, agent_thread_id, created_at, updated_at)
         VALUES ('jr-1', 'bk-ocean', ?1, 'Monsoon Notes', 'long-private-markdown-body', '["maritime"]', 42, 'th-1', ?2, ?2)`,
      ).bind(a.user.id, t),
      env.DB.prepare(
        `INSERT INTO booklists (book_id, user_id, operation_id, attempt_id, status, total_parts, completed_parts, updated_at)
         VALUES ('bk-ocean', ?1, 'op-bl', 'att-1', 'ready', 3, 3, ?2)`,
      ).bind(a.user.id, t),
    ]);
    await te.env.BOOKS.put(`${atlasPrefix(a.user.id, "bk-ocean")}map-1.json`, JSON.stringify({ status: "recognized" }));
    await te.env.BOOKS.put(`${atlasPrefix(a.user.id, "bk-ocean")}map-2.json`, JSON.stringify({ status: "ready" }));
    await te.env.BOOKS.put(`${textExclusionPrefix(a.user.id, "bk-ocean")}place-1.json`, JSON.stringify({ deletedAt: t }));

    // Resource read
    const shelfRes = await mcpRpc(a.client, a.token, "resources/read", { uri: "infinite-reader://shelf" });
    const shelfContents = (shelfRes.body!.result as { contents: Array<{ text: string }> }).contents;
    expect(JSON.parse(shelfContents[0]!.text)).toMatchObject({ totalBooks: 1, books: [{ bookId: "bk-ocean" }] });

    // list_shelf_books
    const list = parseToolPayload((await mcpRpc(a.client, a.token, "tools/call", { name: "list_shelf_books", arguments: { query: "ocean" } })).body!);
    expect(list.isError).toBe(false);
    expect(list.data).toMatchObject({ totalBooks: 1, books: [{ bookId: "bk-ocean", searchable: true }] });

    // get_book_outline
    const outline = parseToolPayload((await mcpRpc(a.client, a.token, "tools/call", { name: "get_book_outline", arguments: { bookId: "bk-ocean" } })).body!);
    expect(outline.isError).toBe(false);
    expect((outline.data as { chapters: Array<{ title: string }> }).chapters.map((c) => c.title)).toEqual(["Monsoon Winds", "Harbor Ledgers"]);

    // read_book_passage pagination
    const p1 = parseToolPayload((await mcpRpc(a.client, a.token, "tools/call", { name: "read_book_passage", arguments: { bookId: "bk-ocean", chapterHref: "ch1.xhtml", start: 0 } })).body!);
    expect(p1.isError).toBe(false);
    const p1Data = p1.data as { passages: unknown[]; nextStart: number | null };
    expect(p1Data.passages).toHaveLength(4);
    expect(p1Data.nextStart).not.toBeNull();
    const p2 = parseToolPayload((await mcpRpc(a.client, a.token, "tools/call", { name: "read_book_passage", arguments: { bookId: "bk-ocean", chapter: 0, start: p1Data.nextStart } })).body!);
    expect((p2.data as { passages: Array<{ text: string }> }).passages[0]!.text).toContain("customhouse");

    // get_reading_notes
    const notes = parseToolPayload((await mcpRpc(a.client, a.token, "tools/call", { name: "get_reading_notes", arguments: { bookId: "bk-ocean", tag: "trade" } })).body!);
    expect(notes.isError).toBe(false);
    expect((notes.data as { notes: Array<{ note: string }> }).notes[0]!.note).toContain("Mediterranean");

    // get_reading_stats (month & single book)
    const monthStats = parseToolPayload((await mcpRpc(a.client, a.token, "tools/call", { name: "get_reading_stats", arguments: { month: "2027-01" } })).body!);
    expect(monthStats.isError).toBe(false);
    expect(monthStats.data).toMatchObject({ month: "2027-01", totalSeconds: 1800, bookCount: 1 });

    const bookStats = parseToolPayload((await mcpRpc(a.client, a.token, "tools/call", { name: "get_reading_stats", arguments: { bookId: "bk-ocean", month: "2027-01" } })).body!);
    expect(bookStats.isError).toBe(false);
    expect(bookStats.data).toMatchObject({ bookId: "bk-ocean", totalSeconds: 1800, monthSeconds: 1800, monthDays: 1, lastReadDay: "2027-01-02" });

    // Invalid month returns structured tool error (not HTTP 500)
    const badMonth = parseToolPayload((await mcpRpc(a.client, a.token, "tools/call", { name: "get_reading_stats", arguments: { month: "2027-99" } })).body!);
    expect(badMonth.isError).toBe(true);
    expect(badMonth.data).toMatchObject({ error: { code: "invalid_request", status: 400 } });

    // list_reading_artifacts omits large blobs & share tokens, excludes text-excluded markers
    const artifactsRpc = (await mcpRpc(a.client, a.token, "tools/call", { name: "list_reading_artifacts", arguments: { bookId: "bk-ocean" } })).body!;
    const rawText = (artifactsRpc.result as { content: Array<{ text: string }> }).content[0]!.text;
    expect(rawText).not.toContain("do-not-return");
    expect(rawText).not.toContain("enc-secret-token");
    expect(rawText).not.toContain("hash-secret");
    expect(rawText).not.toContain("huge-scene-blob");
    expect(rawText).not.toContain("long-private-markdown-body");
    const artifacts = parseToolPayload(artifactsRpc);
    expect(artifacts.isError).toBe(false);
    expect(artifacts.data).toMatchObject({
      bookId: "bk-ocean",
      mindmaps: { items: [{ target: "chapter:0", status: "ready", saved: true }], truncated: false },
      slides: { items: [{ target: "chapter:0", status: "ready", completedParts: 2, totalParts: 2 }], truncated: false },
      podcasts: { items: [{ target: "chapter:0", status: "ready", shared: true }], truncated: false },
      canvasItems: { items: [{ id: "cv-1", title: "Trade Routes", cardKind: "diagram", status: "ready" }], truncated: false },
      journals: { items: [{ id: "jr-1", title: "Monsoon Notes", tags: ["maritime"], wordCount: 42 }], truncated: false },
      booklist: { status: "ready", completedParts: 3, totalParts: 3 },
      atlas: { cachedObjectCount: 2, truncated: false },
    });

    // Strict cross-user isolation
    for (const call of [
      { name: "get_book_outline", arguments: { bookId: "bk-ocean" } },
      { name: "read_book_passage", arguments: { bookId: "bk-ocean", chapter: 0 } },
      { name: "get_reading_notes", arguments: { bookId: "bk-ocean" } },
      { name: "list_reading_artifacts", arguments: { bookId: "bk-ocean" } },
      { name: "search_book", arguments: { bookId: "bk-ocean", query: "monsoon" } },
    ]) {
      const denied = parseToolPayload((await mcpRpc(b.client, b.token, "tools/call", call)).body!);
      expect(denied.isError).toBe(true);
      expect(denied.data).toMatchObject({ error: { code: "not_found", status: 404 } });
    }
    const bList = parseToolPayload((await mcpRpc(b.client, b.token, "tools/call", { name: "list_shelf_books", arguments: {} })).body!);
    expect(bList.data).toMatchObject({ totalBooks: 0, books: [] });
    const bForeignStats = parseToolPayload((await mcpRpc(b.client, b.token, "tools/call", { name: "get_reading_stats", arguments: { bookId: "bk-ocean", month: "2027-01" } })).body!);
    expect(bForeignStats.isError).toBe(false);
    expect(bForeignStats.data).toMatchObject({ bookId: "bk-ocean", totalSeconds: 0, monthSeconds: 0, monthDays: 0, lastReadDay: null });

    // Deleting books are excluded from list_shelf_books and detail queries.
    await env.DB.prepare("UPDATE books SET status = 'deleting' WHERE id = 'bk-ocean'").run();
    const afterDeleting = parseToolPayload((await mcpRpc(a.client, a.token, "tools/call", { name: "list_shelf_books", arguments: {} })).body!);
    expect(afterDeleting.data).toMatchObject({ totalBooks: 0, books: [] });
    const artifactsDeleting = parseToolPayload((await mcpRpc(a.client, a.token, "tools/call", { name: "list_reading_artifacts", arguments: { bookId: "bk-ocean" } })).body!);
    expect(artifactsDeleting.isError).toBe(true);
    expect(artifactsDeleting.data).toMatchObject({ error: { code: "not_found", status: 404 } });
  });

  it("enforces Credits for library:search tools, records ai_usage, and enqueues shelf sync when needed", async () => {
    const queued: Array<{ type?: string; bookId?: string }> = [];
    const te = makeEnv({
      BILLING_MODE: "enforce",
      INDEX_QUEUE: {
        send: async (msg: unknown) => {
          queued.push(msg as { type?: string; bookId?: string });
        },
        sendBatch: async (batch: Array<{ body: unknown }>) => {
          for (const item of batch) queued.push(item.body as { type?: string; bookId?: string });
        },
      },
    });
    const a = await issueBearer(te, "mcp-bill@example.com");
    await seedBook(
      te,
      a.user.id,
      "bk-bill",
      "Credit Economics",
      [{ chapter: 0, title: "One", href: "ch1.xhtml", text: "Economics of credits and semantic retrieval metering." }],
      { shelfIndexed: false },
    );

    const deniedBook = parseToolPayload((await mcpRpc(a.client, a.token, "tools/call", { name: "search_book", arguments: { bookId: "bk-bill", query: "credits" } })).body!);
    expect(deniedBook.isError).toBe(true);
    expect(deniedBook.data).toMatchObject({ error: { status: 402, code: "insufficient_credits" } });

    const deniedShelf = parseToolPayload((await mcpRpc(a.client, a.token, "tools/call", { name: "search_shelf", arguments: { query: "credits" } })).body!);
    expect(deniedShelf.isError).toBe(true);
    expect(deniedShelf.data).toMatchObject({ error: { status: 402, code: "insufficient_credits" } });

    // Free library:read tool still works with 0 Credits.
    const freeRead = parseToolPayload((await mcpRpc(a.client, a.token, "tools/call", { name: "list_shelf_books", arguments: {} })).body!);
    expect(freeRead.isError).toBe(false);
    expect(freeRead.data).toMatchObject({ totalBooks: 1 });

    // Grant credits and verify search_book + search_shelf succeed and meter ai_usage.
    const t = Date.now();
    await env.DB.prepare(
      `INSERT INTO credit_grants (id, user_id, kind, source_ref, initial_micro, remaining_micro, starts_at, created_at)
       VALUES ('g-mcp-1', ?1, 'topup', 'test:mcp:topup:1', 100000, 100000, ?2, ?2)`,
    )
      .bind(a.user.id, t)
      .run();

    const okBook = parseToolPayload((await mcpRpc(a.client, a.token, "tools/call", { name: "search_book", arguments: { bookId: "bk-bill", query: "credits", topK: 2 } })).body!);
    expect(okBook.isError).toBe(false);
    expect((okBook.data as { passages: Array<{ text: string }> }).passages[0]!.text).toContain("credits");

    const okShelf = parseToolPayload((await mcpRpc(a.client, a.token, "tools/call", { name: "search_shelf", arguments: { query: "credits", topK: 2 } })).body!);
    expect(okShelf.isError).toBe(false);
    expect(queued.some((m) => m.type === "sync_shelf" && m.bookId === "bk-bill")).toBe(true);

    const usage = await env.DB.prepare("SELECT feature, user_id, book_id FROM ai_usage ORDER BY rowid").all();
    expect(usage.results).toEqual([
      { feature: "retrieval_embedding", user_id: a.user.id, book_id: "bk-bill" },
      { feature: "retrieval_embedding", user_id: a.user.id, book_id: null },
    ]);
  });
});
