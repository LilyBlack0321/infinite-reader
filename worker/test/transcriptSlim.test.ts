import type { Message } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import {
  applySlimAnchor,
  COLD_CACHE_IDLE_MS,
  HOT_BAGGAGE_CHAR_CAP,
  maybeAdvanceSlimAnchor,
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
});
