export interface LexicalTerm {
  term: string;
  weight: number;
  exactPhrase?: boolean;
}

export interface LexicalRow {
  id: string;
  chapter_title: string | null;
  text: string;
}

const MAX_SQL_TERMS = 8;
const MAX_SCORING_TERMS = 16;

const EN_STOPWORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "been", "by", "can", "did", "do", "does",
  "for", "from", "had", "has", "have", "he", "her", "his", "how", "in", "into", "is", "it",
  "its", "of", "on", "or", "she", "that", "the", "their", "them", "there", "these", "they",
  "this", "to", "was", "we", "were", "what", "when", "where", "which", "who", "why", "will",
  "with", "would", "you", "your", "about", "book", "chapter", "author",
]);

const CJK_STOP_SPLIT = /(?:为什么|怎么样|怎么|怎样|如何|什么|哪些|多少|是否|关于|请问|以及|或者|还是|书中|本书|作者|描写|介绍|讲述|提到|说明|评价|分析|解释|意思|含义|[的了吗呢啊吧嘛呀哇在是有和与及对把被向从而但却也都更最之其这那个些种])+/g;

const QUOTED_PHRASE = /["“「『《]([^"”」』》]{2,40})["”」』》]/g;
const LATIN_TOKEN = /[a-z0-9][a-z0-9._-]*/g;
const CJK_RUN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu;

export function normalizeQuery(query: string): string {
  return query.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

function addTerm(map: Map<string, LexicalTerm>, raw: string, weight: number, exactPhrase = false) {
  const term = raw.trim().toLowerCase();
  if (term.length < 2) return;
  const prev = map.get(term);
  if (!prev || weight > prev.weight || (exactPhrase && !prev.exactPhrase)) {
    map.set(term, {
      term,
      weight: prev ? Math.max(prev.weight, weight) : weight,
      exactPhrase: Boolean(exactPhrase || prev?.exactPhrase),
    });
  }
}

/**
 * Extract bounded, high-signal CJK + Latin lexical probe terms from a natural-language query.
 * Designed for SQLite `instr(lower(...), ?)` matching without needing an FTS5 index.
 */
export function extractLexicalTerms(query: string): LexicalTerm[] {
  const normalized = normalizeQuery(query);
  if (normalized.length < 2) return [];

  const map = new Map<string, LexicalTerm>();

  // 1. Quoted exact phrases carry the highest lexical weight.
  QUOTED_PHRASE.lastIndex = 0;
  let qm: RegExpExecArray | null;
  while ((qm = QUOTED_PHRASE.exec(normalized))) {
    const inner = qm[1]?.trim();
    if (inner && inner.length >= 2) addTerm(map, inner, 3.0, true);
  }

  // 2. Short single-token queries (e.g. a 2-4 char name or proper noun) get strong exact priority.
  const strippedCompact = normalized.replace(/[\s,，。！？!?.、：:;；"'“”‘’()（）[\]【】《》<>·—–-]+/g, "");
  if (!normalized.includes(" ") && strippedCompact.length >= 2 && strippedCompact.length <= 12) {
    if (!EN_STOPWORDS.has(strippedCompact)) {
      addTerm(map, strippedCompact, 2.4);
    }
  }

  // 3. Latin / numeric tokens (e.g. names, acronyms, ISBNs, years).
  LATIN_TOKEN.lastIndex = 0;
  let lm: RegExpExecArray | null;
  while ((lm = LATIN_TOKEN.exec(normalized))) {
    const tok = lm[0].replace(/^[._-]+|[._-]+$/g, "");
    if (tok.length < 2 || EN_STOPWORDS.has(tok)) continue;
    const lenBonus = Math.min(1.0, (tok.length - 2) * 0.12);
    addTerm(map, tok, 1.1 + lenBonus);
  }

  // 4. CJK runs: split on common question/function words, keep 2..6 char phrases + bounded n-grams for long runs.
  CJK_RUN.lastIndex = 0;
  let cm: RegExpExecArray | null;
  while ((cm = CJK_RUN.exec(normalized))) {
    const run = cm[0];
    const parts = run.split(CJK_STOP_SPLIT).filter((p) => p.length >= 2);
    const segments = parts.length > 0 ? parts : run.length >= 2 && run.length <= 8 ? [run] : [];
    for (const seg of segments) {
      const chars = Array.from(seg);
      const len = chars.length;
      if (len <= 6) {
        addTerm(map, seg, 1.4 + Math.min(1.0, (len - 2) * 0.25));
      } else {
        addTerm(map, chars.slice(0, 6).join(""), 1.8);
      }
      if (len >= 4) {
        // Overlapping 3-grams catch embedded entities inside longer continuous Chinese clauses.
        const stride = len <= 6 ? 1 : 2;
        for (let i = 0; i <= len - 3; i += stride) {
          addTerm(map, chars.slice(i, i + 3).join(""), 1.15);
        }
        addTerm(map, chars.slice(len - 3).join(""), 1.15);
        // Bounded stride-2 bigrams catch 2-char names/words inside 4..10 char unspaced clauses (e.g. "林遥早年", "鲁迅仙台学医").
        const maxBigramStart = Math.min(len - 2, 8);
        for (let i = 0; i <= maxBigramStart; i += 2) {
          addTerm(map, chars.slice(i, i + 2).join(""), 0.9);
        }
        if (len <= 10) {
          addTerm(map, chars.slice(len - 2).join(""), 0.9);
        }
      }
    }
  }

  // Fallback for queries composed solely of stopwords/short fragments (at least 2 chars).
  if (map.size === 0 && strippedCompact.length >= 2) {
    addTerm(map, strippedCompact.slice(0, 16), 1.0);
  }

  return [...map.values()]
    .sort((a, b) => {
      if (Boolean(b.exactPhrase) !== Boolean(a.exactPhrase)) return b.exactPhrase ? 1 : -1;
      if (b.weight !== a.weight) return b.weight - a.weight;
      return b.term.length - a.term.length;
    })
    .slice(0, MAX_SCORING_TERMS);
}

/** Pick top bounded terms for the SQLite `instr(...)` filter clause. */
export function selectSqlProbeTerms(terms: readonly LexicalTerm[]): LexicalTerm[] {
  return terms.slice(0, MAX_SQL_TERMS);
}

function countOccurrences(haystack: string, needle: string, cap = 12): number {
  if (!needle) return 0;
  let count = 0;
  let pos = 0;
  while (count < cap) {
    const idx = haystack.indexOf(needle, pos);
    if (idx === -1) break;
    count++;
    pos = idx + needle.length;
  }
  return count;
}

/**
 * Lightweight BM25-inspired lexical scorer run over the SQL-filtered single-book candidates.
 * Rewards rare/longer terms, distinct-term coverage, title hits, and verbatim phrase matches.
 */
export function scoreLexicalCandidate(
  row: LexicalRow,
  queryNormalized: string,
  terms: readonly LexicalTerm[],
): number {
  if (terms.length === 0) return 0;
  const textLower = row.text.toLowerCase();
  const titleLower = (row.chapter_title ?? "").toLowerCase();
  const docLen = Math.max(1, row.text.length);
  const k1 = 1.2;
  const b = 0.5;
  const avgDocLen = 900;
  const lengthNorm = 1 - b + b * (docLen / avgDocLen);

  let score = 0;
  let distinctHits = 0;

  for (const { term, weight } of terms) {
    const tf = countOccurrences(textLower, term);
    const inTitle = titleLower.length > 0 && titleLower.includes(term);
    if (tf === 0 && !inTitle) continue;
    distinctHits++;
    if (tf > 0) {
      const sat = (tf * (k1 + 1)) / (tf + k1 * lengthNorm);
      score += sat * weight;
    }
    if (inTitle) {
      score += 0.65 * weight;
    }
  }

  if (distinctHits === 0) return 0;
  if (distinctHits > 1) {
    score *= 1 + 0.15 * (distinctHits - 1);
  }
  if (queryNormalized.length >= 2 && (textLower.includes(queryNormalized) || titleLower.includes(queryNormalized))) {
    score += 2.5;
  }
  return score;
}

/**
 * Reciprocal Rank Fusion across vector and lexical ranked ID lists.
 * Chunks appearing near the top of either list enter the candidate pool; chunks in both rise to the top.
 */
export function fuseReciprocalRank(
  vectorIds: readonly string[],
  lexicalIds: readonly string[],
  k = 60,
): Array<{ id: string; score: number }> {
  const scores = new Map<string, number>();
  const firstOrder = new Map<string, number>();
  let order = 0;

  const addList = (ids: readonly string[]) => {
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i]!;
      scores.set(id, (scores.get(id) ?? 0) + 1 / (k + i + 1));
      if (!firstOrder.has(id)) firstOrder.set(id, order++);
    }
  };

  addList(vectorIds);
  addList(lexicalIds);

  return [...scores.entries()]
    .map(([id, score]) => ({ id, score }))
    .sort((a, b) => b.score - a.score || (firstOrder.get(a.id) ?? 0) - (firstOrder.get(b.id) ?? 0));
}
