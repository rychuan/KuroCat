# 07 · 速查手册

本篇提供文件地图、命令/事件索引、常见扩展步骤与排障清单。详细说明见对应章节。

---

## 1. 文件地图

### 1.1 前端 `src/`

**入口与 UI**

| 文件 | 职责 |
|---|---|
| `main.ts` | 宠物主窗口入口：启动、引擎切换、事件分发、玩法协调 |
| `menuMain.ts` | 设置菜单入口：三标签、设置传播、技能/衣橱内嵌 |
| `wardrobeMain.ts` | 衣橱入口：皮肤/饰品、缩略图、导入码 |
| `obsMain.ts` | OBS 页面/直播窗口入口 |
| `skillHostMain.ts` | 技能沙箱宿主：iframe、CSP、postMessage 桥 |
| `androidEntry.ts` | Android 单页入口：`KuroAndroidHost` 桥 |
| `i18n.ts` | 9 语言、`t()`、DOM 翻译 |
| `menuInlineSkills.ts` | 菜单内技能面板 |
| `menuInlineWardrobe.ts` | 菜单内衣橱面板 |

**渲染引擎**

| 文件 | 职责 |
|---|---|
| `catEngine.ts` | 2D Canvas 猫引擎（`KuroCatEngine`） |
| `catEngine3d.ts` | Three.js 3D 猫引擎（`KuroCatEngine3D`） |
| `keyboard3d.ts` | 3D 键盘/鼠标/触控板与弹簧 |
| `keyboardLayout.ts` | 65/98/108 键位、VK 解析 |
| `macbookLayout.ts` / `macbookFinish.ts` / `macbookLegend.ts` | MacBook 键位、配色、键帽字体 |
| `furShader3d.ts` | 毛发/绒布 Shader |
| `audio.ts` | 程序化音效 `catAudio` |
| `petInteraction.ts` | 互动事件契约 |
| `trackpad.ts` | 触控板触点与状态机 |
| `deskOptions.ts` | 键盘布局/白键盘/触控板开关同步 |

**角色与皮肤**

| 文件 | 职责 |
|---|---|
| `catSkins.ts` | 皮肤模型与解算 |
| `builtinCats.ts` | 内置猫清单 |
| `customCharacterTypes.ts` | 3D 角色适配器契约 |
| `glbCharacter3d.ts` | GLB 人形骨骼、动漫材质、IK |
| `plazaCharacter3d.ts` | 社区程序化/GLB 角色适配器 |
| `plazaSprite2dRenderer.ts` | 社区 2D 精灵渲染 |
| `animeChibi2dRenderer.ts` | 二次元 chibi 2D |
| `dafeiyuRenderer.ts` | 大肥鱼 2D |
| `naiwaCharacter3d.ts` / `naiwaSkinConfig.ts` / `naiwaDeskGlbDev.ts` | 奶蛙 3D |
| `catNameTag.ts` / `catNameTag2d.ts` / `catNameTag3d.ts` | 名牌 |
| `tailKeyTypes.ts` | 尾巴敲键/朝向类型 |

**衣橱与配饰**

| 文件 | 职责 |
|---|---|
| `wardrobeTypes.ts` | 衣橱/饰品/领养包类型 |
| `wardrobeCodec.ts` | 领养码编解码与解析 |
| `wardrobeAccessories.ts` | 饰品目录、3D 舞台、2D 绘制、缩略图 |
| `wardrobeParts3d.ts` | 自定义部件 3D |
| `wardrobeParts2d.ts` | 自定义部件 2D、异色瞳 |
| `wardrobeThumbRenderer.ts` | 离屏缩略图渲染 |
| `wardrobeThumbSvgs.ts` | 缩略图 SVG |

**AI 与舞台**

| 文件 | 职责 |
|---|---|
| `agentCompanion.ts` | AI 气泡控制器、状态机、自动打字、定位 |
| `agentCompanionLabel.ts` | 气泡标签本地化 |
| `handoverStage.ts` | 换猫舞台几何/宿主 |
| `siameseHandover.ts` | 暹罗猫交接动画 |
| `handoverLite/*` | 预渲染过场资源与兼容层 |
| `obsEyeAnchor.ts` | OBS 视线锚点 |
| `knittingState.ts` / `knitting3d.ts` / `knitting2dSantaHat.ts` | 针织 |
| `fishingTypes.ts` / `fishingDesktop.ts` / `fishingDesktop2d.ts` / `fishingCatches3d.ts` / `fishing2dCrown.ts` | 钓鱼 |
| `catCafeTypes.ts` / `catCafeDesktop.ts` / `catCafe3d.ts` / `catCafeLatteArt.ts` / `catCafeAudio.ts` | 猫咖 |
| `treatTypes.ts` | 猫条 |

**fork 定制 `src/local/`**

| 文件 | 职责 |
|---|---|
| `index.ts` | 唯一入口 |
| `overrides.css` / `menu-overrides.css` | 样式覆盖 |
| `bubblePolicy.ts` / `bubbleUi.ts` | 气泡策略与交互 |
| `media.ts` / `mediaWiring.ts` | 媒体→耳机 |
| `angerPlate.ts` / `angerPlateWiring.ts` | 愤怒字牌 |
| `grumpy.ts` | 脾气参数预设 |
| `companionWiring.ts` | 气泡事件守卫 |
| `strings.ts` | 新增文案 |

### 1.2 后端 `src-tauri/src/`

| 文件 | 职责 |
|---|---|
| `main.rs` | CLI 分流 |
| `lib.rs` | 装配、窗口、托盘集成、拖拽、命中测试、存储监听、IPC |
| `config.rs` | 设置、路径、自启动 |
| `cats.rs` | 皮肤数据 |
| `input_hook.rs` | 全局输入 |
| `privacy.rs` | 密码框检测 |
| `mcp.rs` | MCP 服务、Hook、插件安装 |
| `obs.rs` | OBS HTTP/SSE |
| `tray.rs` | 托盘 |
| `wardrobe.rs` | 衣橱数据 |
| `skills.rs` / `skills_image.rs` | 技能与图片导出 |
| `gamepad.rs` / `game_detect.rs` | 手柄/游戏检测 |
| `activity_stats.rs` / `progress.rs` | 统计/进度 |
| `updater.rs` | 更新 |
| `handover_stage.rs` / `bubble_headroom.rs` | 换猫舞台/气泡扩窗 |
| `companion_hooks.rs` / `orca.rs` | Agent Hook/Orca |
| `win7_layered.rs` / `windows_display.rs` / `win_autostart.rs` | Windows |
| `macos_window.rs` / `trackpad.rs` / `mac_keycodes.rs` / `mac_modifier_mapping.rs` | macOS |
| `linux_webview.rs` | Linux |
| `i18n.rs` | 本地化 |
| `local/*` | fork 后端定制 |

---

## 2. 命令索引

> 完整分组与参数说明见 [02-backend-rust.md](./02-backend-rust.md#4-ipc-命令目录)。以下为按名称速查。

**A–C**：`activity_clear_clock_out`、`activity_clock_out`、`activity_get_day`、`activity_get_history`、`activity_get_workday_config`、`activity_set_workday_config`、`apply_wardrobe_skin`、`broadcast_pet_interaction`、`bubble_headroom::set_agent_bubble_headroom`、`check_for_update`、`close_context_menu`、`close_live_capture_window`、`close_wardrobe_window`、`create_desktop_shortcut`

**D–G**：`delete_wardrobe_accessory`、`delete_wardrobe_skin`、`delete_wardrobe_thumb_prefix`、`diagnose_macos_input`、`fishing_command_from_menu`、`get_admin_status`、`get_agent_hooks_config`、`get_app_version`、`get_cached_update_info`、`get_cats`、`get_display_selector_state`、`get_fishing_state`、`get_game_active`、`get_gamepad_active`、`get_gpu_eco_active`、`get_knitting_state`、`get_mcp_config`、`get_obs_url`、`get_orca_bridge_setup`、`get_pause_hotkey_status`、`get_pet_runtime_status`、`get_resolved_locale`、`get_settings`、`get_tablet_active`、`get_wardrobe_accessory_spec`、`get_wardrobe_skin_assets`、`get_wardrobe_state`、`get_wardrobe_thumbs`

**H–O**：`handover_stage::begin_handover_stage`、`handover_stage::end_handover_stage`、`import_wardrobe_accessory`、`import_wardrobe_skin`、`install_update`、`is_win7_ulw_mode`、`linux_grant_input_access`、`local::bubble_hit::set_bubble_hit_rect`、`local::media_activity::local_media_active`、`local::orca_jump::local_orca_jump`、`obs::load_local_whale_avatar`、`open_context_menu`、`open_plaza_url`、`open_release_page`、`open_tail_picker_from_menu`、`open_wardrobe_window`

**P–S**：`preview_opacity`、`preview_scale`、`preview_sound_volume`、`quit_app`、`record_treat_fed`、`reset_position`、`restart_as_admin`、`save_tail_picker_selection`、`save_wardrobe_thumb`、`save_window_pos`、`select_display_from_menu`、`set_active_wardrobe_accessories`、`set_autostart_mode`、`set_dragging`、`set_fishing_active`、`set_headroom_banner_open`、`set_menu_open`、`set_peek_edge`、`set_pet_visible_from_menu`、`set_tail_picker_bounds`、`set_treat_active`、`set_update_banner_open`、`set_wardrobe_keep_open`、`skill_copy_png`、`skill_deliver_cat_snapshot`、`skill_request_cat_snapshot`、`skill_save_png`、`skills_install`、`skills_list`、`skills_load_package`、`skills_open_plaza_url`、`skills_open_source_url`、`skills_open_window`、`skills_set_enabled`、`skills_storage_get`、`skills_storage_set`、`skills_uninstall`、`start_pet_drag`、`start_treat_feed_from_menu`、`sync_fishing_state`、`sync_knitting_state`、`sync_peek_edge_after_drag`

**T–Z**：`toggle_pause_guard_from_menu`、`trackpad_unavailable`、`trigger_pet_emotion`、`trim_idle_memory`、`update_settings`、`wait_linux_drag_end`、`win7_present_frame`、`win7_sync_overlay`

---

## 3. 事件索引

| 事件 | 方向 | 关键消费者 |
|---|---|---|
| `kuro-input` | Rust → main | 引擎输入 |
| `kuro-cursor` | Rust → main | 光标/抚摸/淡出 |
| `kuro-settings` | Rust → 全部 | 设置同步 |
| `kuro-cats` | Rust → 全部 | 皮肤列表 |
| `kuro-wardrobe` | Rust → main/obs/menu | 衣橱 |
| `kuro-privacy` | Rust → main/obs | 捂眼 |
| `kuro-pause-guard` | Rust → main | 暂停 |
| `kuro-pet-visibility` | Rust → main | 显隐 |
| `kuro-win7-visibility` | Rust → main | Win7 呈现 |
| `kuro-pet-interaction` | Rust → 窗口 | 互动广播 |
| `kuro-native-drag` | Rust → main | 拖拽 |
| `kuro-peek-edge` / `kuro-peek-preview` | Rust → main | 贴边 |
| `kuro-game-active` | Rust → main/obs | 游戏检测 |
| `kuro-tablet-active` | Rust → main/obs | 数位板 |
| `kuro-gamepad` | Rust → main/obs | 手柄 |
| `kuro-media-active` | Rust → main | 自动耳机 |
| `kuro-agent-event` | Rust → main | AI 气泡 |
| `kuro-activity-tick` | Rust → skill-host | 技能数据 |
| `kuro-skill-select` | Rust → skill-host | 切换技能 |
| `kuro-skills-updated` | Rust → menu | 技能刷新 |
| `kuro-skill-workday-reminder` | Rust → main | 打卡提醒 |
| `kuro-capture-cat-snapshot` | Rust → main | 技能截图 |
| `kuro-fishing-state` / `kuro-knitting-state` | Rust → main | 玩法快照 |
| `kuro-fishing-cmd` | Rust → main | 钓鱼命令 |
| `kuro-treat-feed` | Rust → main | 投喂 |
| `kuro-menu-opened` / `kuro-wardrobe-opened` | Rust → 窗口 | 重拉状态 |
| `kuro-open-tail-picker` | Rust → main | 尾巴选键 |
| `kuro-scale-preview` / `kuro-opacity-preview` | Rust → main | 滑块预览 |
| `kuro-bubble-headroom-reset` / `kuro-bubble-headroom-sync` | Rust → main | 气泡扩窗 |
| `kuro-handover-stage-cancelled` | Rust → main | 过场取消 |
| `kuro-update-status` | Rust → main | 更新进度 |
| `kuro-cafe-state` | 前端 → 窗口 | 猫咖状态 |
| `pet-changed` | skill-host → iframe | 技能感知猫变化 |

---

## 4. 扩展菜谱

### 4.1 新增一个设置项

1. `src-tauri/src/config.rs`：在 `AppSettings` 加字段（`#[serde(default = "...")]`），补 `default_*`/`normalize_*`（如需要）。
2. `src/main.ts`：在本地 `AppSettings` 接口加同名字段（camelCase）。
3. `src-tauri/src/lib.rs`：若需要窗口/服务/托盘响应，在 `update_settings` 的应用逻辑中处理。
4. `menu.html` + `src/menuMain.ts`：加控件（`data-action` 或 `data-setting`），在 `syncUI()` 回填，在事件委托中调用 `applySettingsPatch`。
5. `src/main.ts` 的 `kuro-settings` 监听中消费该字段。
6. `locales/*.json` 加文案（9 种）。
7. 跑 `npx tsc --noEmit` 与 `cargo test --lib`。

### 4.2 新增键盘布局

1. `src/keyboardLayout.ts`：定义 `KEYBOARD_KEYS_*` 与 `KEYBOARD_LAYOUTS`，补 `resolveKeyByVk` 分支。
2. `src/keyboard3d.ts`：确认 3D 键位生成能处理新布局（如有特殊键帽）。
3. `deskOptions.ts`：加入布局切换。
4. `config.rs` 的 `normalize_keyboard_layout` 允许新 ID。
5. 菜单键盘面板加入选项与预览。
6. 2D 引擎的 `drawKeyboard` 与键位命中如依赖比例，需同步。

### 4.3 新增皮肤参数

1. `src/catSkins.ts`：`CatSkinConfig` 加字段、`resolveCustomSkin` 补默认值、2D/3D 渲染读取。
2. `src-tauri/src/cats.rs`：同步 schema 与 `cat_schema_guide`（MCP 会输出）。
3. 2D：`catEngine.ts` 的绘制；3D：`catEngine3d.ts` 的几何/材质。
4. 如影响衣橱缩略图，更新 `wardrobeThumbRenderer`。
5. `test-cat2d-math.mjs` / `test-v520-features.mjs` 补回归。

### 4.4 新增 MCP 工具

1. `src-tauri/src/mcp.rs` 的 `tool_definitions()` 加 JSON schema。
2. `tools/call` 分支实现参数解析与业务调用（复用 `cats`/`config`/`wardrobe`/`skills`）。
3. 如涉及事件，广播 `AgentCompanionEvent` 或 `kuro-settings`。
4. 更新 README/本 Wiki 的工具表。
5. 注意安全：只读/写本地数据，不引入网络。

### 4.5 新增 OBS 路由

1. `src-tauri/src/obs.rs`：在 `ObsRouteDecision` 与路由匹配中加路径。
2. 资源读取必须经过 `sanitize_asset_path` 或白名单 ID 校验。
3. 若需鉴权，接入 `parse_and_authorize_obs_request` 的 token 校验。
4. 更新 CSP（如新增资源域名/类型）。
5. `obsMain.ts` 按需消费新路由。

### 4.6 新增技能桥接 API

1. `src/skillHostMain.ts`：在 `handleBridgeCall` 加方法分支。
2. 在 `requirePerm` 中定义新权限并在 manifest 校验。
3. 若需要原生能力，在 `src-tauri/src/lib.rs` 加 `#[tauri::command]` 并注册到 `generate_handler!`。
4. 更新技能开发文档/示例包。
5. 确保方法在 `connect-src 'none'` 下可用，不发起网络请求。

### 4.7 新增玩法

1. 新建 `src/xxxTypes.ts`（状态、命令、默认值、持久化键）与控制器。
2. 在 `main.ts` 增加启动/停止、输入短路、HUD 绑定，并处理 `wants3DNow`。
3. 在 Rust 加进度文件（参考 `progress.rs`）或复用 localStorage。
4. 菜单加开关/入口，如需原生广播，加命令与事件。
5. 处理与隐私、暂停、钓鱼/猫咖的互斥。
6. 加 `scripts/test-xxx.mjs` 回归。

---

## 5. 常见问题

| 问题 | 排查方向 |
|---|---|
| 猫不显示/透明窗口全黑 | WebView 透明支持、平台配置、`set_ignore_cursor_events` 是否误开 |
| 点击穿不透/点不到猫 | 命中测试几何、气泡命中矩形、`clickThroughLocked`、贴边状态 |
| 按键无动画 | 输入钩子权限、暂停守卫、隐私态、键盘布局 VK 映射 |
| 3D 掉帧 | `fpsCap`、`renderMode=2d`、毛发/阴影开销、GPU 降级 |
| 菜单打不开 | 窗口创建竞态、`menu_creating`、WebView 参数不一致 |
| AI 气泡不出现 | MCP 端口占用、Agent 是否上报、`session` 去重、TTL、暂停 |
| OBS 无画面 | `obsEnabled`、端口、token、CSP、浏览器源 URL 是否带 token |
| 技能无权限 | manifest `permissions` 与 `requirePerm` 不匹配 |
| 更新失败 | 网络、Release 资源名、sha256、签名/权限 |
| 跨平台输入异常 | 平台权限（macOS 辅助功能、Linux `/dev/input`、Windows 管理员） |

---

## 6. 术语表

| 术语 | 解释 |
|---|---|
| **ULW** | `UpdateLayeredWindow`，Windows 逐像素透明呈现，用于 Win7/8 |
| **Pause Guard** | 暂停监听/隐藏宠物的全局状态 |
| **Headroom** | 气泡需要时临时向上扩展的窗口空间 |
| **Peek Edge** | 把猫拖到屏幕边缘只露一部分的贴边模式 |
| **Loadout** | 当前佩戴的饰品组合 |
| **Adopt Code** | 领养码，导入社区角色/饰品的编码 |
| **Skill** | `KCS-` 安装的沙箱网页包 |
| **MCP** | Model Context Protocol，AI Agent 与 KuroCat 的标准接口 |
| **Hook** | Agent 生命周期回调，KuroCat 通过 CLI 接收 |
| **Orca Bridge** | Orca 编辑器插件，把 Orca 内 Agent 活动转发给 KuroCat |
| **Handover** | 切换 3D 猫时的“老吴交接”过场 |
| **Pacing Tier** | 渲染降频等级：action/ambient/idle/sleep |
| **PawMode** | 爪子状态机模式（idle/poke/mouse/privacy/…） |
| **Desk** | 3D 键盘/鼠标/触控板的统称 |
| **Live Capture** | 独立直播捕获窗口（`obs.html?live=1`） |
| **Fork Zone** | `LOCAL_FORK.md` 定义的 A/B/C/D 分区 |

---

## 7. 相关文档

- 项目 README：`README.md`
- Fork 规则：`LOCAL_FORK.md`、`MERGE_PLAYBOOK.md`
- 审计记录：`AUDIT-local-fork.md`、`AUDIT-local-fork-2026-12-12.md`
- 签名政策：`CODE_SIGNING_POLICY.md`
- 官网/素材：`docs/`、`locales/`

如需继续深入某一块，建议从 [01-architecture.md](./01-architecture.md) 的模块依赖图定位文件，再进入对应章节。
