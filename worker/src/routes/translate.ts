import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import {
  TRANSLATE_CONTEXT_MAX_CHARS,
  TRANSLATE_MAX_CHARS,
  TRANSLATE_SYSTEM_PROMPT,
  extractJsonObjectText,
  sanitizeTranslateResponse,
} from "../../../shared/translate";
import { requireAuth, type AppEnv } from "../auth";
import { startAiCall } from "../lib/aiUsage";
import { resolveDeepSeekChatRequest, thinkingDisabledParams, translateCacheTtlSeconds } from "../lib/aiGateway";
import { requireCredits } from "../lib/billing";
import { HttpError, enforceRateLimit, newId, parseBody } from "../lib/util";

export const translate = new Hono<AppEnv>();

const translateBodySchema = z.object({
  text: z.string().trim().min(1).max(TRANSLATE_MAX_CHARS),
  context: z.string().max(TRANSLATE_CONTEXT_MAX_CHARS).optional(),
  bookTitle: z.string().max(240).optional(),
  mode: z.enum(["translate", "context"]).default("translate"),
  targetLang: z.enum(["zh-CN", "en"]).default("zh-CN"),
});

translate.use(
  "*",
  requireAuth,
  bodyLimit({
    maxSize: 16_384,
    onError: (c) => c.json({ error: { code: "too_large", message: "Request too large" } }, 413),
  }),
);

translate.post("/", async (c) => {
  const user = c.get("user");
  await enforceRateLimit(c.env.DB, `translate:${user.id}`, 30, 60);
  const input = await parseBody(c, translateBodySchema);
  await requireCredits(c.env, user, "translate");

  const model = c.env.DEEPSEEK_MODEL || "deepseek-flash";
  const usage = await startAiCall(c.env, {
    operationId: newId(),
    userId: user.id,
    bookId: null,
    feature: "translate",
    provider: "deepseek",
    model,
    inputCharacters: input.text.length + (input.context?.length ?? 0),
  });
  const signal = AbortSignal.timeout(30_000);
  let error: HttpError | undefined;
  try {
    const gatewayReq = resolveDeepSeekChatRequest(c.env, {
      model,
      feature: "translate",
      cacheTtlSeconds: translateCacheTtlSeconds(c.env),
    });
    const response = await fetch(gatewayReq.url, {
      method: "POST",
      signal,
      headers: gatewayReq.headers,
      body: JSON.stringify({
        model: gatewayReq.requestModel,
        ...thinkingDisabledParams(gatewayReq),
        temperature: 0.2,
        max_tokens: 1200,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: TRANSLATE_SYSTEM_PROMPT },
          {
            role: "user",
            content: JSON.stringify({
              mode: input.mode,
              targetLang: input.targetLang,
              ...(input.bookTitle ? { bookTitle: input.bookTitle.slice(0, 200) } : {}),
              excerpt: input.text,
              ...(input.context?.trim() ? { surroundingContext: input.context.trim() } : {}),
            }),
          },
        ],
      }),
    });
    usage.http(response.status);
    usage.gateway(response.headers, gatewayReq.fallback);
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`upstream_${response.status}`);
    }
    const body = (await response.json()) as {
      model?: string;
      choices?: Array<{ finish_reason?: string; message?: { content?: string } }>;
    };
    usage.observe(body);
    const choice = body.choices?.[0];
    if (choice?.finish_reason !== "stop" || !choice.message?.content) {
      throw new Error("incomplete");
    }
    const parsed = JSON.parse(extractJsonObjectText(choice.message.content));
    const result = sanitizeTranslateResponse(parsed, body.model || model);
    await usage.finish({ status: "succeeded" });
    return c.json(result);
  } catch (cause) {
    error = cause instanceof HttpError
      ? cause
      : new HttpError(
          signal.aborted ? 504 : 502,
          "translate_failed",
          signal.aborted ? "翻译超时，请稍后重试。" : "翻译服务暂时不可用，请稍后重试。",
        );
    await usage.finish({ status: signal.aborted ? "aborted" : "failed", errorCode: error.code });
    throw error;
  }
});
