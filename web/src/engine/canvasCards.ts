import * as THREE from 'three'
import {
  CANVAS_PAPER_THEME,
  canvasKindLabel,
  type CanvasItem,
  type CanvasSceneData,
} from '../../../shared/canvas'
import { hash, rng } from '../book/annotations'
import { bakeCanvasCardTexture } from './excalidrawLoader'

let cardShadowTex: THREE.CanvasTexture | null = null
function getCardShadowTexture(): THREE.CanvasTexture {
  if (cardShadowTex) return cardShadowTex
  const c = document.createElement('canvas')
  c.width = c.height = 192
  const g = c.getContext('2d')!
  g.clearRect(0, 0, 192, 192)
  g.filter = 'blur(12px)'
  g.fillStyle = 'rgba(28, 20, 12, 0.85)'
  g.beginPath()
  g.roundRect(24, 24, 144, 144, 12)
  g.fill()
  cardShadowTex = new THREE.CanvasTexture(c)
  cardShadowTex.colorSpace = THREE.SRGBColorSpace
  return cardShadowTex
}

function drawPaperBase(g: CanvasRenderingContext2D, w: number, h: number, seedStr: string) {
  const grad = g.createLinearGradient(0, 0, 0, h)
  grad.addColorStop(0, '#fcf8f0')
  grad.addColorStop(0.6, CANVAS_PAPER_THEME.paper)
  grad.addColorStop(1, '#f2eadb')
  g.fillStyle = grad
  g.beginPath()
  g.roundRect(2, 2, w - 4, h - 4, Math.min(20, h * 0.06))
  g.fill()
  const r = rng(hash(seedStr))
  g.globalAlpha = 0.035
  for (let i = 0; i < Math.min(2600, Math.floor((w * h) / 260)); i++) {
    g.fillStyle = r() > 0.5 ? '#fff' : '#000'
    g.fillRect(r() * w, r() * h, 2, 2)
  }
  g.globalAlpha = 1
  g.strokeStyle = CANVAS_PAPER_THEME.paperBorder
  g.lineWidth = 3
  g.beginPath()
  g.roundRect(2, 2, w - 4, h - 4, Math.min(20, h * 0.06))
  g.stroke()
}

function drawStatusCanvas(item: CanvasItem, statusLabel: string): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = 760
  c.height = item.collapsed ? 150 : 340
  const g = c.getContext('2d')!
  drawPaperBase(g, c.width, c.height, item.id)

  const pad = 34
  const fontStack = '"LXGW WenKai", "PingFang SC", "Noto Sans SC Variable", sans-serif'
  if (item.collapsed) {
    g.fillStyle = CANVAS_PAPER_THEME.accentStroke
    g.font = `600 22px ${fontStack}`
    g.fillText(canvasKindLabel(item.cardKind), pad, 56)
    g.fillStyle = CANVAS_PAPER_THEME.ink
    g.font = `500 28px ${fontStack}`
    const title = (item.title || item.anchor.quote || '画布纸卡').replace(/\s+/g, ' ').slice(0, 22)
    g.fillText(title + ((item.title || item.anchor.quote).length > 22 ? '…' : ''), pad, 102)
    return c
  }

  g.fillStyle = item.status === 'failed' ? '#9e4736' : CANVAS_PAPER_THEME.accentStroke
  g.font = `600 22px ${fontStack}`
  g.fillText(
    item.status === 'failed'
      ? `画布生成未完成 · ${canvasKindLabel(item.cardKind)}`
      : `Agent 正在绘制 · ${canvasKindLabel(item.cardKind)}`,
    pad,
    58,
  )

  g.strokeStyle = 'rgba(122, 104, 85, 0.28)'
  g.lineWidth = 2
  g.beginPath()
  g.moveTo(pad, 78)
  g.lineTo(c.width - pad, 78)
  g.stroke()

  g.fillStyle = CANVAS_PAPER_THEME.ink
  g.font = `500 30px ${fontStack}`
  const headline = item.status === 'failed' ? (item.error || '生成被中断，可点击指令按钮重试') : statusLabel
  const lines: string[] = []
  let cur = ''
  for (const ch of Array.from(headline)) {
    const next = cur + ch
    if (cur && g.measureText(next).width > c.width - pad * 2) {
      lines.push(cur)
      cur = ch
    } else {
      cur = next
    }
  }
  if (cur) lines.push(cur)
  lines.slice(0, 3).forEach((line, i) => g.fillText(line, pad, 134 + i * 42))

  if (item.status === 'running') {
    // Subtle skeleton table lines to evoke the upcoming card immediately.
    g.fillStyle = 'rgba(169, 111, 58, 0.12)'
    g.fillRect(pad, 212, c.width - pad * 2, 26)
    g.fillStyle = 'rgba(122, 104, 85, 0.10)'
    g.fillRect(pad, 248, (c.width - pad * 2) * 0.88, 18)
    g.fillRect(pad, 276, (c.width - pad * 2) * 0.72, 18)
  } else {
    g.fillStyle = CANVAS_PAPER_THEME.mutedInk
    g.font = `400 20px ${fontStack}`
    g.fillText('点击右上角「指令」重试，或点击「删除」移除', pad, 290)
  }
  return c
}

export class CanvasCardObject {
  readonly id: string
  readonly group = new THREE.Group()
  readonly mesh: THREE.Mesh
  readonly shadow: THREE.Mesh
  item: CanvasItem
  width: number
  height: number
  lift = 0
  liftTarget = 0
  held = false
  worldX = 0
  worldY = 0
  worldZ = 0.035
  private geo: THREE.PlaneGeometry
  private mat: THREE.MeshStandardMaterial
  private shadowMat: THREE.MeshBasicMaterial
  private tex: THREE.CanvasTexture | null = null
  private bakeToken = 0
  private lastSceneKey = ''
  private lastStatusKey = ''
  private darkDesk = false
  private lastScale = 0
  private disposed = false
  private maxAnisotropy: number
  private onTextureReady: () => void

  constructor(item: CanvasItem, maxAnisotropy: number, onTextureReady: () => void) {
    this.id = item.id
    this.item = item
    this.maxAnisotropy = maxAnisotropy
    this.onTextureReady = onTextureReady
    this.width = item.width
    const initAspect = item.collapsed ? 5 : item.scene ? item.scene.width / Math.max(1, item.scene.height) : 760 / 340
    this.height = this.width / Math.max(0.35, initAspect)

    this.geo = new THREE.PlaneGeometry(this.width, this.height, 1, 1)
    this.mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: new THREE.Color(0x262018), // Slight ambient lift keeps cream paper warm under low desk spots.
      emissiveIntensity: 0.45,
      roughness: 0.96,
      metalness: 0,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    })
    this.mesh = new THREE.Mesh(this.geo, this.mat)
    // Canvas study cards float visually above the open book, flipping leaves, and bookmark so overlapping cards remain visible and easy to drag out.
    this.mesh.receiveShadow = false
    this.mesh.castShadow = false
    this.mesh.userData.canvasCardId = item.id

    this.shadowMat = new THREE.MeshBasicMaterial({
      map: getCardShadowTexture(),
      transparent: true,
      depthTest: false,
      depthWrite: false,
      opacity: 0.24,
    })
    this.shadow = new THREE.Mesh(new THREE.PlaneGeometry(this.width * 1.12, this.height * 1.14), this.shadowMat)
    this.shadow.position.set(0.16, -0.22, -0.015)

    this.setLayerOrder(Math.max(0, item.z))
    this.group.add(this.shadow, this.mesh)
    this.group.rotation.z = item.rotation
    this.updateTexture(item, '正在检索全书…', 2.0)
  }

  /** Assign deterministic overlay renderOrder strictly above the desk (0), book (0), and bookmark (2). */
  setLayerOrder(rank: number) {
    const base = 20 + Math.max(0, rank) * 2
    this.shadow.renderOrder = base
    this.mesh.renderOrder = base + 1
  }

  setDeskTone(darkDesk: boolean) {
    if (this.darkDesk === darkDesk) return
    this.darkDesk = darkDesk
    this.mat.emissiveIntensity = darkDesk ? 0.28 : 0.45
    this.shadowMat.opacity = darkDesk ? 0.42 : 0.24
  }

  setWidth(nextWidth: number, rebakeScale?: number) {
    const clamped = Math.min(16, Math.max(4.2, nextWidth))
    const aspect = this.width / Math.max(0.01, this.height)
    this.item = { ...this.item, width: clamped }
    this.applyGeometry(clamped, clamped / Math.max(0.35, aspect))
    if (rebakeScale !== undefined) {
      this.lastScale = 0
      this.updateTexture(this.item, '', rebakeScale)
    }
  }

  private applyGeometry(w: number, h: number) {
    if (Math.abs(this.width - w) < 0.005 && Math.abs(this.height - h) < 0.005) return
    this.width = w
    this.height = h
    this.geo.dispose()
    this.geo = new THREE.PlaneGeometry(w, h, 1, 1)
    this.mesh.geometry = this.geo
    this.shadow.geometry.dispose()
    this.shadow.geometry = new THREE.PlaneGeometry(w * 1.12, h * 1.14)
  }

  private applyCanvas(canvas: HTMLCanvasElement, keepWidth: number) {
    if (this.disposed) return
    const next = new THREE.CanvasTexture(canvas)
    next.colorSpace = THREE.SRGBColorSpace
    next.minFilter = THREE.LinearMipmapLinearFilter
    next.magFilter = THREE.LinearFilter
    next.anisotropy = Math.min(8, this.maxAnisotropy)
    next.needsUpdate = true
    if (this.tex) this.tex.dispose()
    this.tex = next
    this.mat.map = next
    this.mat.needsUpdate = true
    const aspect = canvas.width / Math.max(1, canvas.height)
    this.applyGeometry(keepWidth, keepWidth / Math.max(0.35, aspect))
    this.onTextureReady()
  }

  update(item: CanvasItem, statusLabel: string, pixelScale: number) {
    this.item = item
    if (!this.held) this.group.rotation.z = item.rotation
    this.updateTexture(item, statusLabel, pixelScale)
  }

  private updateTexture(item: CanvasItem, statusLabel: string, pixelScale: number) {
    const quantizedScale = Math.min(3.25, Math.max(1.5, Math.round(pixelScale * 2) / 2))
    const wantsScene = !item.collapsed && item.status === 'ready' && item.scene && item.scene.elements.length > 0
    if (!wantsScene) {
      const statusKey = `${item.status}|${item.collapsed}|${item.title}|${item.error ?? ''}|${statusLabel}|${item.width}`
      if (statusKey === this.lastStatusKey) return
      this.lastStatusKey = statusKey
      this.lastSceneKey = ''
      this.bakeToken += 1
      const c = drawStatusCanvas(item, statusLabel)
      this.applyCanvas(c, item.collapsed ? Math.min(item.width, 5.2) : item.width)
      return
    }
    const scene: CanvasSceneData = item.scene!
    const sceneKey = `${item.updatedAt}|${scene.elements.length}|${scene.width}x${scene.height}`
    if (sceneKey === this.lastSceneKey && quantizedScale <= this.lastScale) {
      const aspect = scene.width / Math.max(1, scene.height)
      this.applyGeometry(item.width, item.width / Math.max(0.35, aspect))
      return
    }
    // Paint an immediate crisp fallback if nothing is displayed yet, then swap once Excalidraw finishes baking.
    if (!this.tex) {
      this.applyCanvas(drawStatusCanvas({ ...item, status: 'running' }, '正在渲染纸卡…'), item.width)
    }
    const token = ++this.bakeToken
    this.lastSceneKey = sceneKey
    this.lastStatusKey = ''
    this.lastScale = quantizedScale
    void bakeCanvasCardTexture(scene, quantizedScale)
      .then((canvas) => {
        if (this.disposed || token !== this.bakeToken) return
        this.applyCanvas(canvas, this.item.width)
      })
      .catch((err) => {
        if (this.disposed || token !== this.bakeToken) return
        console.error('[CanvasCard] bakeCanvasCardTexture failed:', this.item.id, err)
        this.lastSceneKey = ''
        this.applyCanvas(drawStatusCanvas({ ...this.item, status: 'failed', error: '纸卡渲染失败，请点击编辑查看' }, ''), this.item.width)
      })
  }

  tick(dt: number): boolean {
    const prev = this.lift
    this.lift += (this.liftTarget - this.lift) * (1 - Math.exp(-dt * 12))
    if (Math.abs(this.lift - this.liftTarget) < 0.004) this.lift = this.liftTarget
    this.group.position.set(this.worldX, this.worldY, this.worldZ + this.lift * 0.22)
    this.shadow.position.set(0.16 + this.lift * 0.14, -0.22 - this.lift * 0.16, -0.015 - this.lift * 0.18)
    const baseShadow = this.darkDesk ? 0.42 : 0.24
    this.shadowMat.opacity = baseShadow - this.lift * 0.06
    return Math.abs(this.lift - prev) > 0.0005
  }

  /** Four world-space corners in order: TL, TR, BR, BL (matches noteConnectorGeometry). */
  worldCorners(): [THREE.Vector3, THREE.Vector3, THREE.Vector3, THREE.Vector3] {
    this.mesh.updateWorldMatrix(true, false)
    const hw = this.width / 2
    const hh = this.height / 2
    const m = this.mesh.matrixWorld
    return [
      new THREE.Vector3(-hw, hh, 0).applyMatrix4(m),
      new THREE.Vector3(hw, hh, 0).applyMatrix4(m),
      new THREE.Vector3(hw, -hh, 0).applyMatrix4(m),
      new THREE.Vector3(-hw, -hh, 0).applyMatrix4(m),
    ]
  }

  dispose() {
    this.disposed = true
    this.bakeToken += 1
    this.tex?.dispose()
    this.geo.dispose()
    this.mat.dispose()
    this.shadow.geometry.dispose()
    this.shadowMat.dispose()
  }
}
