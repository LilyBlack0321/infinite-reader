import assert from 'node:assert/strict'
import test from 'node:test'
import { DEFAULT_WHEEL_MODE, DESK_IDS, DESKTOP_TEXT, PHONE_TEXT, deskIdOf, deskSurface, loadPrefs, savePrefs, screenAwakeMinutesOf } from './settings.ts'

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
  assert.deepEqual(loadPrefs(), { readerFont: 'wenkai', quoteFont: 'wenkai', desk: 'ash', tilt: 0.72, turnHintSeen: true, tiltHintSeen: false, endpaper: 'slate', screenAwakeMinutes: 30, showSpineDouban: true,
    desktopText: DESKTOP_TEXT, phoneText: PHONE_TEXT, wheelMode: DEFAULT_WHEEL_MODE, rememberBookView: false, legadoEnabled: false, syncMinutes: 5 })
  values.set(key, JSON.stringify({ ...loadPrefs(), rememberBookView: 'false' }))
  assert.equal(loadPrefs().rememberBookView, false)
  savePrefs({ rememberBookView: true })
  assert.equal(loadPrefs().rememberBookView, true)
  savePrefs({ syncMinutes: 1 })
  assert.equal(loadPrefs().syncMinutes, 1)
  savePrefs({ syncMinutes: 0 })
  assert.equal(loadPrefs().syncMinutes, 0)
  values.set(key, JSON.stringify({ ...loadPrefs(), syncMinutes: -1 }))
  assert.equal(loadPrefs().syncMinutes, 5)
  savePrefs({ legadoEnabled: true })
  savePrefs({ showSpineDouban: false })
  assert.equal(loadPrefs().showSpineDouban, false)
  assert.equal(loadPrefs().legadoEnabled, true)
  values.set(key, JSON.stringify({ ...loadPrefs(), legadoEnabled: 'false' }))
  assert.equal(loadPrefs().legadoEnabled, false)
  savePrefs({ legadoEnabled: false })
  assert.equal(loadPrefs().legadoEnabled, false)
  savePrefs({ screenAwakeMinutes: 10 })
  assert.equal(loadPrefs().screenAwakeMinutes, 10)
  savePrefs({ screenAwakeMinutes: 0 })
  assert.equal(loadPrefs().screenAwakeMinutes, 0)
  values.set(key, JSON.stringify({ ...loadPrefs(), screenAwakeMinutes: 999 }))
  assert.equal(loadPrefs().screenAwakeMinutes, 30)
  assert.equal(screenAwakeMinutesOf(5), 5)
  assert.equal(screenAwakeMinutesOf('10'), 30)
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
  values.set('ir:phone-font-size', '25')
  values.set(key, JSON.stringify({ desktopText: { fontSize: 99, lineHeight: 'bad', paragraphGap: -3 }, wheelMode: 'invalid' }))
  assert.deepEqual(loadPrefs().desktopText, { fontSize: 40, lineHeight: 1.5, paragraphGap: 0 })
  assert.equal(loadPrefs().wheelMode, DEFAULT_WHEEL_MODE)
  savePrefs({ wheelMode: 'turn', desktopText: { fontSize: 26, lineHeight: 1.7, paragraphGap: 6 } })
  assert.equal(loadPrefs().phoneText.fontSize, 25)
  savePrefs({ phoneText: { ...PHONE_TEXT, fontSize: 18 } })
  assert.deepEqual(loadPrefs().desktopText, { fontSize: 26, lineHeight: 1.7, paragraphGap: 6 })
  assert.equal(loadPrefs().phoneText.fontSize, 18)
  assert.equal(loadPrefs().wheelMode, 'turn')
})
