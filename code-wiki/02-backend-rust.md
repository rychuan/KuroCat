# 02 · Rust 后端

后端位于 `src-tauri/src`，是应用的“系统层”：负责窗口与托盘、全局输入、隐私检测、配置与数据持久化、本地服务（MCP/OBS）、更新与自启动。前端通过 Tauri IPC（`invoke` / 事件）与之交互。

> 入口：`src-tauri/src/main.rs` 仅做 CLI 分流，真正装配在 `src-tauri/src/lib.rs`（约 13.5k 行）。

---

## 1. 模块总览

| 模块 | 职责 | 关键公共项 / 函数 | 依赖 |
|---|---|---|---|
| `main.rs` | 二进制入口与 CLI 分流 | `--mcp` → `run_mcp_stdio`，`--hook` → `run_hook_cli`，管理员自启动 CLI，否则 `run()` | lib |
| `lib.rs` | 应用装配、窗口/托盘/拖拽、命中测试、置顶守护、单实例、存储监听、内存回收 | `run()` (`10842`)、`AppState` (`1365`)、`setup` (`10977`)、`generate_handler!` (`11466`)、`start_hit_test_loop` (`8665`)、`start_storage_watcher` (`6261`)、`reload_and_emit_all` (`6130`) | 几乎所有模块 |
| `config.rs` | 设置模型、路径、读写、归一化、Windows 自启动、桌面快捷方式 | `AppSettings` (`753`)、`load_settings`/`save_settings`、`config_path`、`app_data_dir`、`normalize_*`、`set_windows_autostart` | `cats`、`win_autostart` |
| `cats.rs` | 皮肤配置、内置猫、`cats.json` 增删改查、Schema 指南 | `CatSkinConfig`、`CatSpot`、`all_cats`、`cat_exists`、`cats_path`、`sanitize_cat_id`、`cat_schema_guide` | `config` |
| `input_hook.rs` | 全局键鼠/触控板采集、暂停热键、隐私抑制、CAD/数位板判定 | `InputEvent`、`start_global_hooks` (`1153`)、`set_pause_hotkey` (`497`)、`has_recent_key_or_click` (`586`) | `mac_keycodes`、`mac_modifier_mapping`、`activity_stats`、`obs`、`tray` |
| `privacy.rs` | 密码框/安全输入检测 watcher，触发捂眼与暂停 | `start_password_privacy_watcher` (`13`) | `input_hook` |
| `mcp.rs` | MCP stdio/HTTP 服务、JSON-RPC、10 个工具、`/hook`、`/agent/event`、桥插件安装 | `AgentCompanionEvent` (`201`)、`run_stdio_mcp` (`3177`)、`start_http_mcp_server` (`3233`)、`tool_definitions` (`2545`)、`run_hook_cli` (`2368`)、`ensure_orca_bridge_plugin` (`2241`)、`ensure_dsh_bridge_plugin` (`1320`) | `cats`、`config`、`wardrobe`、`skills`、`orca`、`companion_hooks` |
| `obs.rs` | 本地 HTTP + SSE OBS 源、会话 token、资源路由、状态快照 | `broadcast_input` (`207`)、`broadcast_pet_interaction` (`217`)、`broadcast_raw` (`235`)、`sync_obs_server` (`294`) | `config`、`wardrobe`、`AppState` |
| `tray.rs` | 托盘图标与菜单、勾选同步、皮肤/显示器子菜单、暂停 | `setup_tray` (`1245`)、`sync_checkmarks` (`250`) | `macos_window`、`windows_display`、`config` |
| `wardrobe.rs` | 衣橱状态、皮肤/饰品导入删除、缩略图、dropin 包、资源落盘 | `WardrobeState`、`import_wardrobe_skin`、`apply_wardrobe_skin`、`get_wardrobe_skin_assets` | `config`、`cats` |
| `skills.rs` | 技能包安装/启停/卸载、KV 存储、活动集成、窗口规格 | `skills_root_dir` (`50`)、`SkillPackage` (`224`)、`SkillWindowSpec` (`126`)、`SkillRegistryEntry` (`169`) | `config`、`activity_stats`、`skills_image` |
| `skills_image.rs` | PNG data URL 保存到桌面/图片目录、写剪贴板 | `skill_save_png`、`skill_copy_png` | `config` |
| `gamepad.rs` | 零依赖手柄读取（XInput + Raw HID / IOKit / js*） | `GamepadSnapshot` (`47`)、`start_gamepad_watcher` (`1238`) | `config`、`input_hook` |
| `game_detect.rs` | 前台进程/窗口分类：游戏、CAD/重 GPU、数位板 | `GameActivePayload` (`45`)、`start_game_detection_watcher` (`1423`) | `config`、`input_hook` |
| `activity_stats.rs` | 按键/点击统计、上下班与提醒配置、`activity_stats.json` | `record_key_press`、`flush_if_dirty`、`activity_get_day` 等命令实现 | `config`、`skills` |
| `progress.rs` | 钓鱼/针织进度 JSON 合并、`.bak` 回退、LevelDB 字节提取 | `load_fishing_state`、`load_knitting_state`、`sync_*` | `config` |
| `updater.rs` | GitHub Release 检查、semver、sha256、下载安装、更新进度事件 | `start_background_update_checker`、`check_for_update`、`install_update` | `config`、`i18n` |
| `handover_stage.rs` | “老吴交接”换猫过场期间临时扩宽舞台窗口 | `HandoverStage`、`begin_handover_stage`、`end_handover_stage`、`dpi_changed` | `AppState` |
| `bubble_headroom.rs` | 多会话气泡需要时向上/左右扩窗，上限 220 逻辑像素 | `BubbleHeadroom`、`set_agent_bubble_headroom` | `AppState` |
| `companion_hooks.rs` | Cursor/Copilot/Antigravity Hook 配置生成与启动自愈 | `repair_legacy_companion_hooks_on_startup` | `mcp` |
| `orca.rs` | Orca Agent 事件解析为 `AgentCompanionEvent` | `parse_*`、`local_orca_jump` 相关 | `mcp` 类型 |
| `linux_webview.rs` | WebKitGTK 透明重影修复、输入区域、低内存、清缓存 | `configure_transparent_webview`、`apply_low_memory`、`clear_webview_cache` | `lib` |
| `macos_window.rs` | macOS NSWindow 层级/定位、多显示器、全屏让位、显示器睡眠、内存回收 | `setup_initial_window`、`apply_webview_low_memory` | `config`、`AppState` |
| `win7_layered.rs` | Win7/8 `UpdateLayeredWindow` 专用呈现、帧提交、点击穿透/透明度 | `init` (`924`)、`set_opacity`、`set_click_through` | Windows API |
| `windows_display.rs` | Windows 多显示器放置、拓扑监听、显示器菜单、拖拽吸附 | `initial_placement`、`default_primary_placement` | `config` |
| `win_autostart.rs` | 管理员计划任务 + HKCU Run 互斥、XML 生成、CLI 动作 | `parse_admin_autostart_cli_action`、`run_admin_autostart_cli`、`reconcile_windows_autostart_state` | `config` |
| `i18n.rs` | 9 语言 JSON 内嵌、系统语言探测、`t`/`tf` | `effective_locale`、`t`、`tf` | `locales/*.json` |
| `local/mod.rs` | fork 后端定制唯一入口 | `bubble_hit`、`media_activity`、`obs_gate`、`orca_jump` | 见下 |
| `local/bubble_hit.rs` | 气泡栈命中矩形上报 | `set_bubble_hit_rect` | `AppState` |
| `local/media_activity.rs` | macOS CoreAudio 判断媒体是否真在播放 | `spawn_poller`、`local_media_active` | `obs` |
| `local/orca_jump.rs` | 点击气泡跳回 Orca 会话/复制标签 | `local_orca_jump` | — |
| `local/obs_gate.rs` | Agent 事件 100ms 窗口节流后送 OBS | `emit_agent_event` | `obs` |

---

## 2. `AppState`：共享运行时状态

定义于 `src-tauri/src/lib.rs:1365`，通过 `tauri::Builder::manage` 注入，所有命令通过 `State<AppState>` 访问。

| 分组 | 字段 | 类型 | 用途 |
|---|---|---|---|
| 数据核心 | `settings` | `Arc<Mutex<AppSettings>>` | 全局设置唯一事实源 |
| | `wardrobe` | `Arc<Mutex<WardrobeState>>` | 衣橱/饰品状态 |
| 菜单窗口 | `menu_open`、`menu_creating`、`menu_anchor_tray`、`menu_close_gen`、`menu_opened_at`、`menu_last_hidden_at`、`tail_picker_bounds` | 原子/互斥量 | 打开状态、创建竞态、关闭代次、托盘锚定、尾巴选键命中框 |
| 衣橱窗口 | `wardrobe_open`、`wardrobe_creating`、`wardrobe_keep_open`、`wardrobe_close_gen`、`wardrobe_opened_at` | 原子/互斥量 | 生命周期与“保持打开” |
| 直播窗口 | `live_creating` | `AtomicBool` | 防止重复创建 |
| 拖拽/贴边 | `dragging`、`peek_edge`、`peek_preview_edge` | 原子/互斥量 | 拖拽中抑制命中测试；贴边隐藏状态 |
| 横幅 | `update_banner_open`、`update_banner_height_log`、`headroom_banner_open` | 原子量 | 更新提示与气泡扩窗期间的高度日志 |
| 功能开关 | `mcp_enabled`、`paused_guard`、`treat_active`、`fishing_active` | `AtomicBool` | 服务与交互状态 |
| 进度快照 | `fishing_snapshot`、`knitting_snapshot` | `Mutex<Option<Value>>` | 与前端合并后的进度缓存 |

`AppState` 的锁粒度刻意保持小：高频路径（输入、命中测试）只读原子量，避免与文件 IO 争锁。

---

## 3. `AppSettings`：设置模型

定义于 `src-tauri/src/config.rs:753`，使用 `#[serde(rename_all = "camelCase")]` 与前端对齐。按用途分组：

| 分组 | 字段（节选） | 说明 |
|---|---|---|
| 窗口几何 | `x`、`y`、`macOriginX/Y`、`displayId`、`windowsDisplayId` | 上次位置与显示器绑定 |
| 外观 | `scale`、`opacity`、`renderMode`、`catBreed`、`collarColor`、`catNameTags`、`headphoneMode`、`fpsCap` | 缩放 0.2–1.5、透明度 0.2–1.0、2D/3D、当前皮肤、项圈、每猫名牌、耳机、帧率上限 |
| 行为 | `showKeyBubbles`、`expressionHotkeys`、`pauseHotkey`、`tailKeyMode`、`tailKeyIds`、`eyeGazeMode`、`hoverFadeMode` | 按键气泡、表情热键、暂停热键、尾巴敲键、视线、悬停淡出 |
| 音频 | `soundEnabled`、`idlePurrEnabled`、`typingSoundEnabled`、`soundVolume`、`soundMuted` | 音效总开关、呼噜、打字音、音量、静音 |
| 置顶/交互 | `alwaysOnTop`、`yieldOnFullscreen`、`clickThroughLocked` | 置顶、全屏让位、锁定点击穿透 |
| 键盘/桌面 | `keyboardLayout`、`keyboardOrientation`、`whiteKeyboard`、`trackpadEnabled` | 65/98/108/macbook、朝向、白色键帽、触控板 |
| 隐私 | `privacyPasswordGuard` | 密码框自动捂眼 |
| 表情/情绪 | `angerPlateEnabled`、`angerPlateScale`、`angerPlateShake`、`angerPlateHoldSec` | 愤怒字牌 |
| MCP | `mcpEnabled`、`mcpPort` | 默认开启，端口默认 27420 |
| OBS | `obsEnabled`、`obsPort`、`obsHidePet`、`obsEyeAnchor` | 默认关闭，端口默认 27421，9 个视线锚点 |
| 直播 | `liveCaptureEnabled`、`liveChromaColor`、`liveHidePet` | 直播捕获窗口与色键 |
| 外设 | `tabletMode`、`gamepadMode` | 数位板/手柄模式（auto/on/off） |
| 其他 | `autostart`、`autostartAdmin`、`language`、`treatFlavor`、`treatFedCount`、`laoWuHandover` | 自启动、语言、猫条口味与计数、换猫过场 |

默认值、归一化（如键盘布局、朝向、尾巴键 ID、表情热键）集中在 `config.rs` 的 `default_*` 与 `normalize_*` 函数；加载时会做容错，避免旧版本字段缺失导致启动失败。

---

## 4. IPC 命令目录

命令注册在 `lib.rs` 的 `generate_handler!`（`11466`）。按领域分组：

### 4.1 设置 / 环境 / 版本

`get_settings`、`update_settings`、`get_app_version`、`get_resolved_locale`、`get_mcp_config`、`get_agent_hooks_config`、`get_orca_bridge_setup`、`get_obs_url`、`trim_idle_memory`、`quit_app`、`get_pause_hotkey_status`

### 4.2 权限 / 平台诊断

`get_admin_status`、`diagnose_macos_input`、`restart_as_admin`、`linux_grant_input_access`、`set_autostart_mode`、`trackpad_unavailable`

### 4.3 窗口 / 菜单 / 拖拽 / 贴边

`open_context_menu`、`close_context_menu`、`set_menu_open`、`set_dragging`、`start_pet_drag`、`wait_linux_drag_end`、`set_peek_edge`、`sync_peek_edge_after_drag`、`open_tail_picker_from_menu`、`save_tail_picker_selection`、`set_tail_picker_bounds`、`save_window_pos`、`reset_position`、`create_desktop_shortcut`、`get_display_selector_state`、`select_display_from_menu`、`set_pet_visible_from_menu`、`toggle_pause_guard_from_menu`、`get_pet_runtime_status`

### 4.4 宠物交互 / 预览

`broadcast_pet_interaction`、`trigger_pet_emotion`、`preview_scale`、`preview_opacity`、`preview_sound_volume`

### 4.5 皮肤 / 衣橱

`get_cats`（只读列表）、`open_wardrobe_window`、`close_wardrobe_window`、`get_wardrobe_state`、`get_wardrobe_skin_assets`、`get_wardrobe_accessory_spec`、`import_wardrobe_skin`、`apply_wardrobe_skin`、`delete_wardrobe_skin`、`set_active_wardrobe_accessories`、`import_wardrobe_accessory`、`delete_wardrobe_accessory`、`set_wardrobe_keep_open`、`get_wardrobe_thumbs`、`save_wardrobe_thumb`、`delete_wardrobe_thumb_prefix`、`open_plaza_url`

### 4.6 技能

`skills_list`、`skills_install`、`skills_set_enabled`、`skills_uninstall`、`skills_load_package`、`skills_storage_get`、`skills_storage_set`、`skills_open_plaza_url`、`skills_open_source_url`、`skills_open_window`、`skill_save_png`、`skill_copy_png`、`skill_request_cat_snapshot`、`skill_deliver_cat_snapshot`

### 4.7 活动统计

`activity_get_day`、`activity_get_history`、`activity_clock_out`、`activity_clear_clock_out`、`activity_get_workday_config`、`activity_set_workday_config`

### 4.8 玩法 / 进度

`start_treat_feed_from_menu`、`set_treat_active`、`record_treat_fed`、`set_fishing_active`、`sync_fishing_state`、`get_fishing_state`、`fishing_command_from_menu`、`sync_knitting_state`、`get_knitting_state`

### 4.9 更新

`get_cached_update_info`、`check_for_update`、`install_update`、`open_release_page`、`set_update_banner_open`、`set_headroom_banner_open`

### 4.10 平台特殊 / 服务

`is_win7_ulw_mode`、`win7_present_frame`、`win7_sync_overlay`、`close_live_capture_window`、`handover_stage::begin_handover_stage`、`handover_stage::end_handover_stage`、`bubble_headroom::set_agent_bubble_headroom`、`local::bubble_hit::set_bubble_hit_rect`、`local::orca_jump::local_orca_jump`、`local::media_activity::local_media_active`、`obs::load_local_whale_avatar`、`get_game_active`、`get_gpu_eco_active`、`get_tablet_active`、`get_gamepad_active`、`diagnose_macos_input`

---

## 5. 事件目录

事件是后端 → 前端的单向广播，前端用 `listen` 订阅。以下为常用事件（payload 均为 camelCase）：

| 事件 | 方向 | Payload | 消费者 / 用途 |
|---|---|---|---|
| `kuro-input` | Rust → main | `InputEvent`（`keyDown/keyUp/trackpad/mouseDown/mouseUp/mouseWheel/mouseMove/privacyTyping`） | 引擎动画 |
| `kuro-cursor` | Rust → main | `{relX,relY,insideWindow,overCat,altOverride,hoverFade}` | 光标近视、抚摸、悬停淡出 |
| `kuro-settings` | Rust → 全部 | 完整 `AppSettings` | 全窗口同步 |
| `kuro-cats` | Rust → 全部 | `CatSkinConfig[]` | 皮肤列表热更新 |
| `kuro-wardrobe` | Rust → main/obs/menu | `WardrobeState` | 衣橱同步、资源失效 |
| `kuro-privacy` | Rust → main/obs | `"true"` / `"false"` | 捂眼与 OBS 隐私态 |
| `kuro-pause-guard` | Rust → main | `bool` | 暂停监听/隐藏 |
| `kuro-pet-visibility` | Rust → main | `bool` | 宠物显隐 |
| `kuro-win7-visibility` | Rust → main | `bool` | Win7 呈现层显隐 |
| `kuro-pet-interaction` | Rust → 其他窗口 | JSON | 点击/抚摸等互动广播 |
| `kuro-native-drag` | Rust → main | `bool` | 原生拖拽状态 |
| `kuro-peek-edge` / `kuro-peek-preview` | Rust → main | 边名（`none/left/right`） | 贴边隐藏 |
| `kuro-game-active` | Rust → main/obs | `{active,gameName,needsAdmin,gpuEco}` | 游戏检测、性能降级、OBS |
| `kuro-tablet-active` | Rust → main/obs | `{active,source}` | 数位板模式 |
| `kuro-gamepad` | Rust → main/obs | `{active,lx,ly,rx,ry,lt,rt,buttons}` | 手柄动画 |
| `kuro-media-active` | Rust → main | `{active}` | 自动耳机（fork） |
| `kuro-agent-event` | Rust → main | `AgentCompanionEvent` | AI 气泡 |
| `kuro-activity-tick` | Rust → skill-host | 活动快照 | 技能实时数据 |
| `kuro-skill-select` | Rust → skill-host | skill id | 切换技能 |
| `kuro-skill-workday-reminder` | Rust → main | 提醒信息 | 下班打卡提醒 |
| `kuro-capture-cat-snapshot` | Rust → main | 请求 | 技能截图 |
| `kuro-fishing-state` / `kuro-knitting-state` | Rust → main | 快照 | 玩法进度 |
| `kuro-fishing-cmd` | Rust → main | 命令 | 菜单触发钓鱼操作 |
| `kuro-menu-opened` / `kuro-wardrobe-opened` | Rust → 窗口 | — | 打开后重新拉取状态 |
| `kuro-open-tail-picker` | Rust → main | — | 打开尾巴选键条 |
| `kuro-scale-preview` / `kuro-opacity-preview` | Rust → main | 数值 | 菜单滑块实时预览 |
| `kuro-bubble-headroom-reset` / `kuro-bubble-headroom-sync` | Rust → main | epoch / insets | 气泡扩窗同步 |
| `kuro-handover-stage-cancelled` | Rust → main | `{stageId}` | 换猫过场取消 |
| `kuro-update-status` | Rust → main | `{stage,message,info}` | 更新进度 |

后端在 `setup()` 中把 `kuro-settings` / `kuro-cats` / `kuro-privacy` / `kuro-game-active` / `kuro-tablet-active` / `kuro-gamepad` 转发给 OBS 服务（`lib.rs:11277-11310`）。

---

## 6. 后台线程与调度

| 线程 | 启动位置 | 周期 / 触发 | 作用 |
|---|---|---|---|
| `kuro-webview-trim` | `lib.rs:11151` | 首次 12s，之后 30s 检查，最小执行间隔 90s，输入静默 2.5s | 回收 WebView 内存 |
| 全局输入 | `input_hook::start_global_hooks` | 事件驱动 | 键鼠/触控板采集 |
| 隐私 watcher | `privacy::start_password_privacy_watcher` | 约 140ms | 密码框检测 |
| 游戏检测 | `game_detect::start_game_detection_watcher` | 约 1.8s | 前台游戏/CAD/数位板 |
| 手柄 watcher | `gamepad::start_gamepad_watcher` | 约 60Hz | 手柄状态 |
| 媒体活动（macOS） | `local::media_activity::spawn_poller` | 1.5s | CoreAudio 是否播放 |
| 命中测试 | `start_hit_test_loop` (`8665`) | 25ms 基频 | 光标、穿透、置顶、贴边 |
| 存储监听 | `start_storage_watcher` (`6261`) | 400ms | settings/cats 外部修改、`kurocat.wake` |
| 更新检查 | `updater::start_background_update_checker` | 启动后延迟 + 周期性 | GitHub Release |
| 技能提醒 | `start_skills_workday_watcher` | 20s | 下班打卡提醒 |
| Hooks 自愈 | `companion_hooks` 线程 | 启动一次 | 修复旧版 Agent Hooks |
| MCP / OBS | `mcp::start_http_mcp_server` / `obs::sync_obs_server` | 常驻 | 本地服务 |

---

## 7. 关键实现说明

### 7.1 全局输入（`input_hook.rs`）

- `InputEvent` 序列化为带 `kind` 标签的 JSON，前端与 OBS 共用。
- **Windows**：`SetWindowsHookEx` 低级键盘/鼠标钩子；需在独立线程带消息循环。
- **macOS**：CGEventTap 监听按键/鼠标，叠加 IOHID 处理部分设备；权限不足时降级并提示。
- **Linux**：读取 `/dev/input/event*`（evdev），需要用户授予输入权限；`linux_grant_input_access` 提供引导。
- 暂停热键注册在原生层，保证全局可用；暂停时既不广播输入，也不做统计。
- 隐私态下（密码框聚焦）会向引擎发送 `privacyTyping`，让猫捂眼并暂停计数。

### 7.2 隐私检测（`privacy.rs`）

- Windows：UI Automation 检查焦点元素是否为密码框 / `ES_PASSWORD`。
- macOS：AX API + `SecureEventInput` 状态。
- Linux：AT-SPI 可访问性树 + polkit/密码框启发式。
- 检测结果写入 `input_hook` 的隐私状态，并广播 `kuro-privacy`；隐私事件日志只记录“发生/结束”，不记录按键内容。

### 7.3 窗口与命中测试（`lib.rs`）

- `BASE_WIDTH/HEIGHT = 420×440`，另有 98 键（480×450）与 108 键（540×456）布局。
- `window_dimensions(layout, scale)` 计算缩放后尺寸，并有最小值保护（Win7 为 260×410）。
- `start_hit_test_loop` 每 25ms：
  - 读取光标相对窗口坐标，计算 `overCat`、`overMenuAnchor`、`overBubble`；
  - 动态切换 `set_ignore_cursor_events`，实现透明区域点击穿透；
  - 检查窗口是否仍为 topmost（Windows/macOS 分别处理），必要时重设；
  - 处理贴边隐藏（`peek_edge`）与预览；
  - 向 main 发送 `kuro-cursor`。
- 拖拽：前端触发 `start_pet_drag` → 原生进入拖动循环 → 根据平台计算边界（允许猫耳上方约 17% 透明区越界）→ 保存位置。

### 7.4 菜单/衣橱窗口生命周期

- 菜单窗口按需创建（`menu` label），失焦/空闲 10s 销毁，代次号（`menu_close_gen`）避免“关闭后立刻又被打开”的竞态。
- 衣橱窗口可用 `set_wardrobe_keep_open` 常驻；关闭时释放缩略图资源。
- 所有窗口共用 `WEBVIEW_BROWSER_ARGS` 内存参数，且必须与 `tauri.conf.json` 字节一致，否则 Windows 创建第二个 WebView 会失败。

### 7.5 更新（`updater.rs`）

- 读取 GitHub Release，semver 比较；
- 校验产物 sha256；
- 下载安装并广播 `kuro-update-status`（stage/message/info）；
- 支持 `get_cached_update_info` 快速展示，避免每次打开菜单都请求网络。

### 7.6 自启动（`win_autostart.rs`）

- 普通自启动写 HKCU `Run`；
- 管理员自启动注册计划任务 `\KuroCat\AutoStartAdmin`；
- 两者互斥，启动后后台线程会校正在外部被篡改/移动路径的状态；
- 提权重启通过 `restart_as_admin` 与 CLI 动作完成。

### 7.7 Win7 分层窗口（`win7_layered.rs`）

- 通过 `RtlGetVersion` 或 `KUROCAT_WIN7_ULW` 判断是否需要 ULW 路径；
- 创建 `WS_EX_LAYERED` 窗口，接收前端通过 `win7_present_frame` 提交的 BGRA 位图；
- WebView2 仅作离屏渲染器，窗口移到 `(-16000,-16000)`；
- 支持 `set_opacity` 与 `set_click_through`，并处理菜单打开时的层级同步。

### 7.8 平台窗口适配

- **macOS**：`macos_window.rs` 负责 `NSWindow` 层级（主窗 25 / 菜单 8 / 悬浮 3）、多显示器 AppKit 坐标、显示器睡眠时暂停渲染、`Reopen` 唤醒。
- **Linux**：`linux_webview.rs` 修复 WebKitGTK 透明重影，设置输入区域，低内存模式与缓存清理。
- **Windows**：`windows_display.rs` 处理多显示器初始放置与拖拽吸附；`win7_layered.rs` 处理旧系统。

---

## 8. 数据与服务概览

后端负责的本地服务与存储详见 [05-data-ipc-services.md](./05-data-ipc-services.md)：

- 应用数据目录：`config::app_data_dir()`（Windows `%APPDATA%\kuro-cat-pet`，macOS `~/Library/Application Support/kuro-cat-pet`，Linux `~/.config/kuro-cat-pet`）。
- 文件：`settings.json`、`cats.json`、`wardrobe.json`、`skills/`、`activity_stats.json`、`fishing.json`、`knitting.json`、`exports/` 等。
- MCP：默认 `127.0.0.1:27420`，stdio + HTTP JSON-RPC，10 个工具。
- OBS：默认 `127.0.0.1:27421`，HTTP 静态页 + SSE 事件 + token 鉴权。

---

## 9. 错误处理与约束

- 命令统一返回 `Result<T, String>`，错误消息多为中文/本地化文本，前端直接展示或静默重试。
- 配置加载对缺字段、非法枚举做归一化，避免升级后崩溃。
- 文件写入尽量原子（临时文件 + rename）并保留 `.bak`（进度类）。
- 高频路径禁止持有 `settings` 锁做 IO；需要时先克隆再释放。
- 本地服务仅绑定 `127.0.0.1`，并校验 `Host`/`Origin`/`Sec-Fetch-Site`/`Content-Type`，防止浏览器跨站访问。
