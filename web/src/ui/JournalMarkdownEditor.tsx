import { useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react'
import { Editor, defaultValueCtx, editorViewCtx, editorViewOptionsCtx, parserCtx, remarkStringifyOptionsCtx, rootCtx, serializerCtx } from '@milkdown/kit/core'
import { commonmark, imageSchema, remarkPreserveEmptyLinePlugin } from '@milkdown/kit/preset/commonmark'
import { gfm } from '@milkdown/kit/preset/gfm'
import { clipboard } from '@milkdown/kit/plugin/clipboard'
import { history } from '@milkdown/kit/plugin/history'
import { Plugin, Selection } from '@milkdown/kit/prose/state'
import { $nodeSchema, $prose } from '@milkdown/kit/utils'
import type { EditorView } from '@milkdown/kit/prose/view'
import type { Node as ProseNode } from '@milkdown/kit/prose/model'
import { MAX_JOURNAL_CONTENT_CHARS } from '../../../shared/journal'
import { noteLink } from '../book/noteMarkdown'
import { openPassageAnchorHref, parsePassageAnchor } from '../book/passageAnchor'
import { t, useLocale } from '../i18n'
import './note-markdown.css'

const externalChange = 'journal:external-change'
const journalCommonmark = commonmark.filter((plugin) => !remarkPreserveEmptyLinePlugin.includes(plugin))
const isEmptyDoc = (doc: ProseNode) => doc.childCount === 1 && doc.firstChild?.type.name === 'paragraph' && doc.firstChild.content.size === 0

function collectMdastText(node: unknown): string {
  if (!node || typeof node !== 'object') return ''
  const rec = node as { value?: unknown; children?: unknown[] }
  if (typeof rec.value === 'string') return rec.value
  return Array.isArray(rec.children) ? rec.children.map(collectMdastText).join('') : ''
}

const journalAnchorSchema = $nodeSchema('journalPassageAnchor', () => ({
  inline: true,
  group: 'inline',
  atom: true,
  selectable: true,
  draggable: false,
  marks: '',
  attrs: {
    href: { default: '', validate: 'string' },
    label: { default: '', validate: 'string' },
  },
  parseDOM: [
    {
      tag: 'span[data-passage-anchor]',
      priority: 60,
      getAttrs: (dom) => {
        if (!(dom instanceof HTMLElement)) return false
        const parsed = parsePassageAnchor(dom.getAttribute('data-passage-anchor') ?? '')
        if (!parsed) return false
        return { href: parsed.url, label: dom.getAttribute('data-passage-label') ?? '' }
      },
    },
    {
      tag: 'a[href]',
      priority: 60,
      getAttrs: (dom) => {
        if (!(dom instanceof HTMLElement)) return false
        const raw = dom.getAttribute('data-passage-anchor') ?? dom.getAttribute('href') ?? ''
        const parsed = parsePassageAnchor(raw)
        if (!parsed) return false
        return {
          href: parsed.url,
          label: dom.getAttribute('data-passage-label') || dom.textContent?.trim() || parsed.url,
        }
      },
    },
  ],
  toDOM: (node) => {
    const label = String(node.attrs.label || t('原文'))
    const href = String(node.attrs.href || '')
    const tip = t('定位原文：{0}', label)
    return [
      'span',
      {
        class: 'journal-passage-chip',
        role: 'link',
        tabindex: '0',
        contenteditable: 'false',
        'data-passage-anchor': href,
        'data-passage-label': label,
        title: tip,
        'aria-label': tip,
      },
      label,
    ]
  },
  parseMarkdown: {
    match: (node) => node.type === 'link' && typeof node.url === 'string' && parsePassageAnchor(node.url) !== null,
    runner: (state, node, type) => {
      const url = node.url as string
      const parsed = parsePassageAnchor(url)
      const label = collectMdastText(node).trim() || t('原文')
      state.addNode(type, { href: parsed?.url ?? url, label })
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === 'journalPassageAnchor',
    runner: (state, node) => {
      const url = String(node.attrs.href || '')
      const label = String(node.attrs.label || '') || url
      state.openNode('link', undefined, { url }).addNode('text', undefined, label).closeNode()
    },
  },
}))

export interface JournalMarkdownEditorHandle {
  focus(): void
  insertMarkdown(markdown: string, opts?: { append?: boolean }): void
}

export function JournalMarkdownEditor({
  value,
  onChange,
  onSelectionChange,
  onOpenAnchor,
  ref,
}: {
  value: string
  onChange(value: string): void
  onSelectionChange?(excerpt: string): void
  onOpenAnchor?(href: string): boolean
  ref?: Ref<JournalMarkdownEditorHandle>
}) {
  const locale = useLocale()
  const host = useRef<HTMLDivElement>(null)
  const editor = useRef<Editor | null>(null)
  const fallback = useRef<HTMLTextAreaElement>(null)
  const callbacks = useRef({ onChange, onSelectionChange, onOpenAnchor })
  const source = useRef(value)
  const lastSel = useRef('')
  const [failed, setFailed] = useState(false)

  useLayoutEffect(() => {
    callbacks.current = { onChange, onSelectionChange, onOpenAnchor }
  }, [onChange, onSelectionChange, onOpenAnchor])

  const emitSelection = (text: string) => {
    const cleaned = text.trim()
    if (cleaned === lastSel.current) return
    lastSel.current = cleaned
    callbacks.current.onSelectionChange?.(cleaned)
  }

  useImperativeHandle(ref, () => ({
    focus() {
      if (fallback.current) fallback.current.focus()
      else editor.current?.action((ctx) => ctx.get(editorViewCtx).focus())
    },
    insertMarkdown(markdown: string, opts) {
      const snippet = markdown.trim()
      if (!snippet) return
      if (fallback.current) {
        const el = fallback.current
        const cur = source.current
        const sep = cur.trim() ? '\n\n' : ''
        const next = opts?.append
          ? `${cur.trimEnd()}${sep}${snippet}`
          : `${cur.slice(0, el.selectionStart)}${el.selectionStart > 0 ? '\n\n' : ''}${snippet}${el.selectionEnd < cur.length ? '\n\n' : ''}${cur.slice(el.selectionEnd)}`
        source.current = next
        callbacks.current.onChange(next)
        el.focus()
        return
      }
      editor.current?.action((ctx) => {
        const view = ctx.get(editorViewCtx)
        const parsed = ctx.get(parserCtx)(snippet)
        if (!parsed) return
        const schema = view.state.schema
        if (opts?.append || !view.hasFocus()) {
          const doc = view.state.doc
          const tr = isEmptyDoc(doc)
            ? view.state.tr.replaceWith(0, doc.content.size, parsed.content)
            : view.state.tr.insert(doc.content.size, parsed.content)
          const endPos = tr.doc.content.size
          tr.setSelection(Selection.near(tr.doc.resolve(endPos), -1))
          view.dispatch(tr.scrollIntoView())
          view.focus()
          return
        }
        const { from, to } = view.state.selection
        const isSingleParagraph = parsed.childCount === 1 && parsed.firstChild?.type === schema.nodes.paragraph
        const content = isSingleParagraph ? parsed.firstChild!.content : parsed.content
        view.dispatch(view.state.tr.replaceWith(from, to, content).scrollIntoView())
        view.focus()
      })
    },
  }), [])

  useLayoutEffect(() => {
    let disposed = false
    const openingSource = source.current
    const openAnchorTarget = (target: EventTarget | null): boolean => {
      const el = target instanceof Element ? target.closest('[data-passage-anchor]') : null
      if (!el) return false
      const raw = el.getAttribute('data-passage-anchor') ?? ''
      if (callbacks.current.onOpenAnchor?.(raw)) return true
      const href = openPassageAnchorHref(raw, typeof window !== 'undefined' ? window.location.origin : undefined)
      if (!href) return false
      window.open(href, '_blank', 'noopener,noreferrer')
      return true
    }

    const instance = Editor.make()
      .config((ctx) => {
        ctx.set(rootCtx, host.current)
        ctx.set(defaultValueCtx, openingSource)
        ctx.update(remarkStringifyOptionsCtx, (options) => ({ ...options, bullet: '-' as const, emphasis: '*' as const, fences: true }))
        ctx.update(imageSchema.key, (previous) => (context) => ({
          ...previous(context),
          toDOM(node) {
            const label = node.attrs.alt || node.attrs.src
            const href = noteLink(node.attrs.src)
            return href
              ? ['a', { href, target: '_blank', rel: 'noopener noreferrer', 'data-note-image': '' }, label]
              : ['span', label]
          },
        }))
        ctx.set(editorViewOptionsCtx, {
          attributes: {
            class: 'journal-rich-content note-markdown',
            role: 'textbox',
            'aria-label': t('读书笔记正文'),
            'aria-multiline': 'true',
            'data-placeholder': t('在这里写下你的思考、摘录或书评…支持 Markdown、表格与引用链接。'),
            spellcheck: 'true',
          },
          dispatchTransaction(this: EditorView, transaction) {
            const result = this.state.applyTransaction(transaction)
            this.updateState(result.state)
            if (disposed || !editor.current) return
            const sel = result.state.selection
            if (sel.empty) {
              emitSelection('')
            } else {
              const selectedText = result.state.doc.textBetween(sel.from, sel.to, '\n\n', ' ')
              emitSelection(selectedText)
            }
            if (!transaction.docChanged || transaction.getMeta(externalChange) || !result.transactions.length) return
            const markdown = isEmptyDoc(result.state.doc)
              ? ''
              : ctx.get(serializerCtx)(result.state.doc).replace(/\n$/, '')
            if (markdown !== source.current) {
              source.current = markdown
              callbacks.current.onChange(markdown)
            }
          },
        })
      })
      .use(journalCommonmark)
      .use(gfm)
      .use(journalAnchorSchema)
      .use(history)
      .use(clipboard)
      .use($prose((ctx) => new Plugin({
        props: {
          handleDOMEvents: {
            click(_view, event) {
              if (!openAnchorTarget(event.target)) return false
              event.preventDefault()
              event.stopPropagation()
              return true
            },
            keydown(_view, event) {
              if (event.key !== 'Enter' && event.key !== ' ') return false
              if (!openAnchorTarget(event.target)) return false
              event.preventDefault()
              event.stopPropagation()
              return true
            },
          },
          handlePaste(view, event) {
            const text = event.clipboardData?.getData('text/plain')?.trim()
            if (!text || !text.startsWith('/book/')) return false
            const parsed = parsePassageAnchor(text)
            if (!parsed) return false
            const nodeType = journalAnchorSchema.type(ctx)
            view.dispatch(view.state.tr.replaceSelectionWith(nodeType.create({ href: parsed.url, label: t('原文') })))
            event.preventDefault()
            return true
          },
        },
        filterTransaction(transaction) {
          if (!transaction.docChanged || transaction.getMeta(externalChange)) return true
          return ctx.get(serializerCtx)(transaction.doc).replace(/\n$/, '').length <= MAX_JOURNAL_CONTENT_CHARS
        },
      })))

    void instance.create()
      .then(() => {
        if (disposed) {
          void instance.destroy()
          return
        }
        editor.current = instance
        instance.action((ctx) => {
          const view = ctx.get(editorViewCtx)
          if (source.current !== openingSource) {
            const doc = ctx.get(parserCtx)(source.current)
            if (doc) {
              view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, doc.content).setMeta(externalChange, true).setMeta('addToHistory', false))
            }
          }
        })
      })
      .catch((err) => {
        if (import.meta.env.DEV) console.error('Journal editor initialization failed', err)
        if (!disposed) setFailed(true)
      })

    return () => {
      disposed = true
      editor.current = null
      if (instance.status === 'Created') void instance.destroy()
    }
  }, [])

  useLayoutEffect(() => {
    editor.current?.action((ctx) => {
      const view = ctx.get(editorViewCtx)
      view.setProps({
        attributes: {
          class: 'journal-rich-content note-markdown',
          role: 'textbox',
          'aria-label': t('读书笔记正文'),
          'aria-multiline': 'true',
          'data-placeholder': t('在这里写下你的思考、摘录或书评…支持 Markdown、表格与引用链接。'),
          spellcheck: 'true',
        },
      })
    })
  }, [locale])

  useLayoutEffect(() => {
    if (source.current === value) return
    source.current = value
    editor.current?.action((ctx) => {
      const view = ctx.get(editorViewCtx)
      const doc = ctx.get(parserCtx)(value)
      if (doc) {
        view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, doc.content).setMeta(externalChange, true).setMeta('addToHistory', false))
      }
    })
  }, [value])

  return (
    <div
      className="journal-editor-wrap"
      onMouseDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div ref={host} className="journal-rich-host" hidden={failed} />
      {failed && (
        <>
          <p className="journal-fallback-hint" role="status">{t('富文本编辑器暂时不可用，已切换为纯 Markdown 模式。')}</p>
          <textarea
            ref={fallback}
            className="journal-fallback-textarea"
            value={value}
            maxLength={MAX_JOURNAL_CONTENT_CHARS}
            aria-label={t('读书笔记正文')}
            placeholder={t('在这里写下你的思考、摘录或书评…支持 Markdown、表格与引用链接。')}
            onChange={(e) => {
              source.current = e.target.value
              onChange(e.target.value)
            }}
            onSelect={(e) => {
              const el = e.currentTarget
              emitSelection(el.value.slice(el.selectionStart, el.selectionEnd))
            }}
          />
        </>
      )}
    </div>
  )
}
