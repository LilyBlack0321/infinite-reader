import assert from 'node:assert/strict'
import test from 'node:test'
import * as THREE from 'three'
import { StackBlock } from './stack.ts'

test('both paper edges follow the page tint without changing the original warm base', () => {
  for (const side of [-1, 1] as const) {
    const stack = new StackBlock(side, 6.2, 9.2, 0.01)
    try {
      const material = stack.mesh.material
      const tint = material.uniforms.uPageTint.value as THREE.Color
      assert.deepEqual(tint.toArray(), [1, 1, 1])
      const mint = new THREE.Color(0.7346, 1.0497, 1.0987)
      stack.setTint(mint)
      assert.ok(tint.equals(mint))
      stack.setTint(new THREE.Color(1, 1, 1))
      assert.deepEqual(tint.toArray(), [1, 1, 1])
      assert.equal(stack.mesh.material, material)
    } finally { stack.dispose() }
  }
})
