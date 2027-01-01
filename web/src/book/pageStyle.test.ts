import test from 'node:test'
import assert from 'node:assert/strict'
import { cropAfterDrag, hexColor, pageStyle, pageWindow, paperFrame, suggestedTextColor } from './pageStyle.ts'

test('invalid or missing paper preferences preserve stock paper', () => {
  assert.equal(pageStyle().mode, 'preset')
  assert.equal(pageStyle().ink, null)
  assert.equal(pageStyle({ color: 'url(x)' }).color, '#f3e7d3')
  assert.equal(pageStyle({ ink: 'red', zoom: -2 }).ink, null)
  assert.equal(pageStyle({ zoom: -2 }).zoom, 100)
  assert.equal(pageStyle({ opacity: 300 }).opacity, 100)
  assert.equal(pageStyle({ grain: NaN }).grain, 100)
  assert.equal(hexColor('#1B1b21'), true)
  assert.equal(hexColor('#11111111'), false)
})

test('cover crop preserves the aspect ratio and stays inside the source', () => {
  for (const aspect of [0.5, 1, 1.5]) for (const source of [0.25, 1, 3]) {
    for (const zoom of [100, 400]) for (const x of [0, 50, 100]) {
      const [w, h, u, v] = pageWindow(aspect, source, pageStyle({ zoom, x, y: x }))
      assert.ok(Math.abs(w / h * source - aspect) < 1e-8)
      assert.ok(u >= 0 && v >= 0 && w + u <= 1.000001 && h + v <= 1.000001)
    }
  }
  assert.deepEqual(pageWindow(1, 2, pageStyle({ x: 100 })), [0.5, 1, 0.5, 0])
  assert.deepEqual(pageWindow(1, 0.5, pageStyle({ y: 0 })), [1, 0.5, 0, 0.5])
  assert.deepEqual(pageWindow(1, 1, pageStyle({ tile: true })), [2, 2, -0.5, -0.5])
})

test('one crop spans the spread and both leaves sample exactly the same gutter', () => {
  for (const page of [0.55, 0.7, 1.1]) for (const image of [0.5, 1.4, 16 / 9, 3]) {
    for (const zoom of [100, 250, 400]) for (const x of [0, 40, 100]) {
      const style = pageStyle({ spread: true, zoom, x, y: 100 - x })
      const f = paperFrame(page, image, style, false)
      assert.equal(f.spread, true)
      assert.equal(f.x + f.leafWidth, f.x + f.shift)
      assert.equal(f.shift + f.leafWidth, f.width)
      assert.ok(Math.abs((f.leafWidth / f.height) * image - page) < 1e-8)
      assert.ok(f.x >= 0 && f.y >= 0 && f.x + f.width <= 1.000001 && f.y + f.height <= 1.000001)
    }
  }
})

test('auto chooses landscape, preserving existing, tiled and single-sheet layouts', () => {
  const auto = pageStyle({ spread: 'auto' })
  assert.equal(paperFrame(0.7, 1.6, auto, false).spread, true)
  assert.equal(paperFrame(0.7, 0.6, auto, false).spread, false)
  assert.equal(paperFrame(0.7, 1.6, pageStyle(), false).shift, 0)
  const single = paperFrame(0.7, 1.6, auto, true)
  assert.equal(single.paired, true)
  assert.equal(single.shift, 0)
  assert.equal(single.aspect, 0.7)
  const tiled = paperFrame(0.7, 1.6, { ...auto, tile: true }, false)
  assert.equal(tiled.paired, false)
  assert.equal(tiled.leafWidth, 2)
  assert.equal(tiled.shift, 0)
})

test('dragging a preview follows the image, clamping at source edges', () => {
  assert.equal(cropAfterDrag(50, 0.1, 0.5), 40)
  assert.equal(cropAfterDrag(50, -0.1, 0.5), 60)
  assert.equal(cropAfterDrag(50, 1, 0.9), 0)
  assert.equal(cropAfterDrag(50, -1, 0.9), 100)
  assert.equal(cropAfterDrag(40, 0.7, 1), 40)
})

test('font color is independent of paper mode and can be reset without losing the crop', () => {
  for (const mode of ['preset', 'color', 'image'] as const) {
    const style = pageStyle({ mode, preset: 'mint', ink: '#F8eFc0', x: 24, spread: true })
    assert.equal(style.ink, '#F8eFc0')
    assert.equal(style.preset, 'mint')
    assert.deepEqual(pageStyle({ ...style, ink: null }), { ...style, ink: null })
  }
  assert.equal(pageStyle().preset, null)
  assert.equal(pageStyle({ ink: '#ffffff00' }).ink, null)
})

test('low contrast suggestions respect relative luminance and never override a legible choice', () => {
  assert.equal(suggestedTextColor('#151619', '#241c15'), '#ffffff')
  assert.equal(suggestedTextColor('#f3e7d3', '#fffefe'), '#000000')
  assert.equal(suggestedTextColor('#ffffff', '#767676'), null)
  assert.equal(suggestedTextColor('#ffffff', '#777777'), '#000000')
  assert.equal(suggestedTextColor('#103829', '#f5e8c9'), null)
})
