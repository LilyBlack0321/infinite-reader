import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { normalizeElementOrderKeys, sceneBounds, type CanvasCitation, type CanvasItem, type CanvasSceneData } from '../../../shared/canvas'
import { loadExcalidraw } from '../engine/excalidrawLoader'
import type { ReaderScene } from '../engine/scene'
import { t } from '../i18n'
import { beginProgressSuppression } from '../store/useReader'
import { useReader } from '../store/useReader'
import { Icon } from './icons'
import './canvas.css'

type ExcalidrawComponent = Awaited<ReturnType<typeof loadExcalidraw>>['Excalidraw']
type ExcalidrawApi = {
  scrollToContent: (
    target?: unknown,
    opts?: { fitToViewport?: boolean; viewportZoomFactor?: number; animate?: boolean },
  ) => void
}

function elementsSignature(elements: readonly Record<string, unknown>[] | undefined): string {
  if (!elements?.length) return ''
  return elements
    .filter((el) => !el.isDeleted)
    .map((el) => `${String(el.id ?? '')}:${String(el.version ?? 0)}`)
    .join('|')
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
  onSave: (nextScene: CanvasSceneData, opts?: { restoreCardView?: boolean }) => Promise<void> | void
  onClose: (opts?: { restoreCardView?: boolean }) => void
  onJumpCitation: (cite: CanvasCitation) => boolean
}) {
  const phoneControls = useReader((s) => s.phoneControls)
  const [Comp, setComp] = useState<ExcalidrawComponent | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [showCites, setShowCites] = useState(item.citations.length > 0)
  const [saving, setSaving] = useState(false)
  const [peekingCite, setPeekingCite] = useState<CanvasCitation | null>(null)
  const apiRef = useRef<ExcalidrawApi | null>(null)
  const latestRef = useRef<CanvasSceneData | null>(item.scene)
  const baselineSigRef = useRef<string | null>(null)
  const dirtyRef = useRef(false)
  const didFitRef = useRef(false)
  const didJumpAwayRef = useRef(false)

  const isPeeking = peekingCite !== null
  const bookCitations = useMemo(
    () => item.citations.filter((c) => c.kind !== 'web' && (!c.bookId || c.bookId === item.bookId)),
    [item.citations, item.bookId],
  )

  useLayoutEffect(() => {
    scene?.suspendInteraction(!isPeeking)
    return () => {
      scene?.suspendInteraction(false)
    }
  }, [scene, isPeeking])

  useEffect(() => {
    if (!isPeeking) return
    return beginProgressSuppression()
  }, [isPeeking])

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
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (isPeeking) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('.excalidraw .Modal')) {
        e.stopPropagation()
        onClose({ restoreCardView: didJumpAwayRef.current })
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [isPeeking, onClose])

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
      onClose({ restoreCardView: didJumpAwayRef.current })
      return
    }
    setSaving(true)
    try {
      const bounds = sceneBounds(next)
      await onSave(
        { ...next, width: bounds.width, height: bounds.height },
        { restoreCardView: didJumpAwayRef.current },
      )
      onClose({ restoreCardView: didJumpAwayRef.current })
    } finally {
      setSaving(false)
    }
  }

  const handlePeekCitation = (cite: CanvasCitation) => {
    const jumped = onJumpCitation(cite)
    if (jumped) {
      didJumpAwayRef.current = true
      setPeekingCite(cite)
    }
  }

  const stepPeekCitation = (delta: -1 | 1) => {
    if (!peekingCite || bookCitations.length < 2) return
    const idx = bookCitations.findIndex((c) => c.n === peekingCite.n)
    const next = bookCitations[(Math.max(0, idx) + delta + bookCitations.length) % bookCitations.length]
    if (next && onJumpCitation(next)) {
      didJumpAwayRef.current = true
      setPeekingCite(next)
    }
  }

  const handleDismissStayHere = () => {
    if (dirtyRef.current && !window.confirm(t('画布有未保存的修改，确定放弃修改并留在当前书页吗？'))) {
      return
    }
    onClose({ restoreCardView: false })
  }

  const peekIdx = peekingCite ? bookCitations.findIndex((c) => c.n === peekingCite.n) : -1

  return (
    <>
      {peekingCite && (
        <div
          className="canvas-peek-bar"
          data-ui
          data-reader-controls={phoneControls}
          role="region"
          aria-label={t('返回画布')}
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onWheel={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="canvas-peek-return"
            onClick={() => setPeekingCite(null)}
          >
            <Icon.canvas size={14} />
            <span>{t('返回画布')}</span>
          </button>

          <span className="canvas-peek-sep" aria-hidden="true" />

          <div className="canvas-peek-cite-nav">
            {bookCitations.length > 1 && (
              <button
                type="button"
                className="canvas-peek-step"
                title={t('上一处引用')}
                aria-label={t('上一处引用')}
                onClick={() => stepPeekCitation(-1)}
              >
                <Icon.left size={14} />
              </button>
            )}
            <button
              type="button"
              className="canvas-peek-cite"
              title={t('重新定位该处原文')}
              onClick={() => onJumpCitation(peekingCite)}
            >
              <strong>[{peekingCite.n}]</strong>
              <span>{peekingCite.chapterTitle || peekingCite.bookTitle || t('原文段落')}</span>
              {bookCitations.length > 1 && peekIdx >= 0 && (
                <em>{peekIdx + 1}/{bookCitations.length}</em>
              )}
            </button>
            {bookCitations.length > 1 && (
              <button
                type="button"
                className="canvas-peek-step"
                title={t('下一处引用')}
                aria-label={t('下一处引用')}
                onClick={() => stepPeekCitation(1)}
              >
                <Icon.right size={14} />
              </button>
            )}
          </div>

          <button
            type="button"
            className="canvas-peek-close"
            title={t('结束编辑并留在当前书页')}
            aria-label={t('结束编辑并留在当前书页')}
            onClick={handleDismissStayHere}
          >
            <Icon.close size={14} />
          </button>
        </div>
      )}

      <div
        className={'excalidraw-card-editor' + (isPeeking ? ' is-peeking' : '')}
        data-ui
        role="dialog"
        aria-modal={!isPeeking}
        aria-hidden={isPeeking}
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
            <button type="button" className="ece-btn" onClick={() => onClose({ restoreCardView: didJumpAwayRef.current })}>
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
                langCode="zh-CN"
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
                  elements: normalizeElementOrderKeys(item.scene?.elements ?? []) as never,
                  appState: {
                    viewBackgroundColor: item.scene?.appState?.viewBackgroundColor ?? '#fbf6ec',
                    currentItemFontFamily: item.scene?.appState?.currentItemFontFamily ?? 5,
                    currentItemRoughness: item.scene?.appState?.currentItemRoughness ?? 1,
                  },
                }}
                onChange={(elements, appState) => {
                  const live = elements.filter((el) => !el.isDeleted) as unknown as CanvasSceneData['elements']
                  const sig = elementsSignature(live)
                  if (baselineSigRef.current === null) {
                    baselineSigRef.current = sig
                  } else if (sig !== baselineSigRef.current) {
                    dirtyRef.current = true
                  }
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
                  onClick={() => handlePeekCitation(cite)}
                >
                  <strong>[{cite.n}] {cite.chapterTitle || cite.bookTitle || t('原文段落')}</strong>
                  {cite.snippet && <span>{cite.snippet.slice(0, 140)}…</span>}
                </button>
              ))}
            </aside>
          )}
        </div>
      </div>
    </>
  )
}
