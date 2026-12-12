# KuroCat Code Wiki

> 适用版本：`5.2.4`（本仓库为上游 [qianyiai/KuroCat](https://github.com/qianyiai/KuroCat) 的本地 fork 分支 `rychuan/sockeye`）
> 文档基线：仓库当前 HEAD（2026-12-12）
> 代码规模：Rust 约 6.5 万行（`src-tauri/src`），TypeScript 约 10 万行（`src`），另含 Kylin 原生外壳、Android WebView 壳、Orca 桥接插件与多平台打包脚本。

KuroCat 是一款**透明置顶的 3D / 2D 桌面打字小黑猫 & AI 编程伴侣**。它在桌面上实时复刻你的键盘、鼠标、触控板、手柄操作，内置皮肤/饰品/技能生态、AI Agent 任务进度气泡、OBS 免抠像直播源与系统级密码框自动捂眼，支持 Windows、macOS、Linux（含麒麟/龙芯）与 Android。

本 Wiki 面向需要**阅读、修改、扩展或排查**该项目的工程师，按“总体架构 → 前后端核心 → 功能窗口 → 数据与服务 → 构建运行 → 速查手册”的顺序组织。

---

## 文档导航

| 文档 | 内容 | 适合谁 |
|---|---|---|
| [01-architecture.md](./01-architecture.md) | 总体架构、进程/窗口/线程模型、核心数据流、启动时序、跨平台适配、模块依赖 | 所有人，建议先读 |
| [02-backend-rust.md](./02-backend-rust.md) | Rust 后端模块职责、`AppState`/`AppSettings`、IPC 命令与事件目录、后台线程、关键实现 | 后端/系统集成开发者 |
| [03-frontend-core.md](./03-frontend-core.md) | 前端入口与启动、2D/3D 渲染引擎 API、输入管线、皮肤/角色/配饰合成、AI 气泡、性能策略 | 前端/图形开发者 |
| [04-windows-features.md](./04-windows-features.md) | main/menu/wardrobe/obs/skill-host 窗口、钓鱼/猫咖/针织玩法、`local/` 定制、Android | 产品功能开发者 |
| [05-data-ipc-services.md](./05-data-ipc-services.md) | 数据目录与文件格式、IPC 契约、MCP 服务、OBS HTTP/SSE、Orca Bridge、技能沙箱 API | 集成/自动化开发者 |
| [06-build-run-deploy.md](./06-build-run-deploy.md) | 环境准备、开发/构建/测试、多平台打包与签名、CI、环境变量、fork 维护规则 | 构建/发布/维护者 |
| [07-reference.md](./07-reference.md) | 文件地图、命令/事件索引、扩展菜谱、常见问题、术语表 | 日常开发速查 |

---

## 项目速览

### 核心能力

- **输入镜像**：Rust 原生全局钩子捕获键盘/鼠标/触控板/手柄，经 Tauri 事件推给前端，驱动 2D Canvas 或 Three.js 猫的爪子、尾巴、眼睛与键盘按键动画。
- **双渲染引擎**：`catEngine.ts`（2D Canvas，12k 行）与 `catEngine3d.ts`（Three.js，10k 行），按皮肤类型、性能与平台自动切换。
- **角色与装扮**：内置猫、程序化 3D 角色、GLB 骨骼角色、2D 精灵角色；衣橱支持领养码导入、社区饰品、自定义部件、猫名牌、项圈、耳机。
- **AI 陪伴**：内置 MCP Server（stdio + HTTP），支持 Claude Code / Cursor / Codex / Orca 等 Agent 上报状态；桌面气泡显示思考/打字/完成/错误，支持多会话堆叠。
- **隐私保护**：原生层检测密码框，自动让猫捂眼并暂停按键动画与统计，不上传、不记录按键内容。
- **OBS / 直播**：本地 HTTP + SSE 服务输出透明/色键画面，支持 9 个视线锚点、隐藏宠物、直播捕获窗口。
- **技能生态**：`KCS-` 技能码安装，SHA-256 校验，iframe 沙箱 + 严格离线 CSP，仅通过 `postMessage` 白名单 API 访问宿主能力。
- **小玩法**：帆船钓鱼、猫猫咖啡厅（3D 手冲 + 拉花）、针织圣诞帽、猫条投喂，均与打字行为联动并持久化进度。

### 技术栈

| 层 | 技术 |
|---|---|
| 桌面壳 | Tauri v2（WebView2 / WKWebView / WebKitGTK） |
| 原生后端 | Rust，`windows-sys` / `objc2` / `gtk`+`webkit2gtk` 平台适配 |
| 前端 | TypeScript（ES2022）+ Vite 6，多页面入口，无框架（原生 DOM） |
| 3D | Three.js `0.187`（Kylin 变体使用 `three-webgl1` `0.162`） |
| 数据 | JSON 文件 + `localStorage` + `BroadcastChannel`，无数据库 |
| 集成 | MCP JSON-RPC（stdio / HTTP）、OBS SSE、Orca 插件、Agent Hooks CLI |
| 打包 | Tauri Bundler（NSIS/DMG/AppImage/deb）、Gradle（Android）、Debian 容器（麒麟）、LoongArch 交叉编译 |

### 仓库顶层结构

```text
.
├── src/                  # 桌面前端（宠物窗、菜单、衣橱、OBS、技能宿主）
│   └── local/            # fork 独有定制（样式、气泡策略、媒体、愤怒盘等）
├── src-tauri/            # Rust 后端与 Tauri 配置、能力、图标、Win7 兼容层
│   └── src/local/        # fork 独有后端模块（气泡命中、Orca 跳转、OBS 节流…）
├── src-kylin/            # 不依赖 Tauri 的 GTK3 + WebKitGTK-4.0 麒麟/UOS 外壳
├── android/              # Android WebView 壳与 android-web 构建配置
├── orca-plugin/          # Orca 编辑器 bridge 插件（TypeScript worker）
├── scripts/              # 构建、图标、签名、发布同步与 node:test 测试脚本
├── docs/                 # 官网素材与多语言 README
├── locales/              # 9 种语言文案（Rust 侧 include_str! 内嵌）
├── index.html            # 宠物主窗口
├── menu.html             # 设置菜单窗口
├── wardrobe.html         # 衣橱窗口
├── obs.html              # OBS 浏览器源 / 直播捕获窗口
├── skill-host.html       # 技能沙箱宿主窗口
├── android-web.html      # Android 单页入口
└── LOCAL_FORK.md / MERGE_PLAYBOOK.md / AUDIT-*.md  # fork 治理与审计
```

### 关键概念

| 概念 | 含义 |
|---|---|
| **宠物窗口（main）** | 透明、无边框、置顶、默认不抢焦点的 420×440 逻辑像素窗口，承载猫与键盘 |
| **引擎（Engine）** | `KuroCatEngine`（2D）或 `KuroCatEngine3D`，接收输入并渲染当前角色 |
| **皮肤 / CatSkinConfig** | 猫的颜色、花纹、五官、脸型等参数化配置，存于 `cats.json` |
| **衣橱 / Wardrobe** | 导入角色（sprite_2d / procedural_3d / glb_3d）与饰品槽（headTop/face/neck/headset） |
| **领养码** | `KCAT0/KCAT1-` 离线包、`KC-XXXXXX` 广场码、`KCA-` 饰品码 |
| **Agent 陪伴气泡** | 由 MCP/Hook/Orca 上报的状态生成的桌面气泡与自动打字动画 |
| **技能（Skill）** | 以 `KCS-` 码安装的沙箱网页包，可读取活动数据、存取 KV、保存 PNG |
| **Pause Guard** | 暂停监听/隐藏宠物的全局状态，与隐私保护、密码框联动 |
| **Win7 ULW** | Windows 7/8 下用 `UpdateLayeredWindow` 逐像素透明呈现的兼容路径 |

---

## 五分钟上手

```bash
# 1. 安装依赖（Node 18+，Rust stable）
npm install

# 2. 桌面开发（自动启动 Vite :1420 并拉起 Tauri）
npm run tauri:dev

# 3. 仅前端预览（无 Tauri API，部分功能降级）
npm run dev

# 4. 生产构建
npm run build            # 前端 tsc + vite build -> dist/
npm run tauri:build      # 桌面安装包
```

常用测试：

```bash
cargo test --lib --manifest-path src-tauri/Cargo.toml
npx tsc --noEmit
node --test scripts/test-*.mjs
```

更完整的平台依赖、签名、Android/麒麟/龙芯打包说明见 [06-build-run-deploy.md](./06-build-run-deploy.md)。

---

## 阅读建议

- **想快速定位一次按键如何变成动画**：读 [01-architecture.md](./01-architecture.md) 的“输入数据流”，再读 [03-frontend-core.md](./03-frontend-core.md) 的“输入管线”。
- **想加一个设置项**：读 [07-reference.md](./07-reference.md) 的“扩展菜谱”，按 Rust 字段 → 菜单 UI → 前端同步的顺序改。
- **想接一个 AI Agent**：读 [05-data-ipc-services.md](./05-data-ipc-services.md) 的“MCP 服务”和“Agent 事件”。
- **想改 OBS 输出**：读 [04-windows-features.md](./04-windows-features.md) 的“OBS 源”和 [05-data-ipc-services.md](./05-data-ipc-services.md) 的“OBS HTTP/SSE”。
- **准备合并上游**：先读 [06-build-run-deploy.md](./06-build-run-deploy.md) 的“Fork 维护模型”，并遵守 `LOCAL_FORK.md` / `MERGE_PLAYBOOK.md`。
