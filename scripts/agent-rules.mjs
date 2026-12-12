/**
 * owner 要求 → 门禁 的对照表（第 48 轮；第 49 轮加固 evidence）。纯数据，不执行逻辑。
 *
 * 每行回答一个问题：**这条要求，今天到底是谁在守？**
 *   - `test`   — 有测试断言（`where` 里的文件必须包含 `evidence` 字符串）；
 *   - `script` — 由发布/校验脚本强制（同上）；
 *   - `manual` — 没有自动门禁，只能人工把关；必须写进 `LOCAL_AGENTS.md` 的「owner 决策点」。
 *
 * 由 `scripts/test-local-agent-rules.mjs` 守着：文件改名、条目被删、断言被改松、manual 没声明，
 * 都会变红。要加新要求就往这里加一行，不要在测试里另写一份。
 *
 * `evidence` 故意是**文件里真实存在的断言代码片段**，不是描述、不是注释：它是「断言还在」的指纹。
 * 第 49 轮起匹配前先剥 `//` 与块注释（`scripts/strip-js-comments.mjs`），注释里的同一串字不算数；
 * 且 evidence 有质量下限（长度 ≥ 12、不是「纯数字 + 单位」、不是纯空白/标点）。
 * `where` 多于一个文件时，用 `evidenceByFile` 给每个文件各自的指纹（单一字符串要在每个文件里都命中）。
 */

export const AGENT_RULES = [
  {
    id: 'bubble-size',
    requirement: '气泡更小更矮：.agent-bubble 8.5px / padding 2px 6px / line-height 1.18，窄窗再降一档，单行不换行',
    enforcedBy: 'test',
    where: ['scripts/test-local-customizations.mjs'],
    evidence: 'assert.match(base, /font-size:\\s*8\\.5px/',
    note: 'test-local-customizations #1 同时锁 340/220 两个断点与「没有 line-clamp / -webkit-box」；指纹取构建产物断言里的那条 assert.match。',
  },
  {
    id: 'upstream-file-identity',
    requirement: 'src/pet.css 与 locales/*.json 与上游逐字节一致，本地气泡样式不写回去',
    enforcedBy: 'manual',
    where: [],
    evidence: '',
    note: '缺口：没有逐字节对比上游的自动门禁。现有测试只锁 pet.css 的上游值/无本地数值、locales 无 Orca/字牌 key，以及上游文件的 CRLF；字节级一致性靠合并时人工对照 upstream。',
  },
  {
    id: 'local-only-dirs',
    requirement: '本地定制只住 src/local/ 与 src-tauri/src/local/，上游热目录不新增本地文件',
    enforcedBy: 'test',
    where: ['scripts/test-local-customizations.mjs'],
    evidence: "test('every local customization lives under",
  },
  {
    id: 'marker-budget-22',
    requirement: 'LOCAL-FORK: 标记总数保持 22（上游热文件里的重放清单）',
    enforcedBy: 'test',
    where: ['scripts/test-local-customizations.mjs'],
    evidence: 'assert.equal(total, 22',
  },
  {
    id: 'menu-marker-one',
    requirement: 'menu.html 的 LOCAL-FORK: 保持 1 处，新增 UI 只扩展现有块',
    enforcedBy: 'test',
    where: ['scripts/test-local-customizations.mjs'],
    evidence: 'assert.equal(markers, 1',
  },
  {
    id: 'css-single-entry',
    requirement: '每个 src/local/*.css 只被一个入口导入，避免 Rollup 抽共享 chunk 导致 CSS 顺序回归',
    enforcedBy: 'test',
    where: ['scripts/test-local-customizations.mjs'],
    evidence: "test('every src/local stylesheet is reached from exactly one entry point'",
  },
  {
    id: 'built-css-bubble',
    requirement: '本地构建产物里 pet 窗口只加载 main-*.css，且 main CSS 里仍是我们的 8.5px 气泡',
    enforcedBy: 'test',
    where: ['scripts/test-local-customizations.mjs'],
    evidence: "test('the built pet window loads only main CSS",
    note: '产物级断言；没有 dist 时这条会显式跳过而不是静默变绿。',
  },
  {
    id: 'version-invariant',
    requirement: '本地版本 = 上游官方版本 + 1 个补丁号（5.2.4），不是任意自增',
    enforcedBy: 'test',
    where: ['scripts/test-local-release-script.mjs'],
    evidence: "assert.equal(assertVersionInvariant('5.2.4', '5.2.3'), '5.2.4')",
    note: 'release-local.mjs 的预检也调用同一个函数，test 锁的是纯逻辑。',
  },
  {
    id: 'version-three-part',
    requirement: '版本号必须是三段 semver，package.json / tauri.conf.json / Cargo.toml 三处一致',
    enforcedBy: 'test',
    where: ['scripts/test-local-customizations.mjs'],
    evidence: 'const semver = /^\\d+\\.\\d+\\.\\d+$/;',
  },
  {
    id: 'installed-app-sha',
    requirement: '本机 /Applications/KuroCat.app 必须与当次构建产物一致，并用 sha256 对账',
    enforcedBy: 'script',
    where: ['scripts/release-local.mjs'],
    evidence: 'if (builtSha !== installedSha)',
    note: '部分缺口：脚本证明「已装 == 当次构建产物」，而「构建产物 == 当前 HEAD」由发布流程从 HEAD 发起构建保证，没有独立的 HEAD→二进制断言。',
  },
  {
    id: 'release-bundles-app',
    requirement: '发布只打 .app（npx tauri build --bundles app），不走 DMG / hdiutil',
    enforcedBy: 'script',
    where: ['scripts/release-local.mjs', 'scripts/test-local-release-script.mjs'],
    evidenceByFile: {
      'scripts/release-local.mjs': "spawn('npx', ['tauri', 'build', '--bundles', 'app']",
      'scripts/test-local-release-script.mjs': "assert.ok(withPush.some((s) => s.cmd === 'npx tauri build --bundles app'))",
    },
  },
  {
    id: 'release-tag-sort-v',
    requirement: 'tag 号按数值后缀取最大 +1（sort -V / nextLocalTag），不能用 git 字典序 tail',
    enforcedBy: 'test',
    where: ['scripts/test-local-release-script.mjs'],
    evidence: "test('tag 号递增：git 字典序（-10 排在 -9 前）喂进来也要算出 -11'",
    note: 'release-local.mjs 的 nextLocalTag 是实现本体；门禁在测试侧，指纹取那条测试名。',
  },
  {
    id: 'locale-unset',
    requirement: '启动 app 必须 unset 全部 LANG / LANGUAGE / LC_*（含 LC_CTYPE），否则界面会被系统语言影响',
    enforcedBy: 'test',
    where: ['scripts/test-local-release-script.mjs'],
    evidence: "test('启动要 unset 的 locale 变量：按当前环境动态列全 LANG/LANGUAGE/LC_*，不能写死三件套'",
    note: 'release-local.mjs 的 localeUnsetArgs 是实现本体；门禁在测试侧，指纹取那条测试名。',
  },
  {
    id: 'signing-designated-requirement',
    requirement: '签名必须是 Apple Development: 283957594@qq.com (CZW2ZSC4ZM) 这张证书，按 designated requirement 判，不按 cdhash',
    enforcedBy: 'script',
    where: ['scripts/release-local.mjs'],
    evidence: 'if (!dr.includes(`certificate leaf[subject.CN] = "${SIGNING_CN}"`))',
    note: 'spec 里曾把证书号写成 CZW2ZSC4XM；仓库与真机都是 CZW2ZSC4ZM，以实际证书为准。',
  },
  {
    id: 'no-upstream-push',
    requirement: '只推自己的 fork 分支 origin/rychuan/sockeye，不 push upstream（qianyiai/KuroCat）',
    enforcedBy: 'test',
    where: ['scripts/test-local-release-script.mjs'],
    evidence: "assert.ok(withPush.some((s) => s.cmd === 'git push origin rychuan/sockeye'))",
    note: '发布脚本把 BRANCH 写死为 rychuan/sockeye 且只 git push origin；测试锁住执行计划里的 push 行。',
  },
  {
    id: 'single-writer',
    requirement: '同一工作区同一时刻只有一个写者：只有啊农改产品代码，小钉只写 scripts/**，其余只读',
    enforcedBy: 'manual',
    where: [],
    evidence: '',
    note: '无法由机器抢占锁；由 owner/协调者派活时保证，写进 LOCAL_AGENTS.md 的 owner 决策点。',
  },
  {
    id: 'reverse-verification',
    requirement: '「修好了」必须带反向验证：把修复改回旧代码，对应测试必须变红，再改回来变绿',
    enforcedBy: 'manual',
    where: [],
    evidence: '',
    note: '流程证据，由 owner / River / 小钉人工复核；没有自动脚本能判断「旧代码」长什么样。',
  },
  {
    id: 'plate-default-single-source',
    requirement: '字牌默认值只有一个来源（src/local/angerPlateContent.ts），默认行与搬移前逐字段等价，Rust 不存第二份默认',
    enforcedBy: 'test',
    where: ['scripts/test-local-anger-plate-content.mjs'],
    evidence: "test('anger content: the moved defaults are field-for-field",
  },
  {
    id: 'plate-visible-content-lock',
    requirement: '字牌显示期间不改内容、不重烘：可见豁免 + contentRevision，编辑等到下一次喊话',
    enforcedBy: 'test',
    where: ['scripts/test-local-anger-plate.mjs'],
    evidence: "assert.equal(shown.text, stillText, '显示中的字牌被内容编辑换掉了')",
  },
  {
    id: 'editor-switch-keeps-draft',
    requirement: '编辑器切语言不丢未保存草稿（按语言保留，不静默覆盖）',
    enforcedBy: 'test',
    where: ['scripts/test-local-anger-plate-editor-dom.mjs'],
    evidence: "'切回 zh-CN 后未保存的草稿被静默覆盖了（41c80ec 修的 bug 回来了）'",
  },
  {
    id: 'editor-save-one-locale',
    requirement: '编辑器保存只替换当前语言，别国语言随最新内容一起带上（不浅合并、不用旧底）',
    enforcedBy: 'test',
    where: ['scripts/test-local-anger-plate-editor-dom.mjs'],
    evidence: "'保存 zh-CN 时 ja-JP 的行丢了或改了'",
  },
  {
    id: 'editor-restore-scope',
    requirement: '编辑器整组还原只清文字与颜色（空 linesByLocale），不动开关/尺寸/强度/持续',
    enforcedBy: 'test',
    where: ['scripts/test-local-anger-plate-editor-dom.mjs'],
    evidence: "assert.deepEqual(payload, { version: 1, linesByLocale: {} }, '还原的 payload 不是空覆盖表')",
  },
  {
    id: 'plate-privacy-guard',
    requirement: '隐私模式 / 睡觉 / naiwa / 被拎起来时不显示字牌（stepAngerPlate 调用在守卫生效的段里）',
    enforcedBy: 'test',
    where: ['scripts/test-local-customizations.mjs'],
    evidence: "line.includes('if (!isNaiwa && !this.privacyMode && !this.asleep && !scruffWanted)')",
  },
  {
    id: 'plate-anger-same-frame',
    requirement: '生气时长与字牌时长同一帧结束（outburstOver 拿字牌的真实时长）',
    enforcedBy: 'test',
    where: ['scripts/test-local-anger-plate.mjs'],
    evidence: 'Math.abs(run.angerEndedAt - run.plateEndedAt) <= 1',
  },
  {
    id: 'owner-taste-release',
    requirement: '手感 / 观感 / 文案口味 / 是否发布 / 是否同步上游 —— 只能 owner 定',
    enforcedBy: 'manual',
    where: [],
    evidence: '',
    note: 'agent 只实现与给证据，不替 owner 拍板；写进 LOCAL_AGENTS.md 的 owner 决策点。',
  },
];