import assert from 'node:assert/strict'
import test from 'node:test'
import { readerWheelIntent, restoredBookView, WheelPageGesture } from './viewGestures.ts'

test('desktop view preserves pan and zoom and ignores invalid or off-desk saves', () => {
  const restore = (v: unknown) => restoredBookView(v, { W: 6.4, H: 9.2 }, 12, 1.5)
  const view = { x: -3.2, y: 1.68, zoom: 2.45 }
  assert.deepEqual(restore(view), view)
  for (const bad of [null, {}, { zoom: 0 }, { ...view, x: '1' }, { ...view, zoom: 8 },
    { ...view, y: NaN }, { ...view, x: 30 }, { ...view, y: -20 }]) assert.equal(restore(bad), undefined)
})

const viewport = { clientWidth: 1400, clientHeight: 900 }
const event = { deltaMode: 0, deltaX: 12, deltaY: 80, ctrlKey: false, metaKey: false }
test('Mac scrolling preserves both axes even for fast scroll bursts', () => {
  assert.deepEqual(readerWheelIntent(event, viewport, 'MacIntel'), { kind: 'pan', x: 12, y: 80 })
  assert.deepEqual(readerWheelIntent({ ...event, deltaY: 700 }, viewport, 'MacIntel'), { kind: 'pan', x: 12, y: 700 })
  assert.deepEqual(readerWheelIntent({ ...event, deltaMode: 1 }, viewport, 'MacIntel'), { kind: 'pan', x: 192, y: 1280 })
})
test('non-Mac wheels and explicit pinch/modifiers retain gentle bounded zoom', () => {
  for (const platform of ['Win32', 'MacIntel'] as const) {
    for (const modifier of ['ctrlKey', 'metaKey'] as const) {
      const result = readerWheelIntent({ ...event, deltaY: -10000, [modifier]: true }, viewport, platform)
      assert.equal(result.kind, 'zoom')
      if (result.kind === 'zoom') assert.ok(result.factor > 1 && result.factor < 1.13)
    }
  }
  assert.equal(readerWheelIntent(event, viewport, 'Win32').kind, 'zoom')
})

test('turn mode leaves Ctrl and Command wheel zoom available even without a visible toolbar', () => {
  for (const platform of ['Win32', 'MacIntel']) {
    assert.equal(readerWheelIntent(event, viewport, platform, 'turn').kind, 'turn')
    assert.equal(readerWheelIntent(event, viewport, platform, 'zoom').kind, 'zoom')
    for (const modifier of ['ctrlKey', 'metaKey']) {
      assert.equal(readerWheelIntent({ ...event, [modifier]: true }, viewport, platform, 'turn').kind, 'zoom')
    }
  }
})

test('wheel notches turn both ways, horizontal scrolling and touchpad inertia do not skip pages', () => {
  const wheel = new WheelPageGesture()
  const push = (timeStamp: number, deltaY: number, deltaX = 0, deltaMode = 0) =>
    wheel.push({ timeStamp, deltaX, deltaY, deltaMode })
  assert.equal(push(0, 100), 1)
  assert.equal(push(30, 100), null)
  assert.equal(push(220, -100), -1)
  assert.equal(push(500, 60, 100), null)
  assert.equal(push(600, 1, 0, 1), 1)
  assert.equal(push(800, -1, 0, 2), -1)
  for (const sign of [-1, 1]) {
    const start = sign === -1 ? 1200 : 2200
    assert.equal(push(start, sign * 18), null)
    assert.equal(push(start + 14, sign * 22), sign)
    for (let ms = 30; ms < 500; ms += 16) assert.equal(push(start + ms, sign * (ms < 200 ? 80 : 9)), null)
  }
})
