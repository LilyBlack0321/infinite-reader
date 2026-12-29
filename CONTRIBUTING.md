# Contributing to Infinite Reader

English · [中文指南](#参与贡献)

Thank you for helping make Infinite Reader better! Keeping PRs focused and small makes review, CI verification, and deployment fast for everyone.

## Ground Rules

- **Indentation & style**: Use **2 spaces** and follow the existing TypeScript / React / CSS conventions.
- **Linting**: Run `npm --prefix web run lint` (`oxlint`) with zero errors and no new warnings.
- **Internationalization (i18n)**: Wrap every user-facing string with `t("...")` and add the matching `[zh, en]` pair to [`shared/messages.json`](./shared/messages.json).
- **Keep static assets and layout clean**:
  - Do not remove inline styles from [`web/fonts/licenses.html`](./web/fonts/licenses.html) or rewrite its relative `*-OFL.txt` links to `../public/`.
  - Do not commit IDE metadata (e.g. `.idea/`), `.DS_Store`, secrets, local `.env`/`.dev.vars`, extra `.epub` files, or unapproved root-level files.
- **Scope**: For larger architectural changes or local system integrations, please open a [Discussion](https://github.com/dracohu2025-cloud/infinite-reader/discussions) first to align on design and scope.

## Local Verification

Run from the repository root:

```bash
# 1. Repository contract, font license page, and i18n catalog check
node web/scripts/check-pr-contract.mjs

# 2. Frontend lint, unit tests, and production build
cd web
npm run lint
find src -name '*.test.ts' -print0 | sort -z | xargs -0 node --experimental-transform-types --test
npm run build
cd ..

# 3. Worker typecheck and tests (when changing worker/ or shared/)
cd worker
npm run typecheck
npm test
cd ..

# 4. DSH plugin checks (when changing dsh-plugin/)
cd dsh-plugin
npm run typecheck && npm run build && npm test
cd ..
```

For UI, typesetting, or 3D reader changes, please run the relevant Chrome checks under `web/scripts/` (or add focused unit tests).

## Pull Request Tips

- Keep **Allow edits by maintainers** enabled so maintainers can help polish minor style, i18n, or edge-case tests before merging.
- Briefly describe motivation, scope, verification steps, and attach screenshots for visual changes.

---

## 参与贡献

欢迎向 Infinite Reader 提交 Issue、Discussion 与 Pull Request！保持 PR 小而聚焦，能让评审、CI 验证和同步上线都更顺畅。

### 代码规范

- **缩进与格式**：统一使用 **2 空格** 缩进，遵循现有 TypeScript / React / CSS 风格。
- **前端 Lint**：提交前运行 `npm --prefix web run lint`（`oxlint`），确保无报错与新增警告。
- **国际化文案**：所有面向用户的界面文本通过 `t("...")` 包裹，并在 [`shared/messages.json`](./shared/messages.json) 中成对补齐 `[中文, English]` 译文。
- **保护静态入口与目录结构**：
  - 请勿删改 [`web/fonts/licenses.html`](./web/fonts/licenses.html) 的内联样式或将其 `*-OFL.txt` 相对链接改为 `../public/`。
  - 请勿提交 IDE 配置（如 `.idea/`）、`.DS_Store`、密钥文件、本地 `.env`/`.dev.vars`、额外的 `.epub` 样书或在仓库根目录新增未约定文件。
- **大改动先讨论**：涉及后端架构调整、额外本地进程/服务或跨系统桥接的提议，建议先在 [Discussions](https://github.com/dracohu2025-cloud/infinite-reader/discussions) 交流方案。

### Pull Request 建议

- 在创建 PR 时，建议保持勾选 **Allow edits by maintainers**，以便维护者在合并前协助补齐小幅样式、文案、冲突消解或边界测试。
- 涉及界面或交互改动时，欢迎附上桌面端或移动端截图说明效果。
- 提交前请运行上方英文部分的「Local Verification」命令（仓库契约、`oxlint`、单元测试、构建及涉及模块的检查）。
- 所有合入 `main` 的变更均会通过 [CI 检查](./.github/workflows/ci.yml)。

## Code of Conduct & Security

- Please follow our [Code of Conduct](./CODE_OF_CONDUCT.md) in all community spaces.
- Report security issues privately according to [`SECURITY.md`](./SECURITY.md).
