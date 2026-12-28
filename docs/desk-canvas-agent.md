# 书桌画布与 Agent 指令绘制（Phase 0 设计文档）

> 状态：Phase 0 设计与可行性 Spike 已完成，待进入 Phase 1 实现。
> 对应目标：在保留拟真 3D 双页阅读体验的前提下，将无限书桌扩展为基于 **Excalidraw** 的空间化视觉画布，让用户通过高亮工具栏的 **「Agent 指令」** 调用可检索全书的 Agent，在书页外侧书桌上生成 **3D 透视仿真纸卡**，并支持随时切入正视 2D Excalidraw 自由编辑。

---

## 1. 已对齐的核心产品决策

1. **画布引擎**：第一期即引入 `@excalidraw/excalidraw`（作为 `scene_json` 唯一真相源与 2D 编辑器）。
2. **视觉质感**：仿真优先——桌面浏览态为 **带 3D 透视倾角、纸张纹理、柔和投影的桌面纸卡**（Three.js Mesh），而非无透视浮层。
3. **入口与交互**：在 `SelectionPopover` / `MarkPopover` 的「询问 AI」旁边新增 **「Agent 指令」** 按钮；点击弹出指令窗口，提交后由 Agent 执行并在书页外侧书桌上绘制。
4. **翻页行为**：默认随所属高亮所在页显隐；支持 **Pin（钉住）** 跨页常驻桌面（高亮离屏时自动隐藏引线并显示来源页码徽章）。
5. **AI 上下文范围**：第一期即支持 Agent **检索全书补全内容**（复用现有 `ReaderAgent` + `search_book` / `read_book_passage` / `get_book_outline` / `get_reading_notes`）。

---

## 2. Phase 0 可行性 Spike 验证结论

在隔离目录验证了与 `web/package.json` 完全一致的依赖组合：
- `react@19.2.8` / `react-dom@19.2.8`
- `three@0.186.1`
- `vite@8.3.0`（Rolldown）+ `@vitejs/plugin-react@6.1.1` + 与 `web/vite.config.ts` 一致的 `experimental.renderBuiltUrl`
- `typescript@6.0.2`
- `@excalidraw/excalidraw@0.18.1`（peerDeps 明确支持 `react@^19.0.0`，内置 `@excalidraw/mermaid-to-excalidraw@2.2.2`）

### 验证结果

| 验证项 | 结果 | 关键发现 |
| --- | --- | --- |
| React 19 + peerDeps | 通过 | `@excalidraw/excalidraw@0.18.1` 声明支持 `^17.0.2 \|\| ^18.2.0 \|\| ^19.0.0`（子依赖会产生 `npm warn ERESOLVE` 覆盖警告，但无运行冲突）。 |
| Vite 8 / Rolldown 构建 | 通过 | 首次构建 `591ms` 退出码 `0`。动态 `import()` 成功将 Excalidraw 及其传递依赖（mermaid / cytoscape / katex）从主 bundle 拆离；实际集成时需留意与仓库已有 `mermaid@^12.2.0`、`katex@^0.16.47` 的去重。 |
| TypeScript 6.0.2 类型检查 | 通过（需 2 处小补丁） | 需添加 `declare module '@excalidraw/excalidraw/index.css'` 声明，并给 `exportToCanvas` 的 `getDimensions(cw: number, ch: number)` 显式标注参数类型。 |
| `exportToCanvas` → Three.js `CanvasTexture` | 通过 | 以第 207 页「日本早期领土扩张时间表」7 行中文表格验证，成功产出 `1438×910` 纹理贴到 3D 透视书桌纸卡 Mesh，`PAGE_ERRORS: []`。 |
| 2D `<Excalidraw />` 懒加载挂载与关闭 | 通过 | React 19 下挂载、中文界面渲染、卸载关闭均正常，`EDITOR_MOUNT_AND_CLOSE_OK: true`。 |
| 离线 / 零外网依赖 | **必须配置 `EXCALIDRAW_ASSET_PATH`** | 未配置时 Excalidraw 会静默请求 `https://esm.sh/@excalidraw/excalidraw@0.18.1/dist/prod/fonts/...`。将内置字体复制到 `/excalidraw-assets/fonts` 并设置 `window.EXCALIDRAW_ASSET_PATH = '/excalidraw-assets/'` 后，`EXTERNAL_REQUESTS: []`、`FAILED_REQUESTS: []`。 |
| 字体体积与分发 | 可控 | 内置 `Xiaolai`（霞鹜文楷衍生手写中文字体）已拆为 **209 个 `.woff2` 子集**（总计约 12 MB，每片 50–70 KB），浏览器仅按需下载当前文字命中的子集。当前 `web/dist` 为 1,624 个文件 / 80 MB，仅复制 `Excalifont` + `Xiaolai`（及按需 `Assistant`）即可，参考 `web/scripts/sync-pdfjs-assets.mjs` 新增 `sync:excalidraw`。 |
| Service Worker 离线缓存 | 需同步调整 | 在 `web/scripts/generate-sw.mjs` 的 `isStaticAsset()` 中补充 `pathname.startsWith('/excalidraw-assets/')`，实现按需离线缓存而不膨胀 `PRECACHE_URLS`。 |
| 已知非阻塞告警 | 已记录 | Excalidraw 内部注册 `unload` 监听会输出 `Permissions policy violation: unload is not allowed in this document.`，不影响功能且无 `pageerror`。 |

### Spike 暴露的 3 个视觉/交互优化点（直接纳入 Phase 1）

1. **纸卡亮度与质感**：直接使用 `roughness: 0.88` 的 `MeshStandardMaterial` 容易被桌面聚光角压暗，Phase 1 需对齐 `web/src/engine/paperMaterial.ts` 的受光响应与纸张颗粒底纹，保持奶油纸卡感；纹理启用 `LinearMipmapLinearFilter`、`renderer.capabilities.getMaxAnisotropy()`，并在镜头停止时按 `zoom × devicePixelRatio` 动态重烘（上限 2048–4096px）。
2. **编辑器打开居中**：Excalidraw 打开时默认停在左上角会被工具栏遮挡，必须在挂载时调用 `scrollToContent(elements, { fitToViewport: true, viewportZoomFactor: 0.85 })` 并预留顶部安全区。
3. **自动镜头 Framing**：桌面右侧放一张宽约 `7.6` 世界单位的纸卡后容易贴近 1440px 视口右缘，生成/落位时需平滑平移并适度拉远镜头，将「书页 + 纸卡」一并框进视野（用户手动拖过后不再抢镜头）。

---

## 3. 总体架构：Single Source of Truth + 双态渲染

```text
用户选中/点击高亮 → 工具栏「Agent 指令」 → 悬浮指令窗口
        │
        ▼
  POST /api/canvas/run (SSE, 复用 ReaderAgent DO)
        │  1. 若选区未划线，前端先自动创建高亮获得稳定 annotationId
        │  2. 桌面右侧立即落位一张「占位纸卡」显示实时进度
        │  3. Agent 调 search_book / read_book_passage / get_book_outline / get_reading_notes
        │  4. Agent 调语义绘图工具 (canvas_draw_table / timeline / diagram / elements)
        │  5. 确定性编译器生成原生可编辑 Excalidraw elements[] + citations[]
        ▼
  D1 canvas_items 持久化 (+ R2 大场景兜底 / 前端 IndexedDB 离线缓存)
        │
   ┌────┴────────────────────────────────────────┐
   ▼                                             ▼
【浏览态：Three.js 3D 纸卡】                 【编辑态：2D 正视 Excalidraw】
- exportToCanvas 高 DPI 离屏烘焙             - 双击或点「编辑」懒加载浮层
- Mesh 贴图 + 纸纹 + 投影 + 轻度旋角         - 加载同一份 scene_json
- 物理透视、Raycaster 拖拽、滚轮无缝缩放     - scrollToContent 自动居中
- NoteLinkLayer 连接高亮 ↔ 纸卡边缘         - 自由改字/画箭头/涂鸦/改色
- 悬浮精简操作栏（编辑/指令/Pin/来源/删除）  - 点「完成」保存并重新烘焙 3D 纸卡
```

**为什么不用 CSS `matrix3d` 包裹可交互 `<Excalidraw />`？**
Excalidraw 的画笔坐标、命中测试、框选与内部缩放均假设正交 2D 平面，放进透视 `matrix3d` 会导致鼠标偏移、手柄错位且与书桌缩放手势冲突。双态架构同时拿到 **100% 物理真实的 3D 桌面光影** 和 **100% 无损的 Excalidraw 编辑体验**。

---

## 4. 语义绘图工具与确定性编译器

**原则：不让 LLM 裸算几百个 Excalidraw 像素坐标。** Agent 只负责检索事实、组织结构化内容与标注出处；代码负责 CJK 精确测宽换行、边框对齐、主题配色、以及生成合法的原生 `ExcalidrawElement[]`（每个格子/文字/箭头在编辑器里都可独立拖改）。

在 `worker/src/agent/tools.ts` 中新增画布专用工具集（仅在 `canvas` 模式下安装，不影响普通 `AskPanel`）：

| 工具名 | 输入结构 | 编译产物 |
| --- | --- | --- |
| `canvas_draw_table` | `title`, `columns[]`, `rows[][]`, `rowCitations?[][]`, `style?` | 带暖纸底卡片、表头底色、斑马纹、精确中文换行与页脚出处的原生 Excalidraw 表格 |
| `canvas_draw_timeline` | `title`, `events[{ time, title, detail, citationIds? }]`, `orientation?` | 时间轴主干、节点圆点、交替/纵向事件卡与连线 |
| `canvas_draw_diagram` | `title`, `kind: 'flowchart' \| 'concept' \| 'comparison'`, `mermaid` 或 `nodes/edges` | 流程图/关系图（客户端或确定性布局器编译，必要时借助 `@excalidraw/mermaid-to-excalidraw`） |
| `canvas_update_card` | 基于已有 `scene_json`（或最近一次语义 spec）执行增删行列/改标题/追加事件 | 支持在同一 `canvas:<itemId>` 线程内对同一张纸卡多轮修改 |
| `canvas_draw_elements` | 受限白名单原生图元（箭头/高亮框/文字标注） | 作为逃生舱补充自由圈注 |

**默认视觉主题**（可在编辑态自由更改）：
- 奶油纸卡片底色 `#fbf6ec`、暖棕细线 `#7a6855`、深墨文字 `#2d241b`、表头 `#efe4cf`；
- 与当前书桌材质（`wood / linen / matte / felt / stone`）和默认手写/印刷风格协调；
- 所有字体通过 `EXCALIDRAW_ASSET_PATH` 指向本地静态资产（兼容 `globalThis.__IR_APP_CONFIG__?.assetBase`）。
- 保留每条记录的 `citations` 数组（支持 `[n]` 跳转回书中对应章节/段落核验）。

---

## 5. 数据模型与存储（独立 `canvas_items` 表）

新增 D1 迁移 `worker/migrations/0016_canvas_items.sql`，**不污染现有 `notes` 表与 `noteLayoutSignature`**（避免触发无意义的书页重排）：

```sql
CREATE TABLE canvas_items (
  id              TEXT PRIMARY KEY,
  book_id         TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  annotation_id   TEXT,                 -- 语义锚点（删除高亮后保留历史纸卡或可选级联，待实现时明确）
  anchor_json     TEXT NOT NULL,        -- { chapter, start, end, mode?, pdfPage?, quote }
  title           TEXT NOT NULL DEFAULT '',
  card_kind       TEXT NOT NULL,        -- table | timeline | diagram | freeform
  spec_json       TEXT,                 -- 最近一次语义 spec（便于多轮 Agent 修改 & 表格/时间轴互转）
  scene_json      TEXT,                 -- Excalidraw scene (elements + appState subset)；超限可落 R2
  scene_r2_key    TEXT,                 -- 可选：大场景兜底存储
  citations_json  TEXT NOT NULL DEFAULT '[]',
  agent_thread_id TEXT,                 -- 独立命名空间 canvas:{itemId}，不污染 AskPanel 对话
  side            TEXT NOT NULL DEFAULT 'right', -- left | right | free
  offset_x        REAL NOT NULL DEFAULT 0,       -- 相对书本外缘的世界坐标偏移
  offset_y        REAL NOT NULL DEFAULT 0,       -- 相对书本垂直中心的世界坐标偏移
  width           REAL NOT NULL DEFAULT 7.6,     -- 世界坐标宽度（高度由 scene aspect 推导）
  rotation        REAL NOT NULL DEFAULT -0.02,   -- 轻微自然摆角（弧度）
  z               INTEGER NOT NULL DEFAULT 0,
  pinned          INTEGER NOT NULL DEFAULT 0,    -- 0=随高亮页显隐，1=跨页常驻
  collapsed       INTEGER NOT NULL DEFAULT 0,
  status          TEXT NOT NULL DEFAULT 'ready', -- running | ready | failed
  error           TEXT,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);
CREATE INDEX idx_canvas_items_book ON canvas_items(book_id, user_id);
```

### API 路由（挂载在 `/api/books` 下）
- `GET    /api/books/:bookId/canvas` — 读取本书所有 `canvas_items`（支持 `?since=` 增量拉取）
- `POST   /api/books/:bookId/canvas` — 创建占位项 / 写入初始项
- `PATCH  /api/books/:bookId/canvas/:id` — 更新位置（`side/offset_x/offset_y/width/rotation/z/pinned/collapsed`）或保存 Excalidraw 编辑后的 `scene_json`
- `DELETE /api/books/:bookId/canvas/:id` — 删除纸卡（同步清理 R2 `scene_r2_key` 与对应 agent thread）
- `POST   /api/books/:bookId/canvas/:id/run` — 启动/继续 Agent 指令任务（SSE 推送检索步骤、绘图结果、错误与 `citations`）
- `POST   /api/books/:bookId/canvas/:id/cancel` — 取消运行中任务

**计费与权限**：
- 与 `worker/wrangler.jsonc` 当前 `BILLING_MODE: "enforce"` 对齐，复用 `requireCredits` / `ai_usage` 计量；
- 新增或归入账单特征（建议在 `shared/billing.ts` 新增 `canvas_agent`，或在首期复用 `ask` 并单独打标签，上线前确认）；
- 沿用 `LIMITS`（`worker/src/agent/protocol.ts`）：建议给 `canvas_agent` 适当配置为 `modelCalls: 8, tools: 10, durationMs: 180_000`，确保够用完成「检索全书 + 多段阅读 + 绘图 + 总结」；
- 未登录 / 未上传本地书时与 `AskPanel` 保持一致，提示先登录并打开云端书籍。

---

## 6. 交互细节与边界场景

- **工具栏排版**：`SelectionPopover` / `MarkPopover` 中在 `询问 AI` 右侧紧邻增加 `Agent 指令` 按钮，需在 1280px 及更窄桌面宽度下验证不换行、不溢出视口。
- **未划线直接触发**：从 `SelectionPopover` 点「Agent 指令」时自动先调用划线并 flush 同步，确保拥有稳定 `annotationId` 与 `anchor_json`。
- **同页多卡避让**：生成新纸卡时计算同侧已有纸卡包围盒，自动垂直错开；用户手动拖拽后保留自定义偏移。
- **翻页与重排**：
  - 翻页动画期间暂时隐藏非 pinned 纸卡，书页落定后淡入；
  - EPUB 改字号 / 拉窄窗口重排时，只重新投影高亮框与引线起点，纸卡留在原桌面位置不跳动；
  - `pinned = 1` 且高亮不在当前页时，**隐藏引线**，并在纸卡角标显示 `p.XXX`，点击可跳回原页；
  - 合上书时先统一收起，后续在划线/笔记目录提供纸卡总览与跳转入口。
- **桌面手势兼容**：
  - 复用 `noteHandleLayer.ts` / `isZoomUiTarget` 规则，保证鼠标悬停纸卡操作栏时滚轮/捏合仍驱动书桌缩放平移；
  - 拖拽纸卡通过 Three.js `raycaster` 捕获，避免与正文 DOM 选区冲突。
- **移动端 / 窄屏降级**：无左右书桌时，复用同一份 `scene_json` 渲染为高亮旁小徽章 → 点击打开底部预览抽屉 / 全屏 Excalidraw 编辑。
- **删除/编辑同步**：编辑态写回 `scene_json` 后立即重烘纹理并 debounce `PATCH`；如果纸卡被手动改动过，下次发起 Agent 指令时需提示或保留用户改动基准。

---

## 7. Phase 1 实现拆解建议

1. **静态资产与构建接入**：新增 `web/scripts/sync-excalidraw-assets.mjs`（仅复制 `Excalifont` + `Xiaolai`），设置 `EXCALIDRAW_ASSET_PATH`，更新 `generate-sw.mjs` 与 CSS `.d.ts` 声明，完成 `npm run build` 验证。
2. **数据层与后端 API**：`0016_canvas_items.sql` + `worker/src/routes/canvas.ts` + `shared/canvas.ts`（类型与确定性 Excalidraw 编译器协议）。
3. **Agent 工具与 SSE 流程**：在 `ReaderAgent` 增加 `canvas` 模式与语义绘图工具（`canvas_draw_table` / `canvas_draw_timeline` / `canvas_draw_diagram`），接入独立 `threadId: canvas:{id}` 和 `citations` 溯源。
4. **前端 3D 纸卡引擎**：`web/src/engine/canvasCards.ts`（Mesh、受光/纸纹、投影、阴影、动态 DPI 烘焙、拖拽、自动镜头 framing），接入 `scene.ts` 与 `NoteLinkLayer`。
5. **UI 与编辑器**：`SelectionPopover`/`MarkPopover` 增加「Agent 指令」按钮 + `CanvasCommandPopover` + 悬浮操作栏（编辑/指令/Pin/来源/删除）+ 懒加载 `ExcalidrawCardEditor`（含 `scrollToContent`）。
6. **测试与回归验证**：
   - 编译器单元测试（中文超长换行、空单元格、特殊字符、多行出处）；
   - Worker 集成测试（权限隔离、并发、R2 兜底、计费与取消）；
   - 无头浏览器 E2E（桌面生成→翻页隐藏→Pin 常驻→重排引线→缩放拖拽→进入 Excalidraw 编辑保存重烘→刷新恢复→移动端降级）。

---

## 8. 仍待 Phase 1 开工前确认的小项

1. **默认纸卡画风**：Spike 截图展示的是 `Xiaolai` 手写钢笔风（`roughness: 1`）。确认默认用**手写读书卡片风**还是**规整印刷卡片风**（`roughness: 0`）？
2. **账单计费归类**：`canvas_agent` 是否新增独立 `BillableFeature`（费用调试面板单独显示「画布 Agent」），还是先归入 `ask`？
3. **删除高亮时的纸卡策略**：删除某条高亮后，关联的纸卡是**保留（仅断开引线）**还是**一并提示删除**？（推荐默认保留并断开引线，与现有划线思维导图一致，避免误删付费生成结果。）
