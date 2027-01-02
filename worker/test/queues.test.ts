import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { handleBookListMessage } from "../src/booklist/jobs";
import { requestDoubanLookup } from "../src/douban/jobs";
import { mediaQueue } from "../src/lib/queues";
import { enqueueMessages, type PdfOcrMessage } from "../src/ocr/jobs";
import type { IndexMessage } from "../src/pipeline";
import { handleSlidesMessage, key as slidesKey } from "../src/slides/jobs";
import { Client, buildEpub, makeEnv, resetDb } from "./helpers";

beforeEach(resetDb);

function makeSpyQueues() {
  const indexMsgs: unknown[] = [];
  const mediaMsgs: unknown[] = [];
  const indexBatches: number[] = [];
  const mediaBatches: number[] = [];
  const indexQ = {
    send: vi.fn(async (m: unknown) => { indexMsgs.push(m); }),
    sendBatch: vi.fn(async (items: Array<{ body: unknown }>) => {
      indexBatches.push(items.length);
      indexMsgs.push(...items.map((i) => i.body));
    }),
  } as unknown as Queue;
  const mediaQ = {
    send: vi.fn(async (m: unknown) => { mediaMsgs.push(m); }),
    sendBatch: vi.fn(async (items: Array<{ body: unknown }>) => {
      mediaBatches.push(items.length);
      mediaMsgs.push(...items.map((i) => i.body));
    }),
  } as unknown as Queue;
  return { indexQ, mediaQ, indexMsgs, mediaMsgs, indexBatches, mediaBatches };
}

describe("fast vs media queue split", () => {
  it("prefers MEDIA_QUEUE when bound and falls back to INDEX_QUEUE or undefined", () => {
    const { indexQ, mediaQ } = makeSpyQueues();
    expect(mediaQueue({ INDEX_QUEUE: indexQ, MEDIA_QUEUE: mediaQ })).toBe(mediaQ);
    expect(mediaQueue({ INDEX_QUEUE: indexQ })).toBe(indexQ);
    expect(mediaQueue({})).toBeUndefined();
  });

  it("routes booklist, slides, podcast, and cross-module slides->podcast to MEDIA_QUEUE while keeping parse and douban on INDEX_QUEUE", async () => {
    const { indexQ, mediaQ, indexMsgs, mediaMsgs } = makeSpyQueues();
    const te = makeEnv({
      BILLING_MODE: "off",
      BOOKLIST_ENABLED: "true",
      DOUBAN_ENABLED: "true",
      PODCAST_ENABLED: "true",
      FAL_KEY: "fal-test-key",
      INDEX_QUEUE: indexQ,
      MEDIA_QUEUE: mediaQ,
    });
    const client = new Client(te);
    const { user } = await client.login("queue-split@example.com");

    const form = new FormData();
    form.set("file", new File([buildEpub({ title: "Queue Test" })], "queue.epub"));
    const uploadRes = await client.fetch("/api/books", { method: "POST", body: form });
    expect(uploadRes.status).toBe(202);
    const { book } = (await uploadRes.json()) as { book: { id: string } };
    expect(indexMsgs.some((m) => (m as { type?: string }).type === "parse")).toBe(true);
    expect(mediaMsgs.some((m) => (m as { type?: string }).type === "parse")).toBe(false);

    // Booklist initial POST + advance() re-enqueue stay on MEDIA_QUEUE.
    const booklistRes = await client.fetch(`/api/books/${book.id}/booklist`, {
      method: "POST",
      json: { retry: false },
    });
    expect(booklistRes.status).toBe(200);
    const initialBooklist = mediaMsgs.find((m) => (m as { type?: string }).type === "booklist") as {
      type: "booklist"; bookId: string; operationId: string; attemptId: string; part: number;
    };
    expect(initialBooklist).toBeTruthy();
    expect(indexMsgs.some((m) => (m as { type?: string }).type === "booklist")).toBe(false);

    mediaMsgs.length = 0;
    await handleBookListMessage(te.env, initialBooklist);
    expect(mediaMsgs.some((m) => (m as { type?: string; part?: number }).type === "booklist" && (m as { part?: number }).part === 0)).toBe(true);
    expect(indexMsgs.some((m) => (m as { type?: string }).type === "booklist")).toBe(false);

    // Slides initial POST + advance() + cross-module slides -> podcast delegation stay on MEDIA_QUEUE.
    const target = "OEBPS/text/ch1.xhtml";
    const slidesRes = await client.fetch(`/api/books/${book.id}/slides`, {
      method: "POST",
      json: { target, retry: false },
    });
    expect(slidesRes.status).toBe(200);
    const initialSlides = mediaMsgs.find((m) => (m as { type?: string }).type === "slides") as {
      type: "slides"; bookId: string; userId: string; target: string; operationId: string; attemptId: string; part: number;
    };
    expect(initialSlides).toBeTruthy();
    expect(indexMsgs.some((m) => (m as { type?: string }).type === "slides")).toBe(false);

    mediaMsgs.length = 0;
    await handleSlidesMessage(te.env, initialSlides);
    const nextSlides = mediaMsgs.find((m) => (m as { type?: string; part?: number }).type === "slides" && (m as { part?: number }).part === 0) as typeof initialSlides | undefined;
    expect(nextSlides).toBeTruthy();
    expect(indexMsgs.some((m) => (m as { type?: string }).type === "slides")).toBe(false);

    // Trigger cross-module delegation from slides -> chapter_podcasts.
    mediaMsgs.length = 0;
    await handleSlidesMessage(te.env, nextSlides!);
    expect(mediaMsgs.some((m) => (m as { type?: string }).type === "podcast")).toBe(true);
    expect(indexMsgs.some((m) => (m as { type?: string }).type === "podcast")).toBe(false);

    // Explicit podcast POST route (retry after failing the delegated job) also uses MEDIA_QUEUE.
    await env.DB.prepare("UPDATE chapter_podcasts SET status = 'failed', error_code = 'test' WHERE book_id = ? AND user_id = ? AND target = ?")
      .bind(book.id, user.id, target)
      .run();
    const sJob = await env.DB.prepare("SELECT * FROM chapter_slides WHERE book_id = ? AND user_id = ? AND target = ?")
      .bind(book.id, user.id, target)
      .first<any>();
    await env.BOOKS.put(slidesKey(sJob, "source"), JSON.stringify({ title: "Ch 1", parts: ["Sample chapter."] }));
    mediaMsgs.length = 0;
    const podcastRes = await client.fetch(`/api/books/${book.id}/podcast`, {
      method: "POST",
      json: { target, retry: true },
    });
    expect(podcastRes.status).toBe(200);
    expect(mediaMsgs.some((m) => (m as { type?: string }).type === "podcast")).toBe(true);
    expect(indexMsgs.some((m) => (m as { type?: string }).type === "podcast")).toBe(false);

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

  it("splits mixed OCR + embed batches, chunks >100 items, and runs embed inline when INDEX_QUEUE is unbound", async () => {
    const { indexQ, mediaQ, indexMsgs, mediaMsgs, indexBatches, mediaBatches } = makeSpyQueues();
    const te = makeEnv({ INDEX_QUEUE: indexQ, MEDIA_QUEUE: mediaQ });

    const ocrItems: PdfOcrMessage[] = Array.from({ length: 105 }, (_, batch) => ({
      type: "pdf_ocr",
      bookId: "b1",
      operationId: "op1",
      attemptId: "att1",
      batch,
    }));
    const embedItems: IndexMessage[] = Array.from({ length: 105 }, (_, i) => ({
      type: "embed",
      bookId: "b1",
      from: i * 32,
      to: (i + 1) * 32,
    }));

    await enqueueMessages(te.env, []);
    expect(mediaMsgs).toHaveLength(0);
    expect(indexMsgs).toHaveLength(0);

    await enqueueMessages(te.env, [...ocrItems, ...embedItems]);
    expect(mediaBatches).toEqual([100, 5]);
    expect(indexBatches).toEqual([100, 5]);
    expect(mediaMsgs.every((m) => (m as { type: string }).type === "pdf_ocr")).toBe(true);
    expect(indexMsgs.every((m) => (m as { type: string }).type === "embed")).toBe(true);

    // Inline fallback when INDEX_QUEUE is unbound (should not silently drop IndexMessage).
    const noQueueEnv = makeEnv({ INDEX_QUEUE: undefined, MEDIA_QUEUE: undefined });
    await expect(
      enqueueMessages(noQueueEnv.env, [{ type: "embed", bookId: "missing-book", from: 0, to: 1 }]),
    ).resolves.toBeUndefined();
  });

  it("dispatches all message types cleanly on both fast and media queue names", async () => {
    const te = makeEnv();
    for (const queueName of ["fast-queue", "media-queue"]) {
      const acks: string[] = [];
      const makeMsg = (id: string, body: unknown) => ({
        id,
        body,
        attempts: 1,
        timestamp: new Date(),
        ack: () => { acks.push(id); },
        retry: vi.fn(),
      });
      const batch = {
        queue: queueName,
        messages: [
          makeMsg("m-podcast", { type: "podcast", bookId: "missing", userId: "u", target: "ch1", operationId: "op", attemptId: "a", part: 0 }),
          makeMsg("m-douban", { type: "douban", bookId: "missing" }),
          makeMsg("m-ocr", { type: "pdf_ocr", bookId: "missing", operationId: "op", attemptId: "a", batch: 0 }),
          makeMsg("m-slides", { type: "slides", bookId: "missing", userId: "u", target: "ch1", operationId: "op", attemptId: "a", part: 0 }),
          makeMsg("m-booklist", { type: "booklist", bookId: "missing", operationId: "op", attemptId: "a", part: 0 }),
          makeMsg("m-embed", { type: "embed", bookId: "missing", from: 0, to: 1 }),
        ],
        ackAll: vi.fn(),
        retryAll: vi.fn(),
      } as unknown as MessageBatch<any>;

      await worker.queue(batch, te.env);
      expect(acks.sort()).toEqual(["m-booklist", "m-douban", "m-embed", "m-ocr", "m-podcast", "m-slides"]);
    }
  });
});
