# LOCAL_FORK — 本仓库相对上游 `qianyiai/KuroCat` 的定制清单

本文件只登记**当前状态与合并契约**。上游：`https://github.com/qianyiai/KuroCat`（remote `upstream`）；合并基线以 `git merge-base HEAD upstream/main` 为准（2026-12-30 合并后为 `0b67e83`）。
逐轮演变、旧快照、字牌设置字段与外观参数完整保存在 `LOCAL_FORK_HISTORY.md`，默认不需要阅读。
通用角色规则、踩坑与发布细节分别见 `LOCAL_AGENTS.md`、`LOCAL_GOTCHAS.md`，此处不重复。

## 一、定制清单与取舍表

`ours` = 保留本地；`theirs` = 取上游；`手合` = 重插本地挂接点。本地逻辑只放 `src/local/`、`src-tauri/src/local/`，热文件仅留既有调用点。

| 项号 | 当前定制 | 文件 | 撞车取舍 | 锁定测试 |
| --- | --- | --- | --- | --- |
| 1 | 气泡 8.5px、紧凑单行，三个宽度断点；local CSS 只准一个入口 | `src/local/overrides.css`；`src/main.ts` 在 `pet.css` 后唯一导入 | ours | `test-local-customizations.mjs` #1/#17 |
| 2 | `pet.css` 不回流本地气泡样式 | `src/pet.css` | theirs | 同上 #2 |
| 3 | Orca 事件解析、状态、TTL 与文案 | `src-tauri/src/orca.rs`；`lib.rs` 仅 `mod orca;` | ours | 同上 #3 |
| 4 | Orca payload 判断及 `parse_orca_agent_event` 挂接 | `src-tauri/src/mcp.rs` 的两个 `use`、一个 `if`、一个调用 | 手合 | 同上 #3 |
| 5 | Orca 环境下 CLI `--hook`/`--mcp` 让位桥插件 | `src-tauri/src/local/orca_bridge_install.rs`；`mcp.rs` 只留调用 | ours | 同上 #3 |
| 6 | 桥插件嵌入、安装、设置查询与版本锁 | `src-tauri/src/local/orca_bridge_install.rs`、`orca_bridge.rs`；`lib.rs` 调用；`orca-plugin/kurocat-bridge/VERSION.lock` | ours | 同上 #6；`verify-installed-bridge.mjs --strict` |
| 7 | 本地文案经 `resolvedLocale` 取词，不进语言包 | `src/local/strings.ts`；`main.ts`、`menuMain.ts`、`menu.html` 调用点 | ours | 同上 #4 |
| 8 | 九个语言包不增加本地 key | `locales/*.json` | theirs | 同上 #4 |
| 9 | 多气泡栈布局、优先级及 OBS clamp | `src/agentCompanion.ts`、`obsMain.ts`、`main.ts` | 手合 | `test-orca-bubble-priority.mjs`、`test-tall-accessory-bubble-stack.mjs` |
| 10 | Orca 机器 handle 只作不透明 id，不直接显示 | `src/agentCompanionLabel.ts` | 手合 | `test-agent-companion-label.mjs` |
| 11 | item 11 版本规则：官方版本 +1 补丁；当前 **5.3.1**，三段 semver 且三处一致 | `package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml` | 手合 | `test-local-customizations.mjs` #5 |
| 12 | 锁文件不手合，取上游后重生成 | `package-lock.json`、`src-tauri/Cargo.lock` | theirs 后 `npm install`/`cargo build` | 同上 #5 |
| 13 | 固定本地签名身份 `Apple Development: 283957594@qq.com (CZW2ZSC4ZM)` | `src-tauri/tauri.conf.json` | ours | `codesign -d -r-` 人工核对 |
| 14 | Fork、Orca 与协作文档共存 | `README.md`、`LOCAL_*.md`、`orca-plugin/kurocat-bridge/README.md` | README 两边都留，其余 ours | 文档审阅 |
| 15 | 猫怒气三档策略；2D/3D 共用取值 | `src/local/grumpy.ts`；`catEngine.ts`、`catEngine3d.ts` 既有标记块 | ours | `test-local-grumpy-policy.mjs`、定制 #8 |
| 16 | 耳机 auto 按播放器真实输出，2 秒去抖、6 秒静默；静音或零音量不算播放；启动时已在播放则立即戴上 | `src-tauri/src/local/media_activity.rs`、`src/local/media*.ts`；既有挂接点 | ours | `test-local-media-policy.mjs`、定制 #10 |
| 17 | 本地高补丁号不能误报上游新版 | `src-tauri/src/updater.rs` | 手合 | `cargo test --lib` |
| 18 | Tauri 生成物取上游或重生成 | `src-tauri/gen/…` | theirs/重生成 | 构建检查 |
| 19 | 气泡悬停全文、命中框、点击跳转/复制回执 | `src/local/bubbleUi.ts`、`src-tauri/src/local/bubble_hit.rs`、`orca_jump.rs`；既有挂接点 | 手合 | `test-local-bubble-features.mjs` #1 |
| 20 | 长任务/主子 agent 文案、workspace 折叠与钉住 TTL | `src/local/bubblePolicy.ts`、`companionWiring.ts`；既有调用点 | 手合 | `test-local-bubble-features.mjs` #2–#4 |
| 21 | OBS `agentEvent` 100ms 合帧，无客户端零开销 | `src-tauri/src/local/obs_gate.rs`、`obs.rs` 探针、`lib.rs` 调用 | 手合 | `test-local-bubble-features.mjs` #5 |
| 22 | `LOCAL-FORK:` 总数恒为 **26**；逐文件上限（合计 26，已用满）：agentCompanion 4、main 6、lib 5、catEngine 2、catEngine3d 4、menuMain 1、mcp 1、obs 1、obsMain 2；实际分布以 `grep -rc 'LOCAL-FORK:' src src-tauri/src` 为准 | 九个上游热文件中的注释；本地区不得出现 | 手合，不新增标记 | 定制 #7 |
| 23 | 悬停/点击样式只在本地 CSS；菜单不复制气泡规则 | `src/local/overrides.css`、`menu-overrides.css` | ours | 定制 #1/#17；气泡 #1 |
| 24 | locale 显式 env 优先、后缀清理、AppleLocale 回落 | `src-tauri/src/i18n.rs` 的 `locale_base`、`is_locale_unset`、`LocaleProbe`、`resolve_locale_tag` | 手合 | `test-compat-surface.mjs` #6 |
| 25 | 生气字牌：本地组件、菜单与共享等级模型；`stepAngerPlate(` 必须位于 `src/catEngine3d.ts` 既有 `LOCAL-FORK:` 标记后、原生气条件内，第 8 实参为 `this.plateLevel.level`；等级逻辑只在 `src/local/angerLevel.ts`；菜单沿用唯一标记块 | `src/local/angerPlate.ts`、`angerPlateContent.ts`、`angerPlateEditor.ts`、`angerPlateWiring.ts`、`angerPlateBadge.ts`、`angerPlateFx.ts`、`angerPlateFxArc.ts`；`config.rs`、`menu.html`；历史与字段见归档 | 本地 ours；引擎/配置/菜单手合 | `test-local-anger-plate.mjs`、定制 #10–#12 |
| 26 | 3D 右拖环绕、短右击菜单、OBS 同步；隐私/独占状态禁用，2D/左键不变 | `src/local/orbitControls.ts`、`orbitSync.ts`、`sceneServices.ts`、`sceneMenu.ts`；既有挂接点 | ours | `test-local-orbit-controls.mjs` |
| 28 | OBS 浏览器源的 `auto` 耳机同步媒体状态：轮询在翻转时广播 `mediaActive`，刚连上的客户端补发一次 | `src-tauri/src/local/media_activity.rs`；`obsMain.ts` 的 SSE 与 Tauri 两个监听点 | 本地 ours；`obsMain.ts` 手合 | `test-local-customizations.mjs` 定制 #10 |
| 29 | 「盯屏思考」常驻微动作：静默 10 秒或 Agent 思考时进入，微歪头、半眯眼、瞳孔读行扫视、尾尖轻点；淡入 0.65 秒、让位 0.25 秒 | `src/local/ponder.ts`；`catEngine3d.ts` 一个标记块及四处应用行 | 本地 ours；引擎手合 | `test-local-ponder.mjs` |
| 30 | 「完工击掌」庆祝动作：Agent 完成 ≥3 秒的任务，或连续打字 180 秒后停手时触发，12 秒冷却；右爪复用上游的挥爪并前探，配弯眼、腮红、歪头与尾巴两下摇摆 | `src/local/highFive.ts`；`companionWiring.ts` 上报事件；`catEngine3d.ts` 一个标记块及五处应用行 | 本地 ours；引擎手合 | `test-local-high-five.mjs` |
| 31 | 「惊吓」提醒动作：Agent 报错（取代原来的生气表情）或 1.2 秒内连按 6 次退格时触发，5 秒冷却；身体上蹿、飞机耳、圆睁缩瞳、微仰头、尾巴颤抖 | `src/local/startle.ts`；`companionWiring.ts` 上报报错；`catEngine3d.ts` 与击掌共用一个标记块，另在 `triggerCrossDemo` 与按键块各一行 | 本地 ours；引擎手合 | `test-local-startle.mjs` |
| 32 | 「戴耳机晃脑」律动：auto 模式下因播放戴耳机且此刻在播放时，头部按 104 BPM 轻摆、耳朵跟随、闭眼享受、尾巴同拍；音乐暂停立刻停下，耳机仍保留到 6 秒后脱下；耳机模式直接读设置项并每秒复查 | `src/local/headBob.ts`；`mediaWiring.ts` 透传原始与去抖两路信号与耳机模式（`main.ts` 在既有媒体块里多传一项）；`catEngine3d.ts` 与击掌、惊吓共用一个标记块，另在盯屏思考的门禁里加一行 | 本地 ours；引擎手合 | `test-local-head-bob.mjs` |
| 33 | 「叹气瘫软」休息动作：从首次到末次按键满 30 秒且至少 60 次按键，停手 0.9 秒时，身体下塌约 8%、半闭眼、低头，停顿 1.5 秒后回弹；45 秒冷却；与击掌同时满足时只播放击掌 | `src/local/sigh.ts`；`catEngine3d.ts` 按键块计数，与击掌、惊吓、晃脑共用一个标记块 | 本地 ours；引擎手合 | `test-local-sigh.mjs` |
| 34 | 「追逐光标」探头：停手满 12 秒后，鼠标在宠物窗口边缘一带大幅移动时，身体前倾、抬头朝向鼠标、双耳前立、视线锁定并微调；鼠标停住 1.8 秒或开始打字时退出，6 秒冷却 | `src/local/cursorPeek.ts`；`catEngine3d.ts` 与击掌、惊吓、晃脑、叹气共用一个标记块，另在盯屏思考的门禁里加一行 | 本地 ours；引擎手合 | `test-local-cursor-peek.mjs` |
| 35 | MCP 决策工具 `show_plate` 与 `ask_user`、审批详情浮层：逻辑在 `src-tauri/src/local/decision_mcp.rs`；钩子上报的审批详情经 `src-tauri/src/local/redact.rs` 脱敏 | `decision_mcp.rs`、`redact.rs`、`src/local/askPlateWiring.ts`；`mcp.rs` 只留调用点，本地新增的产品代码上限 80 行 | 本地 ours；`mcp.rs` 手合 | `test-local-decision-mcp-and-approval.mjs`、定制 #3 |
| 27 | Alice 第五种 3D 键盘：68 键、14 形状实例组、2048×1024 字符图集、外壳玻璃无透射、8 秒超时；2D 回退 65，托盘/MCP 仍四布局 | `src/local/alice*.ts`、`pawReach.ts`、`scene*.ts`、`src/assets/alice/**`；`keyboardLayout.ts`、`keyboard3d.ts`、`config.rs`、`wardrobeTypes.ts`、`dafeiyuRenderer.ts`、`catEngine.ts` 最小分支 | 本地/素材 ours；上游文件手合 | `test-alice-*.mjs`、`test-local-paw-reach.mjs`、`test-local-scale-grip.mjs`、`test-key-bubbles.mjs`、Rust Alice 测试 |
| 36 | Hermes 桌宠总管对话框（仅 macOS）：双击小猫头部唤起 Spotlight 浮窗；常驻 `hermes acp` 子进程，按「Profile + 工作目录」各存会话 ID 与文字记录（`hermes-chat.json`，不存图片）；ACP 权限请求经 `decision_mcp::execute_ask_blocking` 走桌宠确认气泡，关闭气泡时一律拒绝；状态经 `kuro-agent-event` 同步 3D 动作 | `src-tauri/src/local/hermes_acp.rs`、`chat_window.rs`；`src/local/chat/**`、`headChatTap.ts`、`hermesChatMenu.ts`、`strings.ts`、`menu-overrides.css`；`agent-chat.html`、`vite.config.ts` 一个入口、`capabilities/default.json` 一个窗口名；`main.ts` 两处点击判定、`menuMain.ts` 一处同步、`lib.rs` 既有本地区块内的命令注册与 Exit 一行 | 本地 ours；入口/能力/热文件手合 | `test-local-hermes-chat.mjs`、Rust 单测 |

## 二、同步上游的标准流程

```sh
git fetch upstream --tags
git switch rychuan/sockeye
git merge main                         # 只 merge，不 rebase
git rerere status && git rerere diff    # 先复用旧解法，再按第一节取舍
PATH="$HOME/.cargo/bin:$PATH" sh -c 'cd src-tauri && cargo test --lib'
npm run build
node --test scripts/test-*.mjs
orca plugin test ./orca-plugin/kurocat-bridge
orca plugin validate ./orca-plugin/kurocat-bridge
```

1. 冲突按第一节处理；`README.md` 两边都留，其余不得把本地逻辑写回热文件。
2. 版本按 item 11 重写三处；锁文件重生成；`merge=ours` driver 由 `scripts/sync-upstream.sh` 配置。
3. 回归全绿后按 `LOCAL_GOTCHAS.md` B 节构建、签名、安装和复核；启动硬规矩也见该节，不在此重复。
4. 发布 tag 为 `local/<版本>-<n>`；是否发布由 owner 决定。

## 三、两条命令锁定所有定制

```sh
node scripts/test-local-customizations.mjs
node scripts/test-local-bubble-features.mjs
```

- 定制 #1/#17/#21：CSS 数值、单入口、构建产物顺序；#2：`pet.css` 无回流。
- #3：Orca 适配器归属与 mcp 挂接；#4：语言包无本地 key；#5：三处版本一致。
- #6：桥 manifest 入口真实；#7：26 个标记及逐文件预算；#8/#9：本地目录与 barrel 边界。
- #10–#12：字牌调用点、菜单、设置写回与 OBS 挂接；#13–#15：菜单布局、可读性与编辑器作用域。
- #16：引用路径大小写真实；#18：上游 CRLF 文件保持原样。
- 气泡行为测试另锁定悬停/点击、长任务文案、折叠、TTL 与 OBS 合帧。

## 四、分区治理与依赖面

### 4.1 四区铁律

| 区 | 文件 | 铁律 |
| --- | --- | --- |
| A 独占区 | `src/local/*`、`src-tauri/src/local/*`、`src-tauri/src/orca.rs`、`orca-plugin/*`、`scripts/test-*` | 新逻辑只落这里；上游永不碰；不 rebase/cherry-pick 上游 |
| B 机械区 | 三个版本文件、两个锁文件、`src-tauri/gen/schemas/*.json` | 不手合；取上游后重打版本或重生成 |
| C 调用点区 | 第一节 item 22 的九个上游热文件 | 只留既有标记与最小调用，逻辑在 A 区 |
| D 分歧区 | `i18n.rs`、`mcp.rs`、`obs.rs`、`README.md` | 按 item 4/5/6、21、24、14 登记规则处理 |

### 4.2 依赖面清单

| 类别 | 当前依赖契约 | 断裂症状 | 锁定测试 |
| --- | --- | --- | --- |
| TS 符号 | companion 使用 local barrel 七个驱动符号；`strings.ts` 使用 `getActiveLocale` | 编译错或气泡失效 | `test-compat-surface.mjs` #1–#2 |
| DOM/CSS | `.agent-bubble`、`dataset.jumpKey`、`dataset.jumpFeedback`、`#pet-stage` | 点击、样式或命中框静默失效 | 同上 #3 |
| 事件 JSON | Orca 事件字段与桥 `KurocatEvent` 同拼写 | 气泡不更新 | 同上 #4；`test-orca-bridge-contract.mjs` |
| Rust 接口 | `obs::{has_clients,broadcast_raw}`、配置目录、sha256、locale resolver | 编译错 | 同上 #5 |
| locale 语义 | `locale_base`、`is_locale_unset`、`LocaleProbe`、`resolve_locale_tag` | 静默错语言 | 同上 #6 |

### 4.3 语义护栏与同步脚本

```sh
node scripts/test-local-customizations.mjs
node scripts/test-compat-surface.mjs
scripts/sync-upstream.sh --check   # 只读漂移与预演
scripts/sync-upstream.sh           # 完整同步流程
```

CI 用 `node --test scripts/test-*.mjs` 自动全量运行；桥插件测试由单独 CI job 执行。
