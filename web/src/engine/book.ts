import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import { CaseBinding } from './binding'
import { GutterFold } from './gutterFold'
import { LeafSim, curlReach, type SimEnv } from './leafSim'
import { GRID_V, LeafMesh } from './leafMesh'
import { SH_COLS, SH_ROWS, SH_SLOTS, shadowRig } from './paperMaterial'
import { StackBlock } from './stack'
import type { PageBackground } from './pageBackground'
import type { CoverSet } from './cover'
import { DEFAULT_ENDPAPER, endpaperSurface, type EndpaperId } from '../settings'
import { PHONE_CURL_TRAVEL, phoneTurnCommits } from './phoneCurl'

export const BOOK = { W: 6.4, H: 9.2, OH: 0.15, TB: 0.11 }

interface QuickTurn {
  startAngle: number
  startAge: number
  duration: number
  handoff: boolean
}

interface Flyer {
  k: number
  sim: LeafSim
  mesh: LeafMesh
  mode: 'drag' | 'auto' | 'free'
  quick?: QuickTurn
  landing?: { side: 1 | -1; height: number; x: Float32Array; z: Float32Array }
  phi: number
  phiVel: number
  targetPhi: number
  fromSide: 1 | -1
  u: number
  v: number
  held: boolean
  pointerPhi: number
  pointerV: number
  grabV: number
  flex: number
  flexVel: number
  peel: number
  peelV: number
  delay: number
  age: number
  rank: number
  moved: boolean
  phoneRelease?: { from: number; time: number; duration: number }
}

export interface BookOptions {
  rtl?: boolean
  singlePage?: boolean
  desktopSingleSheet?: boolean
  showThrough?: number
  pageHeight?: number
  paperThickness?: number
  chapterWindow?: { first: number; last: number; count: number }
  pageTint?: THREE.Color
  background?: PageBackground
  leafCount: number
  turned: number
  open: boolean
  getTexture: (page: number) => THREE.Texture
  cover: CoverSet
  endpaper?: EndpaperId
}

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v))
const smooth = (x: number) => x * x * (3 - 2 * x)
function windowDepth(count: number, range: BookOptions['chapterWindow']) {
  if (!range) return { before: 0, after: 0 }
  const perChapter = count / (range.last - range.first + 1)
  return {
    before: Math.round(perChapter * range.first),
    after: Math.round(perChapter * (range.count - 1 - range.last)),
  }
}
// Moving and resting leaves sample the curved gutter at different x positions. Keep their linear
// mesh segments separated as well as their vertices, especially when a thick book has very thin leaves.
const TURN_CLEARANCE = 0.004
const QUICK_TURN_SECONDS = 0.4
const HANDOFF_SECONDS = 0.18
const quickProgress = (age: number, quick: QuickTurn) => (age - quick.startAge) / quick.duration
const quickLandingAmount = (f: Flyer) => {
  if (!f.quick) return 0
  return smooth(clamp((quickProgress(f.age, f.quick) - 0.6) / 0.3, 0, 1))
}

export class BookModel {
  readonly group = new THREE.Group()
  readonly W = BOOK.W
  readonly H: number
  readonly singlePage: boolean
  readonly desktopSingleSheet: boolean
  private readonly customShowThrough?: number
  readonly OH = BOOK.OH
  readonly tb = BOOK.TB
  N: number
  /** Unpaginated chapters contribute to the stacks, never to turnable leaves. */
  before: number
  after: number
  t: number
  zh: number

  private hinge = new THREE.Group()
  private rightGroup = new THREE.Group()
  private leftPivot = new THREE.Group()
  private leftContent = new THREE.Group()
  private blockR: StackBlock
  private blockL: StackBlock
  private binding: CaseBinding
  private frontBoard: THREE.Mesh
  private backBoard: THREE.Mesh
  private readonly backMaterial: THREE.MeshStandardMaterial
  private readonly makeBack?: () => THREE.Texture
  private readonly rtl: boolean
  private readonly frontMaterial: THREE.MeshStandardMaterial
  private closingRight = false
  private innerMat: THREE.MeshStandardMaterial
  private readonly pageTint: THREE.Color
  private readonly background?: PageBackground

  private st: Uint8Array
  private nL: number
  private nR: number
  private flyers: Flyer[] = []
  private pool: LeafMesh[] = []
  private used = new Map<number, LeafMesh>()
  private tmpSim: LeafSim
  private getTexture: (page: number) => THREE.Texture

  psi: number
  psiTarget: number
  private psiVel = 0
  private psiHeld = false
  private restDirty = true
  private lastPsi = -1
  private acc = 0
  private lightDirV = new THREE.Vector3(0, 0, 1)
  private peelTarget = 0
  private peel = 0
  private peelSide: 1 | -1 = 1
  private peelV = 0.5
  private peelTargetV = 0.5
  onSettle?: (turned: number, open: boolean) => void
  onLeavesChanged?: (leaves: ReadonlySet<number>, turned: number, direction?: 1 | -1) => void
  private wasStatic = true

  constructor(opts: BookOptions) {
    this.H = opts.pageHeight ?? BOOK.H
    this.singlePage = opts.singlePage ?? false
    this.desktopSingleSheet = opts.desktopSingleSheet ?? false
    this.customShowThrough = opts.showThrough
    const { W, H, OH, tb } = this
    this.N = opts.leafCount
    this.getTexture = opts.getTexture
    const block = opts.paperThickness ?? clamp(this.N * 0.0105, 0.14, 1.15)
    const depth = windowDepth(this.N, opts.chapterWindow)
    this.before = depth.before
    this.after = depth.after
    this.t = block / (this.before + this.N + this.after)
    this.zh = tb + block / 2
    this.st = new Uint8Array(this.N)
    this.nL = clamp(opts.turned, 0, this.N)
    this.nR = this.N - this.nL
    for (let k = 0; k < this.nL; k++) this.st[k] = 1
    this.psi = this.psiTarget = opts.open ? Math.PI : 0
    this.rtl = !!opts.rtl
    this.closingRight = this.rtl && !opts.open
    this.tmpSim = new LeafSim(W, H)

    const Wb = W + OH
    const Hb = H + OH * 2
    this.frontMaterial = new THREE.MeshStandardMaterial({
      map: opts.cover.outer,
      bumpMap: opts.cover.outerBump,
      bumpScale: opts.cover.glossy ? 0.4 : 2.2,
      roughness: opts.cover.glossy ? 0.38 : 0.62,
      metalness: 0,
    })
    this.pageTint = opts.pageTint ?? new THREE.Color()
    this.background = opts.background
    this.background?.sync(this.W / this.H, this.singlePage)
    this.innerMat = new THREE.MeshStandardMaterial({
      map: opts.cover.inner,
      color: endpaperSurface(opts.endpaper ?? DEFAULT_ENDPAPER).swatch,
      roughness: 0.96,
    })
    this.binding = new CaseBinding(H, OH, tb, block, opts.cover.cloth, this.innerMat)
    const clothMat = this.binding.cloth
    // mirror inner texture so it reads correctly on the left board
    // Leave room for a flexible cloth joint; the paper keeps its existing hinge coordinates.
    const boardWidth = Wb - this.binding.joint
    const boardGeo = new RoundedBoxGeometry(boardWidth, Hb, tb, 2, 0.018)
    // order: +x, -x, +y, -y, +z (top / inner), -z (bottom / outer)
    this.makeBack = opts.cover.makeBack
    this.backMaterial = new THREE.MeshStandardMaterial({ color: opts.cover.cloth, roughness: 0.73 })
    const board = (material: THREE.Material) => new THREE.Mesh(boardGeo,
      [clothMat, clothMat, clothMat, clothMat, this.innerMat, material])
    this.frontBoard = board(this.rtl ? this.backMaterial : this.frontMaterial)
    this.backBoard = board(this.rtl ? this.frontMaterial : this.backMaterial)
    for (const m of [this.frontBoard, this.backBoard]) {
      m.castShadow = true
      m.receiveShadow = true
    }
    this.frontBoard.position.set(-(Wb + this.binding.joint) / 2, 0, tb / 2)
    this.backBoard.position.set((Wb + this.binding.joint) / 2, 0, tb / 2)
    // fix UV orientation of the outer cover (seen from above after the board is flipped)
    this.fixBoardUV(boardGeo, boardWidth)

    this.blockR = new StackBlock(1, W, H, this.t)
    this.blockL = new StackBlock(-1, W, H, this.t)
    this.syncPageTint()

    this.rightGroup.add(this.backBoard, this.blockR.mesh)
    this.leftContent.add(this.frontBoard, this.blockL.mesh)
    this.leftContent.position.z = -this.zh
    this.leftPivot.position.set(0, 0, this.zh)
    this.leftPivot.add(this.leftContent)

    this.hinge.add(this.rightGroup, this.leftPivot, this.binding.group)
    this.group.add(this.hinge)
    if (this.singlePage) {
      this.frontBoard.visible = this.backBoard.visible = this.binding.group.visible = false
    }
    this.applyPsi(true)
  }

  /** Both inner faces and their exposed margins share this material; no texture allocation on a tint change. */
  setEndpaper(id: EndpaperId) {
    this.innerMat.color.set(endpaperSurface(id).swatch)
  }

  syncPageTint() {
    this.blockR.setTint(this.pageTint)
    this.blockL.setTint(this.pageTint)
  }

  /** Reconcile an indexed novel in place. The chapter window still owns
   * the turnable sheets, while both stacks account for all other pages. */
  setNovelDepth(before: number, after: number, block: number) {
    this.before = before
    this.after = after
    this.t = block / (before + this.N + after)
    this.blockL.setLeafThickness(this.t)
    this.blockR.setLeafThickness(this.t)
    if (this.zh !== this.tb + block / 2) {
      this.zh = this.tb + block / 2
      this.leftContent.position.z = -this.zh
      this.leftPivot.position.z = this.zh
      this.binding.setBlockThickness(block)
      this.applyPsi(true)
    }
    this.restDirty = true
  }

  private fixBoardUV(geo: THREE.BufferGeometry, width: number) {
    // The BoxGeometry -z face has u running toward -x, v running toward -y... we want, after flipping the
    // board about the spine, an upright, unmirrored image. Rewrite the UVs of that face explicitly.
    const uv = geo.attributes.uv as THREE.BufferAttribute
    const pos = geo.attributes.position as THREE.BufferAttribute
    const nor = geo.attributes.normal as THREE.BufferAttribute
    const Hb = this.H + this.OH * 2
    for (let i = 0; i < uv.count; i++) {
      const nz = nor.getZ(i)
      if (Math.abs(nz) > 0.5) {
        const x = pos.getX(i)
        const y = pos.getY(i)
        const du = (x + width / 2) / width // 0 at outer edge, 1 at spine edge
        const dv = (y + Hb / 2) / Hb
        if (nz < 0) uv.setXY(i, 1 - du, dv)
        else uv.setXY(i, du, dv)
      }
    }
    uv.needsUpdate = true
  }

  /* -------------------------------- geometry -------------------------------- */

  get open01() {
    return this.psi / Math.PI
  }

  dip(h: number, ax: number) {
    const f = this.open01
    const dm = f * f * 0.62 * Math.max(0, h - this.tb - 0.01)
    return dm * Math.exp(-ax / 0.95)
  }

  profile(h: number, ax: number) {
    // Phone pages share a fixed reading plane; their height must not depend on book length.
    if (this.singlePage) return this.tb
    return h - this.dip(h, ax)
  }

  private stackSize(side: 1 | -1) {
    return side === 1 ? this.nR + this.after : this.nL + this.before
  }

  private flyerRank(f: Flyer) {
    return f.rank * 0.012
  }

  private envFor(f: Flyer): SimEnv {
    const hR = this.tb + this.t * (this.stackSize(1) + 1) + this.flyerRank(f)
    const hL = this.tb + this.t * (this.stackSize(-1) + 1) + this.flyerRank(f)
    return {
      gravity: 85,
      rootZ: 0,
      surface: (x) => (x >= 0 ? this.profile(hR, x) : this.profile(hL, -x)) + TURN_CLEARANCE,
    }
  }

  private rootZ(f: Flyer, p: number) {
    const hR = this.tb + this.t * (this.stackSize(1) + 1) + this.flyerRank(f)
    const hL = this.tb + this.t * (this.stackSize(-1) + 1) + this.flyerRank(f)
    const zr = this.profile(hR, 0) + 0.006 + TURN_CLEARANCE
    const zl = this.profile(hL, 0) + 0.006 + TURN_CLEARANCE
    // Keep the hinge above the taller stack until the leaf has crossed the spine. Blending down
    // immediately buries the pinned edge in resting pages, exposing vertical strips through the leaf.
    const blend = zr > zl ? (p - 0.5) * 2 : p * 2
    return zr + (zl - zr) * smooth(clamp(blend, 0, 1))
  }

  /* -------------------------------- leaves -------------------------------- */

  private acquire(k: number): LeafMesh {
    let lm = this.used.get(k)
    if (lm) return lm
    lm = this.pool.pop() || new LeafMesh(this.W, this.H)
    lm.mesh.visible = true
    lm.key = k
    lm.uniforms.uPageTint.value = this.pageTint
    if (this.background) Object.assign(lm.uniforms, this.background.uniforms)
    lm.uniforms.uLightDirV.value.copy(this.lightDirV)
    if (this.singlePage) { lm.uniforms.uShowThrough.value = 0; lm.uniforms.uPhone.value = 1 }
    else if (this.customShowThrough !== undefined) lm.uniforms.uShowThrough.value = this.customShowThrough
    lm.setTextures(this.getTexture(2 * k), this.getTexture(2 * k + 1))
    this.used.set(k, lm)
    return lm
  }

  refreshTextures() {
    for (const [k, lm] of this.used) lm.setTextures(this.getTexture(2 * k), this.getTexture(2 * k + 1))
  }

  private release(k: number) {
    const lm = this.used.get(k)
    if (!lm) return
    lm.mesh.visible = false
    lm.mesh.parent?.remove(lm.mesh)
    this.used.delete(k)
    this.pool.push(lm)
  }

  private restList(side: 1 | -1, count: number) {
    const out: number[] = []
    if (side === 1) {
      for (let k = 0; k < this.N && out.length < count; k++) if (this.st[k] === 0) out.push(k)
    } else {
      for (let k = this.N - 1; k >= 0 && out.length < count; k--) if (this.st[k] === 1) out.push(k)
    }
    return out
  }

  private gutterFold() {
    return this.psi > 0 && this.psi < Math.PI ? new GutterFold(Math.PI - this.psi, this.zh) : undefined
  }

  private rebuildRest(direction?: 1 | -1) {
    const fold = this.gutterFold()
    const needed = new Set<number>()
    // A phone only exposes the top right sheet and any flyer. Compressed stacks can
    // quantize to the same GPU depth, letting the second/third sheet overwrite its ink.
    const R = this.restList(1, this.singlePage ? 1 : 3)
    const L = this.singlePage ? [] : this.restList(-1, 3)
    R.forEach((k) => needed.add(k))
    L.forEach((k) => needed.add(k))
    for (const f of this.flyers) needed.add(f.k)
    const changed = needed.size !== this.used.size
    for (const k of [...this.used.keys()]) if (!needed.has(k)) this.release(k)
    if (direction || changed || needed.size !== this.used.size) this.onLeavesChanged?.(needed, this.turned, direction)

    const place = (list: number[], side: 1 | -1) => {
      const stackN = this.stackSize(side)
      list.forEach((k, rank) => {
        const lm = this.acquire(k)
        ;(side === 1 ? this.rightGroup : this.leftContent).add(lm.mesh)
        // Very long novels can have thinner sheets than the depth buffer
        // resolves. Keep the hidden meshes below the ink on the top sheet.
        const h = this.tb + this.t * stackN - Math.max(this.t, 0.0005) * rank
        const env: SimEnv = { gravity: 0, rootZ: 0, surface: (x) => this.profile(h, Math.abs(x)) }
        this.tmpSim.rest(side, env, 0.006)
        // replicate row 0 across rows (resting leaves are straight along y)
        const s = this.tmpSim
        for (let r = 1; r < s.R; r++) {
          for (let i = 0; i < s.N; i++) {
            s.x[r * s.N + i] = s.x[i]
            s.z[r * s.N + i] = s.z[i]
          }
        }
        const peelHere = rank === 0 && side === this.peelSide ? this.peel : 0
        lm.write(s, peelHere, this.peelV, side === -1 ? fold : undefined)
      })
    }
    place(R, 1)
    place(L, -1)
    this.updateStacks(fold)
    this.restDirty = false
  }

  private updateStacks(fold?: GutterFold) {
    // fractional contribution of leaves that are in flight keeps thickness continuous
    let fly = 0
    for (const f of this.flyers) fly += this.singlePage ? f.phi / Math.PI : f.sim.progress()
    const flyCount = this.flyers.length
    const hR = this.tb + this.t * (this.stackSize(1) + (flyCount - fly))
    const hL = this.tb + this.t * (this.stackSize(-1) + fly)
    const fanR = this.fanStack(this.backBoard, 1, hR)
    const fanL = this.fanStack(this.frontBoard, -1, hL)
    this.blockR.update(this.tb, (ax) => this.profile(hR, ax) - 0.001, fanR)
    this.blockL.update(this.tb, (ax) => this.profile(hL, ax) - 0.001, fanL, fold)
    this.blockR.mesh.visible = !this.singlePage && hR > this.tb + 1e-6
    this.blockL.mesh.visible = !this.singlePage && hL > this.tb + 1e-6
    this.binding.update(Math.PI - this.psi, this.profile(hR, this.binding.joint), this.profile(hL, this.binding.joint))
  }

  private fanStack(board: THREE.Mesh, side: 1 | -1, height: number) {
    const depth = Math.max(0, height - this.tb)
    const portion = depth / (2 * (this.zh - this.tb))
    // The extra width offsets perspective foreshortening. Keep a small lip even
    // on the thin side and retract it into the binding when the book closes.
    const fan = smooth(this.open01) * (0.21 * depth + 0.27 * portion + 0.08 * Math.min(1, portion * 14))
    const width = this.W + this.OH - this.binding.joint
    board.scale.x = 1 + fan / width
    board.position.x = side * (this.binding.joint + (width + fan) / 2)
    return fan
  }

  pickEdge(ray: THREE.Raycaster) {
    if (this.singlePage || !this.fullyOpen || this.busy) return
    for (const side of [-1, 1] as const) {
      const fraction = (side < 0 ? this.blockL : this.blockR).pick(ray)
      if (fraction !== undefined) return { side, fraction }
    }
  }

  /* ------------------------------- open / close ------------------------------ */

  get rightBoardRaised() {
    return this.closingRight
  }

  get backFacing() {
    return this.closingRight !== this.rtl && (!this.isOpen || !this.fullyOpen)
  }

  private chooseCover(back: boolean) {
    this.closingRight = back !== this.rtl
    if (back && this.makeBack && !this.backMaterial.map) {
      this.backMaterial.map = this.makeBack()
      this.backMaterial.color.set(0xffffff)
      this.backMaterial.needsUpdate = true
    }
  }

  private applyPsi(force = false) {
    if (!force && Math.abs(this.psi - this.lastPsi) < 1e-5) return
    this.lastPsi = this.psi
    const theta = Math.PI - this.psi
    this.leftPivot.rotation.y = theta
    if (theta === 0 && this.isOpen && !this.psiHeld) this.closingRight = false
    // Counter-rotate the entire binding around the spine when closing the
    // right board. The left stack stays on the desk and the verso faces up.
    const a = this.closingRight ? theta : 0
    this.hinge.rotation.y = -a
    this.hinge.position.set(this.zh * Math.sin(a), 0, this.zh * (1 - Math.cos(a)))
    this.group.position.x = this.desktopSingleSheet
      ? -this.W / 2
      : (this.closingRight ? 1 : -1) * (this.W / 2 + this.zh * 0.1) * (1 - this.open01)
    this.restDirty = true
  }

  get isOpen() {
    return this.psiTarget > Math.PI * 0.5
  }

  get fullyOpen() {
    return this.psi > Math.PI - 0.01
  }

  setOpen(open: boolean, back = false) {
    if (this.flyers.length) return
    if (!open && this.fullyOpen) this.chooseCover(back)
    this.psiTarget = open ? Math.PI : 0
  }

  /** Seek the existing binding geometry without running the interactive cover spring. */
  seekOpening(fraction: number) {
    this.psi = this.psiTarget = clamp(fraction, 0, 1) * Math.PI
    this.psiVel = 0
    this.psiHeld = false
    this.applyPsi()
  }

  /** hinge angle for the cover tip at book-local x (cover dragging) */
  coverAngleForX(x: number) {
    if (this.closingRight) x = -x
    const Wb = this.W + this.OH
    const theta = Math.acos(clamp(-x / Wb, -1, 1))
    return Math.PI - theta
  }

  beginCoverDrag(back = this.backFacing) {
    if (this.fullyOpen) this.chooseCover(back)
    this.psiHeld = true
    this.psiTarget = this.psi
  }

  moveCoverDrag(x: number) {
    this.psiTarget = this.coverAngleForX(x)
  }

  endCoverDrag(vx: number, moved: boolean) {
    this.psiHeld = false
    if (this.closingRight) vx = -vx
    const openish = this.psiTarget > Math.PI * 0.5 || vx < -2.5
    const closeish = vx > 2.5
    if (!moved) this.psiTarget = this.psi > Math.PI * 0.5 ? 0 : Math.PI
    else this.psiTarget = closeish ? 0 : openish ? Math.PI : 0
  }

  /* ------------------------------- turning ------------------------------- */

  get turned() {
    let c = this.nL
    for (const f of this.flyers) if (f.targetPhi > Math.PI / 2) c++
    return c
  }

  get settledTurned() {
    return this.nL
  }

  get hasHeldLeaf() {
    return this.flyers.some((f) => f.held)
  }

  get coverHeld() {
    return this.psiHeld
  }

  isLeafFlying(k: number) {
    return this.flyers.some((f) => f.k === k)
  }

  /** Whether a flying leaf is descending close enough to cover a bookmark resting on `side`. */
  isSideCoveredByLandingLeaf(side: 1 | -1): boolean {
    const targetPhi = side === 1 ? 0 : Math.PI
    return this.flyers.some((f) => f.targetPhi === targetPhi && Math.abs(f.phi - targetPhi) < 0.36)
  }

  /**
   * Sample the world-space 3D frame of a flying leaf `k` across `[uCenter - halfU, uCenter + halfU]`
   * at height fraction `vCenter`, so a rigid bookmark rides naturally on its front face as it turns.
   */
  flyingLeafFrame(
    k: number,
    uCenter: number,
    vCenter: number,
    halfU: number,
  ): {
    x: number
    z: number
    angle: number
    tx: number
    tz: number
    nx: number
    nz: number
    bowFront: number
    foreX: number
    foreZ: number
  } | null {
    const f = this.flyers.find((fl) => fl.k === k)
    if (!f) return null
    const u0 = clamp(uCenter - halfU, 0.02, 0.96)
    const u1 = clamp(uCenter + halfU, 0.04, 0.98)
    const vRef = clamp(vCenter, 0.05, 0.98)
    const p0 = f.mesh.pointAt(u0, vRef, new THREE.Vector3())
    const p1 = f.mesh.pointAt(u1, vRef, new THREE.Vector3())
    const pFore = f.mesh.pointAt(1, vRef, new THREE.Vector3())
    const dx = p1.x - p0.x
    const dz = p1.z - p0.z
    const len = Math.hypot(dx, dz) || 1
    const tx = dx / len
    const tz = dz / len
    // Front (+page) normal: (0, +1) on right stack, (-1, 0) upright, (0, -1) on left stack.
    const nx = -tz
    const nz = tx
    let angle = Math.atan2(tz, tx)
    if (angle < -Math.PI * 0.5) angle += Math.PI * 2
    const midX = (p0.x + p1.x) * 0.5
    const midZ = (p0.z + p1.z) * 0.5
    const sample = new THREE.Vector3()
    let bowFront = 0
    for (const v of [clamp(vRef - 0.16, 0.04, 0.98), vRef, clamp(vRef + 0.06, 0.04, 0.99)]) {
      for (let s = 0; s <= 4; s++) {
        const u = u0 + ((u1 - u0) * s) / 4
        f.mesh.pointAt(u, v, sample)
        const proj = (sample.x - midX) * nx + (sample.z - midZ) * nz
        if (proj > bowFront) bowFront = proj
      }
    }
    const gx = this.group.position.x
    return {
      x: gx + midX,
      z: midZ,
      angle,
      tx,
      tz,
      nx,
      nz,
      bowFront,
      foreX: gx + pFore.x,
      foreZ: pFore.z,
    }
  }

  /** a cover drag that was never completed: settle on the nearest rest angle instead of hovering half-open */
  abortCoverDrag() {
    if (!this.psiHeld) return
    this.psiHeld = false
    this.psiTarget = this.psiTarget > Math.PI * 0.5 ? Math.PI : 0
  }

  get busy() {
    return this.flyers.length > 0 || Math.abs(this.psi - this.psiTarget) > 0.002 || this.psiHeld
  }

  get isStatic() {
    return !this.busy && Math.abs(this.peel - this.peelTarget) < 0.002
      && (this.peel === 0 || Math.abs(this.peelV - this.peelTargetV) < 0.001)
  }

  private spawnFlyer(k: number, fromSide: 1 | -1): Flyer {
    const mesh = this.acquire(k)
    this.group.add(mesh.mesh)
    const sim = new LeafSim(this.W, this.H)
    const f: Flyer = {
      k,
      sim,
      mesh,
      mode: 'auto',
      phi: fromSide === 1 ? 0 : Math.PI,
      phiVel: 0,
      targetPhi: fromSide === 1 ? Math.PI : 0,
      fromSide,
      u: 0.9,
      v: 0.5,
      held: false,
      pointerPhi: 0,
      pointerV: 0.5,
      grabV: 0.5,
      flex: 0,
      flexVel: 0,
      peel: 0,
      peelV: this.peelV,
      delay: 0,
      age: 0,
      rank: this.flyers.length,
      moved: false,
    }
    // remove from resting stacks
    if (fromSide === 1) {
      this.st[k] = 2
      this.nR--
    } else {
      this.st[k] = 2
      this.nL--
    }
    this.flyers.push(f)
    // The hover/flutter peel belongs to the leaf that was on top of the stack, which is exactly the leaf now in flight.
    // Hand it over and clear it here; otherwise rebuildRest keeps applying it to the leaf underneath, whose lifted
    // edge pokes through the flyer for the first frames (the "page underneath flashes on mouse-down" bug).
    if (this.peelSide === fromSide) {
      if (this.peel > 0) {
        f.peel = this.peel
        f.peelV = this.peelV
      }
      this.peel = 0
      this.peelTarget = 0
    }
    const env = this.envFor(f)
    const stackN = this.stackSize(fromSide)
    const h = this.tb + this.t * (stackN + 1) + this.flyerRank(f)
    // Inherit the departing stack even at x=0, where the two-sided collision surface
    // chooses the right stack. Otherwise a left leaf starts from the wrong hinge height.
    sim.rest(fromSide, { ...env, surface: (x) => this.profile(h, Math.abs(x)) + TURN_CLEARANCE }, 0.006)
    if (this.singlePage) mesh.writePhoneCurl(f.phi / Math.PI, f.grabV, f.v, this.tb + .006 + TURN_CLEARANCE)
    else mesh.write(sim, f.peel, f.peelV)
    this.restDirty = true
    this.rebuildRest(fromSide)
    return f
  }

  /** Begin a physical drag on the top leaf of a side. */
  beginDrag(side: 1 | -1, u: number, v: number): boolean {
    if (!this.fullyOpen || this.psiTarget < Math.PI - 0.01) return false
    if (!this.canStartTurn(side)) return false
    const list = this.restList(side, 1)
    if (!list.length) return false
    this.setPeel(0, side, 0.5)
    const f = this.spawnFlyer(list[0], side)
    f.mode = 'drag'
    f.held = true
    f.u = clamp(u, 0.55, 0.97)
    // fingers pinch the middle of the fore-edge unless the grab clearly started at a corner
    const k = smooth(clamp((Math.abs(v - 0.5) - 0.2) / 0.2, 0, 1))
    f.grabV = clamp(0.5 + (v - 0.5) * (0.35 + 0.65 * k), 0.04, 0.96)
    if (this.singlePage) f.grabV = clamp(v, .04, .96)
    f.v = f.grabV
    f.pointerV = f.grabV
    f.pointerPhi = f.phi
    return true
  }

  moveDrag(x: number, y: number) {
    const f = this.flyers.find((q) => q.held)
    if (!f) return
    const d = this.W * f.u
    // solve phi from pointer x: the held point sits at the end of the curled arc, which is monotone in phi
    let lo = 0
    let hi = Math.PI
    for (let i = 0; i < 18; i++) {
      const mid = (lo + hi) / 2
      if (curlReach(mid, f.fromSide, f.v, f.u, this.W).x > x) lo = mid
      else hi = mid
    }
    const phi = (lo + hi) / 2
    // The exact "tip follows the pointer" angle is hypersensitive near the page plane (a few pixels lift the sheet
    // far), so blend it with a linear travel mapping; both agree at rest, at the vertical and when fully turned.
    const lin = Math.PI * clamp((d - x) / (2 * d), 0, 1)
    f.pointerPhi = 0.5 * phi + 0.5 * lin
    f.pointerV = clamp(f.grabV + 0.3 * ((y + this.H / 2) / this.H - f.grabV), 0.04, 0.96)
    f.moved = true
  }

  movePhoneDrag(dx: number, pointerV: number) {
    const f = this.flyers.find(q => q.held)
    if (!f || !this.singlePage) return
    const start = f.fromSide === 1 ? 0 : Math.PI
    f.pointerPhi = clamp(start - dx / PHONE_CURL_TRAVEL * Math.PI, 0, Math.PI)
    f.pointerV = clamp(pointerV, 0, 1)
    f.moved = true
  }

  endDrag(vx: number, moved: boolean, motion: 'natural' | 'quick' = 'natural') {
    const f = this.flyers.find((q) => q.held)
    if (!f) return
    f.held = false
    f.mode = 'auto'
    // choose destination from position and flick
    const forward = f.fromSide === 1
    const progress = forward ? f.pointerPhi : Math.PI - f.pointerPhi
    if (this.singlePage) {
      f.phi = f.pointerPhi; f.v = f.pointerV
      const commit = phoneTurnCommits(progress / Math.PI * PHONE_CURL_TRAVEL, -vx * f.fromSide / 12)
      f.targetPhi = commit ? (forward ? Math.PI : 0) : forward ? 0 : Math.PI
      return
    }
    let toOther = progress > Math.PI * 0.46
    if (!moved) toOther = true
    else {
      const flick = forward ? vx < -6 : vx > 6
      const back = forward ? vx > 9 : vx < -9
      if (flick && progress > 0.12) toOther = true
      if (back) toOther = false
    }
    f.targetPhi = toOther ? (forward ? Math.PI : 0) : forward ? 0 : Math.PI
    if (!moved && motion === 'quick') this.startQuickTurn(f)
  }

  cancelDrag() {
    const f = this.flyers.find(q => q.held)
    if (!f) return
    f.held = false
    f.mode = 'auto'
    f.targetPhi = f.fromSide === 1 ? 0 : Math.PI
  }

  private startQuickTurn(f: Flyer, handoff = false) {
    f.mode = 'auto'
    f.quick = {
      startAngle: f.phi,
      startAge: f.age,
      duration: handoff ? HANDOFF_SECONDS : QUICK_TURN_SECONDS,
      handoff,
    }
  }

  /** Turn n leaves in direction (+1 forward, -1 backward), with a short stagger. */
  turn(dir: 1 | -1, count = 1, motion: 'natural' | 'quick' = 'natural'): number {
    if (!this.fullyOpen) return 0
    // Keyboard input should not wait for the natural spring's long settling tail.
    // Finish released mouse/toolbar leaves from their current angle, then admit
    // the queued key. Keep the ordering barrier until they land (also on reversal).
    if (motion === 'quick' && this.flyers.some(f => !f.quick || f.quick.handoff)) {
      if (!this.hasHeldLeaf && !this.psiHeld) {
        for (const f of this.flyers) {
          if (f.quick) continue
          this.startQuickTurn(f, true)
          f.delay = 0
        }
      }
      return 0
    }
    let done = 0
    for (let i = 0; i < count; i++) {
      const side: 1 | -1 = dir === 1 ? 1 : -1
      if (!this.canStartTurn(side)) break
      const list = this.restList(side, 1)
      if (!list.length) break
      const f = this.spawnFlyer(list[0], side)
      if (motion === 'quick') this.startQuickTurn(f)
      f.delay = i * 0.07
      f.u = 0.95
      f.v = 0.5
      f.sim.pin = null
      done++
    }
    return done
  }

  /** All entry points share the same ordering rule: sheets in flight cannot cross each other. */
  private canStartTurn(side: 1 | -1) {
    if (this.singlePage && this.flyers.length) return false
    if (this.singlePage && side === 1 && this.nR <= 1) return false
    return !this.hasHeldLeaf && !this.psiHeld && this.flyers.length < 6 &&
      this.flyers.every((f) => f.fromSide === side && f.targetPhi === (side === 1 ? Math.PI : 0))
  }

  /** The window may discard resting leaves at either end, never a flying one. */
  canSlideWindow(count: number, delta: number, samePage: (page: number) => boolean) {
    if (!Number.isInteger(delta) || !Number.isInteger(count) ||
        this.nL + delta < 0 || this.nR + count - this.N - delta < 0) return false
    // Sheets can land out of order. Check the actual top faces of both
    // piles and both sides of every moving sheet, even during a drag.
    const right = this.restList(1, 1)[0]
    const left = this.restList(-1, 1)[0]
    const step = this.singlePage ? 1 : 2
    return (right === undefined || samePage(right * step)) &&
      (this.singlePage || left === undefined || samePage(left * 2 + 1)) &&
      this.flyers.every(({ k }) => k + delta >= 0 && k + delta < count &&
        samePage(k * step) && (this.singlePage || samePage(k * step + 1)))
  }

  /** Readdress a TXT stack without interrupting the motion of any leaf.
   * Unlike jumpTo, this keeps the simulation, drag, shadows and settle event. */
  slideWindow(count: number, delta: number, first: number, last: number, chapters: number) {
    const total = this.before + this.N + this.after
    const block = total * this.t
    this.before = !first || this.singlePage ? 0 : Math.max(1, this.before - delta)
    this.after = last + 1 === chapters || this.singlePage ? 0 : Math.max(1, total - this.before - count)
    this.t = block / (this.before + count + this.after)
    const states = new Uint8Array(count)
    if (delta > 0) states.fill(1, 0, delta)
    states.set(this.st.subarray(Math.max(0, -delta), count - delta), Math.max(0, delta))
    this.st = states
    this.nL += delta
    this.nR += count - this.N - delta
    this.N = count
    for (const k of [...this.used.keys()]) if (k + delta < 0 || k + delta >= count) this.release(k)
    if (delta) {
      for (const f of this.flyers) f.k += delta
      const moved = new Map<number, LeafMesh>()
      for (const [k, mesh] of this.used) {
        mesh.key = k + delta
        moved.set(mesh.key, mesh)
      }
      this.used = moved
    }
    // A former padding face may now have text. Rebind before the next frame.
    this.onLeavesChanged?.(new Set(this.used.keys()), this.turned)
    this.refreshTextures()
    this.restDirty = true
  }

  /** A distant TXT seek replaces the contents of the stack, not the binding.
   * Recycle even leaves with identical local numbers: their textures changed. */
  jumpWindow(count: number, range: NonNullable<BookOptions['chapterWindow']>, turned: number) {
    const depth = windowDepth(count, range)
    const block = this.t * (this.before + this.N + this.after)
    for (const k of this.used.keys()) this.release(k)
    this.before = depth.before
    this.after = depth.after
    this.N = count
    this.t = block / (this.before + count + this.after)
    this.st = new Uint8Array(count)
    this.peel = this.peelTarget = 0
    this.jumpTo(turned, true)
  }

  /** instantly rebase the book so that `turned` leaves lie on the left (no animation). */
  jumpTo(turned: number, silent = false) {
    // A direct text seek records the exact offset itself, even if it
    // interrupted a turn that was about to emit a spread-level position.
    if (silent) this.wasStatic = true
    for (const f of this.flyers) this.release(f.k)
    this.flyers = []
    const T = clamp(turned, 0, this.singlePage ? this.N - 1 : this.N)
    for (let k = 0; k < this.N; k++) this.st[k] = k < T ? 1 : 0
    this.nL = T
    this.nR = this.N - T
    this.restDirty = true
  }

  setPeel(amount: number, side: 1 | -1, v: number) {
    this.peelTarget = amount
    if (amount > 0) {
      const targetV = clamp(v, 0, 1)
      // A fresh hover starts under the pointer; an existing lift follows it smoothly.
      if (this.peelSide !== side || this.peel === 0) {
        this.peelV = targetV
        this.restDirty = true
      }
      this.peelSide = side
      this.peelTargetV = targetV
    }
  }

  get peelAmount() {
    return this.peelTarget
  }

  setLightDir(v: THREE.Vector3) {
    this.lightDirV.copy(v)
    for (const lm of [...this.used.values(), ...this.pool]) lm.uniforms.uLightDirV.value.copy(v)
  }

  /* -------------------------------- stepping ------------------------------- */

  update(dt: number) {
    dt = Math.min(dt, 1 / 20)

    // cover hinge: critically damped spring
    if (Math.abs(this.psi - this.psiTarget) > 1e-4 || Math.abs(this.psiVel) > 1e-3) {
      const k = this.psiHeld ? 220 : 46
      const c = this.psiHeld ? 28 : 9.5
      const sub = 4
      const h = dt / sub
      for (let i = 0; i < sub; i++) {
        this.psiVel += (k * (this.psiTarget - this.psi) - c * this.psiVel) * h
        this.psi = clamp(this.psi + this.psiVel * h, 0, Math.PI)
        if (this.psi === 0 || this.psi === Math.PI) this.psiVel *= 0.3
      }
      if (Math.abs(this.psi - this.psiTarget) < 1e-3 && Math.abs(this.psiVel) < 0.01) {
        this.psi = this.psiTarget
        this.psiVel = 0
      }
      this.applyPsi()
    }

    // hover peel easing
    const wasPeel = this.peel
    const wasPeelV = this.peelV
    this.peel += (this.peelTarget - this.peel) * (1 - Math.exp(-dt * 12))
    if (Math.abs(this.peel - this.peelTarget) < 0.002) this.peel = this.peelTarget
    this.peelV += (this.peelTargetV - this.peelV) * (1 - Math.exp(-dt * 18))
    if (Math.abs(this.peelV - this.peelTargetV) < 0.001) this.peelV = this.peelTargetV
    if ((this.peel !== wasPeel || this.peelV !== wasPeelV) && this.flyers.length === 0) this.restDirty = true

    // leaves
    if (this.flyers.length) {
      if (this.singlePage) this.stepPhoneFlyers(dt)
      else {
        this.acc += dt
        const h = 1 / 240
        let steps = 0
        while (this.acc >= h && steps < 12) {
          this.stepFlyers(h)
          this.acc -= h
          steps++
        }
        if (steps === 12) this.acc = 0
      }
      this.finishFlyers()
      for (const f of this.flyers) {
        if (this.singlePage) {
          f.mesh.writePhoneCurl(f.phi / Math.PI, f.grabV, f.v, this.tb + .006 + TURN_CLEARANCE)
          continue
        }
        if (f.peel > 0 && (!f.held || f.moved)) {
          f.peel *= Math.exp(-dt * 9)
          if (f.peel < 0.003) f.peel = 0
        }
        // the carried peel is a local lift of the flat leaf, so it fades as soon as the leaf leaves the stack
        const q = f.fromSide === 1 ? f.phi : Math.PI - f.phi
        const gate = f.peel > 0 ? clamp(1 - q / 0.5, 0, 1) : 0
        f.mesh.write(f.sim, f.peel * gate, f.peelV)
      }
      this.restDirty = true
    }
    if (this.restDirty) this.rebuildRest()

    this.syncShadowRig()

    const stat = this.isStatic
    if (stat && !this.wasStatic) this.onSettle?.(this.nL, this.psi > Math.PI * 0.5)
    this.wasStatic = stat
  }

  private shadowActive = false

  /** publish the sections of the (up to two) most upright flying leaves for the soft page shadow in the paper shader */
  private syncShadowRig() {
    const fl = this.flyers
    if (!fl.length) {
      if (this.shadowActive) {
        this.shadowActive = false
        shadowRig.uShN.value = 0
        shadowRig.uShOpacity.value.fill(0)
        for (const lm of this.used.values()) {
          lm.uniforms.uShRecv.value = 0
          lm.uniforms.uShSelf.value = -1
        }
      }
      return
    }
    this.shadowActive = true
    const tex = shadowRig.uShTex.value!
    const data = tex.image.data as Float32Array
    const pick = fl
      .filter((f) => f.delay <= 0)
      .sort((a, b) => Math.abs(a.phi - Math.PI / 2) - Math.abs(b.phi - Math.PI / 2))
      .slice(0, SH_SLOTS)
    const rows = [0, GRID_V >> 1, GRID_V - 1]
    shadowRig.uShOpacity.value.fill(0)
    pick.forEach((f, s) => {
      // Fade each caster with its own landing, before its slot is removed.
      shadowRig.uShOpacity.value[s] = 1 - quickLandingAmount(f)
      f.mesh.mesh.updateWorldMatrix(true, false)
      rows.forEach((j, r) => f.mesh.exportRow(data, (s * SH_ROWS + r) * SH_COLS, SH_COLS, j, f.mesh.mesh.matrixWorld))
    })
    tex.needsUpdate = true
    shadowRig.uShN.value = pick.length
    const topR = this.restList(1, 1)[0]
    const topL = this.restList(-1, 1)[0]
    const flying = new Map<number, number>()
    pick.forEach((f, s) => flying.set(f.k, s))
    for (const [k, lm] of this.used) {
      const slot = flying.get(k)
      lm.uniforms.uShSelf.value = slot ?? -1
      lm.uniforms.uShRecv.value = k === topR || k === topL || fl.some((f) => f.k === k) ? 1 : 0
    }
  }

  private stepFlyers(h: number) {
    for (const f of this.flyers) {
      if (f.delay > 0) {
        f.delay -= h
        continue
      }
      f.age += h
      const env = this.envFor(f)
      const p = f.sim.progress()
      const rootZ = this.rootZ(f, f.fromSide === 1 ? p : p)
      env.rootZ = rootZ
      if (f.mode === 'drag') {
        const a = Math.min(1, h * 24)
        const prev = f.phi
        f.phi += (f.pointerPhi - f.phi) * a
        f.phiVel = (f.phi - prev) / h
        f.v += (f.pointerV - f.v) * Math.min(1, h * 14)
      } else if (f.mode === 'auto' && f.quick) {
        // Discrete turns follow a short fixed curve from the leaf's current angle.
        const { startAngle: start, duration } = f.quick
        const t = clamp(quickProgress(f.age, f.quick), 0, 1)
        const travel = f.targetPhi - start
        f.phi = start + travel * (1 - (1 - t) ** 3)
        f.phiVel = travel * 3 * (1 - t) ** 2 / duration
      } else if (f.mode === 'auto') {
        const k = 22
        // firmer damping on the last stretch so the leaf glides down instead of dropping
        const c = 6.4 + 3.4 * (1 - clamp(Math.abs(f.targetPhi - f.phi) / 1.1, 0, 1))
        f.phiVel += (k * (f.targetPhi - f.phi) - c * f.phiVel) * h
        f.phi += f.phiVel * h
        if (Math.abs(f.phi - f.targetPhi) < 0.07 && Math.abs(f.phiVel) < 1) {
          f.mode = 'free'
          f.sim.pin = null
        }
      }
      if (f.mode !== 'free') {
        // paper flex: the sheet bows further the faster it is carried, and rings once when it stops
        const travel = f.phiVel * f.fromSide
        const flexTarget = clamp(travel * 0.035, -0.12, 0.26)
        const wf = 22
        f.flexVel += (wf * wf * (flexTarget - f.flex) - 2 * 0.4 * wf * f.flexVel) * h
        f.flex += f.flexVel * h
        const phi = clamp(f.phi, -0.02, Math.PI + 0.02)
        const d = this.W * f.u * (1 - 0.07 * Math.sin(phi))
        f.sim.pin = {
          u: f.u,
          v: f.v,
          sigma: f.mode === 'drag' ? 0.62 : 0.8,
          x: d * Math.cos(phi),
          z: rootZ + d * Math.sin(phi),
          strength: f.mode === 'drag' ? 0.8 : 0.62,
          shape: { phi, fromSide: f.fromSide, flex: f.quick ? f.flex * Math.sin(phi) : f.flex },
        }
      }
      f.sim.step(h, env, rootZ)
      if (f.quick) this.blendQuickLanding(f)
    }
  }

  private stepPhoneFlyers(dt: number) {
    for (const f of this.flyers) {
      f.age += dt
      if (f.held) {
        // Direct manipulation: no spring lag, overshoot, or geometry changes while held still.
        f.phi = f.pointerPhi
        f.v = f.pointerV
      } else {
        f.phoneRelease ??= { from: f.phi, time: 0, duration: .18 + .12 * Math.abs(f.targetPhi - f.phi) / Math.PI }
        const release = f.phoneRelease
        release.time += dt
        const t = clamp(release.time / release.duration, 0, 1)
        f.phi = release.from + (f.targetPhi - release.from) * (1 - (1 - t) ** 3)
      }
    }
  }

  /** Match the destination gutter before replacing a flying leaf with resting ink. */
  private blendQuickLanding(f: Flyer) {
    const blend = quickLandingAmount(f)
    if (!blend) return
    f.peel *= 1 - blend
    const side = f.targetPhi > Math.PI / 2 ? -1 : 1
    // Earlier leaves land underneath this one, including simultaneous key presses.
    const incoming = this.flyers.filter(q => q.targetPhi === f.targetPhi && (side === -1 ? q.k <= f.k : q.k >= f.k)).length
    const height = this.tb + this.t * (this.stackSize(side) + incoming)
    if (f.landing?.side !== side || f.landing.height !== height) {
      this.tmpSim.rest(side, { gravity: 0, rootZ: 0, surface: x => this.profile(height, Math.abs(x)) }, 0.006)
      f.landing = { side, height, x: this.tmpSim.x.slice(0, this.tmpSim.N), z: this.tmpSim.z.slice(0, this.tmpSim.N) }
    }
    const { sim, landing } = f
    for (let i = 0; i < sim.x.length; i++) {
      const col = i % sim.N
      const dx = (landing.x[col] - sim.x[i]) * blend
      const dz = (landing.z[col] - sim.z[i]) * blend
      sim.x[i] += dx; sim.px[i] += dx
      sim.z[i] += dz; sim.pz[i] += dz
    }
  }

  private finishFlyers() {
    let changed = false
    for (let i = this.flyers.length - 1; i >= 0; i--) {
      const f = this.flyers[i]
      const quickDone = f.quick && quickProgress(f.age, f.quick) >= 1
      const phoneDone = this.singlePage && !f.held && Math.abs(f.phi - f.targetPhi) < 1e-6
      if (this.singlePage ? !phoneDone : !quickDone && f.mode !== 'free') continue
      const p = f.sim.progress()
      const calm = f.sim.kineticEnergy(1 / 240) < 0.25
      if (phoneDone || quickDone || (calm && (p > 0.985 || p < 0.015)) || f.age > 3.5) {
        const side: 1 | -1 = f.targetPhi > Math.PI / 2 ? -1 : 1
        this.st[f.k] = side === -1 ? 1 : 0
        if (side === -1) this.nL++
        else this.nR++
        this.flyers.splice(i, 1)
        this.flyers.forEach((q, r) => (q.rank = r))
        changed = true
        this.group.remove(f.mesh.mesh)
      }
    }
    if (changed) {
      this.restDirty = true
      this.rebuildRest()
    }
  }

  /** surface height of the top leaf of a stack near the middle of the page */
  stackTop(side: 1 | -1) {
    const n = this.stackSize(side)
    return this.profile(this.tb + this.t * n, this.W * 0.5)
  }

  /** The visible resting sheet, including its curved gutter and any hover lift. */
  pageSurface(side: 1 | -1) {
    const key = this.restList(side, 1)[0]
    return key === undefined ? null : this.used.get(key) ?? null
  }

  /** pages visible on the open spread (left, right) given settled state */
  spreadLeaves() {
    return { left: this.nL - 1, right: this.nL }
  }

  /* ------------------------------ hit testing ------------------------------ */

  /** Convert book-local group coordinates (after the group offset) into zones. */
  zoneAt(x: number, y: number) {
    const { W, H } = this
    if (this.psi < 0.05 && !this.busy) {
      if (this.closingRight) x = -x
      const Wb = W + this.OH
      const Hb = H + this.OH * 2
      if (x >= -this.zh && x <= Wb && Math.abs(y) <= Hb / 2) return { zone: 'cover' as const, side: 1 as const, u: x / Wb, v: (y + H / 2) / H }
      return null
    }
    if (!this.fullyOpen) return null
    const inY = Math.abs(y) <= H / 2 + 0.35
    if (!inY) return null
    const side: 1 | -1 = x >= 0 ? 1 : -1
    const ax = Math.abs(x)
    if (ax > W + 0.5) return null
    return { zone: 'page' as const, side, u: ax / W, v: (y + H / 2) / H }
  }

  dispose() {
    this.jumpTo(this.nL)
    this.syncShadowRig()
    for (const lm of [...this.used.values(), ...this.pool]) lm.dispose()
    this.blockL.dispose()
    this.blockR.dispose()
    this.binding.dispose()
    this.frontBoard.geometry.dispose()
    this.backMaterial.map?.dispose()
    this.backMaterial.dispose()
    this.innerMat.dispose()
    this.frontMaterial.dispose()
  }
}
