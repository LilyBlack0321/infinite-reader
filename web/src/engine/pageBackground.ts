import * as THREE from 'three'
import { ArtworkLibrary } from '../book/artworkLibrary'
import { pageStyle, pageWindow } from '../book/pageStyle'

export function backgroundUniforms() {
  return {
    uPaperImage: { value: null as THREE.Texture | null },
    uPaperUV: { value: new THREE.Vector4(1, 1, 0, 0) },
    uPaperOpacity: { value: 0 },
    uPaperGrain: { value: 1 },
    uPaperInk: { value: new THREE.Color(-1, -1, -1) },
  }
}

// A single texture and uniform set for the scene, shared by resting and turning leaves.
export class PageBackground extends ArtworkLibrary<ReturnType<typeof pageStyle>> {
  readonly uniforms = backgroundUniforms()
  private aspect = 1
  constructor() { super('paper', pageStyle) }

  sync(aspect = this.aspect) {
    this.aspect = aspect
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
      u.uPaperUV.value.set(...pageWindow(aspect, image.naturalWidth / image.naturalHeight, value))
    }
    u.uPaperOpacity.value = image ? value.opacity / 100 : 0
    u.uPaperGrain.value = custom ? value.grain / 100 : 1
    if (custom && value.ink) u.uPaperInk.value.set(value.ink)
    else u.uPaperInk.value.setRGB(-1, -1, -1)
  }

  dispose() {
    this.uniforms.uPaperImage.value?.dispose()
    this.uniforms.uPaperImage.value = null
  }
}
