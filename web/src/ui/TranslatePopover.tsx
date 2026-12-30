import { useCallback, useEffect, useRef, useState } from 'react'
import { translateApi } from '../api/translate.ts'
import {
  buildTranslationCanvasSpec,
  formatDictEntryAsNote,
  formatDictTags,
  formatDshModelLabel,
  formatTranslationAsNote,
  getCachedTranslation,
  isDictionaryCandidate,
  lookupEcdict,
  parseEntryLines,
  parseExchange,
  putCachedTranslation,
  type DictEntry,
  type DictLookupResult,
} from '../book/dictionary.ts'
import type { CanvasSpec } from '../../../shared/canvas.ts'
import { copyTextToClipboard } from '../book/passageAnchor.ts'
import { isDshLocalAiEnabled } from '../embed.ts'
import { t } from '../i18n/runtime.ts'
import { useReader } from '../store/useReader.ts'
import type { TranslateResponse } from '../../../shared/translate.ts'
import { Icon } from './icons.tsx'
import { Floating } from './Popovers.tsx'
import './translate.css'

export interface TranslateTarget {
  readonly rect: { left: number; top: number; width: number; height: number }
  readonly text: string
  readonly context?: string
  readonly bookTitle?: string
  readonly annotationId?: string
}

function speakEnglish(word: string): void {
  try {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return
    window.speechSynthesis.cancel()
    const utt = new SpeechSynthesisUtterance(word)
    utt.lang = 'en-GB'
    utt.rate = 0.94
    window.speechSynthesis.speak(utt)
  } catch {
    /* Optional browser TTS */
  }
}

function CollinsStars({ count }: { count: number }) {
  if (count <= 0 || count > 5) return null
  return (
    <span className="tp-collins" title={`${t('柯林斯')} ${count}/5`}>
      {'★'.repeat(count)}
      <span className="tp-collins-dim">{'☆'.repeat(5 - count)}</span>
    </span>
  )
}

function DictEntryBody({ entry, compact }: { entry: DictEntry; compact?: boolean }) {
  const zhLines = parseEntryLines(entry.translation)
  const enLines = parseEntryLines(entry.definition, true)
  const tags = formatDictTags(entry)
  const hasMeta = !compact && (entry.collins > 0 || tags.length > 0 || entry.bnc > 0 || entry.frq > 0)

  return (
    <div className={compact ? 'tp-part-body' : 'tp-dict-body'}>
      {hasMeta && (
        <div className="tp-meta-row">
          {entry.collins > 0 && <CollinsStars count={entry.collins} />}
          {tags.map((tag) => (
            <span key={tag} className={'tp-tag' + (tag === 'Oxford 3000' ? ' is-ox' : '')}>{tag}</span>
          ))}
          {entry.bnc > 0 && <span className="tp-freq">BNC #{entry.bnc.toLocaleString()}</span>}
          {entry.frq > 0 && <span className="tp-freq">COCA #{entry.frq.toLocaleString()}</span>}
        </div>
      )}

      {zhLines.length > 0 && (
        <div className="tp-section">
          {!compact && <span className="tp-section-label">{t('英汉释义')}</span>}
          <ul className="tp-lines">
            {zhLines.map((ln, idx) => (
              <li key={idx}>
                {ln.pos && <span className="tp-pos">{ln.pos}</span>}
                <span>{ln.text}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {enLines.length > 0 && (
        <div className="tp-section tp-section-en">
          {!compact && (
            <div className="tp-section-head">
              <span className="tp-section-label">{t('简明英英')}</span>
              <span className="tp-source-note">{t('内置词典 · ECDICT')}</span>
            </div>
          )}
          <ul className="tp-lines tp-lines-en">
            {enLines.map((ln, idx) => (
              <li key={idx}>
                {ln.pos && <span className="tp-pos tp-pos-en">{ln.pos}</span>}
                <span>{ln.text}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

export function TranslatePopover({
  target,
  onPlaceOnCanvas,
  onClose,
}: {
  target: TranslateTarget
  onPlaceOnCanvas: (spec: CanvasSpec) => Promise<boolean>
  onClose: () => void
}) {
  const session = useReader((s) => s.session)
  const say = useReader((s) => s.say)
  const [queryText, setQueryText] = useState(target.text)
  const [dictLoading, setDictLoading] = useState(false)
  const [dictResult, setDictResult] = useState<DictLookupResult | null>(null)
  const [dictError, setDictError] = useState<string | null>(null)
  const [dictMiss, setDictMiss] = useState(false)

  const [aiLoading, setAiLoading] = useState(false)
  const [aiResult, setAiResult] = useState<TranslateResponse | null>(null)
  const [aiError, setAiError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const aiAbortRef = useRef<AbortController | null>(null)

  const isSignedInOrDsh = session.status === 'user' || isDshLocalAiEnabled()

  const runAiTranslate = useCallback(async (text: string, mode: 'translate' | 'context', force = false) => {
    aiAbortRef.current?.abort()
    setAiError(null)
    if (!force) {
      const cached = await getCachedTranslation(text, target.context, mode)
      if (cached) {
        setAiResult(cached)
        return
      }
    }
    if (!isSignedInOrDsh) {
      setAiError(t('登录后可使用 AI 语境翻译；选中单词可直接使用内置词典。'))
      return
    }
    const ctl = new AbortController()
    aiAbortRef.current = ctl
    setAiLoading(true)
    try {
      const res = await translateApi.translate(
        {
          text,
          ...(target.context ? { context: target.context } : {}),
          ...(target.bookTitle ? { bookTitle: target.bookTitle } : {}),
          mode,
          targetLang: 'zh-CN',
        },
        ctl.signal,
      )
      if (ctl.signal.aborted) return
      setAiResult(res)
      void putCachedTranslation(text, target.context, mode, res)
    } catch (err) {
      if (!ctl.signal.aborted) {
        setAiError(err instanceof Error && err.message ? err.message : t('翻译失败，请稍后重试'))
      }
    } finally {
      if (aiAbortRef.current === ctl) aiAbortRef.current = null
      if (!ctl.signal.aborted) setAiLoading(false)
    }
  }, [isSignedInOrDsh, target.bookTitle, target.context])

  useEffect(() => {
    let alive = true
    setDictResult(null)
    setDictError(null)
    setDictMiss(false)
    setAiResult(null)
    setAiError(null)
    aiAbortRef.current?.abort()

    if (isDictionaryCandidate(queryText)) {
      setDictLoading(true)
      void lookupEcdict(queryText)
        .then((hit) => {
          if (!alive) return
          setDictLoading(false)
          if (hit) {
            setDictResult(hit)
          } else {
            setDictMiss(true)
            void runAiTranslate(queryText, 'context', false)
          }
        })
        .catch(() => {
          if (!alive) return
          setDictLoading(false)
          setDictError(t('词典加载失败，请检查网络后重试'))
        })
    } else {
      void runAiTranslate(queryText, 'translate', false)
    }

    return () => {
      alive = false
      aiAbortRef.current?.abort()
    }
  }, [queryText, runAiTranslate])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const activeWord = dictResult?.entry.word || queryText.trim()
  const exchange = dictResult ? parseExchange(dictResult.entry.exchange) : null
  const isWordMode = isDictionaryCandidate(queryText)
  const canCopyOrSave = Boolean(dictResult || aiResult)

  const composeText = (): string => {
    const blocks: string[] = []
    if (dictResult) blocks.push(formatDictEntryAsNote(dictResult))
    if (aiResult) blocks.push(formatTranslationAsNote(queryText, aiResult))
    return blocks.join('\n\n')
  }

  const handlePlaceOnCanvas = async () => {
    if (!canCopyOrSave || saving) return
    setSaving(true)
    try {
      const spec = buildTranslationCanvasSpec({
        queryText,
        dictResult,
        aiResult,
        bookTitle: target.bookTitle,
      })
      const placed = await onPlaceOnCanvas(spec)
      if (placed) onClose()
    } finally {
      setSaving(false)
    }
  }

  const handleCopy = () => {
    const txt = composeText()
    if (!txt) return
    void copyTextToClipboard(txt).then((ok) => say(t(ok ? 'Copied' : '复制失败，请重试')))
  }

  return (
    <Floating rect={target.rect} className="translate-pop" gap={12} onDismiss={onClose}>
      <div className="tp-head">
        <div className="tp-title-wrap">
          {isWordMode ? (
            <>
              <strong className="tp-headword">{activeWord}</strong>
              {dictResult?.entry.phonetic && (
                <span className="tp-phonetic">/{dictResult.entry.phonetic}/</span>
              )}
              <button
                type="button"
                className="tp-speak-btn"
                title={t('朗读发音')}
                aria-label={t('朗读发音')}
                onClick={() => speakEnglish(activeWord)}
              >
                <Icon.volume size={14} />
              </button>
            </>
          ) : (
            <strong className="tp-mode-title">
              <Icon.translate size={14} /> <span>{t('语境翻译')}</span>
            </strong>
          )}
        </div>
        <button type="button" className="tp-close" aria-label={t('Close')} onClick={onClose}>×</button>
      </div>

      {!isWordMode && (
        <div className="tp-source-preview">{queryText.length > 180 ? `${queryText.slice(0, 180)}…` : queryText}</div>
      )}

      {dictResult?.lemmaEntry && dictResult.lemmaEntry.key !== dictResult.entry.key && (
        <div className="tp-lemma-row">
          <span>{t('原形')}：</span>
          <button type="button" className="tp-lemma-link" onClick={() => setQueryText(dictResult.lemmaEntry!.word)}>
            {dictResult.lemmaEntry.word}
          </button>
        </div>
      )}

      {exchange && exchange.labels.length > 0 && (
        <div className="tp-exchange">{exchange.labels.slice(0, 4).join(' · ')}</div>
      )}

      <div className="tp-scroll">
        {dictLoading && <div className="tp-status">{t('正在查词…')}</div>}
        {dictError && <div className="tp-error">{dictError}</div>}

        {dictResult && !dictResult.parts && (
          <DictEntryBody entry={dictResult.entry} />
        )}

        {dictResult?.parts && dictResult.parts.length > 0 && (
          <div className="tp-parts">
            <span className="tp-section-label">{t('拆词释义')}</span>
            {dictResult.parts.map((part) => (
              <div key={part.key} className="tp-part-card">
                <div className="tp-part-head">
                  <strong>{part.word}</strong>
                  {part.phonetic && <span className="tp-phonetic">/{part.phonetic}/</span>}
                </div>
                <DictEntryBody entry={part} compact />
              </div>
            ))}
          </div>
        )}

        {dictMiss && aiLoading && (
          <div className="tp-status">{t('未在内置词典中找到该词条，正在尝试语境翻译…')}</div>
        )}

        {!dictMiss && aiLoading && (
          <div className="tp-status">{t('正在结合语境翻译…')}</div>
        )}

        {aiError && <div className="tp-error">{aiError}</div>}

        {aiResult && (() => {
          const dshModel = formatDshModelLabel(aiResult.model)
          const dshBadge = dshModel !== null ? (dshModel ? `DSH · ${dshModel}` : t('DSH 本地模型')) : null
          return (
            <div className={'tp-ai-block' + (dictResult ? ' is-secondary' : '')}>
              <div className="tp-ai-head">
                <span className="tp-section-label">{t('语境翻译')}</span>
                <span className="tp-badge-row">
                  {dshBadge && <span className="tp-chip tp-chip-model" title={dshBadge}>{dshBadge}</span>}
                  {aiResult.cached && <span className="tp-chip">{t('已缓存')}</span>}
                </span>
              </div>
              <p className="tp-translation">{aiResult.translation}</p>
              {aiResult.keyTerms && aiResult.keyTerms.length > 0 && (
                <div className="tp-keyterms">
                  <span className="tp-section-label">{t('关键表达')}</span>
                  <ul>
                    {aiResult.keyTerms.map((kt, idx) => (
                      <li key={idx}>
                        <strong>{kt.term}</strong>
                        <span>{kt.meaning}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {aiResult.nuance && (
                <div className="tp-nuance">
                  <strong>{t('语境说明')}：</strong>{aiResult.nuance}
                </div>
              )}
            </div>
          )
        })()}
      </div>

      <div className="tp-foot">
        <div className="tp-foot-left">
          {dictResult && !aiResult && (
            <button
              type="button"
              className="tp-btn tp-btn-accent"
              disabled={aiLoading}
              onClick={() => void runAiTranslate(queryText, 'context', false)}
            >
              <Icon.sparkle size={13} /> <span>{t('结合语境精解')}</span>
            </button>
          )}
          {!isWordMode && (aiResult || aiError) && (
            <button
              type="button"
              className="tp-btn"
              disabled={aiLoading}
              onClick={() => void runAiTranslate(queryText, 'translate', true)}
            >
              {t('重新翻译')}
            </button>
          )}
        </div>
        <div className="tp-foot-right">
          <button type="button" className="tp-btn" disabled={!canCopyOrSave} onClick={handleCopy}>
            <Icon.copy size={13} /> <span>{t('Copy')}</span>
          </button>
          <button type="button" className="tp-btn tp-btn-accent" disabled={!canCopyOrSave || saving} onClick={() => void handlePlaceOnCanvas()}>
            <Icon.canvas size={13} /> <span>{t('放置到 Canvas')}</span>
          </button>
        </div>
      </div>
    </Floating>
  )
}
