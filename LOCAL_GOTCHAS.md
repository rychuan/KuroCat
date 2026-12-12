# LOCAL_GOTCHAS.md — 这个 fork 踩过的坑（agent 动手前必读）

> 每条都按「**现象 → 原因 → 正确做法**」写，全部是真实踩过的。自动化守得住的条目标在
> `scripts/agent-rules.mjs`；守不住的标 `manual` 并要求出现在 `LOCAL_AGENTS.md` 的「owner 决策点」。
> 文档只记录现状，不新造要求。

## A. 合并上游

1. **rebase 把同一个冲突逐提交重解** → rebase 会重放每个提交，同一个文件的冲突要解 N 次 → **只 `merge` 不 `rebase`**；主线镜像先 `git merge --ff-only upstream/main`。
2. **`src/pet.css` / `locales/*.json` 出现本地改动** → 这两个文件必须与上游逐字节一致，定制应住 `src/local/` → 合并时**取 theirs**；注意**没有字节级 diff 测试**，只有值/键/CRLF 层断言，必须人工对照 upstream 核一遍。
3. **`README.md` 只剩一边** → 上游天天改 README，我们的 Orca 一节不能丢 → **两边都留**（`git checkout --merge -- README.md`）；`docs/i18n/README.*` 同理。
4. **`src-tauri/src/mcp.rs` 合并后桥接失效** → 上游会重写整个文件，我们的 `use` / `if` / 调用会被吃掉 → 先取上游，再**重插挂接点**；`lib.rs` 保留 5 个标记；合并后全仓 `LOCAL-FORK:` 仍 **22**、`menu.html` 仍 **1**。
5. **被上游提交数量吓到** → 上游会改写历史（revert 后又重新提交），提交数不等于实际改动 → 合并前用 `git log --oneline main..upstream/main` **加内容 diff** 判断，不要只看数量。
6. **上游 tag 没变却改了本地版本号** → 版本不变式是「官方 + 1 补丁」 → 上游 tag 没变时**本地版本号也不变**，三处（`package.json` / `tauri.conf.json` / `Cargo.toml`）保持一致。

## B. 构建 / 发布

1. **`npm run tauri:build` 挂在 DMG 上 30 分钟** → 它会顺带打 DMG，`bundle_dmg`/`hdiutil` 可能卡死 → 只用 **`npx tauri build --bundles app`**，发布脚本带 10 分钟无产出的看门狗。
2. **找不到构建产物** → 路径写成了复数 `bundles/` → 真实路径是 `src-tauri/target/release/**bundle**/macos/KuroCat.app`（**单数**）；发布脚本运行时探测，不在源码里硬编码复数。
3. **装完界面悄悄变英文** → 进程环境带了 `LANG`/`LC_*`，常见漏网的是 **`LC_CTYPE`** → 启动前动态 unset **全部** `LANG` / `LANGUAGE` / `LC_*`（含 `LC_CTYPE`），不要写死三件套。
4. **tag 号算错** → 未排序的 `git tag | tail` 会把 `-9` 排在 `-10` 之后 → 用 `git tag --list 'local/5.2.4*' | sort -V`（发布脚本用数值后缀 `nextLocalTag`）。
5. **本机 app 不是 HEAD** → 合并/改动后忘了重装 → 每次改动后都**按 HEAD 重新构建安装**，并验四项：sha256 与构建产物一致、`codesign -d -r-` 命中 `Apple Development: 283957594@qq.com (CZW2ZSC4ZM)`（按 DR 判，不是 cdhash）、`/health` 版本、进程无 `LANG`/`LC_*`。

## C. 前端 / CSS

1. **本地样式散在上游热文件里** → 上游一改就丢 → 本地样式只住 `src/local/`；`overrides.css` **只由 `main.ts` 导入**，`menu-overrides.css` **只由 `menuMain.ts` 导入**。
2. **气泡 8.5px 被上游 11.5px 盖掉** → 同一份 local CSS 被**两个入口**导入，Rollup 抽成**共享 chunk**，它的 `<link>` 排到上游 CSS 之前，同特异性后加载的赢 → **每个 local CSS 只允许一个入口**；构建产物级断言必须存在（`dist` 存在才跑，缺则 skip 并打印原因，不许假绿）。
3. **菜单里我们的样式不生效** → 菜单窗口**不加载** `pet.css` / `main.ts`，它只有 `style.css` + `menu-overrides.css` → 菜单样式写进 `menu-overrides.css`，不要指望 pet 窗口那份。
4. **新规则影响别处 / 与上游类名打架** → 直接改上游类名会扩大冲突面 → 新样式只写本地文件并限定作用域（如 `#anger-plate-block`），**不要改上游类名**（如 `.collar-swatch`）。
5. **构建产物断言不存在** → 只测源码会漏掉 CSS 顺序这类产物级回归 → 保留读 `dist` 的产物测试；没有 `dist` 时显式 skip 并打印原因。

## D. WKWebView 特有（真机与 Chrome 行为不同）

1. **样式下拉刚打开就自己关掉** → `document` 上 `scroll` 的**捕获阶段**监听会被「浮层出现 / 菜单滚动 / 焦点移动」触发 → **滚动只重定位**（`requestAnimationFrame` 节流），不要关闭；只有 resize / Esc / 外部 `pointerdown` 关闭。
2. **用 `event.timeStamp` 判断「打开的那一次」不可靠** → `event.timeStamp` 与 `performance.now()` **可能不同源** → 用打开时的短时间窗 + `event.target` 判定，或在打开事件上 `stopPropagation()`；不要只靠时间戳相等。
3. **`position: fixed` 的浮层被裁 / 位置错** → 祖先的 `overflow: hidden` 或 transform 会改变包含块 → 浮层挂 **`document.body`** 最稳；`body.menu-window-body` 自己就是 `overflow: hidden`，不能挂在菜单块里。
4. **字体「存在」但渲染不出来** → 系统字体子集（如 Toppan Bunkyu）能被列出，但第三方 app 用不了；`document.fonts.check` 对不存在的字族也可能返回 true → 判断字体可用要看**文件在标准字体目录且体积合理**，不能只看 `system_profiler` 或 `document.fonts.check`。
5. **用 `window.confirm` / `alert` 做确认** → WKWebView 可能不弹面板、静默返回 false，整段操作被吞（第 55 轮「还原默认不生效」的真凶） → 改用**应用内两步确认**（第一次点进入 3 秒确认态，第二次才执行）；任何用户操作失败都要有可见反馈，不要留静默 `return`。

## E. 测试

1. **测试全绿但改回旧代码也不红** → 断言没挡回退 → 每条修复都要**反向验证**：把修复改回旧代码，对应测试必须变红；报告贴出变红输出。
2. **源码断言被注释骗过** → 在函数体里 `contains` 字符串，`// spawn_blocking(...)` 也算 → **先剥注释再匹配**（`//` 与 `/* */`），并要求行首调用形态（`// foo(...)` 不算）。
3. **假 DOM / 单测全绿，真机仍坏** → 假 DOM 的事件模型（捕获/冒泡、scroll、pointer）与 WKWebView 不一致 → UI 交互必须用**真 Chrome + stub `__TAURI_INTERNALS__`** 复现；复现不出来要明确写「无法在 Chrome 复现」并说明推断。
4. **区间断言等于没锁** → `< 1.4 && >= 0.8` 放过了 1.30/0.80 → 改成精确值 ± 容差（如 `Math.abs(scale - 1.25) < 0.005`）。
5. **断言状态 ≠ 断言效果** → 只断言 `classList.contains('hidden')` 时，类确实加上了、测试全绿，但元素在画面上根本没隐藏（第 54 轮浮层真凶：项目里没有全局 `.hidden { display:none }`，只有上游的组合选择器） → 任何「显隐 / 可见性 / 禁用」类断言都要断言**计算样式或几何**（`getComputedStyle(el).display` / `getBoundingClientRect()`），不要只断言类名或布尔变量。

## F. 协作

1. **把别人的未提交改动一起提交** → 多 agent 共用一个工作区 → 动手前看 `git status`，只 add 自己的文件；同一时刻只有一个写者。
2. **一提交塞了好几件事** → 回滚/审计困难 → **一任务一提交、一次构建安装、一个 tag**，不攒批。
3. **碰坏了宠物存档** → `settings.json` / `cats.json` / `wardrobe.json` 是用户数据 → 不读不写不删，测试也不要用真实路径。
4. **误 push 到 upstream** → 上游仓库不该有我们的提交 → 只 push `origin` 的 `rychuan/sockeye`，**绝不 push `upstream`**（`qianyiai/KuroCat`）。
