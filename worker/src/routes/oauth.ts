import {
  AuthorizationError,
  CimdFetchError,
  type ConsentDescription,
  type OAuthHelpers,
} from "@cloudflare/workers-oauth-provider";
import { Hono } from "hono";
import { requestLocale, type Locale } from "../../../shared/i18n";
import { TERMS_VERSION } from "../../../shared/terms";
import { type AppEnv, loadSession, requireAuth } from "../auth";
import { emailLoginEnabled } from "../lib/mailer";
import { resolveOAuthIssuer, type McpOAuthProps, type OAuthEnv } from "../lib/oauth";
import { HttpError, randomToken } from "../lib/util";
import {
  MCP_SCOPE_OFFLINE,
  MCP_SCOPE_READ,
  MCP_SCOPE_SEARCH,
  MCP_SCOPES_SUPPORTED,
} from "./mcp";

export const oauthAuthorize = new Hono<AppEnv>();
export const oauthGrants = new Hono<AppEnv>();

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

function getHelpers(env: Env): OAuthHelpers {
  const helpers = (env as OAuthEnv).OAUTH_PROVIDER;
  if (!helpers) {
    throw new HttpError(503, "oauth_not_configured", "OAuth authorization is not configured.");
  }
  return helpers;
}

function htmlSecurityHeaders(base?: Headers, nonce?: string): Headers {
  const headers = new Headers(base);
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  headers.set("X-Frame-Options", "DENY");
  headers.set("X-Content-Type-Options", "nosniff");
  // Use `same-origin` so same-origin `<form method="post">` sends the real `Origin` header (not `Origin: null` under `no-referrer`),
  // while still omitting `Referer` on cross-origin redirects/links to external clients and Google OAuth.
  headers.set("Referrer-Policy", "same-origin");
  headers.set("X-Robots-Tag", "noindex, nofollow");
  const scriptSrc = nonce ? ` script-src 'nonce-${nonce}'; connect-src 'self';` : "";
  // Intentionally omit `form-action` so Chrome/Safari follow OAuth 302 redirects to loopback/external client URIs.
  headers.set(
    "Content-Security-Policy",
    `default-src 'none'; style-src 'unsafe-inline';${scriptSrc} base-uri 'none'; frame-ancestors 'none'`,
  );
  return headers;
}

function pageShell(opts: { title: string; appName: string; locale: Locale; body: string; script?: { nonce: string; code: string } }) {
  return `<!doctype html>
<html lang="${opts.locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(opts.title)} · ${esc(opts.appName)}</title>
<meta name="color-scheme" content="light dark">
<style>
  :root { --bg:#faf8f4; --fg:#2a2623; --muted:#6f6760; --card:#ffffff; --line:#e7e1d8; --accent:#9a4f1d; --warn-bg:#fef6ec; --warn-line:#ecc99e; --danger:#9d2f22; }
  @media (prefers-color-scheme: dark) { :root { --bg:#16130f; --fg:#ece6dd; --muted:#a39a8e; --card:#1e1a15; --line:#332d25; --accent:#e0985f; --warn-bg:#2a2016; --warn-line:#6e4f2e; --danger:#ef8276; } }
  * { box-sizing: border-box; }
  body { margin:0; min-height:100vh; display:flex; align-items:center; justify-content:center; padding:1.5rem; background:var(--bg); color:var(--fg); font:15px/1.6 ui-sans-serif, system-ui, -apple-system, sans-serif; }
  .card { width:100%; max-width:29rem; background:var(--card); border:1px solid var(--line); border-radius:16px; padding:1.75rem; }
  .brand { font:700 1.05rem ui-serif, Georgia, serif; color:var(--muted); margin:0 0 .35rem; }
  h1 { font:600 1.45rem/1.3 ui-serif, Georgia, serif; margin:0 0 .75rem; }
  p { margin:.55rem 0; }
  .meta { color:var(--muted); font-size:.9rem; }
  .box { margin:1rem 0; padding:.8rem .95rem; border-radius:10px; border:1px solid var(--warn-line); background:var(--warn-bg); font-size:.9rem; }
  .scope-list { margin:1rem 0; padding:0; list-style:none; display:flex; flex-direction:column; gap:.6rem; }
  .scope-item { display:flex; align-items:flex-start; gap:.6rem; padding:.7rem .8rem; border:1px solid var(--line); border-radius:10px; cursor:pointer; }
  .scope-item input { margin-top:.22rem; accent-color:var(--accent); }
  .scope-name { font-family: ui-monospace, SFMono-Regular, monospace; font-size:.82rem; font-weight:600; }
  .scope-desc { display:block; font-size:.86rem; color:var(--muted); margin-top:.15rem; }
  .actions { display:flex; gap:.75rem; margin-top:1.25rem; }
  button, .btn { flex:1; padding:.68rem 1rem; border-radius:999px; border:1px solid var(--line); background:transparent; color:var(--fg); font:600 .95rem ui-sans-serif, system-ui, sans-serif; cursor:pointer; text-align:center; text-decoration:none; }
  button.primary, .btn.primary { background:var(--accent); border-color:var(--accent); color:var(--bg); }
  button:disabled { opacity:.55; cursor:not-allowed; }
  .field { display:flex; flex-direction:column; gap:.35rem; margin:.75rem 0; }
  .field label { font-size:.86rem; color:var(--muted); }
  .field input { width:100%; padding:.6rem .75rem; border-radius:10px; border:1px solid var(--line); background:var(--bg); color:var(--fg); font:inherit; }
  .terms { display:flex; gap:.55rem; align-items:flex-start; margin:.9rem 0; font-size:.88rem; color:var(--muted); }
  .terms input { margin-top:.22rem; accent-color:var(--accent); }
  .terms a { color:var(--accent); }
  .divider { text-align:center; color:var(--muted); font-size:.82rem; margin:1rem 0; }
  .err { color:var(--danger); font-size:.88rem; margin:.6rem 0 0; min-height:1.2em; }
  .hidden { display:none; }
  code { font-family: ui-monospace, SFMono-Regular, monospace; font-size:.88em; }
</style>
</head>
<body>
<main class="card">
  <p class="brand">${esc(opts.appName)}</p>
  ${opts.body}
</main>
${opts.script ? `<script nonce="${esc(opts.script.nonce)}">${opts.script.code}</script>` : ""}
</body>
</html>`;
}

function clientSummaryHtml(details: ConsentDescription, locale: Locale): string {
  const isZh = locale === "zh-CN";
  const name = esc(details.clientName);
  const identityLine = details.clientDomain
    ? isZh
      ? `由已验证域名 <strong>${esc(details.clientDomain)}</strong> 发布。`
      : `Published by verified domain <strong>${esc(details.clientDomain)}</strong>.`
    : isZh
      ? "该应用通过动态注册自称此名称，其身份未经域名验证。"
      : "This app registered itself; its name is not verified.";
  const redirectLine = isZh
    ? `授权令牌将发送至 <strong>${esc(details.redirectHost)}</strong>。`
    : `Access will be sent to <strong>${esc(details.redirectHost)}</strong>.`;
  const loopbackWarning = details.redirectIsLoopback
    ? `<div class="box">${
        isZh
          ? "<strong>注意：</strong>这将把访问权限发送至你本机上的应用。仅在你刚刚亲自发起连接时才继续。"
          : "<strong>Warning:</strong> This sends access to an app on your computer. Continue only if you just started signing in from it."
      }</div>`
    : "";
  return `
  <p>${identityLine} ${redirectLine}</p>
  ${loopbackWarning}
  <p class="meta">${isZh ? "请求连接的应用：" : "Application requesting access:"} <strong>${name}</strong></p>`;
}

function scopeLabel(scope: string, locale: Locale): { title: string; desc: string } {
  const isZh = locale === "zh-CN";
  if (scope === MCP_SCOPE_READ) {
    return {
      title: MCP_SCOPE_READ,
      desc: isZh
        ? "免费只读查询书架、目录、段落、笔记、阅读统计与产物索引（不含原书下载或删除操作）。"
        : "Free read-only access to your shelf, outlines, passages, notes, reading stats, and artifact metadata.",
    };
  }
  if (scope === MCP_SCOPE_SEARCH) {
    return {
      title: MCP_SCOPE_SEARCH,
      desc: isZh
        ? "单书与跨书混合语义检索（每次调用将消耗账号的 retrieval_embedding Credits）。"
        : "Single-book and cross-book hybrid semantic search (consumes retrieval_embedding Credits).",
    };
  }
  return {
    title: MCP_SCOPE_OFFLINE,
    desc: isZh
      ? "允许该应用在后台自动刷新访问令牌，直至你在设置中撤销授权。"
      : "Allow this app to refresh access tokens until you revoke the grant.",
  };
}

function renderErrorPage(env: Env, locale: Locale, message: string, status = 400): Response {
  const isZh = locale === "zh-CN";
  const html = pageShell({
    title: isZh ? "授权失败" : "Authorization Error",
    appName: env.APP_NAME,
    locale,
    body: `<h1>${isZh ? "无法完成授权" : "Cannot complete authorization"}</h1>
<p>${esc(message)}</p>
<div class="actions"><a class="btn primary" href="/shelf">${isZh ? "返回书架" : "Back to shelf"}</a></div>`,
  });
  return new Response(html, { status, headers: htmlSecurityHeaders() });
}

function renderSignInPage(env: Env, details: ConsentDescription, locale: Locale): Response {
  const isZh = locale === "zh-CN";
  const nonce = randomToken(18);
  const googleEnabled = Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
  const emailEnabled = emailLoginEnabled(env);

  const clientBlock = clientSummaryHtml(details, locale);
  const body = `
<h1>${isZh ? `登录以授权 ${esc(details.clientName)}` : `Sign in to authorize ${esc(details.clientName)}`}</h1>
${clientBlock}
<label class="terms">
  <input id="terms-check" type="checkbox">
  <span>${
    isZh
      ? `我已阅读并同意 <a href="/terms?lang=zh-CN" target="_blank" rel="noopener">使用条款</a> 与 <a href="/privacy?lang=zh-CN" target="_blank" rel="noopener">隐私政策</a>。`
      : `I have read and accept the <a href="/terms?lang=en" target="_blank" rel="noopener">Terms of Use</a> and <a href="/privacy?lang=en" target="_blank" rel="noopener">Privacy Policy</a>.`
  }</span>
</label>
${
  googleEnabled
    ? `<button id="google-btn" type="button" class="primary" style="width:100%">${isZh ? "使用 Google 账号继续" : "Continue with Google"}</button>`
    : ""
}
${googleEnabled && emailEnabled ? `<div class="divider">${isZh ? "或使用邮箱验证码" : "or sign in with email code"}</div>` : ""}
${
  emailEnabled
    ? `<form id="email-req-form">
  <div class="field">
    <label for="email-input">${isZh ? "邮箱地址" : "Email address"}</label>
    <input id="email-input" type="email" autocomplete="email" required placeholder="you@example.com">
  </div>
  <button id="send-code-btn" type="submit" style="width:100%">${isZh ? "发送 6 位验证码" : "Send 6-digit code"}</button>
</form>
<form id="email-ver-form" class="hidden">
  <div class="field">
    <label for="code-input">${isZh ? "邮箱验证码" : "Verification code"}</label>
    <input id="code-input" type="text" inputmode="numeric" pattern="\\d{6}" maxlength="6" autocomplete="one-time-code" required placeholder="123456">
  </div>
  <button id="verify-btn" type="submit" class="primary" style="width:100%">${isZh ? "验证并继续" : "Verify & continue"}</button>
</form>`
    : ""
}
<p id="auth-err" class="err" role="alert"></p>`;

  const code = `
const TERMS_VERSION = ${JSON.stringify(TERMS_VERSION)};
const isZh = ${JSON.stringify(isZh)};
const errEl = document.getElementById('auth-err');
const termsEl = document.getElementById('terms-check');
const showErr = (m) => { errEl.textContent = m || ''; };
const requireTerms = () => {
  if (!termsEl.checked) {
    showErr(isZh ? '请先勾选同意使用条款。' : 'Please accept the Terms of Use first.');
    return false;
  }
  showErr('');
  return true;
};
const googleBtn = document.getElementById('google-btn');
if (googleBtn) {
  googleBtn.addEventListener('click', async () => {
    if (!requireTerms()) return;
    googleBtn.disabled = true;
    try {
      const res = await fetch('/api/auth/google/start', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ next: location.pathname + location.search, terms: { accepted: true, version: TERMS_VERSION } }),
      });
      const data = await res.json();
      if (!res.ok || !data.url) throw new Error(data?.error?.message || (isZh ? '无法发起 Google 登录' : 'Could not start Google sign-in'));
      location.assign(data.url);
    } catch (e) {
      showErr(e.message);
      googleBtn.disabled = false;
    }
  });
}
const reqForm = document.getElementById('email-req-form');
const verForm = document.getElementById('email-ver-form');
const emailInput = document.getElementById('email-input');
const codeInput = document.getElementById('code-input');
if (reqForm && verForm) {
  reqForm.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (!requireTerms()) return;
    const btn = document.getElementById('send-code-btn');
    btn.disabled = true;
    try {
      const res = await fetch('/api/auth/email/request', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: emailInput.value.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || (isZh ? '验证码发送失败' : 'Could not send code'));
      reqForm.classList.add('hidden');
      verForm.classList.remove('hidden');
      codeInput.focus();
    } catch (e) {
      showErr(e.message);
      btn.disabled = false;
    }
  });
  verForm.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (!requireTerms()) return;
    const btn = document.getElementById('verify-btn');
    btn.disabled = true;
    try {
      const res = await fetch('/api/auth/email/verify', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: emailInput.value.trim(), code: codeInput.value.trim(), terms: { accepted: true, version: TERMS_VERSION } }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || (isZh ? '验证失败' : 'Verification failed'));
      location.reload();
    } catch (e) {
      showErr(e.message);
      btn.disabled = false;
    }
  });
}`;

  const html = pageShell({
    title: isZh ? "登录授权" : "Sign in to Authorize",
    appName: env.APP_NAME,
    locale,
    body,
    script: { nonce, code },
  });
  return new Response(html, { status: 200, headers: htmlSecurityHeaders(undefined, nonce) });
}

function renderConsentPage(
  env: Env,
  details: ConsentDescription,
  handle: string,
  userEmail: string,
  headers: Headers,
  locale: Locale,
  errorMsg?: string,
): Response {
  const isZh = locale === "zh-CN";
  const requestedSet = new Set(details.scope);
  const scopesToShow: string[] = [MCP_SCOPE_READ, MCP_SCOPE_SEARCH];
  if (requestedSet.has(MCP_SCOPE_OFFLINE)) scopesToShow.push(MCP_SCOPE_OFFLINE);

  const scopeItems = scopesToShow
    .map((scope) => {
      const info = scopeLabel(scope, locale);
      const checked = scope === MCP_SCOPE_READ || requestedSet.has(scope);
      return `<label class="scope-item">
  <input type="checkbox" name="scope" value="${esc(scope)}"${checked ? " checked" : ""}>
  <span><span class="scope-name">${esc(info.title)}</span><span class="scope-desc">${esc(info.desc)}</span></span>
</label>`;
    })
    .join("");

  const body = `
<h1>${isZh ? `允许 ${esc(details.clientName)} 访问你的书架？` : `Allow ${esc(details.clientName)} to access your library?`}</h1>
${clientSummaryHtml(details, locale)}
<p class="meta">${isZh ? "当前登录账号：" : "Signed in as:"} <strong>${esc(userEmail)}</strong></p>
${errorMsg ? `<p class="err" role="alert">${esc(errorMsg)}</p>` : ""}
<form method="post" action="/oauth/authorize">
  <input type="hidden" name="handle" value="${esc(handle)}">
  <div class="scope-list">${scopeItems}</div>
  <div class="actions">
    <button type="submit" name="decision" value="deny">${isZh ? "拒绝" : "Deny"}</button>
    <button type="submit" name="decision" value="approve" class="primary">${isZh ? "允许授权" : "Allow"}</button>
  </div>
</form>`;

  const html = pageShell({
    title: isZh ? `授权 ${details.clientName}` : `Authorize ${details.clientName}`,
    appName: env.APP_NAME,
    locale,
    body,
  });
  return new Response(html, { status: errorMsg ? 400 : 200, headers: htmlSecurityHeaders(headers) });
}

function handleAuthorizeError(env: Env, locale: Locale, error: unknown): Response {
  if (error instanceof AuthorizationError && error.redirectTo) {
    return Response.redirect(error.redirectTo, 302);
  }
  if (error instanceof AuthorizationError) {
    return renderErrorPage(env, locale, error.description, 400);
  }
  if (error instanceof CimdFetchError) {
    console.warn(JSON.stringify({ message: "oauth_cimd_error", reason: error.reason, detail: error.detail }));
    return renderErrorPage(
      env,
      locale,
      locale === "zh-CN" ? "无法验证该应用的客户端元数据文档。" : "This app could not be verified.",
      400,
    );
  }
  throw error;
}

oauthAuthorize.get("/authorize", async (c) => {
  const locale = requestLocale(c.req.raw);
  try {
    const issuer = resolveOAuthIssuer(c.env, c.req.url);
    if (new URL(c.req.url).origin.toLowerCase() !== issuer) {
      return renderErrorPage(
        c.env,
        locale,
        locale === "zh-CN"
          ? `请通过主域名 ${issuer} 发起授权。`
          : `Please authorize through the canonical domain ${issuer}.`,
        400,
      );
    }
    const oauth = getHelpers(c.env);
    const authReq = await oauth.parseAuthRequest(c.req.raw);
    const details = await oauth.describeConsent(authReq);
    const session = await loadSession(c);
    if (!session || !session.termsAccepted) {
      return renderSignInPage(c.env, details, locale);
    }
    const consent = await oauth.beginConsent(authReq);
    return renderConsentPage(c.env, details, consent.handle, session.user.email, consent.headers, locale);
  } catch (error) {
    if (error instanceof HttpError) return renderErrorPage(c.env, locale, error.message, error.status);
    return handleAuthorizeError(c.env, locale, error);
  }
});

oauthAuthorize.post("/authorize", async (c) => {
  const locale = requestLocale(c.req.raw);
  const issuer = resolveOAuthIssuer(c.env, c.req.url);
  if (new URL(c.req.url).origin.toLowerCase() !== issuer) {
    return renderErrorPage(
      c.env,
      locale,
      locale === "zh-CN"
        ? `请通过主域名 ${issuer} 发起授权。`
        : `Please authorize through the canonical domain ${issuer}.`,
      400,
    );
  }
  const origin = c.req.header("origin");
  if (origin && origin !== new URL(c.req.url).origin) {
    return renderErrorPage(
      c.env,
      locale,
      locale === "zh-CN" ? "拒绝跨站授权请求。" : "Cross-origin authorization request rejected.",
      403,
    );
  }
  try {
    const oauth = getHelpers(c.env);
    const session = await loadSession(c);
    if (!session || !session.termsAccepted) {
      return renderErrorPage(
        c.env,
        locale,
        locale === "zh-CN" ? "请先登录并同意最新使用条款后重试。" : "Please sign in and accept the current Terms of Use first.",
        401,
      );
    }
    const form = await c.req.raw.formData();
    const handle = String(form.get("handle") ?? "").trim();
    if (!handle) {
      return renderErrorPage(
        c.env,
        locale,
        locale === "zh-CN" ? "授权请求已失效，请返回应用重试。" : "Authorization request expired. Please try again from your app.",
        400,
      );
    }
    if (String(form.get("decision") ?? "") !== "approve") {
      const denied = await oauth.denyConsent(c.req.raw, handle);
      return new Response(null, { status: 302, headers: denied.headers });
    }

    const allowed = new Set<string>(MCP_SCOPES_SUPPORTED);
    const selectedScopes = [...new Set(form.getAll("scope").map((s) => String(s)).filter((s) => allowed.has(s)))];
    if (!selectedScopes.includes(MCP_SCOPE_READ)) {
      return renderErrorPage(
        c.env,
        locale,
        locale === "zh-CN"
          ? "必须勾选 library:read 基础只读权限才能授权；如不需要请点击拒绝。"
          : "At least library:read permission is required to authorize this app, or choose Deny.",
        400,
      );
    }

    const approved = await oauth.approveConsent(c.req.raw, handle, { scope: selectedScopes });
    const clientInfo = await oauth.lookupClient(approved.request.clientId).catch(() => null);
    let clientDomain: string | null = null;
    if (approved.request.clientId.startsWith("https://")) {
      try {
        clientDomain = new URL(approved.request.clientId).hostname;
      } catch {
        clientDomain = null;
      }
    }
    const { redirectTo } = await oauth.completeAuthorization({
      request: approved.request,
      userId: session.user.id,
      metadata: {
        clientName: clientInfo?.clientName ?? approved.request.clientId,
        clientDomain,
        email: session.user.email,
      },
      scope: approved.request.scope,
      props: {
        userId: session.user.id,
        authKind: "oauth",
      } satisfies McpOAuthProps,
    });
    approved.headers.set("Location", redirectTo);
    return new Response(null, { status: 302, headers: approved.headers });
  } catch (error) {
    if (error instanceof HttpError) return renderErrorPage(c.env, locale, error.message, error.status);
    return handleAuthorizeError(c.env, locale, error);
  }
});

// ---- Authenticated grant management (list & revoke per-app authorizations) ----
oauthGrants.use("*", requireAuth);

const GRANT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

oauthGrants.get("/grants", async (c) => {
  const oauth = getHelpers(c.env);
  const user = c.get("user");
  const cursor = c.req.query("cursor") || undefined;
  if (cursor && cursor.length > 2048) {
    throw new HttpError(400, "invalid_request", "Invalid cursor");
  }
  let page: Awaited<ReturnType<OAuthHelpers["listUserGrants"]>>;
  try {
    page = await oauth.listUserGrants(user.id, { limit: 100, ...(cursor ? { cursor } : {}) });
  } catch (err) {
    if (err instanceof Error && /cursor/i.test(err.message)) {
      throw new HttpError(400, "invalid_request", "Invalid cursor");
    }
    throw err;
  }
  return c.json({
    grants: page.items.map((g) => {
      const meta = (g.metadata && typeof g.metadata === "object" ? g.metadata : {}) as {
        clientName?: unknown;
        clientDomain?: unknown;
      };
      return {
        id: g.id,
        clientId: g.clientId,
        clientName: typeof meta.clientName === "string" ? meta.clientName : g.clientId,
        clientDomain: typeof meta.clientDomain === "string" ? meta.clientDomain : null,
        scope: g.scope,
        redirectUri: g.redirectUri ?? null,
        createdAt: g.createdAt,
        expiresAt: g.expiresAt ?? null,
      };
    }),
    cursor: page.cursor ?? null,
  });
});

oauthGrants.delete("/grants/:id", async (c) => {
  const oauth = getHelpers(c.env);
  const user = c.get("user");
  const grantId = c.req.param("id").trim();
  if (!GRANT_ID_RE.test(grantId)) {
    throw new HttpError(400, "invalid_request", "Invalid grant id");
  }
  await oauth.revokeGrant(grantId, user.id);
  return c.json({ ok: true });
});
