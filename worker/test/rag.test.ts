import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MICRO_PER_CREDIT, peakUsdToMicro } from "../../shared/billing";
import { grantCredits, getCreditBalance } from "../src/lib/billing";
import { billablePeakUsd, priceAi, SOURCES, type UsageRow } from "../src/lib/costPricing";
import { DEFAULT_RERANKER_MODEL, rerankChunks, retrieveChunks, retrieveShelfChunks } from "../src/rag";
import { extractLexicalTerms, fuseReciprocalRank, normalizeQuery, scoreLexicalCandidate, selectSqlProbeTerms } from "../src/ragHybrid";
import { Client, fakeAI, makeEnv, resetDb, termsConsent } from "./helpers";

beforeEach(resetDb);
afterEach(() => vi.restoreAllMocks());

async function seedBookChunks(
  te: ReturnType<typeof makeEnv>,
  userId: string,
  bookId: string,
  title: string,
  chunks: Array<{ chapter: number; title: string; href: string; text: string; embed?: boolean }>,
  status: "ready" | "deleting" = "ready",
) {
  const t = Date.now();
  const embeddedCount = chunks.filter((c) => c.embed !== false).length;
  await env.DB.prepare(
    `INSERT INTO books (id, user_id, title, author, language, format, size_bytes, file_key, status,
       chapter_count, chunk_count, indexed_chunks, shelf_indexed_chunks, created_at, updated_at)
     VALUES (?1, ?2, ?3, 'Author', 'zh', 'epub', 2048, ?4, ?5, ?6, ?7, ?8, ?8, ?9, ?9)`,
  )
    .bind(
      bookId,
      userId,
      title,
      `users/${userId}/books/${bookId}.epub`,
      status,
      new Set(chunks.map((c) => c.chapter)).size,
      chunks.length,
      embeddedCount,
      t,
    )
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
    const shouldEmbed = ch.embed !== false;
    await env.DB.prepare(
      `INSERT INTO chunks (id, book_id, ordinal, chapter_index, chapter_title, chapter_href, char_start, char_end, text, embedded, shelf_embedded)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)`,
    )
      .bind(id, bookId, i, ch.chapter, ch.title, ch.href, start, end, ch.text, shouldEmbed ? 1 : 0)
      .run();
    if (shouldEmbed) {
      await te.vectorize.upsert([{ id, namespace: bookId, values: vectors.data![i]! }]);
      await te.shelfVectorize.upsert([{ id, namespace: userId, values: vectors.data![i]!, metadata: { bookId } }]);
    }
  }
}

describe("ragHybrid pure helpers", () => {
  it("extracts 2-char CJK names, compound clauses, quoted phrases, and Latin tokens cleanly", () => {
    const shortName = extractLexicalTerms("鲁迅");
    expect(shortName.map((t) => t.term)).toContain("鲁迅");

    const compound = extractLexicalTerms("林遥早年");
    expect(compound.map((t) => t.term)).toEqual(expect.arrayContaining(["林遥早年", "林遥", "早年"]));

    const sixCharClause = extractLexicalTerms("鲁迅仙台学医");
    expect(sixCharClause.map((t) => t.term)).toEqual(expect.arrayContaining(["鲁迅", "仙台", "学医"]));
    expect(selectSqlProbeTerms(sixCharClause).length).toBeLessThanOrEqual(8);

    const natural = extractLexicalTerms("作者如何评价凯恩斯主义的局限性？");
    const terms = natural.map((t) => t.term);
    expect(terms.some((t) => t.includes("凯恩斯"))).toBe(true);
    expect(terms).toContain("局限性");

    const quoted = extractLexicalTerms('《百年孤独》与 "Bretton Woods" 的关系');
    expect(quoted.slice(0, 2)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ term: "百年孤独", exactPhrase: true }),
        expect.objectContaining({ term: "bretton woods", exactPhrase: true }),
      ]),
    );

    expect(extractLexicalTerms("a")).toEqual([]);
    expect(extractLexicalTerms("   ")).toEqual([]);
  });

  it("rewards distinct-term coverage, title hits, and verbatim query matches in lexical scoring", () => {
    const q = normalizeQuery("林遥 早年");
    const terms = extractLexicalTerms("林遥 早年");
    const repeatedOne = scoreLexicalCandidate(
      { id: "1", chapter_title: "第一章", text: "早年早年早年早年早年早年的一些往事。" },
      q,
      terms,
    );
    const bothTerms = scoreLexicalCandidate(
      { id: "2", chapter_title: "林遥传略", text: "林遥在早年曾旅居江南，留下许多手稿。" },
      q,
      terms,
    );
    expect(bothTerms).toBeGreaterThan(repeatedOne);
  });

  it("fuses vector and lexical rankings via RRF so shared hits rise to the top while single-source hits survive", () => {
    const fused = fuseReciprocalRank(["v1", "shared", "v2"], ["lex1", "shared", "lex2"]);
    expect(fused[0]!.id).toBe("shared");
    expect(fused.map((f) => f.id)).toEqual(expect.arrayContaining(["v1", "lex1", "v2", "lex2"]));
  });
});

describe("single-book hybrid search + BGE reranker", () => {
  it("recalls exact 2-char CJK proper nouns via single-book lexical search even when vector search misses them", async () => {
    const te = makeEnv();
    const client = new Client(te);
    const { user } = await client.login("hybrid@example.com");

    await seedBookChunks(te, user.id, "bk-cjk", "近代人物志", [
      { chapter: 0, title: "序章", href: "c0.xhtml", text: "这是一段关于江南风景与运河航运的常规叙述。" },
      { chapter: 1, title: "江南旧事", href: "c1.xhtml", text: "林遥于宣统二年赴上海求学，后主笔《时务报》专栏。", embed: false },
      { chapter: 2, title: "尾声", href: "c2.xhtml", text: "另一段完全不相关的航海日志与季风气候观察。" },
      { chapter: 3, title: "东渡记", href: "c3.xhtml", text: "鲁迅早年曾赴日本仙台医学专门学校学医，后弃医从文。", embed: false },
    ]);

    // Chunk 1 has no vector in Vectorize (simulating vector miss); lexical search + RRF + reranker must find and rank it #1.
    const hits = await retrieveChunks(
      te.env,
      "bk-cjk",
      "林遥",
      { operationId: "op-cjk", userId: user.id, bookId: "bk-cjk" },
      3,
      user.id,
    );
    expect(hits.length).toBeGreaterThanOrEqual(1);
    expect(hits[0]!.id).toBe("bk-cjk:1");
    expect(hits[0]!.text).toContain("林遥");

    // 6-char unspaced CJK query recalls chunk 3 via stride-2 bigrams ("鲁迅", "仙台", "学医") despite intervening text.
    const clauseHits = await retrieveChunks(
      te.env,
      "bk-cjk",
      "鲁迅仙台学医",
      { operationId: "op-cjk-6", userId: user.id, bookId: "bk-cjk" },
      3,
      user.id,
    );
    expect(clauseHits[0]!.id).toBe("bk-cjk:3");
  });

  it("handles SQL wildcard/quote characters safely and enforces strict user & deleting isolation", async () => {
    const te = makeEnv();
    const aliceClient = new Client(te);
    const bobClient = new Client(te);
    const { user: alice } = await aliceClient.login("alice@example.com");
    const { user: bob } = await bobClient.login("bob@example.com");

    await seedBookChunks(te, alice.id, "bk-wild", "Symbols", [
      { chapter: 0, title: "Intro", href: "c0.xhtml", text: "Plain text without special markers." },
      { chapter: 1, title: "Math", href: "c1.xhtml", text: "Growth hit 100%_target in Q4 '26." },
    ]);
    await seedBookChunks(
      te,
      alice.id,
      "bk-del",
      "Deleting Book",
      [{ chapter: 0, title: "Gone", href: "c0.xhtml", text: "Secret 100%_target inside deleting book." }],
      "deleting",
    );

    // Wildcard chars must only match literal substring, never act as LIKE wildcards.
    const literal = await retrieveChunks(
      te.env,
      "bk-wild",
      "100%_target",
      { operationId: "op-wild", userId: alice.id, bookId: "bk-wild" },
      2,
      alice.id,
    );
    expect(literal[0]!.id).toBe("bk-wild:1");

    // Cross-tenant access must return empty even for exact lexical matches.
    const stolen = await retrieveChunks(
      te.env,
      "bk-wild",
      "100%_target",
      { operationId: "op-stolen", userId: bob.id, bookId: "bk-wild" },
      2,
      bob.id,
    );
    expect(stolen).toEqual([]);

    // Deleting books must never surface.
    const deleted = await retrieveChunks(
      te.env,
      "bk-del",
      "100%_target",
      { operationId: "op-del", userId: alice.id, bookId: "bk-del" },
      2,
      alice.id,
    );
    expect(deleted).toEqual([]);

    // Empty userId ("") or omitted explicit userId with cross-tenant context.userId must fail closed (never drop b.user_id filter).
    const emptyUser = await retrieveChunks(
      te.env,
      "bk-wild",
      "100%_target",
      { operationId: "op-empty-user", userId: bob.id, bookId: "bk-wild" },
      2,
      "",
    );
    expect(emptyUser).toEqual([]);
    const omittedUser = await retrieveChunks(
      te.env,
      "bk-wild",
      "100%_target",
      { operationId: "op-omitted-user", userId: bob.id, bookId: "bk-wild" },
      2,
    );
    expect(omittedUser).toEqual([]);

    // Shelf search must also drop stale SHELF_VECTORIZE vectors whose D1 book row is deleting.
    const shelfClean = await retrieveShelfChunks(
      te.env,
      alice.id,
      "100%_target",
      { operationId: "op-shelf-del", userId: alice.id, bookId: "bk-wild" },
      { topK: 4 },
    );
    expect(shelfClean.chunks.every((c) => c.bookId === "bk-wild")).toBe(true);
  });

  it("reorders candidates using @cf/baai/bge-reranker-base for both single-book and shelf search", async () => {
    const te = makeEnv();
    const client = new Client(te);
    const { user } = await client.login("rerank@example.com");

    await seedBookChunks(te, user.id, "bk-a", "Book A", [
      { chapter: 0, title: "First", href: "c0.xhtml", text: "Monsoon maritime routes and silver trade across Asia." },
      { chapter: 1, title: "Second", href: "c1.xhtml", text: "Monsoon maritime routes and tea porcelain ledgers in Canton." },
    ]);
    await seedBookChunks(te, user.id, "bk-b", "Book B", [
      { chapter: 0, title: "Third", href: "c0.xhtml", text: "Monsoon maritime routes and copper mines in Nagasaki." },
    ]);

    const seenModels: string[] = [];
    te.env.AI = {
      async run(model: string, input: any) {
        seenModels.push(model);
        if (model === DEFAULT_RERANKER_MODEL) {
          // Intentionally promote the chunk mentioning "Nagasaki" or "Canton" to #1 regardless of vector order.
          const ranked = (input.contexts as Array<{ text: string }>)
            .map((c, id) => ({
              id,
              score: c.text.includes("Nagasaki") ? 0.99 : c.text.includes("Canton") ? 0.95 : 0.1,
            }))
            .sort((a, b) => b.score - a.score);
          return { response: ranked.slice(0, input.top_k), usage: { input_tokens: 1200 } };
        }
        return fakeAI.run(model, input);
      },
    } as unknown as Env["AI"];

    const bookHits = await retrieveChunks(
      te.env,
      "bk-a",
      "monsoon maritime routes",
      { operationId: "op-rr-book", userId: user.id, bookId: "bk-a" },
      2,
      user.id,
    );
    expect(bookHits[0]!.id).toBe("bk-a:1");
    expect(bookHits[0]!.score).toBe(0.95);
    expect(seenModels).toContain(DEFAULT_RERANKER_MODEL);

    const shelfHits = await retrieveShelfChunks(
      te.env,
      user.id,
      "monsoon maritime routes",
      { operationId: "op-rr-shelf", userId: user.id, bookId: "bk-a" },
      { topK: 2 },
    );
    expect(shelfHits.chunks[0]!.bookId).toBe("bk-b");
    expect(shelfHits.chunks[0]!.score).toBe(0.99);
  });

  it("skips reranker for <=1 candidate or when RERANKER_MODEL=off, and degrades cleanly on upstream error or invalid output", async () => {
    const te = makeEnv({ BILLING_MODE: "enforce" });
    const client = new Client(te);
    const { user } = await client.login("degrade@example.com");
    await grantCredits(env.DB, {
      userId: user.id,
      kind: "topup",
      sourceRef: "test:degrade",
      credits: 100,
      expiresAt: null,
    });

    await seedBookChunks(te, user.id, "bk-one", "One Chunk", [
      { chapter: 0, title: "Only", href: "c0.xhtml", text: "Single passage about astronomy." },
    ]);
    await seedBookChunks(te, user.id, "bk-two", "Two Chunks", [
      { chapter: 0, title: "A", href: "c0.xhtml", text: "Astronomy telescopes on mountain peaks." },
      { chapter: 1, title: "B", href: "c1.xhtml", text: "Astronomy star catalogs and lenses." },
    ]);

    const spy = vi.spyOn(te.env.AI, "run");
    await retrieveChunks(te.env, "bk-one", "astronomy", { operationId: "op-one", userId: user.id, bookId: "bk-one" }, 3, user.id);
    expect(spy.mock.calls.filter(([m]) => m === DEFAULT_RERANKER_MODEL)).toHaveLength(0);

    // Kill switch disables reranker completely.
    const envOff = { ...te.env, RERANKER_MODEL: "off" } as unknown as Env;
    spy.mockClear();
    await retrieveChunks(envOff, "bk-two", "astronomy", { operationId: "op-off", userId: user.id, bookId: "bk-two" }, 2, user.id);
    expect(spy.mock.calls.filter(([m]) => m === DEFAULT_RERANKER_MODEL)).toHaveLength(0);

    // Upstream reranker failure falls back to pre-rerank results and charges 0 Credits for the failed rerank.
    const beforeBal = (await getCreditBalance(env.DB, user.id)).totalMicro;
    const baseCandidates = [
      { id: "bk-two:0", bookId: "bk-two", bookTitle: "Two Chunks", ordinal: 0, chapterIndex: 0, chapterTitle: "A", chapterHref: "c0.xhtml", charStart: 0, charEnd: 30, text: "Astronomy telescopes", score: 0.8 },
      { id: "bk-two:1", bookId: "bk-two", bookTitle: "Two Chunks", ordinal: 1, chapterIndex: 1, chapterTitle: "B", chapterHref: "c1.xhtml", charStart: 0, charEnd: 30, text: "Astronomy star catalogs", score: 0.6 },
    ];
    const failEnv = {
      ...te.env,
      AI: { run: vi.fn().mockRejectedValueOnce(new Error("workers ai 502")).mockResolvedValueOnce({ response: [] }) },
    } as unknown as Env;

    const fb1 = await rerankChunks(failEnv, "astronomy", baseCandidates, 2, { operationId: "op-fail-1", userId: user.id, bookId: "bk-two" });
    expect(fb1.map((c) => c.id)).toEqual(["bk-two:0", "bk-two:1"]);
    const fb2 = await rerankChunks(failEnv, "astronomy", baseCandidates, 2, { operationId: "op-fail-2", userId: user.id, bookId: "bk-two" });
    expect(fb2.map((c) => c.id)).toEqual(["bk-two:0", "bk-two:1"]);

    const failedRows = await env.DB.prepare(
      "SELECT operation_id, status, error_code FROM ai_usage WHERE feature = 'retrieval_rerank' ORDER BY operation_id",
    ).all<{ operation_id: string; status: string; error_code: string }>();
    expect(failedRows.results).toEqual([
      { operation_id: "op-fail-1", status: "failed", error_code: "rerank_upstream" },
      { operation_id: "op-fail-2", status: "failed", error_code: "rerank_invalid_result" },
    ]);
    // Neither unconfirmed failure charged user Credits.
    expect((await getCreditBalance(env.DB, user.id)).totalMicro).toBe(beforeBal);
    const failedLedger = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM credit_ledger WHERE feature = 'retrieval_rerank'",
    ).first<{ n: number }>();
    expect(failedLedger?.n).toBe(0);
  });

  it("never makes an untracked reranker call when ai_usage ledger insert fails", async () => {
    const run = vi.fn();
    const te = makeEnv({
      DB: { prepare: () => { throw new Error("D1 unavailable"); } },
      AI: { run },
    });
    const candidates = [
      { id: "b:0", bookId: "b", bookTitle: "B", ordinal: 0, chapterIndex: 0, chapterTitle: null, chapterHref: null, charStart: 0, charEnd: 10, text: "alpha", score: 0.9 },
      { id: "b:1", bookId: "b", bookTitle: "B", ordinal: 1, chapterIndex: 0, chapterTitle: null, chapterHref: null, charStart: 10, charEnd: 20, text: "beta", score: 0.7 },
    ];
    const out = await rerankChunks(te.env, "alpha", candidates, 1, { operationId: "op-d1-down", userId: null, bookId: "b" });
    expect(out).toEqual([candidates[0]]);
    expect(run).not.toHaveBeenCalled();
  });

  it("filters malformed, out-of-range, and duplicate reranker IDs, backfills missing slots, and never splits UTF-16 surrogates", async () => {
    const te = makeEnv({ BILLING_MODE: "enforce" });
    const client = new Client(te);
    const { user } = await client.login("malformed@example.com");
    await grantCredits(env.DB, {
      userId: user.id,
      kind: "topup",
      sourceRef: "test:malformed",
      credits: 50,
      expiresAt: null,
    });

    // Place 4-byte CJK Extension B ideograph ("𠀀", 2 UTF-16 code units) across the 400-char query & 1000-char context cutoffs.
    const longQuery = `${"a".repeat(399)}𠀀tail`;
    const longText = `${"b".repeat(999)}𠀀tail`;
    const candidates = [
      { id: "b:0", bookId: "b", bookTitle: "B", ordinal: 0, chapterIndex: 0, chapterTitle: null, chapterHref: null, charStart: 0, charEnd: 10, text: longText, score: 0.85 },
      { id: "b:1", bookId: "b", bookTitle: "B", ordinal: 1, chapterIndex: 0, chapterTitle: null, chapterHref: null, charStart: 10, charEnd: 20, text: "second passage", score: 0.75 },
      { id: "b:2", bookId: "b", bookTitle: "B", ordinal: 2, chapterIndex: 0, chapterTitle: null, chapterHref: null, charStart: 20, charEnd: 30, text: "third passage", score: 0.65 },
      { id: "b:3", bookId: "b", bookTitle: "B", ordinal: 3, chapterIndex: 0, chapterTitle: null, chapterHref: null, charStart: 30, charEnd: 40, text: "fourth passage", score: 0.55 },
    ];

    const capturedInputs: Array<{ query: string; contexts: Array<{ text: string }> }> = [];
    let callIdx = 0;
    te.env.AI = {
      async run(_model: string, input: any) {
        capturedInputs.push(input);
        callIdx++;
        if (callIdx === 1) {
          // Mix out-of-range, non-integer, NaN/Infinity, duplicate ID=2, and tied scores (id=3 vs id=1 -> pre-rerank id=1 wins).
          return {
            response: [
              { id: -1, score: 0.99 },
              { id: 4, score: 0.99 },
              { id: 999, score: 0.99 },
              { id: 1.5, score: 0.99 },
              { id: "0", score: 0.99 },
              { id: 0, score: Number.NaN },
              { id: 1, score: Number.POSITIVE_INFINITY },
              { id: 2, score: 0.91 },
              { id: 2, score: 0.1 },
              { id: 3, score: 0.8 },
              { id: 1, score: 0.8 },
            ],
            usage: { input_tokens: 500 },
          };
        }
        // Call 2: all entries out-of-range/invalid -> must treat as rerank_invalid_result and charge 0 when unconfirmed.
        return {
          response: [
            { id: -5, score: 0.9 },
            { id: 99, score: 0.8 },
            { id: 0, score: Number.NaN },
          ],
        };
      },
    } as unknown as Env["AI"];

    // Request topK=4: valid reranked entries are id=2 (0.91), id=1 (0.8), id=3 (0.8); id=0 had NaN so it backfills slot #4!
    const partial = await rerankChunks(te.env, longQuery, candidates, 4, {
      operationId: "op-malformed-partial",
      userId: user.id,
      bookId: null,
    });
    expect(partial.map((c) => c.id)).toEqual(["b:2", "b:1", "b:3", "b:0"]);
    expect(partial[0]!.score).toBe(0.91);
    expect(partial[3]!.score).toBe(0.85);

    // Neither truncated query nor truncated context may contain an unpaired UTF-16 surrogate.
    const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
    expect(loneSurrogate.test(capturedInputs[0]!.query)).toBe(false);
    expect(loneSurrogate.test(capturedInputs[0]!.contexts[0]!.text)).toBe(false);

    const beforeAllInvalid = (await getCreditBalance(env.DB, user.id)).totalMicro;
    const allInvalid = await rerankChunks(te.env, "query", candidates, 3, {
      operationId: "op-malformed-all",
      userId: user.id,
      bookId: null,
    });
    expect(allInvalid.map((c) => c.id)).toEqual(["b:0", "b:1", "b:2"]);
    expect((await getCreditBalance(env.DB, user.id)).totalMicro).toBe(beforeAllInvalid);
    const allInvalidRow = await env.DB.prepare(
      "SELECT status, error_code FROM ai_usage WHERE operation_id = 'op-malformed-all' AND feature = 'retrieval_rerank'",
    ).first<{ status: string; error_code: string }>();
    expect(allInvalidRow).toEqual({ status: "failed", error_code: "rerank_invalid_result" });
  });
});

describe("retrieval_rerank cost pricing & user credit billing", () => {
  const baseRow: UsageRow = {
    id: "u-rr-1",
    operation_id: "op-rr",
    book_id: "bk-1",
    feature: "retrieval_rerank",
    provider: "cloudflare",
    requested_model: "@cf/baai/bge-reranker-base",
    response_model: null,
    status: "succeeded",
    started_at: Date.UTC(2026, 11, 31, 8, 0),
    input_tokens: null,
    output_tokens: null,
    cached_input_tokens: null,
    input_characters: null,
    raw_usage: null,
  };

  it("prices @cf/baai/bge-reranker-base via neurons > input_tokens > succeeded input_characters, and never bills unconfirmed failures", () => {
    expect(SOURCES.some((s) => s.url.includes("bge-reranker-base"))).toBe(true);

    // 1. Reported neurons win over everything else.
    const byNeurons = { ...baseRow, input_tokens: 10_000, raw_usage: JSON.stringify({ neurons: 5 }) };
    expect(priceAi(byNeurons)).toMatchObject({ label: "检索重排", basis: "reported" });
    expect(priceAi(byNeurons).usd).toBeCloseTo(5 * 0.011 / 1000, 12);
    expect(billablePeakUsd(byNeurons)).toBeCloseTo(5 * 0.011 / 1000, 12);

    // 2. Reported input_tokens price at $0.00311 / 1M.
    const byTokens = { ...baseRow, input_tokens: 1_000_000 };
    expect(priceAi(byTokens)).toMatchObject({ label: "检索重排", basis: "reported" });
    expect(priceAi(byTokens).usd).toBeCloseTo(0.00311, 12);
    expect(billablePeakUsd(byTokens)).toBeCloseTo(0.00311, 12);

    // 3. Succeeded without token counts estimates tokens as ceil(input_characters / 2).
    const byChars = { ...baseRow, input_characters: 20_001 };
    expect(priceAi(byChars)).toMatchObject({ label: "检索重排", basis: "estimated" });
    expect(priceAi(byChars).usd).toBeCloseTo(10_001 * 0.00311 / 1e6, 12);
    expect(billablePeakUsd(byChars)).toBeCloseTo(10_001 * 0.00311 / 1e6, 12);

    // 4. Failed call WITHOUT confirmed usage is never billed (null).
    const failedNoUsage = { ...baseRow, status: "failed", input_characters: 20_000 };
    expect(priceAi(failedNoUsage).usd).toBeNull();
    expect(billablePeakUsd(failedNoUsage)).toBeNull();

    // 5. Failed call WITH confirmed provider tokens IS billed (provider already charged).
    const failedWithTokens = { ...baseRow, status: "failed", input_tokens: 5000 };
    expect(billablePeakUsd(failedWithTokens)).toBeCloseTo(5000 * 0.00311 / 1e6, 12);

    // 6. Zero-token placeholder stub (input_tokens: 0) falls back to character estimate on succeeded and null on failed.
    const zeroTokenSucceeded = { ...baseRow, status: "succeeded", input_tokens: 0, input_characters: 4000 };
    expect(priceAi(zeroTokenSucceeded)).toMatchObject({ basis: "estimated" });
    expect(billablePeakUsd(zeroTokenSucceeded)).toBeCloseTo(2000 * 0.00311 / 1e6, 12);
    const zeroTokenFailed = { ...baseRow, status: "failed", input_tokens: 0, input_characters: 4000 };
    expect(priceAi(zeroTokenFailed).usd).toBeNull();
    expect(billablePeakUsd(zeroTokenFailed)).toBeNull();
  });

  it("charges user Credits at 1x peak rate (3,000 Credits/USD) for reranking in enforce mode and skips paid rerank when balance is 0", async () => {
    const te = makeEnv({ BILLING_MODE: "enforce" });
    const client = new Client(te);
    const { user } = await client.login("payer@example.com");

    await seedBookChunks(te, user.id, "bk-pay", "Paid Book", [
      { chapter: 0, title: "Ch 1", href: "c0.xhtml", text: "Macroeconomics and monetary policy in the twentieth century. ".repeat(10) },
      { chapter: 1, title: "Ch 2", href: "c1.xhtml", text: "Macroeconomics fiscal stimulus and central bank independence. ".repeat(10) },
    ]);

    // With 0 balance, rerankChunks must gracefully skip calling the paid reranker.
    const spy = vi.spyOn(te.env.AI, "run");
    const zeroBalCandidates = [
      { id: "bk-pay:0", bookId: "bk-pay", bookTitle: "Paid Book", ordinal: 0, chapterIndex: 0, chapterTitle: "Ch 1", chapterHref: "c0.xhtml", charStart: 0, charEnd: 50, text: "alpha", score: 0.9 },
      { id: "bk-pay:1", bookId: "bk-pay", bookTitle: "Paid Book", ordinal: 1, chapterIndex: 1, chapterTitle: "Ch 2", chapterHref: "c1.xhtml", charStart: 0, charEnd: 50, text: "beta", score: 0.8 },
    ];
    const skipped = await rerankChunks(te.env, "macroeconomics", zeroBalCandidates, 2, {
      operationId: "op-zero-bal",
      userId: user.id,
      bookId: "bk-pay",
    });
    expect(skipped).toEqual(zeroBalCandidates);
    expect(spy).not.toHaveBeenCalled();

    // Grant 100 Credits and run a full hybrid + rerank search with reported tokens.
    await grantCredits(env.DB, {
      userId: user.id,
      kind: "topup",
      sourceRef: "test:payer:1",
      credits: 100,
      expiresAt: null,
    });
    const initialMicro = (await getCreditBalance(env.DB, user.id)).totalMicro;
    expect(initialMicro).toBe(100 * MICRO_PER_CREDIT);

    te.env.AI = {
      async run(model: string, input: any) {
        if (model === DEFAULT_RERANKER_MODEL) {
          const ranked = (input.contexts as Array<{ text: string }>)
            .map((c, id) => ({ id, score: c.text.includes("central bank") ? 0.98 : 0.42 }))
            .sort((a, b) => b.score - a.score);
          return {
            response: ranked.slice(0, input.top_k),
            usage: { input_tokens: 1_000_000 },
          };
        }
        return { ...(await fakeAI.run(model, input)), usage: { input_tokens: 100 } };
      },
    } as unknown as Env["AI"];

    const hits = await retrieveChunks(
      te.env,
      "bk-pay",
      "central bank independence",
      { operationId: "op-paid-search", userId: user.id, bookId: "bk-pay" },
      2,
      user.id,
    );
    expect(hits[0]!.id).toBe("bk-pay:1");

    const rerankLedger = await env.DB.prepare(
      "SELECT feature, delta_micro, peak_cost_usd FROM credit_ledger WHERE operation_id = 'op-paid-search' AND feature = 'retrieval_rerank'",
    ).first<{ feature: string; delta_micro: number; peak_cost_usd: number }>();
    // 1M reranker tokens = $0.00311 -> at 1x (3,000 Credits/$) = 9.33 Credits = 9,330 micro-credits.
    expect(rerankLedger).not.toBeNull();
    expect(rerankLedger!.peak_cost_usd).toBeCloseTo(0.00311, 8);
    expect(rerankLedger!.delta_micro).toBe(-peakUsdToMicro(0.00311));
    expect(rerankLedger!.delta_micro).toBe(-9330);

    const embLedger = await env.DB.prepare(
      "SELECT delta_micro FROM credit_ledger WHERE operation_id = 'op-paid-search' AND feature = 'retrieval_embedding'",
    ).first<{ delta_micro: number }>();
    expect(embLedger).not.toBeNull();
    const afterMicro = (await getCreditBalance(env.DB, user.id)).totalMicro;
    expect(initialMicro - afterMicro).toBe(-rerankLedger!.delta_micro + -embLedger!.delta_micro);
  });

  it("exposes retrieval_rerank under 检索重排 in /api/costs admin snapshot and settles character-estimated reranks", async () => {
    const te = makeEnv({ BILLING_MODE: "enforce" });
    const client = new Client(te);
    const { user } = await client.login("cost-admin@example.test");
    await grantCredits(env.DB, {
      userId: user.id,
      kind: "topup",
      sourceRef: "test:admin-rr",
      credits: 100,
      expiresAt: null,
    });
    await seedBookChunks(te, user.id, "bk-cost", "Cost Book", [
      { chapter: 0, title: "One", href: "c0.xhtml", text: "Quantum mechanics and wave functions in early physics. ".repeat(8) },
      { chapter: 1, title: "Two", href: "c1.xhtml", text: "Quantum entanglement experiments and Bell inequalities. ".repeat(8) },
    ]);

    // Default fakeAI returns no usage.input_tokens, exercising the character-based fallback end-to-end.
    await retrieveChunks(
      te.env,
      "bk-cost",
      "Bell inequalities",
      { operationId: "op-char-est", userId: user.id, bookId: "bk-cost" },
      2,
      user.id,
    );

    const ledger = await env.DB.prepare(
      "SELECT delta_micro, peak_cost_usd FROM credit_ledger WHERE operation_id = 'op-char-est' AND feature = 'retrieval_rerank'",
    ).first<{ delta_micro: number; peak_cost_usd: number }>();
    expect(ledger).not.toBeNull();
    expect(ledger!.peak_cost_usd).toBeGreaterThan(0);
    expect(ledger!.delta_micro).toBeLessThan(0);

    const res = await client.fetch("/api/costs");
    expect(res.status).toBe(200);
    const snap = (await res.json()) as { groups: Array<{ label: string; count: number; usd: number }>; sources: Array<{ label: string }> };
    const rrGroup = snap.groups.find((g) => g.label === "检索重排");
    expect(rrGroup).toBeDefined();
    expect(rrGroup!.count).toBe(1);
    expect(rrGroup!.usd).toBeCloseTo(ledger!.peak_cost_usd, 10);
    expect(snap.sources.some((s) => s.label === "BGE Reranker Base")).toBe(true);
  });

  it("honors shadow (ledger-only), off, bypassed accounts, and FEFO grant deduction for retrieval_rerank", async () => {
    const candidates = [
      { id: "bk-m:0", bookId: "bk-m", bookTitle: "Mode Book", ordinal: 0, chapterIndex: 0, chapterTitle: "A", chapterHref: "c0.xhtml", charStart: 0, charEnd: 40, text: "first candidate passage", score: 0.7 },
      { id: "bk-m:1", bookId: "bk-m", bookTitle: "Mode Book", ordinal: 1, chapterIndex: 1, chapterTitle: "B", chapterHref: "c1.xhtml", charStart: 0, charEnd: 40, text: "second candidate passage", score: 0.6 },
    ];
    const mockRerankAi = {
      async run(model: string, input: any) {
        if (model === DEFAULT_RERANKER_MODEL) {
          return { response: [{ id: 1, score: 0.96 }, { id: 0, score: 0.25 }], usage: { input_tokens: 1_000_000 } };
        }
        return fakeAI.run(model, input);
      },
    } as unknown as Env["AI"];

    // 1. BILLING_MODE=shadow: runs at 0 balance AND preserves existing grant remaining_micro while logging shadow ledger entry.
    const shadowTe = makeEnv({ BILLING_MODE: "shadow", AI: mockRerankAi });
    const shadowClient = new Client(shadowTe);
    const { user: shadowUser } = await shadowClient.login("shadow-rr@example.com");
    await grantCredits(env.DB, {
      userId: shadowUser.id,
      kind: "topup",
      sourceRef: "test:shadow-rr",
      credits: 20,
      expiresAt: null,
    });
    const shadowOut = await rerankChunks(shadowTe.env, "candidate", candidates, 2, {
      operationId: "op-shadow-rr",
      userId: shadowUser.id,
      bookId: null,
    });
    expect(shadowOut[0]!.id).toBe("bk-m:1");
    expect((await getCreditBalance(env.DB, shadowUser.id)).totalMicro).toBe(20 * MICRO_PER_CREDIT);
    const shadowLedger = await env.DB.prepare(
      "SELECT delta_micro, balance_after_micro FROM credit_ledger WHERE operation_id = 'op-shadow-rr' AND feature = 'retrieval_rerank'",
    ).first<{ delta_micro: number; balance_after_micro: number }>();
    expect(shadowLedger).toEqual({ delta_micro: -9330, balance_after_micro: 20 * MICRO_PER_CREDIT });

    // 2. BILLING_MODE=off: runs at 0 balance, records ai_usage, writes 0 credit_ledger rows.
    const offTe = makeEnv({ BILLING_MODE: "off", AI: mockRerankAi });
    const offClient = new Client(offTe);
    const { user: offUser } = await offClient.login("off-rr@example.com");
    const offOut = await rerankChunks(offTe.env, "candidate", candidates, 2, {
      operationId: "op-off-rr",
      userId: offUser.id,
      bookId: null,
    });
    expect(offOut[0]!.id).toBe("bk-m:1");
    expect(
      (await env.DB.prepare("SELECT COUNT(*) AS n FROM ai_usage WHERE operation_id = 'op-off-rr' AND feature = 'retrieval_rerank'").first<{ n: number }>())?.n,
    ).toBe(1);
    expect(
      (await env.DB.prepare("SELECT COUNT(*) AS n FROM credit_ledger WHERE operation_id = 'op-off-rr'").first<{ n: number }>())?.n,
    ).toBe(0);

    // 3. BILLING_MODE=enforce + BILLING_BYPASS_EMAILS: runs even at 0 balance and writes 0 credit_ledger charges.
    const bypassTe = makeEnv({ BILLING_MODE: "enforce", BILLING_BYPASS_EMAILS: "vip-rr@example.com", AI: mockRerankAi });
    const bypassClient = new Client(bypassTe);
    const { user: bypassUser } = await bypassClient.login("vip-rr@example.com");
    const bypassOut = await rerankChunks(bypassTe.env, "candidate", candidates, 2, {
      operationId: "op-bypass-rr",
      userId: bypassUser.id,
      bookId: null,
    });
    expect(bypassOut[0]!.id).toBe("bk-m:1");
    expect(
      (await env.DB.prepare("SELECT COUNT(*) AS n FROM credit_ledger WHERE operation_id = 'op-bypass-rr'").first<{ n: number }>())?.n,
    ).toBe(0);

    // 4. FEFO deduction in enforce mode: consumes expiring subscription grant before perpetual top-up, even when <1 Credit remains mid-turn.
    const fefoTe = makeEnv({ BILLING_MODE: "enforce", AI: mockRerankAi });
    const fefoClient = new Client(fefoTe);
    const { user: fefoUser } = await fefoClient.login("fefo-rr@example.com");
    const subGrant = await grantCredits(env.DB, {
      userId: fefoUser.id,
      kind: "subscription",
      sourceRef: "test:fefo-sub",
      credits: 0.005, // 5 micro-credits (expiring first)
      expiresAt: Date.now() + 86_400_000,
    });
    const topupGrant = await grantCredits(env.DB, {
      userId: fefoUser.id,
      kind: "topup",
      sourceRef: "test:fefo-topup",
      credits: 0.5, // 500 micro-credits (total 0.505 Credits < 1 Credit admission, exercises minCredits: 0.001)
      expiresAt: null,
    });
    // Charge is 9,330 micro-credits > 505 available -> drains subGrant (5) then topupGrant (500) cleanly to 0.
    const fefoOut = await rerankChunks(fefoTe.env, "candidate", candidates, 2, {
      operationId: "op-fefo-rr",
      userId: fefoUser.id,
      bookId: null,
    });
    expect(fefoOut[0]!.id).toBe("bk-m:1");
    const remSub = await env.DB.prepare("SELECT remaining_micro FROM credit_grants WHERE id = ?1").bind(subGrant.grantId).first<{ remaining_micro: number }>();
    const remTop = await env.DB.prepare("SELECT remaining_micro FROM credit_grants WHERE id = ?1").bind(topupGrant.grantId).first<{ remaining_micro: number }>();
    expect(remSub?.remaining_micro).toBe(0);
    expect(remTop?.remaining_micro).toBe(0);
  });

  it("meters and settles both retrieval_embedding and retrieval_rerank on /api/agent-tools/books/:id/search and /api/agent-tools/shelf/search", async () => {
    const te = makeEnv({ BILLING_MODE: "enforce" });
    const c = new Client(te);
    const req = await c.fetch("/api/auth/email/request", { method: "POST", json: { email: "tools-rr@example.com" } });
    expect(req.status).toBe(200);
    const code = te.sent.at(-1)!.text.match(/\b(\d{6})\b/)![1]!;
    const ver = await c.fetch("/api/auth/email/verify", {
      method: "POST",
      json: { email: "tools-rr@example.com", code, terms: termsConsent, tokenMode: "bearer" },
    });
    const { user, token } = (await ver.json()) as { user: { id: string }; token: string };
    const auth = { authorization: `Bearer ${token}` };

    await grantCredits(env.DB, {
      userId: user.id,
      kind: "topup",
      sourceRef: "test:tools-rr",
      credits: 50,
      expiresAt: null,
    });
    await seedBookChunks(te, user.id, "bk-t1", "Trade History", [
      { chapter: 0, title: "Ports", href: "c0.xhtml", text: "Silver bullion shipments through Manila galleons." },
      { chapter: 1, title: "Tariffs", href: "c1.xhtml", text: "Silver customs ledgers and Silk Road caravans." },
    ]);
    await seedBookChunks(te, user.id, "bk-t2", "Minting", [
      { chapter: 0, title: "Coins", href: "c0.xhtml", text: "Silver coinage reforms during the Ming dynasty." },
    ]);

    const startBal = (await getCreditBalance(env.DB, user.id)).totalMicro;

    const bookRes = await c.fetch("/api/agent-tools/books/bk-t1/search", {
      method: "POST",
      headers: auth,
      json: { query: "Silk Road caravans", topK: 2 },
    });
    expect(bookRes.status).toBe(200);
    const bookJson = (await bookRes.json()) as { passages: Array<{ chunkId: string }> };
    expect(bookJson.passages).toHaveLength(2);
    expect(bookJson.passages[0]!.chunkId).toBe("bk-t1:1");

    const shelfRes = await c.fetch("/api/agent-tools/shelf/search", {
      method: "POST",
      headers: auth,
      json: { query: "Ming dynasty coinage", topK: 2 },
    });
    expect(shelfRes.status).toBe(200);
    const shelfJson = (await shelfRes.json()) as { passages: Array<{ chunkId: string }>; searchedBooks: number };
    expect(shelfJson.searchedBooks).toBe(2);
    expect(shelfJson.passages[0]!.chunkId).toBe("bk-t2:0");

    const usageCounts = await env.DB.prepare(
      "SELECT feature, COUNT(*) AS n FROM ai_usage WHERE user_id = ?1 AND status = 'succeeded' GROUP BY feature ORDER BY feature",
    )
      .bind(user.id)
      .all<{ feature: string; n: number }>();
    expect(usageCounts.results).toEqual([
      { feature: "retrieval_embedding", n: 2 },
      { feature: "retrieval_rerank", n: 2 },
    ]);

    const ledgerCharges = await env.DB.prepare(
      "SELECT feature, delta_micro FROM credit_ledger WHERE user_id = ?1 AND reason = 'ai_charge' ORDER BY created_at, rowid",
    )
      .bind(user.id)
      .all<{ feature: string; delta_micro: number }>();
    expect(ledgerCharges.results.filter((r) => r.feature === "retrieval_embedding")).toHaveLength(2);
    expect(ledgerCharges.results.filter((r) => r.feature === "retrieval_rerank")).toHaveLength(2);
    expect(ledgerCharges.results.every((r) => r.delta_micro < 0)).toBe(true);

    const endBal = (await getCreditBalance(env.DB, user.id)).totalMicro;
    const totalCharged = ledgerCharges.results.reduce((sum, r) => sum - r.delta_micro, 0);
    expect(startBal - endBal).toBe(totalCharged);
  });
});
