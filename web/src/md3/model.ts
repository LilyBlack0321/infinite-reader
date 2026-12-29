import type { Block, BookMeta, Chapter, ParsedBook } from '../book/types.ts'

export const MIME = 'application/vnd.infinite-reader.md3+json'
export type Identity = { name: string; author: string }
export type Progress = Identity & {
  durChapterIndex: number
  durChapterPos: number
  durChapterTitle: string | null
  durChapterTime: number
}
export type PhoneBook = Progress & { bookUrl: string; type: number; origin: string; originName: string; totalChapterNum: number; customCoverUrl?: string; coverUrl?: string }
export type Entry = { index: number; title: string; isVolume: boolean; start?: number; end?: number }
export type Part = Entry & { body: string }
export type Novel = Identity & { version: 1; bookUrl?: string; initial: Progress; parts: Part[] }
export type WindowJoin = { chapter: number; edge: 'first' | 'last'; direction: 1 | -1 }
export type WindowedBook = { novel: Novel; first: number; last: number; join?: WindowJoin }
export type TitleMode = 'visible' | 'hidden'
export type Remote = { value: Progress | null; version: string; cloudPos?: number; transport?: 'lan' | 'dav' }
export type LocalLink = Identity & { indent: number; titleMode: TitleMode }
export type RecordState = {
  mode: TitleMode
  point: Progress
  binding?: string
  localLink?: LocalLink
  base?: Remote
  dirty?: boolean
  history: Progress[]
}

export function sourceMatches(book: BookMeta, name: string, author: string) {
  return !!book.md3Url && (book.md3Source?.name ?? book.title) === name &&
    (book.md3Source?.author ?? book.author) === author
}

export function isTxt(book: PhoneBook) {
  if (!book || typeof book.bookUrl !== 'string' || !book.bookUrl || typeof book.name !== 'string' ||
    !book.name || (book.author != null && typeof book.author !== 'string') || typeof book.originName !== 'string') return false
  const local = book.type ? Number.isInteger(book.type) && (book.type & 256) !== 0 :
    book.origin === 'loc_book' || (typeof book.origin === 'string' && book.origin.startsWith('webDav::'))
  return local && /\.txt$/i.test(book.originName)
}

export function catalog(input: (Entry & { bookUrl?: string })[], bookUrl?: string): Entry[] {
  if (!Array.isArray(input) || !input.length) throw Error('手机目录为空')
  return input.map(({ index, title, isVolume, start, end, bookUrl: source }, i) => {
    if (bookUrl && source && source !== bookUrl) throw Error('手机返回了其他书籍的目录，请重新读取书架')
    if (index !== i || typeof title !== 'string') throw Error('手机目录序号异常，请先在手机上检查目录')
    return { index, title, isVolume: !!isVolume, start, end }
  })
}

export function sameEntry(a: Entry, b?: Entry) {
  return !!b && a.index === b.index && a.title === b.title && a.isVolume === b.isVolume && a.start === b.start && a.end === b.end
}

export function chapterText(data: unknown) {
  if (typeof data !== 'string') throw Error('此版本的正文接口没有返回阅读 3.0 的纯文本格式')
  if (data.trimStart().startsWith('获取本地书籍内容失败')) throw Error('手机读取本章失败，请检查源文件')
  return data
}

export function position(book: Identity, chapter: Entry, offset: number, time = Date.now()): Progress {
  return { name: book.name, author: book.author, durChapterIndex: chapter.index, durChapterTitle: chapter.title,
    durChapterPos: offset, durChapterTime: time }
}

export function compare(a: Progress, b: Progress) {
  return a.durChapterIndex - b.durChapterIndex || a.durChapterPos - b.durChapterPos
}

// Legado uses UTF-16 positions. The Web API excludes the title and
// already contains the phone's paragraph indentation and line separators.
function prefix(ch: Part, mode: TitleMode) {
  return mode === 'hidden' && !ch.isVolume && ch.body ? 0 : ch.title.length + 1
}

export function bodyOffset(ch: Part, point: Progress, mode: TitleMode) {
  let offset = Math.max(0, point.durChapterPos - prefix(ch, mode))
  // Max's "保留空行" exports empty paragraphs but its Android layout gives
  // them height and zero characters. Keep the original text for annotations.
  for (const gap of ch.body.matchAll(/\n{2,}/g)) {
    if (gap.index >= offset) break
    offset += gap[0].length - 1
  }
  return offset
}

function phoneOffset(body: string, start: number) {
  let offset = start
  for (const gap of body.matchAll(/\n{2,}/g)) {
    if (gap.index >= start) break
    offset -= Math.min(gap[0].length, start - gap.index) - 1
  }
  return offset
}

export function validatePoint(novel: Novel, point: Progress, mode: TitleMode) {
  const ch = novel.parts[point.durChapterIndex]
  if (novel.name !== point.name || novel.author !== point.author) throw Error('书名或作者不匹配')
  if (!ch || (point.durChapterTitle && point.durChapterTitle !== ch.title))
    throw Error('章节和手机目录不同，请检查标题替换规则或更新书籍')
  if (/\n|<img\b|<usehtml>|\[newpage\]/i.test(ch.title) || /<img\b|<usehtml>|\[newpage\]/i.test(ch.body))
    throw Error('分段标题或特殊排版无法确认位置，本章只在本地阅读')
  const n = bodyOffset(ch, point, mode)
  if (!Number.isSafeInteger(point.durChapterPos) || point.durChapterPos < 0 || n > ch.body.length ||
    (n > 0 && /[\uD800-\uDBFF]/.test(ch.body[n - 1]) && /[\uDC00-\uDFFF]/.test(ch.body[n])))
    throw Error('章内位置无效，请检查标题设置和正文版本')
}

export function snippet(novel: Novel, point: Progress, mode: TitleMode) {
  const ch = novel.parts[point.durChapterIndex]
  if (!ch) return null
  const offset = bodyOffset(ch, point, mode)
  return ch.body.slice(Math.max(0, offset - 16), offset) + ' ▏' + ch.body.slice(offset, offset + 42)
}

// Desktop chapters always render a heading. Its coordinates are stable when
// the user switches the phone setting, so existing annotations keep working.
export function desktopOffset(ch: Part, point: Progress, mode: TitleMode) {
  if (!point.durChapterPos) return 0
  const front = prefix(ch, mode)
  if (point.durChapterPos < front) return point.durChapterPos
  return ch.title.length + 1 + bodyOffset(ch, point, mode)
}

export function phonePoint(novel: Novel, index: number, start: number, mode: TitleMode): Progress {
  const ch = novel.parts[index]
  const offset = start <= ch.title.length ? 0 : phoneOffset(ch.body, start - ch.title.length - 1) + prefix(ch, mode)
  return position(novel, ch, offset)
}

export function blocksFor(part: Part): Block[] {
  let start = 0
  return [part.title, ...(part.body ? part.body.split('\n') : [])].map((text, i) => {
    // Layout skips leading whitespace visually. Keep it in the source
    // coordinates and enable the reader's paragraph indent when present.
    const block: Block = { kind: i ? 'p' : 'h1', text, start, runs: [{ text }], noIndent: !/^\s/.test(text) }
    start += text.length + 1
    return block
  })
}

// A short fan fits in the three sheets already painted on each side.
export const NOVEL_EDGE_FAN = 3
export type NovelTurn = { direction: 1 | -1; count: number }

// Keep the full TOC, but start the working set at the requested chapter
// instead of paginating a large, fixed batch before showing its first page.
// A backwards boundary needs the extra pages on the other side.
export function parseNovel(novel: Novel, focus: number, join?: WindowJoin, previous?: ParsedBook,
  turn?: NovelTurn & { counts?: Uint32Array }): ParsedBook {
  const { name, author, parts } = novel
  if (novel.version !== 1 || !parts[focus]) throw Error('本地书籍损坏，请重新导入')
  let first = 0, last = parts.length - 1
  if (parts.length > 32 || parts.reduce((n, p) => n + p.body.length + p.title.length, 0) > 32000) {
    const dir = join?.direction ?? 1
    let end = focus, size = parts[focus].body.length
    while (Math.abs(end - focus) < 11 && parts[end + dir]) {
      const next = parts[end + dir]
      size += next.body.length + next.title.length
      if (size > 6000) break
      end += dir
    }
    // Both sides need a real facing page, even at a chapter boundary.
    first = Math.max(0, Math.min(end, focus) - 1)
    last = Math.min(parts.length - 1, Math.max(end, focus) + 1)
    if (turn) {
      // Leave a resting face underneath the moving sheets, even for
      // one-page chapters. Leave ordinary seeks and read-ahead unchanged.
      let faces = 0, extra = 0
      for (let i = focus - turn.direction; parts[i] && faces < 2 * turn.count + 1; i -= turn.direction) {
        if (i < first || i > last) {
          extra += parts[i].body.length
          if (extra > 6000) break
        }
        first = Math.min(first, i)
        last = Math.max(last, i)
        faces += turn.counts?.[i] || 1
      }
    }
  }
  // Reuse the catalogue only within this open book, never after reimport.
  // Drop departed blocks without mutating the old on-screen snapshot.
  const prior = previous?.md3?.novel === novel ? previous : undefined
  const chapters: Chapter[] = prior ? prior.chapters.slice() : parts.map(part => ({
    index: part.index, title: part.title, href: 'md3/' + part.index, blocks: [],
    textLength: part.title.length + (part.body ? part.body.length + 1 : 0),
  }))
  if (prior?.md3) for (let i = prior.md3.first; i <= prior.md3.last; i++) {
    if (i < first || i > last) chapters[i] = { ...chapters[i], blocks: [] }
  }
  for (let i = first; i <= last; i++) {
    if (!chapters[i].blocks.length) chapters[i] = { ...chapters[i], blocks: blocksFor(parts[i]) }
  }
  return {
    meta: { title: name, author, language: 'zh-CN', format: 'txt' },
    chapters, toc: prior?.toc ?? parts.map(({ index, title }) => ({ chapter: index, title, level: 0 })),
    md3: { novel, first, last, join }, getImage: async () => null,
  }
}

// Only replace the window if the next spread would expose the artificial
// endpapers. If one page remains, include it in the incoming spread.
export function windowTurn(book: WindowedBook, firstPage: number, lastPage: number,
  turned: number, single: boolean, direction: 1 | -1): WindowJoin | undefined {
  const { first, last, novel } = book
  if (direction > 0 && last + 1 < novel.parts.length) {
    const next = single ? turned + 1 : 2 * turned + 1
    if (!single && next === lastPage) return { chapter: last, edge: 'last', direction }
    if (next > lastPage) return { chapter: last + 1, edge: 'first', direction }
  }
  if (direction < 0 && first > 0) {
    const prev = single ? turned - 1 : 2 * turned - 2
    if (!single && prev === firstPage) return { chapter: first, edge: 'first', direction }
    if (prev < firstPage) return { chapter: first - 1, edge: 'last', direction }
  }
}

/** Map a point across the exposed stack to the whole novel, even outside the
 * paginated window. The nearest hidden page bounds each side of the spread. */
export function novelEdgeTarget(novel: Novel, direction: 1 | -1, fraction: number,
  nearest: { chapter: number; start: number; end: number }) {
  const { parts } = novel
  const length = (part: Part) => part.title.length + (part.body ? 1 + part.body.length : 0)
  const part = parts[nearest.chapter]
  const limit = direction < 0 ? Math.max(nearest.start, nearest.end - 1) : nearest.start
  const boundary = nearest.chapter + Math.min(limit, length(part) - 1) / Math.max(1, length(part))
  const at = direction < 0 ? fraction * boundary : boundary + fraction * (parts.length - boundary)
  const chapter = Math.min(parts.length - 1, Math.floor(at))
  const target = parts[chapter]
  let start = Math.min(Math.max(0, length(target) - 1), Math.floor((at - chapter) * length(target) + 1e-7))
  const inBody = start - target.title.length - 1
  if (inBody > 0 && /[\uDC00-\uDFFF]/.test(target.body[inBody])) start--
  return { chapter, start, percent: Math.round(100 * at / parts.length) }
}

export function decision(state: RecordState, remote: Remote) {
  const { point, base, dirty } = state
  if (!remote.value) {
    if (base?.value) return 'conflict'
    return dirty && base ? 'upload' : 'empty'
  }
  const delta = compare(point, remote.value)
  if (!delta) return 'same'
  if (base?.value && compare(remote.value, base.value) < 0) return 'conflict'
  if (dirty && base?.version !== remote.version && (!base?.value || compare(base.value, remote.value))) return 'conflict'
  if (delta < 0) return dirty ? 'backward' : 'download'
  return dirty && base ? 'upload' : 'local'
}

export function remember(state: RecordState, point: Progress) {
  return [point, ...state.history.filter(item => compare(item, point) !== 0)].slice(0, 8)
}
