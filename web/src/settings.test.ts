import assert from 'node:assert/strict'
import test from 'node:test'
import { DESK_IDS, deskIdOf, deskSurface, loadPrefs, savePrefs, screenAwakeMinutesOf } from './settings.ts'

test('desk surfaces preserve saved IDs and fall back to limestone (stone)', () => {
  assert.deepEqual(DESK_IDS, ['walnut', 'ash', 'ink', 'baize', 'stone'])
  assert.equal(deskIdOf(undefined), 'stone')
  assert.equal(deskIdOf('oak'), 'stone')
  assert.equal(deskIdOf('ink'), 'ink')
  for (const id of DESK_IDS) {
    assert.equal(deskIdOf(id), id)
    assert.equal(deskSurface(id).id, id)
  }
})

test('legacy preferences gain ivory endpapers and appearance choices persist independently', (t) => {
  const key = 'infinite-reader:prefs:v1'
  const values = new Map([[key, JSON.stringify({ desk: 'ash', tilt: 0.72, turnHintSeen: true })]])
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (name: string) => values.get(name) ?? null,
      setItem: (name: string, value: string) => values.set(name, value),
    },
  })
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  })

  assert.equal(loadPrefs().quoteFont, 'wenkai')
  assert.equal(loadPrefs().endpaper, 'ivory')
  assert.equal(loadPrefs().screenAwakeMinutes, 30)
  assert.equal(loadPrefs().showSpineDouban, true)
  savePrefs({ endpaper: 'slate' })
  const saved = loadPrefs()
  assert.equal(saved.readerFont, 'wenkai')
  assert.equal(saved.quoteFont, 'wenkai')
  assert.equal(saved.desk, 'ash')
  assert.equal(saved.tilt, 0.72)
  assert.equal(saved.turnHintSeen, true)
  assert.equal(saved.tiltHintSeen, false)
  assert.equal(saved.endpaper, 'slate')
  assert.equal(saved.screenAwakeMinutes, 30)
  assert.equal(saved.showSpineDouban, true)
  savePrefs({ showSpineDouban: false })
  assert.equal(loadPrefs().showSpineDouban, false)
  savePrefs({ screenAwakeMinutes: 10 })
  assert.equal(loadPrefs().screenAwakeMinutes, 10)
  savePrefs({ screenAwakeMinutes: 0 })
  assert.equal(loadPrefs().screenAwakeMinutes, 0)
  values.set(key, JSON.stringify({ ...loadPrefs(), screenAwakeMinutes: 999 }))
  assert.equal(loadPrefs().screenAwakeMinutes, 30)
  assert.equal(screenAwakeMinutesOf(5), 5)
  assert.equal(screenAwakeMinutesOf('10'), 30)
  assert.equal(saved.pageColor, 'original')
  savePrefs({ pageColor: 'mint' })
  assert.equal(loadPrefs().endpaper, 'slate')
  savePrefs({ endpaper: 'sand' })
  assert.equal(loadPrefs().pageColor, 'mint')
  values.set(key, JSON.stringify({ ...loadPrefs(), pageColor: 'unknown' }))
  assert.equal(loadPrefs().pageColor, 'original')
  assert.equal(loadPrefs().endpaper, 'sand')
  savePrefs({ endpaper: 'slate' })
  savePrefs({ desk: 'stone' })
  assert.equal(loadPrefs().endpaper, 'slate')
  values.set(key, JSON.stringify({ ...loadPrefs(), endpaper: 'unknown' }))
  assert.equal(loadPrefs().endpaper, 'ivory')
  assert.equal(loadPrefs().desk, 'stone')
  savePrefs({ readerFont: 'wenkai' })
  assert.equal(loadPrefs().readerFont, 'wenkai')
  assert.equal(loadPrefs().desk, 'stone')
  savePrefs({ quoteFont: 'inherit' })
  savePrefs({ readerFont: 'noto-serif' })
  assert.equal(loadPrefs().quoteFont, 'inherit')
  values.set(key, JSON.stringify({ ...loadPrefs(), quoteFont: 'invalid', readerFont: 'missing-font' }))
  assert.equal(loadPrefs().quoteFont, 'wenkai')
  assert.equal(loadPrefs().readerFont, 'wenkai')
})
