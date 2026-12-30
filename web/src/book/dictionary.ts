import { assetUrl } from '../embed.ts'
import type { CanvasSpec } from '../../../shared/canvas.ts'
import type { TranslateResponse } from '../../../shared/translate.ts'

export const ECDICT_PACK_ID = 'ecdict-v1'
export const ECDICT_SHARD_COUNT = 128

/** Compact tuple produced by web/scripts/build-ecdict.py. */
export type RawEcdictTuple = readonly [
  phonetic?: string,
  translation?: string,
  definition?: string,
  collins?: number,
  oxford?: number,
  tag?: string,
  bnc?: number,
  frq?: number,
  exchange?: string,
  word?: string,
]

export type EcdictShard = Readonly<Record<string, RawEcdictTuple>>

export interface DictEntry {
  readonly word: string
  readonly key: string
  readonly phonetic: string
  readonly translation: string
  readonly definition: string
  readonly collins: number
  readonly oxford: boolean
  readonly tag: string
  readonly bnc: number
  readonly frq: number
  readonly exchange: string
}

export interface DictExchange {
  readonly lemma?: string
  readonly labels: readonly string[]
}

export interface DictMeaningLine {
  readonly pos: string
  readonly text: string
}

export interface DictLookupResult {
  readonly query: string
  readonly normalized: string
  readonly entry: DictEntry
  readonly lemmaEntry?: DictEntry
  readonly parts?: readonly DictEntry[]
}

const CJK_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u
const ASCII_LATIN_RE = /[A-Za-z]/g
const OUTER_PUNCT_RE = /^[\s"'“”‘’`.,;:!?()[\]{}<>—–\-…·•]+|[\s"'“”‘’`.,;:!?()[\]{}<>—–\-…·•]+$/g
const SENTENCE_PUNCT_RE = /[.!?;:]/

const TAG_LABELS: Readonly<Record<string, string>> = {
  zk: '中考',
  gk: '高考',
  ky: '考研',
  cet4: 'CET-4',
  cet6: 'CET-6',
  toefl: 'TOEFL',
  ielts: 'IELTS',
  gre: 'GRE',
}

const EXCHANGE_LABELS: Readonly<Record<string, string>> = {
  p: '过去式',
  d: '过去分词',
  i: '现在分词',
  '3': '第三人称单数',
  r: '比较级',
  t: '最高级',
  s: '复数',
}

/** Deterministic FNV-1a 32-bit hash matching web/scripts/build-ecdict.py byte-for-byte. */
export function ecdictShardKey(wordLower: string, shardCount = ECDICT_SHARD_COUNT): string {
  const bytes = new TextEncoder().encode(wordLower)
  let h = 2166136261
  for (const b of bytes) {
    h ^= b
    h = Math.imul(h, 16777619) >>> 0
  }
  return (h & (shardCount - 1)).toString(16).padStart(2, '0')
}

/** Show the dictionary/translate button ONLY when the highlighted selection is English. */
export function isEnglishSelection(raw: string | null | undefined): boolean {
  if (!raw) return false
  const text = raw.trim()
  if (text.length < 2) return false
  if (CJK_RE.test(text)) return false
  const latinMatches = text.match(ASCII_LATIN_RE)
  const latinCount = latinMatches ? latinMatches.length : 0
  if (latinCount < 2) return false
  const allLetters = text.match(/\p{Letter}/gu)
  const letterCount = allLetters ? allLetters.length : latinCount
  return latinCount / Math.max(1, letterCount) >= 0.8
}

export function cleanLookupTerm(raw: string): string {
  return raw
    .replace(/\u2019|\u2018/g, "'")
    .replace(/\s+/g, ' ')
    .replace(OUTER_PUNCT_RE, '')
    .trim()
}

/** True for 1–3 English words suitable for instant offline ECDICT lookup. */
export function isDictionaryCandidate(raw: string): boolean {
  const cleaned = cleanLookupTerm(raw)
  if (!cleaned || cleaned.length > 48) return false
  if (!isEnglishSelection(cleaned)) return false
  if (SENTENCE_PUNCT_RE.test(cleaned)) return false
  const words = cleaned.split(/\s+/).filter(Boolean)
  if (words.length < 1 || words.length > 3) return false
  if (words.length > 1 && SENTENCE_PUNCT_RE.test(raw.trim())) return false
  return true
}

export function parseExchange(exchange: string): DictExchange {
  if (!exchange) return { labels: [] }
  let lemma: string | undefined
  const labels: string[] = []
  for (const token of exchange.split('/')) {
    const colon = token.indexOf(':')
    if (colon <= 0) continue
    const code = token.slice(0, colon)
    const value = token.slice(colon + 1).trim()
    if (!value) continue
    if (code === '0') {
      lemma = value
    } else if (code in EXCHANGE_LABELS) {
      labels.push(`${EXCHANGE_LABELS[code]} ${value}`)
    }
  }
  return { ...(lemma ? { lemma } : {}), labels }
}

const WORDNET_POS_MAP: Readonly<Record<string, string>> = {
  n: 'n.',
  v: 'v.',
  a: 'adj.',
  s: 'adj.',
  r: 'adv.',
}

export function parseEntryLines(raw: string, englishPos = false): DictMeaningLine[] {
  if (!raw) return []
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const dotted = /^([a-z]{1,6}\.)\s*(.+)$/i.exec(line)
      if (dotted) return { pos: dotted[1]!.toLowerCase(), text: dotted[2]!.trim() }
      if (englishPos) {
        const bare = /^([nvasr])\s+(.+)$/.exec(line)
        if (bare) return { pos: WORDNET_POS_MAP[bare[1]!] ?? '', text: bare[2]!.trim() }
      }
      return { pos: '', text: line }
    })
}

export function formatDictTags(entry: DictEntry): string[] {
  const out: string[] = []
  if (entry.oxford) out.push('Oxford 3000')
  if (entry.tag) {
    for (const rawTag of entry.tag.split(/\s+/)) {
      const label = TAG_LABELS[rawTag.toLowerCase()]
      if (label && !out.includes(label)) out.push(label)
    }
  }
  return out
}

export function hydrateEcdictEntry(key: string, tuple: RawEcdictTuple): DictEntry {
  return {
    word: typeof tuple[9] === 'string' && tuple[9] ? tuple[9] : key,
    key,
    phonetic: typeof tuple[0] === 'string' ? tuple[0] : '',
    translation: typeof tuple[1] === 'string' ? tuple[1] : '',
    definition: typeof tuple[2] === 'string' ? tuple[2] : '',
    collins: typeof tuple[3] === 'number' ? tuple[3] : 0,
    oxford: tuple[4] === 1,
    tag: typeof tuple[5] === 'string' ? tuple[5] : '',
    bnc: typeof tuple[6] === 'number' ? tuple[6] : 0,
    frq: typeof tuple[7] === 'number' ? tuple[7] : 0,
    exchange: typeof tuple[8] === 'string' ? tuple[8] : '',
  }
}

export function formatDictEntryAsNote(result: DictLookupResult): string {
  const e = result.entry
  const head = [e.word, e.phonetic ? `/${e.phonetic}/` : ''].filter(Boolean).join(' ')
  const lines: string[] = [head]
  if (result.lemmaEntry && result.lemmaEntry.key !== e.key) {
    lines.push(`原形：${result.lemmaEntry.word}`)
  }
  if (e.translation) {
    lines.push(e.translation.replace(/\r?\n/g, '；'))
  }
  if (e.definition) {
    lines.push(e.definition.split(/\r?\n/)[0] ?? '')
  }
  return lines.filter(Boolean).join('\n')
}

export function formatTranslationAsNote(text: string, res: TranslateResponse): string {
  const lines: string[] = [res.translation]
  if (res.keyTerms?.length) {
    lines.push(res.keyTerms.map((k) => `· ${k.term}：${k.meaning}`).join('\n'))
  }
  if (res.nuance) lines.push(res.nuance)
  void text
  return lines.join('\n')
}

function clipForCanvas(text: string, max: number): string {
  const clean = text.trim()
  if (clean.length <= max) return clean
  return `${clean.slice(0, max - 1).trimEnd()}…`
}

/**
 * Compile a dictionary entry and/or AI contextual translation into a clean
 * handwritten `freeform` Excalidraw desk card (0 extra AI calls).
 */
/** Extract the DSH provider/model identifier from a `dsh:<provider>/<model>` response label. */
export function formatDshModelLabel(model: string | undefined): string | null {
  if (!model || !model.startsWith('dsh:')) return null
  return model.slice(4).trim()
}

export function buildTranslationCanvasSpec(params: {
  queryText: string
  dictResult: DictLookupResult | null
  aiResult: TranslateResponse | null
  bookTitle?: string
}): CanvasSpec {
  const { queryText, dictResult, aiResult, bookTitle } = params
  const blocks: Array<{ heading?: string; body: string }> = []

  if (dictResult) {
    const e = dictResult.entry
    const title = clipForCanvas([e.word, e.phonetic ? `/${e.phonetic}/` : ''].filter(Boolean).join(' '), 120)
    if (dictResult.parts && dictResult.parts.length > 0) {
      for (const part of dictResult.parts.slice(0, 4)) {
        const partLines = [
          part.phonetic ? `/${part.phonetic}/` : '',
          part.translation.replace(/\r?\n/g, '；'),
          part.definition
            ? parseEntryLines(part.definition, true)
                .slice(0, 2)
                .map((ln) => (ln.pos ? `${ln.pos} ${ln.text}` : ln.text))
                .join('\n')
            : '',
        ].filter(Boolean)
        if (partLines.length) {
          blocks.push({ heading: clipForCanvas(part.word, 80), body: clipForCanvas(partLines.join('\n'), 500) })
        }
      }
    } else {
      if (e.translation) {
        blocks.push({ heading: '英汉释义', body: clipForCanvas(e.translation, 500) })
      }
      if (e.definition) {
        const enBody = parseEntryLines(e.definition, true)
          .map((ln) => (ln.pos ? `${ln.pos} ${ln.text}` : ln.text))
          .join('\n')
        if (enBody) blocks.push({ heading: '简明英英', body: clipForCanvas(enBody, 500) })
      }
    }
    if (aiResult) {
      blocks.push({ heading: '语境精解', body: clipForCanvas(aiResult.translation, 500) })
      if (aiResult.keyTerms?.length) {
        blocks.push({
          heading: '关键表达',
          body: clipForCanvas(aiResult.keyTerms.map((k) => `· ${k.term}：${k.meaning}`).join('\n'), 500),
        })
      }
      if (aiResult.nuance) {
        blocks.push({ heading: '语境说明', body: clipForCanvas(aiResult.nuance, 500) })
      }
    }
    if (!blocks.length) {
      blocks.push({ body: clipForCanvas(e.word || queryText, 500) })
    }
    const metaParts: string[] = []
    if (dictResult.lemmaEntry && dictResult.lemmaEntry.key !== e.key) metaParts.push(`原形 ${dictResult.lemmaEntry.word}`)
    if (e.collins > 0) metaParts.push(`柯林斯 ${e.collins}/5`)
    const tags = formatDictTags(e)
    if (tags.length) metaParts.push(tags.join(' · '))
    if (e.bnc > 0) metaParts.push(`BNC #${e.bnc}`)
    if (e.frq > 0) metaParts.push(`COCA #${e.frq}`)
    if (!metaParts.length) metaParts.push('内置词典 · ECDICT')
    return {
      kind: 'freeform',
      title: title || clipForCanvas(queryText, 120),
      blocks,
      footer: clipForCanvas(metaParts.join(' · '), 160),
    }
  }

  const cleanQuery = queryText.replace(/\s+/g, ' ').trim()
  const title = clipForCanvas(cleanQuery.length > 36 ? `${cleanQuery.slice(0, 35).trimEnd()}…` : cleanQuery, 120)
  blocks.push({ heading: '原文', body: clipForCanvas(cleanQuery, 500) })
  if (aiResult) {
    blocks.push({ heading: '语境译文', body: clipForCanvas(aiResult.translation, 500) })
    if (aiResult.keyTerms?.length) {
      blocks.push({
        heading: '关键表达',
        body: clipForCanvas(aiResult.keyTerms.map((k) => `· ${k.term}：${k.meaning}`).join('\n'), 500),
      })
    }
    if (aiResult.nuance) {
      blocks.push({ heading: '语境说明', body: clipForCanvas(aiResult.nuance, 500) })
    }
  }
  const dshModel = formatDshModelLabel(aiResult?.model)
  const sourceLabel = dshModel !== null ? (dshModel ? `DSH · ${dshModel}` : 'DSH 本地模型') : '语境翻译'
  const footer = bookTitle ? `${sourceLabel} · ${bookTitle}` : sourceLabel
  return {
    kind: 'freeform',
    title,
    blocks,
    footer: clipForCanvas(footer, 160),
  }
}

function candidateVariants(cleaned: string): string[] {
  const lower = cleaned.toLowerCase()
  const out: string[] = []
  const push = (w: string) => {
    const k = w.trim().toLowerCase()
    if (k && !out.includes(k)) out.push(k)
  }
  push(lower)
  // Possessive stripping: larks' -> larks -> lark, cromwell's -> cromwell
  if (lower.endsWith("'s")) push(lower.slice(0, -2))
  if (lower.endsWith("'")) push(lower.slice(0, -1))
  if (lower.endsWith("s'")) push(lower.slice(0, -2))
  // Basic inflectional fallback for words missing direct inflection rows
  for (const base of [...out]) {
    if (base.length > 4 && base.endsWith('ies')) push(`${base.slice(0, -3)}y`)
    if (base.length > 4 && base.endsWith('es')) push(base.slice(0, -2))
    if (base.length > 3 && base.endsWith('s') && !base.endsWith('ss')) push(base.slice(0, -1))
    if (base.length > 5 && base.endsWith('ied')) push(`${base.slice(0, -3)}y`)
    if (base.length > 4 && base.endsWith('ed')) {
      push(base.slice(0, -2))
      push(base.slice(0, -1))
      if (base.length > 5 && base[base.length - 3] === base[base.length - 4]) push(base.slice(0, -3))
    }
    if (base.length > 5 && base.endsWith('ing')) {
      push(base.slice(0, -3))
      push(`${base.slice(0, -3)}e`)
      if (base.length > 6 && base[base.length - 4] === base[base.length - 5]) push(base.slice(0, -4))
    }
    if (base.length > 5 && base.endsWith('ly')) push(base.slice(0, -2))
    // British <-> American spelling fallbacks (e.g. gaoler/jailer, moulding/molding, centre/center)
    if (base.includes('our')) push(base.replace(/our/g, 'or'))
    if (base.includes('ise')) push(base.replace(/ise/g, 'ize'))
    if (base.includes('ould')) push(base.replace(/ould/g, 'old'))
  }
  return out
}

// ---- IndexedDB persistence for ECDICT shards + cached AI contextual translations ----
const DB_NAME = 'ir-dict-cache-v1'
const DB_VERSION = 1
const SHARD_STORE = 'shards'
const TRANS_STORE = 'translations'
const MAX_MEMORY_SHARDS = 24

const memoryShards = new Map<string, EcdictShard>()
const inFlightShards = new Map<string, Promise<EcdictShard>>()
let dbPromise: Promise<IDBDatabase | null> | null = null

function openDictDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null)
  if (!dbPromise) {
    dbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION)
        req.onupgradeneeded = () => {
          const db = req.result
          if (!db.objectStoreNames.contains(SHARD_STORE)) db.createObjectStore(SHARD_STORE)
          if (!db.objectStoreNames.contains(TRANS_STORE)) db.createObjectStore(TRANS_STORE)
        }
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => resolve(null)
        req.onblocked = () => resolve(null)
      } catch {
        resolve(null)
      }
    })
  }
  return dbPromise
}

async function idbGet<T>(storeName: string, key: string): Promise<T | undefined> {
  const db = await openDictDb()
  if (!db) return undefined
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readonly')
      const req = tx.objectStore(storeName).get(key)
      req.onsuccess = () => resolve(req.result as T | undefined)
      req.onerror = () => resolve(undefined)
    } catch {
      resolve(undefined)
    }
  })
}

async function idbPut<T>(storeName: string, key: string, value: T): Promise<void> {
  const db = await openDictDb()
  if (!db) return
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readwrite')
      tx.objectStore(storeName).put(value, key)
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
      tx.onabort = () => resolve()
    } catch {
      resolve()
    }
  })
}

function rememberMemoryShard(key: string, shard: EcdictShard): void {
  if (memoryShards.has(key)) memoryShards.delete(key)
  memoryShards.set(key, shard)
  if (memoryShards.size > MAX_MEMORY_SHARDS) {
    const oldest = memoryShards.keys().next().value
    if (oldest !== undefined) memoryShards.delete(oldest)
  }
}

export async function loadEcdictShard(key: string): Promise<EcdictShard> {
  const cachedMem = memoryShards.get(key)
  if (cachedMem) {
    rememberMemoryShard(key, cachedMem)
    return cachedMem
  }
  const pending = inFlightShards.get(key)
  if (pending) return pending
  const task = (async (): Promise<EcdictShard> => {
    const dbKey = `${ECDICT_PACK_ID}:${key}`
    const cachedIdb = await idbGet<EcdictShard>(SHARD_STORE, dbKey)
    if (cachedIdb && typeof cachedIdb === 'object') {
      rememberMemoryShard(key, cachedIdb)
      return cachedIdb
    }
    const url = assetUrl(`/dict/${ECDICT_PACK_ID}/${key}.json`)
    const res = await fetch(url, { credentials: 'same-origin' })
    if (!res.ok) throw new Error(`Dictionary shard unavailable (${res.status})`)
    const shard = (await res.json()) as EcdictShard
    rememberMemoryShard(key, shard)
    void idbPut(SHARD_STORE, dbKey, shard)
    return shard
  })().finally(() => {
    inFlightShards.delete(key)
  })
  inFlightShards.set(key, task)
  return task
}

export type ShardLoader = (shardKey: string) => Promise<EcdictShard>

async function lookupWordDirect(wordLower: string, loader: ShardLoader): Promise<DictEntry | null> {
  const shard = await loader(ecdictShardKey(wordLower))
  const tuple = shard[wordLower]
  if (!tuple) return null
  return hydrateEcdictEntry(wordLower, tuple)
}

/**
 * Look up an English word or short expression in the sharded offline ECDICT pack.
 * Resolves inflections, possessives, British variants, and lemma references automatically.
 */
export async function lookupEcdict(rawText: string, loader: ShardLoader = loadEcdictShard): Promise<DictLookupResult | null> {
  const cleaned = cleanLookupTerm(rawText)
  if (!cleaned || !isDictionaryCandidate(cleaned)) return null
  const variants = candidateVariants(cleaned)

  for (const variant of variants) {
    const entry = await lookupWordDirect(variant, loader)
    if (!entry) continue
    let lemmaEntry: DictEntry | undefined
    const parsedEx = parseExchange(entry.exchange)
    if (parsedEx.lemma && parsedEx.lemma.toLowerCase() !== entry.key) {
      try {
        const found = await lookupWordDirect(parsedEx.lemma.toLowerCase(), loader)
        if (found) lemmaEntry = found
      } catch {
        /* Keep primary entry even if secondary lemma shard fails offline. */
      }
    }
    return { query: rawText.trim(), normalized: cleaned, entry, ...(lemmaEntry ? { lemmaEntry } : {}) }
  }

  // Hyphenated compound fallback (e.g. "half-made" -> look up "half" + "made").
  if (cleaned.includes('-') && !cleaned.includes(' ')) {
    const segments = cleaned.split('-').map((s) => s.trim()).filter((s) => s.length >= 2)
    if (segments.length >= 2 && segments.length <= 3) {
      const parts: DictEntry[] = []
      for (const seg of segments) {
        const segVars = candidateVariants(seg)
        for (const v of segVars) {
          const hit = await lookupWordDirect(v, loader)
          if (hit) {
            parts.push(hit)
            break
          }
        }
      }
      if (parts.length > 0) {
        return { query: rawText.trim(), normalized: cleaned, entry: parts[0]!, parts }
      }
    }
  }

  return null
}

function translationCacheKey(text: string, context: string | undefined, mode: string, targetLang: string): string {
  const raw = `${targetLang}|${mode}|${text.trim()}|${(context ?? '').trim().slice(0, 400)}`
  let h = 2166136261
  for (const b of new TextEncoder().encode(raw)) {
    h ^= b
    h = Math.imul(h, 16777619) >>> 0
  }
  return `${h.toString(16).padStart(8, '0')}:${raw.length}`
}

export async function getCachedTranslation(
  text: string,
  context: string | undefined,
  mode: string,
  targetLang = 'zh-CN',
): Promise<TranslateResponse | null> {
  const key = translationCacheKey(text, context, mode, targetLang)
  const hit = await idbGet<TranslateResponse>(TRANS_STORE, key)
  return hit ? { ...hit, cached: true } : null
}

export async function putCachedTranslation(
  text: string,
  context: string | undefined,
  mode: string,
  value: TranslateResponse,
  targetLang = 'zh-CN',
): Promise<void> {
  const key = translationCacheKey(text, context, mode, targetLang)
  await idbPut(TRANS_STORE, key, { ...value, cached: false })
}
