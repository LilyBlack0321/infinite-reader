import * as THREE from 'three'
import type { GutterFold } from './gutterFold.ts'
import { LeafSim } from './leafSim.ts'

const SEG = 28

// A cut edge scatters light through the layers. Draw the fine seams at screen
// resolution so a distant stack never collapses into a dark stripe texture.
function edgeMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { uPageTint: { value: new THREE.Color() } },
    side: THREE.DoubleSide,
    shadowSide: THREE.DoubleSide,
    vertexShader: `
      varying vec2 paper;
      varying float endWall;
      void main() {
        paper = uv;
        endWall = abs(normal.y);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      varying vec2 paper;
      varying float endWall;
      uniform vec3 uPageTint;
      // Pixel coverage of a hairline. Fade before the spacing drops below
      // two pixels and reveal intermediate sheets on high-density displays.
      float seam(float layer, float pixel) {
        float d = abs(fract(layer) - 0.5);
        float width = min(pixel * 0.40, 0.18);
        return clamp((width - d) / pixel + 0.5, 0.0, 1.0)
          * (1.0 - smoothstep(0.42, 0.72, pixel));
      }
      void main() {
        // On an antialiased silhouette the pixel centre can fall outside the
        // covered samples. Clamp before sqrt to avoid dark, non-finite specks.
        float depth = clamp(paper.x, 0.0, 1.0);
        float layer = paper.y;
        float pixel = max(fwidth(layer), 0.0001);
        float primary = seam(layer, pixel);
        float fine = seam(layer * 2.0 + 0.5, pixel * 2.0);
        float variation = sin(floor(layer) * 4.13);
        float shade = (0.64 + variation * 0.055) * primary + 0.44 * fine;
        vec3 ivory = mix(vec3(0.91, 0.89, 0.80), vec3(0.99, 0.982, 0.904), sqrt(depth));
        ivory *= 1.0 - 0.11 * endWall - 0.09 * smoothstep(0.96, 1.0, depth);
        gl_FragColor = vec4(ivory * uPageTint * (1.0 - shade), 1.0);
        #include <colorspace_fragment>
      }`,
  })
}

/**
 * A stack of pages seen as a solid block: fore-edge, head and tail walls follow the gutter profile
 * so that the thickness of each side changes continuously while leaves move between stacks.
 */
export class StackBlock {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>
  private geo = new THREE.BufferGeometry()
  private pos: Float32Array
  private nor: Float32Array
  private uv: Float32Array
  private side: 1 | -1
  private W: number
  private H: number
  private t: number
  private section: LeafSim

  dispose() {
    this.geo.dispose()
    this.mesh.material.dispose()
  }

  constructor(side: 1 | -1, W: number, H: number, leafT: number) {
    this.side = side
    this.W = W
    this.H = H
    this.t = leafT
    // One row of the same arc-length solver used by the resting paper leaves.
    this.section = new LeafSim(W, H, undefined, 1)
    // head wall + tail wall: strips along x (2 verts per column) ; fore-edge wall: 1 quad ; top face hidden under leaves
    const walls = 2 * (SEG + 1) * 2 + 4 + (SEG + 1) * 2
    this.pos = new Float32Array(walls * 3)
    this.nor = new Float32Array(walls * 3)
    this.uv = new Float32Array(walls * 2)
    const idx: number[] = []
    let base = 0
    for (let w = 0; w < 2; w++) {
      for (let i = 0; i < SEG; i++) {
        const a = base + i * 2
        const flip = (w === 0) !== (side === 1)
        if (flip) idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2)
        else idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3)
      }
      base += (SEG + 1) * 2
    }
    // fore wall
    const f = base
    if (side === 1) idx.push(f, f + 1, f + 2, f + 1, f + 3, f + 2)
    else idx.push(f, f + 2, f + 1, f + 1, f + 2, f + 3)
    base += 4
    // Underside/top cap hides gaps seen through the gutter.
    for (let i = 0; i < SEG; i++) {
      const a = base + i * 2
      if (side === 1) idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3)
      else idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2)
    }
    this.geo.setIndex(idx)
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage))
    this.geo.setAttribute('normal', new THREE.BufferAttribute(this.nor, 3).setUsage(THREE.DynamicDrawUsage))
    this.geo.setAttribute('uv', new THREE.BufferAttribute(this.uv, 2).setUsage(THREE.DynamicDrawUsage))
    this.mesh = new THREE.Mesh(this.geo, edgeMaterial())
    this.mesh.castShadow = true
    this.mesh.frustumCulled = false
  }

  setLeafThickness(t: number) {
    this.t = Math.max(0.004, t)
  }

  setTint(tint: THREE.Color) {
    this.mesh.material.uniforms.uPageTint.value.copy(tint)
  }

  /** Only the long, exposed wall is a page picker. Exclude the cap and the head and tail. */
  pick(ray: THREE.Raycaster) {
    if (!this.mesh.visible) return
    const hit = ray.intersectObject(this.mesh, false)[0]
    if (!hit || Math.floor((hit.faceIndex ?? -1) / 2) !== 2 * SEG) return
    // UV depth runs from the cover (0) toward the current spread (1).
    return hit.uv?.x
  }

  /** Splay the lower sheets while leaving the typeset page and its hit targets untouched. */
  update(zBottom: number, profile: (ax: number) => number, fan: number, fold?: GutterFold) {
    const { pos, nor, uv, W, H, t, side } = this
    // A curved sheet reaches less far horizontally than a flat one. Keep the
    // cap under that sheet instead of exposing a full-width, brightly lit strip.
    this.section.rest(1, { gravity: 0, rootZ: 0, surface: profile })
    const topW = this.section.x[this.section.N - 1]
    const bottomW = W + fan
    const zt = Math.max(zBottom + 0.0001, profile(topW))
    const thickness = zt - zBottom
    // Resolve groups of sheets at reading distance, including books with thousands of pages.
    const layers = Math.min(thickness / t, Math.max(fan / 0.049, thickness / 0.085))
    let o = 0
    let u = 0
    const put = (x: number, y: number, z: number, nx: number, ny: number, nz: number, depth: number) => {
      const folded = fold?.point(x, z)
      pos[o] = folded?.x ?? x
      pos[o + 1] = y
      pos[o + 2] = folded?.z ?? z
      nor[o] = nx
      nor[o + 1] = ny
      nor[o + 2] = nz
      uv[u] = depth
      uv[u + 1] = depth * layers
      o += 3
      u += 2
    }
    for (let w = 0; w < 2; w++) {
      const y = w === 0 ? -H / 2 : H / 2
      const ny = w === 0 ? -1 : 1
      for (let i = 0; i <= SEG; i++) {
        const ax = (i / SEG) * bottomW
        const topX = (i / SEG) * topW
        const zt = profile(topX)
        put(side * ax, y, zBottom, 0, ny, 0, 0)
        put(side * topX, y, zt, 0, ny, 0, 1)
      }
    }
    const length = Math.hypot(thickness, bottomW - topW)
    const nx = side * thickness / length, nz = (bottomW - topW) / length
    put(side * bottomW, -H / 2, zBottom, nx, 0, nz, 0)
    put(side * topW, -H / 2, zt, nx, 0, nz, 1)
    put(side * bottomW, H / 2, zBottom, nx, 0, nz, 0)
    put(side * topW, H / 2, zt, nx, 0, nz, 1)
    // cap just below the top leaf
    for (let i = 0; i <= SEG; i++) {
      const ax = (i / SEG) * topW
      const z = profile(ax) - t * 1.6
      put(side * ax, -H / 2, z, 0, 0, 1, 0.5)
      put(side * ax, H / 2, z, 0, 0, 1, 0.5)
    }
    this.geo.attributes.position.needsUpdate = true
    this.geo.attributes.normal.needsUpdate = true
    this.geo.attributes.uv.needsUpdate = true
    if (fold) this.geo.computeVertexNormals()
    this.geo.computeBoundingSphere()
  }
}
