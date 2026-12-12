# 05 · 数据、IPC 与本地服务

本篇说明 KuroCat 的持久化文件、前后端契约，以及三个对外集成面：MCP、OBS、Orca Bridge。掌握这些内容即可做自动化、Agent 集成或跨进程扩展。

---

## 1. 数据目录

所有数据位于应用数据目录（`config::app_data_dir()`）：

| 平台 | 路径 |
|---|---|
| Windows | `%APPDATA%\kuro-cat-pet` |
| macOS | `~/Library/Application Support/kuro-cat-pet` |
| Linux | `~/.config/kuro-cat-pet` |

目录内容：

| 路径 | 内容 | 写入方 |
|---|---|---|
| `settings.json` | 全部 `AppSettings` | `config.rs` |
| `cats.json` | 内置覆盖 + 自定义皮肤 | `cats.rs` |
| `wardrobe.json` | 衣橱状态（活动饰品、导入列表等） | `wardrobe.rs` |
| `wardrobe-skins/` | 导入的角色包与资源 | `wardrobe.rs` |
| `wardrobe-accessories/` | 导入的饰品包 | `wardrobe.rs` |
| `wardrobe-thumbs/` | 缩略图缓存（WebP） | `wardrobe.rs` / 前端生成后保存 |
| `dropin-packs/` | 拖入式离线包（启动时导入） | `config.rs` / `wardrobe.rs` |
| `skills/` | 技能包与运行文件 | `skills.rs` |
| `skills/installed.json` | 技能注册表 | `skills.rs` |
| `activity_stats.json` | 按键/点击统计、上下班 | `activity_stats.rs` |
| `fishing.json` | 钓鱼进度 | `progress.rs` |
| `knitting.json` | 针织进度 | `progress.rs` |
| `exports/` | 技能保存的 PNG | `skills_image.rs` |
| `privacy.log` | 隐私事件（不含按键内容） | `privacy.rs` |
| `kurocat.wake` | 单实例唤醒标记 | `lib.rs` |
| `orca-plugin/` / `dsh-plugin/` / `opencode-plugin/` | 桥接插件副本 | `mcp.rs` |
| `models/blue-fat-fish.glb` | OBS 大肥鱼模型 | `obs.rs` |

> `settings.json`、`cats.json` 支持外部编辑：存储监听线程 400ms 轮询并热重载，适合脚本化配置。

---

## 2. 核心数据格式

### 2.1 `settings.json`（`AppSettings`）

`camelCase` 的扁平 JSON，完整字段见 [02-backend-rust.md](./02-backend-rust.md#3-appsettings设置模型)。示例（节选）：

```json
{
  "scale": 1.0,
  "opacity": 1.0,
  "alwaysOnTop": true,
  "clickThroughLocked": false,
  "renderMode": "3d",
  "catBreed": "black",
  "keyboardLayout": "macbook",
  "keyboardOrientation": "front",
  "soundEnabled": true,
  "soundVolume": 0.8,
  "privacyPasswordGuard": true,
  "mcpEnabled": true,
  "mcpPort": 27420,
  "obsEnabled": false,
  "obsPort": 27421,
  "obsEyeAnchor": "center",
  "language": "zh-CN",
  "catNameTags": {
    "black": { "text": "小黑", "material": "silver" }
  }
}
```

### 2.2 `cats.json`（`CatSkinConfig`）

顶层为猫列表/映射，每条包含 `id`、`name`、以及大量可选外观字段（毛色、花纹、脸型、耳朵、眼睛、鼻子、嘴、胡须、腮红、斑点）。完整 schema 可通过 MCP 工具 `get_cat_schema` 获取，或阅读 `src-tauri/src/cats.rs` 与 `src/catSkins.ts`。

### 2.3 衣橱（`WardrobeState`）

```ts
{
  plazaBaseUrl: string;
  activeAccessories: AccessoryLoadout;
  activeSkinAssetsId?: string;
  importedSkins: WardrobeImportedSkin[];
  importedAccessories: WardrobeImportedAccessory[];
}
```

- `AccessoryLoadout` 含 `headTop/face/neck/headset`、颜色、`transforms`、自定义槽位。
- `PlazaAdoptPackage` 是领养码解码后的包格式（`schemaVersion: 1`），可包含 `skin`、`accessories`、`customParts2D/3D`、`sprite2d`、`procedural3d`、`glb3d`。

### 2.4 技能包

`SkillPackage`（`skills.rs:224`）与注册表 `SkillRegistryEntry`（`169`）主要字段：

| 字段 | 说明 |
|---|---|
| `id` | 技能唯一 ID |
| `name` / `version` / `author` | 元信息 |
| `apiVersion` | 当前支持 `1` |
| `permissions` | 能力白名单 |
| `window` | 默认窗口尺寸/最小尺寸/可缩放 |
| `entry` | 入口 HTML |
| `sha256` | 包校验 |
| `enabled` | 是否启用 |

技能 KV 存储按技能 ID 隔离，通过 `skills_storage_get/set` 访问。

### 2.5 玩法进度

| 文件 | 关键字段 | 备注 |
|---|---|---|
| `fishing.json` | 鱼力、鱼获、猫条、规则模式、时间戳 | 与前端 `kurocat_fishing_v1` 合并 |
| `knitting.json` | 累计秒数、解锁状态、圣诞帽 | 与 `kurocat_knitting_v1` 合并 |
| `activity_stats.json` | 每日按键/点击、效率曲线、上下班配置 | 支持 24h 统计与打卡 |

进度文件采用“临时文件 + rename”并保留 `.bak`，读取失败时回退备份；同时能从旧版 LevelDB 字节中提取 JSON 做迁移（`progress.rs`）。

---

## 3. IPC 契约

### 3.1 命令调用

```ts
import { invoke } from '@tauri-apps/api/core';

const settings = await invoke<AppSettings>('get_settings');
await invoke('update_settings', { patch: { scale: 1.2 } });
```

约定：

- 命令名 snake_case，参数对象 camelCase（Tauri 自动映射）。
- 返回 `Result<T, String>`；前端对非关键错误通常 `.catch(() => {})` 静默。
- 文件/网络类命令可能耗时，前端应避免在动画帧内同步等待。

### 3.2 事件订阅

```ts
import { listen, emit } from '@tauri-apps/api/event';

await listen<InputEvent>('kuro-input', (ev) => handleKuroInput(ev.payload));
await listen<AppSettings>('kuro-settings', (ev) => applySettings(ev.payload));
```

约定：

- 事件名以 `kuro-` 前缀区分应用事件。
- payload 为 camelCase JSON；部分历史事件为字符串（如 `kuro-privacy` 的 `"true"`）。
- 高频事件（`kuro-input`、`kuro-cursor`）禁止在回调内做重 IO。

### 3.3 macOS 零拷贝桥

为降低高频输入的序列化开销，macOS 的原生热路径直接调用：

```ts
window.__kuroDispatchInput(jsonString);
window.__kuroDispatchCursor(jsonString);
window.__kuroDispatchGamepad(jsonString);
```

这些函数在 `main.ts` 初始化时挂载，内部复用与 `listen('kuro-input')` 相同的处理函数。其他平台仍走标准事件。

### 3.4 跨窗口通信

- `localStorage`：玩法/针织等轻量状态，配合 `storage` 事件。
- `BroadcastChannel`：针织状态跨窗口同步（`kurocat-knitting-v1`）。
- Rust 广播：设置、皮肤、衣橱、Agent 事件等由后端统一分发，保证多窗口一致。

---

## 4. MCP 服务

### 4.1 传输

| 模式 | 入口 | 说明 |
|---|---|---|
| stdio | `KuroCat --mcp` | Agent 客户端（Claude Code/Cursor 等）以子进程拉起，JSON-RPC over stdin/stdout |
| HTTP | `POST http://127.0.0.1:27420/mcp`（或 `/`） | JSON-RPC 2.0，支持批量；`GET /mcp` 返回 405，`DELETE /mcp` 返回 204 |
| 健康检查 | `GET /health` 或 `/` | 返回服务信息 |
| 单向事件 | `POST /hook`、`POST /agent/event` | Hook/Orca 上报，不返回 JSON-RPC 结果 |

- 默认端口 `27420`（`settings.mcpPort`，0 回落 27420）。
- 仅绑定 `127.0.0.1`；校验 `Host`、`Origin`、`Sec-Fetch-Site`、`Content-Type`。
- 最大并发 64；MCP 请求体上限 2MB，hook 上限 512KB。
- 协议版本协商：`2025-06-18` / `2025-03-26` / `2024-11-05`。

### 4.2 JSON-RPC 方法

`initialize`、`ping`、`tools/list`、`tools/call`。

### 4.3 工具列表（10 个）

| 工具 | 作用 |
|---|---|
| `list_cats` | 列出全部皮肤并标记当前激活项 |
| `get_cat_schema` | 返回完整皮肤 JSON schema 与示例 |
| `upsert_cat` | 新建/覆盖自定义皮肤，可立即切换、可 merge |
| `patch_cat` | 按 ID 局部更新皮肤 |
| `switch_cat` | 切换当前皮肤 |
| `delete_cat` | 删除自定义皮肤或重置内置皮肤 |
| `get_settings` | 读取设置 |
| `update_settings` | 更新设置（外观、模式、声音、隐私、OBS、MCP 等） |
| `set_agent_status` | 上报 Agent 状态（thinking/working/done/error 等） |
| `trigger_action` | 触发动作（挥手、点头、打字等） |

### 4.4 Agent 状态事件

`AgentCompanionEvent`（`mcp.rs:201`）字段：

```json
{
  "kind": "status",
  "status": "working",
  "action": "type",
  "source": "claude",
  "session": "workspace-1",
  "text": "正在修改 src/main.ts",
  "tool": "Edit",
  "ttlMs": 60000,
  "ts": 1760000000000,
  "cost": 0.0012,
  "currency": "USD",
  "inputTokens": 1234,
  "outputTokens": 567,
  "cacheReadTokens": 0,
  "cacheWriteTokens": 0,
  "mainAgentState": "working"
}
```

该事件同时驱动桌面气泡、自动打字与 OBS 镜像（经 100ms 节流）。

### 4.5 Hook CLI 与配置

- `KuroCat --hook` 为 Agent Hook 提供 CLI 文本协议，读取 stdin 事件并输出响应。
- `get_agent_hooks_config` 返回 Cursor/Copilot/Antigravity 等客户端的 Hook 配置片段。
- `companion_hooks.rs` 在启动时修复旧版 Hook 配置，避免升级后失效。
- 若检测到 Orca 环境变量（`ORCA_PANE_KEY` 等），KuroCat 自身 Hook/MCP 会让位给 Orca Bridge，避免双气泡。

---

## 5. OBS HTTP / SSE 服务

### 5.1 路由

| 路由 | 方法 | 说明 |
|---|---|---|
| `/`、`/obs` | GET | 返回 `obs.html`（注入 token 与 CSP） |
| `/obs/events` | GET | SSE 事件流（`state`、`agent`、`input` 等帧） |
| `/obs/state` | GET | 全量状态快照 |
| `/obs/models/blue-fat-fish.glb` | GET | 大肥鱼模型 |
| `/obs/wardrobe-accessory/<id>` | GET | 饰品资源 |
| `/obs/wardrobe-skin-assets/<id>` | GET | 皮肤资源 |
| 其他静态资源 | GET | 经路径清洗后返回 |

- 默认端口 `27421`，默认关闭（`settings.obsEnabled`）。
- `events` / `state` / 衣橱资源需要会话 token：query `?token=` 或请求头 `X-Kuro-Obs-Token`。
- 限制：连接数 32、SSE 客户端 16、请求头数量/大小上限；每个 SSE 客户端独立队列（256）。
- 响应带严格 CSP，页面不允许任意外联。

### 5.2 状态快照

`build_state_snapshot_json` 汇总：设置、皮肤、衣橱、当前游戏/数位板/手柄状态、隐私、暂停、宠物可见性、Agent 状态等。OBS 页面收到后调用 `applyState` 全量刷新，避免增量丢失。

### 5.3 与 Tauri 直播窗口的差异

- `live` 窗口使用 Tauri IPC，支持完整互动；
- OBS 浏览器源只读，主要输出画面；互动（如点击气泡跳转）在浏览器源中禁用或降级。

---

## 6. Orca Bridge 插件

位置：`orca-plugin/kurocat-bridge`（版本 `0.2.6`）

- 类型：Orca `trusted-worker`，入口 `src/worker.ts`。
- 权限：`agent:read`、`workspace:read`。
- 监听：`agent.status.changed`、`workspace.changed`、`workspace.removed`，并挂 `agent.tool.before/after` hook。
- 目的：把 Orca 聊天标签页（pi/hermes）与终端 Agent（claude/codex）的活动转成 KuroCat 气泡，且避免与 KuroCat 自身 `--hook` 重复。
- 上报：`POST http://127.0.0.1:27420/agent/event`，allow-list JSON：

```json
{
  "adapter": "orca",
  "state": "working",
  "paneKey": "...",
  "terminalId": "...",
  "workspace": "...",
  "outcome": "...",
  "mainAgentState": "working",
  "tool": "Edit",
  "phase": "working",
  "text": "...",
  "ts": 1760000000000
}
```

- `phase` 区分 `thinking`（托腮思考）与 `working`（打字）。
- 去重/节流：工具事件 400ms 节流，失败指数退避 500ms–30s，30s 续期；TTL：working 60s、pinned 30min 安全网、done 6.5s、error 8.5s。
- 安装：KuroCat 二进制通过 `include_str!` 内嵌插件源，启动时刷新到 app data；`VERSION.lock` 锁定版本/字节，`verify-installed-bridge.mjs` 校验一致性。
- 环境变量 `KUROCAT_PORT` / `KUROCAT_URL` 可覆盖上报端点。

---

## 7. 技能沙箱 API

宿主注入 `window.KuroSkill`，技能通过 `postMessage` 调用。请求/响应均带 nonce 与 `reqId`：

```ts
// 技能侧
const res = await KuroSkill.request('activity.getDay', { date: '2026-12-12' });

// 宿主侧校验
if (ev.source !== iframe.contentWindow) return;
if (data.__kuroSkill !== true || data.nonce !== currentNonce) return;
if (!manifest.permissions.includes(permFor(data.method))) return;
```

能力与权限：

| 方法 | 权限 | 说明 |
|---|---|---|
| `pet.getMeta` | `pet:read` | 当前猫/皮肤元信息 |
| `pet.captureSnapshot` | `pet:snapshot` | 请求主窗渲染快照 |
| `activity.getDay` / `activity.getHistory` | `activity:read` | 今日/历史统计 |
| `storage.get` / `storage.set` | `storage` | 技能隔离 KV |
| `image.savePng` | `image:save` | 保存 PNG 到桌面/图片目录 |
| `image.copyPng` | `image:copy` | 复制 PNG 到剪贴板 |
| `window.openSource` | — | 打开源码/主页链接 |

沙箱运行期 `connect-src 'none'`，无法发起网络请求；所有跨进程操作都由宿主在 Rust 侧执行并做路径/大小校验。

---

## 8. 安全与隐私要点

| 面 | 措施 |
|---|---|
| 本地服务 | 仅 `127.0.0.1`、请求头校验、token、CSP、并发/体积限制 |
| 技能 | 无同源 iframe、严格离线 CSP、nonce、权限白名单、SHA-256 校验 |
| 隐私 | 原生层检测密码框，只上报“是否隐私态”，不记录按键内容；无遥测 |
| 文件 | 路径清洗、原子写入、备份回退；导入包校验 schema 与哈希 |
| 更新 | Release sha256 校验；官方 Windows 产物由 SignPath 签名 |
| 自启动 | 普通/管理员两种模式互斥，外部篡改会被后台校正 |

下一章：[06-build-run-deploy.md](./06-build-run-deploy.md)。
