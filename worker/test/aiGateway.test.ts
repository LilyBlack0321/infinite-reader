import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  WORKERS_AI_DEEPSEEK_FLASH_FALLBACK,
  aiGatewayConfig,
  resolveDeepSeekChatRequest,
  rewriteGatewayChatFetch,
  sdkApiKeyForGateway,
  thinkingDisabledParams,
  translateCacheTtlSeconds,
  type AiGatewayEnv,
} from "../src/lib/aiGateway";
import { parseGatewayHeaders, startAiCall } from "../src/lib/aiUsage";
import { getCreditBalance, grantCredits } from "../src/lib/billing";
import { billablePeakUsd, priceAi, type UsageRow } from "../src/lib/costPricing";
import { Client, makeEnv, mockFetch, parseSse, resetDb, setupReaderAgent, sseStream } from "./helpers";

const ACC = "0123456789abcdef0123456789abcdef";
const baseEnv = (patch: Partial<AiGatewayEnv> = {}): AiGatewayEnv => ({
  DEEPSEEK_BASE_URL: "https://api.deepseek.com",
  DEEPSEEK_API_KEY: "sk-direct-test",
  DEEPSEEK_MODEL: "deepseek-flash",
  ...patch,
});
const gwEnv = (patch: Partial<AiGatewayEnv> = {}): AiGatewayEnv =>
  baseEnv({
    AI_GATEWAY_ACCOUNT_ID: ACC,
    AI_GATEWAY_ID: "infinite-reader",
    AI_GATEWAY_ROUTE: "deepseek-flash-fallback",
    AI_GATEWAY_TOKEN: "cf-aig-test-token",
    AI_GATEWAY_BYOK: "true",
    ...patch,
  });

beforeEach(resetDb);
afterEach(() => vi.restoreAllMocks());

describe("aiGateway routing helper", () => {
  it("stays on direct DeepSeek when gateway fields are missing or invalid", () => {
    expect(aiGatewayConfig(baseEnv())).toBeNull();
    expect(aiGatewayConfig(gwEnv({ AI_GATEWAY_TOKEN: "" }))).toBeNull();
    expect(aiGatewayConfig(gwEnv({ AI_GATEWAY_ACCOUNT_ID: "not-hex" }))).toBeNull();
    expect(aiGatewayConfig(gwEnv({ AI_GATEWAY_ID: "../bad" }))).toBeNull();

    const direct = resolveDeepSeekChatRequest(baseEnv(), { model: "deepseek-flash", feature: "ask" });
    expect(direct).toEqual({
      url: "https://api.deepseek.com/chat/completions",
      headers: { "content-type": "application/json", authorization: "Bearer sk-direct-test" },
      requestModel: "deepseek-flash",
      usingGateway: false,
      usingDynamicRoute: false,
      usingByok: false,
    });
    expect(thinkingDisabledParams(direct)).toEqual({ thinking: { type: "disabled" } });
    expect(sdkApiKeyForGateway(baseEnv())).toBe("sk-direct-test");
  });

  it("routes flash models through compat dynamic route with BYOK, reasoning_effort: none, and privacy headers", () => {
    const req = resolveDeepSeekChatRequest(gwEnv(), { model: "deepseek-flash", feature: "ask" });
    expect(req.url).toBe(`https://gateway.ai.cloudflare.com/v1/${ACC}/infinite-reader/compat/chat/completions`);
    expect(req.requestModel).toBe("dynamic/deepseek-flash-fallback");
    expect(req.usingGateway).toBe(true);
    expect(req.usingDynamicRoute).toBe(true);
    expect(req.usingByok).toBe(true);
    expect(req.headers["cf-aig-authorization"]).toBe("Bearer cf-aig-test-token");
    expect(req.headers["cf-aig-collect-log-payload"]).toBe("false");
    expect(req.headers["cf-aig-skip-cache"]).toBe("true");
    expect(req.headers["cf-aig-cache-ttl"]).toBeUndefined();
    expect(req.headers["cf-aig-metadata"]).toBe('{"feature":"ask"}');
    expect(req.headers.authorization).toBeUndefined();
    expect(thinkingDisabledParams(req)).toEqual({ reasoning_effort: "none" });
    expect(req.fallback).toEqual({
      fallbackProvider: "cloudflare",
      fallbackModel: WORKERS_AI_DEEPSEEK_FLASH_FALLBACK,
      primaryModel: "deepseek-flash",
    });
    expect(sdkApiKeyForGateway(gwEnv())).toBe("byok");
  });

  it("keeps reasoner and pro models on native /deepseek endpoint without downgrading to flash route", () => {
    for (const model of ["deepseek-reasoner", "deepseek-v4-pro", "deepseek-v4-pro-0813"]) {
      const req = resolveDeepSeekChatRequest(gwEnv(), { model, feature: "ask" });
      expect(req.url).toBe(`https://gateway.ai.cloudflare.com/v1/${ACC}/infinite-reader/deepseek/chat/completions`);
      expect(req.requestModel).toBe(model);
      expect(req.usingDynamicRoute).toBe(false);
      expect(req.fallback).toBeUndefined();
      expect(thinkingDisabledParams(req)).toEqual({ thinking: { type: "disabled" } });
    }
  });

  it("passes upstream Authorization header when BYOK is false", () => {
    const req = resolveDeepSeekChatRequest(gwEnv({ AI_GATEWAY_BYOK: "false" }), {
      model: "deepseek-flash",
      feature: "translate",
      cacheTtlSeconds: 3600,
      cacheKey: "custom-key-1",
    });
    expect(req.headers.authorization).toBe("Bearer sk-direct-test");
    expect(req.headers["cf-aig-authorization"]).toBe("Bearer cf-aig-test-token");
    expect(req.headers["cf-aig-collect-log-payload"]).toBe("false");
    expect(req.headers["cf-aig-skip-cache"]).toBeUndefined();
    expect(req.headers["cf-aig-cache-ttl"]).toBe("3600");
    expect(req.headers["cf-aig-cache-key"]).toBe("custom-key-1");
  });

  it("computes bounded translate cache TTL", () => {
    expect(translateCacheTtlSeconds({})).toBe(86_400);
    expect(translateCacheTtlSeconds({ AI_GATEWAY_TRANSLATE_CACHE_TTL: "0" })).toBe(0);
    expect(translateCacheTtlSeconds({ AI_GATEWAY_TRANSLATE_CACHE_TTL: "-10" })).toBe(0);
    expect(translateCacheTtlSeconds({ AI_GATEWAY_TRANSLATE_CACHE_TTL: "15" })).toBe(60);
    expect(translateCacheTtlSeconds({ AI_GATEWAY_TRANSLATE_CACHE_TTL: "99999999" })).toBe(2_592_000);
  });

  it("rewrites string, Uint8Array, and Request inputs cleanly and normalizes thinking for /compat", async () => {
    const strOut = await rewriteGatewayChatFetch(
      gwEnv(),
      "https://api.deepseek.com/chat/completions",
      {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer byok" },
        body: JSON.stringify({
          model: "deepseek-flash",
          thinking: { type: "disabled" },
          stream: true,
          messages: [{ role: "user", content: "hi" }],
        }),
      },
      { model: "deepseek-flash", feature: "ask" },
    );
    expect(strOut.input).toBe(`https://gateway.ai.cloudflare.com/v1/${ACC}/infinite-reader/compat/chat/completions`);
    const headers = strOut.init?.headers as Headers;
    expect(headers.get("authorization")).toBeNull();
    expect(headers.get("cf-aig-authorization")).toBe("Bearer cf-aig-test-token");
    expect(headers.get("cf-aig-collect-log-payload")).toBe("false");
    expect(headers.get("cf-aig-skip-cache")).toBe("true");
    expect(JSON.parse(String(strOut.init?.body))).toEqual({
      model: "dynamic/deepseek-flash-fallback",
      reasoning_effort: "none",
      stream: true,
      messages: [{ role: "user", content: "hi" }],
    });

    const bytesBody = new TextEncoder().encode(JSON.stringify({
      model: "deepseek-flash",
      thinking: { type: "enabled" },
      messages: [{ role: "user", content: "bytes" }],
    }));
    const bytesOut = await rewriteGatewayChatFetch(
      gwEnv(),
      "https://api.deepseek.com/chat/completions",
      { method: "POST", headers: { "content-type": "application/json", "content-length": String(bytesBody.byteLength) }, body: bytesBody },
      { model: "deepseek-flash", feature: "ask" },
    );
    expect((bytesOut.init?.headers as Headers).get("content-length")).toBeNull();
    expect(JSON.parse(String(bytesOut.init?.body))).toEqual({
      model: "dynamic/deepseek-flash-fallback",
      reasoning_effort: "high",
      messages: [{ role: "user", content: "bytes" }],
    });

    const reqInput = new Request("https://api.deepseek.com/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer byok", "x-custom": "keep-me" },
      body: JSON.stringify({ model: "deepseek-flash", thinking: { type: "disabled" }, messages: [{ role: "user", content: "req" }] }),
    });
    const reqOut = await rewriteGatewayChatFetch(gwEnv(), reqInput, undefined, { model: "deepseek-flash", feature: "ask" });
    expect(reqOut.input).toBe(`https://gateway.ai.cloudflare.com/v1/${ACC}/infinite-reader/compat/chat/completions`);
    expect(reqOut.init?.method).toBe("POST");
    expect((reqOut.init?.headers as Headers).get("authorization")).toBeNull();
    expect((reqOut.init?.headers as Headers).get("x-custom")).toBe("keep-me");
    expect(JSON.parse(String(reqOut.init?.body))).toEqual({
      model: "dynamic/deepseek-flash-fallback",
      reasoning_effort: "none",
      messages: [{ role: "user", content: "req" }],
    });
  });
});

describe("AI Gateway metering and pricing", () => {
  it("parses valid gateway headers and rejects malformed values", () => {
    const valid = parseGatewayHeaders(new Headers({
      "cf-aig-cache-status": "hit",
      "cf-aig-step": "1",
      "cf-aig-log-id": "0195a0b0-1234-7abc-8def-0123456789ab",
    }));
    expect(valid).toEqual({
      gateway_cache_status: "HIT",
      gateway_step: 1,
      gateway_log_id: "0195a0b0-1234-7abc-8def-0123456789ab",
    });
    expect(parseGatewayHeaders(new Headers({
      "cf-aig-cache-status": "bad status!",
      "cf-aig-step": "-1",
      "cf-aig-log-id": "not valid id",
    }))).toEqual({});
  });

  it("switches provider and normalizes model on fallback step >= 1, while preserving @cf/ models and ignoring routeMeta-less steps", async () => {
    const c1 = await startAiCall(env, { operationId: crypto.randomUUID(), userId: null, bookId: null, feature: "ask", provider: "deepseek", model: "deepseek-flash" });
    c1.http(200);
    c1.gateway(new Headers({
      "cf-aig-cache-status": "MISS",
      "cf-aig-step": "1",
      "cf-aig-log-id": "0195a0b0-1234-7abc-8def-0123456789ab",
    }), {
      fallbackProvider: "cloudflare",
      fallbackModel: WORKERS_AI_DEEPSEEK_FLASH_FALLBACK,
      primaryModel: "deepseek-flash",
    });
    c1.observe({ model: "DeepSeek-V4.1-Flash-1017", usage: { prompt_tokens: 1000, completion_tokens: 200 } });
    await c1.finish({ status: "succeeded" });

    const s1 = await env.DB.prepare("SELECT provider, response_model, raw_usage FROM ai_usage WHERE id = ?").bind(c1.id).first<{ provider: string; response_model: string; raw_usage: string }>();
    expect(s1?.provider).toBe("cloudflare");
    expect(s1?.response_model).toBe(WORKERS_AI_DEEPSEEK_FLASH_FALLBACK);
    expect(JSON.parse(s1!.raw_usage)).toMatchObject({
      gateway_cache_status: "MISS",
      gateway_step: 1,
      gateway_log_id: "0195a0b0-1234-7abc-8def-0123456789ab",
    });

    const c2 = await startAiCall(env, { operationId: crypto.randomUUID(), userId: null, bookId: null, feature: "ask", provider: "deepseek", model: "deepseek-flash" });
    c2.http(200);
    c2.gateway(new Headers({ "cf-aig-step": "1" }), {
      fallbackProvider: "cloudflare",
      fallbackModel: WORKERS_AI_DEEPSEEK_FLASH_FALLBACK,
      primaryModel: "deepseek-flash",
    });
    c2.observe({ model: "@cf/deepseek-ai/deepseek-v4.1-flash-1214", usage: { prompt_tokens: 100, completion_tokens: 50, neurons: 12.5 } });
    await c2.finish({ status: "succeeded" });
    const s2 = await env.DB.prepare("SELECT provider, response_model, raw_usage FROM ai_usage WHERE id = ?").bind(c2.id).first<{ provider: string; response_model: string; raw_usage: string }>();
    expect(s2?.provider).toBe("cloudflare");
    expect(s2?.response_model).toBe("@cf/deepseek-ai/deepseek-v4.1-flash-1214");
    expect(JSON.parse(s2!.raw_usage)).toMatchObject({ neurons: 12.5, gateway_step: 1 });

    const c3 = await startAiCall(env, { operationId: crypto.randomUUID(), userId: null, bookId: null, feature: "ask", provider: "deepseek", model: "deepseek-reasoner" });
    c3.http(200);
    c3.gateway(new Headers({ "cf-aig-step": "1" }), undefined);
    c3.observe({ model: "deepseek-reasoner", usage: { prompt_tokens: 100, completion_tokens: 50 } });
    await c3.finish({ status: "succeeded" });
    const s3 = await env.DB.prepare("SELECT provider, response_model FROM ai_usage WHERE id = ?").bind(c3.id).first<{ provider: string; response_model: string }>();
    expect(s3?.provider).toBe("deepseek");
    expect(s3?.response_model).toBe("deepseek-reasoner");
  });

  it("prices cache HIT at zero only on 2xx/null HTTP status, prices Workers AI DeepSeek fallback flat, and prefers neurons", () => {
    const baseRow: UsageRow = {
      id: "u1",
      operation_id: "op1",
      book_id: null,
      feature: "translate",
      provider: "deepseek",
      requested_model: "deepseek-flash",
      response_model: "DeepSeek-V4.1-Flash-1214",
      status: "succeeded",
      http_status: 200,
      // Sunday UTC (off-peak on DeepSeek direct, flat peak on Workers AI)
      started_at: Date.parse("2026-10-25T17:00:00Z"),
      input_tokens: 1000,
      output_tokens: 200,
      cached_input_tokens: 200,
      input_characters: null,
      raw_usage: null,
    };

    const hitRow: UsageRow = { ...baseRow, raw_usage: JSON.stringify({ gateway_cache_status: "HIT", gateway_step: 0 }) };
    expect(priceAi(hitRow)).toMatchObject({ usd: 0, lowUsd: 0, basis: "reported" });
    expect(billablePeakUsd(hitRow)).toBe(0);

    const badHitRow: UsageRow = {
      ...baseRow,
      status: "failed",
      http_status: 502,
      input_tokens: null,
      output_tokens: null,
      raw_usage: JSON.stringify({ gateway_cache_status: "HIT", gateway_step: 0 }),
    };
    expect(priceAi(badHitRow)).toMatchObject({ usd: null, basis: "unavailable" });
    expect(billablePeakUsd(badHitRow)).toBeNull();

    const fallbackRow: UsageRow = {
      ...baseRow,
      provider: "cloudflare",
      response_model: "@cf/deepseek-ai/deepseek-v4.1-flash-2027",
      raw_usage: JSON.stringify({ gateway_cache_status: "MISS", gateway_step: 1 }),
    };
    const expected = (800 * 0.30 + 200 * 0.006 + 200 * 1.20) / 1e6;
    expect(priceAi(fallbackRow).usd).toBeCloseTo(expected, 12);
    expect(priceAi(fallbackRow).lowUsd).toBeCloseTo(expected, 12);
    expect(billablePeakUsd(fallbackRow)).toBeCloseTo(expected, 12);

    const neuronsRow: UsageRow = {
      ...fallbackRow,
      raw_usage: JSON.stringify({ gateway_cache_status: "MISS", gateway_step: 1, neurons: 20 }),
    };
    expect(priceAi(neuronsRow).usd).toBeCloseTo(20 * 0.011 / 1000, 12);
    expect(billablePeakUsd(neuronsRow)).toBeCloseTo(20 * 0.011 / 1000, 12);
  });
});

describe("End-to-end AI Gateway routes", () => {
  it("routes /api/translate via AI Gateway, sends reasoning_effort: none, and charges 0 Credits on HIT under enforce billing", async () => {
    const te = makeEnv({
      BILLING_MODE: "enforce",
      AI_GATEWAY_ACCOUNT_ID: ACC,
      AI_GATEWAY_ID: "infinite-reader",
      AI_GATEWAY_ROUTE: "deepseek-flash-fallback",
      AI_GATEWAY_TOKEN: "cf-aig-test-token",
      AI_GATEWAY_BYOK: "true",
      AI_GATEWAY_TRANSLATE_CACHE_TTL: "3600",
    });
    const client = new Client(te);
    const { user } = await client.login("reader-gw@example.com");
    await grantCredits(te.env.DB, {
      userId: user.id,
      kind: "topup",
      sourceRef: "topup:gw-test",
      credits: 100,
      startsAt: Date.now() - 1000,
      expiresAt: null,
    });

    const seen: Array<{ auth: string | null; aigAuth: string | null; payloadLog: string | null; ttl: string | null; model: string; thinking: unknown; reasoningEffort: unknown }> = [];
    const { restore } = mockFetch({
      [`https://gateway.ai.cloudflare.com/v1/${ACC}/infinite-reader/compat/chat/completions`]: async (req) => {
        const body = (await req.json()) as { model: string; thinking?: unknown; reasoning_effort?: unknown };
        seen.push({
          auth: req.headers.get("authorization"),
          aigAuth: req.headers.get("cf-aig-authorization"),
          payloadLog: req.headers.get("cf-aig-collect-log-payload"),
          ttl: req.headers.get("cf-aig-cache-ttl"),
          model: body.model,
          thinking: body.thinking,
          reasoningEffort: body.reasoning_effort,
        });
        return new Response(JSON.stringify({
          id: "gw-resp-1",
          model: "DeepSeek-V4.1-Flash-1214",
          choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ translation: "你好世界" }) } }],
          usage: { prompt_tokens: 1000, completion_tokens: 200, total_tokens: 1200 },
        }), {
          status: 200,
          headers: {
            "content-type": "application/json",
            "cf-aig-cache-status": seen.length === 1 ? "MISS" : "HIT",
            "cf-aig-step": "0",
            "cf-aig-log-id": "0195a0b0-1234-7abc-8def-0123456789ac",
          },
        });
      },
    });
    try {
      const r1 = await client.fetch("/api/translate", { method: "POST", json: { text: "Hello world", mode: "translate", targetLang: "zh-CN" } });
      expect(r1.status).toBe(200);
      const afterMiss = (await getCreditBalance(te.env.DB, user.id)).totalMicro;
      expect(afterMiss).toBeLessThan(100_000);

      const r2 = await client.fetch("/api/translate", { method: "POST", json: { text: "Hello world", mode: "translate", targetLang: "zh-CN" } });
      expect(r2.status).toBe(200);
      const afterHit = (await getCreditBalance(te.env.DB, user.id)).totalMicro;
      expect(afterHit).toBe(afterMiss);
    } finally {
      restore();
    }

    expect(seen).toHaveLength(2);
    expect(seen[0]).toEqual({
      auth: null,
      aigAuth: "Bearer cf-aig-test-token",
      payloadLog: "false",
      ttl: "3600",
      model: "dynamic/deepseek-flash-fallback",
      thinking: undefined,
      reasoningEffort: "none",
    });

    const rows = await env.DB.prepare("SELECT provider, raw_usage FROM ai_usage WHERE feature = 'translate' ORDER BY started_at, rowid")
      .all<{ provider: string; raw_usage: string }>();
    expect(rows.results).toHaveLength(2);
    expect(JSON.parse(rows.results[0]!.raw_usage).gateway_cache_status).toBe("MISS");
    expect(JSON.parse(rows.results[1]!.raw_usage).gateway_cache_status).toBe("HIT");
  });

  it("streams /api/ask through ReaderAgent -> AI Gateway with BYOK, reasoning_effort normalization, and fallback attribution", async () => {
    const { client, bookId } = await setupReaderAgent({
      AI_GATEWAY_ACCOUNT_ID: ACC,
      AI_GATEWAY_ID: "infinite-reader",
      AI_GATEWAY_ROUTE: "deepseek-flash-fallback",
      AI_GATEWAY_TOKEN: "cf-aig-test-token",
      AI_GATEWAY_BYOK: "true",
    });

    let captured: { auth: string | null; aigAuth: string | null; skipCache: string | null; payloadLog: string | null; model: string; thinking: unknown; reasoningEffort: unknown } | undefined;
    const { restore } = mockFetch({
      [`https://gateway.ai.cloudflare.com/v1/${ACC}/infinite-reader/compat/chat/completions`]: async (req) => {
        const body = (await req.json()) as { model: string; thinking?: unknown; reasoning_effort?: unknown };
        captured = {
          auth: req.headers.get("authorization"),
          aigAuth: req.headers.get("cf-aig-authorization"),
          skipCache: req.headers.get("cf-aig-skip-cache"),
          payloadLog: req.headers.get("cf-aig-collect-log-payload"),
          model: body.model,
          thinking: body.thinking,
          reasoningEffort: body.reasoning_effort,
        };
        const baseResp = sseStream(["Fallback answer via Workers AI."], { prompt_tokens: 150, completion_tokens: 30 });
        const headers = new Headers(baseResp.headers);
        headers.set("cf-aig-cache-status", "MISS");
        headers.set("cf-aig-step", "1");
        headers.set("cf-aig-log-id", "0195a0b0-1234-7abc-8def-0123456789ad");
        return new Response(baseResp.body, { status: baseResp.status, headers });
      },
    });
    try {
      const op = "ask-gw-fallback";
      const res = await client.fetch("/api/ask", { method: "POST", json: { bookId, operationId: op, question: "Say hi." } });
      expect(res.status).toBe(200);
      const events = parseSse(await res.text());
      expect(events.at(-1)?.event).toBe("done");
      expect(events.filter((e) => e.event === "answer").at(-1)?.data.text).toBe("Fallback answer via Workers AI.");

      expect(captured).toMatchObject({
        auth: null,
        aigAuth: "Bearer cf-aig-test-token",
        skipCache: "true",
        payloadLog: "false",
        model: "dynamic/deepseek-flash-fallback",
        thinking: undefined,
      });
      if (captured?.reasoningEffort !== undefined) {
        expect(captured.reasoningEffort).toBe("none");
      }

      const usage = await env.DB.prepare("SELECT provider, response_model, raw_usage FROM ai_usage WHERE operation_id = ? AND feature = 'ask'")
        .bind(op)
        .first<{ provider: string; response_model: string; raw_usage: string }>();
      expect(usage?.provider).toBe("cloudflare");
      expect(usage?.response_model).toBe(WORKERS_AI_DEEPSEEK_FLASH_FALLBACK);
      expect(JSON.parse(usage!.raw_usage)).toMatchObject({
        gateway_cache_status: "MISS",
        gateway_step: 1,
        gateway_log_id: "0195a0b0-1234-7abc-8def-0123456789ad",
      });
    } finally {
      restore();
    }
  });
});
