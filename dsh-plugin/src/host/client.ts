import type { Context } from '@deepseek-ai/cordis'
import { credentialKey, type CredentialKey, type CredentialRecord } from '@deepseek-ai/dsh-credentials'
import { HarnessError } from '@deepseek-ai/dsh-error'
import {
  CREDENTIAL_ID,
  CREDENTIAL_SCOPE,
  type AccountUserSummary,
  type BillingSummary,
  type PluginAuthProviders,
  type PluginConfig,
  type PluginStatusResponse,
  type StoredAccountGrant,
} from '../types.ts'

export const ACCOUNT_CREDENTIAL_KEY: CredentialKey = credentialKey(CREDENTIAL_SCOPE, CREDENTIAL_ID)

export class InfiniteReaderApiError extends HarnessError {
  readonly status: number
  readonly retryAfter?: number

  constructor(status: number, code: string, message: string, retryAfter?: number) {
    super(message, code)
    this.status = status
    this.retryAfter = retryAfter
  }
}

export function parseStoredGrant(record: CredentialRecord | undefined, expectedBaseUrl: string): StoredAccountGrant | null {
  if (!record || record.kind !== 'grant') return null
  const p = record.payload
  if (!p || typeof p !== 'object' || Array.isArray(p)) return null
  const obj = p as Record<string, unknown>
  if (typeof obj.token !== 'string' || !obj.token.trim()) return null
  if (typeof obj.baseUrl !== 'string' || obj.baseUrl !== expectedBaseUrl) return null
  if (typeof obj.userId !== 'string' || typeof obj.email !== 'string') return null
  if (typeof obj.expiresAt === 'number' && obj.expiresAt <= Date.now()) return null
  return {
    baseUrl: obj.baseUrl,
    token: obj.token,
    userId: obj.userId,
    email: obj.email,
    name: typeof obj.name === 'string' ? obj.name : null,
    avatarUrl: typeof obj.avatarUrl === 'string' ? obj.avatarUrl : null,
    expiresAt: typeof obj.expiresAt === 'number' ? obj.expiresAt : null,
    savedAt: typeof obj.savedAt === 'number' ? obj.savedAt : Date.now(),
  }
}

function combineSignals(signal: AbortSignal | undefined, timeoutMs: number): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController()
  const timer = setTimeout(() => {
    controller.abort(new HarnessError(`Infinite Reader request timed out after ${timeoutMs}ms.`, 'REQUEST_TIMEOUT'))
  }, timeoutMs)
  const onAbort = () => controller.abort(signal?.reason)
  if (signal) {
    if (signal.aborted) {
      clearTimeout(timer)
      controller.abort(signal.reason)
    } else {
      signal.addEventListener('abort', onAbort, { once: true })
    }
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    },
  }
}

export interface ApiClientDeps {
  readonly config: PluginConfig
  readonly credentials: Context['credentials']
  readonly fetchImpl?: typeof fetch
}

export class InfiniteReaderClient {
  private readonly fetchImpl: typeof fetch
  readonly config: PluginConfig
  private readonly credentials: Context['credentials']

  constructor(deps: ApiClientDeps) {
    this.config = deps.config
    this.credentials = deps.credentials
    this.fetchImpl = deps.fetchImpl ?? globalThis.fetch
  }

  async readGrant(): Promise<StoredAccountGrant | null> {
    const record = await this.credentials.readRecord(ACCOUNT_CREDENTIAL_KEY)
    return parseStoredGrant(record, this.config.baseUrl)
  }

  async saveGrant(grant: StoredAccountGrant): Promise<void> {
    await this.credentials.modifyRecord(ACCOUNT_CREDENTIAL_KEY, async () => ({
      kind: 'grant',
      payload: grant,
    }))
  }

  /** Remove the stored grant only if its token matches `rejectedToken` (prevents racing a newer sign-in). */
  async revokeGrantIfMatching(rejectedToken: string): Promise<boolean> {
    let removed = false
    await this.credentials.modifyRecord(ACCOUNT_CREDENTIAL_KEY, async (current) => {
      const parsed = parseStoredGrant(current, this.config.baseUrl)
      if (!parsed || parsed.token !== rejectedToken) return current
      removed = true
      return undefined
    })
    return removed
  }

  async clearGrant(): Promise<void> {
    await this.credentials.deleteRecord(ACCOUNT_CREDENTIAL_KEY)
  }

  async fetchProviders(signal?: AbortSignal): Promise<PluginAuthProviders> {
    return this.requestPublicJson<PluginAuthProviders>('/api/auth/providers', { method: 'GET', signal })
  }

  async requestEmailCode(email: string, signal?: AbortSignal): Promise<{ ok: true; expiresInSec: number }> {
    return this.requestPublicJson<{ ok: true; expiresInSec: number }>('/api/auth/email/request', {
      method: 'POST',
      body: JSON.stringify({ email }),
      signal,
    })
  }

  async verifyEmailCodeAndSave(
    params: { email: string; code: string; termsVersion: string; accepted: boolean },
    signal?: AbortSignal,
  ): Promise<StoredAccountGrant> {
    const res = await this.requestPublicJson<{
      user: AccountUserSummary | null
      token?: string
      expiresAt?: number
      tokenType?: string
    }>('/api/auth/email/verify', {
      method: 'POST',
      body: JSON.stringify({
        email: params.email,
        code: params.code,
        terms: { accepted: params.accepted, version: params.termsVersion },
        tokenMode: 'bearer',
      }),
      signal,
    })
    if (!res.token || !res.user) {
      throw new HarnessError(
        'The Infinite Reader backend did not issue a plugin Bearer token. Deploy the updated Worker first.',
        'BEARER_UNSUPPORTED',
      )
    }
    const grant: StoredAccountGrant = {
      baseUrl: this.config.baseUrl,
      token: res.token,
      userId: res.user.id,
      email: res.user.email,
      name: res.user.name,
      avatarUrl: res.user.avatar_url,
      expiresAt: typeof res.expiresAt === 'number' ? res.expiresAt : null,
      savedAt: Date.now(),
    }
    await this.saveGrant(grant)
    return grant
  }

  async verifyTokenAndSave(token: string, signal?: AbortSignal): Promise<StoredAccountGrant> {
    const trimmed = token.trim()
    if (!/^[A-Za-z0-9_-]{32,128}$/.test(trimmed)) {
      throw new HarnessError('Invalid access token format.', 'INVALID_TOKEN')
    }
    const data = await this.requestWithToken<{ user: AccountUserSummary }>(trimmed, '/api/auth/me', {
      method: 'GET',
      signal,
    })
    const grant: StoredAccountGrant = {
      baseUrl: this.config.baseUrl,
      token: trimmed,
      userId: data.user.id,
      email: data.user.email,
      name: data.user.name,
      avatarUrl: data.user.avatar_url,
      expiresAt: null,
      savedAt: Date.now(),
    }
    await this.saveGrant(grant)
    return grant
  }

  async signOut(signal?: AbortSignal): Promise<void> {
    const grant = await this.readGrant()
    if (grant) {
      try {
        await this.requestWithToken(grant.token, '/api/auth/logout', { method: 'POST', signal })
      } catch (_logoutErr) {
        // Remote revocation failure must never block clearing the local credential.
      }
      await this.revokeGrantIfMatching(grant.token)
      return
    }
    await this.clearGrant()
  }

  async status(signal?: AbortSignal): Promise<PluginStatusResponse> {
    const termsUrl = `${this.config.baseUrl}/terms`
    let providers: PluginAuthProviders | null = null
    try {
      providers = await this.fetchProviders(signal)
    } catch (_providerErr) {
      // Surface status even when offline so the UI can show a clear message.
    }
    const grant = await this.readGrant()
    if (!grant) {
      return {
        connected: false,
        baseUrl: this.config.baseUrl,
        email: null,
        userId: null,
        name: null,
        expiresAt: null,
        termsUrl,
        providers,
        user: null,
        billing: null,
        errorCode: null,
        errorMessage: null,
      }
    }
    try {
      const me = await this.requestJson<{ user: AccountUserSummary }>('/api/auth/me', { method: 'GET', signal })
      let billing: BillingSummary | null = null
      try {
        billing = await this.requestJson<BillingSummary>('/api/billing/status', { method: 'GET', signal })
      } catch (_billingErr) {
        // Billing status is optional on deployments with billing disabled.
      }
      return {
        connected: true,
        baseUrl: this.config.baseUrl,
        email: me.user.email,
        userId: me.user.id,
        name: me.user.name,
        expiresAt: grant.expiresAt,
        termsUrl,
        providers,
        user: me.user,
        billing,
        errorCode: null,
        errorMessage: null,
      }
    } catch (err) {
      const code = err instanceof InfiniteReaderApiError ? err.code : 'CONNECTION_FAILED'
      const message = err instanceof Error ? err.message : String(err)
      const disconnected = err instanceof InfiniteReaderApiError && err.status === 401
      return {
        connected: !disconnected,
        baseUrl: this.config.baseUrl,
        email: disconnected ? null : grant.email,
        userId: disconnected ? null : grant.userId,
        name: disconnected ? null : grant.name,
        expiresAt: disconnected ? null : grant.expiresAt,
        termsUrl,
        providers,
        user: null,
        billing: null,
        errorCode: code,
        errorMessage: message,
      }
    }
  }

  async requestJson<T>(
    apiPath: string,
    init: { method?: string; body?: string; signal?: AbortSignal } = {},
  ): Promise<T> {
    const grant = await this.readGrant()
    if (!grant) {
      throw new InfiniteReaderApiError(
        401,
        'IR_NOT_CONNECTED',
        'Not signed in to Infinite Reader. Open the Infinite Reader panel or authorize the account in DSH settings.',
      )
    }
    try {
      return await this.requestWithToken<T>(grant.token, apiPath, init)
    } catch (err) {
      if (err instanceof InfiniteReaderApiError && err.status === 401) {
        await this.revokeGrantIfMatching(grant.token)
      }
      throw err
    }
  }

  private async requestPublicJson<T>(
    apiPath: string,
    init: { method?: string; body?: string; signal?: AbortSignal } = {},
  ): Promise<T> {
    return this.performJson<T>(undefined, apiPath, init)
  }

  private async requestWithToken<T>(
    token: string,
    apiPath: string,
    init: { method?: string; body?: string; signal?: AbortSignal } = {},
  ): Promise<T> {
    return this.performJson<T>(token, apiPath, init)
  }

  private async performJson<T>(
    token: string | undefined,
    apiPath: string,
    init: { method?: string; body?: string; signal?: AbortSignal },
  ): Promise<T> {
    const { signal, cleanup } = combineSignals(init.signal, this.config.requestTimeoutMs)
    const headers: Record<string, string> = { accept: 'application/json' }
    if (token) headers.authorization = `Bearer ${token}`
    if (init.body !== undefined) headers['content-type'] = 'application/json'
    try {
      const res = await this.fetchImpl(`${this.config.baseUrl}${apiPath}`, {
        method: init.method ?? 'GET',
        headers,
        body: init.body,
        redirect: 'error',
        signal,
      })
      if (!res.ok) {
        throw await toApiError(res)
      }
      return (await res.json()) as T
    } catch (err) {
      if (err instanceof InfiniteReaderApiError || err instanceof HarnessError) throw err
      if (signal.aborted) throw signal.reason
      throw new HarnessError(
        `Could not reach Infinite Reader at ${this.config.baseUrl}: ${err instanceof Error ? err.message : String(err)}`,
        'IR_NETWORK_ERROR',
        { cause: err },
      )
    } finally {
      cleanup()
    }
  }
}

async function toApiError(res: Response): Promise<InfiniteReaderApiError> {
  let code = `http_${res.status}`
  let message = `Infinite Reader request failed (${res.status})`
  let retryAfter: number | undefined
  try {
    const body = (await res.json()) as { error?: { code?: unknown; message?: unknown; retryAfter?: unknown } }
    if (typeof body?.error?.code === 'string') code = body.error.code
    if (typeof body?.error?.message === 'string') message = body.error.message
    if (typeof body?.error?.retryAfter === 'number') retryAfter = body.error.retryAfter
  } catch (_nonJson) {
    // Preserve status-based fallback message when upstream returns non-JSON.
  }
  return new InfiniteReaderApiError(res.status, code, message, retryAfter)
}
