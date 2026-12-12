# 04 · 窗口与功能模块

本篇介绍各 WebView 窗口的内部结构，以及钓鱼、猫咖、针织、投喂、换猫过场等玩法的组织方式。通用渲染与输入机制见 [03-frontend-core.md](./03-frontend-core.md)。

---

## 1. 宠物主窗口（`main`）

入口：`index.html` → `src/main.ts`

### 1.1 DOM 结构

| 区域 | 元素 | 说明 |
|---|---|---|
| 舞台 | `#pet-stage`、`#pet-canvas`、`#pet-canvas-3d` | 2D/3D 画布叠加，按模式显隐 |
| 钓鱼 | `#fishing-hud-canvas`、`#fishing-top-bar`、`#fishing-crown-choice` | HUD、顶栏、皇冠选择 |
| 猫咖 | `#cafe-hud`、`#cafe-top-bar`、`#latte-art-workbench` | 手冲进度、顶部栏、拉花台 |
| AI 气泡 | `#agent-bubble` | 多会话气泡栈 |
| 节日气泡 | 圣诞帽气泡容器 | 针织提醒/互动 |
| 更新 | `#update-toast` | 更新进度/提示 |
| 投喂 | 猫条 HUD | 拖动与口味 |
| 尾巴选键 | 底部选键条 | 选择尾巴敲击的键 |
| 旧菜单模板 | `#context-menu-tpl` | 兼容旧内联菜单 |

### 1.2 关键职责

- 引擎创建/切换与状态同步（`syncEngine2DState` / `syncEngine3DState`）。
- 全窗口事件订阅与分发（设置、皮肤、衣橱、输入、Agent、玩法）。
- 玩法控制器生命周期（钓鱼、猫咖、针织、投喂）。
- 气泡定位与扩窗、更新横幅、拖拽与贴边。
- 开发态 URL 参数回退，便于在浏览器里单独调试（`?cafe=1`、`?fishing=1`、`?privacy=1` 等）。

### 1.3 拖拽与点击穿透

- 画布 `mousedown` 距离阈值后调用 `start_pet_drag`，原生进入拖动循环；拖动中通过 `set_dragging` 抑制命中测试。
- 结束拖动后 `save_window_pos`、`sync_peek_edge_after_drag`，决定是否贴边隐藏。
- 透明区域由原生命中测试动态穿透；猫/键盘/气泡等可交互区域会临时关闭穿透。

---

## 2. 设置菜单窗口（`menu`）

入口：`menu.html` → `src/menuMain.ts`

### 2.1 标签与面板

| Tab | 主要面板 | 内容 |
|---|---|---|
| 外观 `appearance` | 品种卡、广场饰品、装扮、滑块 | 皮肤选择/预览、衣橱快捷入口、缩放/透明度 |
| 互动 `interact` | 钓鱼卡、猫条卡、技能区 | 玩法开关、投喂、技能安装/启停/广场 |
| 系统 `system` | MCP、显示、表情、键盘、外设、音频、隐私、自启、OBS、直播 | 服务端口、显示器、生气字牌、键盘布局、手柄/数位板、音量、密码防护、自启动、OBS 与直播参数 |

### 2.2 设置传播

```mermaid
sequenceDiagram
    participant U as 用户
    participant M as menuMain.ts
    participant R as Rust
    participant W as 所有窗口
    U->>M: 点击开关 / 拖动滑块
    M->>M: 乐观更新 settings + syncUI()
    M->>R: invoke("update_settings", { patch })
    R->>R: 归一化、应用窗口/托盘/服务、写 settings.json
    R-->>W: emit("kuro-settings", fullSettings)
    W->>W: 刷新界面与引擎状态
```

- 点击采用事件委托：`data-action` / `data-emotion` / `data-treatflavor` 等属性统一分发，最终大多落到 `applySettingsPatch`。
- 滑块拖动时用 `preview_scale` / `preview_opacity` / `preview_sound_volume` 实时预览，`change/pointerup` 才持久化。
- `syncUI()` 负责把设置回填到所有控件，包括 MCP/OBS/直播/隐藏宠物等。
- 语言切换调用 `setActiveLocale` + `applyDomTranslations`，按 `data-i18n` 替换文案。

### 2.3 内嵌技能与衣橱

- `initInlineSkills`：调用 `skills_list` 与 `activity_get_day`，支持安装（`skills_install`）、启停（`skills_set_enabled`）、卸载、打开广场（`skills_open_plaza_url`），并监听 `kuro-skills-updated` 实时刷新。
- `initInlineWardrobe`：快捷渲染导入皮肤、饰品槽与调节坞；IPC 与独立衣橱窗口一致。
- 打开技能窗口由 `skills_open_window` 完成，切换技能通过 `kuro-skill-select` 事件通知已打开的 `skill-host`。

### 2.4 窗口生命周期

- 菜单由托盘或侧边触发，按需创建 `menu` 窗口。
- 失焦/空闲 10 秒自动销毁；关闭代次号防止快速重开竞态。
- macOS 菜单窗口层级为 8（高于普通窗口、低于输入法候选），主窗在菜单打开时降到 3，保证菜单不被遮挡。

---

## 3. 衣橱窗口（`wardrobe`）

入口：`wardrobe.html` → `src/wardrobeMain.ts`

### 3.1 界面组成

- 预设 / 饰品两个标签。
- 预设卡：内置猫、导入角色（2D 精灵 / 程序化 3D / GLB 3D）、缩略图、删除/应用。
- 饰品卡：头饰、脸饰、颈饰、耳机槽，支持颜色与变换调节。
- 原生行：项圈、名牌、耳机开关。
- 导入码输入框：支持 `KCAT0/1-`、`KC-`、`KCA-`。
- 调节坞：位置、缩放、主色/辅色，实时预览。

### 3.2 数据格式

`src/wardrobeTypes.ts` 定义了完整模型：

| 类型 | 用途 |
|---|---|
| `AccessorySlot` / `AccessoryTabSlot` | `headTop` / `face` / `neck` / `headset` |
| `CharacterKind` | `sprite_2d` / `procedural_3d` / `glb_3d` |
| `AccessoryLoadout` | 当前佩戴的饰品、颜色、变换、自定义槽位 |
| `AccessoryPackageSpec` | 饰品包（几何/贴图/挂点/可支持角色） |
| `PlazaAdoptPackage` | 领养包：皮肤 + 饰品 + 自定义部件 + 角色 spec |
| `WardrobeImportedSkin` / `WardrobeImportedAccessory` | 已导入条目 |
| `WardrobeState` | 广场基址、活动饰品、活动资源皮肤、导入列表 |
| `WardrobeSkinAssets` | 皮肤资源（GLB、贴图、部件） |
| `Sprite2DSpec` / `Procedural3DSpec` / `Glb3DSpec` | 三类角色规格 |

### 3.3 缩略图

`wardrobeThumbRenderer.ts` 使用离屏 2D/3D 引擎渲染缩略图，再裁切为 WebP：

- `enqueueCatThumb3D` / `enqueueCatThumb2D` / `enqueueAccessoryThumb3D`。
- `cropCanvasToThumbWebp` 统一裁切。
- `wardrobeMain` 负责缓存、失效（`invalidateChangedSkinThumbs`）、持久化（`persistAndApplyThumb`）。

### 3.4 导入流程

```mermaid
flowchart TD
    A[输入导入码] --> B{以 KCA- 开头?}
    B -->|是| C[resolveAccessoryCode → 预览/导入饰品]
    B -->|否| D[resolveAdoptCode]
    D --> E{离线码?}
    E -->|是| F[解码 KCAT0/1]
    E -->|否| G[请求广场 API KC-]
    F --> H[import_wardrobe_skin]
    G --> H
    H --> I[更新 WardrobeState → 广播 kuro-wardrobe]
```

导入后 Rust 落盘到 `wardrobe-skins/`、`wardrobe-accessories/`，前端根据 `importedAt` 与资源是否存在决定是否失效缓存。

---

## 4. OBS 源与直播窗口

入口：`obs.html` → `src/obsMain.ts`

### 4.1 两种运行模式

| 模式 | 触发 | 数据来源 |
|---|---|---|
| Tauri 直播窗口 | `obs.html?live=1`（窗口 label `live`） | Tauri IPC：并行拉取设置/皮肤/衣橱/游戏/数位板/手柄，并监听全部相关事件 |
| OBS 浏览器源 | 通过 `http://127.0.0.1:<obs_port>/obs?token=...` 加载 | HTTP 静态页 + `EventSource('/obs/events?token=...')` SSE |

### 4.2 页面结构

- `#obs-canvas` / `#obs-canvas-3d`：2D/3D 渲染。
- 直播工具栏：色键颜色、隐藏宠物等。
- AI 气泡：与主窗一致的 Agent 展示。
- URL 覆盖参数：`mode`、`breed`、`collar`、`scale`、`anchor`、`bg`、`bubbles`、`hat`、`layout`、`orient`、`live` 等，便于 OBS 场景直接定制。

### 4.3 状态应用

`applyState()`（`obsMain.ts:1175`）接收全量快照并驱动引擎；`syncObs3D()` 决定 2D/3D；`syncChromaAppearance()` 处理色键背景。

### 4.4 眼睛锚点

- `obsEyeAnchor.ts` 定义 9 个锚点（屏幕中心、四角、四边等）与 `computeAnchoredScreenGaze`。
- 设置项 `obsEyeAnchor` 或 URL 参数 `anchor` 选择锚点。
- 3D 引擎通过 `setScreenGazeAnchor` 让猫看向“屏幕上的你”，OBS 场景中即使猫不在屏幕中央也能自然对视。
- 鼠标位置经 `mapScreenCursorToAnchoredRel` 映射到锚点相对坐标。

### 4.5 资源路由

OBS 页面需要的模型/饰品/皮肤资源由 Rust 提供：

- `/obs/models/blue-fat-fish.glb`
- `/obs/wardrobe-accessory/<id>`
- `/obs/wardrobe-skin-assets/<id>`
- 其他静态资源（路径经过安全清洗）

详见 [05-data-ipc-services.md](./05-data-ipc-services.md)。

---

## 5. 技能沙箱宿主（`skill-host`）

入口：`skill-host.html` → `src/skillHostMain.ts`

### 5.1 安全模型

```mermaid
flowchart LR
    Host[skill-host 窗口] -->|srcdoc 注入| IF[iframe sandbox=allow-scripts]
    IF -->|postMessage 请求| Host
    Host -->|权限校验| Rust[skills_storage_* / activity_* / skill_* ]
    Rust --> Host
    Host -->|postMessage 响应| IF
```

- iframe 仅 `sandbox="allow-scripts"`，**没有** `allow-same-origin`，因此无法读取宿主存储/Cookie。
- 注入严格 CSP：`default-src 'none'`、`connect-src 'none'`，技能无法联网。
- 每次装载生成随机 nonce；宿主只接受 `ev.source === iframe.contentWindow` 且 nonce/`__kuroSkill`/`reqId` 匹配的消息。
- 响应带 `__kuroSkillHost` 与 nonce，防止伪造。
- 能力按 manifest `permissions` 白名单放行。

### 5.2 桥接 API（`window.KuroSkill`）

| 方法 | 说明 |
|---|---|
| `ready` | 技能就绪握手 |
| `pet.getMeta` | 获取当前猫/皮肤元信息 |
| `pet.captureSnapshot` | 请求主窗渲染快照（PNG） |
| `activity.*` | 今日按键/点击/效率等统计 |
| `storage.get` / `storage.set` | 按技能 ID 隔离的 KV |
| `image.savePng` / `image.copyPng` | 保存到桌面/图片目录或剪贴板 |
| `window.openSource` | 打开技能源码/主页 |

宿主监听 `kuro-skill-select`、`kuro-skills-updated`、`kuro-activity-tick`，并在设置/衣橱变化时节流发送 `pet-changed`。

### 5.3 安装与校验

- 技能以 `KCS-` 码或包文件安装。
- Rust 校验 SHA-256、API 版本与入口文件，写入技能目录与 `installed.json`。
- 支持启停、卸载、KV 存储；窗口尺寸由 manifest 的 `window` 规格决定。

---

## 6. 玩法模块

### 6.1 帆船钓鱼

| 文件 | 职责 |
|---|---|
| `src/fishingTypes.ts` | 快照、命令、规则模式、猫条口味、默认值、本地持久化键 |
| `src/fishingDesktop.ts` | 3D 钓鱼控制器（鱼竿、收线、鱼群、皇冠） |
| `src/fishingDesktop2d.ts` | 2D 版本 |
| `src/fishingCatches3d.ts` | 3D 鱼获展示 |
| `src/fishing2dCrown.ts` | 2D 皇冠 |

- 进度键 `kurocat_fishing_v1`，同时通过 Rust `fishing.json` 持久化。
- 打字积累“鱼力/进度”，达到阈值触发抛竿/收线；菜单命令经 `fishing_command_from_menu` → `kuro-fishing-cmd` 广播。
- HUD 覆盖在主窗上，开始/结束时通过 `set_fishing_active` 通知原生（影响隐私与统计）。
- 支持规则模式（如按字数/按时间）与猫条奖励。

### 6.2 猫猫咖啡厅

| 文件 | 职责 |
|---|---|
| `src/catCafeDesktop.ts` | 桌面控制器，协调 3D 场景与 HUD |
| `src/catCafe3d.ts` | 3D 吧台、手冲、杯子、拉花 |
| `src/catCafeLatteArt.ts` | 拉花交互叠加层 |
| `src/catCafeAudio.ts` | 环境音与操作音 |
| `src/catCafeTypes.ts` | 阶段、饮品、状态类型 |

- 阶段：`grinding → pouring → frothing → serving → waiting → sipping`。
- 打字活动计入制作进度；完成可“现点现喝”，记录当日杯数与饮品。
- 持久化键 `kurocat_desktop_cafe_v1`（当日杯数、饮品、环境音、托盘）。
- 开启时强制 3D（`wants3DNow`），并广播 `kuro-cafe-state` 供其他窗口同步。

### 6.3 针织与圣诞帽

| 文件 | 职责 |
|---|---|
| `src/knittingState.ts` | 状态、目标时长、持久化键 `kurocat_knitting_v1` |
| `src/knitting3d.ts` | 3D 毛线球、织针、可穿戴圣诞帽 |
| `src/knitting2dSantaHat.ts` | 2D 圣诞帽绘制 |

- 目标 5400 秒；解锁后有 18 分钟上限。
- 主窗维护 `knittingPersisted`，15 秒节流持久化，并用 `BroadcastChannel('kurocat-knitting-v1')` 跨窗口同步。
- 3D 引擎负责累计与动画，主窗回写并处理与金冠/头饰的互斥。
- 圣诞帽气泡用于提示进度/互动。

### 6.4 猫条投喂

- `src/treatTypes.ts` 定义口味（`TREAT_FLAVORS`）与状态快照。
- 菜单 `start_treat_feed_from_menu` 触发；主窗进入 `startTreatMode`，鼠标拖动猫条，猫跟随/咬。
- 结束后 `set_treat_active(false)` + `record_treat_fed(flavor)` 持久化计数与偏好。
- 钓鱼奖励也可消耗猫条（`consumeFishingTreatOnSnapshot`）。

### 6.5 换猫过场（老吴交接）

- `src/handoverStage.ts` 定义舞台几何与宿主接口；`src/siameseHandover.ts`、`src/handoverLite/*` 提供轻量动画资源与角色。
- 切换内置 3D 猫时，若 `laoWuHandover` 开启，先让旧猫“交接”给新猫。
- 过场期间原生 `handover_stage` 临时扩展窗口舞台，结束后恢复；取消时广播 `kuro-handover-stage-cancelled`。
- `handoverLite` 包含预渲染帧/图层，兼容旧版 Safari（macOS 10.15）。

---

## 7. `local/`：fork 定制层

本仓库是上游 fork，所有本地定制集中在两个目录，上游文件只保留 `LOCAL-FORK:` 标记与一行调用：

- 前端：`src/local/`
- 后端：`src-tauri/src/local/`

### 7.1 前端定制

| 文件 | 作用 |
|---|---|
| `index.ts` | 唯一入口，聚合导出所有定制 |
| `overrides.css` / `menu-overrides.css` | AI 气泡尺寸/间距、菜单愤怒盘标签布局 |
| `bubblePolicy.ts` | 乱序丢弃、TTL、耗时标签、按 workspace 折叠、阶段提示、可见 pill |
| `bubbleUi.ts` | 气泡悬浮提示、点击跳转、向原生上报命中矩形 |
| `media.ts` / `mediaWiring.ts` | 音频播放 2 秒后自动戴耳机，静音 6 秒后摘 |
| `angerPlate.ts` / `angerPlateWiring.ts` | 逐字排版的愤怒字牌、生命周期、3D billboard |
| `grumpy.ts` | 把写死的“打字越猛越生气”参数外置为可调预设 |
| `companionWiring.ts` | 气泡事件守卫与展示后钩子 |
| `strings.ts` | 新增文案 |

### 7.2 后端定制

| 文件 | 作用 |
|---|---|
| `local/mod.rs` | 唯一入口 |
| `bubble_hit.rs` | 气泡命中矩形（配合动态点击穿透） |
| `media_activity.rs` | macOS CoreAudio 判断媒体是否真在播放 |
| `orca_jump.rs` | 点击气泡跳回 Orca 会话/复制标签 |
| `obs_gate.rs` | Agent 事件 100ms 节流后送 OBS |

> 修改这些文件不会与上游冲突；若要改上游文件，必须在 `LOCAL_FORK.md` 允许的分区规则内，并计入“22 个调用点”预算。

---

## 8. Android 入口

入口：`android-web.html` → `src/androidEntry.ts`

- 不使用 `@tauri-apps/api`，通过原生注入的 `window.KuroAndroidHost` 通信：
  - `getSettings` / `setSettings`
  - 钓鱼/针织 JSON 同步
  - 投喂结束同步
  - 拖拽请求
  - 内存裁剪提示
- 角色分 `preview` 与 `overlay` 两种模式，overlay 才响应部分触摸。
- 输入法文本增量会合成为左右手 VK，驱动打字动画。
- 默认 `renderMode='2d'`；仅 `naiwa` 或显式 3D 时启用 3D；无原生推送时 900ms 后自动启动 2D。
- 功能范围：宠物、钓鱼、针织/圣诞帽、投喂、3D/2D；**不含**菜单、衣橱、OBS、技能、猫咖。

构建产物进入 `android/app/src/main/assets/web`，由 `WebViewAssetLoader` 以 `https://appassets.androidplatform.net/assets/web` 提供。详见 [06-build-run-deploy.md](./06-build-run-deploy.md)。
