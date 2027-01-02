import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { GRANT_ID_RE, mcpApi } from './mcp.ts'
import { buildMcpEndpoint, buildMcpSnippet, formatGrantTimestamp } from '../ui/mcpConfig.ts'

describe('MCP config snippets and grant helpers', () => {
  it('builds dynamic MCP URL, Claude Code command, and Cursor/Desktop JSON config', () => {
    assert.equal(buildMcpEndpoint('https://ereader.space/'), 'https://ereader.space/api/mcp')
    assert.equal(buildMcpSnippet('https://ereader.space', 'url'), 'https://ereader.space/api/mcp')
    assert.equal(
      buildMcpSnippet('https://ereader.space/', 'claude'),
      'claude mcp add --transport http infinite-reader https://ereader.space/api/mcp',
    )
    const parsed = JSON.parse(buildMcpSnippet('https://example.test', 'json'))
    assert.deepEqual(parsed, {
      mcpServers: {
        'infinite-reader': {
          url: 'https://example.test/api/mcp',
        },
      },
    })
  })

  it('normalizes Unix seconds and milliseconds timestamps', () => {
    assert.equal(formatGrantTimestamp(1_700_000_000), 1_700_000_000_000)
    assert.equal(formatGrantTimestamp(1_700_000_000_000), 1_700_000_000_000)
  })

  it('validates grant ids and encodes cursor/id parameters in mcpApi', async () => {
    assert.equal(GRANT_ID_RE.test('41h1tmTym5w_-uvV'), true)
    assert.equal(GRANT_ID_RE.test('bad!id'), false)
    assert.equal(GRANT_ID_RE.test('user:grant'), false)
    assert.throws(() => mcpApi.revokeGrant('bad!id'), /Invalid grant id/)

    const seen: Array<{ url: string; method: string }> = []
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push({ url: String(input), method: init?.method ?? 'GET' })
      if ((init?.method ?? 'GET') === 'DELETE') {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({ grants: [], cursor: null }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch

    try {
      await mcpApi.listGrants({ cursor: 'abc+1/=' })
      await mcpApi.revokeGrant('grant_123-abc')
      assert.deepEqual(seen, [
        { url: '/api/oauth/grants?cursor=abc%2B1%2F%3D', method: 'GET' },
        { url: '/api/oauth/grants/grant_123-abc', method: 'DELETE' },
      ])
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
