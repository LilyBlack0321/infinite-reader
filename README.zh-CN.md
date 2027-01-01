<p align="center">
  <img src="./web/public/favicon.svg" width="68" height="68" alt="Infinite Reader 图标" />
</p>

<h1 align="center">Infinite Reader</h1>

<p align="center">
  一款安静、拟真的浏览器 <strong>3D EPUB &amp; PDF 阅读器</strong> —— 兼具 3D 仿真书架、物理翻页手感、独立读书笔记、AI 伴读、思维导图、章节幻灯片/播客、3D 桌面画布纸卡与立体阅读地图。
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

- **3D 仿真书架** —— 支持在 **3D 书架**、宽松网格与紧凑列表间切换。基于 WebGL / Three.js 打造的立体木质书柜联动全部 5 套桌面主题（胡桃木、白蜡木、炭墨、英伦墨绿、石灰岩），具备弧形精装书脊、按估算页数缩放书本厚度、从封面提取书脊配色、悬停/选中弹簧抽出动画与可选的书脊豆瓣评分印章（WebGL 不可用时自动优雅回退至平面布局）。
- **3D 仿真书页与排版** —— 弧长纸张卷曲、纸背微透墨迹、暖调台灯光影；提供 **5 种桌面**、**5 种衬纸**、**5 种独立书页颜色**（片元着色器仅染浅色纸底，保留插图、高亮与深色油墨原色，侧面书口厚度同步联动）；支持**字号 / 行距 / 段距**实时调节（重排锁定阅读锚点）、本地/系统字体管理与字重调节、**沉浸模式**（`I` / `Esc`）、**滚轮翻页**（按住 `Ctrl`/`⌘` 仍可缩放）及可选的**按书记忆平移与缩放**。
- **EPUB、PDF 与本地 TXT** —— 精细中英文排版与字体子集加载；PDF 同时支持**原版**与**重排**双视图、加密 PDF 解锁、扫描/乱码 PDF 云端 OCR 与跨模式批注映射；纯本地模式支持浏览器端 **TXT 导入**（自动识别编码与分章预览），桌面本地版还支持可选的[**阅读 3.0（Legado）联动**](./docs/legado-local.md)，经由局域网或 WebDAV 导入 TXT 并同步阅读进度。
- **划线、句读、读书笔记与书签** —— 支持高亮、下划线、传统**句读**标记、标签、可折叠的内联 Markdown 笔记与插画实体书签；另配有独立的 **读书笔记工作台**（快捷键 `N`），支持多篇 Markdown 写作（Milkdown）、一键插入本书划线与画布纸卡素材、导出 `.md`，并在右栏提供会话隔离的 AI 审校伴读，可划选草稿核查纠偏并点击 `[n]` 引用进入 **Peek 原文** 模式。
- **离线词典与 AI 翻译** —— 内置分片离线 **ECDICT** 词典（英汉/英英释义、柯林斯星级、词频标签与发音），搭配上下文 AI 翻译，译文与词条可一键发送到桌面画布。
- **AI 伴读（Infinite Agent）与 3D 桌面画布** —— 围绕选段或全书提问，底层结合**向量 + 词法（RRF）混合检索与 BGE Reranker 重排**以及持久会话，返回结构化 Markdown 表格与可点击跳转的原文引用角标，按需联网检索；可由 Canvas Agent 在书桌旁生成 **Excalidraw 3D 纸卡**，随时打开全屏 **Excalidraw 2D 编辑器**配合书中引用栏自由修改。
- **章节与划线思维导图** —— 目录任意章节与正文划线均可一键生成跨端持久化的 AI 思维导图（已生成节点带绿色勾选徽章）。内置 **5 套视觉主题**（清瓷 / 纸墨 / 森境 / 午夜 / 暖砂），支持节点折叠展开、自适应曲线连线、自由拖拽/触控板平移/双指缩放与键盘操作，纯 React 文本节点安全渲染。
- **章节幻灯片（HTML PPT）与双人 AI 播客** —— 为任意章节后台生成 **1–10 页**结构化 HTML 幻灯片（涵盖概览、要点、对比、时间线、引用、流程、数据等 **10 种版式**与 **5 套主题**，桌面 16:9 / 移动端单栏；最长支持 120 万字符分段汇总且不静默截断，不执行生成脚本，永久缓存复用）。还可进一步生成**双人对话式 AI 播客**（中文「咪仔 & 大一」/ 英文「Kayla & Owen」，Seed TTS v3 合成自然语气与字幕），与幻灯片 1:1 实时同步翻页和要点聚光，支持**导出 MP4/WebM 视频**与生成可撤销的**公开分享链接**（`/s/<token>`）。
- **3D 地球仪与页内坐标钉（Text Atlas）** —— 自动识别正文与书中图片里的古今地点，在带地形起伏与 GeoNames 来源的 3D 地球仪上探索，并直接与书页正文里的青色地点坐标钉联动。
- **阅读统计、书单提取与豆瓣评分** —— 提供日历热力图/柱状图**阅读统计**、带原文摘录佐证的书中**书单提取**，以及基于 OPF/版权页元数据的书籍信息面板与可选**豆瓣评分**自动匹配。
- **移动端与离线 PWA** —— 独立手机/平板单页阅读器、触控卷页手势、安全区适配、防熄屏与离线外壳缓存。
- **DeepSeek Harness 插件** —— 通过 [`dsh-plugin/`](./dsh-plugin) 将 DSH 桌面版/网页版接入云端书库，提供 6 个伴读工具、嵌入式阅读伴侣，并支持联动 DSH 本地模型参与翻译与画布生成。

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
      <img src="./docs/assets/bookshelf-3d.webp" alt="Infinite Reader 胡桃木 3D 仿真书架：28 本弧形精装书脊按估算页数缩放厚度，配黄铜书挡、封面取色书脊与弹簧抽出的《丝绸之路》预览卡片" width="94%" />
      <br /><sub><strong>3D 仿真书架</strong> —— 按页数缩放厚度、封面取色书脊、5 套书柜材质与弹簧抽出预览</sub>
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
    <td colspan="2" align="center">
      <img src="./docs/assets/slides-podcast.webp" alt="历史主题章节 HTML 幻灯片（时间线版式）搭配左侧大纲与底部双人 AI 播客字幕播放条，右上角支持录制视频与生成分享链接" width="94%" />
      <br /><sub><strong>章节幻灯片（HTML PPT）与双人播客</strong> —— 10 种版式、5 套主题、同步翻页字幕、MP4/WebM 视频导出与分享链接</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/assets/mindmap-themes.webp" alt="四套思维导图视觉主题 2x2 拼图展示：清瓷 Porcelain、纸墨 Ink、森境 Grove 与午夜 Midnight" />
      <br /><sub><strong>思维导图主题</strong> —— 清瓷、纸墨、森境、午夜与暖砂（支持章节与划线）</sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/assets/reading-notebook.webp" alt="三栏独立读书笔记工作台：左侧笔记列表与素材库，中间 Milkdown Markdown 编辑区，右侧独立会话的 AI 伴读审校与原文引用" />
      <br /><sub><strong>独立读书笔记工作台</strong> —— 多篇 Markdown 写作、独立 AI 审校纠偏与 Peek 原文跳转</sub>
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
      <br /><sub><strong>书架视图</strong> —— 支持宽松、紧凑及 3D 木质仿真书架三种布局，内置样书与阅读进度</sub>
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

你也可以在本地书架打开自己的 EPUB、PDF 或 TXT 文件；桌面 Chrome / Edge 本地版还支持通过独立扩展[**联动阅读 3.0（Legado）**](./docs/legado-local.md)导入手机 TXT 并同步阅读进度。云同步、AI 伴读、OCR、桌面画布、思维导图、幻灯片/播客与在线阅读地图需要配合下方的 Cloudflare Worker 后端使用。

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
- **书籍格式**：[PDF 支持架构](./docs/pdf-support-architecture.md) · [书目元数据](./docs/book-bibliography.md) · [本地联动阅读 3.0](./docs/legado-local.md)
- **AI、学习工具与地图**：[Pi Agent 集成](./docs/pi-agent-integration.md) · [桌面画布 Agent](./docs/desk-canvas-agent.md) · [章节与划线思维导图](./docs/chapter-mindmaps.md) · [思维导图主题](./docs/mindmap-themes.md) · [章节幻灯片（HTML PPT）](./docs/reader-chapter-slides.md) · [3D 阅读地图（Text Atlas）](./docs/text-atlas.md)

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
