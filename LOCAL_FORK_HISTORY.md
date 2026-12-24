> 历史归档：完整保存 2026-12-24 压缩前的 LOCAL_FORK.md 原文；默认不需要阅读，仅查询历史演变时查阅。

# LOCAL_FORK — 本仓库相对上游 `qianyiai/KuroCat` 的定制清单

这里是 **rychuan/sockeye** 分支：上游 KuroCat 的桌面版 + 我们自己的 Orca 桥与气泡定制。

这份文档只有一个目的：**上游每发一版，都能把我们的东西合进来，而且不会被上游悄悄盖掉。**
每一条定制都写明它住在哪个文件、撞车时取谁的、哪条测试会替我们盯着。

上游：`https://github.com/qianyiai/KuroCat`（remote 名 `upstream`）
基线：`090dc0a`（上游 v5.2.3 发布 + 9 份 README 的收尾提交，即本分支上一次 merge 的来源）

---

## 一、定制清单与取舍表

「取舍」一列的含义：`ours` = 冲突时保留我们的整份/整行；`theirs` = 直接取上游，我们的改动不得回流；
`手合` = 两边语义都要，人工把我们的几行重新插进上游改写后的代码里。

**本地代码只住在 `src/local/` 与 `src-tauri/src/local/`**：两个入口（`src/local/index.ts`、
`src-tauri/src/local/mod.rs`）是唯一的路，上游热文件里只留标记过的调用点。新东西往这两个目录里放，
不要再往 `src/` 或 `src-tauri/src/` 根下加文件——`scripts/test-local-customizations.mjs` 会盯着这件事。

本地定制层的完整现状快照与遗留风险见 `AUDIT-local-fork.md`（审计基于 `93fb732`，F1–F6 的处理结果在它文末第 6 节）。

| # | 本地定制点 | 文件 | 上游撞车时 | 锁定测试 | 上游对应改动 |
| --- | --- | --- | --- | --- | --- |
| 1 | 气泡更小更矮：`.agent-bubble` 8.5px / `padding: 2px 6px` / `line-height: 1.18`（≤220px 再降到 8px / `2px 5px` / 1.15），`.agent-bubble-stack` `gap: 3px`，三个断点（基础、≤340px、≤220px）都单行不换行、不走 `line-clamp` | `src/local/overrides.css`（新文件，整份归我们）+ `src/main.ts` 里**唯一一行** `import './local/overrides.css';`（必须在 `import './pet.css';` 之后）。**这份样式只许 `src/main.ts` 一个入口导入**（见下面 1.1 与第 30 轮说明）：再被 `src/menuMain.ts` 之类导入一次，Rollup 就会抽出共享 CSS chunk，chunk 的 `<link>` 排到 `main.css` 之前，上游的 11.5px 反过来盖掉我们 | **ours** | `test-local-customizations.mjs` #1、#17 | 上游 Issue #150「Plan A」：`pet.css` 里 11.5px + 2~3 行 `-webkit-line-clamp`，并为窄窗口扩出透明气泡围裙。方向相反，保留我们的 |
| 2 | `pet.css` 保持上游原样（不许残留我们的 8.5px / `2px 6px` / `line-height: 1.18`，更早的 9.5px / `2px 7px` 同样不许回流） | `src/pet.css` | **theirs**（`git checkout <upstream> -- src/pet.css`） | #2 | 同上（Issue #150） |
| 3 | Orca 适配器：`parse_orca_agent_event`、`is_orca_agent_payload`、状态映射、TTL、默认文案、来源标签、会话 key、`ORCA_*_MAX_CHARS` 常量，以及它们的单元测试 | `src-tauri/src/orca.rs`（新文件，整份归我们）+ `src-tauri/src/lib.rs` 一行 `mod orca;` | **ours**（整份保留；`lib.rs` 只留 `mod orca;`） | #3 | 无对应——上游没有 Orca 适配器，但 `mcp.rs` 每版都要大改（5.2.2 单版 +908 行），所以这段代码必须离开 `mcp.rs` |
| 4 | `mcp.rs` 只剩挂接点：判断 payload 是不是 Orca 的 + 调 `orca::parse_orca_agent_event`（一个 `use`、一个 `if`、一个调用） | `src-tauri/src/mcp.rs` | **手合**（上游改写 `/agent/event` 那一段后，把这三行重新插回） | #3（`mcp.rs` 里 Orca 生产代码非注释行 ≤ 30） | 无对应（新功能） |
| 5 | 让位逻辑：`has_orca_agent_marker` / `in_orca_agent_environment`——在 Orca 里启动的 agent，KuroCat 自己的 `--hook` CLI 和 `--mcp` 入口静默让位给桥插件，避免双气泡 | `src-tauri/src/mcp.rs` | **手合**（故意不搬：它挂在 `run_hook_cli` / `handle_jsonrpc` 流程里，搬走反而扩大冲突面） | #3 | 无对应 |
| 6 | 桥插件落地：`ensure_orca_bridge_plugin`（把 `orca-plugin/kurocat-bridge` 的 manifest 与两个 TS 源用 `include_str!` 嵌进二进制、落到 app data）+ `get_orca_bridge_setup` 命令给菜单的复制按钮用；插件清单版本 **0.2.7**，仓库里的 `orca-plugin/kurocat-bridge/VERSION.lock` 把版本与整棵运行树（`orca-plugin.json` + `src/*.ts`，NUL 分隔）的 sha256 钉在一起，`node scripts/orca-bridge-stamp.mjs --write-lock` 写、`test-orca-bridge-install.mjs` 校验，装机副本的 `.install-stamp` 必须与它逐字节一致 | `src-tauri/src/mcp.rs`、`src-tauri/src/lib.rs`、`orca-plugin/kurocat-bridge/VERSION.lock` | **手合** | #6（manifest 存在且 `main` 指向真实文件）、`verify-installed-bridge.mjs --strict` | 无对应 |
| 7 | 只有我们用的界面文案（如菜单里「Orca 桥」按钮提示）不再进语言包，而是 `resolvedLocale` 取词的小函数，缺语言时中文/英文兜底 | `src/local/strings.ts`（新文件）+ 调用点 `src/main.ts`、`src/menuMain.ts`、`menu.html`（该 span 去掉了 `data-i18n`） | **ours** | #4 | 无对应；上游每版整片重写 `locales/*.json` |
| 8 | `locales/*.json` 一律与上游一致，一个我们自己的 key 都不放 | `locales/*.json`（9 个） | **theirs**（9 个文件全部 `git checkout <upstream> -- locales/`） | #4 | 上游每版全量改语言包 |
| 9 | 多气泡栈布局：`computeAgentBubbleStackLayout`、可见性与优先级、OBS 浏览器源里的对账与 clamp | `src/agentCompanion.ts`、`src/obsMain.ts`、`src/main.ts` | **手合** | `test-orca-bubble-priority.mjs`、`test-tall-accessory-bubble-stack.mjs` | 上游 Issue #150 改的是同一批选择器与锚点 |
| 10 | 气泡标签：Orca 的机器 handle（`term_<uuid>`、`structured-agent-session-…`、`structworker_…`）当作不透明 id，绝不直接显示 | `src/agentCompanionLabel.ts` | **手合**（上游 5.2.2 才引入这个文件，是我们的 5 行插进去） | `test-agent-companion-label.mjs` | 上游 5.2.2 新增 `agentCompanionLabel.ts` |
| 11 | 版本号：本地比官方多一个补丁号（当前 5.2.4 = 上游 5.2.3 + 1），三段 semver，三个文件一致，且绝不写成 `x.y.z.w` | `package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml` | **手合**（合上游后按「上游版本 +1 补丁」重写这三个） | #5 | 上游每版改这三个 |
| 12 | 锁定文件 | `package-lock.json`、`src-tauri/Cargo.lock` | **theirs 后重生成**（`npm install` / `cargo build`），永远不要手合 | #5（版本一致性间接覆盖） | 上游每版改 |
| 13 | 本地签名身份：`macOS.signingIdentity` = `Apple Development: 283957594@qq.com (CZW2ZSC4ZM)`，让辅助功能/输入监控授权在每次重装后仍然有效 | `src-tauri/tauri.conf.json` | **ours**（上游删了这行就补回） | — （`codesign -d -r-` 人工核对） | 上游可能重写 `bundle.macOS` 这一节 |
| 14 | Fork 说明文档 | `README.md`（Orca 一节）、本文件、`orca-plugin/kurocat-bridge/README.md`、**`LOCAL_AGENTS.md`（本地新增：六个 agent 的角色、需求路由与流程，见该文件——不并入 README，不参与上游合并）** | **两边都留**：`git checkout --merge -- README.md` 后保留双方章节；仅当上游把我们的 Orca 一节重排到无法共存时，才取 `theirs` 再把该节按新结构补回 | — | 上游天天改 README |
| 15 | 猫的脾气体感：打字变快多少才翻脸、生气多久、多久后能再气 —— 三档预设（mellow / standard / sensitive），当前跑 **sensitive**（门槛 5 键/秒、阈值 0.45、连击 3 键、冷却 5 秒）；**字牌开着时「生气多久」由字牌时长决定**，`outburstCapSec` / `outburstEarlySec` 只在字牌关掉时生效（第 31 轮，见第 23 项末节） | `src/local/grumpy.ts`（新文件，整份归我们）+ `src/catEngine.ts`、`src/catEngine3D.ts` 各两处 `LOCAL-FORK:` 取值调用 | **ours**（两个引擎里那两块怒气逻辑整体保留我们的；上游若重写这块，按标记位置重放） | `scripts/test-local-grumpy-policy.mjs`、`test-local-customizations.mjs` #8 | 上游把 8.5 CPS / 0.62 阈值 / 8 秒冷却写死在两个引擎里 |
| 16 | 耳机 `auto` 改语义：不是「打游戏才戴」，而是**有音频在播就戴**。按「播放器进程是否在出声」判定：CoreAudio 进程列表 + `kAudioProcessPropertyIsRunningOutput`，配合 `PLAYER_PATHS` 白名单（Music/Spotify/网易云/QQ音乐/VLC/IINA/主流浏览器），1.5s 轮询、只在变化时发 `kuro-media-active`；前端 2 秒去抖才戴、6 秒静默才摘；游戏/手柄仍然算。**不要用设备级 `DeviceIsRunningSomewhere`**（本机 Lark Helper 与 FineTune 常驻占着设备，该值恒为 1）；也不要指望私有 MediaRemote（只答 Apple 签名调用方）。新增播放器只需在白名单加一行路径 | `src-tauri/src/local/media_activity.rs`（新文件）+ `src/local/media.ts`（新文件，去抖规则）+ `src/local/mediaWiring.ts`（新文件：订阅 `kuro-media-active` + 启动拉一次 + 去抖闸门合成一个 `attachMediaHeadphones`）+ `src/local/strings.ts` 的 `媒体自动` 标签；调用点：`lib.rs`、`main.ts`、`menuMain.ts` 各一处标记 | **ours** | `scripts/test-local-media-policy.mjs`、`test-local-customizations.mjs` #10 | 上游 `auto` 只判断 `gameActive \|\| gamepadActive`；标签写死「🎮 游戏自动」 |
| 17 | 更新检查：本地比官方多一个补丁号不能被判成「有新版」 | `src-tauri/src/updater.rs`（断言） | **手合** | `cargo test --lib` | 上游每版改 `updater.rs` |
| 18 | 生成物/构建卫生：`src-tauri/gen/schemas/macOS-schema.json` 等 | `src-tauri/gen/…` | **theirs / 重生成**（`cargo build` 会重写） | — | 上游每次 schema 变更 |
| 17 | 气泡悬停全文 + 点击跳转：8.5px 单行必被截断，`title` 承载全文；点击用 `orca terminal switch` 拉起终端会话，聊天气泡（CLI 还不能切）退化为复制标签。只为气泡本身恢复 `pointer-events: auto`，猫身上仍是穿透 | `src/local/bubbleUi.ts`（新文件，整份归我们）+ `src-tauri/src/local/bubble_hit.rs`（新文件：气泡堆的命中框）+ `src-tauri/src/local/orca_jump.rs`（新文件：跳转命令）+ `src/local/overrides.css`（`pointer-events: auto` / `cursor` / 点击回执环）；调用点：`main.ts` 两处标记（`attachBubbleStack`、`reportBubbleHitRect`）+ import 行、`lib.rs` 两处标记（穿透判定里的 `cursor_over`、`invoke_handler`）+ `mod local;`、`agentCompanion.ts` 渲染循环里写 `title` + `dataset.jumpKey` | **手合**（上游重写 `renderGroupedBubbles` 后把这两行重新插回） | `test-local-bubble-features.mjs` #1 | 无对应（新功能） |
| 18 | 长任务耗时 `Bash 中… · 2m`、主/子 agent 文案 `主 agent 等待子 agent…`、同 workspace 折叠成 `+N`（每个 workspace 3 个） | `src/local/bubblePolicy.ts`（`PhaseClock`、`bubbleText`、`phaseHint`、`selectVisiblePills`、`BUBBLE_TONE_PRIORITY`、钉住气泡的兜底上限 `PINNED_TTL_MS`：30 分钟且随每次重报续期，与桥端 `PINNED_SAFETY_TTL_MS` 是同一个数，`test-local-bubble-features.mjs` #2b 锁住）；调用点：`agentCompanion.ts`（`bubbleText`、`phaseHintText`、`selectVisiblePills`、`createPhaseTicker` 与两个聚合钩子 `localGuardEvent` / `localAfterBubbleShown`，见下面第 20 项的标记预算；`phaseClock.enter` 等规则本体在 `src/local/companionWiring.ts`）、`mcp.rs` 的 `main_agent_state` 字段、`orca.rs` 的 `orca_main_agent_state`、桥插件 `kurocat.ts` 转发 `mainAgentState` | **手合**（`main_agent_state` 是 `AgentCompanionEvent` 尾部的一个字段，上游改了结构就把它补回） | `test-local-bubble-features.mjs` #2–#4 | 无对应（新功能） |
| 19 | OBS `agentEvent` 合帧：100ms 窗口只发最后一条，OBS 关着时零开销 | `src-tauri/src/local/obs_gate.rs`（新文件，整份归我们）+ `src-tauri/src/obs.rs` 里唯一的 `has_clients()` 探针；调用点：`lib.rs` 一行 `local::obs_gate::emit_agent_event(&raw)` | **手合** | `test-local-bubble-features.mjs` #5 | 上游每次改 `start_http_mcp_server` 的事件回调，把那行重新插回 |
| 20 | `LOCAL-FORK:` 标记预算（合并时的重放清单）：总数 **22**（曾经 32），`agentCompanion.ts` ≤ 4、`main.ts` ≤ 6、`lib.rs` ≤ 5、`catEngine.ts` ≤ 2、`catEngine3d.ts` ≤ 2、`menuMain.ts` ≤ 1、`mcp.rs` ≤ 1、`obs.rs` ≤ 1、`obsMain.ts` ≤ 2（当前 0） | 上游热文件里的注释；我们自己的目录里一个都没有 | **手合**（超预算说明新逻辑该搬进我们自己的文件，不是继续往上堆；掉到 0 说明调用点被上游吃掉了）。**22 只数 `src/` 与 `src-tauri/src/` 里那 9 个上游热文件**：`menu.html` 里第 27 轮新增的那 1 个块不在预算内，`grep -rn 'LOCAL-FORK:' src src-tauri/src \| wc -l` 仍然是 22 | `test-local-customizations.mjs` #7 | — |
| 21 | 只用我们自己的样式：气泡的悬停/点击回执不新增上游选择器，全在 `src/local/overrides.css`（菜单窗口那一份是独立的 `src/local/menu-overrides.css`，只由 `src/menuMain.ts` 导入，里面**不复制**气泡规则） | `src/local/overrides.css`、`src/local/menu-overrides.css` | **ours** | #1、#17、`test-local-bubble-features.mjs` #1 | — |
| 22 | **locale 语义分歧**（MERGE_PLAYBOOK 指出的账本缺口）：`locale_base` / `is_locale_unset` / `LocaleProbe` 三个判定 + 重构后的 `resolve_locale_tag`——显式 env 优先、剥掉 `.UTF-8`/`@euro` 后缀、macOS 上回落 `AppleLocale`，只为修「`C.UTF-8` 被当成英文」（9ce1bf0） | `src-tauri/src/i18n.rs`（**上游也会改的共享文件**，不是我们的目录） | **手合**（保留 `locale_base` / `is_locale_unset` / `LocaleProbe` 语义；上游若重构 `resolve_locale_tag`，用 shim 把新接口映射到这三个判定，别丢它们） | `scripts/test-compat-surface.mjs`「i18n semantics」 | 上游每版整片重写 `locales/*.json`；`i18n.rs` 偶发改动（本轮 #275 未碰） |
| 23 | **生气字牌**：猫翻脸时在键盘右上角掸出字牌——逐字抖动 + 单遍硬描边 + 4× 超采样。**现状（第 36–38 轮）**：**五句文案轮换**（`ANGER_PLATE_TEXTS` 只有 `zh-CN` / `zh-TW` / `ja-JP` / `en-US` 四个语言键，每键 5 句；其余语言由 `pickValue` 回落到 `zh-CN` 或 `en-US`），`ANGER_PLATE_TINTS` 给每句一套配色，同一次生气期间文案与配色都不变；字牌画在**盖住引擎画布的 2D 覆盖层**上，按屏幕原生 DPR 分配，**每句文案各烘焙一次**（池最多 8 句，空闲时逐句预热），之后只改变换与不透明度；空闲时段按「一条文案一个切片」预热，**显示期间不预热**，宿主（引擎画布）被替换后旧覆盖层在**下一次 3D 帧**才被回收，停在 2D 模式时元素留在 DOM，但覆盖层表对挂载点只持弱引用（第 38 轮），旧文案池可立即被 GC 回收（5 句约 3.8 MB，池上限 8 句约 6.1 MB）。外观参数全在 `ANGER_PLATE_*` 常量表里，**字体是 Hiragino Sans**（`ANGER_PLATE_FONT_FAMILY` 一处改完；Toppan 第 25 轮试过、WKWebView 看不见 `AssetsV2` 里的下载字体，已评估并搁置）。**第 27 轮起可在菜单里配**：开关 / 尺寸倍率（0.8–1.4，1.0 = 跟随宠物缩放）/ 强度三档；**第 29 轮起还有「持续」三档**（2 / 3 / 5 秒，默认 3），四项都是 `AppSettings` 字段（见下）。**第 40–42 轮起文案与六色可配**：默认值只住在 `src/local/angerPlateContent.ts`（`ANGER_PLATE_TEXTS` 4 键×5 句、`ANGER_PLATE_TINTS` 五套、共享 `ANGER_PLATE_EDGE`；第 6–8 行按 `index % 5` 循环五色，不发明新颜色）；Rust `AppSettings.anger_plate_content` 只存用户显式保存的 `{version, linesByLocale}`，缺省 = v1 + 空 map，Rust 没有第二份默认文案/颜色；菜单的 `#anger-plate-content-editor`（`menu.html` 现有那**一个** `LOCAL-FORK:` 块内）是**显式保存的草稿**：每语言 3–8 行、每行 1–16 个 Unicode 码位 + 六个颜色字段（UI 只给五套预设：chip 打开一个挂在 `document.body` 上的 `position: fixed` listbox 下拉，`pointerdown` 捕获关外部、滚动只重定位不关闭，预设名是四字「素白紫焰/赤红烈炎/流金炽光/翠绿疾风/冰蓝雷击」，数据模型仍存六色；行号 ①…⑧，删除/添加/保存/还原都是图标按钮，删除键无背景但点击区 ≥24px，标题与语言提示收进 tooltip），只编辑当前语言，未保存草稿按语言保留、`syncUI` 不覆盖 dirty 或聚焦中的草稿且内容没变时不重建行（颜色面板的 `<details>` 展开态保留），保存等待期间 `kuro-settings` 推送不覆盖内容视图、成功后在服务端返回值上重画，保存以最新 `linesByLocale` 为底只替换当前语言（不浅合并丢语言），整组还原清空覆盖；运行时 `contentRevision` 只在内容块变化时前进，`step`/`warm`/`bake` 三条池读取前先比 revision（可见的字牌锁行不重烘），旧 idle 回调作废。已知限制：单行普通文本（非 grapheme）、只编辑当前语言、只整组还原、保存时只校验码位/HEX/行数，不做真实排版溢出测量。外观调参、mip 实验、烘焙时机与文案池的历史细节见下方第 22–36 轮小节。**第 68 轮起字牌的边缘还有电弧**：`src/local/angerPlateFxArc.ts`（整份归我们），第 70 轮按 owner 决定改用原型原配色 `Ra` 六色，详见下方「第 68 / 70 轮」小节 | `src/local/angerPlate.ts`（新文件，整份归我们）+ `src/local/angerPlateContent.ts`（第 40 轮：唯一默认值源）+ `src/local/angerPlateEditor.ts`（第 42 轮：草稿模型 + 菜单控制器）+ `src/local/angerPlateWiring.ts`（新文件：`kuro-settings` 订阅 + 启动拉一次）+ `src-tauri/src/config.rs` 的 `anger_plate_content` 覆盖结构（第 40 轮）+ `menu.html` 的 `#anger-plate-content-editor` / `#anger-plate-line-template`（第 42 轮，仍在原来那一个标记块内）+ `src/local/strings.ts` 的 `angerPlateText`（`ANGER_PLATE_TEXTS` 只有 `zh-CN` / `zh-TW` / `ja-JP` / `en-US` 四个语言键，每键 5 句，其余语言回落到 `zh-CN` 或 `en-US`）与 `angerPlateLabel`（「生气字牌/尺寸/强度/低中高」，9 语言）+ `src/local/index.ts` 的 re-export 块；调用点：`src/catEngine3d.ts` 里**复用第 15 项那个** `LOCAL-FORK: every number below comes from src/local/grumpy.ts.` 块内的 `stepAngerPlate(...)`（**仍然是同一行**：第 8 个实参是 `this.plateLevel.level`，第 9 个是每帧事实 `this.plateRun`（`typing/available/active/ended`，同一对象原地改写）；等级状态 `this.plateLevel` 由 `src/local/angerLevel.ts` 建模；设置仍走模块状态），**不新增 `LOCAL-FORK:` 标记**。等级模型（`angerLevel.ts`：`level/points/lastRealKeyAt`、20/50/100 阈值、20/15/50÷3 每秒（累计 1/3/6 秒）、`runGapSec` 冻结）是「跟随怒气」的唯一实现；第 83 轮起打字期间 `advancePlate` 把剩余 hold 补满；第 87 轮起主规则改为 **2 秒无真实按键即清零并让字牌提前淡出**（跳过剩余 hold，fade 结束清零仅作兜底），同一个升入 LV1 的边沿触发 `isCross`（不受 cooldown 限制，`annoy` 不再触发；起床气仍直接生气）。第 93 轮起 badge 的几何不再允许因碰撞静默隐藏：依次尝试主牌左侧 → 下方 → 上方（先 0.72H 猫眼界内，再退到仅保证窗口内），都不行就缩到三档（88×30 / 64×22 / 44×16）并落到四个窗口角中重叠最少的一个（重叠面积可量化，200×160 也有 44×16）；0.72H 只作猫眼优先，窗口包含优先于它，主牌仍绝不移动。第 95 轮起 LV badge 并入主字牌组件（路线乙）：badge 仍是独立小 bake，但在主牌同一个 ctx 变换里绘制，共用 pop/shake/rotate/opacity；位置「主牌上一行、右对齐、gap 6px」，字号按 owner 2026-12-23 重新确认为主牌的 **0.80 倍**（空间不足再按 0.70/0.60 降级，绝不隐藏）；第 98 轮按 owner 要求改回跟随主牌墨迹右沿，并让盒子上下零间隙，文案改为 `Lv.1 / Lv.2 / Lv.3 MAX`；第 99 轮改为**按 bake 的实际 alpha 字墨**贴合：主牌/badge 各自在 bake 后扫描 alpha>8 的 `paintTop/paintBottom`，绘制时让 `badgePaintBottom = platePaintTop + rimOverlap`：`rimOverlap = (主牌实际字号 + badge 实际字号) × glowBandFactor × 宿主缩放`，重叠程度常量为 1，使两圈彩色外圈完全重叠、内沿和深色轮廓线相接（第 105 轮，owner 2026-12-23；常量为 0 时退回旧的 `badgePaintBottom = platePaintTop` 外圈相接），`layout.ink` 继续只服务 fit 与电弧 union，横向仍对齐主牌墨迹右沿，颜色取当前行 tint，宽高由实际字号/墨迹决定；电弧包络与中心改为主牌+badge 的并集；空间不足先平移整组、再只把 badge 按 0.70/0.60 降级，绝不隐藏；几何在 `src/local/angerPlateBadge.ts`。旧的固定左侧 88×30 / 独立 pop / 分级抖动全部删除。第 94 轮起「持续」改名「蓄力时长」：T∈{2,3,5} 只决定 LV1，LV2=T+2、LV3=T+5；`rates=[20/T,15,50/3]`；条数改 12/16/20（池 20），删除 `min(level, 手动+1)` 与 `H<60` 小尺寸 12 条封顶；「强度」「跟随怒气」两行 UI 删除，`anger_plate_shake/follow_anger` 仅作兼容字段保留、运行时不再读取；停手残留按 T（无字牌仍 2 秒兜底）。第 92 轮起 badge 重做为 88×30 显示 / 384×128 bake、主牌同族 **normal 900**（`plateBadgeFont`，skew 0、逐字 ≤1°）与完整赤红烈炎，升级 200ms 1.00→1.12→1.00，稳定期按等级轻抖（LV1 0.4px/0.25° … LV3 1.0px/0.65°，确定性）；位置仍固定左侧中间，右界随 88 宽改为 104。运行时：可见帧对当前 label 同步补烘（idle 永不回调也能显示）、calm 检测 badge off→on 且 warm=done 时重新排队、`setAngerPlateDebug(true)` 打开一次性的 `[anger-badge]` 日志。第 90 轮起 2D（`src/catEngine.ts`）也共享同一套 `angerLevel*` 纯函数（真实键/tick/LV1 上升沿/点尾巴/2 秒同步），只做 ms→s 换算，**不复制任何判定**；2D 不创建字牌/badge/电弧，不调 `stepAngerPlate`，`outburstOver` 保持默认 `plateSec=0`（cap/early 收尾，与 3D 开字牌的有意差异）。第 89 轮起字牌时长只有一个来源：`AngerPlateRunFacts.plateSec`（可见帧 = pop+hold+holdBonus+fade，淡出结束帧 = 真实经过秒数），引擎读它交给 `outburstOver`，提前淡出与生气同帧结束；`releaseBakes` 在任何画布归零前先清 `outgoingSource/transitionAt`，交叉淡化中重烘不会画 0×0。第 105 轮起点尾巴（`triggerTailPokeDemo`）恢复**每 3 下升一级**（第 3/6/9 下到 LV1/LV2/LV3 MAX），并用 `ANGER_LEVEL_TAIL_RESET_SEC = 6` 的独立活动窗修复慢点卡在 LV1：最后一次活动是点尾巴时，间隔小于 6 秒保留计数和等级，满 6 秒清零；任何真实按键立即切回原有 2 秒打字规则，两个引擎仍共用 `angerLevelTailPoke` / `angerLevelTailSync`，不再直接 `triggerCrossDemo`；LV1 那一下由 `angerLevelWantsOutburst` 自动出牌。第 84 轮起 `angerPlateFxArc.ts` 的 `ensureArcThrough` 在末代边界进入 500ms 内时按 64 代扩容续排（旧时间线逐值不变），电弧不会在续命末期冻结；`plateOpacity` 把主牌 fade 乘进电弧 alpha。旧的 `annoy → bonus` 映射已删除+ `src/main.ts` 启动那个已标记的 `Promise.all` 里一行 `attachAngerPlateSettings(),` + `src/obsMain.ts` 一行同名调用（**无标记**，因为标记总数必须保持 22；合并后 `grep -rn attachAngerPlateSettings src` 应为 2 处，`test-local-customizations.mjs` 第 12 条盯着它） | **ours**（字牌整份保留；合并后只要那**一行调用**还在生气块里，功能就完整——所以 `catEngine3d.ts` **不新增标记**，总数仍是 22） | `scripts/test-local-anger-plate.mjs`（排版/图层顺序/生命周期/三档持续的总时长与钳制/显示中改设置/提示文案/投影表/不重烘焙/开关/倍率映射/钳制/五句文案与配色/预热撞显示/覆盖层回收/内容编辑竞态/旧预热作废/同文案异色/整组还原/边缘电弧的参数与六色/LV0–3 条数与时间累积/字牌续命/2 秒清零提前淡出/等级触发/点尾巴每下一级/电弧续排/升级换行/等级 badge/同帧收尾与重烘淡化安全/2D 共享等级/badge 可见帧补烘与 88×30 视觉/小窗口绝不隐藏/蓄力时长与 12/16/20 强度/badge 并入组件（第 68 / 70 / 82 / 83 / 84 / 85 / 87 / 88 / 89 / 90 / 92 / 93 / 94 / 95 / 96 / 97 / 98 轮，见下方小节））、`scripts/test-local-anger-plate-content.mjs`（6 项：默认等价/6–8 行循环五色/locale 回落/校验）、`scripts/test-local-anger-plate-editor.mjs`（5 项：不浅合并/trim/默认与覆盖草稿/还原/校验契约）、`test-local-customizations.mjs` #11（调用点还在标记块里、只出现一次、落在隐私守卫内）与 #12（菜单插入点 + 设置字段 + 持续三档按钮 + `menuMain.ts` 标记数仍为 1 + 两个挂接点 + 文案不在语言包里） | 无对应（新功能）。上游每版重写 `catEngine3d.ts` 的生气块，`grumpyParams()` 那一行和这一行要一起补回 |

### 第 23 项的菜单插入点与合并规则（第 27 轮补）

`menu.html` **是上游热文件**，字牌那组控件是整段插入的，合并时**取上游 + 把这一段重新插回**：

- **位置**：`data-collapse-card="emotions"`（标题「表情互动」）那张卡里，`.emotion-grid` 六宫格之后、
  `id="sw-emotion-hotkeys"`（表情快捷键开关）之前；`menu.html` 里只有一处 `LOCAL-FORK:` 注释块标了这一段
  （`grep -n 'LOCAL-FORK' menu.html` → 1 处）。
- **为什么是这张卡**：它本来就在演示 `data-emotion="angry"`（生气），字牌就是生气的表现形式；点一下
  「生气」当场就能看到字牌，不必真去猛敲键盘。
- **DOM**（`toggle-row sub-toggle-row` + `setting-row` + `scale-slider` + `seg-control seg-3` 全是**现有**
  class，**没有新增上游选择器**；第 28 轮的两条覆盖只在 `src/local/overrides.css` 里）：
  开关 `data-action="toggle-anger-plate"` / 滑杆 `#anger-plate-scale`（0.8–1.4，
  step 0.05）/ 三档 `data-angershake="0|1|2"` / **三档 `data-angerhold="2|3|5"`**（第 29 轮，紧跟在
  强度那一行下面，复用同一个 `seg-control seg-3`）。
- **文案不进语言包**：`menu.html` 里只有 `data-anger-plate-text="title|scale|shake|hold|arcs|badge|followAnger|position|reset|clamped|low|mid|high|s2|s3|s5"` 空占位，
  `src/menuMain.ts` 用 `src/local/strings.ts` 的 `angerPlateLabel()` 填（和「Orca 桥」那个 span 同一个做法）。
- **三行说明走 `title`（第 28/29 轮补）**：`title` 属性没法用 `data-i18n`，所以三个 `.setting-label` 多一个
  `data-anger-plate-hint="scale|shake|hold"`，同一次填充里由 `src/local/strings.ts` 的 `angerPlateHint()` 写进
  `title`（zh-CN 是 owner 的原话，zh-TW / en-US 是译文，其余语言回落 en-US）。文案同样不进语言包。
  `hold` 那条是**按档位算出来的**（`angerPlateHint(key, locale, holdSec)`，弹入/淡出/总时长三个数字都取自
  `ANGER_PLATE_TIMING`）：3 秒档读作「停留 3 秒；加上弹入 0.22s 与淡出 0.26s，总 3.48 秒」——
  不能让 owner 把「持续 3 秒」当成总时长。
- **标签被省略号压掉（第 28 轮修）**：上游 `.setting-label` 是 `flex-shrink: 1` + `min-width: 0` +
  `text-overflow: ellipsis`，而这一行的滑杆是 `width: 100%`，于是「尺寸」被压成「尺..」。修法在
  `src/local/overrides.css` 里（`#anger-plate-block .setting-label { flex: 0 0 auto }`，id 选择器压过上游的
  单类选择器），并且**由 `src/menuMain.ts` 引入这份样式**——菜单窗口只加载 `style.css`，不加载 `pet.css`/`main.ts`，
  所以这一行 import 是第 28 轮的合并要点（丢了就等于没修）。

  **第 30 轮把这条例外搬到 `src/local/menu-overrides.css`**：它原先住在 `src/local/overrides.css`，而那份样式同时被
  `src/menuMain.ts` 和 `src/main.ts` 导入 → Rollup 抽出共享 chunk → `dist/index.html` 里我们的样式排在
  `main-*.css`（上游 `pet.css`）**之前**，于是 8.5px 的气泡被上游 11.5px 盖掉（owner 报的「气泡字变大了一档」）。
  现在规则是**一份 local 样式只准有一个入口**：气泡/OBS 在 `overrides.css` ← `main.ts`，菜单这两条在
  `menu-overrides.css` ← `menuMain.ts`。合并要点因此是这一行 `import './local/menu-overrides.css';`
  （`scripts/test-local-customizations.mjs` #2 会盯着入口矩阵，改回共享导入立刻变红）。

### 第 31 轮：一个字牌时长同时决定字牌和生气

owner 的原话：「让生气表情和字牌的时间一致」。改动前字牌 2.48 / 3.48 / 5.48 秒，生气却由
`outburstOver()` 自己算（`sensitive` 档最早 2.6 秒提前结束、上限 3.5 秒），两边对不上。现在：

- **`stepAngerPlate(...)` 的返回值就是这一次字牌的时长**（`popMs + holdMs + fadeMs`，取自
  `PlateClock.timing` 里这一趟锁定的表；开关关掉时返回 **0**）。这是 angerPlate 模块对外的**唯一**
  查询：`catEngine3d.ts` 里那行调用只多了 `const plateSec = `，**不新增标记**，引擎里也不重算任何时长。
- **`outburstOver(age, anger, params, plateSec)`**：`plateSec > 0` 时**字牌优先级最高**——生气结束时刻
  就是 `plateSec` 那一刻，既不提前（提前结束判定被推迟），也不延后（cap 让位，**不是** `max(cap, 字牌)`：
  2 秒档下那样会留下整整一秒「没字牌还在生气」）。`plateSec = 0`（默认值）时逐字等于改动前的
  `cap || (early && 低怒气)`，`scripts/test-local-grumpy-policy.mjs` 用固定的 age/anger 网格对拍。
- 收尾动作没变（`isCross = false`、`annoy = 0`、`crossCooldownUntil = t + cooldownSec`），只是时间点
  跟着字牌。隐私 / 睡觉 / 被拎起来 / naiwa 那条守卫照旧——那段根本不跑，`isCross` 在 else 里清掉，
  stale 兜底（400 ms）照旧摘牌，摘掉后生气按原逻辑收尾。
- **冷却没动**：`sensitive` 5 秒。所以「持续 = 5 秒」时一次生气 5.48 秒 + 5 秒冷却 ⇒ 最早约 10.5 秒
  才有第二条生气。

- **中途打开开关**：那一次的生气照旧按 `outburstCapSec` / `outburstEarlySec` 结束，字牌不上场——第一次调用
  只记住 `crossSince`（`PlateClock` 从第 22 轮就是这个规矩），所以返回 `0`，下一次生气起两者才一致。

锁定测试：`test-local-grumpy-policy.mjs` 的「plate up」三条 + 关开关对拍；
`test-local-anger-plate.mjs` 第 12 节四条（三档逐帧对齐 / 显示中改小「持续」/ 关开关 / 中途打开开关），
用的是**真的** `stepAngerPlate` 加一个按 `catEngine3d` 顺序写的小循环。

### 第 33 轮：字牌观感的四项调整（第一批）

owner 问「字牌的效果还有什么优化空间」，从八项建议里先做这四项；其余四项（烘焙预热、按文案缓存、
原生像素比覆盖层等）排在后面，等 owner 看过这批的实际画面再继续。**下面的「效果」都是读代码的
推断，②③④ 尤其要 owner 看画面定夺。**

1. **纯色填充不再叠白色高光**（`drawPlate` 第 6 步）。高光是一层 28% 不透明度的白色字，向上偏
   0.05 × 字号。填充是纯白时它在字内部等于没画，唯一的落点是每个字左上角的硬边和描边内侧——
   把第 24 轮刚加硬的那道边冲淡。现在 `fillMode === 'solid'` 直接跳过；`gradient` 模式保留高光。

2. **贴图采样**（`ANGER_PLATE_SAMPLING`，实验项）。
   - 贴图宽 640，而 owner 这台机器上面片只有约 131 设备像素宽：每个屏幕像素背后约 24 个纹素，原先
     GPU 只取其中 4 个（双线性、无 mip），细边时断时续，加上字牌每帧都在抖，边缘会「爬」。
   - 现在开了 mip 链 + 三线性过滤。**代价是变软**：比一个屏幕像素还细的硬边会被平均成一个色调。
     若觉得「糊」，把 `ANGER_PLATE_SAMPLING.mipmaps` 改回 `false` 即可（一行，测试按常量断言，两种取值都通过）。
   - 不属于口味、不随开关变的部分：贴图按**预乘 alpha** 上传，并用 `ONE / ONE_MINUS_SRC_ALPHA` 混合。
     原先透明处是黑色，过滤直通 alpha 时会把黑色带进边缘，形成一圈偏暗的毛边；预乘后权重才正确，
     mip 链的平均也才干净。副作用：淡出改在线性光下混合，淡到一半时比原先亮，像是多停了一拍。
   - 640 × 200 不是 2 的幂，只有 WebGL 2 能带 mip；Linux/Kylin 构建用的 three 0.162（WebGL 1 回退）不开。
     需要较新构建号：本地 tag 已到 `local/5.2.4-32`（合并上游的那次构建），所以这轮是 **33**。

3. **淡出改为先慢后快**：不透明度从线性改成 `1 − t²`（走到四分之一处还有 94%，一半处 75%）。
   时长仍是 260 ms，缩放仍然冻结——缩小的字牌读起来像「改主意了」，这是早先否掉的方向。

4. **入场抖动**：
   - 包络从线性改成 `(1 − t)²`：原先 300 ms 时还剩一半振幅，大半段窗口是轻微发颤；现在开场全力、
     300 ms 时剩四分之一。
   - 前 100 ms 叠一段「碰撞颤动」（`ANGER_PLATE_SHAKE_BURST`）：三条轴都是纯正弦，而正弦都从 0 起，
     所以落点那一帧反而最安静。现在前 100 ms 是 60% 噪声 + 40% 正弦，之后回到第 22 轮的样子。
     噪声是年龄的纯函数（时间格哈希），没有 `Math.random`，每帧不分配，同一帧两次求值结果相同。
   - 三条轴都不超过包络，所以 `plateScaleFit` 的峰值测量与「墨迹不出框」照旧。

5. **菜单如实显示被钳制后的尺寸**。滑块能拉到 1.4×，owner 的窗口实际只放得下约 1.25×；钳制
   （`plateScaleFit.clamped`）只在宠物窗口、字牌可见时量得出来，原先没有任何地方读它，拉过头时
   滑块在动、画面不变。
   - `angerPlate.ts`：`onAngerPlateFit(listener)`，每次生气的第一个可见帧回调一次，生气途中答案变了
     （resize、改了滑块值）再回调；字牌一收起，下一次生气会重新汇报同一个答案，这样「猫安静时才打开菜单」
     也能在下一次生气时拿到结论。回调收到的是模块内部的暂存对象，用的时候要把数字抄走。
   - `angerPlateWiring.ts`：把答案经 Tauri 事件 `kuro-anger-plate-fit` 发给菜单；宠物窗口一 resize 就发
     `null` 撤回旧答案（那是另一个窗口尺寸下的结论）。
   - `menuMain.ts`：读数（`1.40×` 那个小标签）在「被钳制、且测量时的滑块值等于当前值」时改显示实际
     尺寸（如 `1.25×`），变红，悬停提示写明两个数字（`angerPlateClampedHint`，zh-CN / zh-TW / en-US，
     其余回退 en-US）。拖到别的值，读数照旧跟着滑块。
   - 新挂载的第一次生气会回报两次（第一帧按初始版式量，第二帧按烘焙后的真实版式量），菜单取最后一条。

锁定测试：`test-local-anger-plate.mjs` 新增四条（纯色无高光 / 渐变保留高光、抖动包络与颤动、
`onAngerPlateFit` 的「按变化回报」、钳制提示三语），并同步改了原先锁定线性淡出、`steps + 2` 次填充、
`generateMipmaps === false` 的几处断言；`test-local-customizations.mjs` 17 条不变。

### 第 34 轮：烘焙挪出「第一次生气那一帧」（第二批 ⑤）

**这一轮不动任何像素**，只改烘焙发生的时刻，外加一处让烘焙本身变快的顺序调整。下面的数字都是实测
（方法见本节末尾），不是读代码的推断；但实测用的是独立的基准页，不是宠物应用本身。

**量出来的问题**（WKWebView，即 macOS 版宠物窗口用的引擎；owner 的 640 × 200 烘焙尺寸）：

- 改动前：第一次生气那一帧耗时 48–56 ms，而普通帧约 1 ms——按 60 Hz 算要掉 3 帧，而且正好落在猫翻脸的
  那一刻。即使字体已经热过，这一帧也要 19–22 ms。
- 无头 Chrome 只能当作 Windows 版引擎的替身（不是对它的测量），它便宜得多：冷启动 24–29 ms，烘焙本身
  2.5 ms。所以这个问题主要在 macOS 上。

**两处改动**：

1. **空闲预热**（`ANGER_PLATE_WARM`、`warmMount`）。字牌的挂载点在第一个平静帧建立；从那里排一个空闲
   回调（`requestIdleCallback`，引擎没有它时退回 `setTimeout`，两者最迟都是 1 秒），趁猫还平静时把贴图
   烘好。预热走的是和生气帧同一套投影（`projectPlate`，从 `stepAngerPlate` 里原样抽出，算法没改），所以
   烘出来的尺寸就是第一次生气那一帧要的尺寸。
   - 第一次生气那一帧只负责摆位和显示：**2–3 ms**。如果这是该进程里字牌第一次被绘制，还要加上着色器
     编译，共 7–8 ms。
   - 代价没有被消掉，只是换了时间：空闲回调本身占主线程 9–15 ms（字体已热）或 32–34 ms（该进程的第一次
     烘焙），发生在启动后不久、猫平静的时候。
   - 生气抢在空闲回调前面（启动后一秒内就打字打到生气）：照旧在自己的那一帧烘焙（40–42 ms），迟到的
     回调发现已经有贴图，什么都不做。
   - 每个挂载点只排一次。预热之后**文案变了**（切换语言）或**摆放位置变大超过两成**（拉大窗口、调大滑块），
     仍在需要的那一帧重新烘焙，旧贴图和旧网格会被摘掉。
   - 字牌开关关着时不建挂载点，也就不预热。在空闲回调触发前把开关关掉，这次预热会跳过，之后也不再排。
   - 内存：猫一次都没生气的会话，现在会常驻一张 640 × 200 的画布和贴图（约 1.2 MB）。只要生过一次气，这部分
     内存原先也一直占着。
   - 平静帧的每帧开销没有变化（还是那几个比较，不分配）。

2. **先画完像素，再释放 4× 画布**（`paintBake` 末尾）。2D 上下文只记录绘制指令，像素要到有东西读画布时才
   真正画出来。原先是「缩到 640 宽 → 立刻把 4× 画布置空」，WebKit 遇到「还有没画的活就要被改尺寸」的
   画布，会先把整张 2560 × 800 抄一份快照（这一步的内部机制是推断，顺序不同带来的耗时差异是实测）。
   实测这就是烘焙的一半：WKWebView 里 **19–22 ms → 9–10 ms**（约 880 宽的大尺寸下 28–33 ms → 12–13 ms）；
   Chrome 里两种顺序都是 2.5 ms。现在降采样之后先读 1 × 1 像素把画面落实，再释放。这一条对所有烘焙都
   生效，包括「生气抢在前面」和重新烘焙的情况。画出来的像素完全相同。

**怎么量的**：仓库外的一次性基准页——用 esbuild 把 `src/local/angerPlate.ts` 和 `three` 打成一个包，分别在
WKWebView 和无头 Chrome 里加载，420×440 的窗口、和宠物窗口里差不多大的键盘，跑真实的 `stepAngerPlate`
并真的渲染一帧 WebGL。每个数字跑了 2–4 次，上面写的就是这些次的范围。基准脚本没有放进仓库，产品代码里
也没有留计时代码（应用里没有地方读它；烘焙每次只发生一次，不涉及每帧计时）。

**没有验证的**：这台机器上基准用的 WKWebView 里 `requestIdleCallback` 不存在，所以实际跑的是 `setTimeout`
回退；正式的宠物应用窗口里有没有 `requestIdleCallback`，没有验证，两条路径都有测试覆盖。

锁定测试：`test-local-anger-plate.mjs` 从 50 条增加到 56 条——新增空闲预热六条（第一次生气帧不再烘焙 /
预热尺寸与生气帧一致 / 生气抢在前面 / 关开关 / 文案变了重新烘焙 / 没有 `requestIdleCallback` 时退回计时器），
`paintBake` 那条加了「先读像素、后释放」的断言。测试文件把空闲调度器整体替换成「只排队、不自动执行」，
免得 Node 里的 1 秒计时器在别的测试跑到一半时触发。

### 第 35 轮：字牌按屏幕原生像素比绘制（第三批 ①）

**这一轮不动烘焙出来的任何像素**：烘焙画布、排版、位置、时长、所有外观常量都和第 34 轮一样。改的只有
「烘焙好的像素怎么到屏幕上」这最后一步。

**为什么**：第 34 轮为止，字牌是 3D 场景里的一块贴图网格（`CanvasTexture` 贴在相机前 1.2 单位的公告牌上）。
引擎为了猫的性能把整个场景的像素比钳在 `min(1.25, devicePixelRatio)`，字牌在场景里，所以也只好跟着被钳：
Retina 屏上 104.7 CSS px 宽的字牌只有约 131 个设备像素宽，烘焙再细（640 宽）也用不上。

**改成了什么**：

- 字牌不再进 3D 场景。它画在一张自己的 2D `<canvas>` 上，这张画布盖在引擎画布正上方
  （`position: fixed`、`pointer-events: none`、尺寸取引擎画布的 `getBoundingClientRect()`），后备存储按
  屏幕真实的 `devicePixelRatio` 分配。位置换算和原来一样（NDC → 视口像素），顺序也一样（先定位、再抖动偏移、
  再绕中心旋转缩放），所以运动轨迹不变。
- 宿主画布按 id 找（`pet-canvas-3d`、`obs-canvas-3d`），**每帧重查、不缓存**：`main.ts` 在 2D/3D 切换时会换一个
  新的 `#pet-canvas-3d`。找不到（纯 Node、衣橱缩略图引擎、当前显示的是 2D 猫）就没有字牌，也不为它烘焙。
- **显示副本**：每帧直接把 640 宽的烘焙缩到 227 个设备像素，在 GPU 画布上只是 2×2 双线性取样，字牌每帧又都在
  抖，细边会「爬」——第 33 轮给贴图加 mip 链就是为了这个。现在改成烘焙之后用一次高质量降采样做一张
  「2 × 设备像素宽」的副本，每帧画的是这张副本。烘焙本身已经比这更细时就不做副本，直接画烘焙。
- 过期兜底从「场景还在渲染但驱动停了」的渲染钩子改成一个计时器：驱动停了（隐私模式、睡觉、被拎起来）之后最多
  `staleMs` 就把字牌藏起来；正常显示期间每 `staleMs` 才检查一次，不是每帧。
- 删除了只对 WebGL 贴图有意义的两张表：`ANGER_PLATE_SAMPLING`（mip、预乘）和 `ANGER_PLATE_POLICY.renderOrder`。
  `stepAngerPlate` 的签名不变，`scene` 参数保留但不再使用；引擎调用点那一行没有动。

**量出来的**（方法同第 34 轮：仓库外的一次性基准页，把 HEAD 上的旧模块和这一轮的新模块打进同一个页面，
420×440 窗口、和宠物窗口差不多大的键盘、真的渲染 WebGL，各跑 2 次并交换先后顺序；不是在宠物应用里量的）：

| | WKWebView（macOS 版用的引擎，2× 屏） | 无头 Chrome 2× |
| --- | --- | --- |
| 字牌在屏幕上的宽度 | 新 **227** 设备像素（实测）；旧按同一位置 × 1.25 换算是 142，旧模块的宽度没有单独量 | 同左 |
| 空闲预热（烘焙 + 副本） | 新 14 ms，旧 13 ms（先跑的那一方多付 10–20 ms 的进程冷启动） | 新 20–39 ms，旧 23–25 ms |
| 第一次生气那一帧 | 新 **2–3 ms**，旧 8–10 ms（旧版本要上传贴图） | 新 6–7 ms，旧 9 ms |
| 稳定期每帧（含等 WebGL 画完） | 新旧都是中位数 1 ms | 新 0.7 ms，旧 0.7 ms |
| 稳定期每帧（额外强制读回 2D 画布） | 新中位数 1 ms（最大 2） | 新中位数 3.3 ms（最大 28），旧 0.7 ms |

最后一行要说明：应用里没有任何代码读回这张 2D 画布，这一行是故意加的同步点，用来看「把这张画布真正画出来」
要花多少。WKWebView 里几乎不要钱；无头 Chrome 里每帧多 2–3 ms，而且有一次 28 ms 的尖峰。**Windows 版用的
WebView2 和无头 Chrome 是同一族引擎，所以这是一个需要 owner 在 Windows 上看一眼的信号**；它不等于应用里的
实际帧耗时，合成器是否也付这笔钱没有量。

**没有验证的**：

- 没有在宠物应用里看过实际画面：边缘是否更清楚、有没有变糊或闪动，只有 owner 能判断。
- 第 34 轮「基准用的 WKWebView 里没有 `requestIdleCallback`」的情况未变。
- 烘焙尺寸的规则没改（仍按每 CSS 像素 1.25 算）。字牌宽度超过约 171 CSS px 时（窗口更大或滑块调大），烘焙
  640–1600 宽对应到 2× 屏幕上只剩每设备像素 1.875 个纹理；owner 现在的窗口是 3.06。要改就是改
  `ANGER_PLATE_BAKE_SIZE.devicesPerCss` 一个数，但它会让烘焙画布变大，这一轮没有动。

锁定测试 `test-local-anger-plate.mjs` 57 条（56 → 57）：原来在场景里找网格的断言全部改为读模块导出的
`angerPlateMount(camera)`（烘焙画布、显示副本、覆盖层的样式和后备尺寸、上一帧画的位置 / 旋转 / 透明度）。
新增一条「没有引擎画布时既不烘焙也不建覆盖层」；原来锁 `ANGER_PLATE_SAMPLING` 的断言随表一起删除。

### 第 36 轮：多文案池（第三批 ⑦）

要解决的问题：字牌每种语言只有一句话，烘焙一次之后每次生气都显示同一句。

做法（`src/local/angerPlate.ts` 的 `ANGER_PLATE_POOL` 一节，`src/local/strings.ts`）：

- **文案来源**：`strings.ts` 的 `ANGER_PLATE_TEXTS` 每种语言一组文案，第一条就是原来的那句。
  `angerPlate.ts` 不反向引用 `strings.ts`（后者已经引用了前者的 `ANGER_PLATE_TIMING`），所以由
  `strings.ts` 在加载时调用 `setAngerPlateTextSource(() => angerPlateTexts(getActiveLocale()))` 把文案交给字牌。
  传的是函数而不是数组，所以运行中切换语言后预热会烘新的语言。
- **轮换**：`angerPlateLine()` 是一个游标，字牌每次被藏起来（`hideMount`，且藏之前确实在显示）时前进一格。
  同一次生气期间游标不动，所以引擎每帧调用 `angerPlateText()` 得到的是同一句；按顺序轮换，一轮之内不会重复，
  相邻两次生气也不会是同一句。没显示出来的生气（比如没有 2D 上下文）不消耗文案。
- **按文案缓存**：`mount.pool`（`Map<文案, PlateBake>`）保存每句的烘焙画布、排版和显示副本；`mount.canvas`
  等原有字段描述的是「当前生效的那一句」，语义不变。要显示的句子在池里就直接复用，不烘焙。
  池的上限是 `ANGER_PLATE_POOL.maxBakes`（8），超出时释放最久未用的一句。正常情况下池里只有当前语言的文案，不会触到上限。
- **预热**：空闲回调每次只烘一句，烘完一句后由下一个平静帧再排一次，直到池里的文案都烘好；池子补齐后不再排回调。
- **烘焙尺寸变了**（窗口变大或字牌调大）时整池一起释放：尺寸只取决于摆放位置，和文案无关，所以所有句子都同样太小。
  生气那一帧只重新烘当前这一句，其余的在之后的平静帧里重新预热。
- 引擎调用点 `catEngine3d.ts` 里的 `stepAngerPlate(…, angerPlateText(), this.plateLevel.level, this.plateRun)` 没有改位置，`angerPlateText()` 的签名不变，只在同一行末尾多传等级与每帧事实；事实对象由引擎持有、原地改写，不产生每帧分配。

文案（**除了第一条都是我拟的占位文案，owner 还没有确认**）：

| 语言 | 文案（按轮换顺序） |
| --- | --- |
| zh-CN / zh-TW / ja-JP | 極・限界突破!! / 激・逆鱗爆発!! / 怒・限界超過!! / 激・瞬間沸騰!! / 怒・我慢限界!! |
| en-US（其余语言回退到这里） | LIMIT BREAK!! / HAD ENOUGH!! / TEMPER LOST!! / I HAVE HAD IT!! / DO NOT MASH!!! |

字牌的烘焙是把句子缩放到画布宽度，句子越短字越大，所以每句的长度都按「字号接近第一句」挑过。真实 Hiragino
下量到的排版字号：中日文五句是 79.29 / 80.07 / 81.10 / 81.59 / 81.63 px（第一句的 0–3 %），英文五句是
61.04 / 59.87 / 59.63 / 57.59 / 55.48 px（第一句的 0 到 −9 %）。

基准页实测（WKWebView，2× 屏，420×440 窗口，真实 Hiragino；仓库外，不入提交）：

| 项目 | 第 35 轮（一句） | 第 36 轮（五句） |
| --- | --- | --- |
| 空闲预热 | 1 个空闲回调，27–37 ms | 5 个空闲回调，共 97–103 ms（第一个 38–40 ms，其余每个 13–18 ms） |
| 第一次生气那一帧（总耗时） | 2–9 ms | 3 ms，不烘焙 |
| 稳定帧总耗时中位数 | 1 ms | 1 ms |
| 占用画布内存 | 约 0.73 MB | 约 3.67 MB（每句烘焙 640×200 加显示副本 455×142） |

另外在基准页里按引擎的调用方式连续跑了 6 次生气：显示的文案依次是第 2、3、4、5、1、2 句，期间没有发生烘焙。
同一台机器上同一时段重跑了第 35 轮的基准页取对照值，所以表里第 35 轮的数字和第 35 轮小节里的不完全一样。

没有改变的部分：启动后的第一次生气显示第一句，和第 35 轮是同一张图（同一句、同样的烘焙尺寸）。

每句文案各配一套颜色（`ANGER_PLATE_TINTS`，在 `angerPlate.ts`）。颜色跟的是文案在轮换里的序号，不是文字内容，所以每种语言的第 N 句都用第 N 套：

| 序号 | 填充 | 外圈 | 内边 |
| --- | --- | --- | --- |
| 1 | 白 `#FFFFFF`（原来的样子） | `#D946EF` | `#7C3AED` |
| 2 | 红 `#FF7B7B` | `#F43F5E` | `#BE123C` |
| 3 | 金 `#FFE45C` | `#F59E0B` | `#EA580C` |
| 4 | 绿 `#7CF0B8` | `#22C55E` | `#15803D` |
| 5 | 蓝 `#86D9FF` | `#38BDF8` | `#2563EB` |

深色描边（`edge`）不在这张表里，所有文案共用；填充一律用明亮的浅色。这两条都是为了字在小尺寸下仍然清楚。改颜色只动这一张表，每套还有立体投影的起止两个颜色。

已知限制：

- 没有在宠物应用里看过实际画面，只跑了锁定测试和基准页。
- 运行中切换语言后，新语言的文案不会提前预热：切换后的第一次生气会在那一帧自己烘焙，其余几句在那之后预热。
- 启动后不久，主线程要多做约 60–70 ms 的烘焙工作（分在 5 个空闲回调里）。

锁定测试 `test-local-anger-plate.mjs` 从 57 条增加到 63 条：

- 每句文案用自己那套颜色烘焙，第 1 句仍是原来的配色，深色描边不被配色改写，轮换序号会循环取色；
- 预热每个空闲回调只烘一句，之后生气那一帧直接用池里的烘焙；
- 游标只在字牌藏起来时前进，一次生气期间不动，两轮轮换的顺序正确；
- 池的上限与淘汰（最久未用的被释放）；
- 摆放位置变大时整池重新烘焙，并重新预热；
- 用 Vite 加载真实的 `strings.ts` 和 `angerPlate.ts`，按引擎的调用方式跑两轮，核对九种语言的轮换顺序和第一句仍是原来的文案。

原来「换文字后旧画布被释放」的那条断言改成了相反的含义：旧文案的烘焙留在池里，再次用到时不重新烘焙。

### 第 68 / 70 轮：电弧（字牌边缘的放电）

字牌亮起时，它自己的边缘往外炸短促的「电弧」。整份住在我们自己的文件里：

| 文件 | 归谁 | 说明 |
| --- | --- | --- |
| `src/local/angerPlateFxArc.ts` | **ours**（新文件，整份归我们） | 常量表 `ANGER_PLATE_ARC` + 调度 `plateArcSchedule` + 绘制 `drawPlateArcs` + 单元 `createArcFx` |
| `src/local/angerPlateFx.ts` | **ours** | 只放 `FxUnit` / `FxFrameContext` 契约与 `createPlateFx()` 的清单 |
| `src/local/angerPlate.ts` | **ours** | 唯一的调用点：`drawOverlay` 里 `frame.pass = 'back'` 那段循环与 `'front'` 那段循环各跑一遍（约第 3682–3705 行） |
| `scripts/test-local-anger-plate.mjs` | **ours** | 89 条，其中 9 条题目里就带电弧，另有几条把电弧锁在别的断言里 |

**第 68 轮：按 `电弧效果.html` 重做。** 原型是 owner 自己的 three.js 页面，**永久未跟踪、不提交**（
它与 `src/` 无关，提交了反而多一份会和上游撞的产物）。它是 2D canvas 重写的，参数逐条从原型搬过来，
每条都在模块头注释里带原型行号：

| 参数 | 值 | 原型出处 |
| --- | --- | --- |
| `segments` | 14 | `Bi = 14`，一条弧是两条边线的梯形带（15 个站点） |
| `pool` / `counts` | 16 / 8·12·16 | `wm = 16`；`data-count` 三个按钮，12 是原型默认 |
| `lenMin` / `lenSpan` | 1.4 / 3.2 | `n = 1.4 + rand * 3.2`（世界单位） |
| `angleSpread` | 1.2 | `s = (rand - 0.5) * 1.2` |
| `jitterDecay` / `jitterKick` | 0.35 / 0.26 | `u = u * 0.35 + (rand - 0.5) * n * 0.26`（AR(1) 抖，这是「毛」的来源） |
| `taperFloor` / `taperAmp` | 0.35 / 0.65 | `M = 0.03 * (0.35 + 0.65 * sin(PI * v))`，两头细中间粗 |
| `opacityMin` / `opacitySpan` | 0.55 / 0.45 | `opacity = 0.55 + rand * 0.45` |
| `hiddenChance` | 0.1 | `visible = rand > 0.1`，约一成是暗的 |
| `respawnMinMs` / `respawnSpanMs` | 45 / 120 | `nextAt = now + 0.045 + rand * 0.12`：弧不飞，每 45–165 ms 原地重生一次 |
| `composite` | `lighter` | `blending: AdditiveBlending` 的 2D 写法 |

**2 秒窗口已取消。** 旧实现（第 63–66 轮）有 `windowMs = 2000` 的硬停；原型没有「前两秒」这个概念，
它的弧只要场景在就一直跑，所以现在电弧跟着字牌活到底（`pop 220 + hold 5000 + fade 260`，按「持续」
2 / 3 / 5 秒实际是 2.48 / 3.48 / 5.48 秒）。`plateArcSchedule` 按 `maxLifeMs = 6000` 预生成每条弧的重生
时间表（`maxGens = 144`），每个随机数都是 `(slot, generation, stream)` 的纯哈希，所以同一组 age 永远
画同一帧——测试靠的就是这一点。

**「长出键盘边框」的那些值是为字牌重新算的**（原型没有字牌）：`protoVisibleH = 7.6`（原型相机在电弧
深度实际框到的高度，世界单位换 CSS px 的唯一换算），`ribbonHalfH = 0.016`，光晕层 `haloScale 2.8` /
`haloAlpha 0.22`（代替 `UnrealBloomPass` 的加法二次填充），`behindChance 0.3` / `behindInset 0.72`（三成
弧从字牌底下钻出来，根部被字牌自己盖住），`birthSpreadMs 120`。

**第 70 轮（owner 在[电弧观感两决定]里定的两件事）：**

1. **配色：用原型原配色。** `arcPalette()` 现在就是 `Ra` 这一行，一字不改、连顺序都不动：
   `["#8be9ff","#4cc9ff","#a78bfa","#ffffff","#ff5cf0","#7dffea"]`。**不再读字牌行的 `glow` / `hardEdge`**
   （第 65–69 轮是拿这两个字段混出六色，换配色的行会连带换电弧颜色）。`paletteSize: 6` 与「一条弧
   整条用一个色、每次重生重新取」的语义不变：一次重生做一次 `floor(rand * 6)`。字牌文字 / 边框本身
   的颜色**没有动**（`ANGER_PLATE_TINTS` 照旧管字牌的墨）。为了让「读不到」成为结构事实而不只是约定，
   `FxFrameContext` 连 `glow` / `branch` 两个字段一起删了，`drawOverlay` 也不再从行往帧里塞颜色。
2. **0.47× 线宽：保持现在的下限。** `ribbonHalfMinPx: 0.75` 就是已经装着的值，本轮没改（上面第 68 轮
   小节里的 `ribbonHalfH` 换算在 0.47 倍尺寸下会算出不到 0.6 px，靠这个下限兜住，否则电弧在小字牌上
   会细到看不见）。

锁定测试（`scripts/test-local-anger-plate.mjs`）：第 65 轮那条「电弧颜色跟随字牌行」已按 owner
的决定改写为两条——一条锁六个色值（大小写归一后逐字相等，并锁「同一条弧的两个填充同色」），
一条锁「电弧模块里再也找不到 `glow` / `hardEdge` / `branch`，`arcPalette` 不带参数，字牌也不再往特效帧
塞颜色」。反向验证（都跑过）：把 `#8be9ff` 改成 `#8be9fe` → 前一条红；把 `arcPalette(glow, hardEdge)` 与
`frame.glow = line.glow` 改回去 → 两条同时红。下次合上游或回看时别把取色改回行配色，这是
**2026-12-13 owner 的决定**。

全量门禁：`node --test scripts/test-*.mjs`（脚本与条数以当轮门禁输出为准，别把数字抄进文档）、
`cargo test --lib`、`npm run build` 通过。

### 第 23 项的完整设置字段（`src-tauri/src/config.rs`）

这些字段都在 `AppSettings` 里，**各自带 `#[serde(default = "…")]`**，所以没有这些键的旧 `settings.json`
照常加载（`cargo test --lib` 里 `anger_plate_defaults_load_from_legacy_settings_and_round_trip` 就是这条）。
等级模型（`angerLevel.ts` 的 20/50/100 阈值、20/15/50÷3 每秒、0.2 秒冻结、打字 2 秒清零+提前淡出、点尾巴 6 秒清零、LV1 上升沿触发生气）是「跟随怒气」的**唯一**
实现，没有第二套 `annoy → bonus` 映射；下表 `follow_anger` 这一行就是它与设置面的全部接缝：

| 字段（JSON / camelCase） | Rust 类型 | 默认 | 含义 |
| --- | --- | --- | --- |
| `anger_plate_enabled` / `angerPlateEnabled` | `bool` | `true` | 关掉就完全不创建 mount：不烘纹理、不投影、生气的空闲路径只多一个分支 |
| `anger_plate_arcs_enabled` / `angerPlateArcsEnabled` | `bool` | `true` | 第 65 轮：边缘电弧开关，`false` 只停止画电弧，字牌本身/烘焙/显隐都不动 |
| `anger_plate_follow_anger` / `angerPlateFollowAnger` | `bool` | `true` | 第 78 轮：跟随怒气等级。开 = `min(level, 手动档 + 1)`；关 = 固定手动档。运行中切换不改当前场，下一场生效 |
| `anger_plate_level_badge` / `angerPlateLevelBadge` | `bool` | `true` | 第 85 轮：左侧 LV 字牌。开 = 独立 384×96 小 bake（LV1/2/3 三块，空闲预热）；关 = 0 bake / 0 warm / 0 canvas，等级仍照常 tick。未保存的旧 settings 读作开 |
| `anger_plate_offset_x` / `angerPlateOffsetX` | `f32` | `0.0` | 位置偏移，单位为「投影后的键盘宽」（1.0 = 一个键盘宽），菜单范围 −0.5…0.5，窗口可再钳制 |
| `anger_plate_offset_y` / `angerPlateOffsetY` | `f32` | `0.0` | 同上，y 正向下 |
| `anger_plate_scale` / `angerPlateScale` | `f32` | `1.0` | **相对倍率**（0.8–1.4，滑块 0.05 一格），乘在最终 quad 尺寸上；锚点仍是「右沿贴键盘右沿、上沿 upFactor」，放大只往左/往上长 |
| `anger_plate_shake` / `angerPlateShake` | `u8` | `1` | 手动强度档：`0` 低 / `1` 中（= 原来的样子）/ `2` 高。开「跟随怒气」时它是**上限**，等级最高到手动+1；关掉则恒等于它。只动 `shakeFactor`(0.011/0.022/0.034)、`shakeRotDeg`(1.8/3.5/5)、`popPeak`(1.12/1.20/1.28)，**不动字号、不动生命周期** |
| `anger_plate_hold_sec` / `angerPlateHoldSec` | `f32` | `3.0` | **停留段**秒数，三档 2 / 3 / 5（`ANGER_PLATE_HOLD_TIERS`）。只有 `holdMs` 动：弹入 220 ms 与淡出 260 ms 是手感、不是时长，所以总生命周期是 **2.48 / 3.48 / 5.48 秒**。手改的 1 / 9 / `null` 落到 **3.0**（加载时 `normalize_anger_plate_hold_sec` 归一；字段带自己的 `deserialize_with`，一个 `null` 不会把整个 `settings.json` 判成损坏），2…5 之间的非档位值（4.2 / 2.5）落到最近的档位 |
| `anger_plate_content` / `angerPlateContent` | `AngerPlateContentSettings` | v1 + 空 map | 第 40 轮：每语言 3–8 行的文案与六色覆盖；缺省 = `angerPlateContent.ts` 的默认值（Rust 没有第二份默认文案） |

尺寸倍率**会被钳制**（`plateScaleFit`）：按当前强度档的**入场峰值帧**（过冲 + 抖动 + 旋转）量窗口四沿和
「猫眼下沿」（`ANGER_PLATE_POLICY.eyelidClearanceVsKeyboardWidth = 0.36` 个键盘宽，实测猫眼在 0.369–0.468），
放不下的部分自动降回去；owner 的窗口里这张表是 **1.0/1.2 原样生效、1.4 在 108% 布局和「高」档降到 ~1.29**。
`低/中` 两档另外量出一个**位移**（`shiftX`，实测 0；`高` 档在最紧的 65%/1.0 布局里约 2 px），只平移不改尺寸，
这样「峰值帧墨迹不出框」对三档都成立。设置改大/改小时**不重烘纹理**（`plateBakeStale` 只在分辨率不够时才重烘）。


**当前仍然重叠的上游热文件**（`git diff --name-only <merge-base> HEAD -- .` ∩ 上游 v5.2.3 改过的文件）= 17 个：

- 机械文件 4 个（合并不需要动脑子，取舍列写 theirs/重生成）：`package.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`、`src-tauri/tauri.conf.json`；另有 `README.md` 一个，但它是「两边都留」（第 14 项），不算机械文件
- Orca 桥 / 本地气泡功能接入点 12 个（上游没有这些功能，冲突都是「我们加几行」）：`src-tauri/src/lib.rs`、`src-tauri/src/updater.rs`、`src/agentCompanion.ts`、`src/agentCompanionLabel.ts`、`src/main.ts`、`src/menuMain.ts`、`src/obsMain.ts`、`src/catEngine.ts`、`src/catEngine3d.ts`、`menu.html`、`scripts/test-agent-companion-label.mjs`、`scripts/test-v520-features.mjs`
- 注：`src-tauri/src/obs.rs`、`package-lock.json` 这一版没有被上游碰，已退出重叠名单
- **2026-12-11 更正**：`src-tauri/src/mcp.rs` 重新回到重叠名单——上游 #275（OpenCode v2.x）重写了 `ensure_opencode_bridge_plugin`（约 254 行），并**把 `src-tauri/gen/schemas/macOS-schema.json` 从版本控制里删掉**（Tauri 构建产物，同轮已跟随 untrack 并进 `.gitignore`）。本轮实际零冲突（`git merge-tree` 先验 + 合并结果都验证过），但「mcp.rs 上游不碰」这句话不再成立
- **生气字牌（第 23 项）没有新增重叠文件**：`git diff --name-only 84ab5af HEAD`（该功能的全部改动）里 5 个文件，与上游 `v5.2.2..v5.2.3` 改过的 77 个文件求交集只剩 **1 个**——`src/catEngine3d.ts`，而它早就在名单里。`src/local/angerPlate.ts`、`src/local/strings.ts`、`src/local/index.ts`、`scripts/test-local-anger-plate.mjs` 四个上游都没有（`git cat-file -e v5.2.3:<path>` 全部失败），`src/keyboard3d.ts` 一行没碰。所以这个功能对合并的影响 = `catEngine3d.ts` 里 **+2/−1 行**（1 行 import、1 行调用），零个新文件、零个新标记

`src-tauri/src/obs.rs` 只多了一个 `has_clients()` 探针（3 行），给第 19 项的合帧用：OBS 关着时合帧模块直接早退，不为此付一次定时器。

**5.2.3 起的内置状态文案本地化**：上游新增 `agentCompanionLabel.localizeAgentStatusText`，把内置中文状态串
（`任务完成！`、`任务出错了`、`写代码中…` 等）在渲染那一刻按当前语言翻掉。所以我们的气泡测试不能再断言
这几句中文原文，要断言 `dataset.tone` / 后缀（`· 2m`）或自己传入的自定义文案；`LOCAL-FORK` 的 `phaseHintText`
包在外层仍然有效（它按 ` · ` 切段本地化，我们加的那一段不在映射表里，原样保留）。

### 气泡五项功能（第 17–19 项）为什么不会挡猫

- **鼠标归属**：窗口默认整块穿透，猫的点击/拖动靠 `lib.rs` 里的剪影判定。气泡改用「前端上报
  气泡堆自己的矩形 → `local::bubble_hit::cursor_over(rx, ry)` 只回答那一个矩形」：穿透判定里
  只多了一个 `||`，猫的剪影、键盘、尾巴、桌面的判定一行没动，气泡堆以外的像素照旧穿透。
  矩形在隐藏时上报 `null`，不会留下一个吃桌面点击的幽灵框。
- **样式归属**：`pet.css` 保持上游原样（`pointer-events: none` 在 `.agent-bubble-stack` 上），
  我们只在 `src/local/overrides.css` 里给 `.agent-bubble` 自己加回 `pointer-events: auto`。
- **点击去哪**：`term_<uuid>` 用 `orca terminal switch --terminal …` 真的切过去；聊天气泡的
  key 是 `structured-agent-session-<uuid>:<uuid>`，Orca CLI 目前只能改名不能切换，所以先尽力
  试一次同一条命令，失败就把气泡自己的标签复制到剪贴板（气泡上有一圈蓝环作为回执）。
- **Linux**：X11 的穿透用的是静态剪影 input region（`linux_webview.rs`），本机（macOS）的
  `cursor_over` 分支不参与，所以 Linux 上气泡仍不可点。要补就得改 input region 的 spec，
  属于另一件事，没做。

已经被挤出重叠名单的（这次抽离的成果）：`src/pet.css` 与 9 个 `locales/*.json`——它们现在与上游 **逐字节一致**。

| 24 | **3D 右键环绕视角**：猫身上右拖 ≥6 CSS px 才调现有 `addOrbitDelta`（0.35°/px 水平、0.25°/px 垂直），短右击延迟到松开只开一次菜单，pointer capture 允许移出猫身；隐私、拎起/窗口拖动、菜单、Edge-Peek、Fishing/Café/Piano/Treat 等独占状态禁止，睡眠和字牌允许，2D/左键不变。菜单由本地代码在渲染模式行动态插入「恢复正面视角」，只调现有 `resetOrbit`，不改猫位置。桌面 delta 经现有 `broadcast_pet_interaction` 以 50ms 合并、`excludeMain: true` 发给 OBS，松手 flush；菜单 reset 用 `excludeMain: false` 同步主窗口与 OBS，浏览器 OBS 走既有 SSE | `src/local/orbitControls.ts`、`orbitSync.ts`、`sceneServices.ts`、`sceneMenu.ts`、`strings.ts`、`menu-overrides.css`；现有挂接点 `main.ts`、`obsMain.ts`、`menuMain.ts`（不新增标记、不改引擎/Rust/menu.html） | **ours**（热文件只保留现有块内 wrapper 与事件分流） | `scripts/test-local-orbit-controls.mjs` | 无对应——上游已有相机 API，没有右键输入、菜单 reset 或 OBS 同步 |

| 25 | **Alice 第五种 3D 键盘**：网站 Carnival 外壳（97 个 mesh 节点）、两块 badges、14 种低面数键帽与 68 张原生 UV 字符 PNG 原字节入仓；本地生成 68 键布局/VK（左右 `y/y_right`、`b/b_right`、双 Space，硬件默认左侧），真实网格 raycast、独立材质动画、仅作用于 Alice 的材质内局域光照（主光 225°/49°/2.0、半球补光 0.35、静态 emissive 0.25、按下恢复 0.82）、运行时 25% 字符贴图装箱为 2048×1024 单张图集（4px gutter、三线性 mipmaps，含 mip 约 10.67MB）、68 键帽按 14 种形状用 `InstancedMesh` 合批（逐实例 UV/基础色/亮度/矩阵，raycast 使用 `instanceId`）、外壳玻璃改为 `transmission=0` / `opacity=0.28` 的普通透明材质、外壳按原材质 `mergeGeometries` 合并、真实 `topY`/外壳范围、8 秒加载超时、请求代次、旧板保留和共享缓存引用计数。完整菜单与猫内联菜单由本地代码动态加第五项；2D 按 owner 2026-12-24 决定只回退 65，不伪造 Alice，原生托盘/MCP 本批仍四布局 | `src/local/aliceLayoutData.ts`、`aliceAssets.ts`、`aliceBoard.ts`、`aliceRuntime.ts`（保持 2D 主入口无 Three.js 静态依赖）、`aliceLighting.ts`、`aliceLayoutMenu.ts`、`pawReach.ts`、`sceneMenu.ts`、`sceneServices.ts`、`strings.ts`、`src/assets/alice/**`；上游调用点：`src/keyboardLayout.ts`（ID/校验、布局注册、VK Map、初始化）、`src/keyboard3d.ts`（KeyEntry 扩展、异步 rebuild、真实尺寸/守卫、命中、顶点/动画、释放）、`src-tauri/src/config.rs`（仅 `alice` normalize 分支及测试）、`src/wardrobeTypes.ts` 与 `src/dafeiyuRenderer.ts`（各一个类型取值）、`src/catEngine.ts`（2D 模式下 Alice 回退到 65 的一行改动，位于 `setKeyboardConfig`） | 本地文件/素材 **ours**；六个上游文件 **手合**，只保留上述最小分支，不把本地逻辑写回上游 | `test-alice-layout.mjs`、`test-alice-assets.mjs`、`test-alice-board-contract.mjs`、`test-local-paw-reach.mjs`、`test-local-scale-grip.mjs`、`test-key-bubbles.mjs`、Rust `alice_keyboard_layout_normalizes_and_round_trips` | 无对应——上游只有 65/98/108/MacBook |

---

## 二、同步上游的标准流程

```sh
# 1. 拿上游的新 tag 与提交（本仓库的 main 是上游发布镜像，origin/main = upstream/main）
git fetch upstream --tags

# 2. 合。rerere 已开启，之前解过的冲突会自动复用解法
git switch rychuan/sockeye
git merge main            # 或 git merge upstream/main，取决于 main 是否已经跟上

# 3. 解冲突：照上面的表取舍。README.md 例外地「两边都留」——它不是上游独占文件：
#    `git checkout --merge -- README.md`，双方章节都留下（上游那次的新功能 + 我们的 Orca 一节）；
#    只有上游把 Orca 一节重排到无法共存时，才取 theirs 再按新结构把该节补回。
#    先看有没有可复用的解法：
git rerere status
git status                # 冲突文件逐个对照表格的「取舍」列
git rerere diff           # 看 rerere 记住的解法

# 4. 回归（全部必须绿）
cd src-tauri && cargo test --lib && cd ..          # 基线 252 passed / 2 ignored
npm run build
for f in scripts/test-*.mjs; do node "$f" || break; done
orca plugin test ./orca-plugin/kurocat-bridge
orca plugin validate ./orca-plugin/kurocat-bridge
#    Bridge 的安装副本由脚本锁定：装机后 `node scripts/verify-installed-bridge.mjs --strict` 必须 0（比对三个文件的字节 + `.install-stamp`）
# 5. 版本号：上游版本 + 1 个补丁号（三个文件一起改，三段 semver）
#    package.json / src-tauri/tauri.conf.json / src-tauri/Cargo.toml

# 6. 构建 + 签名 + 安装（每次合并后都做，即使这次只有文档/CI 改动：
#    owner 要求本机装的应用永远对应最新 HEAD，先备份当前装好的 app）
ditto /Applications/KuroCat.app /tmp/kurocat-orca-<旧版本>-backup.app
npm run tauri:build
# 产物：src-tauri/target/release/bundle/macos/KuroCat.app（tauri.conf.json 里的
# macOS.signingIdentity 会让 bundler 直接用 Apple Development 证书签名）
ditto src-tauri/target/release/bundle/macos/KuroCat.app /Applications/KuroCat.app
codesign -d -r- --verbose=2 /Applications/KuroCat.app   # 应看到 Authority=Apple Development: …

# 7. 打 tag：local/<版本>-<n>，n 是同一版本的第几次本地构建
git tag local/<版本>-<n> && git tag -n1 local/<版本>-<n>
```

### 启动硬规矩：只能 `env -u … open -a`，**不许直接 spawn 二进制**

```sh
env -u LANG -u LC_ALL -u LC_MESSAGES open -a /Applications/KuroCat.app
# 装完必须复核（`scripts/release-local.mjs` 已内建这两条，手工装时自己跑）：
ps -o ppid= -p <pid>              # 必须是 1
ps eww -p <pid> -o command= | grep -Eo 'LANG=|LC_[A-Z_]*='   # 必须是空
```

原因（2026-12-13 花了一整晚才查出来）：`spawn('/usr/bin/env', [...unset, <app 二进制>])` 会把 app 挂成
**agent 终端（Orca Agents 宿主）的子进程**，responsible process 就是那个终端会话。worker 会话一结束，
runningboard 按 `termination reported by proc_exit` 把整棵进程树**干净**回收 —— 没有 crash report、没有
异常日志，看起来就像「猫根本没启动」，装完当场 `/health` 却是通的。走 `open -a` 之后由
LaunchServices/launchd 拉起，父进程是 launchd（`ppid=1`），与会话生命周期解耦；`env -u` 套在 `open`
外面，「去掉 locale」的语义照旧继承给新进程。

所以 `scripts/release-local.mjs` 的 `launchCleanEnv()` 只允许用 `open -a`，并在 `waitForHealth` 之后
**硬校验 `ps -o ppid= -p <pid>` == 1**，不是 1 直接 `die`。这条校验不是为了好看：没有它，启动方式
退回 `spawn(detached)` 也不会有人发现（装完当场全绿，几小时后宠物才静默消失）。

这条校验必须**在启动脚本还活着的时候**跑（`release-local.mjs` 里就放在 `waitForHealth` 之后）：
脚本一退出，被 spawn 出来的孤儿也会被 launchd 收养、`ppid` 变成 1，那时再查就查不出来了。

### rerere

仓库已配置：

```sh
git config rerere.enabled true
git config rerere.autoUpdate true
```

`rerere.autoUpdate` 让解过的冲突文件在下次遇到同一个冲突时直接 stage 好，`git rerere status` 会列出
它认得的那几个文件。它只记住「文本怎么解」，不替我们判断取舍——表里的 `ours/theirs/手合` 仍然是人工决定。

---

## 三、一条命令锁定所有定制

```sh
node scripts/test-local-customizations.mjs
```

失败时打印 `上游覆盖了本地定制：<哪一项>`。它逐条检查：

1. 气泡定制住在 `src/local/overrides.css`（8.5px + `white-space: nowrap`，三个断点都在，没有
   `line-clamp`），并且在 `main.ts` 里排在 `pet.css` 之后导入；
1.1 **每个 `src/local/*.css` 只能被一个入口导入**（第 30 轮新增，正是那次回归的原因）：扫
   `src/main.ts` / `src/menuMain.ts` / `src/obsMain.ts` 里的 `import './local/*.css'`，同一份出现两次就红；
   `overrides.css` 必须**只有** `src/main.ts`、`menu-overrides.css` 必须**只有** `src/menuMain.ts`；
   `menu-overrides.css` 里不许出现 `.agent-bubble` / `font-size` / `white-space: nowrap`（菜单那份不许
   复制气泡样式，复制就等于给下次「两份不一致」埋坑）；反向验证：把 `menuMain.ts` 改回
   `import './local/overrides.css';` → #17（入口矩阵）与 #13（第 28 轮那条菜单 import）同时红；改成两份都导入 → 红的是
   「`src/local/overrides.css` 被 `src/main.ts` 与 `src/menuMain.ts` 同时导入」那一条；
2. `pet.css` 里没有我们的数值回流，且仍然是上游的 11.5px + 3 行 clamp；
3. `src-tauri/src/orca.rs` 存在、`lib.rs` 声明 `mod orca;`、`mcp.rs` 只有挂接点
   （Orca 生产代码非注释行 ≤ 30 行，且不存在第二份 `parse_orca_agent_event`）；
4. `locales/*.json` 里没有任何含 `orca` 的 key（值里提到 Orca 不管）；
5. 版本号三段 semver，`package.json` / `tauri.conf.json` / `Cargo.toml` 三处一致；
6. `orca-plugin/kurocat-bridge/orca-plugin.json` 存在且 `main` 指向的文件真实存在；
7. `LOCAL-FORK:` 标记数与预算（总数 22，逐文件见上表第 20 项）——涨出预算说明新逻辑没搬进
   我们自己的文件，掉到 0 说明某个调用点被上游合并吃掉了；`src/local/` 与 `src-tauri/src/local/`
   里出现标记也算失败（规则不许回流到我们自己的文件里假装是挂接点）；
8. 五项气泡功能的家还在（`src/local/bubblePolicy.ts` / `src/local/bubbleUi.ts` / `src-tauri/src/local/*.rs`），并且
   `agentCompanion.ts` 里没有重新长出 `phaseHint` / `withElapsed` / `foldWorkspaceGroups` /
   `selectVisiblePills` / `createCoalescer` / `BUBBLE_PRIORITY` 的第二份实现；
9. 两个门还在：`src/local/index.ts` 与 `src-tauri/src/local/mod.rs` 必须存在，`src/` 与
   `src-tauri/src/` 根下不许再出现 `local*` 文件，热文件只能从 `'./local'` 进来（不许深引
   `'./local/xxx'`）；`src-tauri/src/local/mod.rs` 还必须声明那四个 `pub mod`；
10. 生气字牌（第 23 项）的调用点：`src/local/angerPlate.ts` 存在、`src/local/index.ts` 导出
    `stepAngerPlate`、`src/catEngine3d.ts` 里 `stepAngerPlate(` **只出现一次**且**紧跟在某个
    `LOCAL-FORK:` 标记之后 6 行以内**、并且仍落在
    `if (!isNaiwa && !this.privacyMode && !this.asleep && !scruffWanted)` 那段里面（隐私/睡觉/被拎起来
    时不能喊），`catEngine3d.ts` 的标记数仍 ≤ 2。这一条存在的原因：上游重写生气块时把那一行调用
    删掉，猫就再也不喊了，而字牌自己的 89 项测试测的是模块、不是挂接点，全绿也发现不了。
    反向验证：把那一行上面的 `LOCAL-FORK:` 注释删掉，「标记预算」那条和这一条同时变红。
11. 生气字牌（第 23 项）的**四项菜单设置**：`menu.html` 里 `data-action="toggle-anger-plate"` /
    `#anger-plate-scale`（0.8–1.4，step 0.05）/ `data-angershake="1"` / `data-angerhold="2|3|5"` 都在
    `data-collapse-card="emotions"` 那张卡里、`.emotion-grid` 之后、`id="sw-emotion-hotkeys"` 之前（持续
    那一行在强度下面，2 / 3 / 5 三个按钮都在）；`config.rs` 的
    `anger_plate_enabled`/`anger_plate_scale`/`anger_plate_shake`/`anger_plate_hold_sec` 都带各自的 serde 默认
    且 `Default` 里也填了，持续还多一条加载时的归一（`parsed.anger_plate_hold_sec =
    normalize_anger_plate_hold_sec(...)`）；`menuMain.ts` 的 `LOCAL-FORK:` 计数仍是 1，且开关/滑杆/三档/持续
    四个 handler 与 `angerPlateScale:`/`angerPlateShake:`/`angerPlateHoldSec:` 写回都在；
    `src/local/angerPlateWiring.ts` 监听 `kuro-settings`
    并在启动时拉一次，`main.ts` 与 `obsMain.ts` 各有一处 `attachAngerPlateSettings(`；文案只在
    `src/local/strings.ts`（`angerPlateLabel` / `angerPlateHint`），`locales/*.json` 里不含任何含 `anger` 的 key。
    反向验证（都试过）：删掉 `menu.html` 的 `data-action="toggle-anger-plate"`、把 `data-angerhold="3"` 改名、
    删掉 `config.rs` 的 `anger_plate_hold_sec` 字段（serde 默认随之消失）、删掉 `menuMain.ts` 的
    `angerPlateHoldSec:` 写回、往 `menuMain.ts` 加第二个 `LOCAL-FORK:` 标记——各自都会让第 11/12 条变红；
    删掉 `obsMain.ts` 那一行挂接也一样红（它就是那一行的唯一锁）。

每一条都做过反向验证：把 8.5px 改回 11.5px、删掉 `mod orca;`、往 `zh-CN.json` 加回
`copy_orca`、往 `main.ts` 多塞两个 `LOCAL-FORK:` 标记、把 `selectVisiblePills` 改名，
对应测试都会红。

行为本身由另一个脚本盯：

```sh
node scripts/test-local-bubble-features.mjs
```

它既跑纯函数（`src/local/bubblePolicy.ts` / `src/local/bubbleUi.ts` 直接 import），也用 `vite.ssrLoadModule`
把 `AgentCompanionController` 真的渲染一遍（`document` 用最小 shim），所以「调用点被删掉」比
「函数被删掉」更容易先被它发现。Rust 侧的两个新模块各有 `cargo test --lib` 的单测（命中框、
会话 handle、合帧窗口）。

---

## 六、分区治理与依赖面（源自 `MERGE_PLAYBOOK.md`，2026-12-11 落地）

### 6.1 四区铁律

| 区 | 文件 | 铁律 |
| --- | --- | --- |
| **A 独占区** | `src/local/*`、`src-tauri/src/local/*`、`src-tauri/src/orca.rs`、`orca-plugin/*`、`scripts/test-*` | 上游永不碰；新逻辑只准落这里；永不 rebase / cherry-pick 上游 |
| **B 机械区** | `package.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`、`src-tauri/tauri.conf.json`、`src-tauri/gen/schemas/*.json` | 绝不手合：`.gitattributes` 已标 `merge=ours` 免冲突，合并后再 `git checkout upstream/main -- <file>` 并重打版本号 |
| **C 调用点区** | 12 个上游热文件（见上表第 20 项标记预算） | 每个文件只留「`LOCAL-FORK:` 标记 + 一行调用」，逻辑本体在 A 区 |
| **D 分歧区** | `i18n.rs`、`mcp.rs`、`obs.rs`、`README.md` | 必须逐条在取舍表登记 ours / theirs / 手合（`mcp.rs` = 第 4/5/6 项，`i18n.rs` = 第 22 项，`obs.rs` = 第 19 项，`README` = 第 14 项） |

`merge=ours` **需要一个一次性本地配置**（`ours` 不是 git 内置 driver）：

```sh
git config --local merge.ours.driver true
```

`scripts/sync-upstream.sh` 每次都会替你设好；没设时首次合并会报 `merge driver "ours" is not defined`。

### 6.2 依赖面清单（我们借用了上游哪些契约）

实测（2026-12-11，`git merge-base upstream/main HEAD` = `090dc0a`）：

| 类别 | 依赖契约 | 断裂症状 | 谁在锁 |
| --- | --- | --- | --- |
| TS 符号 | `agentCompanion.ts` → `./local` barrel 的 7 个驱动符号（`bubbleText` / `phaseHintText` / `selectVisiblePills` / `createPhaseTicker` / `localGuardEvent` / `localAfterBubbleShown` / `MAX_PILLS_PER_WORKSPACE`）；`src/local/strings.ts` → `src/i18n.ts` 的 `getActiveLocale` | 编译错（tsc 抓得到），或气泡逻辑整段失效 | `test-compat-surface.mjs` #1–#2 |
| DOM / CSS | `.agent-bubble` 类、`dataset.jumpKey` / `dataset.jumpFeedback`、`#pet-stage` 坐标系 | **静默失效**：气泡不可点、样式丢、命中框错位 | `test-compat-surface.mjs` #3 |
| 事件 JSON 字段 | `orca.rs` 读 `state` / `paneKey` / `terminalId` / `outcome` / `mainAgentState` / `ts`；桥的 `KurocatEvent` 必须同名同拼写 | **静默失效**：气泡不更新 | `test-compat-surface.mjs` #4 + `test-orca-bridge-contract.mjs` |
| Rust 接口 | 本地区只用 `obs::has_clients` / `obs::broadcast_raw`；Orca 桥用 `config::app_data_dir` / `updater::sha256_hex`；菜单文案用 `i18n::resolve_locale_tag` | 编译错（cargo 抓得到） | `test-compat-surface.mjs` #5 |
| locale 语义 | `i18n.rs` 的 `locale_base` / `is_locale_unset` / `LocaleProbe` / `resolve_locale_tag` | **静默错语言**：`C.UTF-8` 又被当英文 | `test-compat-surface.mjs` #6 |

### 6.3 语义护栏与同步脚本

```sh
node scripts/test-local-customizations.mjs   # 存在性锁定（标记预算 / barrel / semver / CRLF）
node scripts/test-compat-surface.mjs         # 语义锁定（上面 6 条，上游改名就红）
scripts/sync-upstream.sh --check             # 只看漂移与预演结果，不改工作树
scripts/sync-upstream.sh                     # 按 SOP 走完整合并
```

`.github/workflows/tests.yml` 用 `node --test scripts/test-*.mjs` 全量跑，新增脚本自动接进 CI，无需改 workflow。桥插件自己的 `orca plugin test ./orca-plugin/kurocat-bridge` 由 `bridge` job 在 macOS runner 上执行（下载固定版本的 Orca 并缓存），桥插件单测因此也进入门禁。
