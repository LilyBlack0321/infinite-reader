import assert from 'node:assert/strict'
import test from 'node:test'
import { progressiveAtlasStyle } from './atlas/mapStyle.ts'
import { assetUrl } from './embed.ts'

test('assetUrl avoids trailing slash on empty path so DSH atlas URLs stay single-slash', () => {
  const g = globalThis as { __IR_APP_CONFIG__?: Record<string, unknown> }
  const prev = g.__IR_APP_CONFIG__
  try {
    g.__IR_APP_CONFIG__ = { assetBase: '/api/infinite-reader/assets/' }
    assert.equal(assetUrl(''), '/api/infinite-reader/assets')
    assert.equal(assetUrl('/atlas/water.json'), '/api/infinite-reader/assets/atlas/water.json')

    const spec = progressiveAtlasStyle(`http://127.0.0.1:3080${assetUrl('')}`, 'zh-CN')
    const relief = (spec.base.sources.relief as { tiles: string[] }).tiles[0]!
    const water = (spec.water.source as { data: string }).data
    const rivers = (spec.rivers.source as { data: string }).data
    assert.equal(relief, 'http://127.0.0.1:3080/api/infinite-reader/assets/atlas/relief/{z}/{x}/{y}.webp')
    assert.equal(water, 'http://127.0.0.1:3080/api/infinite-reader/assets/atlas/water.json')
    assert.equal(rivers, 'http://127.0.0.1:3080/api/infinite-reader/assets/atlas/rivers.json')

    delete g.__IR_APP_CONFIG__
    assert.equal(assetUrl(''), '')
    assert.equal(assetUrl('/atlas/water.json'), '/atlas/water.json')
  } finally {
    if (prev === undefined) delete g.__IR_APP_CONFIG__
    else g.__IR_APP_CONFIG__ = prev
  }
})
