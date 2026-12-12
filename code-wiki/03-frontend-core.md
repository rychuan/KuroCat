# 03 · 前端核心：渲染、输入与角色系统

前端使用原生 TypeScript + DOM（无框架），产物为多页面静态资源。核心是两套渲染引擎与一条从原生钩子到动画的输入管线。

---

## 1. 入口与启动流程

### 1.1 页面入口

| HTML | 入口模块 | 说明 |
|---|---|---|
| `index.html` | `src/main.ts` | 宠物主窗口，负责引擎、玩法 HUD、AI 气泡 |
| `menu.html` | `src/menuMain.ts` | 设置菜单 |
| `wardrobe.html` | `src/wardrobeMain.ts` | 衣橱 |
| `obs.html` | `src/obsMain.ts` | OBS 源 / 直播窗口 |
| `skill-host.html` | `src/skillHostMain.ts` | 技能沙箱宿主 |
| `android-web.html` | `src/androidEntry.ts` | Android 单页 |

### 1.2 `main.ts` 启动顺序

`bootstrap()`（`src/main.ts:4524`）大致流程：

1. **并行拉取**：`get_settings`、`get_cats`、`get_wardrobe_state`、`get_app_version`、`get_resolved_locale`、`get_admin_status`、`get_fishing_state`、`get_knitting_state`。
2. **预载资源**：当前皮肤/饰品的 2D/3D 资源（GLB、贴图、SVG 部件）。
3. **合并状态**：`localStorage` 中的玩法/针织快照与后端快照按“本地优先”合并，并回写后端，避免多窗口/崩溃导致丢进度。
4. **过滤下架品种**：内置品种列表变化时剔除已不存在的 ID。
5. **设置语言**：`setActiveLocale` + `onLocaleLoaded` 后再翻译 DOM。
6. **无 Tauri 回退**：开发态直接打开 Vite 页面时，从 URL 参数构造演示状态（`?cafe=1`、`?fishing=1`、`?peek=`、`?privacy=1`、`?santaBubble=1`）。
7. **订阅事件**：`kuro-settings`、`kuro-cats`、`kuro-wardrobe`、`kuro-input`、`kuro-agent-event`、`kuro-cursor`、玩法命令等。
8. **首次渲染**：`syncMenuUI()` 末尾调用 `activateRenderEngine()`（`src/main.ts:3078`）创建/切换引擎。

> 引擎不在模块顶层创建，是为了保证设置、皮肤、衣橱、语言、玩法状态都已就绪，避免闪帧或错误尺寸。

### 1.3 引擎选择：`wants3DNow()`

`src/main.ts:2814` 决定当前使用 2D 还是 3D：

- 强制 3D：当前角色为 `naiwa`/程序化 3D/GLB 角色、猫咖模式、以及角色 `characterKind` 为 `procedural_3d`/`glb_3d`。
- 强制 2D：用户设置 `renderMode='2d'`、大肥鱼、尾巴选键进行中、Win7 ULW、WebGL 不可用或 3D 初始化失败。
- 其余按 `settings.renderMode`。

`activateRenderEngine()` 负责在 2D/3D 间迁移，并保留钓鱼、喂食、尾巴选键等瞬时状态；3D 引擎惰性 `import()`，失败自动回退 2D。空闲 12s/8s 后会回收 3D 资源（`disposeEngine3D`）。

---

## 2. 2D 引擎：`KuroCatEngine`

文件：`src/catEngine.ts`（约 12.4k 行）
类：`KuroCatEngine`（`310`），构造器（`2542`）：

```ts
new KuroCatEngine(canvas, { embedded?: boolean, allowDeepSleepFreeze?: boolean })
```

### 2.1 公开 API

| 分类 | 方法 | 说明 |
|---|---|---|
| 生命周期 | `start()` / `stop()` / `resize()` / `setDisplaySleeping()` | 启动渲染循环、响应窗口缩放、显示器睡眠时降频 |
| 外观 | `setCatAppearance(breedId, skin?)` | 应用内置/自定义皮肤 |
| | `setPlazaSprite2D(spec)` | 应用社区 2D 精灵角色 |
| | `setKeyboardConfig(layout, orientation, white)` | 切换 65/98/108/macbook 与朝向 |
| | `setTailKeyConfig()` / `setNameTag()` | 尾巴敲键与名牌 |
| 状态 | `setPrivacyMode()` / `setThinkingMode()` / `setGameActive()` | 隐私捂眼、思考姿势、游戏模式 |
| | `setCrownVisible()` / `setSantaHatVisible()` | 钓鱼皇冠、针织圣诞帽 |
| | `setFpsCap()` / `setEyeGazeMode()` / `setRenderScale()` / `setChromaKeyBg()` | 性能与画面 |
| 贴边 | `setPeekEdge()` / `setPeekPreview()` / `getPeekEdge()` | `none/left/right` |
| 输入 | `onKeyDown()` / `onKeyUp()` / `onGlobalMouseMove()` / `onMouseDown()` / `onMouseUp()` / `onMouseWheel()` / `onWindowCursor()` / `onTrackpad()` | 由 `main.ts` 统一分发 |
| 命中 | `hitTestKeyAtClientPoint()` / `hitTestCatZoneAtClientPoint()` / `hitTestNameTagAtClientPoint()` / `clientToLogical()` / `getKeyboardClientBounds()` | 动态穿透与交互区域 |
| 投喂 | `startTreatMode()` / `stopTreatMode()` / `setTreatPointer()` / `getTreatStatus()` | 猫条拖动 |
| 演示 | `triggerCuriousDemo()` / `triggerCrossDemo()` / `triggerSleepDemo()` / `triggerHappyDemo()` / `triggerWakeDemo()` / `triggerTailPatDemo()` 等 | 表情与动作触发（也供 Agent 使用） |
| 回调 | `onDeepSleep` / `onInteractionSync` / `onTreatUpdate` | 与宿主同步 |

### 2.2 内部子系统

```mermaid
flowchart TB
    E[KuroCatEngine]
    E --> Rig[精灵骨骼 & 弹簧阻尼]
    E --> Paw[PawState 爪子状态机]
    E --> Tail[尾巴 IK / 摆动]
    E --> KB[键盘状态机 keyAnims]
    E --> Bubble[按键气泡池]
    E --> FX[思考/呼吸/贴边特效]
    E --> NameTag[CatNameTag2D]
    E --> Trackpad[Trackpad 可视化]
    E --> Adapters[外部角色渲染器<br/>DaFeiYu / AnimeChibi2D / PlazaSprite2D]
```

- **弹簧阻尼**：内部 `Spring` 类以 240Hz 子步驱动呼吸、挤压、贴边位移，保证不同帧率下手感一致。
- **爪子状态机**：`PawState` 含位置/速度/目标/模式，`PawMode` 覆盖 idle、curled、poke、mouse、gamepad、privacy、groom、knead 等；`updatePaw()` 每帧求解。
- **键盘**：`keyAnims` 以 `KeySpec.id` 记录按下与按压量；键盘整体绘制到离屏 canvas 缓存（`kbCacheCanvas`），仅在布局/主题变化时重绘。
- **按键气泡**：`KeyBubble` 池 + `layoutBubbles()`，支持多键同时按下、堆叠与渐隐。
- **特效**：`drawCatAliveFx`（呼吸/眨眼）、`drawThinkFxParticles`（思考）、`drawScreenEdgePeekPaws`（贴边爪）。
- **外部角色**：大肥鱼、二次元 chibi、社区 2D 精灵分别由独立 renderer 绘制，引擎负责统一输入与生命周期。

### 2.3 渲染节奏

`RenderPacingTier` 分为 `action / ambient / idle / sleep`：

- `action`：有按键/鼠标/互动，满帧或 `fpsCap`。
- `ambient`：轻微待机动画，降低帧率。
- `idle`：长时间无输入，进一步降频。
- `sleep`：显示器睡眠/深度休眠，几乎不绘制。

`computePacingTier()` 与 `getTargetIntervalMs()` 负责切换，避免桌面常驻时持续占用 CPU/GPU。

---

## 3. 3D 引擎：`KuroCatEngine3D`

文件：`src/catEngine3d.ts`（约 10k 行）
类：`KuroCatEngine3D`（`1402`），构造器（`2048`）：

```ts
new KuroCatEngine3D(canvas, { embedded?: boolean, stageHost?: HandoverStageHost })
```

### 3.1 场景与渲染器

- `WebGLRenderer`：抗锯齿、透明清屏、sRGB 输出、`localClippingEnabled`；像素比限制为 `min(1.25, devicePixelRatio)` 以省电。
- 相机：`PerspectiveCamera(22, 1.35, 0.1, 100)`，轻微俯视。
- 桌面：`KeyboardAndMouse3D` 负责键盘、鼠标、触控板、键帽位移与尾/爪世界坐标。
- 光照：环境光 + 主光 + 轮廓光；GLB 角色使用动漫材质与专门灯光。

### 3.2 公开 API

| 分类 | 方法 | 说明 |
|---|---|---|
| 生命周期 | `start()` / `stop()` / `resize()` / `renderSnapshot()` | 渲染循环、快照（技能/分享） |
| 皮肤 | `setCatSkin(skin)` / `transitionToSkin(next, prev?)` | 应用皮肤、老吴交接过场 |
| 角色 | `setPlazaCustomCharacter(input)` | 社区程序化/GLB 角色 |
| 风格 | `setRenderStyle('3d'|'2d')` / `setCollar()` / `setPlushFur()` / `setRedRibbon()` | 渲染风格与外观配件 |
| 外设 | `setHeadphones()` / `setTabletActive()` / `setGamepadActive()` / `onGamepadState()` | 耳机、数位板、手柄 |
| 桌面 | `setKeyboardConfig()` / `setTrackpad()` / `onTrackpad()` / `setTailKeyConfig()` | 键盘/触控板/尾巴 |
| 视角 | `addOrbitDelta()` / `resetOrbit()` / `setScreenGazeAnchor()` | 轨道视角与视线锚点 |
| 贴边 | `setPeekEdge()` / `setPeekPreview()` | 与 2D 一致 |
| 输入 | `onKeyDown()` / `onKeyUp()` / `onGlobalMouseMove()` / `onWindowCursor()` / `onMouseDown()` / `onMouseUp()` / `onMouseWheel()` | 与 2D 对齐 |
| 交互 | 投喂、针织/圣诞帽、演示动作（`trigger*`） | 与 2D 能力对齐 |
| 回调 | `onDeepSleep` / `onInteractionSync` / `onTreatUpdate` / `onKnittingChange` | 宿主同步 |

### 3.3 模型类型

```mermaid
flowchart LR
    Skin[CatSkinConfig] --> Proc[程序化坐姿猫<br/>Lathe 一体身形 + TaperTube 四肢/尾]
    Skin --> Naiwa[Naiwa 3D<br/>GLB 桌面骨架适配器]
    Skin --> Plaza[社区角色]
    Plaza --> P3D[PlazaProcedural3DAdapter]
    Plaza --> GLB[PlazaGlb3DAdapter<br/>GLB 人形 + TwoBoneIK]
    Proc --> Fur[FurShaderSystem 毛发材质]
    Naiwa --> Fur
    GLB --> Anime[动漫材质/表情 morph/眼神]
```

- **程序化猫**：`LatheGeometry` 旋转体生成身体，`TaperTube3D` 生成手臂与尾巴；`catRoot.scale=0.90`，`headMount` 作为帽子/耳机/名牌挂点。
- **Naiwa**：通过 `NaiwaCharacter3D` 适配器驱动 GLB 桌面骨架，含独立手势/手臂覆盖层（`naiwaDeskGlbDev.ts`，开发态渲染器）。
- **社区角色**：`Character3DAdapter` 契约统一 `update(frameState)`，支持程序化与 GLB 两种实现。
- **毛发**：`FurShaderSystem` 为身体/耳朵/尾巴/手臂/爪子生成自发光 Shader 材质，支持调色板、形变、绒布壳层（plush）。
- **骨骼/IK**：GLB 人形使用 `TwoBoneIKSolver` 与 `CharacterSpaceBoneRotator`，把爪子目标转换为骨骼旋转。

### 3.4 自定义角色适配器契约

`src/customCharacterTypes.ts` 定义了每帧状态与适配器接口：

```ts
interface Character3DFrameState {
  root: { position; rotation; scale };
  paws: { left; right; tail };      // 世界目标
  pawMode: PawMode;
  gaze: { x; y };
  blinkAmt; happyAmt; thinkAmt; ... // 表情权重
  renderStyle: '3d' | '2d';
  skin: CatSkinConfig;
  // 钓鱼、配饰挂点等
}

interface Character3DAdapter {
  id: string;
  root: THREE.Object3D;
  setVisible(v: boolean): void;
  update(frame: Character3DFrameState): void;
  onKeyDown?(vk: number): void;
  onTapZone?(zone: string): void;
  syncDeskTransform?(...): void;
  updateFishingPose?(...): void;
  getAccessoryFit?(): Character3DAccessoryFit;
  setSkin?(skin: CatSkinConfig): void;
}
```

新增角色类型时，优先实现该适配器，而不是改引擎主循环。

---

## 4. 输入管线

### 4.1 事件形状

```ts
type InputEvent =
  | { kind: 'keyDown'; vk: number; scan: number; repeat: boolean }
  | { kind: 'keyUp'; vk: number; scan: number }
  | { kind: 'trackpad'; points: PadPoint[] }
  | { kind: 'mouseDown'; button: string; point?: PadPoint }
  | { kind: 'mouseUp'; button: string }
  | { kind: 'mouseWheel'; delta: number }
  | { kind: 'mouseMove'; x: number; y: number; nx: number; ny: number }
  | { kind: 'privacyTyping' };
```

（`src/main.ts:183`）

### 4.2 分发

`handleKuroInput(p)`（`src/main.ts:5306`）按 `kind` 分流，并始终作用于“当前引擎”：

```mermaid
flowchart TD
    I[kuro-input] --> H{kind}
    H -->|keyDown| KD[钓猫/咖啡模式短路?]
    KD -->|否| Tail{尾巴选键打开?}
    Tail -->|是| Switch[resolveKeyByVk 切换尾巴键]
    Tail -->|否| EK[engine.onKeyDown(vk, repeat)]
    H -->|keyUp| EU[engine.onKeyUp(vk)]
    H -->|mouseMove| MM[拖拽速度 + onGlobalMouseMove(nx,ny)]
    H -->|mouseDown/Up| MB[onMouseDown/Up]
    H -->|mouseWheel| MW[onMouseWheel(delta)]
    H -->|trackpad| TP[onTrackpad(points)]
    H -->|privacyTyping| PV[onPrivacyTyping]
```

- macOS 热路径使用 `window.__kuroDispatchInput(json)` 零拷贝桥（在 `main.ts:5472` 赋值），避免 JSON 序列化二次开销；`listen('kuro-input')` 仍保留给 Windows/Linux 与回退。
- 光标信息通过 `kuro-cursor` 或 `__kuroDispatchCursor` 驱动 `onWindowCursor`，用于“光标靠近时看鼠标/被摸头/悬停淡出”。
- 手柄通过 `kuro-gamepad` 以快照推送，`handleKuroGamepad` 更新 `gamepadActive` 并每帧喂给 3D 引擎。

### 4.3 键位解析

- `keyboardLayout.ts` 定义 `KeySpec.vkCodes`、三套布局（65/98/108）与 MacBook 布局。
- `resolveKeyByVk(vk, layoutId)` 返回 `KeySpec`；`formatBubbleForVk` 生成按键气泡文本。
- 3D 侧 `KeyboardAndMouse3D.resolveKey(vk)` 同样调用该函数，并维护每个键的 3D 几何与按压动画。
- 尾巴敲键：`settings.tailKeyMode`（如 `off`/`random`/`ids`）+ `tailKeyIds` 决定哪些键交给尾巴。

---

## 5. 皮肤与角色系统

### 5.1 `CatSkinConfig` 与解算

- `CatSkinConfig`（`src/catSkins.ts:51`）字段全部可选：毛色、花纹、眼睛/瞳孔/异色瞳、鼻子、嘴、眉毛、胡须、腮红、脸型轮廓、耳朵形状、斑点等。
- `resolveCustomSkin(raw)` 产出完全填充的 `ResolvedSkin`，`resolveCatContour` 归一化脸型轮廓。
- 内置猫在 `src/builtinCats.ts`（`BUILTIN_WEB_CATS`），奶蛙预设见 `naiwaSkinConfig.ts`。
- Rust 侧 `cats.rs` 维护同名 schema，并通过 MCP `get_cat_schema` 对外暴露，便于 AI 直接生成新猫。

### 5.2 角色种类

| 类型 | 来源 | 渲染 |
|---|---|---|
| 内置参数猫 | `builtinCats.ts` | 2D Canvas / 3D 程序化 |
| 自定义参数猫 | `cats.json` / MCP / UI | 2D / 3D |
| 大肥鱼 `dafeiyu` | 内置 | 2D 专用 renderer |
| 奶蛙 `naiwa` | 内置 | 3D GLB 桌面骨架 |
| 社区 2D 精灵 | 领养码/衣橱导入 | `PlazaSprite2DRenderer` |
| 社区程序化 3D | 领养码 | `PlazaProcedural3DAdapter` |
| 社区 GLB 3D | 领养码 | `PlazaGlb3DAdapter` |
| 二次元 chibi | 内置/社区 | `AnimeChibi2DRenderer` |

`characterKind` 字段（`sprite_2d` / `procedural_3d` / `glb_3d`）决定引擎维度与适配器。

### 5.3 配饰与衣橱合成

- 数据模型：`AccessoryLoadout`（头饰/脸饰/颈饰/耳机 + 颜色 + 变换 + 自定义/社区槽位）、`PlazaAdoptPackage`（皮肤 + 饰品 + 自定义部件 + 角色 spec）。
- 3D：`AccessoryStage3D.apply(loadout)` 把饰品挂到 `headMount` 等挂点，按角色 `getAccessoryFit()` 适配。
- 2D：`drawAccessories2D` / `drawCustomParts2D` 逐层绘制；异色瞳等由 overlay 处理。
- 名牌：`catNameTag.ts` 管理每猫配置，`catNameTag2d.ts` / `catNameTag3d.ts` 分别渲染金属/材质效果。
- 切换皮肤时通过 `syncEngine2DState()` / `syncEngine3DState()` 全量下发，避免增量状态不一致。

### 5.4 领养码

`wardrobeCodec.ts`：

- `KCAT1-`：zlib + base64url 压缩离线包；`KCAT0-`：原始 JSON + base64url。
- `KC-XXXXXX`：广场 API 拉取；`KCA-`：饰品码。
- `resolveAdoptCode` 依次尝试离线码 → 广场码 → 官方预设种子。
- 导入落盘由 Rust `import_wardrobe_skin` / `import_wardrobe_accessory` 完成，前端只负责解析与校验。

---

## 6. AI 陪伴气泡

### 6.1 事件

`AgentCompanionEvent`（`src/agentCompanion.ts:28`）：

```ts
{
  kind: 'status' | 'action' | 'bubble';
  status?: 'idle' | 'thinking' | 'working' | 'done' | 'error' | ...;
  action?: 'wave' | 'nod' | 'type' | ...;
  source: 'claude' | 'cursor' | 'codex' | 'orca' | ...;
  session?: string;      // 多会话槽位
  text?: string;
  tool?: string;
  ttlMs?: number;
  ts?: number;
  cost?: number; currency?: string;
  inputTokens?: number; outputTokens?: number;
  cacheReadTokens?: number; cacheWriteTokens?: number;
  mainAgentState?: string;
}
```

### 6.2 控制器

`AgentCompanionController`（`agentCompanion.ts:248`）只依赖引擎能力的子集（`AgentCompanionTarget`），因此 2D/3D 通用：

- `handleEvent`：按 `session` 归并、去重、限流、TTL。
- `dispatchAction`：映射为 `trigger*` 动画。
- `startAutoTyping`：在左右手键池中随机取键，驱动按键与气泡，模拟“AI 正在打字”。
- `notifyRealUserInput`：真人按键立即打断自动打字，避免抢戏。
- `showBubble` / `flushBubbleRender`：聚合渲染，减少 DOM 操作。
- `syncThinking` / `syncTyping`：驱动思考姿势与打字姿态。

### 6.3 气泡定位与扩窗

- `computeAgentBubbleAnchor` 根据舞台高度、贴边、2D/3D、键盘布局、耳机、品种、头饰档位计算气泡底部位置与内置头部空间。
- `computeAgentBubbleStackLayout` 在多会话堆叠时计算 `bottomPx` / `headroomPx` / 是否被裁切。
- 空间不足时调用 Rust `set_agent_bubble_headroom` 临时扩高窗口（最多 220 逻辑像素），并通过 `kuro-bubble-headroom-sync` 同步逻辑 insets。
- `local/bubblePolicy.ts` 进一步处理乱序丢弃、TTL、按 workspace 折叠、可见 pill 选择等 fork 定制。

---

## 7. 音频、毛发与名牌

- **音频**：`src/audio.ts` 的 `catAudio` 全部程序化合成（Web Audio），包含敲键、鼠标点击、呼噜、尾巴、投喂等；支持音量/静音/打字音/呼噜独立开关。
- **毛发**：`FurShaderSystem` 为 3D 猫生成毛皮材质，支持调色板、形变、绒布壳层；2D 侧以渐变/阴影模拟。
- **名牌**：每只猫独立配置（文本、材质、位置），3D 用 billboard 与材质光照，2D 用 canvas 绘制。
- **帽饰互斥**：圣诞帽、钓鱼皇冠、衣橱头饰共用头部空间，切换时自动卸下冲突项（`main.ts` 衣橱协调逻辑）。

---

## 8. 前端性能与稳定性

| 机制 | 说明 |
|---|---|
| 引擎惰性加载 | 3D 引擎与玩法控制器动态 `import()`，失败回退 2D |
| 资源回收 | 空闲 12s/8s 释放 3D 纹理/几何；WebView 进程由原生周期回收 |
| 离屏缓存 | 2D 键盘、缩略图、名牌纹理缓存 |
| 帧率上限 | `settings.fpsCap` 与 pacing tier 双重限制 |
| 深度休眠 | 显示器睡眠时停止渲染，唤醒后恢复 |
| 上下文丢失 | `webglcontextlost` 时提示并尝试重建/回退 2D |
| 状态合并 | `localStorage` 与后端快照按本地优先合并，避免多窗口覆盖 |
| 事件节流 | 气泡、OBS、自动打字均有限流 |

---

## 9. 关键类型速查

| 类型 | 文件 | 用途 |
|---|---|---|
| `KuroCatEngine` / `PeekEdge` | `src/catEngine.ts` | 2D 引擎 |
| `KuroCatEngine3D` | `src/catEngine3d.ts` | 3D 引擎 |
| `CatSkinConfig` / `ResolvedSkin` / `CatContourResolved` | `src/catSkins.ts` | 皮肤 |
| `Character3DFrameState` / `Character3DAdapter` / `Character3DAccessoryFit` | `src/customCharacterTypes.ts` | 3D 角色契约 |
| `KeySpec` / `KeyboardLayoutDef` / `KeyboardLayoutId` | `src/keyboardLayout.ts` | 键位布局 |
| `AccessoryLoadout` / `PlazaAdoptPackage` / `WardrobeState` | `src/wardrobeTypes.ts` | 衣橱 |
| `AgentCompanionEvent` / `AgentBubbleAnchorInput` / `AgentBubbleStackLayout` | `src/agentCompanion.ts` | AI 气泡 |
| `InputEvent` / `WindowCursorInfo` | `src/main.ts` | 输入与光标 |
| `FishingSnapshot` / `FishingMenuCommand` | `src/fishingTypes.ts` | 钓鱼 |
| `PadPoint` / `Trackpad` | `src/trackpad.ts` | 触控板 |
| `PetInteractionEvent` | `src/petInteraction.ts` | 互动 |
| `HandoverStageGeometry` / `HandoverStageHost` | `src/handoverStage.ts` | 换猫舞台 |

下一章：[04-windows-features.md](./04-windows-features.md) 介绍各窗口与玩法控制器的组织方式。
