import type { CanvasItem } from '../../../shared/canvas'
import { t } from '../i18n/runtime.ts'

export interface CanvasCardActionOverlay {
  item: CanvasItem
  layerOrder: number
  resizeOccluded: boolean
  pageLabel: string
  offPage: boolean
  topLeftX: number
  topLeftY: number
  topRightX: number
  topRightY: number
  bottomRightX: number
  bottomRightY: number
  bottomY: number
  widthPx: number
}

export interface CanvasCardActionCallbacks {
  onEdit(id: string): void
  onCommand(id: string): void
  onPin(id: string): void
  onCollapse(id: string): void
  onCopyMarkdown(id: string): void
  onExportPng(id: string): void
  onResize(id: string, width: number, commit: boolean): void
  onJump(id: string): void
  onDelete(id: string): void
}

const NS = 'http://www.w3.org/2000/svg'

function svgIcon(paths: string[], size = 14) {
  const s = document.createElementNS(NS, 'svg')
  s.setAttribute('viewBox', '0 0 24 24')
  s.setAttribute('width', String(size))
  s.setAttribute('height', String(size))
  s.setAttribute('fill', 'none')
  s.setAttribute('stroke', 'currentColor')
  s.setAttribute('stroke-width', '1.8')
  s.setAttribute('stroke-linecap', 'round')
  s.setAttribute('stroke-linejoin', 'round')
  s.setAttribute('aria-hidden', 'true')
  for (const d of paths) {
    const p = document.createElementNS(NS, 'path')
    p.setAttribute('d', d)
    s.appendChild(p)
  }
  return s
}

/** Screen-space micro-controls and bottom-right resize handle projected onto each visible 3D paper card. */
export class CanvasCardActionsLayer {
  private root = document.createElement('div')
  private bars = new Map<string, HTMLDivElement>()
  private handles = new Map<string, HTMLButtonElement>()
  private cbs: CanvasCardActionCallbacks

  constructor(parent: HTMLElement, cbs: CanvasCardActionCallbacks) {
    this.cbs = cbs
    this.root.className = 'canvas-card-actions-layer'
    this.root.dataset.ui = ''
    parent.appendChild(this.root)
  }

  private createBar(id: string): HTMLDivElement {
    const bar = document.createElement('div')
    bar.className = 'canvas-card-actions'
    bar.dataset.canvasId = id
    bar.dataset.ui = ''
    bar.addEventListener('pointerdown', (e) => e.stopPropagation())
    bar.addEventListener('mousedown', (e) => e.stopPropagation())
    bar.addEventListener('click', (e) => e.stopPropagation())

    const makeBtn = (role: string, title: string, paths: string[], onClick: () => void) => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = `cca-btn cca-${role}`
      btn.dataset.role = role
      btn.title = title
      btn.setAttribute('aria-label', title)
      btn.appendChild(svgIcon(paths))
      btn.addEventListener('click', onClick)
      return btn
    }

    const badge = document.createElement('button')
    badge.type = 'button'
    badge.className = 'cca-page-badge'
    badge.dataset.role = 'jump'
    badge.title = t('跳回原文所在页')
    badge.addEventListener('click', () => this.cbs.onJump(id))

    const editBtn = makeBtn(
      'edit',
      t('在 Excalidraw 中编辑'),
      ['M12 20h9', 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z'],
      () => this.cbs.onEdit(id),
    )
    const cmdBtn = makeBtn(
      'command',
      t('Agent 指令 / 修改'),
      ['M12 3l1.8 4.9L19 9.7l-5.2 1.8L12 16.5l-1.8-5L5 9.7l5.2-1.8L12 3z', 'M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15z'],
      () => this.cbs.onCommand(id),
    )
    const copyBtn = makeBtn(
      'copy',
      t('复制为 Markdown'),
      ['M9 9h10v10H9z', 'M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1'],
      () => this.cbs.onCopyMarkdown(id),
    )
    const pngBtn = makeBtn(
      'export',
      t('导出 PNG'),
      ['M12 3v12', 'm7 10 5 5 5-5', 'M5 21h14'],
      () => this.cbs.onExportPng(id),
    )
    const pinBtn = makeBtn(
      'pin',
      t('钉住跨页常驻'),
      ['M12 17v5', 'M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16h14v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7h1V5H8v2h1v3.76z'],
      () => this.cbs.onPin(id),
    )
    const collapseBtn = makeBtn(
      'collapse',
      t('折叠纸卡'),
      ['m6 15 6-6 6 6'],
      () => this.cbs.onCollapse(id),
    )
    const delBtn = makeBtn(
      'delete',
      t('删除纸卡'),
      ['M3 6h18', 'M8 6V4h8v2', 'M19 6l-1 14H6L5 6'],
      () => this.cbs.onDelete(id),
    )

    bar.append(badge, editBtn, cmdBtn, copyBtn, pngBtn, pinBtn, collapseBtn, delBtn)
    return bar
  }

  private createResizeHandle(id: string): HTMLButtonElement {
    const h = document.createElement('button')
    h.type = 'button'
    h.className = 'canvas-card-resize'
    h.dataset.canvasId = id
    h.dataset.role = 'resize'
    h.dataset.ui = ''
    h.title = t('拖拽调整纸卡大小')
    h.setAttribute('aria-label', t('拖拽调整纸卡大小'))
    h.appendChild(svgIcon(['M15 9l-6 6', 'M15 14v1h-1', 'M19 5L5 19'], 12))

    h.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return
      e.preventDefault()
      e.stopPropagation()
      const startX = e.clientX
      const startWidthWorld = Number(h.dataset.worldWidth || '7.6')
      const startWidthPx = Math.max(40, Number(h.dataset.screenWidth || '320'))
      let latestWidth = startWidthWorld
      h.setPointerCapture?.(e.pointerId)

      const onMove = (me: PointerEvent) => {
        const dx = me.clientX - startX
        const scale = (startWidthPx + dx) / startWidthPx
        latestWidth = Math.min(16, Math.max(4.2, Number((startWidthWorld * scale).toFixed(2))))
        this.cbs.onResize(id, latestWidth, false)
      }
      const onEnd = () => {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onEnd)
        window.removeEventListener('pointercancel', onEnd)
        if (Math.abs(latestWidth - startWidthWorld) > 0.05) {
          this.cbs.onResize(id, latestWidth, true)
        }
      }
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onEnd)
      window.addEventListener('pointercancel', onEnd)
    })
    h.addEventListener('mousedown', (e) => e.stopPropagation())
    h.addEventListener('click', (e) => e.stopPropagation())
    return h
  }

  update(overlays: CanvasCardActionOverlay[]) {
    const alive = new Set(overlays.map((o) => o.item.id))
    for (const [id, bar] of this.bars) {
      if (!alive.has(id)) {
        bar.remove()
        this.bars.delete(id)
      }
    }
    for (const [id, handle] of this.handles) {
      if (!alive.has(id)) {
        handle.remove()
        this.handles.delete(id)
      }
    }
    for (const o of overlays) {
      let bar = this.bars.get(o.item.id)
      if (!bar) {
        bar = this.createBar(o.item.id)
        this.bars.set(o.item.id, bar)
        this.root.appendChild(bar)
      }
      const badge = bar.querySelector<HTMLButtonElement>('[data-role="jump"]')!
      badge.textContent = o.pageLabel
      badge.hidden = !o.offPage
      const pinBtn = bar.querySelector<HTMLButtonElement>('[data-role="pin"]')!
      pinBtn.classList.toggle('is-active', o.item.pinned)
      pinBtn.setAttribute('aria-pressed', String(o.item.pinned))
      pinBtn.title = o.item.pinned ? t('取消钉住（仅本页显示）') : t('钉住跨页常驻')
      const collapseBtn = bar.querySelector<HTMLButtonElement>('[data-role="collapse"]')!
      collapseBtn.classList.toggle('is-collapsed', o.item.collapsed)
      collapseBtn.title = o.item.collapsed ? t('展开纸卡') : t('折叠纸卡')
      const editBtn = bar.querySelector<HTMLButtonElement>('[data-role="edit"]')!
      editBtn.disabled = o.item.status === 'running' || !o.item.scene
      const pngBtn = bar.querySelector<HTMLButtonElement>('[data-role="export"]')!
      pngBtn.disabled = o.item.status === 'running' || !o.item.scene

      const x = Math.round(Math.max(12, Math.min(window.innerWidth - 12, o.topRightX)))
      const y = Math.round(Math.max(44, Math.min(window.innerHeight - 60, o.topRightY - 6)))
      bar.style.transform = `translate(${x}px, ${y}px) translate(-100%, -100%)`
      bar.style.zIndex = String(o.layerOrder * 2 + 2)
      bar.style.opacity = o.widthPx < 44 ? '0' : '1'
      bar.style.pointerEvents = o.widthPx < 44 ? 'none' : 'auto'

      let handle = this.handles.get(o.item.id)
      if (!handle) {
        handle = this.createResizeHandle(o.item.id)
        this.handles.set(o.item.id, handle)
        this.root.appendChild(handle)
      }
      handle.hidden = o.item.collapsed || o.resizeOccluded
      handle.dataset.worldWidth = String(o.item.width)
      handle.dataset.screenWidth = String(o.widthPx)
      const hx = Math.round(Math.max(12, Math.min(window.innerWidth - 12, o.bottomRightX)))
      const hy = Math.round(Math.max(12, Math.min(window.innerHeight - 12, o.bottomRightY)))
      handle.style.transform = `translate(${hx}px, ${hy}px) translate(-75%, -75%)`
      handle.style.zIndex = String(o.layerOrder * 2 + 1)
      handle.style.opacity = o.widthPx < 60 || o.resizeOccluded ? '0' : '1'
      handle.style.pointerEvents = o.widthPx < 60 || o.item.collapsed || o.resizeOccluded ? 'none' : 'auto'
    }
  }

  dispose() {
    this.root.remove()
    this.bars.clear()
    this.handles.clear()
  }
}
