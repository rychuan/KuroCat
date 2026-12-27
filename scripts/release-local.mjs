#!/usr/bin/env node
/**
 * 发布打包：预检 → 构建 .app → 安装 → 校验 → 打 tag → push。
 *
 *   node scripts/release-local.mjs            # 完整跑
 *   node scripts/release-local.mjs --dry-run  # 只做预检并打印将要执行的每一步
 *   node scripts/release-local.mjs --no-push  # 跑完但不 push
 *   node scripts/release-local.mjs --skip-gates  # 跳过门禁（打印醒目警告）
 *   node scripts/release-local.mjs --check-bundle <KuroCat.app路径>
 *                                             # 不构建，用现有产物真跑「杀旧→备份→安装→校验」
 *
 * 这条脚本把 2026-12-12 真实踩过的坑逐一钉死：
 *   - `npm run tauri:build` 会顺带打 DMG，曾挂在 bundle_dmg/hdiutil 上 30 分钟超时 → 这里只打
 *     `npx tauri build --bundles app`，并带 10 分钟无产出的看门狗（中止时打印 ps 里有没有
 *     hdiutil/bundle_dmg）；
 *   - tag 号用未排序的 `git tag | tail` 会看错（`-9` 排在 `-10` 之后）→ 纯逻辑用数值后缀取最大；
 *   - 进程带 LANG=zh_CN.UTF-8 会让界面悄悄变英文 → 启动时把当前环境里所有 LANG/LANGUAGE/LC_*
 *     动态 env -u 掉（写死三件套会漏掉本机的 LC_CTYPE，真跑才炸）；
 *   - 装完必须核对 sha256、codesign 按证书判（不是 cdhash）、/health 报当前版本、ps eww 无
 *     LANG/LC_*；
 *   - 启动必须走 `env -u … open -a`（交给 launchd），并且装完硬校验 ppid == 1：2026-12-13 前是
 *     `spawn(detached)` 把二进制挂成 agent 终端的子进程，worker 会话一结束 runningboard 就把整
 *     棵进程树 clean exit 掉 —— 宠物静默消失、无 crash report；
 *   - 版本不变式：本地 = 官方 + 1 补丁，三处（package.json / tauri.conf.json / Cargo.toml）一致。
 *
 * 纯逻辑函数都导出，`scripts/test-local-release-script.mjs` 直接单测它们，不真的构建/安装。
 */

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import os from 'node:os';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BRANCH = 'rychuan/sockeye';
const APP_DEST = '/Applications/KuroCat.app';
const APP_BINARY_REL = 'Contents/MacOS/KuroCat';
const BUNDLE_REL = 'bundle/macos/KuroCat.app'; // tauri 的产物在单数 bundle/，不是 bundles/

/** 期望的构建产物路径（纯函数；路径不写死在常量里，真跑前一律先探测）。 */
export function expectedAppBundlePath(releaseDir) {
  return path.join(releaseDir, BUNDLE_REL);
}

/**
 * 运行时探测构建产物：存在则给出路径；不存在则带回 release 目录的清单，
 * 免得像上一轮那样把 bundles/（复数）写死、dry-run 看不出来、真跑才在 ditto 处炸。
 */
export function probeAppBundle(releaseDir, { exists = existsSync, listDir = readdirSync } = {}) {
  const candidate = expectedAppBundlePath(releaseDir);
  if (exists(candidate)) return { found: true, path: candidate };
  let listing;
  try {
    listing = listDir(releaseDir).join('\n  ');
  } catch {
    listing = `（读不了 ${releaseDir}）`;
  }
  return { found: false, path: candidate, listing };
}

function resolveAppBundleOrDie(releaseDir = path.join(ROOT, 'src-tauri/target/release')) {
  const probe = probeAppBundle(releaseDir);
  if (!probe.found) {
    die(
      `构建产物不存在：${probe.path}\n  ls ${releaseDir}：\n  ${probe.listing}`,
      '确认 npx tauri build --bundles app 真的成功了',
    );
  }
  return probe.path;
}
const PLUGIN_DIR = 'orca-plugin/kurocat-bridge';
const MARKER = 'LOCAL-FORK:';
const MARKER_EXPECTED = 24;
const WATCHDOG_MS = 10 * 60 * 1000;
const SIGNING_CN = 'Apple Development: 283957594@qq.com (CZW2ZSC4ZM)';
const VERSION_FILES = {
  packageJson: 'package.json',
  tauriConf: 'src-tauri/tauri.conf.json',
  cargoToml: 'src-tauri/Cargo.toml',
};

// ---------------------------------------------------------------------------
// 纯逻辑（被 test-local-release-script.mjs 单测）
// ---------------------------------------------------------------------------

/** 三段 semver；四段号（如 5.2.4.1）直接报错。 */
export function parseSemver(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!m) {
    throw new Error(`「${version}」不是三段 semver（major.minor.patch）`);
  }
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) };
}

export function formatSemver({ major, minor, patch }) {
  return `${major}.${minor}.${patch}`;
}

/** 官方版本 + 1 补丁：5.2.3 → 5.2.4。 */
export function expectedLocalVersion(official) {
  const semver = parseSemver(official);
  semver.patch += 1;
  return formatSemver(semver);
}

/** 版本不变式：本地必须恰好等于官方 + 1 补丁。 */
export function assertVersionInvariant(local, official) {
  parseSemver(local);
  const expected = expectedLocalVersion(official);
  if (local !== expected) {
    throw new Error(
      `版本不变式不成立：官方 ${official} → 本地应为 ${expected}，三处里读到的是 ${local}`,
    );
  }
  return expected;
}

/** Cargo.toml 的 [package] 段里的 version（不碰依赖自己的 version 字段）。 */
export function readCargoVersion(cargoTomlSource) {
  const section =
    cargoTomlSource.match(/^\[package\]\n[\s\S]*?(?=^\[)/m)?.[0] ?? cargoTomlSource;
  const m = section.match(/^version\s*=\s*"([^"]+)"/m);
  if (!m) {
    throw new Error('Cargo.toml 的 [package] 段里找不到 version = "..."');
  }
  return m[1];
}

/** 三处版本号必须一致；不一致时把三处都报出来。 */
export function assertVersionsConsistent({ packageJson, tauriConf, cargoToml }) {
  const pkg = JSON.parse(packageJson).version;
  const tauri = JSON.parse(tauriConf).version;
  const cargo = readCargoVersion(cargoToml);
  if (pkg !== tauri || pkg !== cargo) {
    throw new Error(
      `三处版本号不一致：package.json=${pkg}，tauri.conf.json=${tauri}，Cargo.toml=${cargo}`,
    );
  }
  parseSemver(pkg);
  return pkg;
}

/** 官方版本：git tag --list 'v*' 的第一行（v5.2.3 → 5.2.3）。 */
export function officialVersionFromTags(lines) {
  const first = lines.map((l) => l.trim()).find((l) => l !== '');
  if (!first) {
    throw new Error("git tag --list 'v*' 为空，找不到官方版本 tag");
  }
  const official = first.replace(/^v/, '');
  parseSemver(official); // 官方 tag 也必须是三段 semver
  return official;
}

/**
 * 下一个本地 tag：local/<版本>-<后缀> 取最大后缀 +1。
 * 故意不用「列表最后一个」——git 的字典序里 -9 排在 -10 之后，裸 tail 会看错；
 * 这里把后缀当数字取最大，构造 -8/-9/-10 任给顺序都得到 -11。
 */
export function nextLocalTag(tags, version) {
  const prefix = `local/${version}-`;
  const suffixes = tags
    .filter((t) => t.startsWith(prefix))
    .map((t) => t.slice(prefix.length))
    .filter((s) => /^\d+$/.test(s))
    .map(Number);
  const next = (suffixes.length ? Math.max(...suffixes) : 0) + 1;
  return `${prefix}${next}`;
}

/** --dry-run 要打印的执行计划（纯函数，方便单测）。 */
export function buildExecutionPlan({ tag, oldVersion, push, bundlePath }) {
  const bundle = bundlePath ?? expectedAppBundlePath('src-tauri/target/release');
  const steps = [];
  steps.push({
    title: '杀掉旧进程（存在才杀）',
    cmd: "pgrep -f '/Applications/KuroCat.app/Contents/MacOS/KuroCat' && pkill -f '/Applications/KuroCat.app/Contents/MacOS/KuroCat'",
  });
  steps.push({
    title: `备份已装的 ${oldVersion ?? '(未装)'} 到 /tmp/kurocat-orca-<旧版本>-backup.app`,
    cmd: `ditto '${APP_DEST}' '/tmp/kurocat-orca-${oldVersion ?? 'unknown'}-backup.app'`,
  });
  steps.push({
    title: `构建 .app（${WATCHDOG_MS / 60000} 分钟无新产出就中止）`,
    cmd: 'npx tauri build --bundles app',
  });
  steps.push({
    title: 'ditto 安装到 /Applications',
    cmd: `ditto '${bundle}' '${APP_DEST}'`,
  });
  steps.push({
    title: '校验：sha256 / codesign / 干净环境启动（open -a）/ /health / ps eww / ppid=1 / 标记数',
    cmd: '(内建，逐项见清单)',
  });
  steps.push({
    title: '打 tag',
    cmd: `git tag ${tag}`,
  });
  if (push) {
    steps.push({ title: 'push 分支', cmd: `git push origin ${BRANCH}` });
    steps.push({ title: 'push tag', cmd: `git push origin ${tag}` });
  } else {
    steps.push({ title: 'push（--no-push，跳过）', cmd: `git push origin ${BRANCH} / git push origin ${tag}` });
  }
  return steps;
}

// ---------------------------------------------------------------------------
// 副作用工具
// ---------------------------------------------------------------------------

function sh(cmd, args, opts = {}) {
  return execFileSync(cmd, args, {
    cwd: ROOT,
    encoding: 'utf8',
    ...opts,
  }).trimEnd();
}

function die(message, nextStep) {
  console.error(`\n✗ ${message}`);
  if (nextStep) console.error(`  下一步：${nextStep}`);
  process.exit(1);
}

function step(title) {
  console.log(`\n== ${title} ==`);
}

const BOLD = (s) => `\x1b[1m${s}\x1b[0m`;

// ---------------------------------------------------------------------------
// 预检
// ---------------------------------------------------------------------------

function precheck({ skipGates }) {
  const status = sh('git', ['status', '--porcelain']);
  if (status !== '') {
    die(
      '工作树不干净：\n' + status,
      '先 commit 或 stash，再跑发布脚本',
    );
  }
  console.log('✓ 工作树干净');

  const branch = sh('git', ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (branch !== BRANCH) {
    die(`当前分支是 ${branch}，必须是 ${BRANCH}`, `git checkout ${BRANCH}`);
  }
  console.log(`✓ 当前分支 ${branch}`);

  const versions = {
    packageJson: readFileSync(path.join(ROOT, VERSION_FILES.packageJson), 'utf8'),
    tauriConf: readFileSync(path.join(ROOT, VERSION_FILES.tauriConf), 'utf8'),
    cargoToml: readFileSync(path.join(ROOT, VERSION_FILES.cargoToml), 'utf8'),
  };
  let version;
  try {
    version = assertVersionsConsistent(versions);
  } catch (err) {
    die(err.message, '把三处版本号改成一致（版本规则见 LOCAL_FORK.md item 11）');
  }
  console.log(`✓ 三处版本号一致：${version}`);

  const officialTag = sh('git', ['tag', '--list', 'v*', '--sort=-v:refname'])
    .split('\n')[0];
  if (!officialTag) {
    die("git tag --list 'v*' 为空，找不到官方版本", '先同步上游 tag');
  }
  const official = officialTag.replace(/^v/, '');
  try {
    assertVersionInvariant(version, official);
  } catch (err) {
    die(err.message, '对齐上游后按「官方 + 1 补丁」改版本号');
  }
  console.log(`✓ 版本不变式：官方 ${officialTag} → 本地 ${version}（官方 + 1 补丁）`);

  const [behind, ahead] = sh('git', [
    'rev-list',
    '--left-right',
    '--count',
    `origin/${BRANCH}...HEAD`,
  ])
    .split('\t')
    .map(Number);
  console.log(`ℹ HEAD 相对 origin/${BRANCH}：领先 ${ahead} 个提交，落后 ${behind} 个提交`);
  if (behind > 0) {
    die(
      `HEAD 落后 origin/${BRANCH} ${behind} 个提交，push 会失败`,
      `git pull --ff-only 后再跑`,
    );
  }

  const head = sh('git', ['rev-parse', 'HEAD']);
  const tagList = sh('git', ['tag', '--list', `local/${version}-*`]).split('\n').filter(Boolean);
  const tag = nextLocalTag(tagList, version);
  console.log(`ℹ 现有 local/${version}-* tag（sort -V）：`);
  console.log(
    tagList.length
      ? tagList
          .slice()
          .sort((a, b) => Number(a.split('-').pop()) - Number(b.split('-').pop()))
          .map((t) => `  ${t}`)
          .join('\n')
      : '  （无）',
  );
  if (tagList.includes(tag)) {
    die(`tag ${tag} 已存在`, '检查上一轮是否已发过');
  }
  console.log(`✓ 下一个 tag：${tag}（${tagList.length ? `最大后缀 +1，共 ${tagList.length} 个` : '首个'}）`);

  if (skipGates) {
    console.log('');
    console.log(BOLD('!! --skip-gates：跳过全部门禁，发布产物未经过测试 !!'));
    console.log(BOLD('!! 正常发布不要用这个开关 !!'));
  } else {
    runGates();
  }

  return { version, official, officialTag, head, tag, ahead };
}

function cargoBin() {
  // 非交互 shell 的 PATH 往往没有 ~/.cargo/bin；兜底到默认安装位置
  try {
    const onPath = sh('which', ['cargo']);
    if (onPath) return onPath;
  } catch {
    // which 没找到
  }
  const fallback = path.join(os.homedir(), '.cargo/bin/cargo');
  if (existsSync(fallback)) return fallback;
  die('找不到 cargo（PATH 和 ~/.cargo/bin 都没有）', '先安装 Rust 或把 ~/.cargo/bin 加进 PATH');
}

function runGates() {
  step('门禁');
  const cargo = cargoBin();
  const gates = [
    { title: 'cargo test --lib', cmd: cargo, args: ['test', '--lib'], cwd: 'src-tauri' },
    { title: 'npm run build', cmd: 'npm', args: ['run', 'build'], cwd: '.' },
    ...sh('ls', ['scripts'])
      .split('\n')
      .filter((f) => /^test-.*\.mjs$/.test(f))
      .map((f) => ({
        title: `node scripts/${f}`,
        cmd: 'node',
        args: [`scripts/${f}`],
        cwd: '.',
      })),
    { title: 'node scripts/test-local-customizations.mjs（显式）', cmd: 'node', args: ['scripts/test-local-customizations.mjs'], cwd: '.' },
    { title: `orca plugin test ${PLUGIN_DIR}`, cmd: 'orca', args: ['plugin', 'test', PLUGIN_DIR], cwd: '.' },
    { title: `orca plugin validate ${PLUGIN_DIR}`, cmd: 'orca', args: ['plugin', 'validate', PLUGIN_DIR], cwd: '.' },
  ];
  for (const gate of gates) {
    process.stdout.write(`▸ ${gate.title} ... `);
    let stdout = '';
    try {
      stdout = sh(gate.cmd, gate.args, { cwd: path.join(ROOT, gate.cwd ?? '.'), stdio: ['ignore', 'pipe', 'inherit'] });
      console.log('ok');
    } catch (err) {
      console.log('FAILED');
      if (stdout) console.log(stdout);
      const errOut = err.stdout?.toString?.() ?? '';
      const errErr = err.stderr?.toString?.() ?? '';
      if (errOut) console.log(errOut);
      if (errErr) console.error(errErr);
      if (!errOut && !errErr) {
        console.error(`（无子进程输出：code=${err.code} status=${err.status}）\n${err.message}`);
      }
      die(`门禁失败：${gate.title}`, '先修测试再发布');
    }
  }
}

// ---------------------------------------------------------------------------
// 执行
// ---------------------------------------------------------------------------

function installedVersion() {
  if (!existsSync(APP_DEST)) return null;
  try {
    return sh('/usr/libexec/PlistBuddy', [
      '-c',
      'Print :CFBundleShortVersionString',
      path.join(APP_DEST, 'Contents/Info.plist'),
    ]);
  } catch {
    return null;
  }
}

function killOldApp() {
  step('杀掉旧进程');
  let pids = '';
  try {
    pids = sh('pgrep', ['-f', `${APP_DEST}/${APP_BINARY_REL}`]);
  } catch {
    pids = '';
  }
  if (!pids) {
    console.log('ℹ 没有在跑的 KuroCat 进程');
    return;
  }
  console.log(`▸ pkill（pid: ${pids.replace(/\n/g, ', ')}）`);
  try {
    sh('pkill', ['-f', `${APP_DEST}/${APP_BINARY_REL}`]);
  } catch {
    // pkill 命中即返回 0；进程恰好退完返回 1，不算失败
  }
}

function backupInstalledApp(oldVersion) {
  step('备份已装 app');
  if (!oldVersion) {
    console.log('ℹ /Applications 里没有 KuroCat.app，跳过备份');
    return null;
  }
  const backup = `/tmp/kurocat-orca-${oldVersion}-backup.app`;
  if (existsSync(backup)) {
    console.log(`ℹ 备份已存在，保留不动：${backup}`);
    return backup;
  }
  sh('ditto', [APP_DEST, backup]);
  console.log(`✓ ${APP_DEST} → ${backup}`);
  return backup;
}

function mtimeOrNull(p) {
  try {
    return statSync(p).mtimeMs;
  } catch {
    return null;
  }
}

function latestTargetActivity() {
  // 构建还在正常编译时 target/ 下会不断有新文件；bundle_dmg 挂死时 target/ 与
  // bundle 都长时间不动。两个都看，避免把一次大编译误杀。
  let latest = 0;
  const walk = (dir, depth) => {
    if (depth > 4) return;
    let entries;
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(dir, e);
      try {
        const st = statSync(p);
        if (st.isDirectory()) walk(p, depth + 1);
        else if (st.mtimeMs > latest) latest = st.mtimeMs;
      } catch {
        // 文件刚好被删，忽略
      }
    }
  };
  walk(path.join(ROOT, 'src-tauri/target'), 0);
  return latest;
}

function runBuildWithWatchdog(bundlePath) {
  step('构建 .app（npx tauri build --bundles app）');
  const startedAt = Date.now();
  let lastBundleMtime = mtimeOrNull(bundlePath);
  let lastActivity = Date.now();

  return new Promise((resolve, reject) => {
    const child = spawn('npx', ['tauri', 'build', '--bundles', 'app'], {
      cwd: ROOT,
      stdio: 'inherit',
      detached: true,
    });
    const timer = setInterval(() => {
      const m = mtimeOrNull(bundlePath);
      if (m && m !== lastBundleMtime) {
        lastBundleMtime = m;
        lastActivity = Date.now();
        console.log(`ℹ bundle 有更新（${new Date(m).toLocaleTimeString()}）`);
      }
      if (latestTargetActivity() > startedAt) {
        // target/ 还在产出新文件 → 构建在正常推进，重置计时
        lastActivity = Date.now();
      }
      if (Date.now() - lastActivity > WATCHDOG_MS) {
        clearInterval(timer);
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          // 已退出
        }
        let psOut = '';
        try {
          psOut = sh('ps', ['-eo', 'pid,etime,command']);
        } catch {
          psOut = '';
        }
        const suspects = psOut.split('\n').filter((l) => /hdiutil|bundle_dmg/.test(l));
        console.error('\n✗ 构建 10 分钟无新产出，已中止。');
        console.error(suspects.length ? 'ps 里的嫌疑进程：\n' + suspects.join('\n') : 'ps 里没有 hdiutil/bundle_dmg（可能卡在别处）');
        reject(new Error('构建看门狗超时'));
      }
    }, 15000);
    child.on('exit', (code) => {
      clearInterval(timer);
      if (code === 0) resolve(bundlePath);
      else reject(new Error(`tauri build 退出码 ${code}`));
    });
  });
}

function installApp(bundlePath) {
  step('安装');
  sh('ditto', [bundlePath, APP_DEST]);
  console.log(`✓ ${bundlePath} → ${APP_DEST}`);
}

function sha256(file) {
  return sh('shasum', ['-a', '256', file]).split(/\s+/)[0];
}

function designatedRequirement(app) {
  return sh('codesign', ['-d', '-r-', app], { stdio: ['ignore', 'pipe', 'pipe'] })
    .split('\n')
    .filter((l) => l.includes('designated =>'))
    .join(' ')
    .trim();
}

function readMcpPort() {
  const settingsPath = path.join(
    os.homedir(),
    'Library/Application Support/kuro-cat-pet/settings.json',
  );
  if (!existsSync(settingsPath)) {
    die(`找不到 ${settingsPath}`, '先在 KuroCat 菜单里开启 MCP 并记下端口');
  }
  const settings = JSON.parse(readFileSync(settingsPath, 'utf8'));
  if (!settings.mcpEnabled || !settings.mcpPort) {
    die('settings.json 里 mcpEnabled/mcpPort 缺失或未开启', '先在 KuroCat 菜单里开启 MCP');
  }
  return settings.mcpPort;
}

/**
 * 启动时要 unset 的 locale 变量：LANG、LANGUAGE 和所有 LC_*。
 * 不能写死 -u 三件套——真跑时发现本机环境带 LC_CTYPE=C.UTF-8，写死的白名单漏掉它，
 * ps eww 检查直接红。这里按当前环境动态列出，可单测。
 */
export function localeUnsetArgs(env = process.env) {
  return Object.keys(env)
    .filter((k) => /^(LANG|LANGUAGE|LC_[A-Z0-9_]+)$/.test(k))
    .sort()
    .flatMap((k) => ['-u', k]);
}

/**
 * 干净环境启动：`env -u … /usr/bin/open -a <APP_DEST>`。
 *
 * **为什么必须是 `open -a`**（2026-12-13 装了 5.2.4 好几次、宠物都自己消失了才查出来）：
 * 这里原来是 `spawn('/usr/bin/env', [...unset, <app 里的二进制>], { detached: true })` —— app 变成
 * 了 agent 终端（Orca Agents 宿主）的子进程，responsible process 就是那个终端。worker 会话一结束，
 * runningboard 按 `termination reported by proc_exit` 把整棵进程树**干净**回收：没有 crash report，
 * 日志里只有一行 clean exit，看起来像「猫根本没启动」。
 *
 * 交给 `open` 之后由 LaunchServices/launchd 拉起，父进程是 launchd（ppid=1），与会话生命周期解耦；
 * 同时 `env -u` 仍然套在 `open` 外面，`open` 继承的干净环境会原样传给新进程（`ps eww` 验证过没有
 * LANG/LC_*）。`open` 立即返回，所以不要再 detached/unref。
 */
function launchCleanEnv() {
  step('干净环境启动（open -a，交给 launchd）');
  const unset = localeUnsetArgs();
  const argv = [...unset, '/usr/bin/open', '-a', APP_DEST];
  console.log(`ℹ /usr/bin/env ${argv.join(' ')}`);
  const res = spawnSync('/usr/bin/env', argv, { stdio: 'ignore' });
  if (res.error) {
    die(`拉起 open 失败：${res.error.message}`, `手动执行：/usr/bin/env ${argv.join(' ')}`);
  }
  if (res.status !== 0) {
    die(`open -a ${APP_DEST} 退出码 ${res.status}`, `手动执行：/usr/bin/env ${argv.join(' ')}`);
  }
  console.log(
    `✓ 已用 open -a 交给 launchd（去掉 ${unset.length / 2} 个 locale 变量，不随 agent 会话退出）`,
  );
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForHealth(port, version, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = '';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`);
      const body = await res.json();
      if (body.version === version) return body;
      lastError = `/health 报的版本是 ${body.version}，期望 ${version}`;
    } catch (err) {
      lastError = String(err.message ?? err);
    }
    await sleep(1000);
  }
  die(`等不到 /health（127.0.0.1:${port}）：${lastError}`, '看 app 日志，或确认 MCP 已开启');
}

function checkPsEnv(pid) {
  const command = sh('ps', ['eww', '-p', pid, '-o', 'command=']);
  const bad = command.match(/\b(LANG|LC_ALL|LC_MESSAGES|LC_CTYPE|LC_NUMERIC)=\S*/g);
  if (bad) {
    die(`进程环境里有 locale 变量：${bad.join(' ')}`, '启动路径必须经过 env -u');
  }
  console.log('✓ ps eww 里无 LANG/LC_*');
  return pid;
}

function findAppPid() {
  return sh('pgrep', ['-f', `${APP_DEST}/${APP_BINARY_REL}`]).split('\n')[0];
}

/** `ps -o ppid= -p <pid>` 的原始输出（带前导空格）；进程已不在时返回空串。 */
function parentPidOf(pid) {
  try {
    return sh('ps', ['-o', 'ppid=', '-p', pid]);
  } catch {
    return '';
  }
}

/**
 * 硬校验（防回归，纯函数）：app 必须被 launchd 直接收养，ppid == 1。
 *
 * 没有这一条，启动方式退回 `spawn(detached)` 也不会有人发现 —— 装完当场 /health 是通的、ps eww 也
 * 干净，只有等 agent 会话结束才静默消失（昨晚就是这个形状）。ppid 是「谁生了它」的直接证据：
 * ppid=1 说明它是 launchd 的孤儿/被收养进程，生命周期归 launchd 和它自己管，跟任何终端会话无关；
 * ppid=别的数字说明它仍然是那个进程的子进程，会话收尾时会被一起回收。
 *
 * 这条校验**必须在启动脚本还活着的时候跑**（就是 waitForHealth 之后这一处）：脚本一退出，被 spawn
 * 出来的孤儿也会被 launchd 收养、ppid 变成 1（反向验证时实测到了），那时再查就查不出来了。
 */
export function assertLaunchdParent(ppidRaw) {
  const ppid = String(ppidRaw ?? '').trim();
  if (ppid !== '1') {
    throw new Error(
      `启动后的进程 ppid=${ppid || '(空)'}，不是 1（launchd）：启动方式退回了直接 spawn，宠物会随 agent 会话消失`,
    );
  }
  return ppid;
}

function countMarkers() {
  let out = '';
  try {
    out = sh('grep', ['-rn', MARKER, 'src', 'src-tauri/src']);
  } catch (err) {
    if (err.status === 1) return 0;
    throw err;
  }
  return out.split('\n').filter(Boolean).length;
}

async function verifyInstall({ version, tag, head, bundlePath }) {
  step('校验');
  const checks = [];

  const builtBin = path.join(bundlePath, APP_BINARY_REL);
  const installedBin = path.join(APP_DEST, APP_BINARY_REL);
  const builtSha = sha256(builtBin);
  const installedSha = sha256(installedBin);
  if (builtSha !== installedSha) {
    die(`sha256 不一致：构建 ${builtSha} vs 已装 ${installedSha}`, '重新 ditto 安装');
  }
  console.log(`✓ sha256 一致：${builtSha.slice(0, 12)}…`);
  checks.push(['sha256 前 12 位', builtSha.slice(0, 12)]);

  const dr = designatedRequirement(APP_DEST);
  if (!dr.includes(`certificate leaf[subject.CN] = "${SIGNING_CN}"`)) {
    die(`designated requirement 不是按证书判：${dr || '(空)'}`, '重新用 Apple Development 证书签名');
  }
  if (dr.includes('cdhash')) {
    die(`designated requirement 钉的是 cdhash（ad hoc）：${dr}`, '必须按证书签名，权限才能跨版本保留');
  }
  sh('codesign', ['--verify', '--strict', '--all-architectures', APP_DEST]);
  console.log(`✓ codesign：${dr}`);
  checks.push(['codesign', dr]);

  launchCleanEnv();

  const port = readMcpPort();
  const health = await waitForHealth(port, version);
  console.log(`✓ /health：${JSON.stringify(health)}`);
  checks.push(['health', JSON.stringify(health)]);

  const pid = findAppPid();
  if (!pid) die('启动后找不到 KuroCat 进程', '手动启动看报错');

  checkPsEnv(pid);

  let ppid;
  try {
    ppid = assertLaunchdParent(parentPidOf(pid));
  } catch (err) {
    die(
      err.message,
      '启动必须走 launchCleanEnv() 里的 `env -u … open -a <APP_DEST>`，不许再把二进制 spawn 成子进程',
    );
  }
  console.log(`✓ ppid=${ppid}（launchd 直接收养，不随 agent 会话回收）`);
  checks.push(['ppid', ppid]);

  const markers = countMarkers();
  if (markers !== MARKER_EXPECTED) {
    die(`LOCAL-FORK: 标记数是 ${markers}，应为 ${MARKER_EXPECTED}`, '检查是否漏改或多加了标记');
  }
  console.log(`✓ LOCAL-FORK: 标记 ${markers} 处`);
  checks.push(['标记数', String(markers)]);

  checks.push(['版本', version]);
  checks.push(['提交', head.slice(0, 12)]);
  checks.push(['tag', tag]);
  return checks;
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

function printPlan(steps) {
  console.log('\n== 将要执行的每一步（--dry-run，不会真的跑）==');
  for (const s of steps) {
    console.log(`\n  ${s.title}\n    $ ${s.cmd}`);
  }
}

/**
 * --check-bundle <KuroCat.app>：跳过预检/门禁/构建，用现有产物把「杀旧 → 备份 →
 * 安装 → 校验」真跑一遍。给改安装/校验逻辑的人一个不构建就能验证的入口。
 */
async function runCheckBundle(given) {
  step(`--check-bundle：不构建，真跑「杀旧 → 备份 → 安装 → 校验」`);
  if (!existsSync(given)) {
    const parent = path.dirname(given);
    let listing;
    try {
      listing = readdirSync(parent).join('\n  ');
    } catch {
      listing = `（读不了 ${parent}）`;
    }
    die(
      `--check-bundle 的产物不存在：${given}\n  ls ${parent}：\n  ${listing}`,
      '先跑一次 npx tauri build --bundles app，或给对路径',
    );
  }
  const bundlePath = given;
  const version = sh('/usr/libexec/PlistBuddy', [
    '-c',
    'Print :CFBundleShortVersionString',
    path.join(bundlePath, 'Contents/Info.plist'),
  ]);
  console.log(`ℹ 产物版本：${version}`);
  console.log(`ℹ 产物路径：${bundlePath}`);

  const oldVersion = installedVersion();
  killOldApp();
  backupInstalledApp(oldVersion);
  installApp(bundlePath);
  const checks = await verifyInstall({
    version,
    tag: '(check-bundle，不打 tag)',
    head: '(check-bundle，不读提交)',
    bundlePath,
  });

  step('可复核清单');
  for (const [k, v] of checks) console.log(`  ${k}: ${v}`);
  console.log(`\n${BOLD('✓ check-bundle 完成（未构建、未打 tag、未 push）')}`);
}

async function main() {
  const args = process.argv.slice(2);
  const readArgValue = (flag) => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : null;
  };
  const dryRun = args.includes('--dry-run');
  const noPush = args.includes('--no-push');
  const skipGates = args.includes('--skip-gates');
  const push = !noPush;
  const checkBundleRaw = readArgValue('--check-bundle');
  if (args.includes('--check-bundle') && (!checkBundleRaw || checkBundleRaw.startsWith('--'))) {
    die('--check-bundle 需要一个 KuroCat.app 路径', '例：node scripts/release-local.mjs --check-bundle src-tauri/target/release/bundle/macos/KuroCat.app');
  }
  const checkBundle = checkBundleRaw;

  console.log(BOLD('KuroCat 本地发布'));

  if (checkBundle) {
    await runCheckBundle(checkBundle);
    return;
  }

  const pre = precheck({ skipGates });

  const oldVersion = installedVersion();
  console.log(`ℹ 已装的 /Applications/KuroCat.app 版本：${oldVersion ?? '（未安装）'}`);

  const releaseDir = path.join(ROOT, 'src-tauri/target/release');
  // dry-run 时产物可能还没构建出来：有就用探测到的，没有就显示期望路径
  const probe = probeAppBundle(releaseDir);
  if (dryRun && !probe.found) {
    console.log(`ℹ 构建产物还没生成（真跑时会在构建后再探测）：${probe.path}`);
  }
  const plan = buildExecutionPlan({
    tag: pre.tag,
    oldVersion,
    push,
    bundlePath: probe.found ? probe.path : expectedAppBundlePath(releaseDir),
  });
  if (dryRun) {
    printPlan(plan);
    console.log('\n✓ dry-run 结束：以上为计划，未构建、未安装、未打 tag、未 push。');
    return;
  }

  killOldApp();
  backupInstalledApp(oldVersion);
  const bundlePath = await runBuildWithWatchdog(expectedAppBundlePath(releaseDir));
  installApp(resolveAppBundleOrDie(releaseDir));
  const checks = await verifyInstall({ ...pre, bundlePath });

  step('tag 与 push');
  sh('git', ['tag', pre.tag]);
  console.log(`✓ git tag ${pre.tag}`);
  if (push) {
    sh('git', ['push', 'origin', BRANCH]);
    console.log(`✓ git push origin ${BRANCH}`);
    sh('git', ['push', 'origin', pre.tag]);
    console.log(`✓ git push origin ${pre.tag}`);
  } else {
    console.log(`ℹ --no-push：跳过。之后手动执行：`);
    console.log(`    git push origin ${BRANCH}`);
    console.log(`    git push origin ${pre.tag}`);
  }

  step('可复核清单');
  for (const [k, v] of checks) console.log(`  ${k}: ${v}`);
  console.log(`  push: ${push ? `origin/${BRANCH} + origin/${pre.tag}` : '(跳过)'}`);
  console.log(`\n${BOLD('✓ 发布完成')}`);
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  main().catch((err) => {
    console.error(`\n✗ ${err.message}`);
    process.exit(1);
  });
}
