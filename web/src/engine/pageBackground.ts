import * as THREE from 'three'
import { ArtworkLibrary } from '../book/artworkLibrary'
import { INK } from '../book/pageRender'
import { pageStyle, paperFrame } from '../book/pageStyle'

export function backgroundUniforms() {
  return {
    uPaperImage: { value: null as THREE.Texture | null },
    uPaperUV: { value: new THREE.Vector4(1, 1, 0, 0) },
    uPaperShift: { value: 0 },
    uPaperOpacity: { value: 0 },
    uPaperGrain: { value: 1 },
    uPaperInk: { value: new THREE.Color(INK) },
  }
}

// A single texture and uniform set for the scene, shared by resting and turning leaves.
export class PageBackground extends ArtworkLibrary<ReturnType<typeof pageStyle>> {
  readonly uniforms = backgroundUniforms()
  private aspect = 1
  private singlePage = false
  constructor() { super('paper', pageStyle) }

  get frame() {
    const { value, picture } = this.snapshot()
    const image = picture?.image
    return paperFrame(this.aspect, image ? image.naturalWidth / image.naturalHeight : 1, value, this.singlePage)
  }

  sync(aspect = this.aspect, singlePage = this.singlePage) {
    this.aspect = aspect
    this.singlePage = singlePage
    const { value, picture } = this.snapshot()
    const custom = value.mode !== 'preset'
    const image = value.mode === 'image' && picture?.image
    const u = this.uniforms
    const map = u.uPaperImage
    if (map.value && map.value.image !== image) this.dispose()
    if (image) {
      if (!map.value) {
        map.value = new THREE.Texture(image)
        map.value.colorSpace = THREE.SRGBColorSpace
        map.value.needsUpdate = true
      }
      const wrap = value.tile ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping
      if (map.value.wrapS !== wrap) {
        map.value.wrapS = map.value.wrapT = wrap
        map.value.needsUpdate = true
      }
      const frame = this.frame
      u.uPaperUV.value.set(frame.leafWidth, frame.height, frame.x, frame.y)
      u.uPaperShift.value = frame.shift
    } else {
      u.uPaperShift.value = 0
    }
    u.uPaperOpacity.value = image ? value.opacity / 100 : 0
    u.uPaperGrain.value = custom ? value.grain / 100 : 1
    // While the stock pages repaint, any remaining masked face still needs visible ink.
    u.uPaperInk.value.set(value.ink ?? INK)
  }

  dispose() {
    this.uniforms.uPaperImage.value?.dispose()
    this.uniforms.uPaperImage.value = null
  }
}
