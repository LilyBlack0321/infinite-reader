import type { Message } from "@earendil-works/pi-ai";

/**
 * After >= 25 minutes of inactivity in a book thread, DeepSeek's opportunistic KV prefix cache
 * is either already evicted or close to eviction. Advancing the slimming checkpoint before
 * Call 1 of a resumed session avoids re-prefilling tens of thousands of uncached historical
 * tokens (50x price penalty), then locks the new prefix for hot follow-ups.
 */
export const COLD_CACHE_IDLE_MS = 25 * 60 * 1000;

/** Safety cap during nonstop marathon sessions so un-slimmed baggage never balloons to 120K. */
export const HOT_BAGGAGE_CHAR_CAP = 36_000;

/** One-time migration threshold for pre-existing bloated DO threads that have no slim checkpoint yet. */
export const LEGACY_BLOATED_CHAR_THRESHOLD = 6_000;

/** Number of most-recent completed turns before `slim_anchor` kept with full Q&A prose + compact tool stubs. */
export const RECENT_WARM_TURNS = 4;

/** Maximum older completed turns before the Warm Zone retained as compact Q&A-only digests; older turns are pruned. */
export const MAX_ARCHIVE_DIGEST_TURNS = 6;

export interface SlimAnchor {
  /** Exact content of the first un-slimmed user message. */
  content: string;
  /** Durable Pi entry timestamp of that user message. */
  timestamp: number;
  /** 0-based occurrence index among user messages sharing identical (timestamp, content). */
  occurrence: number;
}

function clipText(raw: string, max: number): string {
  if (raw.length <= max) return raw;
  let end = Math.max(1, max - 1);
  const code = raw.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff && end > 1) end--;
  return `${raw.slice(0, end).trimEnd()}…`;
}

function parseJsonQuestion(message: Message): Record<string, unknown> | null {
  if (message.role !== "user" || typeof message.content !== "string" || !message.content.startsWith("{")) {
    return null;
  }
  try {
    const parsed = JSON.parse(message.content) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || typeof parsed.question !== "string") {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function isLegacyImportedHistoryMessage(message: Message): boolean {
  return (
    message.role === "user" &&
    typeof message.content === "string" &&
    message.content.startsWith("Earlier conversation, for continuity only.")
  );
}

/** Deterministic Warm-Zone slimming of a single historical user prompt JSON message. */
function slimUserMessage(message: Extract<Message, { role: "user" }>): Message {
  const parsed = parseJsonQuestion(message);
  if (!parsed) return message;
  let changed = false;
  const next: Record<string, unknown> = { ...parsed };
  if ("surroundingText" in next) {
    delete next.surroundingText;
    changed = true;
  }
  if ("selectionNotes" in next) {
    delete next.selectionNotes;
    changed = true;
  }
  if (typeof next.selection === "string" && next.selection.length > 300) {
    next.selection = clipText(next.selection, 300);
    changed = true;
  }
  return changed ? { ...message, content: JSON.stringify(next) } : message;
}

/** Deterministic Archive-Zone digest of an older (> 4 turns ago) user prompt JSON message. */
function archiveUserMessage(message: Extract<Message, { role: "user" }>): Message {
  const parsed = parseJsonQuestion(message);
  if (!parsed) return message;
  const q = clipText(parsed.question as string, 160);
  const rawSel = typeof parsed.selection === "string" && parsed.selection
    ? parsed.selection
    : typeof parsed.selectionPreview === "string" && parsed.selectionPreview
      ? parsed.selectionPreview
      : undefined;
  const sel = rawSel ? clipText(rawSel, 140) : undefined;
  const ch = typeof parsed.selectedChapter === "string" && parsed.selectedChapter
    ? clipText(parsed.selectedChapter, 80)
    : undefined;
  const nextObj: Record<string, unknown> = {
    question: q,
    ...(sel ? { selection: sel } : {}),
    ...(ch ? { selectedChapter: ch } : {}),
  };
  const serialized = JSON.stringify(nextObj);
  return serialized === message.content ? message : { ...message, content: serialized };
}

/** Deterministic Archive-Zone digest of an older (> 4 turns ago) assistant prose message; drops toolUse/error/aborted steps. */
function archiveAssistantMessage(message: Extract<Message, { role: "assistant" }>): Message | null {
  if (
    message.stopReason === "toolUse" ||
    message.stopReason === "error" ||
    message.stopReason === "aborted" ||
    message.content.some((b) => b.type === "toolCall")
  ) {
    return null;
  }
  const textBlocks = message.content.filter((b): b is { type: "text"; text: string } => b.type === "text" && b.text.trim().length > 0);
  if (textBlocks.length === 0) return null;
  const joined = textBlocks.map((b) => b.text.trim()).join("\n");
  const clipped = clipText(joined, 220);
  if (message.content.length === 1 && message.content[0]!.type === "text" && message.content[0]!.text === clipped) {
    return message;
  }
  return { ...message, content: [{ type: "text", text: clipped }] };
}

function hasSameSelectionAsPreviousTurn(message: Message | undefined): boolean {
  const parsed = message ? parseJsonQuestion(message) : null;
  return parsed?.sameSelectionAsPreviousTurn === true;
}

/**
 * Deterministic Warm-Zone slimming of a historical toolResult message prior to the checkpoint.
 * Preserves role/toolCallId/toolName and all [n] source -> chapter/URL mappings while dropping
 * multi-kilobyte raw chunk texts that were already synthesized in the earlier assistant reply.
 */
function slimToolResultText(raw: string): string {
  if (raw.length <= 280 || !raw.startsWith("{")) return raw;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return raw;
    if (parsed.compactedFromEarlierTurn === true) return raw;

    if (Array.isArray(parsed.passages)) {
      const compact = JSON.stringify({
        ...(typeof parsed.bookId === "string" ? { bookId: parsed.bookId } : {}),
        ...(typeof parsed.bookTitle === "string" ? { bookTitle: parsed.bookTitle } : {}),
        compactedFromEarlierTurn: true,
        sources: parsed.passages.map((item) => {
          const p = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
          return {
            source: p.source,
            ...(typeof p.bookId === "string" ? { bookId: p.bookId } : {}),
            ...(typeof p.bookTitle === "string" ? { bookTitle: p.bookTitle } : {}),
            ...(typeof p.chapter === "number" ? { chapter: p.chapter } : {}),
            ...(typeof p.chapterTitle === "string" && p.chapterTitle ? { chapterTitle: p.chapterTitle } : {}),
          };
        }),
        note: "Earlier-turn passage bodies compacted; call read_book_passage or search_book if exact wording is needed again.",
      });
      return compact.length < raw.length ? compact : raw;
    }

    if (Array.isArray(parsed.sources)) {
      const compact = JSON.stringify({
        compactedFromEarlierTurn: true,
        sources: parsed.sources.map((item) => {
          const s = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
          return {
            source: s.source,
            ...(typeof s.title === "string" ? { title: clipText(s.title, 120) } : {}),
            ...(typeof s.url === "string" ? { url: s.url } : {}),
          };
        }),
      });
      return compact.length < raw.length ? compact : raw;
    }

    if (Array.isArray(parsed.chapters) && parsed.chapters.length > 10) {
      const compact = JSON.stringify({
        ...(parsed.book ? { book: parsed.book } : {}),
        compactedFromEarlierTurn: true,
        returnedChapters: parsed.chapters.length,
        nextChapter: parsed.nextChapter ?? null,
      });
      return compact.length < raw.length ? compact : raw;
    }

    if (Array.isArray(parsed.books) && raw.length > 600) {
      const compact = JSON.stringify({
        currentBookId: parsed.currentBookId,
        totalShelfBooks: parsed.totalShelfBooks,
        compactedFromEarlierTurn: true,
        returnedBooks: parsed.books.length,
      });
      return compact.length < raw.length ? compact : raw;
    }

    if (Array.isArray(parsed.notes) && raw.length > 600) {
      const compact = JSON.stringify({
        scope: parsed.scope,
        bookId: parsed.bookId,
        compactedFromEarlierTurn: true,
        matchedCount: parsed.matchedCount,
        summary: parsed.summary,
      });
      return compact.length < raw.length ? compact : raw;
    }

    return raw;
  } catch {
    return raw;
  }
}

function slimToolResultMessage(message: Message): Message {
  if (message.role !== "toolResult") return message;
  let changed = false;
  const content = message.content.map((block) => {
    if (block.type !== "text") return block;
    const nextText = slimToolResultText(block.text);
    if (nextText !== block.text) {
      changed = true;
      return { ...block, text: nextText };
    }
    return block;
  });
  return changed ? { ...message, content } : message;
}

export function slimSingleMessage(message: Message): Message {
  if (message.role === "user") return slimUserMessage(message);
  if (message.role === "toolResult") return slimToolResultMessage(message);
  return message;
}

function messageCharLength(message: Message): number {
  if (message.role === "system") return 0;
  if (message.role === "user") {
    return typeof message.content === "string"
      ? message.content.length
      : message.content.reduce((sum, b) => sum + (b.type === "text" ? b.text.length : 0), 0);
  }
  if (message.role === "assistant") {
    return message.content.reduce((sum, b) => {
      if (b.type === "text") return sum + b.text.length;
      if (b.type === "toolCall") return sum + b.name.length + JSON.stringify(b.arguments ?? {}).length + 32;
      return sum;
    }, 0);
  }
  if (message.role === "toolResult") {
    return message.content.reduce((sum, b) => sum + (b.type === "text" ? b.text.length : 0), 0);
  }
  return 0;
}

function transcriptCharCount(messages: readonly Message[]): number {
  let total = 0;
  for (const m of messages) total += messageCharLength(m);
  return total;
}

/** Count characters removable from a message slice via Warm-Zone single-message slimming. */
export function removableBaggageChars(messages: readonly Message[]): number {
  let saved = 0;
  for (const msg of messages) {
    if (msg.role !== "user" && msg.role !== "toolResult") continue;
    const slimmed = slimSingleMessage(msg);
    if (slimmed !== msg) {
      saved += Math.max(0, messageCharLength(msg) - messageCharLength(slimmed));
    }
  }
  return saved;
}

/** Build a stable anchor identifying the user message at `boundaryIdx` inside `messages`. */
export function buildSlimAnchor(messages: readonly Message[], boundaryIdx: number): SlimAnchor | null {
  const target = messages[boundaryIdx];
  if (!target || target.role !== "user" || typeof target.content !== "string") return null;
  let occurrence = 0;
  for (let i = 0; i < boundaryIdx; i++) {
    const m = messages[i]!;
    if (m.role === "user" && m.timestamp === target.timestamp && m.content === target.content) {
      occurrence++;
    }
  }
  return { content: target.content, timestamp: target.timestamp, occurrence };
}

/** Resolve `anchor` back to its current index in `messages`, or -1 if absent (e.g. after Pi compaction). */
export function resolveSlimAnchorIndex(messages: readonly Message[], anchor: SlimAnchor | null | undefined): number {
  if (!anchor) return -1;
  let seen = 0;
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]!;
    if (m.role === "user" && m.timestamp === anchor.timestamp && m.content === anchor.content) {
      if (seen === anchor.occurrence) return i;
      seen++;
    }
  }
  return -1;
}

/**
 * Pure, deterministic two-tier prefix slimming for all messages strictly before `anchor`:
 * 1. Warm Zone (last `RECENT_WARM_TURNS = 4` completed turns before `anchor`): keeps full user questions,
 *    full assistant prose replies, and `tool_calls` paired with compact `[n]` toolResult citation stubs.
 * 2. Archive Digest Zone (up to `MAX_ARCHIVE_DIGEST_TURNS = 6` turns before the Warm Zone): folds older
 *    exchanges into concise Q (<=160 chars) + A (<=220 chars) prose digests without intermediate tool steps,
 *    pruning turns older than 10 completed turns ago while preserving every `system` message intact.
 * Depends strictly on `messages.slice(0, boundaryIdx)`, so hot follow-up turns remain 100% byte-identical.
 */
export function applySlimAnchor(messages: Message[], anchor: SlimAnchor | null | undefined): Message[] {
  const boundaryIdx = resolveSlimAnchorIndex(messages, anchor);
  if (boundaryIdx <= 0) return messages;

  const priorUserIndices: number[] = [];
  for (let i = 0; i < boundaryIdx; i++) {
    if (parseJsonQuestion(messages[i]!) !== null) {
      priorUserIndices.push(i);
    }
  }

  // <= 4 completed turns before anchor: purely Warm-Zone slimming.
  if (priorUserIndices.length <= RECENT_WARM_TURNS) {
    let changed = false;
    const prefix = messages.slice(0, boundaryIdx).map((m) => {
      const s = slimSingleMessage(m);
      if (s !== m) changed = true;
      return s;
    });
    return changed ? [...prefix, ...messages.slice(boundaryIdx)] : messages;
  }

  const warmStartPos = priorUserIndices.length - RECENT_WARM_TURNS;
  const warmStartIdx = priorUserIndices[warmStartPos]!;
  const archiveStartPos = Math.max(0, warmStartPos - MAX_ARCHIVE_DIGEST_TURNS);
  const archiveStartIdx = priorUserIndices[archiveStartPos]!;

  const out: Message[] = [];
  let changed = false;

  // 1. Pruned zone [0, archiveStartIdx): always preserve `system` messages (and any non-legacy Pi summary when archiveStartPos === 0).
  for (let i = 0; i < archiveStartIdx; i++) {
    const m = messages[i]!;
    if (m.role === "system") {
      out.push(m);
    } else if (archiveStartPos === 0 && !isLegacyImportedHistoryMessage(m)) {
      out.push(m);
    } else {
      changed = true;
    }
  }

  // 2. Archive Digest Zone [archiveStartIdx, warmStartIdx): compact Q&A prose digests, no tool_calls/toolResult scaffolding,
  //    and drop unanswered errored/aborted user turns so every archived turn remains a clean user -> assistant pair.
  for (let pos = archiveStartPos; pos < warmStartPos; pos++) {
    const turnStart = priorUserIndices[pos]!;
    const turnEnd = pos + 1 < warmStartPos ? priorUserIndices[pos + 1]! : warmStartIdx;
    const userMessage = messages[turnStart]!;
    const kept: Array<{ kind: "system" | "assistant"; msg: Message; changed?: boolean }> = [];
    let turnChanged = false;

    for (let i = turnStart + 1; i < turnEnd; i++) {
      const m = messages[i]!;
      if (m.role === "system") {
        kept.push({ kind: "system", msg: m });
      } else if (m.role === "assistant") {
        const archived = archiveAssistantMessage(m);
        if (archived) {
          kept.push({ kind: "assistant", msg: archived, changed: archived !== m });
        } else {
          turnChanged = true;
        }
      } else {
        turnChanged = true;
      }
    }

    const hasAssistantReply = kept.some((item) => item.kind === "assistant");
    if (hasAssistantReply && userMessage.role === "user") {
      const archivedUser = archiveUserMessage(userMessage);
      if (archivedUser !== userMessage || turnChanged) changed = true;
      out.push(archivedUser);
      for (const item of kept) {
        if (item.changed) changed = true;
        out.push(item.msg);
      }
    } else {
      changed = true;
      for (const item of kept) {
        out.push(item.msg);
      }
    }
  }

  // 3. Warm Zone [warmStartIdx, boundaryIdx): full Q&A + compact [n] toolResult stubs.
  for (let i = warmStartIdx; i < boundaryIdx; i++) {
    const m = messages[i]!;
    const s = slimSingleMessage(m);
    if (s !== m) changed = true;
    out.push(s);
  }

  if (!changed && out.length === boundaryIdx) return messages;
  return [...out, ...messages.slice(boundaryIdx)];
}

/**
 * Decide on Call 1 of a new `ask` turn whether to advance the slimming checkpoint.
 * Never advances mid-turn (Calls 2..N), and never advances during hot active chatting unless
 * un-slimmed baggage exceeds HOT_BAGGAGE_CHAR_CAP, preserving 100% DeepSeek KV cache hits.
 */
export function maybeAdvanceSlimAnchor(params: {
  messages: readonly Message[];
  currentAnchor: SlimAnchor | null | undefined;
  lastModelCallAt: number | null | undefined;
  nowMs: number;
}): SlimAnchor | null {
  const { messages, currentAnchor, lastModelCallAt, nowMs } = params;
  const userIndices: number[] = [];
  for (let i = 0; i < messages.length; i++) {
    if (parseJsonQuestion(messages[i]!) !== null) {
      userIndices.push(i);
    }
  }
  if (userIndices.length < 2) return currentAnchor ?? null;

  // Walk backward across any consecutive sameSelectionAsPreviousTurn streak (up to 3 turns)
  // so the base user turn holding full selection, surroundingText, and selectionNotes stays intact.
  let anchorPos = userIndices.length - 1;
  while (anchorPos > 0 && hasSameSelectionAsPreviousTurn(messages[userIndices[anchorPos]!])) {
    anchorPos--;
  }
  const candidateIdx = userIndices[anchorPos]!;
  const existingIdx = resolveSlimAnchorIndex(messages, currentAnchor);
  if (candidateIdx <= 0 || candidateIdx <= existingIdx) return currentAnchor ?? null;

  const candidateAnchor = buildSlimAnchor(messages, candidateIdx);
  if (!candidateAnchor) return currentAnchor ?? null;

  const baselineChars = transcriptCharCount(applySlimAnchor(messages as Message[], currentAnchor));
  const candidateChars = transcriptCharCount(applySlimAnchor(messages as Message[], candidateAnchor));
  const removable = Math.max(0, baselineChars - candidateChars);
  if (removable < 600) return currentAnchor ?? null;

  const isColdIdle = typeof lastModelCallAt === "number" && lastModelCallAt > 0 && nowMs - lastModelCallAt >= COLD_CACHE_IDLE_MS;
  const isLegacyUnanchoredBloat = existingIdx < 0 && lastModelCallAt == null && removable >= LEGACY_BLOATED_CHAR_THRESHOLD;
  const hitHotCap = removable >= HOT_BAGGAGE_CHAR_CAP;

  if (!isColdIdle && !isLegacyUnanchoredBloat && !hitHotCap) {
    return currentAnchor ?? null;
  }

  return candidateAnchor;
}
