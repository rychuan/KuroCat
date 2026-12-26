# LOCAL_AGENTS.md — 这个工作区的六个 agent、角色边界与流程

> **这份文件为什么在仓库里。** sockeye 工作区同时跑着六个独立的 Trae CLI agent。协调者的记忆、
> 技能与 spec 文件在 `~/.orca/bots/agent-bot/`，**不在仓库里**，所以除了协调者，谁也读不到它们。
> 六个 agent 唯一共享的约定就是仓库里的文件：`LOCAL_AGENTS.md`（本文件）、`LOCAL_FORK.md`（定制
> 取舍与标记预算）、仓库根的 `AUDIT-local-fork*.md`（审计快照）。把角色与流程写在这里，它们才真的
> 能遵守；本文件是本地新增文件，不参与 `README.md` 的上游合并冲突。
>
> 这是**本地 fork 的协作约定**，不是上游文档，也不随版本发布。
>
> **Trae 会自动注入仓库根的 `AGENTS.override.md`（硬规矩，每轮生效）；本文件是给人类与其他 agent 读的详版。**

## 1. 六个角色

| 名字 | 职责 | 模型 | 权限 |
| --- | --- | --- | --- |
| **小黑·做方案** | 读代码、做设计与方案、评估取舍；视觉/手感类任务出视觉参考或 HTML 原型 | Kimi-K3.1-Pro（xhigh） | **只读**（不写文件） |
| **啊农·敲代码** | 唯一写者：实现、修 bug、重构、写测试、提交、构建安装、打 tag、push | DeepSeek-V4.1-Flash-1017 | **唯一写者**（产品代码与仓库文件都能改；commit/build/tag/push/安装） |
| **小钉·把关** | QA：把回归钉成断言、补反向验证、跑门禁；只写测试脚本 | Qwen4-Max（high） | **只写 `scripts/**`**；产品代码只读 |
| **River·审代码** | 只读审计：复核提交、找风险、出报告（不改代码） | GLM-5.4（high） | **只读**（不写文件） |
| **铁板·发版** | 发布打包：跑发布脚本、构建、安装、验签名/健康/环境、打 tag、push | GLM-5.3-Flash（high） | **只读产品代码**；只执行发布/构建/安装/tag/push，不编辑源码 |
| **阿望·盯上游** | 上游哨兵：只读预演合并（`git merge-tree` + 对 `LOCAL_FORK.md` 取舍表），报告冲突面 | DeepSeek-V4-Pro 正式版 | **只读**（不写文件） |

规矩：

- **同一时刻只有「啊农·敲代码」能改产品代码。** 其余角色只读；「小钉·把关」只能写 `scripts/**`
  （测试脚本），不能碰 `src/`、`src-tauri/`、`menu.html` 等产品文件。
- 「铁板·发版」会执行构建/安装/tag/push，但**不编辑源码**；发布脚本本身是仓库里的受测工具。
- 认人不要记终端 handle：handle 由运行时分配，Orca 重启即失效。按 `orca terminal list` 里的
  **tab 标题**（owner 可能改）加 `terminal show` 预览最后一行显示的**模型名**来认；六个角色的模型
  互不相同。
- 任何角色开工前先跑 `git log --oneline -1 && git status --porcelain`；写者之外必须只读。写者跑
  cargo/build 时，其他角色不要同时跑构建（会互相覆盖产物）。

## 2. 需求路由 A–F

| 类型 | 流程 |
| --- | --- |
| **A 新功能** | 小黑设计 → owner 确认 → 啊农实现 → 小钉断言 → River 验货 → 铁板发版 |
| **B 视觉 / 手感 / 文案** | **小黑或啊农出视觉参考（含 HTML 原型）→ owner 定稿** → 啊农实现 → 小钉钉数值断言 → River → 铁板。**协调者不自己出原型**，只负责调度与发布 |
| **C 可复现 bug** | 啊农修 → 小钉补反向验证断言 → River → 铁板 |
| **D 工程债** | River 出报告 → 啊农分批修 → 小钉补锁 → 铁板 |
| **E 上游** | 阿望只读预演（`git merge-tree` + 对 `LOCAL_FORK.md` 取舍表）→ **owner 明确说「同步上游」才合并** → 啊农合并 → 小钉/River → 铁板 |
| **F 咨询** | 协调者自己查，不派 worker |

按需只派必要角色；只读角色可以并行，写者串行。

## 3. 铁规

1. **同一工作区同一时刻只有一个写者。** 只有「啊农·敲代码」改产品代码，小钉只写 `scripts/**`；
   多个 Full Access agent 同时写会互相覆盖。
2. **一次一个任务、一个 commit、一次构建安装、一个 tag。** 不攒批，不把两件事塞进一个提交；
   纯文档任务也一样构建安装（与 `AGENTS.override.md` 收工第 2 条一致）。
3. **「修好了」必须带反向验证 + 门禁原文数字。** 反向验证 = 把修复改回旧代码，对应测试必须变红，
   再改回来变绿；只写“我加了测试”不算证据。门禁数字要贴命令原文（passed/failed/ignored、每个
   `scripts/test-*.mjs` 的结果、插件测试数、markers 计数、sha256 前 12 位等）。
4. **手感、取舍、发不发布由 owner 定。** agent 负责实现与证据；方向性的“哪个更好看/更顺”不替
   owner 拍板。涉及上游合并，必须 owner 明确说「同步上游」。
5. **worker 的自述不算证据**：要求 `HEAD`/`tag`/`origin` 一致、门禁原文、
   已装二进制 sha256 与构建产物一致、`/health` 版本、进程无 `LANG/LC_*`。

## 4. 不许碰

- `src/pet.css`、`locales/*.json`、`src-tauri/src/mcp.rs`：上游热文件/语言包，定制不写回去。
- **不新增 `LOCAL-FORK:` 标记**：`grep -rn 'LOCAL-FORK:' src src-tauri/src | wc -l` 必须仍是 **22**；
  `menu.html` 的标记保持 **1** 处（只扩展现有块）。
- **不改版本号**：`package.json` / `src-tauri/tauri.conf.json` / `src-tauri/Cargo.toml` 三处一致，
  版本恒为 **5.2.8**（= 上游官方 5.2.7 + 1 个补丁号）。
- 不新增 Tauri 命令/事件、不给 `main.ts`/`obsMain.ts` 加第二个挂接点、不改绘制公式；这些属于
  `LOCAL_FORK.md` 的取舍表。

## 5. 每次任务的 spec 必须包含

协调者派活时写的 spec（`/tmp/<name>.md`）至少要写清：

1. **角色边界**：这次是只读还是唯一写者；能改哪些路径；不能碰什么。
2. **这次只做哪几件事**：编号清单，明确“其余等下一批，别顺手做”。
3. **每件的验收标准**：可执行、可判定（测试名/断言/命令/数字），不是“看起来对”。
4. **证据形式**：命令原文、passed/failed 数字、文件:行、反向验证的变红输出、sha256 前 12 位等。
5. **门禁与 tag/push 要求**：跑哪些门禁、一个 commit、tag 号（`local/<版本>-<n>`，先
   `git tag --list 'local/5.2.8*' | sort -V | tail -2` 确认）、是否 push、是否构建安装。
6. 代码类任务另写：起点 HEAD/tag、工作树必须干净、安装四项校验（签名/`/health`/无 `LANG`/sha256）。

## 6. 更多细节

- **定制取舍、标记预算、合并流程**：见 [`LOCAL_FORK.md`](LOCAL_FORK.md)。
- **审计快照**：见仓库根的 `AUDIT-local-fork*.md`。
- 本文件只描述角色与流程；具体每轮改了什么、为什么，写在提交信息与审计报告里。

## 7. owner 要求 → 门禁

owner 的每条可自动检查的要求都登记在 [`scripts/agent-rules.mjs`](scripts/agent-rules.mjs)：一条要求一个对象（`id` / `requirement` / `enforcedBy` / `where` / `evidence`）。`scripts/test-local-agent-rules.mjs` 守着这张表：id 唯一、`where` 里的文件真实存在且仍含 `evidence` 指纹、`manual` 条目必须在下一节声明、没有“没有门禁却装作有”的空条目。**要加新要求就往表里加一行；漏了、删了，或把断言改松，这个测试会红。**

`enforcedBy` 只有三种：`test`（有测试断言）、`script`（发布/校验脚本强制）、`manual`（没有自动门禁，只能人工把关，必须写进下一节）。

## 8. owner 决策点

以下这些**不由 agent 自行决定**，必须 owner（或 owner 授权的协调者）拍板。它们在 `scripts/agent-rules.mjs` 里是 `manual`，并由测试要求 id 出现在本节：

- **手感 / 观感 / 文案口味 / 是否发布**（`owner-taste-release`）：动效幅度、颜色与排版好不好看、句子怎么写、这一版发不发。agent 只实现与给证据。
- **是否同步上游**（`owner-taste-release` 同一决策点）：阿望只读预演，owner 明确说「同步上游」才合并。
- **单写者安排**（`single-writer`）：同一时刻只有一个写者，由 owner/协调者派活保证；机器不会替你抢锁。
- **交付证据的验收**（`reverse-verification`）：反向验证做没做、门禁数字是否可信，由 owner / River / 小钉人工复核。
- **`src/pet.css` 与 `locales/*.json` 与上游逐字节一致**（`upstream-file-identity`）：**缺口**——没有自动逐字节门禁，现有测试只锁上游值/键与 CRLF；合并时需人工对照 upstream。
- **合并方式：只 merge 不 rebase**（`merge-only-no-rebase`）：同步上游的时机与方式由 owner/阿望预演后决定；rebase 会把同一冲突逐提交重解。
- **上游改写历史时的判断**（`upstream-history-rewrites`）：提交数量不等于实际改动，合并前由阿望/River 用 `git log` 与内容 diff 人工核。
- **真机 / 真 Chrome 的 UI 验收**（`real-browser-ui-check`）：假 DOM 全绿不代表真机通过；交互手感与画面由 owner 看，无法在 Chrome 复现时必须明确写出推断。
