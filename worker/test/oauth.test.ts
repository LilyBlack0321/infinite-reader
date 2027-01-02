import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import worker from "../src/index";
import { fakeAI, makeEnv, resetDb, termsConsent } from "./helpers";

beforeEach(resetDb);

class WorkerClient {
  cookies = new Map<string, string>();
  constructor(public te: ReturnType<typeof makeEnv>) {}

  private cookieHeader(): string {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
  }

  private captureCookies(res: Response) {
    const set = res.headers.getSetCookie?.() ?? [];
    for (const sc of set) {
      const [pair] = sc.split(";");
      const eq = pair!.indexOf("=");
      if (eq < 0) continue;
      const name = pair!.slice(0, eq).trim();
      const value = pair!.slice(eq + 1).trim();
      if (/max-age=0|expires=thu, 01 jan 1970/i.test(sc) || value === "") {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, value);
      }
    }
  }

  async fetch(path: string, init: RequestInit & { json?: unknown; form?: Record<string, string | string[]> } = {}) {
    const headers = new Headers(init.headers);
    const ch = this.cookieHeader();
    if (ch) headers.set("cookie", ch);
    let body = init.body;
    if (init.json !== undefined) {
      body = JSON.stringify(init.json);
      headers.set("content-type", "application/json");
    } else if (init.form !== undefined) {
      const params = new URLSearchParams();
      for (const [k, v] of Object.entries(init.form)) {
        if (Array.isArray(v)) for (const item of v) params.append(k, item);
        else params.set(k, v);
      }
      body = params.toString();
      headers.set("content-type", "application/x-www-form-urlencoded");
    }
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request(`https://reader.test${path}`, { ...init, headers, body, redirect: "manual" }), this.te.env, ctx);
    this.captureCookies(res);
    const buf = await res.arrayBuffer();
    await waitOnExecutionContext(ctx);
    return new Response(buf, { status: res.status, headers: res.headers });
  }

  async login(email: string) {
    const r = await this.fetch("/api/auth/email/request", { method: "POST", json: { email } });
    expect(r.status).toBe(200);
    const code = this.te.sent.at(-1)!.text.match(/\b(\d{6})\b/)![1]!;
    const v = await this.fetch("/api/auth/email/verify", { method: "POST", json: { email, code, terms: termsConsent } });
    expect(v.status).toBe(200);
    return ((await v.json()) as { user: { id: string; email: string } }).user;
  }

  async issueBearer(email: string) {
    const r = await this.fetch("/api/auth/email/request", { method: "POST", json: { email } });
    expect(r.status).toBe(200);
    const code = this.te.sent.at(-1)!.text.match(/\b(\d{6})\b/)![1]!;
    const v = await this.fetch("/api/auth/email/verify", {
      method: "POST",
      json: { email, code, terms: termsConsent, tokenMode: "bearer" },
    });
    expect(v.status).toBe(200);
    return (await v.json()) as { user: { id: string; email: string }; token: string };
  }
}

async function pkcePair() {
  const verifier = "verifier_" + crypto.randomUUID().replace(/-/g, "") + "_" + crypto.randomUUID().replace(/-/g, "");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return { verifier, challenge };
}

function extractHandle(html: string): string {
  const m = html.match(/name="handle"\s+value="([^"]+)"/);
  if (!m) throw new Error(`Missing consent handle in HTML:\n${html}`);
  return m[1]!;
}

async function registerClient(c: WorkerClient, clientName: string, redirectUri: string) {
  const res = await c.fetch("/oauth/register", {
    method: "POST",
    json: {
      client_name: clientName,
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
  });
  expect(res.status).toBe(201);
  return (await res.json()) as { client_id: string };
}

async function seedBook(te: ReturnType<typeof makeEnv>, userId: string, bookId: string, text: string) {
  const t = Date.now();
  await env.DB.prepare(
    `INSERT INTO books (id, user_id, title, author, language, format, size_bytes, file_key, status,
       chapter_count, chunk_count, indexed_chunks, shelf_indexed_chunks, created_at, updated_at)
     VALUES (?1, ?2, 'OAuth Book', 'Author', 'en', 'epub', 1024, ?3, 'ready', 1, 1, 1, 1, ?4, ?4)`,
  )
    .bind(bookId, userId, `users/${userId}/books/${bookId}.epub`, t)
    .run();
  await env.DB.prepare(
    `INSERT INTO chunks (id, book_id, ordinal, chapter_index, chapter_title, chapter_href, char_start, char_end, text, embedded)
     VALUES (?1, ?2, 0, 0, 'Ch 1', 'ch1.xhtml', 0, ?3, ?4, 1)`,
  )
    .bind(`${bookId}:0`, bookId, text.length, text)
    .run();
  const vectors = await fakeAI.run("@cf/baai/bge-m3", { text: [text] });
  await te.vectorize.upsert([{ id: `${bookId}:0`, namespace: bookId, values: vectors.data[0]! }]);
  await te.shelfVectorize.upsert([{ id: `${bookId}:0`, namespace: userId, values: vectors.data[0]!, metadata: { bookId } }]);
}

async function mcpCall(c: WorkerClient, token: string, method: string, params: Record<string, unknown> = {}) {
  return c.fetch("/api/mcp", {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/json, text/event-stream",
    },
    json: { jsonrpc: "2.0", id: 1, method, params },
  });
}

async function parseMcpData(res: Response) {
  const raw = await res.text();
  const ct = res.headers.get("content-type") ?? "";
  const line = ct.includes("text/event-stream")
    ? raw.split(/\r?\n/).find((l) => l.startsWith("data:"))!.slice(5).trim()
    : raw;
  return JSON.parse(line) as { result?: { isError?: boolean; content: Array<{ text: string }> } };
}

describe("OAuth 2.1 Remote MCP server", () => {
  it("publishes RFC 9728 & RFC 8414 metadata, challenges unauthenticated & cookie-only requests, and supports DCR", async () => {
    const te = makeEnv();
    const anon = new WorkerClient(te);

    // Unauthenticated MCP request returns 401 with resource_metadata and baseline scope.
    const unauth = await anon.fetch("/api/mcp", {
      method: "POST",
      headers: { accept: "application/json, text/event-stream" },
      json: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
    });
    expect(unauth.status).toBe(401);
    const wwwAuth = unauth.headers.get("www-authenticate") ?? "";
    expect(wwwAuth).toContain('resource_metadata="https://reader.test/.well-known/oauth-protected-resource/api/mcp"');
    expect(wwwAuth).toContain('scope="library:read"');

    // Cookie-only browser request must NOT bypass Bearer OAuth protection.
    const browser = new WorkerClient(te);
    await browser.login("cookie-only@example.com");
    const cookieAttempt = await browser.fetch("/api/mcp", {
      method: "POST",
      headers: { accept: "application/json, text/event-stream" },
      json: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
    });
    expect(cookieAttempt.status).toBe(401);

    // Protected resource metadata (RFC 9728)
    const prmRes = await anon.fetch("/.well-known/oauth-protected-resource/api/mcp");
    expect(prmRes.status).toBe(200);
    const prm = (await prmRes.json()) as { resource: string; authorization_servers: string[]; scopes_supported: string[] };
    expect(prm.resource).toBe("https://reader.test/api/mcp");
    expect(prm.authorization_servers).toEqual(["https://reader.test"]);
    expect(prm.scopes_supported).toEqual(["library:read", "library:search"].filter((s) => s === "library:read"));

    // Authorization server metadata (RFC 8414)
    const asmRes = await anon.fetch("/.well-known/oauth-authorization-server");
    expect(asmRes.status).toBe(200);
    const asm = (await asmRes.json()) as {
      issuer: string;
      authorization_endpoint: string;
      token_endpoint: string;
      registration_endpoint: string;
      scopes_supported: string[];
      code_challenge_methods_supported: string[];
    };
    expect(asm.issuer).toBe("https://reader.test");
    expect(asm.authorization_endpoint).toBe("https://reader.test/oauth/authorize");
    expect(asm.token_endpoint).toBe("https://reader.test/oauth/token");
    expect(asm.registration_endpoint).toBe("https://reader.test/oauth/register");
    expect(asm.scopes_supported).toEqual(["library:read", "library:search", "offline_access"]);
    expect(asm.code_challenge_methods_supported).toContain("S256");

    // Authorization server metadata on a foreign host stays pinned to canonical issuer (no split-brain).
    const foreignCtx = createExecutionContext();
    const foreignAsmRes = await worker.fetch(
      new Request("https://secondary.example/.well-known/oauth-authorization-server"),
      te.env,
      foreignCtx,
    );
    await waitOnExecutionContext(foreignCtx);
    expect(foreignAsmRes.status).toBe(200);
    const foreignAsm = (await foreignAsmRes.json()) as { issuer: string; authorization_endpoint: string; token_endpoint: string };
    expect(foreignAsm.issuer).toBe("https://reader.test");
    expect(foreignAsm.authorization_endpoint).toBe("https://reader.test/oauth/authorize");
    expect(foreignAsm.token_endpoint).toBe("https://reader.test/oauth/token");

    // /oauth/authorize on a foreign host renders a local 400 error instead of proceeding.
    const foreignAuthCtx = createExecutionContext();
    const foreignAuthRes = await worker.fetch(
      new Request("https://secondary.example/oauth/authorize?response_type=code&client_id=x&redirect_uri=https://evil.example/cb"),
      te.env,
      foreignAuthCtx,
    );
    await waitOnExecutionContext(foreignAuthCtx);
    expect(foreignAuthRes.status).toBe(400);
    expect(foreignAuthRes.headers.get("location")).toBeNull();

    // Invalid authorize request (unknown client) renders local 400 page without redirecting.
    const badAuth = await anon.fetch("/oauth/authorize?response_type=code&client_id=missing&redirect_uri=https://evil.example/cb");
    expect(badAuth.status).toBe(400);
    expect(badAuth.headers.get("location")).toBeNull();
    expect(badAuth.headers.get("x-frame-options")).toBe("DENY");
  });

  it("completes full PKCE S256 OAuth flow with XSS escaping, Deny, step-up scope challenge, Credits, terms check, and grant revocation", async () => {
    const te = makeEnv({ BILLING_MODE: "enforce" });
    const alice = new WorkerClient(te);
    const bob = new WorkerClient(te);
    const aliceUser = await alice.login("alice-oauth@example.com");
    await bob.login("bob-oauth@example.com");
    await seedBook(te, aliceUser.id, "bk-oauth", "OAuth tokens enable delegated access to library search.");

    const redirectUri = "http://127.0.0.1:43210/callback";
    const maliciousName = `<script>alert("xss")</script> MyApp`;
    const { client_id: clientId } = await registerClient(alice, maliciousName, redirectUri);
    const { verifier, challenge } = await pkcePair();

    // 1. Unauthenticated GET /oauth/authorize shows sign-in page with escaped client name, loopback warning, and nonce CSP (no form-action).
    const anon = new WorkerClient(te);
    const authQs = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: "library:read offline_access",
      state: "st-1",
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: "https://reader.test/api/mcp",
    }).toString();
    const signInRes = await anon.fetch(`/oauth/authorize?${authQs}`);
    expect(signInRes.status).toBe(200);
    const signInHtml = await signInRes.text();
    expect(signInHtml).not.toContain("<script>alert(");
    expect(signInHtml).toContain("&lt;script&gt;alert(");
    expect(signInHtml).toContain("127.0.0.1");
    expect(signInHtml).toContain("app on your computer");
    expect(signInRes.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(signInRes.headers.get("content-security-policy")).not.toContain("form-action");
    expect(signInRes.headers.get("referrer-policy")).toBe("same-origin");

    // 2. Authenticated GET /oauth/authorize shows consent page + browser-bound cookie + Deny path.
    const denyConsentRes = await alice.fetch(`/oauth/authorize?${authQs}`);
    expect(denyConsentRes.status).toBe(200);
    expect(denyConsentRes.headers.get("referrer-policy")).toBe("same-origin");
    const denyHtml = await denyConsentRes.text();
    expect(denyHtml).not.toContain("<script>alert(");
    expect(denyHtml).toContain("alice-oauth@example.com");
    const denyHandle = extractHandle(denyHtml);

    // Cross-origin and opaque `Origin: null` POST /oauth/authorize requests are rejected 403.
    const crossOriginPost = await alice.fetch("/oauth/authorize", {
      method: "POST",
      headers: { origin: "https://evil.example" },
      form: { handle: denyHandle, decision: "approve", scope: ["library:read"] },
    });
    expect(crossOriginPost.status).toBe(403);
    const nullOriginPost = await alice.fetch("/oauth/authorize", {
      method: "POST",
      headers: { origin: "null" },
      form: { handle: denyHandle, decision: "approve", scope: ["library:read"] },
    });
    expect(nullOriginPost.status).toBe(403);

    // Deny redirects with access_denied and state (with real same-origin header as browsers send).
    const denied = await alice.fetch("/oauth/authorize", {
      method: "POST",
      headers: { origin: "https://reader.test" },
      form: { handle: denyHandle, decision: "deny" },
    });
    expect(denied.status).toBe(302);
    const deniedLoc = new URL(denied.headers.get("location")!);
    expect(deniedLoc.searchParams.get("error")).toBe("access_denied");
    expect(deniedLoc.searchParams.get("state")).toBe("st-1");

    // 3. Approve read-only grant (library:read + offline_access).
    const consentRes = await alice.fetch(`/oauth/authorize?${authQs}`);
    const consentHandle = extractHandle(await consentRes.text());
    const approved = await alice.fetch("/oauth/authorize", {
      method: "POST",
      headers: { origin: "https://reader.test" },
      form: { handle: consentHandle, decision: "approve", scope: ["library:read", "offline_access"] },
    });
    expect(approved.status).toBe(302);
    const approvedLoc = new URL(approved.headers.get("location")!);
    const code1 = approvedLoc.searchParams.get("code")!;
    expect(code1).toBeTruthy();
    expect(approvedLoc.searchParams.get("state")).toBe("st-1");

    // Exchange code via PKCE S256 token endpoint.
    const tokRes1 = await anon.fetch("/oauth/token", {
      method: "POST",
      form: {
        grant_type: "authorization_code",
        code: code1,
        redirect_uri: redirectUri,
        client_id: clientId,
        code_verifier: verifier,
        resource: "https://reader.test/api/mcp",
      },
    });
    expect(tokRes1.status).toBe(200);
    const tok1 = (await tokRes1.json()) as { access_token: string; refresh_token?: string; scope: string };
    expect(tok1.access_token).toBeTruthy();
    expect(tok1.refresh_token).toBeTruthy();

    // library:read works with 0 Credits.
    const readRes = await mcpCall(anon, tok1.access_token, "tools/call", { name: "list_shelf_books", arguments: {} });
    expect(readRes.status).toBe(200);
    expect(readRes.headers.get("cache-control")).toMatch(/no-cache|no-store/);
    expect(readRes.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    const readData = await parseMcpData(readRes);
    expect(JSON.parse(readData.result!.content[0]!.text)).toMatchObject({ totalBooks: 1, books: [{ bookId: "bk-oauth" }] });

    // Unknown MCP subpath returns 404 even with valid token.
    const unknownRes = await anon.fetch("/api/mcp/unknown", {
      method: "POST",
      headers: { authorization: `Bearer ${tok1.access_token}` },
      json: {},
    });
    expect(unknownRes.status).toBe(404);

    // Calling search_book without library:search triggers 403 insufficient_scope step-up challenge!
    const stepUpRes = await mcpCall(anon, tok1.access_token, "tools/call", {
      name: "search_book",
      arguments: { bookId: "bk-oauth", query: "delegated" },
    });
    expect(stepUpRes.status).toBe(403);
    expect(stepUpRes.headers.get("www-authenticate")).toContain('error="insufficient_scope"');
    expect(stepUpRes.headers.get("www-authenticate")).toContain("library:search");

    // 4. Step-up re-authorization with library:read + library:search.
    const pkce2 = await pkcePair();
    const qs2 = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: "library:read library:search",
      state: "st-2",
      code_challenge: pkce2.challenge,
      code_challenge_method: "S256",
      resource: "https://reader.test/api/mcp",
    }).toString();
    const consent2 = await alice.fetch(`/oauth/authorize?${qs2}`);
    const handle2 = extractHandle(await consent2.text());
    const approved2 = await alice.fetch("/oauth/authorize", {
      method: "POST",
      form: { handle: handle2, decision: "approve", scope: ["library:read", "library:search"] },
    });
    const code2 = new URL(approved2.headers.get("location")!).searchParams.get("code")!;
    const tokRes2 = await anon.fetch("/oauth/token", {
      method: "POST",
      form: {
        grant_type: "authorization_code",
        code: code2,
        redirect_uri: redirectUri,
        client_id: clientId,
        code_verifier: pkce2.verifier,
        resource: "https://reader.test/api/mcp",
      },
    });
    expect(tokRes2.status).toBe(200);
    const tok2 = (await tokRes2.json()) as { access_token: string; refresh_token?: string };
    // Without offline_access consent, no refresh token is issued.
    expect(tok2.refresh_token).toBeUndefined();

    // Enforces Credits (402) then succeeds (200) once granted.
    const noCredits = await parseMcpData(
      await mcpCall(anon, tok2.access_token, "tools/call", {
        name: "search_book",
        arguments: { bookId: "bk-oauth", query: "delegated" },
      }),
    );
    expect(noCredits.result!.isError).toBe(true);
    expect(JSON.parse(noCredits.result!.content[0]!.text)).toMatchObject({ error: { status: 402, code: "insufficient_credits" } });

    const nowMs = Date.now();
    await env.DB.prepare(
      `INSERT INTO credit_grants (id, user_id, kind, source_ref, initial_micro, remaining_micro, starts_at, created_at)
       VALUES ('g-oauth-1', ?1, 'topup', 'test:oauth:1', 100000, 100000, ?2, ?2)`,
    )
      .bind(aliceUser.id, nowMs)
      .run();

    const searchOk = await parseMcpData(
      await mcpCall(anon, tok2.access_token, "tools/call", {
        name: "search_book",
        arguments: { bookId: "bk-oauth", query: "delegated" },
      }),
    );
    expect(Boolean(searchOk.result!.isError)).toBe(false);
    expect(JSON.parse(searchOk.result!.content[0]!.text).passages[0].text).toContain("delegated access");

    // 5. Revoking terms blocks existing OAuth tokens immediately (403 terms_required).
    await env.DB.prepare("DELETE FROM terms_acceptances WHERE user_id = ?1").bind(aliceUser.id).run();
    const blockedTerms = await mcpCall(anon, tok2.access_token, "tools/call", { name: "list_shelf_books", arguments: {} });
    expect(blockedTerms.status).toBe(403);
    expect(((await blockedTerms.json()) as { error: { code: string } }).error.code).toBe("terms_required");

    await env.DB.prepare(
      "INSERT INTO terms_acceptances (id, user_id, terms_version, accepted_at, recorded_at, method) VALUES ('ta-oauth', ?1, ?2, ?3, ?3, 'email')",
    )
      .bind(aliceUser.id, termsConsent.version, Date.now())
      .run();

    // 6. Step-up re-authorization replaces the prior DCR client grant (tok1 revoked automatically).
    expect((await mcpCall(anon, tok1.access_token, "tools/call", { name: "list_shelf_books", arguments: {} })).status).toBe(401);

    // Grant management: list & revoke (isolated per user).
    const grantsRes = await alice.fetch("/api/oauth/grants");
    expect(grantsRes.status).toBe(200);
    const grantsBody = (await grantsRes.json()) as { grants: Array<{ id: string; clientName: string; scope: string[] }> };
    expect(grantsBody.grants).toHaveLength(1);
    expect(grantsBody.grants[0]!.clientName).toBe(maliciousName);
    expect(grantsBody.grants[0]!.scope).toEqual(["library:read", "library:search"]);
    expect(JSON.stringify(grantsBody)).not.toContain(tok1.access_token);
    expect(JSON.stringify(grantsBody)).not.toContain(tok2.access_token);

    // Bob cannot see or revoke Alice's grants.
    const bobGrants = (await (await bob.fetch("/api/oauth/grants")).json()) as { grants: unknown[] };
    expect(bobGrants.grants).toHaveLength(0);
    const grantId = grantsBody.grants[0]!.id;
    await bob.fetch(`/api/oauth/grants/${grantId}`, { method: "DELETE" });
    expect((await mcpCall(anon, tok2.access_token, "tools/call", { name: "list_shelf_books", arguments: {} })).status).toBe(200);

    // D1 outage on /api/mcp returns 503 with Retry-After instead of uncaught exception.
    const brokenEnv = makeEnv({
      DB: {
        prepare() {
          throw new Error("D1_ERROR: internal error");
        },
      },
    });
    const outOAuthCtx = createExecutionContext();
    const outOAuthRes = await worker.fetch(
      new Request("https://reader.test/api/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${tok2.access_token}`,
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      }),
      brokenEnv.env,
      outOAuthCtx,
    );
    await waitOnExecutionContext(outOAuthCtx);
    expect(outOAuthRes.status).toBe(503);
    expect(outOAuthRes.headers.get("retry-after")).toBe("30");

    const outLegacyCtx = createExecutionContext();
    const outLegacyRes = await worker.fetch(
      new Request("https://reader.test/api/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${"a".repeat(40)}`,
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      }),
      brokenEnv.env,
      outLegacyCtx,
    );
    await waitOnExecutionContext(outLegacyCtx);
    expect(outLegacyRes.status).toBe(503);
    expect(outLegacyRes.headers.get("retry-after")).toBe("30");

    // Malformed grant id rejected cleanly with 400.
    expect((await alice.fetch("/api/oauth/grants/bad!id", { method: "DELETE" })).status).toBe(400);

    // Alice revokes grant -> tok2 immediately rejected with 401.
    const revokeRes = await alice.fetch(`/api/oauth/grants/${grantId}`, { method: "DELETE" });
    expect(revokeRes.status).toBe(200);
    expect((await mcpCall(anon, tok2.access_token, "tools/call", { name: "list_shelf_books", arguments: {} })).status).toBe(401);
  });

  it("keeps legacy Bearer session tokens working via resolveExternalToken with terms check and logout revocation", async () => {
    const te = makeEnv();
    const client = new WorkerClient(te);
    const { user, token } = await client.issueBearer("legacy-bearer@example.com");
    await seedBook(te, user.id, "bk-leg", "Legacy bearer session compatibility check.");

    const anon = new WorkerClient(te);
    const readRes = await mcpCall(anon, token, "tools/call", { name: "list_shelf_books", arguments: {} });
    expect(readRes.status).toBe(200);
    expect(JSON.parse((await parseMcpData(readRes)).result!.content[0]!.text)).toMatchObject({ totalBooks: 1 });

    // Legacy Bearer session includes library:search scope too.
    const searchRes = await mcpCall(anon, token, "tools/call", {
      name: "search_book",
      arguments: { bookId: "bk-leg", query: "legacy" },
    });
    expect(searchRes.status).toBe(200);
    expect(JSON.parse((await parseMcpData(searchRes)).result!.content[0]!.text).passages[0].text).toContain("Legacy bearer");

    // Revoking terms returns 403.
    await env.DB.prepare("DELETE FROM terms_acceptances WHERE user_id = ?1").bind(user.id).run();
    const termsRes = await mcpCall(anon, token, "tools/call", { name: "list_shelf_books", arguments: {} });
    expect(termsRes.status).toBe(403);

    // Logout revokes token immediately -> 401.
    await env.DB.prepare(
      "INSERT INTO terms_acceptances (id, user_id, terms_version, accepted_at, recorded_at, method) VALUES ('ta-leg', ?1, ?2, ?3, ?3, 'email')",
    )
      .bind(user.id, termsConsent.version, Date.now())
      .run();
    const logoutRes = await anon.fetch("/api/auth/logout", {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(logoutRes.status).toBe(200);
    const afterLogout = await mcpCall(anon, token, "tools/call", { name: "list_shelf_books", arguments: {} });
    expect(afterLogout.status).toBe(401);
  });
});
