import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_JOURNAL_CONTENT_BYTES, journalThreadId } from "../../shared/journal";
import { Client, makeEnv, mockFetch, parseSse, resetDb, setupReaderAgent, sseStream } from "./helpers";
import { journalR2Key } from "../src/routes/journals";

beforeEach(resetDb);
let restore: (() => void) | undefined;
afterEach(() => {
  restore?.();
  restore = undefined;
  vi.restoreAllMocks();
});

describe("Reading Journals API and Agent mode", () => {
  it("enforces authentication and ownership isolation across CRUD", async () => {
    const { te, client, bookId } = await setupReaderAgent();
    const anon = new Client(makeEnv());
    expect((await anon.fetch(`/api/books/${bookId}/journals`)).status).toBe(401);

    const created = await client.fetch(`/api/books/${bookId}/journals`, {
      method: "POST",
      json: { title: "第一章笔记", contentMd: "核心观点。", tags: [" #历史 ", "HISTORY", "history"] },
    });
    expect(created.status).toBe(201);
    const { journal } = await created.json<{ journal: { id: string; tags: string[]; agentThreadId: string; wordCount: number } }>();
    expect(journal.tags).toEqual(["历史", "HISTORY"]);
    expect(journal.agentThreadId).toBe(journalThreadId(journal.id));
    expect(journal.wordCount).toBe(4);

    const other = new Client(te);
    await other.login("other-journal@example.com");
    expect((await other.fetch(`/api/books/${bookId}/journals`)).status).toBe(404);
    expect((await other.fetch(`/api/books/${bookId}/journals/${journal.id}`, { method: "PATCH", json: { title: "hack" } })).status).toBe(404);
    expect((await other.fetch(`/api/books/${bookId}/journals/${journal.id}`, { method: "DELETE" })).status).toBe(404);
  });

  it("supports R2 spill/shrink, optimistic concurrency 409, and thread cleanup on delete", async () => {
    const { client, scope, bookId } = await setupReaderAgent();
    const created = await client.fetch(`/api/books/${bookId}/journals`, {
      method: "POST",
      json: { title: "长篇读后感", contentMd: "短内容" },
    });
    const { journal } = await created.json<{ journal: { id: string; updatedAt: number; agentThreadId: string } }>();

    // Oversized body spills to R2
    const longMd = "丝".repeat(Math.ceil((MAX_JOURNAL_CONTENT_BYTES + 4096) / 3));
    const spilled = await client.fetch(`/api/books/${bookId}/journals/${journal.id}`, {
      method: "PATCH",
      json: { contentMd: longMd, expectedUpdatedAt: journal.updatedAt },
    });
    expect(spilled.status).toBe(200);
    const spilledBody = await spilled.json<{ journal: { contentMd: string; updatedAt: number } }>();
    expect(spilledBody.journal.contentMd.length).toBe(longMd.length);
    expect(spilledBody.journal.updatedAt).toBeGreaterThan(journal.updatedAt);

    const r2Key = journalR2Key(scope.userId, bookId, journal.id);
    expect(await env.BOOKS.get(r2Key)).not.toBeNull();

    // Stale expectedUpdatedAt returns 409 with latest server copy
    const conflict = await client.fetch(`/api/books/${bookId}/journals/${journal.id}`, {
      method: "PATCH",
      json: { contentMd: "过期覆盖", expectedUpdatedAt: journal.updatedAt },
    });
    expect(conflict.status).toBe(409);

    // Shrinking back below threshold clears R2 object
    const shrunk = await client.fetch(`/api/books/${bookId}/journals/${journal.id}`, {
      method: "PATCH",
      json: { contentMd: "已精简", expectedUpdatedAt: spilledBody.journal.updatedAt },
    });
    expect(shrunk.status).toBe(200);
    expect(await env.BOOKS.get(r2Key)).toBeNull();

    // Deleting removes associated chat_messages for that journal thread
    await env.DB.prepare(
      `INSERT INTO chat_messages (id, book_id, user_id, thread_id, role, content, created_at)
       VALUES ('m-j1', ?1, ?2, ?3, 'user', '核查这句话', 1)`,
    ).bind(bookId, scope.userId, journal.agentThreadId).run();

    expect((await client.fetch(`/api/books/${bookId}/journals/${journal.id}`, { method: "DELETE" })).status).toBe(200);
    const remaining = await env.DB.prepare("SELECT id FROM chat_messages WHERE thread_id = ?1").bind(journal.agentThreadId).all();
    expect(remaining.results).toHaveLength(0);
    const list = await (await client.fetch(`/api/books/${bookId}/journals`)).json<{ journals: unknown[] }>();
    expect(list.journals).toHaveLength(0);
  });

  it("routes mode=journal through ReaderAgent with isolated threadId and draft deduplication", async () => {
    const { client, bookId } = await setupReaderAgent();
    const seenBodies: Array<Record<string, unknown>> = [];
    restore = mockFetch({
      "https://llm.test/chat/completions": async (req) => {
        seenBodies.push((await req.json()) as Record<string, unknown>);
        return sseStream(["核验完毕：表述基本符合原文。"]);
      },
    }).restore;

    const jId = "journal_test_1";
    const tId = journalThreadId(jId);
    const draft = "我认为第一章主要探讨了丝绸之路上的商队组织与驿站制度。";

    const r1 = await client.fetch("/api/ask", {
      method: "POST",
      json: {
        bookId,
        threadId: tId,
        operationId: "op-j-1",
        mode: "journal",
        question: "帮我核查这段草稿",
        journalContext: { journalId: jId, title: "第一章笔记", contentMd: draft, draftHash: "h1" },
      },
    });
    expect(r1.status).toBe(200);
    expect(parseSse(await r1.text()).some((e) => e.event === "done")).toBe(true);

    // Second turn with identical draftHash + contentMd deduplicates the full draft
    const r2 = await client.fetch("/api/ask", {
      method: "POST",
      json: {
        bookId,
        threadId: tId,
        operationId: "op-j-2",
        mode: "journal",
        question: "再看下有没有逻辑漏洞",
        journalContext: { journalId: jId, title: "第一章笔记", excerpt: "驿站制度", contentMd: draft, draftHash: "h1" },
      },
    });
    expect(r2.status).toBe(200);
    expect(parseSse(await r2.text()).some((e) => e.event === "done")).toBe(true);

    expect(seenBodies.length).toBeGreaterThanOrEqual(2);
    const firstDump = JSON.stringify(seenBodies[0]!.messages);
    const secondDump = JSON.stringify(seenBodies[1]!.messages);
    expect(firstDump).toContain("Reading Note Review Mode");
    expect(firstDump).toContain(draft);
    expect(secondDump).toContain("sameDraftAsPreviousTurn");

    // Default AskPanel thread stays untouched
    const defaultHistory = await (await client.fetch(`/api/books/${bookId}/chat?threadId=default`)).json<{ messages: unknown[] }>();
    expect(defaultHistory.messages).toHaveLength(0);

    const journalHistory = await (await client.fetch(`/api/books/${bookId}/chat?threadId=${encodeURIComponent(tId)}`)).json<{ messages: unknown[] }>();
    expect(journalHistory.messages.length).toBe(4);
  });
});
