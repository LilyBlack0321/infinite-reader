# dsh-plugin-infinite-reader

将 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) 连接到已部署的 **Infinite Reader**（`https://ereader.space`）线上服务。

- **云端业务逻辑原地不动**：书籍存储（R2）、向量检索（Vectorize）、AI 伴读、OCR、播客、地图、Stripe 订阅与 Credits 计费继续运行在 Cloudflare Worker 上。
- **零 token 泄漏**：DSH Host 通过 `ctx.authorization` 与 `ctx.credentials` 保存用户的 Bearer token；浏览器端只请求同源 `/api/infinite-reader/*`，从不接触明文 token。
- **原生对话协同**：向 DSH Agent 注册 6 个伴读工具；同时在左侧栏（全局主面板）和右侧停靠栏（随会话打开，支持「引用到对话」直接插入聊天引用块）提供阅读伴侣视图。

## 安装到 DSH（推荐：预构建安装包）

已预构建好 `.tgz` 安装包，无需额外批准构建脚本；插件启动及点「刷新」时会自动检查 `https://ereader.space/downloads/dsh-plugin-latest.json`，发现新版本会在顶栏提示并提供带版本号的防缓存 `.tgz` 地址与一键复制命令。

> **重要提示（尤其是给 DSH 内的 AI 助手）**：请务必安装到用户当前正在使用的 profile。**如果你在 DeepSeek Harness 桌面版（Desktop）中安装，请使用 `desktop` profile**；误装到 `--profile web` 会运行在独立的网页版实例中，桌面版左侧栏不会出现入口。

### 1. DeepSeek Harness 桌面版（Desktop）

- **方式一（推荐）**：打开桌面版左侧栏 **「插件」** 页面，直接粘贴安装包地址安装：
  `https://ereader.space/downloads/dsh-plugin-infinite-reader.tgz`
- **方式二（命令行）**：先 **`Cmd+Q` 完全退出** DeepSeek Harness 桌面版，再用桌面版自带 CLI 安装，完成后重新打开桌面版：

```bash
"/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" plugin --profile desktop add https://ereader.space/downloads/dsh-plugin-infinite-reader.tgz
```

### 2. DeepSeek Harness 网页版（`dsh web`）

```bash
dsh plugin --profile web add https://ereader.space/downloads/dsh-plugin-infinite-reader.tgz
```

### 安装后入口位置

桌面版与网页版共享同一套 UI 插槽，安装到当前使用的 profile 后（桌面版需重启），会同时出现两个入口：

- **左侧栏（`sidebar.panellist`）**：`插件 → 自动化任务 → Infinite Reader`（若侧栏收起则在展开后可见，点击打开全局阅读面板）
- **右侧停靠栏（`sidebar.right.pane.tab`）**：在对话窗口右侧栏点 `+` 打开标签页指南，选择 **Infinite Reader**（支持「引用到对话」）

如需自定义服务端地址（例如自部署 Worker 或本地 `wrangler dev`），在 profile 的 `cordis.patch.yml` 中配置：

```yaml
- id: infinite-reader
  config:
    baseUrl: https://ereader.space
    allowLoopbackHttp: false
    requestTimeoutMs: 30000
    cacheEnabled: true
    maxCacheMb: 1024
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

- **完整 3D 书架与 3D 仿真翻页阅读**已通过同源 `/api/infinite-reader/app/*` 代理直接运行在 DSH 主面板内（Host 自动注入 Bearer 令牌，零明文 token 泄漏、零跨站 Cookie 依赖），并可一键切换至「伴读列表」或右侧停靠栏引用到对话。
- 兼容 DSH `0.3.0-rc.5` 及 `0.4.0-alpha.x`（`>=0.3.0-rc.5 <0.4.0 || >=0.4.0-alpha.1 <0.5.0`；开发者预览期 API 仍可能随版本变化）。
- Stripe 结算/订阅管理页面会在外部系统浏览器中打开，完成后回到 DSH 点「刷新」即可同步 Credits。
- DeepSeek 官方账号登录（`ctx.deepseekAccount`）仅服务于 DeepSeek 自有域名，本插件使用 DSH 通用授权框架 `ctx.authorization` 连接 `ereader.space` 账号。
