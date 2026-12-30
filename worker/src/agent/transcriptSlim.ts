import type { Message } from "@earendil-works/pi-ai";

/**
 * After >= 25 minutes of inactivity in a book thread, DeepSeek's opportunistic KV prefix cache
 * is either already evicted or close to eviction. Advancing the slimming checkpoint before
 * Call 1 of a resumed session avoids re-prefilling tens of thousands of uncached historical
 * toolResult chunk dumps (50x price penalty), then locks the new prefix for hot follow-ups.
 */
export const COLD_CACHE_IDLE_MS = 25 * 60 * 1000;

/** Safety cap during nonstop marathon sessions so un-slimmed raw tool JSON never balloons to 120K. */
export const HOT_BAGGAGE_CHAR_CAP = 36_000;

/** One-time migration threshold for pre-existing bloated DO threads that have no slim checkpoint yet. */
export const LEGACY_BLOATED_CHAR_THRESHOLD = 8_000;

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
  let end = max;
  const code = raw.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end--;
  return `${raw.slice(0, end).trimEnd()}…`;
}

/** Deterministic slimming of a single historical user prompt JSON message prior to the checkpoint. */
function slimUserMessage(message: Message): Message {
  if (message.role !== "user" || typeof message.content !== "string" || !message.content.startsWith("{")) {
    return message;
  }
  try {
    const parsed = JSON.parse(message.content) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || typeof parsed.question !== "string") {
      return message;
    }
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
  } catch {
    return message;
  }
}

function hasSameSelectionAsPreviousTurn(message: Message | undefined): boolean {
  if (!message || message.role !== "user" || typeof message.content !== "string" || !message.content.startsWith("{")) {
    return false;
  }
  try {
    const parsed = JSON.parse(message.content) as Record<string, unknown>;
    return parsed?.sameSelectionAsPreviousTurn === true;
  } catch {
    return false;
  }
}

/**
 * Deterministic slimming of a historical toolResult message prior to the checkpoint.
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
  if (message.role === "user") {
    return typeof message.content === "string"
      ? message.content.length
      : message.content.reduce((sum, b) => sum + (b.type === "text" ? b.text.length : 0), 0);
  }
  if (message.role === "toolResult") {
    return message.content.reduce((sum, b) => sum + (b.type === "text" ? b.text.length : 0), 0);
  }
  return 0;
}

/** Count how many characters would actually be saved by slimming `messages`. */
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

/** Pure, deterministic prefix slimming for all messages strictly before `anchor`. */
export function applySlimAnchor(messages: Message[], anchor: SlimAnchor | null | undefined): Message[] {
  const boundaryIdx = resolveSlimAnchorIndex(messages, anchor);
  if (boundaryIdx <= 0) return messages;
  let changed = false;
  const prefix = messages.slice(0, boundaryIdx).map((m) => {
    const s = slimSingleMessage(m);
    if (s !== m) changed = true;
    return s;
  });
  return changed ? [...prefix, ...messages.slice(boundaryIdx)] : messages;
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
    if (messages[i]!.role === "user" && typeof messages[i]!.content === "string" && (messages[i]!.content as string).startsWith("{")) {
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

  const unslimmedSlice = messages.slice(Math.max(0, existingIdx), candidateIdx);
  const removable = removableBaggageChars(unslimmedSlice);
  if (removable < 800) return currentAnchor ?? null;

  const isColdIdle = typeof lastModelCallAt === "number" && lastModelCallAt > 0 && nowMs - lastModelCallAt >= COLD_CACHE_IDLE_MS;
  const isLegacyUnanchoredBloat = existingIdx < 0 && lastModelCallAt == null && removable >= LEGACY_BLOATED_CHAR_THRESHOLD;
  const hitHotCap = removable >= HOT_BAGGAGE_CHAR_CAP;

  if (!isColdIdle && !isLegacyUnanchoredBloat && !hitHotCap) {
    return currentAnchor ?? null;
  }

  return buildSlimAnchor(messages, candidateIdx) ?? (currentAnchor ?? null);
}
