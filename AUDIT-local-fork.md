# 本地 Fork 定制层审计报告

- 审计对象：`rychuan/sockeye` @ HEAD（`93fb732`）
- 审计范围：本地 fork 定制层（`src/local/`、`src-tauri/src/local/`、`src-tauri/src/orca.rs`、`orca-plugin/kurocat-bridge/` 及其在上游热文件里的调用点）
- 审计方式：逐文件代码审阅 + 全量锁定测试 + 类型检查
- 结论：**架构纪律优秀，无中/高危缺陷**；发现 3 个低危 + 1 个说明 + 1 个流程建议。

---

## 1. 架构总览（fork 纪律）

本 fork 的定制层有清晰的「单门」纪律：

- **前端单门**：`src/local/index.ts`（浅 barrel、无副作用、无顶层 Tauri import），9 个模块：
  - `bubblePolicy.ts`(433) — 气泡规则（乱序容忍 2s、pin 态 `waiting/blocked` + 30min 兜底、`PhaseClock`、workspace 折叠、音调优先级、`MAX_PILLS_PER_WORKSPACE=3`）
  - `bubbleUi.ts`(211) — 气泡 DOM / 命中框上报 / 点击跳转 Orca
  - `companionWiring.ts`(94) — `localGuardEvent` + `localAfterBubbleShown` 两个聚合钩子
  - `grumpy.ts`(115) — 脾气数值（默认 `sensitive` 档）
  - `media.ts`(93) + `mediaWiring.ts`(83) — 媒体→耳机去抖（2s/6s）
  - `strings.ts`(67) — 9 语言标签
  - `overrides.css`(105) — 气泡尺寸覆盖（8.5px 单行）
- **Rust 单门**：`src-tauri/src/local/mod.rs`，4 个模块：`bubble_hit.rs`(121)、`orca_jump.rs`(203)、`obs_gate.rs`(102)、`media_activity.rs`(527, macOS-only)。
- **Orca 适配器**：`orca.rs`(659) 独立；`mcp.rs` 只留 hookup（被测试硬性限制 ≤30 行 Orca 行）。
- **桥插件**：`orca-plugin/kurocat-bridge/`（`kurocat.ts` 905 / `worker.ts` 664），编译进二进制、启动时刷新到 app data、`write_if_changed` 避免无谓重载。

**锁定机制**（`scripts/test-local-customizations.mjs`，411 行）把「上游合并不能悄悄吞掉定制」变成可执行断言：
- `LOCAL-FORK:` 标记按文件预算 + 总数硬编码 22 处，`src/local/` 与 `src-tauri/src/local/` 内禁止出现标记；
- 每个定制项核对「规则 + 调用点」两半（读文本，不靠类型）；
- `merge-base` 对比 CRLF，防止 LF-only 重写把上游合并变成整文件冲突。

---

## 2. 验证结果

| 验证 | 结果 |
|---|---|
| 锁定/策略测试（8 个脚本，69 个测试） | ✅ 全过 |
| `verify-installed-bridge.mjs --self-test` | ✅ 抓得住漂移（0/2/3 退出码全对） |
| `tsc --noEmit`（前端类型） | ✅ 0 错误 |
| `cargo check`（Rust 编译） | ⚠️ 本机无 cargo，未能编译验证（见 F6） |

测试明细（全绿）：customizations 12 / bubble-policy 6 / grumpy 5 / media 6 / bubble-features 22 / orca-bubble-priority 6 / orca-bridge-contract 5 / orca-bridge-install 7。

---

## 3. 发现

### F1 [低] 调试残留：`trace_detail` 在生产路径持续写 /tmp 日志
`src-tauri/src/local/media_activity.rs:287-308`

```rust
/// TEMPORARY DIAGNOSTIC: appends one line per step to /tmp/kurocat-media.log ...
pub fn trace_detail(stage: &str, active: bool, detail: &str) {
    ... OpenOptions::new().create(true).append(true).open("/tmp/kurocat-media.log") ...
}
```

- **活代码**，非死代码：被 `spawn_poller` 在 :381（poll-initial）与 :389（emit）调用，即每次媒体状态翻转都写一行 JSON。
- `detail` 串来自 `producing_app_paths()`/`proc_pidpath`，含本机进程路径，落入任何用户可读的 `/tmp` 文件（自截断 64KB，但仍是泄漏）。
- 注释已自认「Remove once the headphones behave」——这是发版前必须清理的临时埋点。
- **建议**：删除，或改为 `#[cfg(debug_assertions)]`/环境变量开关。

### F2 [低] 锁定测试里的文件名大小写错误
`scripts/test-local-customizations.mjs:341`

```js
for (const rel of ['src/catEngine.ts', 'src/catEngine3D.ts']) {
```

实际文件是 `src/catEngine3d.ts`（小写 d）。macOS 默认 APFS 大小写不敏感，`readFileSync` 静默读对 → 测试「假绿」；在大小写敏感的 Linux 上会 `ENOENT` 直接炸。且该测试不进 CI（见 F5），所以不会被任何环境捕获。
- **建议**：改成 `src/catEngine3d.ts`。

### F3 [低] 每次点击气泡 spawn 一个分离线程、无上界
`src-tauri/src/local/orca_jump.rs:94-122`

```rust
fn run_orca(args: &[&str]) -> bool {
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || { ... Command::new(&program).args(&owned)....status(); ... });
    rx.recv_timeout(Duration::from_millis(JUMP_TIMEOUT_MS)).unwrap_or(false)
}
```

`recv_timeout(900ms)` 只约束**等待**，不约束**线程**：若 `orca`（或 bundled CLI）阻塞超过 900ms（首次启动拉起 GUI、进程挂起等），线程继续运行到子进程退出，而每次点击都再 spawn 一个。正常路径 `orca` CLI 秒退，影响很小，但存在无界线程泄漏的边界。
- **建议**：超时后 `kill` 子进程（`Child` + 显式 `kill`），或收敛到单 worker / 串行队列。

### F4 [说明] `stackHitRect` 在 `#pet-stage` 缺失时的退化 fallback
`src/local/bubbleUi.ts:74-77`

```ts
const left = frame && frame.width > 0 ? frame.left : 0
const width = frame && frame.width > 0 ? frame.width : 1
```

`stage` 缺失/零尺寸时，`(box.left - 0)/1` 产出的是**像素值**（如 100+）而非 0..1 归一化。`sanitize_rect`（`bubble_hit.rs:44,49-50`）把位置 clamp 到 [-1,2]、宽高 cap 到 4.0，`cursor_over`（0..1 归一化光标）永远命中不到 → 表现为「气泡不可点、窗口保持穿透」。不是安全问题，也只在真实 DOM 里 `#pet-stage` 不该缺失的情况下发生；更干净的做法是与 `host` 一样，`stage` 缺失直接 `return null`。
- **建议**：`stage` 缺失时返回 `null`（可选，防御性一致性）。

### F5 [流程] CI 不跑锁定测试
`.github/workflows/release.yml` 只做 `tsc && vite build` + 三平台打包，从不执行 `scripts/test-*.mjs`。这些锁定测试正是本 fork 合并纪律的核心（上游合并后「本地定制被覆盖」的唯一告警器），却只能靠开发者手动跑。
- **建议**：加一个 `test` job（`node scripts/test-*.mjs` + `verify-installed-bridge.mjs --self-test`），并在合并 `main` 后强制跑。

### F6 [限制] Rust 未编译验证
本审计环境无 `cargo`（`command not found`），Rust 侧仅做了文本级审阅 + 文本锁定测试（全过）；`src-tauri` 未做 `cargo check`。已核对 `src-tauri/src/local/` 与 `orca.rs` 无生产路径 `unwrap()`/`expect()`（仅测试模块内 3 处），命令调用无 shell 注入（`Command::new` + 参数数组、`clean_session_key` 白名单、`set_bubble_hit_rect` 有限数 clamp）。

---

## 4. 正面评价（值得保留的工程决策）

1. **`ensure_orca_bridge_plugin` 的安装戳设计**（`mcp.rs:2235-2311`）：`include_str!` 内嵌 payload、NUL 拼接的整树 sha256、`write_if_changed` 避免每次启动触发 Orca 重载、版本从 manifest 单源读取——「装的是哪一版」可被 `verify-installed-bridge.mjs` 独立复核，且脚本带 `--self-test` 证明自己抓得住漂移。
2. **事件面最小化**：`wirePayloadOf` allow-list（`kurocat.ts`）只发宠物要读的字段，明确不发 `title/agent/surface`；回环 HTTP 绑定 127.0.0.1。
3. **OBS 门控**（`obs_gate.rs`）：`has_clients()` 早退，OBS 关闭时合并逻辑零开销；100ms 窗口只发最后一条，宠物窗口本身不过滤。
4. **媒体探测的分层早退**（`media_activity.rs`）：`read_signals` 先判 device 再判 player，安静机器每次轮询只读 2 次 CoreAudio 属性，避免 6 次 property read。
5. **锁定测试的覆盖深度**：不仅锁「规则在」，还锁「规则不在上游热文件里」、「调用点还在」、「CRLF 未被重写」、「门是唯一的」——合并回放的检查清单本身就是测试。

---

## 5. 建议优先级

| 优先级 | 项 | 位置 |
|---|---|---|
| P0（发版前） | 移除/门控 `trace_detail` | `media_activity.rs:287-308` |
| P1 | CI 加测试 job | `.github/workflows/release.yml` |
| P2 | 修文件名大小写 | `test-local-customizations.mjs:341` |
| P3 | 跳转线程加 kill/收敛 | `orca_jump.rs:94-122` |
| P4 | `stackHitRect` 缺失 stage 返回 null | `bubbleUi.ts:74-77` |

---

## 6. 处理结果（2026-12-10）

**本报告基于 `93fb732`**；其后到 `138d9ac`（tag `local/5.2.4-9`）的落地情况见下表。第 1–5 节保持审计当时
的原样（含顶部的「审计对象：HEAD（`93fb732`）」），是那一天的快照，不改写。

| 发现 | 状态 | 提交 sha / tag | 说明 |
| --- | --- | --- | --- |
| **F1** `trace_detail` 在生产路径持续写 `/tmp` 日志 | 已修 | `83ad7b9`（tag `local/5.2.4-9` 已含） | 默认不落盘：只有 `KUROCAT_MEDIA_TRACE=1` 才追加（严格解析，空值/`0`/别的值都不算），生产路径零写入，`detail` 里的本机进程路径不再无端落进用户可读的 `/tmp`。 |
| **F2** 锁定测试里的文件名大小写错误（`catEngine3D.ts`） | 已修 | `cef07b5` | 改成仓库跟踪的 `src/catEngine3d.ts`；并新增一条守卫：本文件点到的每个路径都要与 `git ls-files`（索引大小写敏感，不信文件系统）逐字符一致，拼错在 macOS 上就红，不必等 Linux CI 才 `ENOENT`。 |
| **F3** 每次点击气泡 spawn 分离线程、无上界 | 已修 | `7adb209` | `run_orca` 改成 `spawn` + `wait_with_deadline`（10ms 轮询 `try_wait`）：900ms 是**进程**的截止时间，到点先 `kill` 再 `wait` 收尸，返回 `None` 即「放弃且进程已经没了」，不再留无界线程和僵尸；`JUMP_TIMEOUT_MS` 与回退剪贴板的延迟不变。 |
| **F4** `stackHitRect` 在 `#pet-stage` 缺失时用像素兜底 | 已修 | `efa9320` | `stage` 缺失或零尺寸时直接 `return null`（与 `host` 一侧一致），不再伪造 `left/top=0, width/height=1` 的参考框：测不出来的框就不上报，气泡保持穿透而不是「看着可点、实际点不动」；对应测试改成断言 `null`，并补了 stage 零尺寸 / `undefined` / host 为空四组。 |
| **F5** CI 不跑锁定测试 | 已修 | `138d9ac`（tag `local/5.2.4-9`） | 新增 `.github/workflows/tests.yml`：PR 与 push 到本分支跑 `tsc --noEmit` → `node --test scripts/test-*.mjs`（必须带 `--test`，否则只跑第一个文件）→ `verify-installed-bridge.mjs --self-test` → `npm run build`，另一个 job 在 macOS 上跑 `cargo test --lib`；`fetch-depth: 0` 保证 CRLF 锁定与 `merge-base` 拿得到基线。 |
| **F6** Rust 未编译验证 | 不适用（环境限制） | — （无代码改动） | 那是审计环境没有 `cargo`，不是缺陷：本机每轮都跑 `cargo test --lib`，本轮 **258 passed** / 0 failed / 2 ignored。不需要任何代码改动。 |

**P0–P4 全部关闭**：第 5 节的优先级表按此表落地（P0 = F1、P1 = F5、P2 = F2、P3 = F3、P4 = F4），
F6 是本机可自行验证的环境限制。这一轮之后本报告不再更新——合并上游时的取舍与回归仍以
`LOCAL_FORK.md` 为准。
