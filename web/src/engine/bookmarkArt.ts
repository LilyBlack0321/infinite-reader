import { cardPolygon, cardRadius, styledDesign, type BookmarkStyle } from '../book/bookmarkStyle'

// Use the physical aspect ratio even when the texture atlas has a fixed resolution.
export function drawBookmarkArt(canvas: HTMLCanvasElement, image: HTMLImageElement, style: BookmarkStyle) {
  const g = canvas.getContext('2d')!
  const { width, height } = styledDesign(style)
  const w = canvas.width
  const h = canvas.height
  const polygon = cardPolygon(style.shape)
  g.clearRect(0, 0, w, h)
  g.save()
  g.beginPath()
  if (polygon) {
    for (const [x, y] of polygon) g.lineTo(x * w, y * h)
    g.closePath()
  } else if (style.shape === 'oval') {
    g.ellipse(w / 2, h / 2, w / 2, h / 2, 0, 0, 2 * Math.PI)
  } else {
    const r = cardRadius(style)
    g.roundRect(0, 0, w, h, { x: r * w / width, y: r * h / height })
  }
  g.clip()
  const scale = (style.fit ? Math.min : Math.max)(width / image.naturalWidth, height / image.naturalHeight)
  const iw = image.naturalWidth * scale * w / width
  const ih = image.naturalHeight * scale * h / height
  g.drawImage(image, (w - iw) / 2, (h - ih) / 2, iw, ih)
  if (style.border) {
    g.strokeStyle = 'rgba(255,246,220,0.68)'
    g.lineWidth = w * 0.036
    g.stroke()
    g.strokeStyle = 'rgba(70,45,24,0.55)'
    g.lineWidth = w * 0.018
    g.stroke()
  }
  g.restore()
}
