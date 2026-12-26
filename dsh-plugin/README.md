# dsh-plugin-infinite-reader

将 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) 连接到已部署的 **Infinite Reader**（`https://ereader.space`）线上服务。

- **云端业务逻辑原地不动**：书籍存储（R2）、向量检索（Vectorize）、AI 伴读、OCR、播客、地图、Stripe 订阅与 Credits 计费继续运行在 Cloudflare Worker 上。
- **零 token 泄漏**：DSH Host 通过 `ctx.authorization` 与 `ctx.credentials` 保存用户的 Bearer token；浏览器端只请求同源 `/api/infinite-reader/*`，从不接触明文 token。
- **原生对话协同**：向 DSH Agent 注册 6 个伴读工具；同时在左侧栏（全局主面板）和右侧停靠栏（随会话打开，支持「引用到对话」直接插入聊天引用块）提供阅读伴侣视图。

## 安装到 DSH（推荐：预构建安装包）

已预构建好 `.tgz` 安装包，无需额外批准构建脚本：

```bash
dsh plugin --profile web add https://ereader.space/downloads/dsh-plugin-infinite-reader.tgz
```

如需自定义服务端地址（例如自部署 Worker 或本地 `wrangler dev`），在 profile 的 `cordis.patch.yml` 中配置：

```yaml
- id: infinite-reader
  config:
    baseUrl: https://ereader.space
    allowLoopbackHttp: false
    requestTimeoutMs: 30000
```

本地调试 `wrangler dev` 时，可将 `baseUrl` 设为 `http://127.0.0.1:8787` 并显式开启 `allowLoopbackHttp: true`。

## 源码构建与测试

```bash
cd dsh-plugin
npm ci
npm run typecheck
npm run build
npm test
```

也可在本地直接安装构建后的目录：

```bash
dsh plugin --profile web add ./dsh-plugin
```

源码位于开源仓库 [`dsh-plugin/`](https://github.com/dracohu2025-cloud/infinite-reader/tree/main/dsh-plugin)。

## 前置条件（自部署用户）

后端 Worker 需包含以下接口：
- `POST /api/auth/email/verify` 支持可选 `tokenMode: "bearer"`（兼容原 Cookie 模式）
- `loadSession` 支持 `Authorization: Bearer <token>`（仍严格校验 `sessions` 与 `terms_acceptances`）
- `/api/agent-tools/*`（严格按用户隔离；语义检索继续走 `requireCredits(..., "retrieval_embedding")` 与 `ai_usage` 结算）

## 提供的 DSH 工具

| 工具名 | 说明 |
| --- | --- |
| `infinite_reader_list_books` | 列出当前账号的云端书架与阅读进度 |
| `infinite_reader_get_outline` | 分页读取指定书籍的章节目录 |
| `infinite_reader_read_passage` | 按章节/偏移分页读取原文段落 |
| `infinite_reader_search_book` | 单书语义检索（消耗 Cloudflare 侧 Credits） |
| `infinite_reader_search_shelf` | 全书架跨书语义检索（消耗 Cloudflare 侧 Credits） |
| `infinite_reader_get_notes` | 读取单书或全书架的划线与内联笔记 |

## 代理路由

所有路由均受 DSH `auth: 'required'` 保护：

- `GET /api/infinite-reader/_status`：连接状态、账号与 Credits 摘要（不含 token）
- `POST /api/infinite-reader/_auth/email/request` / `verify` / `logout`：邮箱验证码连接与断开
- `GET /api/infinite-reader/assets/{atlas,pdfjs,fonts,samples}/*`：只读静态资源转发
- `* /api/infinite-reader/api/*`：流式反向代理至 `${baseUrl}/api/*`（自动注入 Bearer token，支持 Range 与 SSE，剥离 Cookie/Origin）

## 已知限制

- 兼容 DSH `0.3.0-rc.5` 及 `0.4.0-alpha.x`（`>=0.3.0-rc.5 <0.4.0 || >=0.4.0-alpha.1 <0.5.0`；开发者预览期 API 仍可能随版本变化）。
- 完整 3D 翻页书桌、OCR/播客录制与 Stripe 结算仍通过「打开 3D 阅读器」跳转至 `ereader.space` 完成（后续阶段可逐步迁入内嵌视图）。
- DeepSeek 官方账号登录（`ctx.deepseekAccount`）仅服务于 DeepSeek 自有域名，本插件使用 DSH 通用授权框架 `ctx.authorization` 连接 `ereader.space` 账号。
