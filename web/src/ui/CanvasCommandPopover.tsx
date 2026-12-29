import { useEffect, useRef, useState } from 'react'
import type { CanvasCardKind } from '../../../shared/canvas'
import { t } from '../i18n'
import { Floating } from './Popovers'
import { Icon } from './icons'
import './canvas.css'

const PRESETS: { kind: CanvasCardKind; label: string; prompt: string }[] = [
  { kind: 'table', label: '时间表', prompt: '整理成时间表，并检索全书补全相关前后事件与结果' },
  { kind: 'table', label: '对比表', prompt: '整理成对比表格，并检索全书补全关键维度与差异' },
  { kind: 'timeline', label: '时间轴', prompt: '画成纵向时间轴，检索全书补全关键转折节点' },
  { kind: 'diagram', label: '关系图', prompt: '画成因果/关系图，检索全书补全关键人物或机制联系' },
  { kind: 'freeform', label: '要点卡', prompt: '提炼成结构化读书要点卡，结合全书补充背景' },
]

export function CanvasCommandPopover({
  rect,
  quote,
  existingTitle,
  existingKind,
  userEdited,
  busy,
  onSubmit,
  onClose,
}: {
  rect: { left: number; top: number; width: number; height: number }
  quote: string
  existingTitle?: string
  existingKind?: CanvasCardKind
  userEdited?: boolean
  busy?: boolean
  onSubmit: (instruction: string, preferredKind: CanvasCardKind) => void
  onClose: () => void
}) {
  const [kind, setKind] = useState<CanvasCardKind>(existingKind ?? 'table')
  const [instruction, setInstruction] = useState('')
  const inputRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    const id = requestAnimationFrame(() => inputRef.current?.focus())
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      cancelAnimationFrame(id)
      window.removeEventListener('keydown', onKey)
    }
  }, [onClose])

  const submit = () => {
    const text = instruction.trim()
    if (!text || busy) return
    onSubmit(text, kind)
  }

  return (
    <Floating rect={rect} className="canvas-command-pop" gap={12} onDismiss={onClose}>
      <div className="canvas-command-head">
        <strong><Icon.canvas size={15} /> {existingTitle ? t('修改画布纸卡') : t('Agent 指令')}</strong>
        <small>{t('可检索全书补全并绘制')}</small>
        <button type="button" className="ib" title={t('Close')} aria-label={t('Close')} onClick={onClose}>
          <Icon.close size={15} />
        </button>
      </div>

      {quote && <blockquote className="canvas-command-quote">{quote}</blockquote>}

      {userEdited && (
        <p className="canvas-command-warn">
          {t('你已手动编辑过这张纸卡，重新生成将覆盖当前排版。')}
        </p>
      )}

      <div className="canvas-command-chips" role="group" aria-label={t('快捷指令模板')}>
        {PRESETS.map((preset) => (
          <button
            key={preset.label}
            type="button"
            className={'canvas-chip' + (kind === preset.kind && instruction === t(preset.prompt) ? ' on' : '')}
            onClick={() => {
              setKind(preset.kind)
              setInstruction(t(preset.prompt))
              inputRef.current?.focus()
            }}
          >
            {t(preset.label)}
          </button>
        ))}
      </div>

      <textarea
        ref={inputRef}
        className="canvas-command-input"
        value={instruction}
        placeholder={t('例如：做成包含时间、对象、方式、结果的表格，并检索全书补齐后续事件…')}
        onChange={(e) => setInstruction(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.nativeEvent.isComposing || e.key === 'Process') return
          if ((e.key === 'Enter' && (e.metaKey || e.ctrlKey || !e.shiftKey))) {
            e.preventDefault()
            submit()
          }
        }}
      />

      <div className="canvas-command-foot">
        <span className="canvas-command-hint">{t('Enter 生成 · Shift+Enter 换行')}</span>
        <button type="button" className="canvas-command-submit" disabled={!instruction.trim() || busy} onClick={submit}>
          <Icon.canvas size={14} /> {existingTitle ? t('更新纸卡') : t('在书桌绘制')}
        </button>
      </div>
    </Floating>
  )
}
