import {
  ExternalTokenError,
  OAuthProvider,
  insufficientScope,
  type OAuthHelpers,
  type OAuthResourceContext,
} from "@cloudflare/workers-oauth-provider";
import { TERMS_VERSION } from "../../../shared/terms";
import { loadSessionByToken, type User } from "../auth";
import { databaseUnavailable } from "./databaseErrors";
import {
  MCP_REQUIRED_SCOPES,
  MCP_SCOPE_OFFLINE,
  MCP_SCOPE_READ,
  MCP_SCOPE_SEARCH,
  MCP_SCOPES_SUPPORTED,
  MCP_SEARCH_TOOLS,
  handleAuthorizedMcp,
  withMcpSecurityHeaders,
} from "../routes/mcp";

export interface McpOAuthProps {
  userId: string;
  authKind: "oauth" | "session";
  scopes?: string[];
  sessionId?: string;
  email?: string;
  name?: string | null;
  avatar_url?: string | null;
}

export type OAuthEnv = Env & { OAUTH_PROVIDER?: OAuthHelpers };

const MAX_CACHED_PROVIDERS = 8;
const providerCache = new Map<string, OAuthProvider<Env>>();

function isLoopbackHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

function canonicalOrigin(raw: string): string {
  const url = new URL(raw);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopbackHost(url.hostname))) {
    throw new Error(`Invalid OAuth issuer protocol: ${url.protocol}`);
  }
  return url.origin.toLowerCase();
}

export function resolveOAuthIssuer(env: Env, requestUrl: string): string {
  const configured = env.MCP_OAUTH_ISSUER?.trim() || env.PUBLIC_BASE_URL?.trim();
  if (configured) return canonicalOrigin(configured);
  return canonicalOrigin(requestUrl);
}

async function requestCallsSearchTool(request: Request): Promise<boolean> {
  if (request.method !== "POST") return false;
  const ct = request.headers.get("content-type") ?? "";
  if (!ct.toLowerCase().includes("application/json")) return false;
  let body: unknown;
  try {
    body = await request.clone().json();
  } catch {
    return false;
  }
  const items = Array.isArray(body) ? body : [body];
  return items.some(
    (item) =>
      item &&
      typeof item === "object" &&
      (item as { method?: unknown }).method === "tools/call" &&
      MCP_SEARCH_TOOLS.has(String((item as { params?: { name?: unknown } }).params?.name ?? "")),
  );
}

async function resolveOAuthUser(
  env: Env,
  props: McpOAuthProps,
): Promise<{ user: User; termsAccepted: boolean } | null> {
  if (props.authKind === "session" && props.email) {
    return {
      user: {
        id: props.userId,
        email: props.email,
        name: props.name ?? null,
        avatar_url: props.avatar_url ?? null,
      },
      termsAccepted: true,
    };
  }
  const row = await env.DB.prepare(
    `SELECT u.id, u.email, u.name, u.avatar_url,
       EXISTS(SELECT 1 FROM terms_acceptances ta WHERE ta.user_id = u.id AND ta.terms_version = ?2) AS terms_accepted
     FROM users u WHERE u.id = ?1`,
  )
    .bind(props.userId, TERMS_VERSION)
    .first<{ id: string; email: string; name: string | null; avatar_url: string | null; terms_accepted: number }>();
  if (!row) return null;
  return {
    user: { id: row.id, email: row.email, name: row.name, avatar_url: row.avatar_url },
    termsAccepted: !!row.terms_accepted,
  };
}

export function createOAuthProvider(issuer: string, defaultHandler: ExportedHandler<Env>): OAuthProvider<Env> {
  const resource = `${issuer}/api/mcp`;

  return new OAuthProvider<Env>({
    apiRoute: "/api/mcp",
    apiHandler: {
      async fetch(request: Request, env: Env, ctx: ExecutionContext) {
        const pathname = new URL(request.url).pathname;
        if (pathname !== "/api/mcp" && pathname !== "/api/mcp/") {
          return withMcpSecurityHeaders(
            Response.json({ error: { code: "not_found", message: "No such endpoint" } }, { status: 404 }),
          );
        }

        const oauthCtx = ctx as OAuthResourceContext<McpOAuthProps>;
        const props = oauthCtx.props;
        if (!props?.userId) {
          return withMcpSecurityHeaders(
            Response.json(
              { error: "invalid_token", error_description: "Missing authenticated subject" },
              { status: 401, headers: { "www-authenticate": 'Bearer realm="Infinite Reader", error="invalid_token"' } },
            ),
          );
        }

        let resolved: { user: User; termsAccepted: boolean } | null;
        try {
          resolved = await resolveOAuthUser(env, props);
        } catch (err) {
          if (databaseUnavailable(err)) {
            return withMcpSecurityHeaders(
              Response.json(
                { error: { code: "database_unavailable", message: "Account storage is temporarily unavailable. Please try again shortly." } },
                { status: 503, headers: { "retry-after": "30" } },
              ),
            );
          }
          throw err;
        }
        if (!resolved) {
          return withMcpSecurityHeaders(
            Response.json(
              { error: "invalid_token", error_description: "Account not found" },
              { status: 401, headers: { "www-authenticate": 'Bearer realm="Infinite Reader", error="invalid_token"' } },
            ),
          );
        }
        if (!resolved.termsAccepted) {
          return withMcpSecurityHeaders(
            Response.json(
              { error: { code: "terms_required", message: "Please sign in again and accept the current Terms of Use." } },
              { status: 403 },
            ),
          );
        }

        const scopes = props.authKind === "session" ? (props.scopes ?? []) : oauthCtx.auth.scope;
        if (!scopes.includes(MCP_SCOPE_READ)) {
          return withMcpSecurityHeaders(insufficientScope(oauthCtx.auth, [MCP_SCOPE_READ]));
        }
        if (!scopes.includes(MCP_SCOPE_SEARCH) && (await requestCallsSearchTool(request))) {
          return withMcpSecurityHeaders(insufficientScope(oauthCtx.auth, [MCP_SCOPE_READ, MCP_SCOPE_SEARCH]));
        }

        return handleAuthorizedMcp(request, env, ctx, {
          user: resolved.user,
          scopes,
        });
      },
    },
    defaultHandler,
    authorizeEndpoint: `${issuer}/oauth/authorize`,
    tokenEndpoint: `${issuer}/oauth/token`,
    clientRegistrationEndpoint: `${issuer}/oauth/register`,
    scopesSupported: [...MCP_SCOPES_SUPPORTED],
    requiredScopes: [...MCP_REQUIRED_SCOPES],
    clientIdMetadataDocumentEnabled: true,
    resourceMetadata: {
      resource,
      authorization_servers: [issuer],
      bearer_methods_supported: ["header"],
      resource_name: "Infinite Reader MCP",
    },
    tokenExchangeCallback: ({ grantType, scope }) => {
      // Only mint refresh tokens when the user explicitly granted offline_access.
      if (grantType === "authorization_code" && !scope.includes(MCP_SCOPE_OFFLINE)) {
        return { refreshTokenTTL: 0 };
      }
    },
    resolveExternalToken: async ({ token, env }) => {
      if (!/^[A-Za-z0-9_-]{32,128}$/.test(token)) return null;
      let session: Awaited<ReturnType<typeof loadSessionByToken>>;
      try {
        session = await loadSessionByToken(env, token);
      } catch (err) {
        if (databaseUnavailable(err)) {
          throw new ExternalTokenError("temporarily_unavailable", {
            statusCode: 503,
            description: "Account storage is temporarily unavailable. Please try again shortly.",
            headers: { "Retry-After": "30" },
          });
        }
        throw err;
      }
      if (!session) return null;
      if (!session.termsAccepted) {
        throw new ExternalTokenError("invalid_token", {
          statusCode: 403,
          description: "Please sign in again and accept the current Terms of Use.",
        });
      }
      return {
        props: {
          userId: session.user.id,
          authKind: "session",
          scopes: [MCP_SCOPE_READ, MCP_SCOPE_SEARCH],
          sessionId: session.sessionId,
          email: session.user.email,
          name: session.user.name,
          avatar_url: session.user.avatar_url,
        } satisfies McpOAuthProps,
        audience: resource,
      };
    },
    onError: ({ status, code, description, internal }) => {
      console.warn(JSON.stringify({ message: "oauth_error", status, code, description, internal }));
    },
  });
}

export function getOAuthProvider(env: Env, requestUrl: string, defaultHandler: ExportedHandler<Env>): OAuthProvider<Env> {
  const issuer = resolveOAuthIssuer(env, requestUrl);
  let provider = providerCache.get(issuer);
  if (!provider) {
    if (providerCache.size >= MAX_CACHED_PROVIDERS) {
      const oldest = providerCache.keys().next().value;
      if (oldest !== undefined) providerCache.delete(oldest);
    }
    provider = createOAuthProvider(issuer, defaultHandler);
    providerCache.set(issuer, provider);
  }
  return provider;
}
