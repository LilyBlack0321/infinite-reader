import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { registerAccountAuthFlow } from './host/authFlow.ts'
import { InfiniteReaderClient } from './host/client.ts'
import { resolvePluginConfig } from './host/config.ts'
import { PersistentDiskCache, defaultCacheRoot } from './host/diskCache.ts'
import { LocalAiRunner } from './host/localAi.ts'
import { registerWebProxy } from './host/proxy.ts'
import { SessionHandoverManager, defaultStateRoot } from './host/sessionHandover.ts'
import { registerReaderTools } from './host/tools.ts'
import { PluginUpdateChecker } from './host/updateCheck.ts'
import { DEFAULT_BASE_URL, type PluginConfig } from './types.ts'

export const name = 'infinite-reader'
export const inject = ['authorization', 'credentials', 'tools', 'webServer']

export const Config = Schema.object({
  baseUrl: Schema.string().default(DEFAULT_BASE_URL).description('Origin of the hosted Infinite Reader Worker.'),
  allowLoopbackHttp: Schema.boolean().default(false).description('Allow http:// loopback origins for local wrangler dev.'),
  requestTimeoutMs: Schema.number().min(1000).max(300_000).default(30_000).description('Upstream request timeout (ms).'),
  cacheEnabled: Schema.boolean().default(true).description('Persist app shell, assets, books, and notes on disk for offline reading.'),
  maxCacheMb: Schema.number().min(64).max(10_240).default(1024).description('Maximum local disk cache size (MiB).'),
  localAiMode: Schema.union(['dsh', 'cloud']).default('dsh').description('Use DSH ctx.llm for Excalidraw desk canvas cards, mindmaps, text-atlas place extraction, and chapter slides when available, or always use Cloudflare.'),
})

export function apply(ctx: Context, rawConfig: Partial<PluginConfig> = {}): void {
  const config = resolvePluginConfig(rawConfig)
  const dshHomePath = (ctx as unknown as { get?: (k: string) => unknown }).get?.('dshHomePath') as
    | ((...segments: string[]) => string)
    | undefined
  const cache = new PersistentDiskCache({
    rootDir: defaultCacheRoot(dshHomePath),
    enabled: config.cacheEnabled,
    maxBytes: config.maxCacheMb * 1024 * 1024,
  })
  const client = new InfiniteReaderClient({
    config,
    credentials: ctx.credentials,
  })
  const handover = new SessionHandoverManager({
    ctx,
    client,
    stateDir: defaultStateRoot(dshHomePath),
  })
  const localAi = new LocalAiRunner({
    ctx,
    client,
    mode: config.localAiMode,
  })
  const updateChecker = new PluginUpdateChecker({
    baseUrl: config.baseUrl,
    allowLoopbackHttp: config.allowLoopbackHttp,
  })
  ctx.effect(() => registerAccountAuthFlow(ctx, client), 'infinite-reader: authorization flow')
  ctx.effect(() => registerWebProxy(ctx, client, globalThis.fetch, cache, handover, localAi, updateChecker), 'infinite-reader: authenticated proxy')
  ctx.effect(() => registerReaderTools(ctx, client), 'infinite-reader: reading tools')
  ctx.effect(() => handover.attachSessionSyncListener(), 'infinite-reader: chat sync listener')
}
