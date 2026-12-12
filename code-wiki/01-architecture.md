# 01 · 总体架构

本篇从系统边界、运行时拓扑、分层职责、窗口/线程模型与核心数据流五个角度描述 KuroCat 的整体架构，是阅读其余文档的入口。

---

## 1. 系统上下文

```mermaid
flowchart LR
    User[用户键鼠/触控板/手柄] --> OS[操作系统输入栈]
    OS --> KC[KuroCat 桌面应用]
    Agent[Claude Code / Cursor / Codex / Orca] -->|MCP / Hook / Bridge| KC
    KC -->|透明画面| Desktop[桌面 / OBS / 直播]
    KC -->|读取配置/皮肤/技能| Disk[(本地 JSON / 技能包)]
    Skills[社区技能包 KCS-] --> KC
    Plaza[皮肤/饰品广场] -.领养码 KC-.-> KC
    KC -->|本地 HTTP / SSE| OBS[OBS 浏览器源]
```

KuroCat 不依赖云端服务：配置、皮肤、技能、统计、玩法进度全部存放在本地应用数据目录。对外仅暴露两个**仅监听 127.0.0.1** 的本地服务（MCP、OBS），并按需向 Agent 客户端提供 Hook 配置。

---

## 2. 运行时拓扑

### 2.1 进程与窗口

```mermaid
flowchart TB
    subgraph Process[KuroCat 进程]
        direction TB
        subgraph Native[Rust 原生层]
            Hook[input_hook 全局钩子]
            Privacy[privacy 密码框探测]
            Tray[tray 托盘]
            Services[MCP Server / OBS Server / Updater]
            WinMgr[窗口/拖拽/命中测试/置顶守护]
        end
        subgraph WebViews[WebView 窗口]
            Main[main · index.html<br/>宠物覆盖层]
            Menu[menu · menu.html<br/>设置菜单]
            Wardrobe[wardrobe · wardrobe.html<br/>衣橱]
            Live[live · obs.html?live=1<br/>直播捕获]
            SkillHost[skill-host · skill-host.html<br/>技能沙箱宿主]
        end
        subgraph Workers[后台线程]
            Trim[WebView 内存回收]
            StorageW[存储文件监听]
            GameDetect[游戏/数位板检测]
            Gamepad[手柄轮询]
            Updater[更新检查]
        end
    end
    Hook -->|Tauri event kuro-input| Main
    Hook -->|kuro-cursor / kuro-privacy| Main
    Privacy --> Hook
    Services -->|SSE / JSON| OBSBrowser[OBS 浏览器源 / 外部浏览器]
    Main <-->|invoke / event| Native
    Menu <-->|invoke / event| Native
    Wardrobe <-->|invoke| Native
    SkillHost -->|postMessage| SkillIframe[iframe 技能沙箱]
```

### 2.2 窗口清单

| label | 入口 | 用途 | 关键特征 | 生命周期 |
|---|---|---|---|---|
| `main` | `index.html` → `src/main.ts` | 宠物与键盘渲染、钓鱼/猫咖 HUD、AI 气泡、更新横幅 | 透明、无边框、置顶、默认 `focus:false`、点击穿透由命中测试动态切换 | 全程常驻 |
| `menu` | `menu.html` → `src/menuMain.ts` | 三标签设置菜单：外观 / 互动 / 系统 | 无边框、托盘或侧边锚定、失焦关闭 | 懒创建，空闲 10s 后销毁 |
| `wardrobe` | `wardrobe.html` → `src/wardrobeMain.ts` | 换装、饰品调节、领养码导入 | 独立窗口，可保持打开（`wardrobe_keep_open`） | 懒创建，可常驻 |
| `live` | `obs.html?live=1` → `src/obsMain.ts` | 直播捕获输出（色键/绿幕） | 独立捕获窗口，随 `live_capture_enabled` 启停 | 按需创建/关闭 |
| `skill-host` | `skill-host.html?skill=<id>` → `src/skillHostMain.ts` | 技能包宿主，内嵌 `iframe sandbox="allow-scripts"` | 严格离线 CSP、随机 nonce、postMessage 白名单 | 按技能打开 |
| （无窗口） | `obs.html` | OBS 浏览器源页面 | 由本地 HTTP 服务 `/obs` 提供，带会话 token 与 CSP | 外部（OBS）加载 |

> `obs.html` 同时服务于两种模式：Tauri `live` 窗口走 `?live=1`，直接使用 Tauri IPC；OBS 浏览器源走 HTTP + SSE，见 [05-data-ipc-services.md](./05-data-ipc-services.md)。

### 2.3 线程模型

- **主线程**：Tauri 事件循环、窗口创建、托盘、macOS AppKit 调用、`handover_stage` / `bubble_headroom` 的窗口几何变更。
- **全局输入线程**：Windows 低级钩子 / macOS CGEventTap + IOHID / Linux evdev，高频产生 `kuro-input`。
- **命中测试线程**：约 25ms 周期，计算光标相对窗口位置、`overCat`、点击穿透、置顶漂移校正与光标淡出（`start_hit_test_loop`，`src-tauri/src/lib.rs:8665`）。
- **隐私探测线程**：约 140ms 轮询密码框状态（各平台实现不同）。
- **游戏/数位板检测线程**：约 1.8s 轮询前台进程。
- **手柄轮询线程**：零依赖读取 XInput / Raw HID / IOKit / `/dev/input/js*`。
- **WebView 内存回收线程**：启动 12s 后首次，之后每 30s 检查、最小间隔 90s，仅在菜单/衣橱关闭、非拖拽、输入静默 2.5s 时执行（常量见 `src-tauri/src/lib.rs:1479-1482`）。
- **存储监听线程**：400ms 轮询 `settings.json`、`cats.json` 与 `kurocat.wake`，支持外部编辑热重载与单实例唤醒。
- **服务线程**：MCP HTTP、OBS HTTP/SSE、更新检查、技能下班提醒（20s）、macOS 媒体活动轮询（1.5s）。

---

## 3. 分层架构

```mermaid
flowchart TD
    L1[入口层<br/>main.ts / menuMain.ts / wardrobeMain.ts / obsMain.ts / skillHostMain.ts]
    L2[功能控制器层<br/>AgentCompanionController · DesktopFishingController · DesktopCafeController<br/>HandoverStage · Wardrobe/Thumbnail 协调 · local/*]
    L3[渲染与领域层<br/>KuroCatEngine(2D) · KuroCatEngine3D · KeyboardAndMouse3D<br/>CatSkins · WardrobeAccessories/Parts · FurShader · Audio]
    L4[传输层<br/>@tauri-apps/api invoke/listen/emit · __kuroDispatch* 零拷贝桥<br/>BroadcastChannel / localStorage · SSE / postMessage]
    L5[原生后端层<br/>lib.rs 命令与窗口管理 · 全局输入 · 隐私 · 托盘 · MCP · OBS · Updater]
    L6[平台适配层<br/>Windows(WebView2/Win7 ULW) · macOS(AppKit) · Linux(GTK/WebKitGTK) · Kylin · Android]
    L1 --> L2 --> L3 --> L4 --> L5 --> L6
```

各层职责：

| 层 | 职责 | 主要位置 |
|---|---|---|
| 入口层 | 读取 DOM、绑定事件、启动顺序、引擎选择 | `src/main.ts`、`src/menuMain.ts` 等 |
| 功能控制器 | 跨窗口协调、玩法状态机、业务规则 | `src/agentCompanion.ts`、`src/fishingDesktop*.ts`、`src/catCafe*.ts`、`src/local/*` |
| 渲染与领域 | 角色/键盘/特效渲染、皮肤解算、配饰合成 | `src/catEngine*.ts`、`src/keyboard3d.ts`、`src/catSkins.ts` 等 |
| 传输层 | IPC 命令与事件、共享内存式桥、跨窗口广播 | `@tauri-apps/api`、`window.__kuroDispatch*`、`BroadcastChannel` |
| 原生后端 | 设置/皮肤/衣橱/技能/统计/进度持久化、窗口与系统集成、本地服务 | `src-tauri/src/*.rs` |
| 平台适配 | 透明窗口、置顶层级、输入钩子、自启动、Win7 兼容 | `win7_layered.rs`、`macos_window.rs`、`linux_webview.rs`、`win_autostart.rs` |

---

## 4. 核心数据流

### 4.1 输入 → 动画（最高频路径）

```mermaid
sequenceDiagram
    participant OS as 操作系统
    participant Hook as input_hook (Rust)
    participant Win as main WebView
    participant Main as main.ts
    participant Eng as Engine (2D/3D)
    OS->>Hook: 按键 / 鼠标 / 触控板 / 手柄
    Hook->>Win: emit("kuro-input", InputEvent)
    Note over Hook,Win: macOS 走 __kuroDispatchInput(json) 零克隆桥
    Win->>Main: handleKuroInput(p) (main.ts:5306)
    Main->>Main: 检查暂停/隐私/钓鱼/咖啡/尾巴选键模式
    Main->>Eng: onKeyDown(vk) / onKeyUp(vk)
    Eng->>Eng: resolveKeyByVk(vk, layout) → 爪/尾/键帽/气泡动画
    Eng->>Eng: render() 按 pacing tier 降频
```

关键点：

- `InputEvent` 是带 `kind` 判别字段的联合类型（`src/main.ts:183`）。
- 键盘布局（65/98/108/macbook）决定 `vk → KeySpec` 的映射，解析函数为 `resolveKeyByVk`（`src/keyboardLayout.ts`）。
- 尾巴敲键模式会在 `main.ts` 或引擎内把部分按键转交给尾巴动画。
- 手柄单独通过 `kuro-gamepad` 事件以约 60Hz 快照推送。

### 4.2 设置变更 → 全窗口同步

```mermaid
sequenceDiagram
    participant Menu as menuMain.ts
    participant Rust as lib.rs update_settings
    participant Disk as settings.json
    participant Main as main.ts / obsMain.ts
    Menu->>Menu: 乐观更新本地 settings + syncUI
    Menu->>Rust: invoke("update_settings", { patch })
    Rust->>Rust: normalize + merge + 应用窗口/托盘/服务
    Rust->>Disk: save_settings()
    Rust-->>Main: emit("kuro-settings", fullSettings)
    Main->>Main: 重算引擎状态、缩放/透明度/音量、隐私、OBS 等
```

- 设置是**单一事实源**：Rust 侧 `AppSettings` 序列化为 camelCase 广播。
- 衣橱、猫列表分别通过 `kuro-wardrobe`、`kuro-cats` 广播。
- 菜单窗口本身也监听 `kuro-settings`，用于多窗口与外置修改（如 MCP 改设置）后的回填。

### 4.3 AI Agent → 气泡

```mermaid
sequenceDiagram
    participant A as Agent (MCP/Hook/Orca)
    participant MCP as mcp.rs
    participant Main as main.ts
    participant C as AgentCompanionController
    participant ENG as Engine
    participant BH as bubble_headroom.rs
    A->>MCP: JSON-RPC tools/call 或 POST /agent/event
    MCP-->>Main: emit("kuro-agent-event", AgentCompanionEvent)
    Main->>C: handleEvent(event)
    C->>C: 按 session 归并、限流、TTL、状态机
    C->>ENG: triggerAction / startAutoTyping / setThinkingMode
    C->>BH: 需要更多头部空间时 invoke("set_agent_bubble_headroom")
    C->>Main: 渲染气泡栈（含 tool/耗时/token 标签）
```

多会话气泡按 `session` 分槽，必要时通过原生窗口扩高（最多 220 逻辑像素）保证不裁切；真人输入会打断自动打字（`notifyRealUserInput`）。

### 4.4 OBS 镜像

```mermaid
flowchart LR
    MainEvents[kuro-settings / kuro-cats / kuro-privacy / kuro-game-active / kuro-tablet-active / kuro-gamepad / kuro-wardrobe / kuro-agent-event]
    MainEvents -->|listen 转发| OBS[obs.rs 广播队列]
    OBS -->|SSE /obs/events?token| Browser[OBS 浏览器源 obs.html]
    Browser -->|GET /obs/state| Snapshot[全量状态快照]
    Browser -->|GET /obs/wardrobe-*| Assets[饰品/皮肤资源]
```

- OBS 服务默认关闭，开启后监听 `settings.obs_port`（默认 27421）。
- 每个 SSE 客户端有独立队列上限，避免慢消费者拖垮主进程。
- Agent 事件经过 `local/obs_gate.rs` 以 100ms 窗口节流后再推送，避免高频刷屏。

### 4.5 技能沙箱调用

```mermaid
sequenceDiagram
    participant Skill as 技能 iframe
    participant Host as skillHostMain.ts
    participant Rust as lib.rs / skills.rs
    Skill->>Host: postMessage({__kuroSkill, nonce, reqId, method})
    Host->>Host: 校验 source / nonce / manifest 权限
    Host->>Rust: invoke("skills_storage_get" / "activity_get_day" / "skill_save_png" ...)
    Rust-->>Host: 结果
    Host-->>Skill: postMessage({__kuroSkillHost, nonce, reqId, result})
```

沙箱 iframe 仅允许脚本执行，注入 `connect-src 'none'` 的 CSP，无法发起任何网络请求；能力全部经宿主白名单转发。

---

## 5. 启动时序

```mermaid
sequenceDiagram
    participant Bin as main.rs
    participant Run as lib.rs run()
    participant Builder as tauri::Builder
    participant Setup as setup()
    participant Web as main.ts bootstrap()
    Bin->>Bin: 解析 --mcp / --hook / 管理员自启动 CLI
    Bin->>Run: run()
    Run->>Run: 单实例锁、--unlock、--wait-pid、平台环境修复
    Run->>Run: 首启标记、统计/技能初始化、dropin 包导入、Win7 品种降级
    Run->>Builder: manage(AppState) + setup + generate_handler
    Builder->>Setup: 创建/定位 main 窗口，托盘、钩子、隐私、检测、服务
    Setup-->>Web: WebView 加载 index.html
    Web->>Web: bootstrap(): 并行拉取 settings/cats/wardrobe/version/...
    Web->>Web: 合并 localStorage 与后端快照
    Web->>Web: 首次 syncMenuUI → activateRenderEngine()
    Web->>Web: 订阅 kuro-input / kuro-settings / kuro-agent-event 等
```

`main.ts` 的实际首帧由 `syncMenuUI()` 末尾的 `activateRenderEngine()` 触发（`src/main.ts:3078`），而不是在模块顶层直接创建引擎——这样能确保设置、皮肤、衣橱与语言都已就绪。

CLI 分支（`src-tauri/src/main.rs`）：

| 参数 | 行为 |
|---|---|
| `--mcp` | 以 stdio MCP Server 运行（供 Agent 客户端拉起） |
| `--hook` | Agent Hook CLI 模式，输出 JSON 文本响应 |
| `--unlock` | 解除 `click_through_locked` 后正常启动 |
| `--demo` | 启动后注入一段演示按键与鼠标事件 |
| 管理员自启动动作 | 由 `win_autostart` 解析并执行后退出 |

---

## 6. 跨平台适配策略

| 平台 | 透明/置顶 | 输入捕获 | 特殊处理 |
|---|---|---|---|
| Windows 10/11 | WebView2 + `tao` 无焦点窗口，`set_focusable(false)` 防止抢焦点 | 低级键盘/鼠标钩子（LL Hook） | 置顶漂移重校正、点击穿透、单实例唤醒、自启动（HKCU Run 或管理员计划任务） |
| Windows 7/8 | `win7_layered.rs`：`WS_EX_LAYERED` + `UpdateLayeredWindow` 逐像素透明；WebView2 移到 `(-16000,-16000)` 屏外仅作渲染 | 同上 | 3D 品种自动降级为 `black`；ULW 帧提交/同步命令 |
| macOS | `ActivationPolicy::Accessory`，自定义 NSWindow 层级（菜单 8 / 主窗 25 / 悬浮 3） | CGEventTap + IOHID + NSEvent | 多显示器 AppKit 坐标、触控板、全屏让位、显示器睡眠、Reopen 唤醒 |
| Linux | GTK + WebKitGTK 透明窗口 workaround，`set_visible_on_all_workspaces` | evdev（需输入权限，可一键授权） | 透明重影修复、低内存参数、Wayland/X11 差异 |
| Kylin/UOS | 独立 GTK3 + WebKitGTK-4.0 外壳（`src-kylin`），非 Tauri | 复用同一套后端模块 | 内嵌 `dist` 资源 + 本地 bridge HTTP/SSE；WebGL1 回退 |
| Android | 单 WebView 页面，原生 `KuroAndroidHost` JS 桥 | 原生输入法/触摸事件合成 VK | 仅 2D 默认，不含菜单/衣橱/OBS/技能 |

设计要点：

- **不抢焦点**是桌面宠物的核心约束：Windows 关闭 `FOCUSABLE`，macOS 使用 Accessory 策略，Linux 设 `set_focusable(false)`。
- **点击穿透**不是全程开启，而是命中测试线程根据光标与猫/键盘/气泡的几何关系动态 `set_ignore_cursor_events`，从而既能让用户点到猫，又能点穿透明区域。
- **置顶守护**会周期性重设 topmost，避免被其他置顶窗口或全屏应用覆盖；macOS 在菜单打开时主动降低主窗层级。

---

## 7. 性能与内存策略

| 策略 | 实现 |
|---|---|
| 渲染降频 | 引擎按 `action/ambient/idle/sleep` 分级设置目标帧间隔，支持 `fpsCap` 与深度休眠 |
| WebView 精简参数 | 单渲染进程、单光栅线程、1MB 磁盘缓存、V8 `max-old-space-size=40`、禁用大量后台特性 |
| 周期性内存回收 | 空闲时调用 WebView2 `SetMemoryUsageTargetLevel(LOW)` / WKWebView 相应接口 / WebKitGTK 缓存清理 |
| 窗口懒销毁 | 菜单 10s 空闲销毁；衣橱可保持；OBS 直播窗按开关创建 |
| 资源按需加载 | 3D 引擎、GLB 角色、钓鱼/猫咖控制器均动态 `import()` |
| 事件节流 | Agent→OBS 100ms 窗口；Orca 工具事件 400ms；自动打字与气泡限流 |
| 离屏缓存 | 2D 键盘绘制缓存、缩略图离屏渲染队列 |

---

## 8. 模块依赖关系

### 8.1 Rust 侧依赖（简化）

```mermaid
flowchart LR
    lib[lib.rs 装配层]
    config[config.rs]
    cats[cats.rs]
    hook[input_hook.rs]
    privacy[privacy.rs]
    tray[tray.rs]
    mcp[mcp.rs]
    obs[obs.rs]
    skills[skills.rs]
    wardrobe[wardrobe.rs]
    stats[activity_stats.rs]
    progress[progress.rs]
    updater[updater.rs]
    platform[win7_layered / macos_window / linux_webview / windows_display / win_autostart]
    local[local/*]

    lib --> config & cats & hook & privacy & tray & mcp & obs & skills & wardrobe & stats & progress & updater & platform & local
    hook --> stats & obs & tray
    privacy --> hook
    mcp --> cats & config & wardrobe & skills & local
    obs --> config & wardrobe
    wardrobe --> config & cats
    skills --> config & stats
    local --> obs & mcp
```

### 8.2 前端侧依赖（简化）

```mermaid
flowchart LR
    main[main.ts]
    menu[menuMain.ts]
    wardrobe[wardrobeMain.ts]
    obs[obsMain.ts]
    host[skillHostMain.ts]
    engines[catEngine / catEngine3d]
    skins[catSkins / builtinCats / *Character3d]
    desk[keyboard3d / keyboardLayout / deskOptions]
    acc[wardrobeAccessories / wardrobeParts*]
    companion[agentCompanion]
    play[fishing* / catCafe* / knitting*]
    local[local/*]
    shared[i18n / audio / petInteraction / handoverStage]

    main --> engines & skins & desk & acc & companion & play & local & shared
    menu --> local & shared
    wardrobe --> acc & shared
    obs --> engines & skins & desk & local
    host --> shared
    engines --> skins & desk & acc & shared
    companion --> engines
    play --> engines & shared
```

### 8.3 关键耦合点

| 耦合点 | 说明 | 修改风险 |
|---|---|---|
| `AppSettings` | Rust 定义、前端 `src/main.ts` 中重复声明接口，字段由 camelCase 对齐 | 加字段需同时改 Rust/前端/菜单/i18n |
| `CatSkinConfig` | Rust `cats.rs` 与前端 `catSkins.ts` 双份 schema，MCP `get_cat_schema` 输出 | 加外观参数需同步三处及 2D/3D 渲染 |
| `InputEvent` | Rust `input_hook.rs` 定义 JSON、前端联合类型 | 改字段需兼容 macOS 零拷贝桥 |
| `AgentCompanionEvent` | Rust `mcp.rs` 定义、Orca/`local` 复用、前端 `agentCompanion.ts` 消费 | 改字段需同步 Orca 插件与气泡策略 |
| 窗口几何 | Rust 计算窗口尺寸/位置，前端根据 stage 尺寸定位气泡与 HUD | 改布局常量需同步 `BASE_WIDTH/HEIGHT` 与 CSS |
| 衣橱数据 | `wardrobeTypes.ts` ↔ `wardrobe.rs` ↔ 缩略图缓存 | 改包格式需迁移与领养码版本 |

---

## 9. 关键设计决策

1. **原生输入 + Web 渲染**：把高频、需要系统权限的输入采集放在 Rust，把表现层放在 WebView，兼顾低延迟与可迭代的视觉。
2. **透明窗口 + 动态命中**：不使用原生绘制猫（Win7 例外），靠 WebView 透明背景 + 命中测试实现“既透明又可交互”。
3. **单实例 + 唤醒文件**：`kurocat.wake` 与单实例锁配合，重复启动时唤醒已有实例而不是创建第二个托盘图标。
4. **本地优先、无遥测**：所有数据本地 JSON；密码框检测在原生层完成，按键内容不出进程。
5. **沙箱技能**：技能是不可信第三方代码，必须运行在无网络、无同源权限的 iframe 中，能力通过宿主白名单转发。
6. **Fork 隔离**：本地定制集中在 `src/local/` 与 `src-tauri/src/local/`，上游文件只保留带 `LOCAL-FORK:` 标记的最小调用点，便于持续合并上游。

更细的模块、命令与事件说明见 [02-backend-rust.md](./02-backend-rust.md) 与 [03-frontend-core.md](./03-frontend-core.md)。
