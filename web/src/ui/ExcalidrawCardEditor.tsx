import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { sceneBounds, type CanvasCitation, type CanvasItem, type CanvasSceneData } from '../../../shared/canvas'
import { loadExcalidraw } from '../engine/excalidrawLoader'
import type { ReaderScene } from '../engine/scene'
import { getLocale, t } from '../i18n'
import './canvas.css'

type ExcalidrawComponent = Awaited<ReturnType<typeof loadExcalidraw>>['Excalidraw']
type ExcalidrawApi = {
  scrollToContent: (
    target?: unknown,
    opts?: { fitToViewport?: boolean; viewportZoomFactor?: number; animate?: boolean },
  ) => void
}

export default function ExcalidrawCardEditor({
  item,
  scene,
  onSave,
  onClose,
  onJumpCitation,
}: {
  item: CanvasItem
  scene: ReaderScene | null
  onSave: (nextScene: CanvasSceneData) => Promise<void> | void
  onClose: () => void
  onJumpCitation: (cite: CanvasCitation) => void
}) {
  const [Comp, setComp] = useState<ExcalidrawComponent | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [showCites, setShowCites] = useState(item.citations.length > 0)
  const [saving, setSaving] = useState(false)
  const apiRef = useRef<ExcalidrawApi | null>(null)
  const latestRef = useRef<CanvasSceneData | null>(item.scene)
  const didFitRef = useRef(false)

  useLayoutEffect(() => {
    scene?.suspendInteraction(true)
    return () => {
      scene?.suspendInteraction(false)
    }
  }, [scene])

  useEffect(() => {
    let cancelled = false
    void Promise.all([
      loadExcalidraw(),
      import('@excalidraw/excalidraw/index.css'),
    ])
      .then(([mod]) => {
        if (!cancelled) setComp(() => mod.Excalidraw)
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : t('无法加载 Excalidraw 编辑器'))
      })
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('.excalidraw .Modal')) {
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      cancelled = true
      window.removeEventListener('keydown', onKey)
    }
  }, [onClose])

  useEffect(() => {
    if (!Comp || !apiRef.current || didFitRef.current) return
    didFitRef.current = true
    const id = requestAnimationFrame(() => {
      try {
        apiRef.current?.scrollToContent(item.scene?.elements ?? undefined, {
          fitToViewport: true,
          viewportZoomFactor: 0.84,
          animate: false,
        })
      } catch {
        /* ignore fit errors on empty canvas */
      }
    })
    return () => cancelAnimationFrame(id)
  }, [Comp, item.scene])

  const handleSave = async () => {
    const next = latestRef.current
    if (!next) {
      onClose()
      return
    }
    setSaving(true)
    try {
      const bounds = sceneBounds(next)
      await onSave({ ...next, width: bounds.width, height: bounds.height })
      onClose()
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className="excalidraw-card-editor"
      data-ui
      role="dialog"
      aria-modal="true"
      aria-label={t('编辑画布纸卡')}
      onMouseDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      <header className="ece-header">
        <div className="ece-title-wrap">
          <span className="ece-eyebrow">{t('Excalidraw 2D 编辑')}</span>
          <h2 className="ece-title">{item.title || t('书桌画布纸卡')}</h2>
        </div>
        <div className="ece-actions">
          {item.citations.length > 0 && (
            <button type="button" className="ece-btn" onClick={() => setShowCites((v) => !v)}>
              {t('来源引用')} ({item.citations.length})
            </button>
          )}
          <button type="button" className="ece-btn" onClick={onClose}>
            {t('取消')}
          </button>
          <button type="button" className="ece-btn primary" disabled={saving || !Comp} onClick={() => void handleSave()}>
            {saving ? t('正在保存…') : t('完成并保存')}
          </button>
        </div>
      </header>
      <div className="ece-body">
        <div className="ece-stage">
          {error ? (
            <div className="ece-loading" role="alert">{error}</div>
          ) : !Comp ? (
            <div className="ece-loading">{t('正在加载 Excalidraw 编辑器…')}</div>
          ) : (
            <Comp
              langCode={getLocale()}
              excalidrawAPI={(api) => {
                apiRef.current = api as unknown as ExcalidrawApi
                if (!didFitRef.current && item.scene?.elements?.length) {
                  didFitRef.current = true
                  requestAnimationFrame(() => {
                    try {
                      apiRef.current?.scrollToContent(item.scene!.elements, {
                        fitToViewport: true,
                        viewportZoomFactor: 0.84,
                        animate: false,
                      })
                    } catch {
                      /* noop */
                    }
                  })
                }
              }}
              initialData={{
                elements: (item.scene?.elements ?? []) as never,
                appState: {
                  viewBackgroundColor: item.scene?.appState?.viewBackgroundColor ?? '#fbf6ec',
                  currentItemFontFamily: item.scene?.appState?.currentItemFontFamily ?? 5,
                  currentItemRoughness: item.scene?.appState?.currentItemRoughness ?? 1,
                },
              }}
              onChange={(elements, appState) => {
                const live = elements.filter((el) => !el.isDeleted) as unknown as CanvasSceneData['elements']
                const next: CanvasSceneData = {
                  elements: live,
                  appState: {
                    viewBackgroundColor: appState.viewBackgroundColor || '#fbf6ec',
                    currentItemFontFamily: appState.currentItemFontFamily ?? 5,
                    currentItemRoughness: appState.currentItemRoughness ?? 1,
                  },
                  width: item.scene?.width ?? 680,
                  height: item.scene?.height ?? 420,
                }
                latestRef.current = next
              }}
            />
          )}
        </div>
        {showCites && item.citations.length > 0 && (
          <aside className="ece-citations" aria-label={t('来源引用')}>
            <h3>{t('书中来源引用')}</h3>
            {item.citations.map((cite) => (
              <button
                key={cite.n}
                type="button"
                className="ece-cite-item"
                onClick={() => {
                  onJumpCitation(cite)
                  onClose()
                }}
              >
                <strong>[{cite.n}] {cite.chapterTitle || cite.bookTitle || t('原文段落')}</strong>
                {cite.snippet && <span>{cite.snippet.slice(0, 140)}…</span>}
              </button>
            ))}
          </aside>
        )}
      </div>
    </div>
  )
}
