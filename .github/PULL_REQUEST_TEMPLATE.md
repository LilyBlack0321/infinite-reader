## Summary / 改动说明

- **What changed / 解决的问题与新增功能**：
- **Implementation notes / 关键实现与边界处理**：

## Verification / 验证方式

- [ ] `node web/scripts/check-pr-contract.mjs`
- [ ] `npm --prefix web run lint`
- [ ] Frontend unit tests (`web/src/**/*.test.ts`) and `npm --prefix web run build`
- [ ] `npm --prefix worker run typecheck` and `npm --prefix worker test` (if `worker/` or `shared/` changed)
- [ ] `npm --prefix dsh-plugin run typecheck && npm --prefix dsh-plugin run build && npm --prefix dsh-plugin test` (if `dsh-plugin/` changed)
- [ ] Relevant Chrome E2E script(s) or manual verification

## Checklist / 合规核对

- [ ] 2-space indentation; no stray files, IDE configs, or secrets
- [ ] New UI copy added as `[zh, en]` pairs in `shared/messages.json`
- [ ] Static entry points such as `web/fonts/licenses.html` remain intact
- [ ] Screenshots or screen recordings attached for visual/UI changes (if applicable)
