# 本地分支深度审计报告（2026-12-12）

- 审计对象：`rychuan/sockeye` @ `19c4daa`（`Merge branch 'main' into rychuan/sockeye`）
- 比较基线：`upstream/main`（92 个提交，72 个文件，+19 379 / −112）
- 审计范围：本地定制层 `src/local/`、`src-tauri/src/local/`、`src-tauri/src/{orca,mcp,config,i18n}.rs`、`orca-plugin/kurocat-bridge/`，以及它们在上游热文件（`src/main.ts`、`src/agentCompanion.ts`、`src/catEngine*.ts`、`src/menuMain.ts`、`src/obsMain.ts`、`src-tauri/src/lib.rs`）中的挂接点
- 方法：逐文件静态审阅 + 调用链追踪 + 全量测试/类型检查/构建/安装戳自检
- 结论：**未发现 P0/P1 级可利用漏洞或确定性功能错误**。架构与合并纪律明显优于一般 fork；问题集中在 2 个 P2（主线程阻塞、插件单测无 CI）与一组 P3 一致性/健壮性缺口。

> 后续进展：F1、F2、F4 已在提交 `7218cef` 修复（跳转改为 async + `spawn_blocking`、CI 新增 `bridge` job、scale/shake 补齐反序列化与加载归一化）。本报告的验证数字与结论保留为修复前的快照。

---

## 1. 验证结果（本轮在当前 HEAD 重新执行）

| 验证 | 命令 | 结果 |
|---|---|---|
| Node 锁定测试 | `node --test scripts/test-*.mjs` | ✅ 196 / 196 通过 |
| 前端类型检查 | `npx tsc --noEmit` | ✅ 0 错误 |
| 生产构建 | `npm run build` | ✅ 成功（2.39s） |
| Rust 库测试 | `cargo test --lib` | ✅ 260 通过 / 0 失败 / 2 ignored |
| 安装戳自检 | `node scripts/verify-installed-bridge.mjs --self-test` | ✅ 0/2/3 退出码全部符合预期 |

未覆盖：`orca-plugin/kurocat-bridge` 自身的 `kurocat.test.ts` / `worker.test.ts` 依赖 Orca 运行时（`orca/testing`），本机无法直接执行；Windows / Linux 专属路径未做运行时验证。

---

## 2. 架构与合并纪律

- 前端单门 `src/local/index.ts` 为浅 barrel、无副作用、无顶层 Tauri import；纯规则可在 Node 测试中直接加载。
- Rust 单门 `src-tauri/src/local/mod.rs`；上游热文件只保留 `LOCAL-FORK:` 单行挂接点，锁定测试按「标记预算 + 规则/调用点成对断言 + CRLF 检查」防止合并吞定制。
- 桥插件编译进二进制、启动时刷新到 app data，`write_if_changed` 避免无谓重载；wire 字段用 allow-list 而非展开对象。
- 安全面复核通过：原生命中区 clamp、会话键字符/长度白名单、跳转命令 `argv` 传参且 900ms kill+reap、CoreAudio FFI 缓冲区按 API size 分配、桥插件仅 loopback、隐私模式下 OBS companion 同步 `setPrivacyMode`。
- 未新增第三方依赖（仅版本号 5.2.3 → 5.2.4）。

---

## 3. 发现

### F1（P2）同步 Tauri 命令 `local_orca_jump` 会阻塞主线程最多 900ms

位置：[orca_jump.rs](file:///Users/rychuan/orca/workspaces/KuroCat/sockeye/src-tauri/src/local/orca_jump.rs#L185-L207)

`#[tauri::command] pub fn local_orca_jump` 是同步命令，内部 `run_orca` 在调用线程上执行 `rx.recv_timeout(900ms)`（[L159](file:///Users/rychuan/orca/workspaces/KuroCat/sockeye/src-tauri/src/local/orca_jump.rs#L150-L161)）。Tauri 中同步命令在事件循环线程执行；当 `orca` 首次启动/挂起时，一次气泡点击会让整个宠物 UI 卡住近 1 秒。这与文件头「Everything runs off the Tauri thread」（[L13](file:///Users/rychuan/orca/workspaces/KuroCat/sockeye/src-tauri/src/local/orca_jump.rs#L11-L15)）的声明直接矛盾——CLI 子进程确实在旁路线程，但**等待仍在 Tauri 线程**。

建议：把命令改为 `async fn` + `tauri::async_runtime::spawn_blocking`（或直接把 `recv_timeout` 改成异步等待），返回值结构不变。

### F2（P2）桥插件约 2k 行单测不在 CI

位置：[tests.yml](file:///Users/rychuan/orca/workspaces/KuroCat/sockeye/.github/workflows/tests.yml#L40-L95)

CI 只运行 `scripts/test-*.mjs`、`tsc`、`npm run build`、`cargo test --lib`，没有 `orca plugin test` 或对插件单测的等价执行。`kurocat.ts` / `worker.ts` 是气泡数据的主生产者（去重、节流、退避、renewal、expiry、workspace 回退都在这里），其测试目前只存在于本地且不会被任何流水线门禁。重构或上游 API 变化可以在 CI 全绿的情况下破坏气泡链路。

建议：在 CI 增加一个 Orca 插件测试 job（或至少把不依赖运行时的纯函数测试拆出、用 Node + 最小桩执行），让 `kurocat.test.ts` / `worker.test.ts` 进入门禁。

### F3（P3）媒体轮询无条件运行，不感知 `headphone_mode` / 暂停

位置：[media_activity.rs](file:///Users/rychuan/orca/workspaces/KuroCat/sockeye/src-tauri/src/local/media_activity.rs#L423-L444)、[lib.rs](file:///Users/rychuan/orca/workspaces/KuroCat/sockeye/src-tauri/src/lib.rs#L11327-L11334)、[main.ts](file:///Users/rychuan/orca/workspaces/KuroCat/sockeye/src/main.ts#L5787-L5797)

`spawn_poller` 在 macOS 上启动即永久 1.5s 轮询，不读取 `headphone_mode`，也不看暂停标志；前端 `attachMediaHeadphones` 同样在启动时无条件挂载。当模式为 `off`/`on` 时，唯一消费者 `shouldWearHeadphonesNow` 根本不会读取 `mediaActive`（[main.ts](file:///Users/rychuan/orca/workspaces/KuroCat/sockeye/src/main.ts#L2780-L2791)）。代价：静音时每 1.5s 一次 CoreAudio 属性读；只要有任意音频在播（即使耳机模式关闭），还会每 1.5s 枚举一次进程列表。`game_detect.rs` 文件头声称「仅 `auto` 时运行」，实际实现同样未按该文档门控，两者口径不一致。

建议：设置变化时启停轮询（`auto` 才运行），或在轮询循环内先读 `headphone_mode`/暂停标志再决定是否做设备与进程探测；同时修正 `game_detect.rs` 的过时注释。

### F4（P3）`anger_plate_scale` / `anger_plate_shake` 缺少防御性反序列化

位置：[config.rs](file:///Users/rychuan/orca/workspaces/KuroCat/sockeye/src-tauri/src/config.rs#L754-L764)、[config.rs](file:///Users/rychuan/orca/workspaces/KuroCat/sockeye/src-tauri/src/config.rs#L944-L953)

`anger_plate_hold_sec` 有专门的 `deserialize_anger_plate_hold_sec`，注释明确解释：手改出的 `null`/字符串会让整份 `settings.json` 解析失败，`load_settings` 随即回退 `AppSettings::default()`，静默清空窗口位置、品种等全部偏好（[L95-L113](file:///Users/rychuan/orca/workspaces/KuroCat/sockeye/src-tauri/src/config.rs#L95-L113)）。同属新增设置块的 `scale: f32`、`shake: u8` 只有 `#[serde(default)]`，没有同等防护，恰好留下注释想避免的整份重置路径。另外 Rust 加载时只 normalize 了 `hold_sec`，`scale` 的 0.8–1.4 clamp 仅在前端 `normalizeAngerPlateSettings` 发生。

建议：为 `scale`/`shake` 复用同样的 `Value` 反序列化 + 归一化（`scale` clamp 到 0.8–1.4，`shake` 只接受 0/1/2），并在 `load_settings` 里显式 normalize。

### F5（P3）两条 sub-agent 提示硬编码中文，绕过 locale

位置：[bubblePolicy.ts](file:///Users/rychuan/orca/workspaces/KuroCat/sockeye/src/local/bubblePolicy.ts#L301-L328)

`SUB_AGENT_HINT = '主 agent 等待子 agent…'`、`SUB_AGENT_NEEDS_YOU_HINT = '子 agent 等你确认…'` 在 `phaseHint` 中直接返回。`strings.ts` 已覆盖 9 个 locale，但这两条永远中文；en-US / ja-JP 等界面在 main/sub agent 相位冲突时会出现中文气泡。

建议：把两条文案移入 `strings.ts`（按 locale 回退 en-US），或让 `phaseHint` 返回 key、由调用处 `phaseHintText` 本地化。

### F6（P3）`signatureOf` 包含 `title`，但 wire 不发送 `title`

位置：[kurocat.ts](file:///Users/rychuan/orca/workspaces/KuroCat/sockeye/orca-plugin/kurocat-bridge/src/kurocat.ts#L822-L836)、[kurocat.ts](file:///Users/rychuan/orca/workspaces/KuroCat/sockeye/orca-plugin/kurocat-bridge/src/kurocat.ts#L311-L321)

`signatureOf` 注释说「the bubble shows that title」，因此把 `event.title` 计入签名；但 `wirePayloadOf` 是 allow-list，明确不发送 `title`/`surface`/`agent`，KuroCat 适配器也不读 title。结果是：Orca 因提示词改名时，状态未变却产生不同签名，触发一次字节完全相同的冗余 POST；同时注释会误导后续维护者。

建议：从 `signatureOf` 去掉 `title`（仅用于日志/剪贴板），或反转注释并说明为何接受这次冗余。

### F7（P3）`clearSession` 不取消 renewal，存在极窄的复活竞态

位置：[worker.ts](file:///Users/rychuan/orca/workspaces/KuroCat/sockeye/orca-plugin/kurocat-bridge/src/worker.ts#L392-L404)、[kurocat.ts](file:///Users/rychuan/orca/workspaces/KuroCat/sockeye/orca-plugin/kurocat-bridge/src/kurocat.ts#L758-L789)

`clearSession` 只 `cancelExpiry` + `tracked.delete` + `send(idle)`，未取消该 key 的 30s renewal。`send` 在 await 前同步认领 `lastSent`（[L912-L937](file:///Users/rychuan/orca/workspaces/KuroCat/sockeye/orca-plugin/kurocat-bridge/src/kurocat.ts#L912-L937)），因此绝大多数时序下 renewal 回调会因签名不匹配而退出。剩余窗口是：renewal 已通过检查并发出 HTTP、与紧随其后的 idle POST 在网络层乱序到达 KuroCat——迟到的 `working` renewal 可能在 idle 之后重新点亮气泡。概率极低，但这是一个可以零成本消除的竞态。

建议：给 `KurocatBridge` 暴露 `cancelSession(key)`（含 `cancelRenewal`），在 `clearSession` 开头调用；或给 session 引入代际号，renewal 发送时校验代际。

### F8（P3）字牌仅 3D 生效，且起床气/菜单 demo 会改变怒气时长

位置：[catEngine3d.ts](file:///Users/rychuan/orca/workspaces/KuroCat/sockeye/src/catEngine3d.ts#L8220-L8250)、[catEngine.ts](file:///Users/rychuan/orca/workspaces/KuroCat/sockeye/src/catEngine.ts#L4720-L4730)

- 2D / naiwa 引擎没有 `stepAngerPlate` 调用，字牌设置在这些皮肤下完全无效，但菜单未做说明或禁用。
- 起床气与菜单「生气」演示走 `this.isCross = true; this.crossSince = this.elapsed`（[L5788](file:///Users/rychuan/orca/workspaces/KuroCat/sockeye/src/catEngine3d.ts#L5780-L5795)、[L7785](file:///Users/rychuan/orca/workspaces/KuroCat/sockeye/src/catEngine3d.ts#L7778-L7795)），会同样触发字牌，并通过 `outburstOver(..., plateSec)` 把怒气持续从上游约 3.2s 改为字牌总时长（默认 3.48s）。这是可接受的设计，但 LOCAL_FORK.md 未记录该行为耦合。

建议：菜单在 2D 模式隐藏/禁用字牌设置，或在文档与设置描述中注明「仅 3D」；补一句起床气时长随字牌设置变化的说明。

### F9（Info / 低优先级观察）

- [orca.rs](file:///Users/rychuan/orca/workspaces/KuroCat/sockeye/src-tauri/src/orca.rs#L250-L259) 只校验 `ts` 存在且 >0，不 clamp 未来时间。异常 payload（时钟错误或恶意本地进程）给出极大的 `ts`，会让前端 `lastTs` 长期领先，从而丢弃该会话后续真实事件。建议把 `ts` clamp 到 `[now-24h, now+5min]`。
- [i18n.rs](file:///Users/rychuan/orca/workspaces/KuroCat/sockeye/src-tauri/src/i18n.rs#L168-L232) 的 `t()` 在 `auto` 模式下每次都 `spawn /usr/bin/defaults`。当前调用点仅限托盘菜单构建，量小；若未来在气泡热路径使用，需要缓存 locale。
- [angerPlate.ts](file:///Users/rychuan/orca/workspaces/KuroCat/sockeye/src/local/angerPlate.ts#L1988-L2035) 的 `plateScaleFit` / `measurePeakExtent` 每次调用为 `fx`/`fy` 分配两个小数组，与「零分配」注释不完全一致；只影响可见帧，可忽略。

---

## 4. 总体评价

- **架构**：单门导出、纯逻辑与 Tauri/wiring 分离、锁定测试按「规则 + 调用点」成对校验，是可持续合并的设计。
- **正确性**：本轮未发现确定性功能错误；pin/TTL、乱序容忍、去抖、OBS 合帧、点击命中与跳转的边界处理均有测试或明确约束。
- **安全性**：输入白名单、loopback 校验、无 shell、进程 kill+reap 均到位；未发现可利用面。
- **优先修复顺序**：F1（用户可感知卡顿）→ F2（回归门禁）→ F4（偏好被整份重置）→ F3/F5/F6/F7/F8（一致性与体验）。
