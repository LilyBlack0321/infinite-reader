import { desktopOffset, phonePoint, validatePoint, type LocalLink, type Novel, type Progress, type Remote } from './model.ts'

// Standalone TXT keeps its original whitespace and annotation offsets. Legado
// trims each non-empty line and inserts its configured indent before the text.
function translate(body: string, pos: number, indent: number, toCloud: boolean) {
  let raw = 0, cloud = 0
  for (const line of body.split('\n')) {
    const text = line.trim()
    if (text) {
      const first = raw + line.length - line.trimStart().length
      const [from, to, start] = toCloud ? [first, cloud + indent, cloud] : [cloud + indent, first, raw]
      if (pos <= from + text.length) return Math.max(start, to + pos - from)
      cloud += indent + text.length + 1
    }
    raw += line.length + 1
  }
  if (!toCloud && pos > Math.max(0, cloud - 1)) throw Error('云端位置超出本章，请核对段首缩进和 TXT 版本')
  return toCloud ? Math.max(0, cloud - 1) : body.length
}

function chapter(novel: Novel, p: Progress) {
  const part = novel.parts[p.durChapterIndex]
  if (!part || !p.durChapterTitle || p.durChapterTitle !== part.title)
    throw Error('两端章节序号或标题不一致，已暂停同步。请核对 TXT 版本和分章规则。')
  return part
}

// The book state and conflict checks stay in the original TXT coordinates.
// Only the boundary with WebDAV uses the pinned cloud identity and offsets.
export function fromWebDAV(novel: Novel, link: LocalLink, remote: Remote): Remote {
  const p = remote.value
  if (!p) throw Error('未找到对应的云端进度，请核对书名、作者和备份目录，或先在手机上传进度。')
  if (p.name !== link.name || p.author !== link.author) throw Error('云端书名或作者不一致')
  const part = chapter(novel, p)
  const prefix = link.titleMode === 'visible' || !part.body ? part.title.length + 1 : 0
  const pos = p.durChapterPos
  if (!Number.isSafeInteger(pos) || pos < 0) throw Error('云端章内位置无效')
  const start = !pos || pos < prefix ? 0 : part.title.length + 1 + translate(part.body, pos - prefix, link.indent, false)
  const value = { ...phonePoint(novel, part.index, start, 'visible'), durChapterTime: p.durChapterTime }
  validatePoint(novel, value, 'visible')
  return { ...remote, value, cloudPos: pos }
}

export function toWebDAV(novel: Novel, link: LocalLink, p: Progress): Progress {
  const part = chapter(novel, p)
  validatePoint(novel, p, 'visible')
  const start = desktopOffset(part, p, 'visible')
  const prefix = link.titleMode === 'visible' ? part.title.length + 1 : 0
  const pos = start <= part.title.length ? 0 : prefix + translate(part.body, start - part.title.length - 1, link.indent, true)
  return { ...p, name: link.name, author: link.author, durChapterPos: pos }
}
