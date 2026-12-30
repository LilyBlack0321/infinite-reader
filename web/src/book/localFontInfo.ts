import type { LocalFontId } from './fontCatalog.ts'

export const FONT_ACCEPT = '.ttf,.otf,.woff,.woff2'
export const MAX_FONT_SIZE = 64 * 1024 * 1024

export type FontInfo = {
  id: LocalFontId
  name: string
  original: string
  format: string
  size: number
}
export type LocalFace = { info: FontInfo; blob: Blob }
export interface SystemFace {
  family: string
  fullName: string
  postscriptName: string
  style: string
  blob(): Promise<Blob>
}

export function groupFaces(faces: SystemFace[], search: string) {
  const groups = new Map<string, SystemFace[]>()
  const q = search.trim().toLowerCase()
  for (const f of faces) {
    if (q && ![f.family, f.fullName, f.postscriptName, f.style].some(s => s.toLowerCase().includes(q))) continue
    const group = groups.get(f.family) ?? []
    group.push(f)
    groups.set(f.family, group)
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b))
}

export function fontFormat(bytes: ArrayBuffer) {
  if (bytes.byteLength < 12 || bytes.byteLength > MAX_FONT_SIZE) return
  switch (new DataView(bytes).getUint32(0)) {
    case 0x74727565:
    case 0x00010000: return 'TTF'
    case 0x4f54544f: return 'OTF'
    case 0x774f4646: return 'WOFF'
    case 0x774f4632: return 'WOFF2'
  }
}

// Use the SFNT full name (name ID 4) when present. Compressed web fonts
// keep the file label. Never use an untrusted display name as CSS.
export function fontLabel(bytes: ArrayBuffer, fallback: string) {
  const view = new DataView(bytes)
  const format = fontFormat(bytes)
  if (format !== 'TTF' && format !== 'OTF') return fallback
  const n = view.getUint16(4)
  if (12 + 16 * n > bytes.byteLength) return fallback
  for (let i = 12; i < 12 + 16 * n; i += 16) {
    if (view.getUint32(i) !== 0x6e616d65) continue
    const start = view.getUint32(i + 8), end = start + view.getUint32(i + 12)
    if (start + 6 > end || end > bytes.byteLength) break
    const count = view.getUint16(start + 2)
    const strings = start + view.getUint16(start + 4)
    if (start + 6 + count * 12 > strings || strings > end) break
    for (let j = start + 6; j < start + 6 + count * 12; j += 12) {
      const platform = view.getUint16(j)
      if ((platform !== 0 && platform !== 3) || view.getUint16(j + 6) !== 4) continue
      const length = view.getUint16(j + 8), at = strings + view.getUint16(j + 10)
      if (!length || length > 256 || length % 2 || at + length > end) continue
      const name = new TextDecoder('utf-16be').decode(new Uint8Array(bytes, at, length)).trim()
      if (name && !/[\p{C}\uFFFD]/u.test(name)) return name
    }
    break
  }
  return fallback
}
