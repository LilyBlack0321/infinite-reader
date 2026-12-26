import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { describe, it } from 'node:test'

const root = path.resolve(import.meta.dirname, '..')

describe('built DSH plugin artifacts', () => {
  it('emits valid lib/client.js matching the DSH __ModuleLoader__ contract', () => {
    const bundlePath = path.join(root, 'lib/client.js')
    const code = fs.readFileSync(bundlePath, 'utf8')
    let registered: { id: string; factory: (req: (id: string) => unknown) => Record<string, unknown>; meta?: () => { stylesheets?: Record<string, { text: () => string }> } } | undefined
    const sandbox = {
      window: {
        __ModuleLoader__: {
          load(entry: typeof registered) {
            registered = entry
          },
        },
      },
      console,
      fetch: globalThis.fetch,
      URLSearchParams,
      Headers,
      AbortController,
      setTimeout,
      clearTimeout,
    }
    vm.runInNewContext(code, sandbox, { filename: 'lib/client.js' })
    assert.ok(registered)
    assert.equal(registered.id, 'dsh-plugin-infinite-reader')
    const stylesheets = registered.meta?.().stylesheets
    assert.ok(stylesheets && typeof stylesheets['src/client/panel.css']?.text() === 'string')

    const exports = registered.factory((id) => {
      if (id === 'react') return { useState: () => [null, () => {}], useEffect: () => {}, useCallback: (f: unknown) => f, useMemo: (f: () => unknown) => f() }
      if (id === 'react/jsx-runtime') return { jsx: () => null, jsxs: () => null, Fragment: Symbol('Fragment') }
      throw new Error(`unexpected external require: ${id}`)
    })
    assert.equal(typeof exports.apply, 'function')
    assert.ok(Array.isArray(exports.inject))
  })
})
