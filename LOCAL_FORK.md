# LOCAL_FORK — 本仓库相对上游 `qianyiai/KuroCat` 的定制清单

这里是 **rychuan/sockeye** 分支：上游 KuroCat 的桌面版 + 我们自己的 Orca 桥与气泡定制。

这份文档只有一个目的：**上游每发一版，都能把我们的东西合进来，而且不会被上游悄悄盖掉。**
每一条定制都写明它住在哪个文件、撞车时取谁的、哪条测试会替我们盯着。

上游：`https://github.com/qianyiai/KuroCat`（remote 名 `upstream`）
基线：`98aec89`（上游 v5.2.2 的 README/locales 收尾提交，即本分支的 merge base）

---

## 一、定制清单与取舍表

「取舍」一列的含义：`ours` = 冲突时保留我们的整份/整行；`theirs` = 直接取上游，我们的改动不得回流；
`手合` = 两边语义都要，人工把我们的几行重新插进上游改写后的代码里。

| # | 本地定制点 | 文件 | 上游撞车时 | 锁定测试 | 上游对应改动 |
| --- | --- | --- | --- | --- | --- |
| 1 | 气泡更小更矮：`.agent-bubble` 9.5px / `padding: 2px 7px` / `line-height: 1.2`，`.agent-bubble-stack` `gap: 3px`，三个断点（基础、≤340px、≤220px）都单行不换行、不走 `line-clamp` | `src/local-overrides.css`（新文件，整份归我们）+ `src/main.ts` 里唯一一行 `import './local-overrides.css';`（必须在 `import './pet.css';` 之后） | **ours** | `test-local-customizations.mjs` #1 | 上游 Issue #150「Plan A」：`pet.css` 里 11.5px + 2~3 行 `-webkit-line-clamp`，并为窄窗口扩出透明气泡围裙。方向相反，保留我们的 |
| 2 | `pet.css` 保持上游原样（不许残留我们的 9.5px / 2px 7px / line-height 1.2） | `src/pet.css` | **theirs**（`git checkout <upstream> -- src/pet.css`） | #2 | 同上（Issue #150） |
| 3 | Orca 适配器：`parse_orca_agent_event`、`is_orca_agent_payload`、状态映射、TTL、默认文案、来源标签、会话 key、`ORCA_*_MAX_CHARS` 常量，以及它们的单元测试 | `src-tauri/src/orca.rs`（新文件，整份归我们）+ `src-tauri/src/lib.rs` 一行 `mod orca;` | **ours**（整份保留；`lib.rs` 只留 `mod orca;`） | #3 | 无对应——上游没有 Orca 适配器，但 `mcp.rs` 每版都要大改（5.2.2 单版 +908 行），所以这段代码必须离开 `mcp.rs` |
| 4 | `mcp.rs` 只剩挂接点：判断 payload 是不是 Orca 的 + 调 `orca::parse_orca_agent_event`（一个 `use`、一个 `if`、一个调用） | `src-tauri/src/mcp.rs` | **手合**（上游改写 `/agent/event` 那一段后，把这三行重新插回） | #3（`mcp.rs` 里 Orca 生产代码非注释行 ≤ 30） | 无对应（新功能） |
| 5 | 让位逻辑：`has_orca_agent_marker` / `in_orca_agent_environment`——在 Orca 里启动的 agent，KuroCat 自己的 `--hook` CLI 和 `--mcp` 入口静默让位给桥插件，避免双气泡 | `src-tauri/src/mcp.rs` | **手合**（故意不搬：它挂在 `run_hook_cli` / `handle_jsonrpc` 流程里，搬走反而扩大冲突面） | #3 | 无对应 |
| 6 | 桥插件落地：`ensure_orca_bridge_plugin`（把 `orca-plugin/kurocat-bridge` 的 manifest 与两个 TS 源用 `include_str!` 嵌进二进制、落到 app data）+ `get_orca_bridge_setup` 命令给菜单的复制按钮用 | `src-tauri/src/mcp.rs`、`src-tauri/src/lib.rs` | **手合** | #6（manifest 存在且 `main` 指向真实文件） | 无对应 |
| 7 | 只有我们用的界面文案（如菜单里「Orca 桥」按钮提示）不再进语言包，而是 `resolvedLocale` 取词的小函数，缺语言时中文/英文兜底 | `src/local-strings.ts`（新文件）+ 调用点 `src/main.ts`、`src/menuMain.ts`、`menu.html`（该 span 去掉了 `data-i18n`） | **ours** | #4 | 无对应；上游每版整片重写 `locales/*.json` |
| 8 | `locales/*.json` 一律与上游一致，一个我们自己的 key 都不放 | `locales/*.json`（9 个） | **theirs**（9 个文件全部 `git checkout <upstream> -- locales/`） | #4 | 上游每版全量改语言包 |
| 9 | 多气泡栈布局：`computeAgentBubbleStackLayout`、可见性与优先级、OBS 浏览器源里的对账与 clamp | `src/agentCompanion.ts`、`src/obsMain.ts`、`src/main.ts` | **手合** | `test-orca-bubble-priority.mjs`、`test-tall-accessory-bubble-stack.mjs` | 上游 Issue #150 改的是同一批选择器与锚点 |
| 10 | 气泡标签：Orca 的机器 handle（`term_<uuid>`、`structured-agent-session-…`、`structworker_…`）当作不透明 id，绝不直接显示 | `src/agentCompanionLabel.ts` | **手合**（上游 5.2.2 才引入这个文件，是我们的 5 行插进去） | `test-agent-companion-label.mjs` | 上游 5.2.2 新增 `agentCompanionLabel.ts` |
| 11 | 版本号：本地比官方多一个补丁号（当前 5.2.3 = 上游 5.2.2 + 1），三段 semver，三个文件一致，且绝不写成 `x.y.z.w` | `package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml` | **手合**（合上游后按「上游版本 +1 补丁」重写这三个） | #5 | 上游每版改这三个 |
| 12 | 锁定文件 | `package-lock.json`、`src-tauri/Cargo.lock` | **theirs 后重生成**（`npm install` / `cargo build`），永远不要手合 | #5（版本一致性间接覆盖） | 上游每版改 |
| 13 | 本地签名身份：`macOS.signingIdentity` = `Apple Development: 283957594@qq.com (CZW2ZSC4ZM)`，让辅助功能/输入监控授权在每次重装后仍然有效 | `src-tauri/tauri.conf.json` | **ours**（上游删了这行就补回） | — （`codesign -d -r-` 人工核对） | 上游可能重写 `bundle.macOS` 这一节 |
| 14 | Fork 说明文档 | `README.md`（Orca 一节）、本文件、`orca-plugin/kurocat-bridge/README.md` | **ours**（README 冲突时两边都留） | — | 上游天天改 README |
| 15 | 更新检查：本地比官方多一个补丁号不能被判成「有新版」 | `src-tauri/src/updater.rs`（断言） | **手合** | `cargo test --lib` | 上游每版改 `updater.rs` |
| 16 | 生成物/构建卫生：`src-tauri/gen/schemas/macOS-schema.json` 等 | `src-tauri/gen/…` | **theirs / 重生成**（`cargo build` 会重写） | — | 上游每次 schema 变更 |

**当前仍然重叠的上游热文件**（`git diff --stat 98aec89 -- .` ∩ 上游 v5.2.2 改过的文件）= 16 个：

- 机械文件 6 个（合并不需要动脑子）：`package.json`、`package-lock.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`、`src-tauri/tauri.conf.json`、`README.md`
- Orca 桥功能接入点 10 个（上游没有这个功能，冲突都是「我们加几行」）：`src-tauri/src/lib.rs`、`src-tauri/src/mcp.rs`、`src-tauri/src/updater.rs`、`src/agentCompanion.ts`、`src/agentCompanionLabel.ts`、`src/main.ts`、`src/menuMain.ts`、`src/obsMain.ts`、`menu.html`、`scripts/test-agent-companion-label.mjs`

已经被挤出重叠名单的（这次抽离的成果）：`src/pet.css` 与 9 个 `locales/*.json`——它们现在与上游 **逐字节一致**。

---

## 二、同步上游的标准流程

```sh
# 1. 拿上游的新 tag 与提交（本仓库的 main 是上游发布镜像，origin/main = upstream/main）
git fetch upstream --tags

# 2. 合。rerere 已开启，之前解过的冲突会自动复用解法
git switch rychuan/sockeye
git merge main            # 或 git merge upstream/main，取决于 main 是否已经跟上

# 3. 解冲突：照上面的表取舍。
#    先看有没有可复用的解法：
git rerere status
git status                # 冲突文件逐个对照表格的「取舍」列
git rerere diff           # 看 rerere 记住的解法

# 4. 回归（全部必须绿）
cd src-tauri && cargo test --lib && cd ..          # 基线 220 passed / 1 ignored
npm run build
for f in scripts/test-*.mjs; do node "$f" || break; done
orca plugin test ./orca-plugin/kurocat-bridge
orca plugin validate ./orca-plugin/kurocat-bridge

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

启动时若被系统语言环境影响，用：
`env -u LANG -u LC_ALL -u LC_MESSAGES open -a /Applications/KuroCat.app`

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

1. 气泡定制住在 `src/local-overrides.css`（9.5px + `white-space: nowrap`，三个断点都在，没有
   `line-clamp`），并且在 `main.ts` 里排在 `pet.css` 之后导入；
2. `pet.css` 里没有我们的数值回流，且仍然是上游的 11.5px + 3 行 clamp；
3. `src-tauri/src/orca.rs` 存在、`lib.rs` 声明 `mod orca;`、`mcp.rs` 只有挂接点
   （Orca 生产代码非注释行 ≤ 30 行，且不存在第二份 `parse_orca_agent_event`）；
4. `locales/*.json` 里没有任何含 `orca` 的 key（值里提到 Orca 不管）；
5. 版本号三段 semver，`package.json` / `tauri.conf.json` / `Cargo.toml` 三处一致；
6. `orca-plugin/kurocat-bridge/orca-plugin.json` 存在且 `main` 指向的文件真实存在。

每一条都做过反向验证：把 9.5px 改回 11.5px、删掉 `mod orca;`、往 `zh-CN.json` 加回
`copy_orca`，对应测试都会红。
