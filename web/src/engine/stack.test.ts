import assert from 'node:assert/strict'
import test from 'node:test'
import * as THREE from 'three'
import { StackBlock } from './stack.ts'

test('page stack tint leaves original warm paper edge intact and scales color + emissive together', () => {
  const previousDocument = (globalThis as { document?: unknown }).document
  ;(globalThis as { document?: unknown }).document = {
    createElement() {
      return {
        width: 0,
        height: 0,
        getContext: () => ({ fillStyle: '', fillRect() {} }),
      }
    },
  }
  const stack = new StackBlock(1, 6.2, 9.2, 0.01)
  try {
    const mat = stack.mesh.material as THREE.MeshStandardMaterial
    stack.setTint(new THREE.Color(1, 1, 1))
    assert.deepEqual([mat.color.r, mat.color.g, mat.color.b], [1, 1, 1])
    assert.ok(Math.abs(mat.emissive.r - 0.42) < 1e-6)
    assert.ok(Math.abs(mat.emissive.g - 0.4) < 1e-6)
    assert.ok(Math.abs(mat.emissive.b - 0.34) < 1e-6)

    const mint = new THREE.Color(0.7346, 1.0497, 1.0987)
    stack.setTint(mint)
    assert.ok(Math.abs(mat.color.r - mint.r) < 1e-6)
    assert.ok(Math.abs(mat.color.g - mint.g) < 1e-6)
    assert.ok(Math.abs(mat.color.b - mint.b) < 1e-6)
    assert.ok(Math.abs(mat.emissive.r - 0.42 * mint.r) < 1e-6)
    assert.ok(Math.abs(mat.emissive.g - 0.4 * mint.g) < 1e-6)
    assert.ok(Math.abs(mat.emissive.b - 0.34 * mint.b) < 1e-6)
  } finally {
    stack.dispose()
    if (previousDocument === undefined) delete (globalThis as { document?: unknown }).document
    else (globalThis as { document?: unknown }).document = previousDocument
  }
})
