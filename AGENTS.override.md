# AGENTS.override.md — KuroCat / sockeye 双角色免记忆双环 v7（每轮自动注入）

> Trae CLI 每轮自动注入本文件。详细角色与 L0/L1/L2 路由见 `LOCAL_AGENTS.md`，定制取舍见 `LOCAL_FORK.md`，
> 踩过的坑见 `LOCAL_GOTCHAS.md`，审计快照见 `AUDIT-local-fork*.md`。这里只放不能商量的。

## 角色边界

- **主程**：`traecli --profile kc-builder --yolo`，Kimi-K3.1-Pro high；唯一业务代码写者，负责勘察、方案/原型、编码、测试与上游合并。
- **质检官**：`traecli --profile kc-checker --yolo`，GLM-5.4 high；独立深度验收，仅写 `scripts/test-*.mjs` 与 `scripts/fixtures/`。
- 协调者负责分诊派单与转交证据，不是第三个常驻角色；`kc-dispatch.mjs`、`kc-gate.mjs`、`kc-upstream-check.mjs`、`kc-release-check.mjs` 是确定性脚本，也不是角色。
- 同一工作区同一时刻只有一个业务写者；不得自建第三个常驻角色，不得替他人提交或覆盖在途改动。

## 铁规

1. **单一写者**：主程写业务代码；质检官不得越界修产品，其他角色只读。
2. **一任务一证据链**：不攒批、不夹带；commit、构建安装、tag、push 均须协调者/Owner 逐项拍板，不是默认收工动作。
3. **反向验证**：把修复临时改回旧代码，对应测试必须变红，恢复后变绿；同时保留门禁原文数字，不能只写“已加测试”。
4. **回执验签**：按派单末尾命令跑 `kc-gate.mjs`，原样贴 `status`、`next_action`、`diff_sha256`、`receipt`、`summary` 5 字段回执；`diff_sha256` 绑定 HEAD、任务键与当前 diff。
5. **失败熔断**：`FIX_AND_RERUN` 只按 `must_fix` 原地修复，最多 2 轮 / 5 分钟；`CIRCUIT_BREAKER` 或 `LLM_ERROR` 立即停止改代码并上报。
6. 手感 / 观感 / 文案口味 / 是否发布 / 是否同步上游只由 Owner 定；推送只推 `origin` 的 `rychuan/sockeye` 且必须 Owner 明确说过「推送」，绝不 push `upstream`。

## 禁碰

- `src/pet.css`、`locales/*.json`、`src-tauri/src/mcp.rs` 不写定制。
- 不新增 `LOCAL-FORK:` 标记：`src/` 与 `src-tauri/src/` 总数保持 **26**，`menu.html` 保持 **1**。
- 版本号三处一致：**5.3.1**（官方 + 1 补丁），不改版本号。

## 开工三件事

1. `git log --oneline -1 && git status --porcelain`；工作树不干净就停下来报告，不要替别人提交。
2. 读 `LOCAL_FORK.md` 的取舍表，确认这次改动不会写回上游热文件。
3. 动手前读 `LOCAL_GOTCHAS.md`。

## 收工三件事

1. 按 spec 跑测试与反向验证，保留命令原文、passed/failed/ignored、脚本结果、markers 和 sha256 证据。
2. 按派单末尾的唯一命令运行 `kc-gate.mjs`；失败按 `must_fix` 原地修，最多 2 轮 / 5 分钟。
3. 原样贴 5 字段回执交协调者验签；由协调者/Owner 决定是否提交、装机、tag、`kc-release-check.mjs` 与 push，不自行跑发布脚本。

## 指针

- 角色与 L0/L1/L2 路由：`LOCAL_AGENTS.md`
- 定制取舍与 `LOCAL-FORK:` 预算：`LOCAL_FORK.md`
- 踩过的坑：`LOCAL_GOTCHAS.md`
- 审计快照：`AUDIT-local-fork*.md`
- 定制的过程记录（默认不需要读）：`LOCAL_FORK_HISTORY.md`
