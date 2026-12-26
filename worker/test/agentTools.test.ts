import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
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
  expect(ver.headers.get("set-cookie")).toBeNull();
  const data = (await ver.json()) as {
    user: { id: string; email: string };
    token: string;
    expiresAt: number;
    tokenType: string;
  };
  expect(data.tokenType).toBe("Bearer");
  expect(data.token).toMatch(/^[A-Za-z0-9_-]{32,}$/);
  expect(data.expiresAt).toBeGreaterThan(Date.now());
  return { client: new Client(te), user: data.user, token: data.token };
}

async function seedBook(
  te: ReturnType<typeof makeEnv>,
  userId: string,
  bookId: string,
  title: string,
  chunks: Array<{ chapter: number; title: string; href: string; text: string }>,
) {
  const t = Date.now();
  await env.DB.prepare(
    `INSERT INTO books (id, user_id, title, author, language, format, size_bytes, file_key, status,
       chapter_count, chunk_count, indexed_chunks, shelf_indexed_chunks, created_at, updated_at)
     VALUES (?1, ?2, ?3, 'Test Author', 'en', 'epub', 1024, ?4, 'ready', ?5, ?6, ?6, ?6, ?7, ?7)`,
  )
    .bind(bookId, userId, title, `users/${userId}/books/${bookId}.epub`, new Set(chunks.map((c) => c.chapter)).size, chunks.length, t)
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
    await te.shelfVectorize.upsert([{ id, namespace: userId, values: vectors.data[i]!, metadata: { bookId } }]);
  }
}

describe("bearer token auth", () => {
  it("authenticates API requests without cookies, allows cross-origin Bearer POST, and revokes on logout", async () => {
    const te = makeEnv();
    const { client, user, token } = await issueBearer(te, "plugin@example.com");
    const auth = { authorization: `Bearer ${token}` };

    const me = await client.fetch("/api/auth/me", { headers: auth });
    expect(me.status).toBe(200);
    expect(((await me.json()) as { user: { id: string } }).user.id).toBe(user.id);

    // Bearer-only requests are not blocked by cookie CSRF origin checks.
    const post = await client.fetch("/api/agent-tools/notes", {
      method: "POST",
      headers: { ...auth, origin: "http://127.0.0.1:3080" },
      json: { allBooks: true },
    });
    expect(post.status).toBe(200);

    // Malformed / invalid bearer tokens are rejected.
    const bad = await client.fetch("/api/auth/me", { headers: { authorization: "Bearer not-valid" } });
    expect(bad.status).toBe(401);

    // Revocation via /api/auth/logout invalidates the token immediately.
    const out = await client.fetch("/api/auth/logout", { method: "POST", headers: auth });
    expect(out.status).toBe(200);
    const after = await client.fetch("/api/auth/me", { headers: auth });
    expect(after.status).toBe(401);
  });

  it("enforces terms acceptance for bearer sessions", async () => {
    const te = makeEnv();
    const { client, user, token } = await issueBearer(te, "terms@example.com");
    await env.DB.prepare("DELETE FROM terms_acceptances WHERE user_id = ?1").bind(user.id).run();
    const res = await client.fetch("/api/agent-tools/books", { headers: { authorization: `Bearer ${token}` } });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("terms_required");
  });
});

describe("agent-tools endpoints", () => {
  it("lists books, outlines, paginated passages, searches single/shelf books, reads notes, and isolates users", async () => {
    const te = makeEnv();
    const a = await issueBearer(te, "alice@example.com");
    const b = await issueBearer(te, "bob@example.com");
    const authA = { authorization: `Bearer ${a.token}` };
    const authB = { authorization: `Bearer ${b.token}` };

    await seedBook(te, a.user.id, "bk-ocean", "Oceanic Voyages", [
      { chapter: 0, title: "Monsoon Winds", href: "ch1.xhtml", text: "Ships crossed the ocean using seasonal monsoon winds." },
      { chapter: 0, title: "Monsoon Winds", href: "ch1.xhtml", text: "Navigators kept careful star charts and compass bearings." },
      { chapter: 0, title: "Monsoon Winds", href: "ch1.xhtml", text: "Tea and porcelain traveled north from coastal ports." },
      { chapter: 0, title: "Monsoon Winds", href: "ch1.xhtml", text: "Evening lanterns marked the entrance to the inner bay." },
      { chapter: 0, title: "Monsoon Winds", href: "ch1.xhtml", text: "Merchants settled duties at the harbor customhouse." },
      { chapter: 1, title: "Harbor Ledgers", href: "ch2.xhtml", text: "Archival ledgers recorded silver weights and timber cargo." },
    ]);
    await env.DB.prepare(
      `INSERT INTO annotations (id, book_id, user_id, kind, color, anchor, text, note_id, created_at, updated_at)
       VALUES ('ann-1', 'bk-ocean', ?1, 'highlight', 'yellow', ?2, 'seasonal monsoon winds', 'note-1', ?3, ?3)`,
    )
      .bind(a.user.id, JSON.stringify({ chapter: 0, start: 29, end: 51, href: "ch1.xhtml", tags: ["trade"] }), Date.now())
      .run();
    await env.DB.prepare(
      `INSERT INTO notes (id, book_id, user_id, text, color, annotation_id, anchor, created_at, updated_at)
       VALUES ('note-1', 'bk-ocean', ?1, 'Compare with Mediterranean summer winds', 'blue', 'ann-1', ?2, ?3, ?3)`,
    )
      .bind(a.user.id, JSON.stringify({ chapter: 0, start: 29, end: 51, href: "ch1.xhtml", tags: ["trade"] }), Date.now())
      .run();

    // List & filter
    const listRes = await a.client.fetch("/api/agent-tools/books?query=ocean", { headers: authA });
    expect(listRes.status).toBe(200);
    const list = (await listRes.json()) as { totalBooks: number; books: Array<{ bookId: string; searchable: boolean }> };
    expect(list.totalBooks).toBe(1);
    expect(list.books[0]).toMatchObject({ bookId: "bk-ocean", searchable: true });

    // Outline
    const outlineRes = await a.client.fetch("/api/agent-tools/books/bk-ocean/outline", { headers: authA });
    expect(outlineRes.status).toBe(200);
    const outline = (await outlineRes.json()) as { chapters: Array<{ chapter: number; title: string }> };
    expect(outline.chapters).toHaveLength(2);
    expect(outline.chapters[1]!.title).toBe("Harbor Ledgers");

    // Passage pagination (returns 4 chunks + nextStart)
    const p1Res = await a.client.fetch("/api/agent-tools/books/bk-ocean/passage?chapterHref=ch1.xhtml&start=0", { headers: authA });
    expect(p1Res.status).toBe(200);
    const p1 = (await p1Res.json()) as { passages: unknown[]; nextStart: number | null };
    expect(p1.passages).toHaveLength(4);
    expect(p1.nextStart).not.toBeNull();
    const p2Res = await a.client.fetch(`/api/agent-tools/books/bk-ocean/passage?chapter=0&start=${p1.nextStart}`, { headers: authA });
    const p2 = (await p2Res.json()) as { passages: Array<{ text: string }>; nextStart: number | null };
    expect(p2.passages).toHaveLength(1);
    expect(p2.passages[0]!.text).toContain("customhouse");
    expect(p2.nextStart).toBeNull();

    // Single-book & shelf semantic search
    const searchRes = await a.client.fetch("/api/agent-tools/books/bk-ocean/search", {
      method: "POST",
      headers: authA,
      json: { query: "monsoon winds", topK: 2 },
    });
    expect(searchRes.status).toBe(200);
    const search = (await searchRes.json()) as { passages: Array<{ bookId: string; text: string }> };
    expect(search.passages.length).toBeGreaterThan(0);
    expect(search.passages[0]!.text).toContain("monsoon winds");

    const shelfRes = await a.client.fetch("/api/agent-tools/shelf/search", {
      method: "POST",
      headers: authA,
      json: { query: "silver timber cargo", topK: 2 },
    });
    expect(shelfRes.status).toBe(200);
    const shelf = (await shelfRes.json()) as { passages: Array<{ bookId: string; text: string }>; searchedBooks: number };
    expect(shelf.searchedBooks).toBe(1);
    expect(shelf.passages[0]!.bookId).toBe("bk-ocean");

    // Reading notes
    const notesRes = await a.client.fetch("/api/agent-tools/notes", {
      method: "POST",
      headers: authA,
      json: { bookId: "bk-ocean", tag: "trade" },
    });
    expect(notesRes.status).toBe(200);
    const notes = (await notesRes.json()) as { notes: Array<{ note: string }> };
    expect(notes.notes).toHaveLength(1);
    expect(notes.notes[0]!.note).toContain("Mediterranean");

    // Strict user isolation
    expect((await b.client.fetch("/api/agent-tools/books/bk-ocean/outline", { headers: authB })).status).toBe(404);
    expect((await b.client.fetch("/api/agent-tools/books/bk-ocean/passage?chapter=0", { headers: authB })).status).toBe(404);
    expect((await b.client.fetch("/api/agent-tools/books/bk-ocean/search", { method: "POST", headers: authB, json: { query: "winds" } })).status).toBe(404);
    expect((await b.client.fetch("/api/agent-tools/notes", { method: "POST", headers: authB, json: { bookId: "bk-ocean" } })).status).toBe(404);
    const bList = (await (await b.client.fetch("/api/agent-tools/books", { headers: authB })).json()) as { totalBooks: number };
    expect(bList.totalBooks).toBe(0);
  });

  it("enforces credit admission and logs ai_usage for search endpoints", async () => {
    const te = makeEnv({ BILLING_MODE: "enforce" });
    const a = await issueBearer(te, "billing@example.com");
    const authA = { authorization: `Bearer ${a.token}` };
    await seedBook(te, a.user.id, "bk-bill", "Billing Test", [
      { chapter: 0, title: "One", href: "ch1.xhtml", text: "Economics of credits and metering." },
    ]);

    const denied = await a.client.fetch("/api/agent-tools/books/bk-bill/search", {
      method: "POST",
      headers: authA,
      json: { query: "credits" },
    });
    expect(denied.status).toBe(402);

    const deniedShelf = await a.client.fetch("/api/agent-tools/shelf/search", {
      method: "POST",
      headers: authA,
      json: { query: "credits" },
    });
    expect(deniedShelf.status).toBe(402);

    // Grant credits and verify search succeeds and records ai_usage.
    const t = Date.now();
    await env.DB.prepare(
      `INSERT INTO credit_grants (id, user_id, kind, source_ref, initial_micro, remaining_micro, starts_at, created_at)
       VALUES ('g-1', ?1, 'topup', 'test:topup:1', 100000, 100000, ?2, ?2)`,
    )
      .bind(a.user.id, t)
      .run();

    const ok = await a.client.fetch("/api/agent-tools/books/bk-bill/search", {
      method: "POST",
      headers: authA,
      json: { query: "credits" },
    });
    expect(ok.status).toBe(200);
    const usage = await env.DB.prepare("SELECT feature, user_id, book_id FROM ai_usage").all();
    expect(usage.results).toEqual([{ feature: "retrieval_embedding", user_id: a.user.id, book_id: "bk-bill" }]);
  });
});
