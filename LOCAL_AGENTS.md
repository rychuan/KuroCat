# LOCAL_AGENTS.md — 2 个常驻角色与免记忆双环 v7

> **这份文件为什么在仓库里。** 协调者与派单脚本的状态在仓库外，两个常驻角色重启后都不应依赖聊天记忆。
> 仓库里的 `LOCAL_AGENTS.md`、`AGENTS.override.md`、`LOCAL_FORK.md`、`LOCAL_GOTCHAS.md` 与
> `AUDIT-local-fork*.md` 才是双方共同、可复核的工作契约。本文件是本地 fork 的协作约定，不参与上游
> `README.md` 合并，也不随版本发布。
>
> **Trae 每轮自动注入 `AGENTS.override.md`；本文件保存完整角色、路由、证据与 owner 决策点。**
> v7 只有 **主程 + 质检官** 两个常驻角色。协调者负责分诊、派单和转交证据，不是第三个常驻 agent；
> 四个确定性脚本提供可重复执行的工具，也不是角色。

## 1. 两个常驻角色与四个脚本

| 角色 / 工具 | 启动或入口 | 职责 | 写入边界 |
| --- | --- | --- | --- |
| **主程** | `traecli --profile kc-builder --yolo`；**Kimi-K3.1-Pro high** | 勘察、方案/原型、业务实现、修复、补测试、上游合并；是唯一业务代码写者 | 产品代码与派单允许的仓库文件；提交、装机、tag、push 仍须协调者/Owner 另行拍板 |
| **质检官** | `traecli --profile kc-checker --yolo`；**GLM-5.4 high** | 独立深度验收、复核证据、补锁回归与反向验证 | 仅 `scripts/test-*.mjs` 与 `scripts/fixtures/`；业务源码、装机、tag、push 均禁止 |
| `kc-dispatch.mjs` | 确定性派单脚本 | 生成带角色、阶段、级别、基线、任务键和门禁命令的 spec，并派给对应角色 | 不替代 owner 决策，不把临时 helper 变成第三个常驻角色 |
| `kc-gate.mjs` | 确定性内环门禁 | 跑硬门禁、调用独立 GLM 复核、生成并验签标准回执；失败时驱动主程原地修复 | 默认最多 **2 轮 / 300 秒（5 分钟）**；熔断后停止修改并上报 |
| `kc-upstream-check.mjs` | 确定性上游检查 | 只读获取上游差异、`merge-tree` 冲突面与取舍建议，供 owner 决定是否同步 | 不自行 merge、rebase 或 push |
| `kc-release-check.mjs` | 确定性发布检查 | `--phase pre/post` 验回执、版本、构建安装、签名、进程环境与健康状态 | 只在协调者/Owner 已决定提交装机后运行 |

基本边界：

- **同一工作区同一时刻只有主程能写业务代码。** 质检官只能写上述测试路径；协调者不得替双方改代码。
- 任何角色开工先看 `git log --oneline -1 && git status --porcelain`。有他人改动就停下报告；派单明确继承的在途改动不得覆盖或替他人提交。
- 主程跑构建时，其他角色不要并发构建。提交、构建安装、tag、push 不再是角色可自行完成的默认收工动作。
- 终端 handle 只是运行时细节，重启即失效；以派单中的角色、profile 和实际模型预览核对身份，不自建第三个常驻角色。

## 2. L0 / L1 / L2 分诊路由与双环

| 级别 | 适用任务 | 流程 |
| --- | --- | --- |
| **L0** | 咨询、只读查询、无需仓库改动的判断 | 协调者直接查并回答，不派 worker；需要形成方案时再按 L1/L2 派单 |
| **L1** | 单点 bug、局部小功能、文档/测试锁定、低风险小修 | 主程实现与自测 → `kc-gate.mjs` → 必要时质检官独立补锁 → 协调者/Owner 验收 |
| **L2** | 跨模块功能、协议/状态机、上游合并、视觉手感或高风险改动 | 主程先出方案（视觉任务可附 `/tmp/` HTML 原型）→ Owner 确认 → 主程实现 → L2 门禁 → 质检官深度验收 → Owner 决定是否提交装机 |

**免记忆双环 v7：** 内环是「主程修改 → 自测/反向验证 → `kc-gate.mjs` → `FIX_AND_RERUN`」，最多 2 轮、5 分钟熔断；外环是「协调者验签回执 → 质检官独立复核/补锁 → Owner 验收与发布决策」。每一环只依赖 spec、当前 diff、测试原文和标准回执，不依赖上一段聊天记忆。

按需只派必要角色；只读检查可并行，业务写者串行。Owner 没明确说「提交」「装机」「推送」「同步上游」时，对应动作一律不做。

## 3. 铁规

1. **单一写者。** 主程是业务代码唯一写者；质检官不得越界修产品代码，任何人不得自建第三个常驻角色。
2. **一任务一证据链。** 不攒批、不夹带；commit、一次构建安装、一个 tag 只有在 Owner 逐项拍板后才执行，纯文档任务也不自动装机。
3. **「修好了」必须带反向验证与原文数字。** 把修复临时改回旧代码，对应测试必须变红，恢复后变绿；同时保留命令、passed/failed/ignored、脚本结果、markers 与 sha256 等原始证据。
4. **回执必须可验签。** `kc-gate.mjs` 的 5 字段标准回执依次是 `status`、`next_action`、`diff_sha256`、`receipt`、`summary`；`diff_sha256` 绑定当前 HEAD、任务键与 diff，转交时原样粘贴，不自编格式、不用口头“全绿”替代。
5. **失败有上限。** 硬门禁失败或下游复核给出 `FIX_AND_RERUN` 时，主程只按 `must_fix` 原地修复，最多 2 轮；出现 `CIRCUIT_BREAKER` / `LLM_ERROR` 立即停止修改并上报。
6. **Owner 决定产品与发布。** 手感、观感、文案口味、是否提交装机、是否 push、是否同步上游只由 Owner 或其授权协调者决定；推送只可能是 `origin` 的 `rychuan/sockeye`，绝不 push `upstream`。

## 4. 不许碰

- `src/pet.css`、`locales/*.json`、`src-tauri/src/mcp.rs`：上游热文件/语言包，普通定制不写回去。
- **不新增 `LOCAL-FORK:` 标记**：`grep -rn 'LOCAL-FORK:' src src-tauri/src | wc -l` 必须仍是 **26**；`menu.html` 保持 **1** 处，只扩展现有块。
- **不改版本号**：`package.json` / `src-tauri/tauri.conf.json` / `src-tauri/Cargo.toml` 三处一致，恒为 **5.3.1**（官方 5.3.0 + 1 补丁）。
- 新逻辑优先住 `src/local/` 与 `src-tauri/src/local/`；热文件只留取舍表允许的最小挂接点。新增 Tauri 命令/事件、挂接点或绘制公式必须有派单依据，不能顺手扩大范围。

## 5. 每次任务的 spec 必须包含

协调者由 `kc-dispatch.mjs` 生成的 spec 至少要写清：

1. **角色与写入边界**：主程还是质检官，阶段（plan/implement）、模式与 L1/L2 级别，能改和禁碰的路径。
2. **目标清单**：本次只做哪几件事、owner 已拍板的取舍，以及明确不做的旁支。
3. **基线与在途状态**：HEAD/base ref、任务键、工作树是否允许已有改动，哪些文件不得覆盖或替他人提交。
4. **可执行验收**：测试名、断言、命令与数字；代码修复另附反向验证，视觉/交互另附真 Chrome 或真机目检项。
5. **唯一门禁命令与回执协议**：按级别运行 `kc-gate.mjs`，失败最多 2 轮 / 5 分钟；收工原样贴 5 字段回执与 `diff_sha256`，不自编汇报。
6. **后续动作边界**：默认不 commit、不构建安装、不打 tag、不 push；只有协调者/Owner 后续明确批准，才进入提交、tag（`local/<版本>-<n>`）与 `kc-release-check.mjs` 流程。

## 6. 更多细节

- **定制取舍、标记预算、合并流程**：见 [`LOCAL_FORK.md`](LOCAL_FORK.md)。
- **踩坑与反向验证细节**：见 [`LOCAL_GOTCHAS.md`](LOCAL_GOTCHAS.md)。
- **审计快照**：见仓库根的 `AUDIT-local-fork*.md`。
- 本文件只描述角色与流程；每轮改了什么、为什么，写在提交信息与审计报告里。

## 7. owner 要求 → 门禁

owner 的每条可自动检查的要求都登记在 [`scripts/agent-rules.mjs`](scripts/agent-rules.mjs)：一条要求一个对象（`id` / `requirement` / `enforcedBy` / `where` / `evidence`）。`scripts/test-local-agent-rules.mjs` 守着这张表：id 唯一、`where` 里的文件真实存在且仍含 `evidence` 指纹、`manual` 条目必须在下一节声明、没有“没有门禁却装作有”的空条目。**要加新要求就往表里加一行；漏了、删了，或把断言改松，这个测试会红。**

`enforcedBy` 只有三种：`test`（有测试断言）、`script`（发布/校验脚本强制）、`manual`（没有自动门禁，只能人工把关，必须写进下一节）。

## 8. owner 决策点

以下这些**不由 agent 自行决定**，必须 owner（或 owner 授权的协调者）拍板。它们在 `scripts/agent-rules.mjs` 里是 `manual`，并由测试要求 id 出现在本节：

- **手感 / 观感 / 文案口味 / 是否发布**（`owner-taste-release`）：动效幅度、颜色与排版好不好看、句子怎么写、这一版发不发。agent 只实现与给证据。
- **是否同步上游**（`owner-taste-release` 同一决策点）：`kc-upstream-check.mjs` 只读预演，owner 明确说「同步上游」才由主程合并。
- **单写者安排**（`single-writer`）：同一时刻只有主程一个业务写者，由 owner/协调者派活保证；机器不会替你抢锁。
- **交付证据的验收**（`reverse-verification`）：反向验证做没做、门禁数字是否可信，由 owner / 质检官 / 协调者人工复核。
- **`src/pet.css` 与 `locales/*.json` 与上游逐字节一致**（`upstream-file-identity`）：**缺口**——没有自动逐字节门禁，现有测试只锁上游值/键与 CRLF；合并时需人工对照 upstream。
- **合并方式：只 merge 不 rebase**（`merge-only-no-rebase`）：同步时机与方式由 owner 经 `kc-upstream-check.mjs` 预演后决定；rebase 会把同一冲突逐提交重解。
- **上游改写历史时的判断**（`upstream-history-rewrites`）：提交数量不等于实际改动，合并前由协调者/质检官结合 `kc-upstream-check.mjs`、`git log` 与内容 diff 人工核。
- **真机 / 真 Chrome 的 UI 验收**（`real-browser-ui-check`）：假 DOM 全绿不代表真机通过；交互手感与画面由 owner 看，无法在 Chrome 复现时必须明确写出推断。
