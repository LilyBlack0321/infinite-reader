import test from 'node:test'
import assert from 'node:assert/strict'
import { hexColor, pageStyle, pageWindow } from './pageStyle.ts'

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
