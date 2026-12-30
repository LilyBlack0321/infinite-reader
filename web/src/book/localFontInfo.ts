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

const FVAR = 0x66766172

// WOFF2 table directory, before the compressed stream. The browser decodes
// the axes and clamps requested weights to the font's actual design space.
function woff2Variations(view: DataView) {
  let at = 48
  const count = view.getUint16(12)
  for (let i = 0; i < count && at < view.byteLength; i++) {
    const flags = view.getUint8(at++), tag = flags & 63
    if (tag === 47) return true // fvar in the WOFF2 known tag table
    if (tag === 63) {
      if (at + 4 > view.byteLength) return false
      if (view.getUint32(at) === FVAR) return true
      at += 4
    }
    // glyf and loca use transform version 3 for the null transform.
    const transformed = (flags >> 6) !== (tag === 10 || tag === 11 ? 3 : 0)
    for (let lengths = transformed ? 2 : 1; lengths; lengths--) {
      for (let n = 0; ; n++) {
        if (n === 5 || at >= view.byteLength) return false
        if (!(view.getUint8(at++) & 128)) break
      }
    }
  }
  return false
}

/** Preserve native bold synthesis for static faces. Declaring a single
 * weight on a variable face would silently pin all body text to 400. */
export function localFontWeight(bytes: ArrayBuffer): string {
  const format = fontFormat(bytes)
  if (!format || bytes.byteLength < 14) return '400'
  const v = new DataView(bytes)
  if (format === 'WOFF2') return woff2Variations(v) ? '100 900' : '400'
  const woff = format === 'WOFF'
  const count = v.getUint16(woff ? 12 : 4), stride = woff ? 20 : 16
  let at = woff ? 44 : 12
  if (at + stride * count > bytes.byteLength) return '400'
  for (let i = 0; i < count; i++, at += stride) {
    if (v.getUint32(at) !== FVAR) continue
    const length = v.getUint32(at + 12)
    if (woff && v.getUint32(at + 8) !== length) return '100 900'
    const base = v.getUint32(at + (woff ? 4 : 8))
    if (length < 16 || base + length > bytes.byteLength) break
    const start = v.getUint16(base + 4), axes = v.getUint16(base + 8), size = v.getUint16(base + 10)
    if (start < 16 || size < 20 || start + size * axes > length) break
    for (let j = 0; j < axes; j++) {
      const axis = base + start + j * size
      if (v.getUint32(axis) !== 0x77676874) continue // wght
      const min = v.getInt32(axis + 4) / 65536, max = v.getInt32(axis + 12) / 65536
      if (min >= 1 && min < max && max <= 1000) return min + ' ' + max
    }
    break
  }
  return '400'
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
