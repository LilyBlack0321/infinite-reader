// Re-encode raster artwork locally. Never persist file paths, embedded metadata or external URLs.
export const ARTWORK_TYPES = 'image/png,image/jpeg,image/webp'

export async function decodeArtwork(blob: Blob) {
  const url = URL.createObjectURL(blob)
  const image = new Image()
  try {
    image.src = url
    await image.decode()
    return image
  } finally {
    URL.revokeObjectURL(url)
  }
}

export async function importArtwork(file: File, maxSide: number): Promise<Blob> {
  if (!file.size || file.size > 12 * 1024 * 1024) throw new Error('size')
  const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer())
  const header = String.fromCharCode(...bytes)
  if (!header.startsWith('\x89PNG\r\n\x1a\n') && !header.startsWith('\xff\xd8\xff') &&
    !(header.startsWith('RIFF') && header.slice(8) === 'WEBP')) throw new Error('format')
  const image = await decodeArtwork(file)
  const { naturalWidth: w, naturalHeight: h } = image
  if (!w || !h || w * h > 32_000_000) throw new Error('resolution')
  const scale = Math.min(1, maxSide / Math.max(w, h))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(w * scale))
  canvas.height = Math.max(1, Math.round(h * scale))
  canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height)
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('encode')), 'image/webp', 0.94)
  })
}
