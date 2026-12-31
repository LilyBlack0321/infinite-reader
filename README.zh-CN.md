<p align="center">
  <img src="./web/public/favicon.svg" width="68" height="68" alt="Infinite Reader 图标" />
</p>

<h1 align="center">Infinite Reader</h1>

<p align="center">
  一款安静、拟真的浏览器 <strong>3D EPUB &amp; PDF 阅读器</strong> —— 兼具物理翻页手感、内联 Markdown 笔记、AI 伴读、3D 桌面画布纸卡与立体阅读地图。
</p>

<p align="center">
  <a href="./README.md">English</a> · <strong>简体中文</strong>
</p>

<p align="center">
  <a href="https://ereader.space/shelf"><img src="https://img.shields.io/badge/在线体验-ereader.space-c89c54?style=flat-square&logoColor=white" alt="在线体验" /></a>
  <a href="https://github.com/dracohu2025-cloud/infinite-reader/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/dracohu2025-cloud/infinite-reader/ci.yml?branch=main&style=flat-square&label=CI" alt="CI 状态" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/开源协议-Apache--2.0-516d59?style=flat-square" alt="Apache-2.0 许可" /></a>
  <img src="https://img.shields.io/badge/Node.js-22.12%2B-3c3730?style=flat-square" alt="Node.js 22.12+" />
  <a href="https://github.com/dracohu2025-cloud/infinite-reader/discussions"><img src="https://img.shields.io/badge/社区-Discussions-4d5d6e?style=flat-square" alt="GitHub Discussions" /></a>
</p>

<p align="center">
  <a href="https://ereader.space/shelf">在线体验</a> ·
  <a href="#本地运行">本地运行</a> ·
  <a href="#自部署">自部署</a> ·
  <a href="#dsh-插件">DSH 插件</a> ·
  <a href="./CONTRIBUTING.md">参与贡献</a>
</p>

<p align="center">
  <img src="./docs/assets/hero-zh.webp" alt="Infinite Reader 胡桃木书桌 3D 阅读工作台：展开的《丝路书简》配备实体插画书签、内联 Markdown 笔记与标签、高亮批注与 7 个青色地点坐标钉，左侧同步 3D 地形阅读地球仪，右侧放置 Excalidraw 手绘时间线纸卡" width="96%" />
</p>

---

## 核心特性

数字阅读往往缺少翻阅纸书的沉静感。Infinite Reader 将 WebGL / Three.js 仿真纸张物理与现代知识工具结合起来——只想安静读书时一切退居幕后，需要深挖与整理时工具触手可及。

- **3D 仿真书页与排版** —— 弧长纸张卷曲、纸背微透墨迹、暖调台灯光影；提供 **5 种桌面**、**5 种衬纸**、**5 种独立书页颜色**（片元着色器仅染浅色纸底，保留插图、高亮与深色油墨原色，侧面书口厚度同步联动）；支持**字号 / 行距 / 段距**实时调节（重排锁定阅读锚点）、**沉浸模式**（`I` / `Esc`）、**滚轮翻页**（按住 `Ctrl`/`⌘` 仍可缩放）及可选的**按书记忆平移与缩放**。
- **EPUB 与 PDF 双格式** —— 精细中英文排版与字体子集加载；PDF 同时支持**原版**与**重排**双视图、加密 PDF 解锁、扫描/乱码 PDF 云端 OCR 与跨模式批注映射。
- **划线、句读、Markdown 笔记与书签** —— 支持高亮、下划线、传统**句读**标记、标签、可折叠的内联 Markdown 笔记与可随时夹入书页的插画实体书签。
- **AI 伴读（Infinite Agent）与 3D 桌面画布** —— 围绕选段或全书提问，返回结构化 Markdown 表格与可点击跳转的原文引用角标，按需联网检索；支持**章节思维导图**，并由 Canvas Agent 在书桌旁生成 **Excalidraw 3D 纸卡**，随时打开全屏 **Excalidraw 2D 编辑器**配合书中引用栏自由修改。
- **3D 地球仪与页内坐标钉（Text Atlas）** —— 自动识别正文与书中图片里的古今地点，在带地形起伏与 GeoNames 来源的 3D 地球仪上探索，并直接与书页正文里的青色地点坐标钉联动。
- **移动端与离线 PWA** —— 独立手机/平板单页阅读器、触控卷页手势、安全区适配、防熄屏与离线外壳缓存。
- **DeepSeek Harness 插件** —— 通过 [`dsh-plugin/`](./dsh-plugin) 将 DSH 桌面版/网页版接入云端书库，提供 6 个伴读工具与嵌入式阅读伴侣视图。

---

## 实机预览

<table>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/assets/atlas-globe.webp" alt="交互式 3D 阅读地球仪，展示青藏高原地形起伏、7 个丝路地点标注及 GeoNames 来源" />
      <br /><sub><strong>3D 阅读地球仪（Text Atlas）</strong> —— 立体地形起伏、GeoNames 来源与书中地点提取</sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/assets/atlas-pins.webp" alt="迷你 3D 地球仪停靠在丝路章节旁，正文里的 Chang'an、Dunhuang、Samarkand、Baghdad 带有青色坐标钉" />
      <br /><sub><strong>页内地点坐标钉</strong> —— 迷你地球仪与书页内可点击的青色地点标注实时联动</sub>
    </td>
  </tr>
  <tr>
    <td colspan="2" align="center">
      <img src="./docs/assets/infinite-agent-zh.webp" alt="中文样书旁的 Infinite Agent 浮窗，展示 Markdown 对比表格与可点击原文引用标签" width="94%" />
      <br /><sub><strong>Infinite Agent</strong> —— 围绕当前阅读语境的 AI 伴读，支持 Markdown 表格、引用角标与一键跳回原文</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/assets/desk-canvas-zh.webp" alt="胡桃木书桌上展开中文样书，右侧放置由 Canvas Agent 生成的 Excalidraw 手绘时间线 3D 纸卡" />
      <br /><sub><strong>3D 桌面画布（Excalidraw）</strong> —— 悬浮于书桌旁的 AI 手绘知识卡片与快捷操作栏</sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/assets/canvas-editor-zh.webp" alt="全屏 Excalidraw 2D 编辑器，左侧可自由编辑手绘时间线，右侧同步展示书中来源引用" />
      <br /><sub><strong>Excalidraw 2D 编辑器</strong> —— 随时展开全屏自由二次编辑，右侧同步书中来源引用</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/assets/appearance-zh.webp" alt="中文阅读外观面板，包含排版滑块、滚轮模式、桌面、衬纸与书页颜色" />
      <br /><sub><strong>阅读外观与排版</strong> —— 字号/行距/段距、滚轮模式、视角记忆、桌面、衬纸与书页颜色</sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/assets/page-colors.webp" alt="四种独立书页配色预设：奶油、雾蓝、薄荷、浅粉" />
      <br /><sub><strong>独立书页颜色</strong> —— 奶油、雾蓝、薄荷、浅粉，侧面书口切口同步染色</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/assets/immersive-en.webp" alt="桌面端纯净沉浸阅读模式" />
      <br /><sub><strong>沉浸模式</strong> —— 按 <code>I</code> 隐藏全部控件，按 <code>Esc</code> 或轻点底部中央退出</sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/assets/bookmark.webp" alt="中文双页阅读视图中的实体插画书签" />
      <br /><sub><strong>实体书签与中文排版</strong> —— 霞鹜文楷子集渲染与暖调光影</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/assets/mobile-reading.webp" alt="移动端薄荷绿单页阅读与 4 列底栏及设置抽屉" />
      <br /><sub><strong>移动端单页阅读</strong> —— 触控卷页、防熄屏、排版滑块与 4 列底栏</sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/assets/shelf-en.webp" alt="Infinite Reader 书架界面与内置样书" />
      <br /><sub><strong>书架视图</strong> —— 内置中英文样书、搜索、阅读进度环与多种布局</sub>
    </td>
  </tr>
</table>

---

## 本地运行

纯本地模式无需任何后端或 API Key，书籍与批注保存在当前浏览器的 IndexedDB 中。

**环境要求：** Node.js `22.12+`

```bash
git clone https://github.com/dracohu2025-cloud/infinite-reader.git
cd infinite-reader

npm --prefix web ci
VITE_BACKEND=local npm --prefix web run dev
```

打开浏览器访问：
- 中文样书：<http://localhost:5173/?sample=zh&lang=zh-CN>
- 英文样书：<http://localhost:5173/?sample=alice&lang=en>

云同步、AI 伴读、OCR、桌面画布与在线阅读地图需要配合下方的 Cloudflare Worker 后端使用。

## 自部署

完整版本运行在单个 Cloudflare Worker 上，同时托管前端静态资源与 `/api/*` 接口，依赖 D1、R2、Queues、Workers AI、Vectorize 与 Durable Objects（可选 Google OAuth、邮箱验证码登录、DeepSeek 与 Stripe 计费）。

- 后端配置、环境变量与部署文档：[`worker/README.md`](./worker/README.md)
- REST 与 SSE 接口说明：[`worker/API.md`](./worker/API.md)
- 前端开发说明：[`web/README.md`](./web/README.md)

## DSH 插件

可在 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) 桌面版或网页版中安装插件，调用 6 个伴读 Agent 工具并嵌入 3D 阅读伴侣。安装与配置见 [`dsh-plugin/README.md`](./dsh-plugin/README.md)。

---

## 项目结构

| 目录 | 职责 |
| --- | --- |
| [`web/`](./web) | React 19 界面、Vite 构建、Three.js 仿真书页引擎、排版、EPUB/PDF 加载与离线 PWA |
| [`worker/`](./worker) | 基于 Hono 与 Cloudflare Workers 的登录、云存储、向量检索、AI 伴读、OCR 与计费 |
| [`shared/`](./shared) | 前后端共用的类型定义、排版/引用工具、校验规则与 `[中文, English]` 词库 |
| [`dsh-plugin/`](./dsh-plugin) | DeepSeek Harness 插件，代理阅读器视图并注册 6 个伴读工具 |
| [`docs/`](./docs) | 架构设计、渲染专题文档与 README 展示图资源 |

### 精选技术文档

- **阅读与交互**：[移动端阅读](./docs/phone-reading.md) · [跨页选词](./docs/cross-page-selection.md) · [句读标记](./docs/judou.md) · [内联 Markdown 笔记](./docs/inline-note-markdown.md) · [国际化](./docs/i18n.md)
- **书籍格式**：[PDF 支持架构](./docs/pdf-support-architecture.md) · [书目元数据](./docs/book-bibliography.md)
- **AI 与地图**：[Pi Agent 集成](./docs/pi-agent-integration.md) · [桌面画布 Agent](./docs/desk-canvas-agent.md) · [章节思维导图](./docs/chapter-mindmaps.md) · [3D 阅读地图（Text Atlas）](./docs/text-atlas.md)

---

## 验证与贡献

每次推送与 PR 都会运行 [CI 检查](./.github/workflows/ci.yml)，覆盖仓库契约、Lint、单元测试、生产构建、Worker 测试、DSH 插件检查与 Chrome 端到端测试。

```bash
# 仓库契约、字体许可页与 i18n 词库检查
node web/scripts/check-pr-contract.mjs

# 前端 Lint、单元测试与构建
npm --prefix web run lint
(cd web && find src -name '*.test.ts' -print0 | sort -z | xargs -0 node --experimental-transform-types --test)
npm --prefix web run build

# Worker 类型检查与全量测试
npm --prefix worker run typecheck
npm --prefix worker test
```

欢迎参与贡献！提交 PR 或报告问题前请参阅 [`CONTRIBUTING.md`](./CONTRIBUTING.md)、[`CODE_OF_CONDUCT.md`](./CODE_OF_CONDUCT.md) 与 [`SECURITY.md`](./SECURITY.md)。

> 开源仓库快照随 [`ereader.space`](https://ereader.space) 正式版本同步更新。

## 许可

项目的原创源码与文档采用 [Apache-2.0](./LICENSE) 协议。第三方组件、字体与地图数据遵循各自许可，相关署名见 [`NOTICE`](./NOTICE)。

---

## Star History

<a href="https://www.star-history.com/#dracohu2025-cloud/infinite-reader&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=dracohu2025-cloud/infinite-reader&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=dracohu2025-cloud/infinite-reader&type=Date" />
    <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=dracohu2025-cloud/infinite-reader&type=Date" />
  </picture>
</a>
