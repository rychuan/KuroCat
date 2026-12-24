# AGENTS.override.md — KuroCat / sockeye 的硬规矩（每轮自动注入）

> Trae CLI 每轮自动注入本文件。详细角色与路由见 `LOCAL_AGENTS.md`，定制取舍见 `LOCAL_FORK.md`，
> 踩过的坑见 `LOCAL_GOTCHAS.md`，审计快照见 `AUDIT-local-fork*.md`。这里只放不能商量的。

## 角色边界

- 唯一写者由 owner 指定（默认是「啊农·敲代码」；它不在线时由 owner 指定替代终端）；同一工作区同一时刻只有一个写者。
- 「小钉·把关」只能写 `scripts/**`；「铁板·发版」只跑发布、不改源码；其余角色只读。

## 四条铁规

1. 单一写者：只有写者改产品代码，其他 agent 只读。
2. 一任务一提交、一次构建安装、一个 tag，不攒批。
3. 「修好了」必须带反向验证（把修复改回旧代码，对应测试必须变红）+ 门禁原文数字。
4. 手感 / 观感 / 文案口味 / 是否发布 / 是否同步上游，只由 owner 定。
5. 推送只推 `origin` 的 `rychuan/sockeye`，并且必须 owner 明确说过「推送」；绝不 push `upstream`。

## 禁碰

- `src/pet.css`、`locales/*.json`、`src-tauri/src/mcp.rs` 不写定制。
- 不新增 `LOCAL-FORK:` 标记：`src/` 与 `src-tauri/src/` 总数保持 **22**，`menu.html` 保持 **1**。
- 版本号三处一致：**5.2.8**（官方 + 1 补丁），不改版本号。

## 开工三件事

1. `git log --oneline -1 && git status --porcelain`；工作树不干净就停下来报告，不要替别人提交。
2. 读 `LOCAL_FORK.md` 的取舍表，确认这次改动不会写回上游热文件。
3. 动手前读 `LOCAL_GOTCHAS.md`。

## 收工三件事

1. 门禁全绿：`cargo test --lib`、`npm run build`、全部 `scripts/test-*.mjs`、`orca plugin test` + `validate`。
2. `PATH="$HOME/.cargo/bin:$PATH" node scripts/release-local.mjs --no-push` 装一次（纯文档任务也一样）。
3. 报告给数字（passed/failed/ignored、每个测试脚本结果、markers、sha256 前 12 位）与反向验证输出。

## 指针

- 角色与需求路由 A–F：`LOCAL_AGENTS.md`
- 定制取舍与 `LOCAL-FORK:` 预算：`LOCAL_FORK.md`
- 踩过的坑：`LOCAL_GOTCHAS.md`
- 审计快照：`AUDIT-local-fork*.md`
- 定制的过程记录（默认不需要读）：`LOCAL_FORK_HISTORY.md`
