import { beforeEach, describe, expect, it, vi } from "vitest";
import { mediaQueue } from "../src/lib/queues";
import { requestDoubanLookup } from "../src/douban/jobs";
import { Client, buildEpub, makeEnv, resetDb } from "./helpers";

beforeEach(resetDb);

describe("fast vs media queue split", () => {
  it("prefers MEDIA_QUEUE when bound and falls back to INDEX_QUEUE otherwise", () => {
    const indexQ = { send: vi.fn(), sendBatch: vi.fn() } as unknown as Queue;
    const mediaQ = { send: vi.fn(), sendBatch: vi.fn() } as unknown as Queue;
    expect(mediaQueue({ INDEX_QUEUE: indexQ, MEDIA_QUEUE: mediaQ })).toBe(mediaQ);
    expect(mediaQueue({ INDEX_QUEUE: indexQ })).toBe(indexQ);
    expect(mediaQueue({ INDEX_QUEUE: undefined as unknown as Queue })).toBeUndefined();
  });

  it("routes booklist and slides POST enqueues to MEDIA_QUEUE while keeping index and douban on INDEX_QUEUE", async () => {
    const indexMsgs: unknown[] = [];
    const mediaMsgs: unknown[] = [];
    const indexQ = {
      send: vi.fn(async (m: unknown) => { indexMsgs.push(m); }),
      sendBatch: vi.fn(async (items: Array<{ body: unknown }>) => { indexMsgs.push(...items.map((i) => i.body)); }),
    } as unknown as Queue;
    const mediaQ = {
      send: vi.fn(async (m: unknown) => { mediaMsgs.push(m); }),
      sendBatch: vi.fn(async (items: Array<{ body: unknown }>) => { mediaMsgs.push(...items.map((i) => i.body)); }),
    } as unknown as Queue;

    const te = makeEnv({
      BILLING_MODE: "off",
      BOOKLIST_ENABLED: "true",
      DOUBAN_ENABLED: "true",
      INDEX_QUEUE: indexQ,
      MEDIA_QUEUE: mediaQ,
    });
    const client = new Client(te);
    await client.login("queue-split@example.com");

    const form = new FormData();
    form.set("file", new File([buildEpub({ title: "Queue Test" })], "queue.epub"));
    const uploadRes = await client.fetch("/api/books", { method: "POST", body: form });
    expect(uploadRes.status).toBe(202);
    const { book } = (await uploadRes.json()) as { book: { id: string } };

    // Fast booklist/slides routes go to MEDIA_QUEUE.
    const booklistRes = await client.fetch(`/api/books/${book.id}/booklist`, {
      method: "POST",
      json: { retry: false },
    });
    expect(booklistRes.status).toBe(200);
    expect(mediaMsgs.some((m) => (m as { type?: string }).type === "booklist")).toBe(true);
    expect(indexMsgs.some((m) => (m as { type?: string }).type === "booklist")).toBe(false);

    const slidesRes = await client.fetch(`/api/books/${book.id}/slides`, {
      method: "POST",
      json: { target: "ch1.xhtml", retry: false },
    });
    expect(slidesRes.status).toBe(200);
    expect(mediaMsgs.some((m) => (m as { type?: string }).type === "slides")).toBe(true);
    expect(indexMsgs.some((m) => (m as { type?: string }).type === "slides")).toBe(false);

    // Also check book upload parse message stayed on INDEX_QUEUE.
    expect(indexMsgs.some((m) => (m as { type?: string }).type === "parse")).toBe(true);
    expect(mediaMsgs.some((m) => (m as { type?: string }).type === "parse")).toBe(false);

    // Douban lookup stays on INDEX_QUEUE.
    const waitTasks: Promise<unknown>[] = [];
    const status = await requestDoubanLookup(
      te.env,
      { waitUntil: (p: Promise<unknown>) => { waitTasks.push(p); } },
      book.id,
      { force: true },
    );
    await Promise.all(waitTasks);
    expect(status).toBe("queued");
    expect(indexMsgs.some((m) => (m as { type?: string }).type === "douban")).toBe(true);
    expect(mediaMsgs.some((m) => (m as { type?: string }).type === "douban")).toBe(false);
  });
});
