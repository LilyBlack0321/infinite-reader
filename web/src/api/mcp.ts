import { api } from './http.ts'

export interface OAuthGrantSummary {
  id: string
  clientId: string
  clientName: string
  clientDomain: string | null
  scope: string[]
  redirectUri: string | null
  createdAt: number
  expiresAt: number | null
}

export interface OAuthGrantsPage {
  grants: OAuthGrantSummary[]
  cursor: string | null
}

export const GRANT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/

export const mcpApi = {
  listGrants: (opts: { cursor?: string } = {}, signal?: AbortSignal) => {
    const qs = opts.cursor ? `?cursor=${encodeURIComponent(opts.cursor)}` : ''
    return api<OAuthGrantsPage>(`/oauth/grants${qs}`, { signal })
  },
  revokeGrant: (grantId: string) => {
    if (!GRANT_ID_RE.test(grantId)) {
      throw new Error('Invalid grant id')
    }
    return api<{ ok: true }>(`/oauth/grants/${encodeURIComponent(grantId)}`, { method: 'DELETE' })
  },
}
