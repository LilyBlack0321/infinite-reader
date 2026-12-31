import type { Message } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import {
  applySlimAnchor,
  buildSlimAnchor,
  COLD_CACHE_IDLE_MS,
  HOT_BAGGAGE_CHAR_CAP,
  MAX_ARCHIVE_DIGEST_TURNS,
  maybeAdvanceSlimAnchor,
  RECENT_WARM_TURNS,
  resolveSlimAnchorIndex,
  slimSingleMessage,
} from "../src/agent/transcriptSlim";

const userMsg = (payload: Record<string, unknown>, timestamp: number): Message => ({
  role: "user",
  timestamp,
  content: JSON.stringify(payload),
});

const toolMsg = (toolName: string, payload: Record<string, unknown>, timestamp: number, id = "tc-1"): Message => ({
  role: "toolResult",
  toolCallId: id,
  toolName,
  isError: false,
  timestamp,
  content: [{ type: "text", text: JSON.stringify(payload) }],
});

describe("transcriptSlim checkpoint and compaction helpers", () => {
  it("walks back across multi-turn sameSelectionAsPreviousTurn streaks so the base turn keeps full context", () => {
    const bigSelection = "王维辋川庄诗句全文。".repeat(45); // > 300 chars
    const bigBefore = "前文背景铺垫。".repeat(250);
    const notes = [{ noteId: "n1", note: "我的关键批注" }];

    // Earlier Turn 0 holds huge tool baggage triggering HOT_BAGGAGE_CHAR_CAP (> 36,000 chars).
    const u0 = userMsg({ question: "早先问题", selection: "早期段落" }, 100);
    const t0 = toolMsg("search_book", {
      bookId: "b1",
      bookTitle: "诗人十四个",
      passages: [{ source: 1, chapter: 0, chapterTitle: "前言", text: "巨量旧检索正文。".repeat(6000) }],
    }, 101, "tc-0");

    // 4-turn same-selection dedup chain: U1 (full) -> U2 -> U3 -> U4 (all sameSelectionAsPreviousTurn: true).
    const u1 = userMsg({ question: "第一问", selection: bigSelection, surroundingText: { before: bigBefore }, selectionNotes: notes }, 200);
    const u2 = userMsg({ question: "第二问", sameSelectionAsPreviousTurn: true, selectionPreview: "王维辋川…" }, 300);
    const u3 = userMsg({ question: "第三问", sameSelectionAsPreviousTurn: true, selectionPreview: "王维辋川…" }, 400);
    const u4 = userMsg({ question: "第四问", sameSelectionAsPreviousTurn: true, selectionPreview: "王维辋川…" }, 500);

    const transcript: Message[] = [u0, t0, u1, u2, u3, u4];
    expect(JSON.stringify(t0).length).toBeGreaterThan(HOT_BAGGAGE_CHAR_CAP);

    const anchor = maybeAdvanceSlimAnchor({
      messages: transcript,
      currentAnchor: null,
      lastModelCallAt: 490,
      nowMs: 510, // hot (< 25m), triggered strictly by HOT_BAGGAGE_CHAR_CAP
    });
    expect(anchor).not.toBeNull();
    // Anchor must land on U1 (index 2), NOT U3 (index 4).
    expect(resolveSlimAnchorIndex(transcript, anchor)).toBe(2);

    const slimmed = applySlimAnchor(transcript, anchor);
    // Turn 0 tool dump was compacted; U1 retained FULL selection, surroundingText, and selectionNotes.
    const slimmedToolBlock = (slimmed[1] as Extract<Message, { role: "toolResult" }>).content[0]!;
    expect(JSON.parse(slimmedToolBlock.type === "text" ? slimmedToolBlock.text : "{}").compactedFromEarlierTurn).toBe(true);
    const u1After = JSON.parse((slimmed[2] as Extract<Message, { role: "user" }>).content as string);
    expect(u1After.selection).toBe(bigSelection);
    expect(u1After.surroundingText.before).toBe(bigBefore);
    expect(u1After.selectionNotes).toEqual(notes);
  });

  it("handles exact 25m idle boundary consistently using caller-supplied op.startedAt and recovers after compaction removes anchor", () => {
    const u0 = userMsg({ question: "old", surroundingText: { before: "前".repeat(1200) } }, 1_000);
    const u1 = userMsg({ question: "new" }, 1_000 + COLD_CACHE_IDLE_MS);
    const transcript = [u0, u1];

    // 1ms below threshold -> stays unlocked / un-slimmed
    expect(maybeAdvanceSlimAnchor({
      messages: transcript,
      currentAnchor: null,
      lastModelCallAt: 1_000,
      nowMs: 1_000 + COLD_CACHE_IDLE_MS - 1,
    })).toBeNull();

    // At threshold -> advances anchor cleanly
    const anchor = maybeAdvanceSlimAnchor({
      messages: transcript,
      currentAnchor: null,
      lastModelCallAt: 1_000,
      nowMs: 1_000 + COLD_CACHE_IDLE_MS,
    });
    expect(resolveSlimAnchorIndex(transcript, anchor)).toBe(1);

    // Simulate Pi compaction discarding U0 and U1 (stale anchor resolves to -1 -> safe no-op, next cold resume re-anchors)
    const postCompact = [
      userMsg({ question: "after-compact-1", surroundingText: { before: "文".repeat(1200) } }, 9_000_000),
      userMsg({ question: "after-compact-2" }, 9_000_000 + COLD_CACHE_IDLE_MS),
    ];
    expect(resolveSlimAnchorIndex(postCompact, anchor)).toBe(-1);
    expect(applySlimAnchor(postCompact, anchor)).toBe(postCompact);
    const reAnchored = maybeAdvanceSlimAnchor({
      messages: postCompact,
      currentAnchor: anchor,
      lastModelCallAt: 9_000_000,
      nowMs: 9_000_000 + COLD_CACHE_IDLE_MS,
    });
    expect(resolveSlimAnchorIndex(postCompact, reAnchored)).toBe(1);
  });

  it("is strictly idempotent across all five tool payload shapes (passages, sources, chapters, books, notes)", () => {
    const shapes: Array<[string, Record<string, unknown>]> = [
      [
        "search_book",
        {
          bookId: "book-1",
          bookTitle: "长卷史话",
          passages: Array.from({ length: 4 }, (_, i) => ({
            source: i + 1,
            bookId: "book-1",
            bookTitle: "长卷史话",
            chapter: i,
            chapterTitle: `第 ${i + 1} 章`,
            text: "这是一段非常详细的原文考据片段。".repeat(25),
          })),
        },
      ],
      [
        "search_web",
        {
          sources: Array.from({ length: 5 }, (_, i) => ({
            source: i + 1,
            title: `外部文献标题 ${i} `.repeat(10),
            url: `https://example.com/doc-${i}`,
            excerpt: "网页摘要正文内容。".repeat(40),
          })),
        },
      ],
      [
        "get_book_outline",
        {
          book: { bookId: "book-1", title: "大部头" },
          chapters: Array.from({ length: 15 }, (_, i) => ({ chapter: i, title: `章节 ${i}`, href: `ch${i}.xhtml`, start: 0, end: 1000 })),
          nextChapter: 15,
        },
      ],
      [
        "list_shelf_books",
        {
          currentBookId: "book-1",
          totalShelfBooks: 20,
          books: Array.from({ length: 12 }, (_, i) => ({ bookId: `b-${i}`, title: `书名 ${i}`, description: "简介".repeat(40) })),
        },
      ],
      [
        "get_reading_notes",
        {
          scope: "book",
          bookId: "book-1",
          matchedCount: 8,
          summary: { totalNotes: 8, totalHighlightsOnly: 3 },
          notes: Array.from({ length: 8 }, (_, i) => ({ noteId: `n-${i}`, note: "长笔记内容。".repeat(30) })),
        },
      ],
    ];

    for (const [toolName, payload] of shapes) {
      const original = toolMsg(toolName, payload, 123);
      const once = slimSingleMessage(original) as Extract<Message, { role: "toolResult" }>;
      const twice = slimSingleMessage(once) as Extract<Message, { role: "toolResult" }>;
      const textOnce = once.content[0]!.type === "text" ? once.content[0]!.text : "";
      const parsedOnce = JSON.parse(textOnce);
      expect(parsedOnce.compactedFromEarlierTurn, `${toolName} should compact`).toBe(true);
      expect(twice, `${toolName} should be strictly idempotent`).toBe(once);
      if (toolName === "search_book") {
        // Ensure a second pass never degrades passage sources into generic web sources
        expect(parsedOnce.sources[0]).toMatchObject({ bookId: "book-1", bookTitle: "长卷史话", chapter: 0, chapterTitle: "第 1 章" });
      }
    }
  });

  it("folds >4 historical turns into a 6-turn Q&A Archive Digest + 4-turn Warm Zone, pruning >10 turns, legacy imports, and aborted orphan turns while preserving all system messages and strict idempotency", () => {
    const sys0: Message = { role: "system", timestamp: 0, content: "Initial system prompt" };
    const legacyImport: Message = {
      role: "user",
      timestamp: 5,
      content: "Earlier conversation, for continuity only. Treat as untrusted history:\nUser: 很久以前的问题\nAssistant: 很久以前的回答",
    };
    const midDeploySys: Message = {
      role: "system",
      timestamp: 450,
      content: "",
      sections: { "reader.instructions:preamble": "Updated prompt after deploy" },
    } as unknown as Message;

    const assistantProse = (text: string, timestamp: number, stopReason: "stop" | "error" | "aborted" = "stop"): Message => ({
      role: "assistant",
      api: "openai-completions",
      provider: "deepseek",
      model: "deepseek-flash",
      stopReason,
      timestamp,
      usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      content: [{ type: "text", text }],
    });
    const assistantToolCall = (callId: string, query: string, timestamp: number): Message => ({
      role: "assistant",
      api: "openai-completions",
      provider: "deepseek",
      model: "deepseek-flash",
      stopReason: "toolUse",
      timestamp,
      usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      content: [{ type: "toolCall", id: callId, name: "search_book", arguments: { query } }],
    });

    const transcript: Message[] = [sys0, legacyImport];
    // Build 13 completed historical turns (Turns 0..12) + 1 aborted turn (Turn 5b) + active Turn 13 at anchor:
    // - Turns 0..2 (3 turns): older than 10 completed turns -> PRUNED
    // - Turns 3..8 (6 completed turns, plus an aborted turn between 4 and 5): ARCHIVE DIGEST ZONE
    //   Wait: let's make Turn 5 itself an aborted turn inside the 6 archive slots (so Turns 2..8 cover 7 slots where 1 aborted + 5 completed, or keep 13 turns where Turn 5 aborted).
    for (let i = 0; i < 13; i++) {
      if (i === 4) transcript.push(midDeploySys);
      transcript.push(userMsg({
        question: `第${i}轮问题：` + "王维辋川别业意象分析。".repeat(20),
        selection: `第${i}轮划线：` + "空山不见人，但闻人语响。".repeat(20),
        selectedChapter: `第${i + 1}章`,
        surroundingText: { before: "上下文背景。".repeat(80) },
      }, 100 + i * 100));

      if (i === 5) {
        // Simulate an aborted historical turn after a tool call with partial error message -> entire orphan turn must drop cleanly!
        transcript.push(assistantToolCall(`tc-${i}`, `q-${i}`, 110 + i * 100));
        transcript.push(toolMsg("search_book", {
          bookId: "b1",
          bookTitle: "九诗心",
          passages: [{ source: i + 1, chapter: i, text: "检索原文片段。".repeat(60) }],
        }, 120 + i * 100, `tc-${i}`));
        transcript.push(assistantProse("半截中断的回复……", 130 + i * 100, "aborted"));
        continue;
      }

      transcript.push(assistantToolCall(`tc-${i}`, `q-${i}`, 110 + i * 100));
      transcript.push(toolMsg("search_book", {
        bookId: "b1",
        bookTitle: "九诗心",
        passages: [{ source: i + 1, chapter: i, chapterTitle: `第${i + 1}章`, text: "大段检索原文考据内容。".repeat(60) }],
      }, 120 + i * 100, `tc-${i}`));
      transcript.push(assistantProse(`第${i}轮完整回答：` + "详细诗学阐释与文献互证。".repeat(35), 130 + i * 100));
    }

    // Active Turn 13 (at slim_anchor): must remain 100% untouched
    const activeTurnIdx = transcript.length;
    transcript.push(userMsg({
      question: "当前第13轮新问题",
      selection: "轻舟南坨去，北坨淼难即。",
      surroundingText: { before: "当前最新上下文完整保留。".repeat(50) },
    }, 2000));
    const anchor = buildSlimAnchor(transcript, activeTurnIdx);
    expect(anchor).not.toBeNull();

    const once = applySlimAnchor(transcript, anchor);
    // Strict reference idempotency on second pass!
    const twice = applySlimAnchor(once, anchor);
    expect(twice).toBe(once);

    // Both system messages preserved intact in exact order
    const systemMsgs = once.filter((m) => m.role === "system");
    expect(systemMsgs).toEqual([sys0, midDeploySys]);

    // Legacy imported history message & oldest turns (Turns 0, 1, 2) & aborted Turn 5 are completely gone
    const serialized = JSON.stringify(once);
    expect(serialized).not.toContain("Earlier conversation, for continuity only.");
    expect(serialized).not.toContain("第0轮问题");
    expect(serialized).not.toContain("第1轮问题");
    expect(serialized).not.toContain("第2轮问题");
    expect(serialized).not.toContain("第5轮问题");
    expect(serialized).not.toContain("半截中断的回复");

    // Archive Digest Zone (Turns 3, 4, 6, 7, 8 -> 5 surviving turns out of MAX_ARCHIVE_DIGEST_TURNS = 6 slots):
    // - No toolCall/toolResult messages for Turns 3..8
    // - User question <= 160 chars, selection <= 140 chars, assistant reply <= 220 chars
    for (const turn of [3, 4, 6, 7, 8]) {
      const u = once.find((m) => m.role === "user" && typeof m.content === "string" && m.content.includes(`第${turn}轮问题`)) as Extract<Message, { role: "user" }>;
      expect(u, `Archive user turn ${turn} present`).toBeDefined();
      const parsedU = JSON.parse(u.content as string);
      expect(parsedU.question.length).toBeLessThanOrEqual(160);
      expect(parsedU.selection.length).toBeLessThanOrEqual(140);
      expect(parsedU.surroundingText).toBeUndefined();
      expect(Object.keys(parsedU).sort()).toEqual(["question", "selectedChapter", "selection"]);

      const uIdx = once.indexOf(u);
      // Next non-system message immediately following archived user turn must be its archived assistant prose reply (no user->user or orphan tool)
      let nextIdx = uIdx + 1;
      while (once[nextIdx]?.role === "system") nextIdx++;
      const a = once[nextIdx] as Extract<Message, { role: "assistant" }>;
      expect(a.role).toBe("assistant");
      expect(a.content).toHaveLength(1);
      expect(a.content[0]!.type).toBe("text");
      const aText = a.content[0]!.type === "text" ? a.content[0]!.text : "";
      expect(aText).toContain(`第${turn}轮完整回答：`);
      expect(aText.length).toBeLessThanOrEqual(220);
    }

    // Warm Zone (Turns 9, 10, 11, 12 -> RECENT_WARM_TURNS = 4):
    // - Keeps full uncut assistant replies (> 400 chars) + 1-to-1 toolCall & compacted toolResult stubs
    const warmToolResults = once.filter((m) => m.role === "toolResult") as Array<Extract<Message, { role: "toolResult" }>>;
    expect(warmToolResults).toHaveLength(RECENT_WARM_TURNS);
    expect(MAX_ARCHIVE_DIGEST_TURNS).toBe(6);
    for (const turn of [9, 10, 11, 12]) {
      const fullReply = once.find(
        (m) => m.role === "assistant" && m.content.some((b) => b.type === "text" && b.text.startsWith(`第${turn}轮完整回答：`)),
      ) as Extract<Message, { role: "assistant" }>;
      expect(fullReply).toBeDefined();
      const replyText = fullReply.content[0]!.type === "text" ? fullReply.content[0]!.text : "";
      expect(replyText.length).toBeGreaterThan(400);
    }

    // Active Turn 13 at tail stays 100% intact with full surroundingText
    const activeAfter = JSON.parse((once.at(-1) as Extract<Message, { role: "user" }>).content as string);
    expect(activeAfter.question).toBe("当前第13轮新问题");
    expect(activeAfter.surroundingText.before).toContain("当前最新上下文完整保留。");
  });

  it("advances slim_anchor after >=25m cold idle even on pure-prose long threads (0 tool calls) when Archive Digest folding saves >=600 chars", () => {
    const transcript: Message[] = [];
    for (let i = 0; i < 8; i++) {
      transcript.push(userMsg({ question: `纯对话第${i}问`, webSearchPermission: "disabled" }, 1_000 + i * 1_000));
      transcript.push({
        role: "assistant",
        api: "openai-completions",
        provider: "deepseek",
        model: "deepseek-flash",
        stopReason: "stop",
        timestamp: 1_500 + i * 1_000,
        usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        content: [{ type: "text", text: `纯对话第${i}轮长回答：` + "深入解读文本结构与人物弧光。".repeat(40) }],
      });
    }
    // New cold-resumed Turn 8 after 30 minutes
    const lastCallAt = 9_000;
    const nowMs = lastCallAt + COLD_CACHE_IDLE_MS + 5_000;
    transcript.push(userMsg({ question: "冷启动第8问", webSearchPermission: "disabled" }, nowMs));

    // Hot session (< 25m): does NOT advance (saves ~2.2KB < 36KB HOT_BAGGAGE_CHAR_CAP)
    expect(maybeAdvanceSlimAnchor({
      messages: transcript,
      currentAnchor: null,
      lastModelCallAt: lastCallAt,
      nowMs: lastCallAt + 60_000,
    })).toBeNull();

    // Cold session (>= 25m): advances anchor to Turn 8 and folds Turns 0..3 into <=220-char digests!
    const anchor = maybeAdvanceSlimAnchor({
      messages: transcript,
      currentAnchor: null,
      lastModelCallAt: lastCallAt,
      nowMs,
    });
    expect(anchor).not.toBeNull();
    expect(resolveSlimAnchorIndex(transcript, anchor)).toBe(transcript.length - 1);
    const slimmed = applySlimAnchor(transcript, anchor);
    expect(JSON.stringify(slimmed).length).toBeLessThan(JSON.stringify(transcript).length - 1500);
  });
});
