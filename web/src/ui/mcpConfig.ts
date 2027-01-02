export type McpSnippetTab = 'url' | 'claude' | 'json'

export function normalizeMcpOrigin(rawOrigin: string): string {
  return rawOrigin.trim().replace(/\/+$/, '')
}

export function buildMcpEndpoint(origin: string): string {
  return `${normalizeMcpOrigin(origin)}/api/mcp`
}

export function buildMcpSnippet(origin: string, tab: McpSnippetTab): string {
  const endpoint = buildMcpEndpoint(origin)
  if (tab === 'url') return endpoint
  if (tab === 'claude') {
    return `claude mcp add --transport http infinite-reader ${endpoint}`
  }
  return JSON.stringify(
    {
      mcpServers: {
        'infinite-reader': {
          url: endpoint,
        },
      },
    },
    null,
    2,
  )
}

export function formatGrantTimestamp(ts: number): number {
  // @cloudflare/workers-oauth-provider stores grant timestamps in Unix seconds.
  return ts > 1_000_000_000_000 ? ts : ts * 1000
}
