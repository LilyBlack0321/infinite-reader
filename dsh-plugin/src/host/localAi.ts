import type { Context } from '@deepseek-ai/cordis'
import { InfiniteReaderApiError, type InfiniteReaderClient } from './client.ts'

export interface LocalAiModelSelection {
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string
}

interface MinimalLlmStreamChunk {
  readonly type: string
  readonly text?: string
  readonly reason?: {
    readonly kind?: string
    readonly failure?: { readonly message?: string; readonly code?: string }
  }
}

interface MinimalPreparedCall {
  readonly config: Record<string, unknown>
  stream(options: Record<string, unknown>): AsyncIterable<MinimalLlmStreamChunk>
}

interface MinimalLlmService {
  listProviders?(): ReadonlyArray<{ readonly id: string }>
  listModels?(provider: string): Promise<ReadonlyArray<{ readonly id: string }>>
  prepareCall(config: Record<string, unknown>, signal?: AbortSignal): Promise<MinimalPreparedCall>
}

interface MinimalDefaultModelService {
  currentSelection?(): LocalAiModelSelection | undefined
}

export interface LocalAiRunnerOptions {
  readonly ctx: Context
  readonly client: InfiniteReaderClient
  readonly mode: 'dsh' | 'cloud'
}

type LocalAiKind = 'mindmap' | 'text-atlas' | 'slides'

const MINDMAP_RE = /^books\/([^/]+)\/mindmap$/
const TEXT_ATLAS_RE = /^books\/([^/]+)\/text-atlas$/
const SLIDES_RE = /^books\/([^/]+)\/slides$/
const SUMMARY_MAX_CHARACTERS = 3200

export function matchLocalAiRoute(relApiPath: string): { kind: LocalAiKind; bookId: string } | null {
  const clean = relApiPath.replace(/\/+$/, '')
  let m = MINDMAP_RE.exec(clean)
  if (m) return { kind: 'mindmap', bookId: m[1]! }
  m = TEXT_ATLAS_RE.exec(clean)
  if (m) return { kind: 'text-atlas', bookId: m[1]! }
  m = SLIDES_RE.exec(clean)
  if (m) return { kind: 'slides', bookId: m[1]! }
  return null
}

export function stripJsonFence(raw: string): string {
  const trimmed = raw.trim()
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed)
  return fenced ? fenced[1]!.trim() : trimmed
}

function parseSummaryJson(raw: string): string {
  const parsed = JSON.parse(stripJsonFence(raw)) as { summary?: unknown }
  if (!parsed || typeof parsed !== 'object' || typeof parsed.summary !== 'string') {
    throw new Error('Summary JSON must be {"summary":"..."}')
  }
  const summary = parsed.summary.trim()
  if (!summary || summary.length > SUMMARY_MAX_CHARACTERS) {
    throw new Error(`Summary must be 1-${SUMMARY_MAX_CHARACTERS} characters`)
  }
  return summary
}

/**
 * Runs Infinite Reader's structured JSON generation tasks (mindmap, text-atlas place
 * extraction, chapter slides) directly through DSH's `ctx.llm` service, then imports
 * the validated result back into Cloudflare D1/R2 without charging LLM Credits.
 */
export class LocalAiRunner {
  private readonly ctx: Context
  private readonly client: InfiniteReaderClient
  private readonly mode: 'dsh' | 'cloud'

  constructor(options: LocalAiRunnerOptions) {
    this.ctx = options.ctx
    this.client = options.client
    this.mode = options.mode
  }

  private getService<T>(name: string): T | undefined {
    try {
      const ctxAny = this.ctx as unknown as { get?: (key: string) => unknown }
      return ctxAny.get?.(name) as T | undefined
    } catch {
      return undefined
    }
  }

  isEnabled(): boolean {
    if (this.mode !== 'dsh') return false
    const llm = this.getService<MinimalLlmService>('llm')
    return Boolean(llm && typeof llm.prepareCall === 'function')
  }

  async resolveModel(signal?: AbortSignal): Promise<LocalAiModelSelection | null> {
    if (this.mode !== 'dsh') return null
    const llm = this.getService<MinimalLlmService>('llm')
    if (!llm || typeof llm.prepareCall !== 'function') return null

    const defaults = this.getService<MinimalDefaultModelService>('agentDefaultModel')
    try {
      const selected = defaults?.currentSelection?.()
      if (selected?.provider && selected?.model) {
        return selected
      }
    } catch {
      /* fall back to registered providers */
    }

    try {
      const providers = llm.listProviders?.() ?? []
      for (const p of providers) {
        signal?.throwIfAborted()
        const models = (await llm.listModels?.(p.id)) ?? []
        if (models.length > 0) {
          return { provider: p.id, model: models[0]!.id }
        }
      }
    } catch {
      return null
    }
    return null
  }

  private async completeJson(params: {
    selection: LocalAiModelSelection
    systemPrompt: string
    userPrompt: string
    maxTokens: number
    temperature: number
    signal?: AbortSignal
  }): Promise<{ text: string; modelLabel: string }> {
    const llm = this.getService<MinimalLlmService>('llm')
    if (!llm) throw new Error('DSH ctx.llm service is unavailable.')
    const prepared = await llm.prepareCall(
      {
        provider: params.selection.provider,
        model: params.selection.model,
      },
      params.signal,
    )
    let text = ''
    let finishError: string | undefined
    for await (const chunk of prepared.stream({
      ...prepared.config,
      system: params.systemPrompt,
      messages: [
        {
          role: 'user',
          content: [{ type: 'text', text: params.userPrompt }],
        },
      ],
      maxTokens: params.maxTokens,
      temperature: params.temperature,
      ...(params.signal ? { signal: params.signal } : {}),
    })) {
      if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
        text += chunk.text
      } else if (chunk.type === 'finish' && (chunk.reason?.kind === 'error' || chunk.reason?.kind === 'aborted')) {
        finishError = chunk.reason.failure?.message || `LLM finish reason: ${chunk.reason.kind}`
      }
    }
    if (finishError) {
      throw new Error(finishError)
    }
    const cleaned = stripJsonFence(text)
    if (!cleaned) {
      throw new Error('DSH LLM returned an empty response.')
    }
    return {
      text: cleaned,
      modelLabel: `dsh:${params.selection.provider}/${params.selection.model}`.slice(0, 120),
    }
  }

  private async runWithRepair<T>(params: {
    selection: LocalAiModelSelection
    systemPrompt: string
    userPrompt: string
    maxTokens: number
    temperature: number
    signal?: AbortSignal
    submit: (content: string, modelLabel: string) => Promise<T>
  }): Promise<T> {
    const first = await this.completeJson(params)
    try {
      return await params.submit(first.text, first.modelLabel)
    } catch (err) {
      if (!(err instanceof InfiniteReaderApiError) || err.status !== 400) {
        throw err
      }
      const repairPrompt = [
        params.userPrompt,
        '',
        '[FORMAT REPAIR]',
        `Your previous output failed strict JSON validation: ${err.message}`,
        'Return ONLY the corrected valid JSON object matching the exact schema, with no Markdown fences or explanation.',
        `Previous output:\n${first.text.slice(0, 16_000)}`,
      ].join('\n')
      const second = await this.completeJson({
        ...params,
        userPrompt: repairPrompt,
        temperature: 0,
      })
      return params.submit(second.text, second.modelLabel)
    }
  }

  async handlePost(
    relApiPath: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<{ handled: false } | { handled: true; status: number; payload: unknown }> {
    const matched = matchLocalAiRoute(relApiPath)
    if (!matched || this.mode !== 'dsh') return { handled: false }
    const selection = await this.resolveModel(signal)
    if (!selection) return { handled: false }

    const bookSeg = encodeURIComponent(matched.bookId)

    if (matched.kind === 'mindmap') {
      const target = typeof body.target === 'string' ? body.target : ''
      if (!target) return { handled: false }
      const prep = await this.client.requestJson<
        | { status: 'ready'; result: unknown; cached: boolean }
        | { status: 'needs_llm'; title: string; systemPrompt: string; userPrompt: string; maxTokens: number; temperature: number }
      >(`/api/books/${bookSeg}/mindmap/prepare`, {
        method: 'POST',
        body: JSON.stringify({ target, retry: body.retry === true }),
        signal,
      })
      if (prep.status === 'ready') {
        return { handled: true, status: 200, payload: prep }
      }
      const payload = await this.runWithRepair({
        selection,
        systemPrompt: prep.systemPrompt,
        userPrompt: prep.userPrompt,
        maxTokens: prep.maxTokens,
        temperature: prep.temperature,
        signal,
        submit: (content, model) =>
          this.client.requestJson(`/api/books/${bookSeg}/mindmap/import`, {
            method: 'POST',
            body: JSON.stringify({ target, title: prep.title, content, model }),
            signal,
          }),
      })
      return { handled: true, status: 200, payload }
    }

    if (matched.kind === 'text-atlas') {
      const text = typeof body.text === 'string' ? body.text : ''
      if (!text || body.confirmed !== true) return { handled: false }
      const prepBody = {
        text,
        confirmed: true as const,
        ...(body.locator ? { locator: body.locator } : {}),
        ...(body.retry === true ? { retry: true } : {}),
      }
      const prep = await this.client.requestJson<
        | { status: 'ready'; result: unknown }
        | { status: 'needs_llm'; systemPrompt: string; userPrompt: string; maxTokens: number; temperature: number }
      >(`/api/books/${bookSeg}/text-atlas/prepare`, {
        method: 'POST',
        body: JSON.stringify(prepBody),
        signal,
      })
      if (prep.status === 'ready') {
        return { handled: true, status: 200, payload: prep.result }
      }
      const payload = await this.runWithRepair({
        selection,
        systemPrompt: prep.systemPrompt,
        userPrompt: prep.userPrompt,
        maxTokens: prep.maxTokens,
        temperature: prep.temperature,
        signal,
        submit: (content, model) =>
          this.client.requestJson(`/api/books/${bookSeg}/text-atlas/import`, {
            method: 'POST',
            body: JSON.stringify({
              text,
              confirmed: true,
              ...(body.locator ? { locator: body.locator } : {}),
              content,
              model,
            }),
            signal,
          }),
      })
      return { handled: true, status: 200, payload }
    }

    // slides
    const target = typeof body.target === 'string' ? body.target : ''
    if (!target) return { handled: false }
    const prep = await this.client.requestJson<
      | { status: 'ready'; result: unknown; completed: number; total: number }
      | {
          status: 'needs_llm'
          title: string
          parts: string[]
          summarySystemPrompt: string
          finalSystemPrompt: string
          summaryMaxTokens: number
          finalMaxTokens: number
          temperature: number
        }
    >(`/api/books/${bookSeg}/slides/prepare`, {
      method: 'POST',
      body: JSON.stringify({ target, retry: body.retry === true }),
      signal,
    })
    if (prep.status === 'ready') {
      return { handled: true, status: 200, payload: prep }
    }

    let finalText: string
    if (prep.parts.length <= 1) {
      finalText = prep.parts[0] ?? ''
    } else {
      const summaries: string[] = []
      for (let i = 0; i < prep.parts.length; i++) {
        signal?.throwIfAborted()
        const partPrompt = JSON.stringify({ title: prep.title, text: prep.parts[i] })
        const first = await this.completeJson({
          selection,
          systemPrompt: prep.summarySystemPrompt,
          userPrompt: partPrompt,
          maxTokens: prep.summaryMaxTokens,
          temperature: prep.temperature,
          signal,
        })
        let summaryText: string
        try {
          summaryText = parseSummaryJson(first.text)
        } catch (err) {
          const retry = await this.completeJson({
            selection,
            systemPrompt: prep.summarySystemPrompt,
            userPrompt: `${partPrompt}\n\n[FORMAT REPAIR]\nValidation error: ${err instanceof Error ? err.message : String(err)}\nReturn ONLY {"summary":"..."}.`,
            maxTokens: prep.summaryMaxTokens,
            temperature: 0,
            signal,
          })
          summaryText = parseSummaryJson(retry.text)
        }
        summaries.push(`PART ${i + 1}/${prep.parts.length}\n${summaryText}`)
      }
      finalText = summaries.join('\n\n')
    }

    const payload = await this.runWithRepair({
      selection,
      systemPrompt: prep.finalSystemPrompt,
      userPrompt: JSON.stringify({ title: prep.title, text: finalText }),
      maxTokens: prep.finalMaxTokens,
      temperature: prep.temperature,
      signal,
      submit: (content, model) =>
        this.client.requestJson(`/api/books/${bookSeg}/slides/import`, {
          method: 'POST',
          body: JSON.stringify({ target, title: prep.title, content, model }),
          signal,
        }),
    })
    return { handled: true, status: 200, payload }
  }
}
