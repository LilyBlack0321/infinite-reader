export const WORKERS_AI_DEEPSEEK_FLASH_FALLBACK = "@cf/deepseek-ai/deepseek-v4.1-flash-1017";
export const DEFAULT_TRANSLATE_CACHE_TTL_SECONDS = 86_400;

export interface AiGatewayEnv {
  DEEPSEEK_BASE_URL: string;
  DEEPSEEK_API_KEY: string;
  DEEPSEEK_MODEL?: string;
  AI_GATEWAY_ACCOUNT_ID?: string;
  AI_GATEWAY_ID?: string;
  AI_GATEWAY_ROUTE?: string;
  AI_GATEWAY_TOKEN?: string;
  AI_GATEWAY_BYOK?: string;
  AI_GATEWAY_TRANSLATE_CACHE_TTL?: string;
}

export interface AiGatewayConfig {
  accountId: string;
  gatewayId: string;
  route: string;
  token: string;
  byok: boolean;
}

export interface AiGatewayFallbackMeta {
  fallbackProvider: "cloudflare" | "deepseek";
  fallbackModel: string;
  primaryModel: string;
}

export interface ResolvedChatRequest {
  url: string;
  headers: Record<string, string>;
  requestModel: string;
  usingGateway: boolean;
  usingDynamicRoute: boolean;
  usingByok: boolean;
  fallback?: AiGatewayFallbackMeta;
}

const ACCOUNT_ID_RE = /^[a-f0-9]{32}$/i;
const GATEWAY_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/i;
const ROUTE_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const FLASH_MODELS = new Set([
  "deepseek-flash",
  "deepseek-chat",
  "deepseek-v4-flash",
  "deepseek-v4-flash-vision-exp",
  "deepseek-v4.1-flash-1017",
  "deepseek-v4.1-flash-1214",
]);

/**
 * Returns active Cloudflare AI Gateway config only when account ID, gateway ID, and
 * gateway auth token are all present. Missing fields cleanly stay on direct DeepSeek
 * so local dev, tests, and staged deploys never break before secrets are provisioned.
 */
export function aiGatewayConfig(env: AiGatewayEnv): AiGatewayConfig | null {
  const accountId = env.AI_GATEWAY_ACCOUNT_ID?.trim() ?? "";
  const gatewayId = env.AI_GATEWAY_ID?.trim() ?? "";
  const token = env.AI_GATEWAY_TOKEN?.trim() ?? "";
  if (!ACCOUNT_ID_RE.test(accountId) || !GATEWAY_ID_RE.test(gatewayId) || !token) return null;
  const rawRoute = env.AI_GATEWAY_ROUTE?.trim() ?? "";
  const route = ROUTE_NAME_RE.test(rawRoute) ? rawRoute : "";
  const byok = env.AI_GATEWAY_BYOK?.trim().toLowerCase() === "true";
  return { accountId, gatewayId, route, token, byok };
}

function isFlashFallbackEligible(model: string): boolean {
  return FLASH_MODELS.has(model.trim().toLowerCase());
}

/**
 * Non-streaming translation cache TTL (seconds). Unset defaults to 24h; "0" disables caching.
 */
export function translateCacheTtlSeconds(env: Pick<AiGatewayEnv, "AI_GATEWAY_TRANSLATE_CACHE_TTL">): number {
  const raw = env.AI_GATEWAY_TRANSLATE_CACHE_TTL?.trim();
  if (!raw) return DEFAULT_TRANSLATE_CACHE_TTL_SECONDS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return 0;
  return Math.max(60, Math.min(2_592_000, Math.floor(parsed)));
}

export function resolveDeepSeekChatRequest(
  env: AiGatewayEnv,
  opts: {
    model: string;
    feature: string;
    cacheTtlSeconds?: number;
    cacheKey?: string;
  },
): ResolvedChatRequest {
  const cfg = aiGatewayConfig(env);
  if (!cfg) {
    return {
      url: `${env.DEEPSEEK_BASE_URL.replace(/\/+$/, "")}/chat/completions`,
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${env.DEEPSEEK_API_KEY}`,
      },
      requestModel: opts.model,
      usingGateway: false,
      usingDynamicRoute: false,
      usingByok: false,
    };
  }

  const useDynamicRoute = Boolean(cfg.route && isFlashFallbackEligible(opts.model));
  const base = `https://gateway.ai.cloudflare.com/v1/${cfg.accountId}/${cfg.gatewayId}`;
  const url = useDynamicRoute
    ? `${base}/compat/chat/completions`
    : `${base}/deepseek/chat/completions`;
  const requestModel = useDynamicRoute ? `dynamic/${cfg.route}` : opts.model;

  const headers: Record<string, string> = {
    "content-type": "application/json",
    "cf-aig-authorization": `Bearer ${cfg.token}`,
    // Never persist private book text or illustrations inside AI Gateway request/response logs.
    "cf-aig-collect-log-payload": "false",
    "cf-aig-metadata": JSON.stringify({ feature: opts.feature }),
  };
  if (!cfg.byok) {
    headers.authorization = `Bearer ${env.DEEPSEEK_API_KEY}`;
  }

  const ttl = opts.cacheTtlSeconds && Number.isFinite(opts.cacheTtlSeconds) ? Math.floor(opts.cacheTtlSeconds) : 0;
  if (ttl > 0) {
    headers["cf-aig-cache-ttl"] = String(ttl);
    const cacheKey = opts.cacheKey?.trim();
    if (cacheKey) headers["cf-aig-cache-key"] = cacheKey;
  } else {
    headers["cf-aig-skip-cache"] = "true";
  }

  return {
    url,
    headers,
    requestModel,
    usingGateway: true,
    usingDynamicRoute: useDynamicRoute,
    usingByok: cfg.byok,
    ...(useDynamicRoute
      ? {
          fallback: {
            fallbackProvider: "cloudflare" as const,
            fallbackModel: WORKERS_AI_DEEPSEEK_FLASH_FALLBACK,
            primaryModel: opts.model,
          },
        }
      : {}),
  };
}

/**
 * Return the thinking-disable payload supported by the resolved endpoint:
 * - Dynamic Routing (`/compat/chat/completions`, which may fail over to Workers AI) uses
 *   `reasoning_effort: "none"` (accepted by both DeepSeek V4.1 Flash and Workers AI).
 * - Direct / native `/deepseek/chat/completions` preserves `thinking: { type: "disabled" }`.
 */
export function thinkingDisabledParams(
  target: Pick<ResolvedChatRequest, "usingDynamicRoute">,
): { reasoning_effort: "none" } | { thinking: { type: "disabled" } } {
  return target.usingDynamicRoute ? { reasoning_effort: "none" } : { thinking: { type: "disabled" } };
}

function normalizeCompatThinking(payload: Record<string, unknown>): void {
  const thinking = payload.thinking;
  if (!thinking || typeof thinking !== "object" || Array.isArray(thinking)) return;
  const type = (thinking as { type?: unknown }).type;
  if (type === "disabled") {
    delete payload.thinking;
    payload.reasoning_effort = "none";
  } else if (type === "enabled") {
    delete payload.thinking;
    if (payload.reasoning_effort == null) payload.reasoning_effort = "high";
  }
}

function decodeBodyText(body: BodyInit | null | undefined): string | null {
  if (typeof body === "string") return body;
  if (body instanceof ArrayBuffer) return new TextDecoder().decode(new Uint8Array(body));
  if (ArrayBuffer.isView(body)) return new TextDecoder().decode(new Uint8Array(body.buffer, body.byteOffset, body.byteLength));
  return null;
}

/**
 * Rewrite an OpenAI-compatible streaming `fetch` call (used by Pi's `streamSimple`) so it
 * routes through AI Gateway with privacy headers, optional BYOK key stripping, dynamic
 * route model rewriting, and `thinking` -> `reasoning_effort` normalization for `/compat`.
 */
export async function rewriteGatewayChatFetch(
  env: AiGatewayEnv,
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  opts: { model: string; feature: string; cacheTtlSeconds?: number; cacheKey?: string },
): Promise<{ input: RequestInfo | URL; init: RequestInit | undefined; target: ResolvedChatRequest }> {
  const target = resolveDeepSeekChatRequest(env, opts);
  if (!target.usingGateway) return { input, init, target };

  const isRequest = input instanceof Request;
  const headers = new Headers(isRequest ? input.headers : undefined);
  if (init?.headers) {
    new Headers(init.headers).forEach((value, key) => headers.set(key, value));
  }
  for (const [key, value] of Object.entries(target.headers)) {
    if (key === "content-type" && headers.has("content-type")) continue;
    headers.set(key, value);
  }
  if (target.usingByok) headers.delete("authorization");

  let body: BodyInit | null | undefined = init?.body;
  if (target.usingDynamicRoute) {
    let rawText = decodeBodyText(body);
    if (rawText === null && body === undefined && isRequest && input.body !== null) {
      try {
        rawText = await input.clone().text();
      } catch {
        rawText = null;
      }
    }
    if (rawText !== null) {
      try {
        const parsed = JSON.parse(rawText) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          const obj = parsed as Record<string, unknown>;
          obj.model = target.requestModel;
          normalizeCompatThinking(obj);
          body = JSON.stringify(obj);
          headers.delete("content-length");
        }
      } catch {
        // Leave unparseable bodies untouched rather than corrupting the request.
      }
    }
  }
  if (body === undefined && isRequest && input.body !== null) {
    body = await input.clone().arrayBuffer();
  }

  const nextInit: RequestInit = {
    ...(isRequest
      ? {
          method: input.method,
          signal: input.signal,
          cache: input.cache,
          redirect: input.redirect,
          integrity: input.integrity,
        }
      : {}),
    ...init,
    headers,
    ...(body !== undefined ? { body } : {}),
  };

  return {
    input: target.url,
    init: nextInit,
    target,
  };
}

/** Placeholder passed to SDKs that require a non-empty apiKey when AI Gateway injects BYOK. */
export function sdkApiKeyForGateway(env: AiGatewayEnv): string {
  return aiGatewayConfig(env)?.byok ? "byok" : env.DEEPSEEK_API_KEY;
}
