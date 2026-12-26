# KuroCat Fork 上游合并优化方案（Merge Playbook）

> **状态（2026-12-26）**：这是一份历史方案，正文保留写时的快照。它列出的缺口现已关闭：`i18n.rs` / `mcp.rs` 已进取舍表（`LOCAL_FORK.md` item 4–6、24），字符串契约由 `scripts/test-compat-surface.mjs` 锁定，`mcp.rs` 里的桥插件落盘与 Orca 让位逻辑已迁到 `src-tauri/src/local/orca_bridge_install.rs`。正文里「未进取舍表」「+358」等说法均已过时，现行事实以 `LOCAL_FORK.md` 为准。

> 本文档是**只读操作手册**，不含代码改动。它与仓库内两份既有文档互补：
> - [`LOCAL_FORK.md`](./LOCAL_FORK.md) —— 21 项取舍表 + 同步标准流程（**事实来源**）。
> - [`AUDIT-local-fork.md`](./AUDIT-local-fork.md) —— 本地定制层审计报告（file:line 定位）。
>
> 本文档解决三件事：**如何减少冲突、如何最小化修改、如何做兼容性修改**，并补上 LOCAL_FORK.md 当前账本的两块盲区（`i18n.rs` / `mcp.rs` 未进取舍表、字符串契约无语义锁定）。

---

## 0. 一句话结论

当前架构已经把冲突面压到接近下限。**本次合并几乎免费**（上游自 v5.2.3 后仅 7 个 `docs(readme)` 提交，只动 `README.md` + `docs/i18n/README.*.md`，代码零冲突）。真正要防的是**长期风险**：

1. `src-tauri/src/i18n.rs`（+232 语义分歧）、`src-tauri/src/mcp.rs`（+358）这两块**没进取舍表的共享文件**；
2. 字符串契约（DOM class、事件 JSON 字段、Rust 接口名）的**静默断裂**。

方案核心是补两块短板：①把过期的「17 文件重叠清单」刷新成真实「分区治理模型」；②把「存在性锁定」升级为「依赖面 + 兼容性锁定」。

---

## 1. 现状盘点（合并姿态基线）

| 维度 | 实测值 | 含义 |
|---|---|---|
| fork vs 上游基线 | `0 75`（落后 0 / 领先 75） | 从未 rebase 上游，纯 merge 前进 |
| 改动文件 | 63 个，+14175 / -111 | 增量型 fork，加得多改得少 |
| 永不冲突文件 | 46 个新建（`src/local/*`、`src-tauri/src/local/*`、`orca.rs`、`orca-plugin/*`、`scripts/test-*`、`LOCAL_FORK.md`） | 上游永远不碰 |
| 重叠文件 | 约 17–20 个 | 唯一冲突面 |
| 上游漂移 | `090dc0a → 43c9f69`，7 提交全 docs | 本次合并无代码冲突 |

### 1.1 重叠文件真实分层（比 LOCAL_FORK.md 的 17 项更准）

LOCAL_FORK.md 取舍表覆盖 17 项，但**漏了 3 个当前分歧更大的共享文件**，这是首先要修的账本：

| 文件 | 分歧量 | 性质 | 当前治理状态 |
|---|---|---|---|
| `src-tauri/src/i18n.rs` | +232 | **语义分歧**（新增 `locale_base` / `is_locale_unset` / `LocaleProbe`，重构 `resolve_locale_tag`） | ⚠️ 未进取舍表，上游动 i18n 必真撞 |
| `src-tauri/src/mcp.rs` | +358 | 语义分歧（orca 桥接为主） | ⚠️ 未进取舍表 |
| `src-tauri/src/obs.rs` | +8 | 调用点（`has_clients()` 探测） | 表中归为调用点 |
| `src-tauri/gen/schemas/macOS-schema.json` | +2316 | tauri 生成物 | 应归「机械文件」取 theirs |
| 机械 4 件套 | 小 | `package.json` `Cargo.toml` `Cargo.lock` `tauri.conf.json` | 已定取 theirs 重打版本号 |
| `README.md` | +26 | 文档 | 已定「两边都留」 |
| 调用点 12 件 | 每处一行 | `lib.rs` `updater.rs` `agentCompanion.ts` 等 | 已定插回一行 |

**关键结论**：单门 barrel + 一行调用点纪律在 12 个调用点文件上执行得很好；真正的漏洞是 `i18n.rs` 和 `mcp.rs` 两块**大分歧共享文件没进治理账本**。

---

## 2. 分区治理模型（核心原则）

把整个 fork 按「上游是否会动」和「分歧有多大」分成四区，每区一条铁律：

| 区 | 文件 | 铁律 |
|---|---|---|
| **A. 独占区** | `src/local/*`、`src-tauri/src/local/*`、`orca.rs`、`orca-plugin/*`、`scripts/test-*` | 上游永不碰，**任何新逻辑只准落这里**；永不 rebase、永不 cherry-pick 上游 |
| **B. 机械区** | `package.json` `Cargo.toml` `Cargo.lock` `tauri.conf.json` `gen/schemas/*.json` | 合并一律 `git checkout <upstream> -- <file>`，再重打版本号；**绝不手合** |
| **C. 调用点区** | 12 个热文件 | 每个文件只许留「LOCAL-FORK 标记 + 一行调用」，上游动了就重插这一行；**禁止往里写 >3 行逻辑** |
| **D. 分歧区** | `i18n.rs` `mcp.rs` `obs.rs` `README.md` | **必须逐文件在取舍表登记 ours/theirs/手合**，这是当前账本的缺口 |

**落地动作 1**：把 `i18n.rs`、`mcp.rs` 补进 LOCAL_FORK.md 取舍表（补 2–3 行，注明「手合 / ours」），让账本和真实 diff 对齐。

---

## 3. 减少冲突的机制（问题①）

### 3.1 结构层（已做，保持）
46 个独占文件 + 单门 barrel（`src/local/index.ts` / `src-tauri/src/local/mod.rs`）已经把「新增」和「修改」物理隔离。**继续坚持：新功能只进 A 区，热文件只加一行。**

### 3.2 频率层（关键改进）
- 现在：每个上游 release 边界合一次（v5.2.3 → 5.2.4）。漂移越大，冲突越多。
- 建议：**上游每发一次版，一周内就合**。上游当前 7 个 docs 提交可以先合一次「文档对齐」，把 `README.md` 冲突消掉，避免积压。

### 3.3 rerere 卫生（已配但需规范）
`rerere.enabled` + `rerere.autoUpdate` 已开。补三条习惯：

1. 解完冲突后 `git rerere diff` 确认**记住了「对的」解法**；
2. **机械区文件的「取 theirs」不要被 rerere 记住**——否则下次自动套错。解法：机械文件先 `git checkout -- <file>` 再 merge，或用 `.gitattributes` 标记 `merge=ours`；
3. 每次合并后 `git rerere forget <path>` 清掉误记的解法。

**落地动作 2**：给 4 个机械文件 + `gen/schemas/*.json` 建 `.gitattributes` 条目 `merge=ours`，让 git 对它们永远取本侧/上游侧，连 rerere 都不用记。

---

## 4. 最小化修改的执行细则（问题②）

### 4.1 标准合并 SOP（细化命令版）

```bash
# 1. 拉上游
git fetch upstream --tags

# 2. 进 fork 分支合并
git switch rychuan/sockeye
git merge main                      # 或 upstream/main

# 3. 照取舍表分四类处理冲突
#   B 机械区：
git checkout upstream/main -- src-tauri/Cargo.lock src-tauri/gen/schemas/macOS-schema.json
#   README 两边都留：
git checkout --merge -- README.md
#   C 调用点：手合，只重插那一行 LOCAL-FORK 调用
#   D 分歧区：按账本 ours/theirs/手合

# 4. rerere 卫生
git rerere status && git rerere diff

# 5. 回归（顺序固定，Rust → TS → 锁定）
cargo test --lib            # 期望 252 passed / 2 ignored
npm run build
node scripts/test-*.mjs     # 8 个脚本 69 测试全绿
orca plugin test && orca plugin validate

# 6. 版本号 +1 补丁（三处三段 semver 同步）
#   package.json / src-tauri/tauri.conf.json / src-tauri/Cargo.toml

# 7. 打包 + 签名 + 部署
pnpm tauri:build && codesign … && ditto … /Applications/KuroCat.app

# 8. 打 tag
git tag local/<版本>-<n> && git push origin --tags
```

### 4.2 最小化铁律
- **「加进去」>「改掉」**：当前比例 +14175 / -111 很健康。合并时任何「改一行上游代码」都先问「能不能改成在 A 区加一段、C 区只插一行」。
- 机械文件**绝不手合**，README 用 `checkout --merge`，分歧区**照账本不凭感觉**。

---

## 5. 兼容性修改机制（问题③，当前最大短板）

现有 `scripts/test-local-customizations.mjs`（12 测试）锁的是**存在性**（标记总数断言、逐文件预算、barrel 单门、CRLF merge-base），抓不住**语义断裂**。补齐两块：

### 5.1 「依赖面清单」（新增文档，落 LOCAL_FORK.md 加一节）

把 fork 依赖的上游契约显式列出，分四类（以仓库实测为例）：

| 类别 | 依赖契约 | 断裂症状 | 核对方法 |
|---|---|---|---|
| **TS 符号** | `AgentCompanionController` 上 `localAfterBubbleShown(this, entry, ms)` 用到的成员 | 编译错（TS 抓得到） | `tsc --noEmit` |
| **DOM/CSS** | `bubbleUi.ts` 的 `closest('.agent-bubble')`、`#pet-stage`、`data-jump-key` | **静默失效**（气泡不可点 / 样式丢） | 上游 diff 后 grep 这些字符串 |
| **事件 JSON 字段** | `orca.rs::parse_orca_agent_event` 读的 `state/outcome/mainAgentState/terminalId/paneKey/ts` | **静默失效**（气泡不更新） | 上游改 orca 相关 schema 时人工核对 |
| **Rust 接口** | `obs::has_clients()`、`config::app_data_dir()`、`updater::sha256_hex()`、i18n 的 `resolve_locale_tag` | 编译错（cargo 抓得到） | `cargo test --lib` |

**生成命令**（一次性产出清单，可复制执行）：

```bash
grep -rn "localAfterBubbleShown\|attachBubbleStack\|reportBubbleHitRect\|attachMediaHeadphones\|orcaBridgeLabel\|headphoneAutoLabel" src --include='*.ts' -l
grep -rn "closest(\|getElementById\|querySelector\|data-jump\|data-" src/local/bubbleUi.ts
grep -rn "has_clients\|app_data_dir\|sha256_hex\|resolve_locale_tag\|is_locale_unset" src-tauri/src/local src-tauri/src/mcp.rs src-tauri/src/lib.rs
```

### 5.2 shim 下沉模式（兼容性修改的唯一正确姿势）

当上游改了上面某个契约，**改法不是去动 C 区热文件里的调用点，而是在 A 区加一层薄适配**，把旧契约映射到新契约，让热文件那行调用点**保持不动**。

示例：假设上游把 `AgentCompanionController` 的某个成员改名——

- ❌ 错误：改 `agentCompanion.ts` 里的那行调用。
- ✅ 正确：在 `src/local/companionWiring.ts` 里加一个薄适配，把新成员名映射回旧语义，`agentCompanion.ts` 调用点不变。

效果：**为兼容上游写的代码也落在 A 区（那 46 个永不冲突文件里）**，下次合并依旧零冲突。

### 5.3 语义回归护栏（补测试，而非改业务代码）

在 `scripts/test-*.mjs` 里加一个 **`test-compat-surface.mjs`**：合并后跑，断言四类契约的关键字符串 / 字段仍在。它不是改代码，只是「依赖面清单」的可执行版本。检测到断裂时**只报警、自动停合并**，由你决定是 shim 下沉还是更新清单。

---

## 6. 护栏与自动化

| 层 | 现状 | 方案建议 |
|---|---|---|
| 存在性锁定 | `test-local-customizations.mjs`（12 测试）✅ | 保持 |
| 语义锁定 | ❌ 无 | 新增 `test-compat-surface.mjs`（5.3） |
| CI | `release.yml` 只 build；`tests.yml` 已加 | 把 8 个 test 脚本 + 新 compat 脚本接进 `tests.yml` |
| rerere | 已开 | 加 `.gitattributes merge=ours`（3.3） |
| 同步脚本 | ❌ 手抄流程 | 可选：把 4.1 SOP 脚本化为 `scripts/sync-upstream.sh` |

---

## 7. 分阶段落地路线图

| 阶段 | 动作 | 风险 | 成本 |
|---|---|---|---|
| **P0（本次立即可做）** | `git fetch upstream` → `git merge main` → 只解 README.md（`checkout --merge`）→ 跑回归 → +1 版本号 → tag | 极低（上游纯 docs） | 半小时 |
| **P1（下次合并前）** | ① 把 `i18n.rs` / `mcp.rs` 补进取舍表；② 建 `.gitattributes merge=ours` 给机械文件 | 低 | 1 小时 |
| **P2（长期护栏）** | ③ 写「依赖面清单」一节；④ 加 `test-compat-surface.mjs` 并接 CI | 低 | 半天 |
| **P3（可选提效）** | ⑤ 把 4.1 SOP 脚本化为 `scripts/sync-upstream.sh` | 中（脚本需打磨） | 1 天 |

---

## 8. 风险与回滚

| 风险 | 触发条件 | 回滚 |
|---|---|---|
| rerere 误记机械文件解法 | 手合了 `Cargo.lock` 等 | `git rerere forget <path>` + 改走 `merge=ours` |
| i18n.rs 真冲突（上游动了 locale） | 上游发版改 i18n | 手合时保留你 `locale_base` / `LocaleProbe` 语义，用 shim 桥接新接口 |
| 字符串契约静默断裂 | 上游改 DOM class / 事件字段 | `test-compat-surface.mjs` 报警后停合并，shim 下沉 |
| 合并污染 A 区 | 误把上游改动 cherry-pick 进 `src/local/` | 该区永不 rebase / merge 上游，`git checkout HEAD -- src/local` 即可复原 |

---

## 总结

fork 纪律已经很好，本轮不需要动代码。方案的价值在于三处「账本对齐」：

1. **把 `i18n.rs` / `mcp.rs` 补进取舍表**（堵住当前最大盲区）；
2. **机械文件上 `merge=ours`**（免手合 + 免 rerere 误记）；
3. **把「存在性锁定」升级为「依赖面清单 + compat 测试」**（防语义静默断裂）。

P0 现在就能做且无风险，P1 / P2 是长期护栏。
