# 06 · 构建、运行与发布

本篇覆盖本机开发、测试、各平台打包、环境变量与 fork 维护流程。

---

## 1. 环境准备

| 依赖 | 版本 / 说明 |
|---|---|
| Node.js | 18+（CI 使用 22） |
| Rust | stable（Tauri v2 要求） |
| Windows | WebView2 Runtime；打包需 NSIS 支持（Tauri 自带） |
| macOS | 11+ 开发，最低运行 10.15；Universal 构建需两套 Rust target |
| Linux | `libwebkit2gtk-4.1-dev`、`libgtk-3-dev`、`libxdo-dev`、`libssl-dev`、`libayatana-appindicator3-dev`、`librsvg2-dev`、`patchelf`、`xvfb`（CI 无头） |
| Android | JDK 17、Android SDK 35、Gradle（仓库未提交 `gradlew`） |

```bash
npm install          # 或 npm ci
rustc --version
```

---

## 2. 常用命令

| 命令 | 作用 |
|---|---|
| `npm run dev` | 仅启动 Vite，端口 **1420**（`strictPort`） |
| `npm run build` | `tsc && vite build`，产物 `dist/` |
| `npm run preview` | 预览构建产物 |
| `npm run tauri:dev` | 启动 Vite + Tauri 开发应用 |
| `npm run tauri:build` | 构建当前平台安装包 |
| `npm run build:linux` | 使用 `src-kylin/vite.linux.config.ts` 构建 Linux/Kylin 前端（`three-webgl1`） |
| `npm run build:android-web` | 构建 Android Web 资源到 `android/app/src/main/assets/web` |
| `npm run tauri -- <args>` | 透传 Tauri CLI（如 `bundle`、`build --no-bundle`） |

开发/生产前端解析：

| 场景 | 配置 |
|---|---|
| 桌面开发 | `beforeDevCommand=npm run dev`，`devUrl=http://localhost:1420` |
| 桌面生产 | `beforeBuildCommand=npm run build`，`frontendDist=../dist`，由 Tauri 自定义协议加载 |
| Kylin | `dist/` 被 `src-kylin/build.rs` 用 `include_bytes!` 内嵌进二进制，由本地 HTTP 服务提供 |
| Android | `assets/web` 由 `WebViewAssetLoader` 映射为 `https://appassets.androidplatform.net/assets/web` |

---

## 3. 前端构建细节

`vite.config.ts`：

- 多页入口：`index.html`、`menu.html`、`wardrobe.html`、`obs.html`、`skill-host.html`。
- `assetsInclude: ['**/*.glb']`：GLB 作为资源而非模块。
- `assetsInlineLimit: 0`：音频/WebP/JSON 保持独立文件，避免 Base64 膨胀。
- `build.target: ['safari13', 'chrome90']`：兼容 macOS 10.15 WKWebView 与 Win7 WebView2 109。
- `server.port=1420`、`strictPort`；忽略 `src-tauri`、`dist`、`android`、`docs` 等目录的监听。

`tsconfig.json`：ES2022、`moduleResolution: bundler`、`noEmit`、`strict`、仅包含 `src`。

Android 使用 `chrome80`、`base: './'`、单入口 `android-web.html`。

内存参数：

- 桌面主窗口 `additionalBrowserArgs` 含 `--renderer-process-limit=1`、`--num-raster-threads=1`、`--disk-cache-size=1048576`、`--js-flags="--max-old-space-size=40 --optimize-for-size"` 及大量后台特性禁用。
- Linux 配置使用 `--js-flags=--max-old-space-size=96`。
- 这些参数必须与 `src-tauri/src/lib.rs` 的 `WEBVIEW_BROWSER_ARGS` 保持一致，否则 Windows 创建第二个 WebView 会失败。

---

## 4. Rust 构建

`src-tauri/Cargo.toml`：

- 包 `kuro-cat-pet` v5.2.4，lib `kuro_cat_pet_lib`（`staticlib`/`cdylib`/`rlib`），bin `KuroCat`。
- features：`default=[]`、`layout-108`、`win7`（启用 `tauri/custom-protocol`）、`kylin-v10`。
- 依赖：`tauri 2`（`tray-icon`/`image-png`/`macos-private-api`）、`serde`/`serde_json`；Linux `gtk 0.18`+`webkit2gtk 2`；macOS `objc2*`/`block2`；Windows `windows-sys`、`windows`、`webview2-com`、`windows-core`。
- release：`panic=abort`、`codegen-units=1`、`lto=true`、`opt-level="z"`、`strip=true`。

`build.rs`：

- 声明 Win7 相关链接环境变量的 rerun；
- `win7` feature 下添加 native 搜索路径并设置 `/SUBSYSTEM:WINDOWS,6.01`；
- macOS 编译 `native/trackpad.c`、`native/modifier_mapping.c` 并链接 CoreFoundation；
- 最后调用 `tauri_build::build()`。

---

## 5. 平台打包

### 5.1 Windows

- `bundle.targets="all"`；NSIS 安装模式 `currentUser`，支持 9 种语言、语言选择器、自定义侧栏/头图、`windows/hooks.nsh`。
- `hooks.nsh` 在安装前结束旧进程、等待文件可写、必要时把旧 exe 改名为 `.exe.old`，安装后清理并删除旧版自启动注册表值。
- CI 先 `tauri build --no-bundle`，用 SignPath 对 `KuroCat.exe` 做 Authenticode，再 `bundle --bundles nsis --no-binary-patching`。
- **Win7/8 特殊路径**：启用 `win7` feature，`win7_layered.rs` 使用 `WS_EX_LAYERED` + `UpdateLayeredWindow` 逐像素透明；WebView2 仅离屏渲染。需要 `src-tauri/win7/*.c/.asm` 兼容层与相应环境变量。公开 CI 不含 Win7 任务，属手动便携包。

### 5.2 macOS

- Universal：`aarch64-apple-darwin` + `x86_64-apple-darwin`；最低 10.15。
- CI 生成 `.app` 后由 `scripts/macos-codesign.sh` 签名，再手工生成 `.dmg` 与 `.app.tar.gz`。
- `tauri.conf.json` 内含本地开发签名身份，用于保留辅助功能/输入监控授权；正式发布使用 `MACOS_SIGNING_*` 环境变量。

### 5.3 Linux（Tauri 主线）

- 依赖见第 1 节；产出 `.deb`（依赖 `libwebkit2gtk-4.1-0`、`libgtk-3-0`、appindicator）与 best-effort `.AppImage`（`bundleMediaFramework=false`）。
- CI 在 xvfb 下做冒烟测试。

### 5.4 麒麟 / UOS（`src-kylin`）

`src-kylin` 是**不依赖 Tauri 运行时**的独立 GTK3 + WebKitGTK-4.0 外壳，面向 UOS 20 / KylinOS V10 SP1 / Debian 10+（glibc ≤ 2.28）。

- 通过 `#[path="../../src-tauri/src/..."]` 复用桌面后端模块（config/mcp/obs/orca/privacy/updater 等）。
- 自带 `app.rs`、`assets.rs`、`bridge_server.rs`、`gtk_shell.rs`、`linux_webview.rs`、`tray.rs`。
- `tauri-shim`（`2.0.0-kylin-shim`）用纯 Rust 重实现 `AppHandle`、`Emitter/Listener`、`Manager`、`State`、`WebviewWindow`、`AssetResolver`、`async_runtime` 等；`tauri-shim-macros` 提供空转的 `#[command]` 宏，使共享模块无需改动即可编译。
- `build.rs` 生成 `embedded_assets.rs`（递归内嵌 `dist/`），嵌入托盘图标，用 `pkg-config` 探测 GTK3/WebKitGTK-4.0，编译 `gtk_bridge.c`。
- 运行时先处理 `--version`/`--mcp`/`--hook`/`--unlock`，按 WebKit 版本/GPU/Wayland 决定 `WEBKIT_*`、`GDK_BACKEND`，用 `flock` 单实例并用 `kurocat.wake` 唤醒。
- 前端用 `vite.linux.config.ts` 把 `three` 别名到 `three-webgl1`（0.162）以强制/回退 WebGL1。
- 打包脚本：`scripts/build-kylin-v10-deb.sh` 校验 ELF/glibc 并生成 `.deb` 与 `.tar.gz`。

### 5.5 LoongArch64（龙芯 / UOS 20）

- `scripts/build-loongarch64-abi1-sysroot.py` 从 Loongnix 20 源组装 ABI 1.0 / glibc 2.28 sysroot。
- `scripts/build-loongarch64-uos20.sh` 交叉编译、校验 ELF ABI 与解释器 `/lib64/ld.so.1`，再打包。
- 要求 GTK3 + WebKitGTK 4.0。

### 5.6 Android

- `compileSdk/targetSdk=35`、`minSdk=26`、Java 17、AGP 9.3.1。
- 先 `npm run build:android-web`，产物进入 `android/app/src/main/assets/web`。
- 用系统 Gradle 或 Android Studio 执行 `assembleDebug` / `assembleRelease`；仓库未提交 `gradlew`。
- 签名从环境变量或 `~/.kurocat-android/signing.properties` 读取。

---

## 6. 测试

```bash
# 前端类型检查
npx tsc --noEmit

# Rust 单元测试（大量纯函数测试：窗口几何、DPI、键盘映射、自启动状态机等）
cargo test --lib --manifest-path src-tauri/Cargo.toml

# 前端 node:test 套件
node --test scripts/test-*.mjs

# Orca 插件测试（需安装 Orca CLI）
orca plugin test ./orca-plugin/kurocat-bridge
```

测试脚本覆盖：

| 脚本 | 覆盖点 |
|---|---|
| `test-cat2d-math.mjs` | 2D 气泡/缩放几何 |
| `test-key-bubbles.mjs` | 按键气泡 |
| `test-name-tag-3d.mjs` | 3D 名牌 |
| `test-obs-eye-anchor.mjs` | OBS 视线锚点 |
| `test-fishing-modes.mjs` | 钓鱼模式与迁移 |
| `test-handover-*.mjs` | 换猫过场资源/几何/兼容 |
| `test-local-*.mjs` | fork 气泡策略、媒体、愤怒盘、grumpy、文案 |
| `test-orca-bridge-*.mjs` | Orca 插件 wire 契约、安装戳、版本锁 |
| `test-agent-companion-label.mjs` | AI 气泡标签 |
| `test-compat-surface.mjs` | 上游 DOM/类型/Rust 符号与 i18n 语义锁定 |
| `test-v520-features.mjs` | 版本功能回归 |

---

## 7. 脚本清单

| 脚本 | 用途 |
|---|---|
| `build-brand-assets.py` | 从源图生成品牌图标/圆角遮罩 |
| `generate-icons.mjs` | 纯 Node 生成 PNG 图标 |
| `generate-kurocat-subpages.mjs` | 生成官网多语言 SEO 子页 |
| `postbuild-kurocat-seo.mjs` | 官网 `dist-web/` SEO 后处理 |
| `macos-codesign.sh` | macOS 证书、签名、验证、DMG/tar 校验 |
| `build-kylin-v10-deb.sh` | 麒麟/UOS `.deb` 与 `.tar.gz` |
| `build-loongarch64-abi1-sysroot.py` | LoongArch sysroot 组装 |
| `build-loongarch64-uos20.sh` | LoongArch 交叉编译与打包 |
| `sync-cnb-release.py` | 同步 Release 与 `latest.json` 到腾讯 CNB 镜像 |
| `sync-upstream.sh` | 按 fork 规则合并上游；`--check` 只读预检 |
| `orca-bridge-payload.mjs` | 定义 Orca bridge 文件树与 sha256 配方 |
| `orca-bridge-stamp.mjs` | 写入/校验 `VERSION.lock` |
| `verify-installed-bridge.mjs` | 校验已安装 bridge 与仓库字节一致，支持 `--strict`、`--self-test` |
| `test-*.mjs` | 见上一节 |

---

## 8. CI

| Workflow | 触发 | 内容 |
|---|---|---|
| `.github/workflows/tests.yml` | push / PR / 手动 | `npm ci`、`tsc --noEmit`、`node --test scripts/test-*.mjs`、bridge 自检、`npm run build`；macOS 上 `cargo test --lib`；下载 Orca 后跑插件测试 |
| `.github/workflows/release.yml` | `v*` tag / 手动（可按平台过滤） | Windows（构建 → SignPath 签名 → NSIS）、macOS（Universal + codesign + DMG/tar）、Linux amd64/arm64（deb + AppImage + 冒烟）、Kylin/UOS（Debian 10 容器，glibc≤2.28）、LoongArch64（交叉工具链 + sysroot）；tag 时创建 draft release 并上传 |

Android 不在 CI 中，需本地构建。

---

## 9. 环境变量

| 变量 | 用途 |
|---|---|
| `KUROCAT_PORT` | MCP 默认端口（27420） |
| `KUROCAT_URL` | Orca bridge 完整上报 URL |
| `KUROCAT_DEVTOOLS` | 开发工具 |
| `KUROCAT_SOFTWARE_RENDER` / `LIBGL_ALWAYS_SOFTWARE` | 强制软件渲染 |
| `WEBKIT_DISABLE_DMABUF_RENDERER` 等 | 麒麟/Linux WebKit 渲染兼容 |
| `GDK_BACKEND` / `KUROCAT_WAYLAND` | Wayland/X11 选择 |
| `KUROCAT_WIN7_ULW` / `KUROCAT_WIN7_ULW_DUMP` | 强制/调试 Win7 ULW |
| `KUROCAT_VC_LTL_LIB` / `KUROCAT_WIN7_OLE32_SHIM_OBJ` / `KUROCAT_YY_THUNKS_OBJ` | Win7 链接 |
| `KUROCAT_ANDROID_KEYSTORE` / `..._STORE_PASS` / `..._KEY_ALIAS` / `..._KEY_PASS` | Android 签名 |
| `MACOS_SIGNING_CERT_P12_BASE64` / `..._PASSWORD` / `..._IDENTITY` / `..._CERT_NAME` | macOS 签名 |
| `KUROCAT_KYLIN_BIN` / `KUROCAT_KYLIN_OUT_DIR` | 麒麟打包 |
| `KUROCAT_LOONG_BIN` / `KUROCAT_LOONG_OUT_DIR` / `LOONGNIX_REPO_BASE` / `LOONG_RUST_VER` / `LOONG_RUST_DATE` / `LOONG_GCC_NAME` | LoongArch 打包 |
| `KUROCAT_CNB_TOKEN` | CNB 同步 |
| `ORCA_PANE_KEY` / `ORCA_STRUCTURED_SESSION` / `ORCA_AGENT_SESSION_ID` | Orca 环境检测（让位给 bridge） |

---

## 10. Fork 维护模型

本仓库是上游的本地 fork（分支 `rychuan/sockeye`，基线 v5.2.3，当前版本 +1 补丁到 5.2.4）。规则来自 `LOCAL_FORK.md` / `MERGE_PLAYBOOK.md`：

1. **纯 merge 前进**：不 rebase、不 cherry-pick；合并上游后运行 `scripts/sync-upstream.sh --check` 预检。
2. **定制隔离**：只允许住在 `src/local/` 与 `src-tauri/src/local/`，入口分别 `src/local/index.ts`、`src-tauri/src/local/mod.rs`。
3. **上游文件最小改动**：只保留带 `LOCAL-FORK:` 标记的一行调用，总数预算 22（有测试 `test-local-customizations.mjs` 守护）。
4. **文件分区**：
   - A 独占区：本地目录、`orca.rs`、插件、测试脚本；
   - B 机械区：`package.json`、`Cargo.toml`、`Cargo.lock`、`tauri.conf.json`、`gen/schemas/*.json`，使用 `.gitattributes` 的 `merge=ours`，合并后 `git checkout upstream/main -- <file>` 并重打版本号；
   - C 调用点区：只重插一行；
   - D 分歧区：`i18n.rs`、`mcp.rs`、`obs.rs`、`README.md`，需逐项登记 ours/theirs/手合。
5. **版本一致性**：`package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml` 三处版本相同（当前 5.2.4）。
6. **回归顺序**：`cargo test --lib` → `npm run build` → `node --test scripts/test-*.mjs` → `orca plugin test`。
7. **审计**：`AUDIT-local-fork-*.md` 记录 fork 相对上游的提交/文件差异与问题等级；当前无 P0/P1，P2 项见审计文档。

---

## 11. 构建排障

| 现象 | 排查 |
|---|---|
| `npm run tauri:dev` 无法创建第二个 WebView（Windows `0x8007139F`） | `WEBVIEW_BROWSER_ARGS` 与 `tauri.conf.json` 的 `additionalBrowserArgs` 必须逐字节一致 |
| 3D 黑屏/白屏 | WebGL1/2 支持、`fpsCap`、软件渲染变量；查看控制台是否 `webglcontextlost` |
| Linux 透明背景发黑/重影 | 使用 `linux_webview` 的配置；尝试 `WEBKIT_DISABLE_COMPOSITING_MODE=1` |
| 麒麟包在目标机缺库 | 检查 glibc ≤ 2.28、只链接 `libwebkit2gtk-4.0`/libsoup2 |
| 全局输入无效（Linux） | 运行 `linux_grant_input_access` 引导授权，确认有读取 `/dev/input` 权限 |
| macOS 不开摄像头/输入监控 | 系统设置中授予辅助功能/输入监控；开发签名身份变化会导致授权失效 |
| Win7 白框 | 确认启用了 Win7 ULW 路径、WebView2 已移到屏外、层窗口正常提交帧 |
| 技能白屏 | 检查 CSP、manifest 权限、入口文件、SHA-256；查看 skill-host 错误面板 |

更多日常开发问题见 [07-reference.md](./07-reference.md)。
