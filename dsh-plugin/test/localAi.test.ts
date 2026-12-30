import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { LlmAdapter, ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import { InfiniteReaderApiError, type InfiniteReaderClient } from '../src/host/client.ts'
import { LocalAiRunner, extractJsonObjectText, matchLocalAiRoute, matchLocalCanvasRunRoute, matchLocalTranslateRoute, stripJsonFence } from '../src/host/localAi.ts'
import { registerWebProxy, resolveAssetTarget, rewriteAppShellHtml } from '../src/host/proxy.ts'
import { DEFAULT_BASE_URL } from '../src/types.ts'

function makeStream(text: string) {
  return {
    async *[Symbol.asyncIterator]() {
      yield { type: 'reasoning-delta', text: 'thinking...' }
      yield { type: 'text-delta', text }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
}

function makeFakeReq(method: string, url: string, body?: unknown): IncomingMessage {
  const payload = body === undefined ? [] : [Buffer.from(JSON.stringify(body), 'utf8')]
  const req = Readable.from(payload) as unknown as IncomingMessage
  req.method = method
  req.url = url
  req.headers = { host: 'dsh.local', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }
  return req
}

function makeFakeRes() {
  const res = new EventEmitter() as unknown as ServerResponse & {
    statusCode: number
    headers: Record<string, string>
    chunks: Buffer[]
    writableEnded: boolean
    headersSent: boolean
  }
  res.statusCode = 200
  res.headers = {}
  res.chunks = []
  res.writableEnded = false
  res.headersSent = false
  res.writeHead = ((status: number, headers?: Record<string, string>) => {
    res.statusCode = status
    res.headersSent = true
    if (headers) {
      for (const [k, v] of Object.entries(headers)) res.headers[k.toLowerCase()] = String(v)
    }
    return res
  }) as ServerResponse['writeHead']
  res.write = ((chunk: Buffer | string) => {
    res.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    return true
  }) as ServerResponse['write']
  res.end = ((chunk?: Buffer | string) => {
    if (chunk !== undefined && chunk !== null) {
      res.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    }
    res.writableEnded = true
    res.emit('finish')
    res.emit('close')
    return res
  }) as ServerResponse['end']
  res.destroy = (() => res) as ServerResponse['destroy']
  return res
}

test('matchLocalAiRoute, matchLocalCanvasRunRoute, and JSON helpers handle supported routes cleanly', () => {
  assert.deepEqual(matchLocalAiRoute('books/b1/mindmap'), { kind: 'mindmap', bookId: 'b1' })
  assert.deepEqual(matchLocalAiRoute('books/b1/text-atlas/'), { kind: 'text-atlas', bookId: 'b1' })
  assert.deepEqual(matchLocalAiRoute('books/b1/slides'), { kind: 'slides', bookId: 'b1' })
  assert.deepEqual(matchLocalCanvasRunRoute('books/b1/canvas/c1/run'), { bookId: 'b1', itemId: 'c1' })
  assert.equal(matchLocalTranslateRoute('translate'), true)
  assert.equal(matchLocalTranslateRoute('translate/'), true)
  assert.equal(matchLocalTranslateRoute('books/b1/translate'), false)
  assert.equal(matchLocalCanvasRunRoute('books/b1/canvas/c1/import'), null)
  assert.equal(resolveAssetTarget('/assets/dict/ecdict-v1/0a.json'), '/dict/ecdict-v1/0a.json')
  assert.equal(matchLocalAiRoute('books/b1/podcast'), null)
  assert.equal(matchLocalAiRoute('books/b1/mindmap/import'), null)
  assert.equal(stripJsonFence('```json\n{"a":1}\n```'), '{"a":1}')
  assert.equal(stripJsonFence('<think>reasoning</think>\n```json\n{"a":1}\n```'), '{"a":1}')
  assert.equal(extractJsonObjectText('Here is the JSON:\n{"action":"draw","spec":{"kind":"table"}}\nDone.'), '{"action":"draw","spec":{"kind":"table"}}')
  assert.equal(resolveAssetTarget('/assets/excalidraw-assets/fonts/Xiaolai/Xiaolai-Regular.woff2'), '/excalidraw-assets/fonts/Xiaolai/Xiaolai-Regular.woff2')
  const shellHtml = rewriteAppShellHtml('<html><head></head><body></body></html>', '/api/infinite-reader', { askHandover: true, localAi: true })
  assert.match(shellHtml, /"localAi":true/)
})

test('LocalAiRunner runs mindmap with 1 repair retry and skips LLM on cache hit', async () => {
  const calls: Array<{ system?: string; user?: string }> = []
  const outputs = ['{"bad":true}', '```json\n{"text":"Root","children":[]}\n```']
  const services: Record<string, unknown> = {
    agentDefaultModel: { currentSelection: () => ({ provider: 'minimax', model: 'minimax-m4' }) },
    llm: {
      prepareCall: async (cfg: Record<string, unknown>) => ({
        config: cfg,
        stream: (opts: { system?: string; messages: Array<{ content: Array<{ text: string }> }> }) => {
          calls.push({ system: opts.system, user: opts.messages[0]?.content[0]?.text })
          return makeStream(outputs.shift() ?? '{"text":"Root","children":[]}')
        },
      }),
    },
  }
  let cached = false
  let importCalls = 0
  const client = {
    config: { baseUrl: DEFAULT_BASE_URL, allowLoopbackHttp: false, requestTimeoutMs: 5000, cacheEnabled: true, maxCacheMb: 128, localAiMode: 'dsh' },
    requestJson: async (apiPath: string, init?: { body?: string }) => {
      if (apiPath.endsWith('/mindmap/prepare')) {
        if (cached) return { status: 'ready', result: { title: 'Ch1', tree: { text: 'Root', children: [] } }, cached: true }
        return { status: 'needs_llm', title: 'Ch1', systemPrompt: 'SYS', userPrompt: 'USER', maxTokens: 1000, temperature: 0.2 }
      }
      if (apiPath.endsWith('/mindmap/import')) {
        importCalls += 1
        const body = JSON.parse(init?.body ?? '{}') as { content: string; model: string }
        assert.equal(body.model, 'dsh:minimax/minimax-m4')
        if (importCalls === 1) {
          throw new InfiniteReaderApiError(400, 'mindmap_node', 'Each node must have text and children')
        }
        cached = true
        return { status: 'ready', result: { title: 'Ch1', tree: JSON.parse(body.content), model: body.model }, cached: false }
      }
      throw new Error(`Unexpected path: ${apiPath}`)
    },
  } as unknown as InfiniteReaderClient

  const runner = new LocalAiRunner({ ctx: { get: (k: string) => services[k] } as unknown as Context, client, mode: 'dsh' })
  const res = await runner.handlePost('books/b1/mindmap', { target: 'ch1' })
  assert.equal(res.handled, true)
  assert.equal(importCalls, 2)
  assert.equal(calls.length, 2)
  assert.match(calls[1]!.user ?? '', /\[FORMAT REPAIR\]/)

  // Cache hit must NOT call ctx.llm again.
  const hit = await runner.handlePost('books/b1/mindmap', { target: 'ch1' })
  assert.equal(hit.handled, true)
  assert.equal(calls.length, 2)
})

test('LocalAiRunner runs multi-part chapter slides and text-atlas via ctx.llm', async () => {
  const prompts: string[] = []
  const queue = [
    '{"summary":"Summary of part 1."}',
    '{"summary":"Summary of part 2."}',
    '{"theme":"history","slides":[{"layout":"overview","title":"Title","takeaway":"Key","items":[{"heading":"Point","text":"Detail"}]}]}',
    '{"title":"Pearl Harbor","period":"1941","region":"Hawaii","places":[{"name":"珍珠港","aliases":["Pearl Harbor"],"kind":"harbor_bay","country":"US","region":"Hawaii"}]}',
  ]
  const services: Record<string, unknown> = {
    agentDefaultModel: { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }) },
    llm: {
      prepareCall: async (cfg: Record<string, unknown>) => ({
        config: cfg,
        stream: (opts: { system?: string }) => {
          prompts.push(opts.system ?? '')
          return makeStream(queue.shift()!)
        },
      }),
    },
  }
  const client = {
    config: { baseUrl: DEFAULT_BASE_URL, allowLoopbackHttp: false, requestTimeoutMs: 5000, cacheEnabled: true, maxCacheMb: 128, localAiMode: 'dsh' },
    requestJson: async (apiPath: string, init?: { body?: string }) => {
      if (apiPath.endsWith('/slides/prepare')) {
        return {
          status: 'needs_llm',
          title: 'Chapter 1',
          parts: ['part one text', 'part two text'],
          summarySystemPrompt: 'SUM_SYS',
          finalSystemPrompt: 'FINAL_SYS',
          summaryMaxTokens: 500,
          finalMaxTokens: 2000,
          temperature: 0.2,
        }
      }
      if (apiPath.endsWith('/slides/import')) {
        const body = JSON.parse(init?.body ?? '{}') as { content: string; model: string }
        assert.equal(body.model, 'dsh:deepseek/deepseek-chat')
        return { status: 'ready', result: { title: 'Chapter 1', ...JSON.parse(body.content) }, completed: 1, total: 1 }
      }
      if (apiPath.endsWith('/text-atlas/prepare')) {
        return { status: 'needs_llm', systemPrompt: 'ATLAS_SYS', userPrompt: 'ATLAS_USER', maxTokens: 500, temperature: 0 }
      }
      if (apiPath.endsWith('/text-atlas/import')) {
        const body = JSON.parse(init?.body ?? '{}') as { confirmed: boolean; locator?: unknown; model: string }
        assert.equal(body.confirmed, true)
        assert.deepEqual(body.locator, { chapter: 1, start: 0, end: 20 })
        assert.equal(body.model, 'dsh:deepseek/deepseek-chat')
        return { status: 'ready', map: { title: 'Pearl Harbor' }, unresolved: [], createdAt: 1, cached: false }
      }
      throw new Error(`Unexpected path: ${apiPath}`)
    },
  } as unknown as InfiniteReaderClient

  const runner = new LocalAiRunner({ ctx: { get: (k: string) => services[k] } as unknown as Context, client, mode: 'dsh' })
  const slidesRes = await runner.handlePost('books/b1/slides', { target: 'ch1' })
  assert.equal(slidesRes.handled, true)
  assert.deepEqual(prompts.slice(0, 3), ['SUM_SYS', 'SUM_SYS', 'FINAL_SYS'])

  const atlasRes = await runner.handlePost('books/b1/text-atlas', {
    text: '珍珠港事件',
    confirmed: true,
    locator: { chapter: 1, start: 0, end: 20 },
  })
  assert.equal(atlasRes.handled, true)
  assert.equal(prompts[3], 'ATLAS_SYS')
})

test('proxy tags x-ir-llm: dsh when handled and falls back to upstream when no DSH model is available', async () => {
  let handler!: (req: IncomingMessage, res: ServerResponse) => Promise<void>
  const ctx = {
    webServer: {
      register: (def: { handler: typeof handler }) => {
        handler = def.handler
        return () => {}
      },
    },
  } as unknown as Context

  const client = {
    config: { baseUrl: DEFAULT_BASE_URL, allowLoopbackHttp: false, requestTimeoutMs: 5000, cacheEnabled: true, maxCacheMb: 128, localAiMode: 'dsh' },
    readGrant: async () => ({ userId: 'u1', token: 'tok' }),
    revokeGrantIfMatching: async () => false,
    requestJson: async (apiPath: string) => {
      if (apiPath.endsWith('/mindmap/prepare')) {
        return { status: 'ready', result: { title: 'Ch1', tree: { text: 'Root', children: [] } }, cached: true }
      }
      throw new Error(`Unexpected: ${apiPath}`)
    },
  } as unknown as InfiniteReaderClient

  const localAi = new LocalAiRunner({
    ctx: {
      get: (k: string) =>
        k === 'llm'
          ? { prepareCall: async () => ({ config: {}, stream: () => makeStream('{}') }), listProviders: () => [{ id: 'p' }], listModels: async () => [{ id: 'm' }] }
          : undefined,
    } as unknown as Context,
    client,
    mode: 'dsh',
  })

  let upstreamHit = false
  const fakeFetch = (async () => {
    upstreamHit = true
    return new Response(JSON.stringify({ status: 'cloud' }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof fetch

  registerWebProxy(ctx, client, fakeFetch, undefined, undefined, localAi)
  const r1 = makeFakeRes()
  await handler(makeFakeReq('POST', '/api/infinite-reader/api/books/b1/mindmap', { target: 'ch1' }), r1)
  assert.equal(r1.statusCode, 200)
  assert.equal(r1.headers['x-ir-llm'], 'dsh')
  assert.equal(upstreamHit, false)

  // With no models registered, falls through to Cloudflare upstream cleanly.
  const emptyAi = new LocalAiRunner({
    ctx: {
      get: (k: string) =>
        k === 'llm' ? { prepareCall: async () => ({ config: {}, stream: () => makeStream('{}') }), listProviders: () => [] } : undefined,
    } as unknown as Context,
    client,
    mode: 'dsh',
  })
  registerWebProxy(ctx, client, fakeFetch, undefined, undefined, emptyAi)
  const r2 = makeFakeRes()
  await handler(makeFakeReq('POST', '/api/infinite-reader/api/books/b1/mindmap', { target: 'ch1' }), r2)
  assert.equal(r2.statusCode, 200)
  assert.equal(upstreamHit, true)
  assert.equal(r2.headers['x-ir-llm'], undefined)
})

test('proxy streams multi-step Canvas Excalidraw agent via DSH ctx.llm (402 search fallback, spec repair, and L3 layout self-check)', async () => {
  let handler!: (req: IncomingMessage, res: ServerResponse) => Promise<void>
  const ctx = {
    webServer: {
      register: (def: { handler: typeof handler }) => {
        handler = def.handler
        return () => {}
      },
    },
  } as unknown as Context

  const llmOutputs = [
    // Step 1: Model tries search_book (which 402s without cloud embedding credits) + read_book_passage (free!)
    JSON.stringify({
      action: 'retrieve',
      calls: [
        { tool: 'search_book', query: '日本飞行员 训练' },
        { tool: 'read_book_passage', chapterHref: 'OEBPS/ch3.xhtml', start: 0 },
      ],
    }),
    // Step 2: Model emits an invalid spec first (triggers 400 -> [SPEC REPAIR])
    '<think>drafting...</think>\n```json\n{"action":"draw","summary":"初稿","spec":{"kind":"table","title":"坏表","columns":["单列"],"rows":[]}}\n```',
    // Step 2 repair: Model emits an L3 scene that compiles with a shape_overlap warning
    JSON.stringify({
      action: 'draw',
      summary: '已根据第三章原文绘制日本飞行员训练结构图。',
      spec: {
        kind: 'scene',
        title: '飞行员训练结构',
        primitives: [
          { type: 'rect', id: 'a', x: 0, y: 0, w: 140, h: 60, label: '霞浦初训', citationIds: [1] },
          { type: 'rect', id: 'b', x: 10, y: 10, w: 140, h: 60, label: '舰载进阶', citationIds: [1] },
        ],
      },
    }),
    // Step 3 ([LAYOUT SELF-CHECK]): Model separates overlapping shapes
    JSON.stringify({
      action: 'draw',
      summary: '已根据第三章原文绘制日本飞行员训练结构图。',
      spec: {
        kind: 'scene',
        title: '飞行员训练结构',
        primitives: [
          { type: 'rect', id: 'a', x: 0, y: 0, w: 140, h: 60, label: '霞浦初训', citationIds: [1] },
          { type: 'rect', id: 'b', x: 220, y: 0, w: 140, h: 60, label: '舰载进阶', citationIds: [1] },
          { type: 'arrow', from: 'a', to: 'b' },
        ],
      },
    }),
  ]

  const llmPrompts: string[] = []
  let importCount = 0
  const client = {
    config: { baseUrl: DEFAULT_BASE_URL, allowLoopbackHttp: false, requestTimeoutMs: 5000, cacheEnabled: true, maxCacheMb: 128, localAiMode: 'dsh' },
    readGrant: async () => ({ userId: 'u1', token: 'tok' }),
    revokeGrantIfMatching: async () => false,
    requestJson: async (apiPath: string, init?: { body?: string }) => {
      if (apiPath === '/api/books/b1/canvas/c1/prepare') {
        return {
          hasScene: false,
          item: { id: 'c1', title: '待生成', cardKind: 'scene', anchor: { chapter: 2, start: 0, end: 20, quote: '飞行员资格' }, spec: null },
        }
      }
      if (apiPath === '/api/agent-tools/books/b1/search') {
        throw new InfiniteReaderApiError(402, 'insufficient_credits', 'Credits balance is insufficient')
      }
      if (apiPath.startsWith('/api/agent-tools/books/b1/passage?')) {
        assert.match(apiPath, /chapterHref=OEBPS%2Fch3\.xhtml/)
        return {
          bookId: 'b1',
          bookTitle: '燃烧的大洋',
          passages: [
            { chunkId: 'ck1', ordinal: 1, chapter: 2, chapterTitle: '第三章', chapterHref: 'OEBPS/ch3.xhtml', start: 0, end: 80, text: '霞浦航空队对预备学员进行严苛筛选与训练。' },
          ],
          nextStart: null,
        }
      }
      if (apiPath === '/api/books/b1/canvas/c1/import') {
        importCount += 1
        const body = JSON.parse(init?.body ?? '{}') as { status: string; spec: { kind: string; title: string; primitives?: Array<{ x?: number }> }; citations: Array<{ n: number; chapterHref?: string }>; model: string }
        assert.equal(body.model, 'dsh:anthropic/claude-sonnet-4-5')
        assert.equal(body.citations.length, 1)
        assert.equal(body.citations[0]!.chapterHref, 'OEBPS/ch3.xhtml')
        if (importCount === 1) {
          throw new InfiniteReaderApiError(400, 'invalid_canvas_spec', 'Provide at least 2 non-empty column headers.')
        }
        const overlapping = (body.spec.primitives?.[1]?.x ?? 0) < 100
        return {
          status: 'ready',
          spec: body.spec,
          scene: { elements: [{ id: overlapping ? 'initial' : 'repaired' }], appState: {}, width: 640, height: 320 },
          citations: body.citations,
          warnings: overlapping ? ['shape_overlap:a&b (85%)'] : [],
        }
      }
      throw new Error(`Unexpected API call: ${apiPath}`)
    },
  } as unknown as InfiniteReaderClient

  const localAi = new LocalAiRunner({
    ctx: {
      get: (k: string) =>
        k === 'agentDefaultModel'
          ? { currentSelection: () => ({ provider: 'anthropic', model: 'claude-sonnet-4-5' }) }
          : k === 'llm'
            ? {
                prepareCall: async (cfg: Record<string, unknown>) => ({
                  config: cfg,
                  stream: (opts: { messages: Array<{ content: Array<{ text: string }> }> }) => {
                    llmPrompts.push(opts.messages[0]?.content[0]?.text ?? '')
                    return makeStream(llmOutputs.shift()!)
                  },
                }),
              }
            : undefined,
    } as unknown as Context,
    client,
    mode: 'dsh',
  })

  let upstreamHit = false
  const fakeFetch = (async () => {
    upstreamHit = true
    return new Response('event: done\ndata: {}\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }) as unknown as typeof fetch

  registerWebProxy(ctx, client, fakeFetch, undefined, undefined, localAi)
  const res = makeFakeRes()
  await handler(
    makeFakeReq('POST', '/api/infinite-reader/api/books/b1/canvas/c1/run', {
      operationId: 'op-dsh-canvas-1',
      instruction: '整理一下一名日本飞行员的训练结构',
      preferredKind: 'scene',
      selection: { text: '赢得飞行员资格的人很少会被殴打', chapterTitle: '第三章' },
      readingPosition: { chapter: 3, start: 10, chapterHref: 'OEBPS/ch3.xhtml', chapterTitle: '第三章' },
    }),
    res,
  )

  assert.equal(res.statusCode, 200)
  assert.equal(res.headers['x-ir-llm'], 'dsh')
  assert.match(res.headers['content-type'] ?? '', /text\/event-stream/)
  assert.equal(upstreamHit, false)
  assert.equal(importCount, 3)
  assert.match(llmPrompts[1] ?? '', /vector_search_requires_credits/)
  assert.match(llmPrompts[2] ?? '', /\[SPEC REPAIR\]/)
  assert.match(llmPrompts[3] ?? '', /\[LAYOUT SELF-CHECK\]/)

  const sseText = Buffer.concat(res.chunks).toString('utf8')
  assert.match(sseText, /event: tool\ndata: \{"name":"read_book_passage"\}/)
  assert.match(sseText, /"id":"repaired"/)
  assert.match(sseText, /event: answer\ndata: \{"text":"已根据第三章原文绘制日本飞行员训练结构图。"\}/)
  assert.match(sseText, /event: done\ndata: \{"operationId":"op-dsh-canvas-1","status":"done"\}/)
})

test('LocalAiRunner passes real @deepseek-ai/dsh-llm LlmRuntime prepareCall config equality guard with adapter defaults', async () => {
  const cordis = new Context()
  const fiber = await cordis.plugin(LlmRuntime)

  const capturedCalls: GenerateOptions[] = []
  const scriptedReplies = [
    JSON.stringify({
      action: 'retrieve',
      calls: [
        { tool: 'get_book_outline' },
        { tool: 'read_book_passage', chapter: 1 },
        { tool: 'read_book_passage', chapter: 2 },
        { tool: 'read_book_passage', chapter: 3 },
        { tool: 'read_book_passage', chapter: 4 },
      ],
    }),
    JSON.stringify({
      action: 'draw',
      summary: '已汇总九位诗人的核心脉络。',
      spec: {
        kind: 'table',
        title: '九位诗人脉络总表',
        columns: ['诗人', '时代与核心转化'],
        rows: [
          ['屈原', '乱世孤忠，以骚体转化沉痛'],
          ['陶渊明', '归田守拙，化忧患为平淡自然'],
        ],
        rowCitations: [[1], [2]],
      },
    }),
    '{"text":"中心主题","children":[]}',
  ]

  class StrictAdapter extends LlmAdapter {
    override async resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
      if (model === 'non-reasoning-model') {
        return {
          provider,
          id: model,
          name: 'Non-Reasoning',
          defaultMaxTokens: 64_000,
          context: { contextWindow: 128_000 },
        }
      }
      return {
        provider,
        id: model,
        name: 'DeepSeek V4 Pro',
        defaultMaxTokens: 256_000,
        context: { contextWindow: 1_000_000 },
        reasoning: {
          efforts: [
            { id: ReasoningEffortId('off'), name: 'Off' },
            { id: ReasoningEffortId('high'), name: 'High' },
          ],
          defaultEffort: ReasoningEffortId('high'),
        },
      }
    }

    override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
      capturedCalls.push(options)
      const reply = scriptedReplies.shift() ?? '{}'
      yield { type: 'block-start', index: 0, blockType: 'reasoning' }
      yield { type: 'reasoning-delta', index: 0, text: 'analyzing chapters...' }
      yield { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'analyzing chapters...' } }
      yield { type: 'block-start', index: 1, blockType: 'text' }
      yield { type: 'text-delta', index: 1, text: reply }
      yield { type: 'block-end', index: 1, block: { type: 'text', text: reply } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }

  cordis.llm.registerAdapter(['deepseek-official'], new StrictAdapter())

  let currentSel = { provider: 'deepseek-official', model: 'deepseek-v4-pro' } as {
    provider: string
    model: string
    reasoningEffort?: string
  }
  const hostCtx = {
    get: (k: string) => {
      if (k === 'llm') return cordis.llm
      if (k === 'agentDefaultModel') return { currentSelection: () => currentSel }
      return undefined
    },
  } as unknown as Context

  let importedStatus = ''
  const client = {
    config: { baseUrl: DEFAULT_BASE_URL, allowLoopbackHttp: false, requestTimeoutMs: 5000, cacheEnabled: true, maxCacheMb: 128, localAiMode: 'dsh' },
    requestJson: async (apiPath: string, init?: { body?: string }) => {
      if (apiPath === '/api/books/b9/canvas/c9/prepare') {
        return {
          hasScene: false,
          item: { id: 'c9', title: '总结一下本书的九位诗人', cardKind: 'table', anchor: { chapter: 0, start: 0, end: 42, quote: '本书选择了九位诗人。' }, spec: null },
        }
      }
      if (apiPath.startsWith('/api/agent-tools/books/b9/outline')) {
        return {
          book: { bookId: 'b9', title: '九诗心', chapterCount: 9 },
          chapters: [1, 2, 3, 4].map((ch) => ({ chapter: ch, title: `第${ch}章`, href: `ch${ch}.xhtml`, start: 0, end: 500 })),
          nextChapter: null,
        }
      }
      if (apiPath.startsWith('/api/agent-tools/books/b9/passage?')) {
        const ch = Number(new URL(apiPath, 'http://ir.local').searchParams.get('chapter') ?? '1')
        return {
          bookId: 'b9',
          bookTitle: '九诗心',
          passages: [{ chunkId: `ck-${ch}`, chapter: ch, chapterTitle: `第${ch}章`, chapterHref: `ch${ch}.xhtml`, start: 0, end: 120, text: `第${ch}章诗人原文摘录` }],
          nextStart: null,
        }
      }
      if (apiPath === '/api/books/b9/canvas/c9/import') {
        const body = JSON.parse(init?.body ?? '{}') as { status: string; spec: Record<string, unknown>; citations: unknown[]; error?: string }
        importedStatus = body.status
        if (body.status === 'failed') {
          throw new Error(`Unexpected failure import: ${body.error}`)
        }
        return {
          status: 'ready',
          spec: body.spec,
          scene: { elements: [{ id: 'table-ok' }], appState: {}, width: 720, height: 360 },
          citations: body.citations,
          warnings: [],
        }
      }
      if (apiPath === '/api/books/b9/mindmap/prepare') {
        return { status: 'needs_llm', title: '序', systemPrompt: 'MM_SYS', userPrompt: 'MM_USER', maxTokens: 1200, temperature: 0.2 }
      }
      if (apiPath === '/api/books/b9/mindmap/import') {
        const body = JSON.parse(init?.body ?? '{}') as { content: string; model: string }
        return { status: 'ready', result: { title: '序', tree: JSON.parse(body.content), model: body.model }, cached: false }
      }
      throw new Error(`Unexpected path: ${apiPath}`)
    },
  } as unknown as InfiniteReaderClient

  try {
    const runner = new LocalAiRunner({ ctx: hostCtx, client, mode: 'dsh' })
    const events: Array<{ event: string; data: unknown }> = []
    await runner.streamCanvasRun({
      bookId: 'b9',
      itemId: 'c9',
      body: {
        operationId: 'op-real-runtime',
        instruction: '总结一下本书的九位诗人',
        preferredKind: 'table',
        selection: { text: '本书选择了九位诗人。他们的共同特点是身处于大变局的时代。' },
      },
      selection: currentSel,
      emit: (event, data) => events.push({ event, data }),
    })

    assert.equal(importedStatus, 'ready')
    assert.equal(events.some((e) => e.event === 'error'), false)
    assert.equal(events.some((e) => e.event === 'canvas_card'), true)
    assert.equal(events.at(-1)?.event, 'done')
    // All 5 calls in step 1 were executed (no longer truncated at 3), and adapter defaults stayed intact!
    assert.equal(capturedCalls.length, 2)
    assert.equal(capturedCalls[0]?.reasoningEffort, 'high')
    assert.equal(capturedCalls[0]?.temperature, undefined)

    // Verify stale reasoningEffort on a non-reasoning model gracefully retries without reasoningEffort.
    currentSel = { provider: 'deepseek-official', model: 'non-reasoning-model', reasoningEffort: 'high' }
    const mmRes = await runner.handlePost('books/b9/mindmap', { target: 'ch0' })
    assert.equal(mmRes.handled, true)
    assert.equal(capturedCalls[2]?.model, 'non-reasoning-model')
    assert.equal(capturedCalls[2]?.reasoningEffort, undefined)
  } finally {
    fiber.dispose()
  }
})
