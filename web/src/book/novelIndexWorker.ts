import { setLocale } from '../i18n/runtime.ts'
import { blocksFor } from '../md3/model.ts'
import { selectFontAssets } from './fontCatalog.ts'
import { createFontDownloadCache } from './fontDownloads.ts'
import { paginate } from './layout.ts'
import type { IndexTask, IndexBatch } from './novelIndex.ts'

const scope = self as unknown as {
  fonts: FontFaceSet
  onmessage: (event: MessageEvent<IndexTask>) => void
  postMessage: (data: IndexBatch | { error: true }) => void
}

async function build({ fonts, parts, notes, config, locale }: IndexTask) {
  setLocale(locale)
  const codes = new Set<number>()
  const include = (text: string) => {
    for (const c of text) codes.add(c.codePointAt(0)!)
  }
  include('0123456789 笔记·续写下你的想法…Note continued Write your thoughts')
  for (const part of parts) {
    include(part.title)
    include(part.body)
  }
  for (const group of notes.values()) for (const { note } of group) if (note) {
    include(note.text)
    for (const tag of note.tags ?? []) include(tag)
  }
  const load = createFontDownloadCache<IndexTask['fonts'][number]>(async (_key, f) => {
    const face = new FontFace(f.family ?? 'EB Garamond Variable', 'url(' + f.url + ')',
      { weight: f.weight ?? '400 800', style: f.style, unicodeRange: f.range })
    scope.fonts.add(await face.load())
  }, 6)
  await Promise.all(selectFontAssets(fonts, codes)
    .map(f => load((f.family ?? '') + '|' + f.url, f)))

  let rows: Uint32Array[] = []
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    const chapter = { index: 0, href: '', title: part.title, blocks: blocksFor(part),
      textLength: part.title.length + (part.body ? 1 + part.body.length : 0) }
    const localNotes = notes.get(i)?.map(a => ({ ...a, locator: { ...a.locator, chapter: 0 } }))
    const pag = await paginate({
      meta: { title: '', author: '', format: 'txt', language: 'zh-CN' },
      chapters: [chapter], toc: [], getImage: async () => null,
    }, config, undefined, localNotes)
    rows.push(Uint32Array.from(pag.pages.filter(p => !p.special), p => p.start))
    const done = i + 1 === parts.length
    if (rows.length === 32 || done) {
      scope.postMessage({ first: i + 1 - rows.length, rows, done })
      rows = []
    }
  }
}

scope.onmessage = e => { void build(e.data).catch(() => scope.postMessage({ error: true })) }
