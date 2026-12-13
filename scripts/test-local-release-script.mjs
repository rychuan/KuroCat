/**
 * 发布脚本 `scripts/release-local.mjs` 的纯逻辑单测——不真的构建、不安装、不 push。
 *
 *   node scripts/test-local-release-script.mjs
 *
 * 专门钉死 2026-12-12 踩过的坑：
 *   - tag 号用未排序的 `git tag | tail` 会看错（字典序里 -9 排在 -10 之后），必须按数值后缀取最大；
 *   - 版本不变式「本地 = 官方 + 1 补丁」，四段号要报错；
 *   - package.json / tauri.conf.json / Cargo.toml 三处版本必须一致；
 *   - --dry-run 不产生副作用（不构建、不安装、不打 tag、不碰工作树）。
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = 'scripts/release-local.mjs';
const SCRIPT_SOURCE = readFileSync(path.join(ROOT, SCRIPT), 'utf8');

import {
  assertLaunchdParent,
  assertVersionInvariant,
  assertVersionsConsistent,
  buildExecutionPlan,
  expectedAppBundlePath,
  expectedLocalVersion,
  nextLocalTag,
  officialVersionFromTags,
  parseSemver,
  probeAppBundle,
  readCargoVersion,
  localeUnsetArgs,
} from './release-local.mjs';

test('tag 号递增：git 字典序（-10 排在 -9 前）喂进来也要算出 -11', () => {
  // git tag 输出的就是这种字典序；裸 `| tail` 会拿到 -9，算出 -10（已存在）——那个坑
  assert.equal(
    nextLocalTag(
      ['local/5.2.4-10', 'local/5.2.4-8', 'local/5.2.4-9'],
      '5.2.4',
    ),
    'local/5.2.4-11',
  );
});

test('tag 号递增：任给顺序、缺号、无 tag 都取数值最大 +1', () => {
  assert.equal(
    nextLocalTag(
      ['local/5.2.4-9', 'local/5.2.4-10', 'local/5.2.4-8'],
      '5.2.4',
    ),
    'local/5.2.4-11',
  );
  assert.equal(
    nextLocalTag(['local/5.2.4-3', 'local/5.2.4-41'], '5.2.4'),
    'local/5.2.4-42',
  );
  assert.equal(nextLocalTag([], '5.2.4'), 'local/5.2.4-1');
  // 不能被别的版本号的 tag 或带非数字后缀的 tag 干扰
  assert.equal(
    nextLocalTag(['local/5.2.3-99', 'local/5.2.4-rc1', 'local/5.2.4-7'], '5.2.4'),
    'local/5.2.4-8',
  );
});

test('版本不变式：官方 5.2.3 → 期望 5.2.4', () => {
  assert.equal(expectedLocalVersion('5.2.3'), '5.2.4');
  assert.equal(assertVersionInvariant('5.2.4', '5.2.3'), '5.2.4');
});

test('版本不变式：不是「官方 + 1 补丁」要报错', () => {
  assert.throws(() => assertVersionInvariant('5.2.5', '5.2.3'), /5\.2\.4/);
  assert.throws(() => assertVersionInvariant('5.2.3', '5.2.3'), /5\.2\.4/);
});

test('版本不变式：四段号要报错', () => {
  assert.throws(() => parseSemver('5.2.4.1'), /三段 semver/);
  assert.throws(() => assertVersionInvariant('5.2.4.1', '5.2.3'), /三段 semver/);
  assert.throws(() => parseSemver('5.2'), /三段 semver/);
});

test('三处版本一致性：一致时通过并返回版本', () => {
  assert.equal(
    assertVersionsConsistent({
      packageJson: JSON.stringify({ name: 'kuro-cat-pet', version: '5.2.4' }),
      tauriConf: JSON.stringify({ version: '5.2.4' }),
      cargoToml: '[package]\nname = "kuro-cat-pet"\nversion = "5.2.4"\n\n[dependencies]\nserde = { version = "1.0" }\n',
    }),
    '5.2.4',
  );
});

test('三处版本一致性：构造不一致要报错，并把三处都报出来', () => {
  assert.throws(
    () =>
      assertVersionsConsistent({
        packageJson: JSON.stringify({ version: '5.2.4' }),
        tauriConf: JSON.stringify({ version: '5.2.5' }),
        cargoToml: '[package]\nversion = "5.2.4"\n',
      }),
    /package\.json=5\.2\.4.*tauri\.conf\.json=5\.2\.5.*Cargo\.toml=5\.2\.4/s,
  );
});

test('Cargo.toml 读的是 [package] 段的 version，不是依赖的 version', () => {
  assert.equal(
    readCargoVersion('[package]\nname = "app"\nversion = "5.2.4"\n\n[dependencies]\nx = { version = "1.0" }\n'),
    '5.2.4',
  );
  assert.throws(() => readCargoVersion('[dependencies]\nx = { version = "1.0" }\n'), /version/);
});

test('官方版本从 v* tag 行里取第一行并剥掉 v', () => {
  assert.equal(officialVersionFromTags(['v5.2.3', 'v5.2.2']), '5.2.3');
  assert.throws(() => officialVersionFromTags(['']), /为空/);
});

test('执行计划：--no-push 时不包含 push 步骤，--push 默认含分支与 tag 两条', () => {
  const withPush = buildExecutionPlan({ tag: 'local/5.2.4-43', oldVersion: '5.2.4', push: true, bundlePath: '/x/KuroCat.app' });
  assert.ok(withPush.some((s) => s.cmd === 'git push origin rychuan/sockeye'));
  assert.ok(withPush.some((s) => s.cmd === 'git push origin local/5.2.4-43'));

  const noPush = buildExecutionPlan({ tag: 'local/5.2.4-43', oldVersion: '5.2.4', push: false, bundlePath: '/x/KuroCat.app' });
  assert.ok(!noPush.some((s) => s.cmd.startsWith('git push') && !s.title.includes('--no-push')));
  // 构建必须只打 .app，不许顺带打 DMG（bundle_dmg/hdiutil 挂死那个坑）
  assert.ok(withPush.some((s) => s.cmd === 'npx tauri build --bundles app'));
  assert.ok(!withPush.some((s) => s.cmd.includes('tauri:build') || s.cmd.includes('dmg')));
  // 安装步骤必须用传入的（探测出来的）产物路径
  assert.ok(
    withPush.some((s) => s.title.includes('ditto 安装') && s.cmd.includes('/x/KuroCat.app')),
    '安装步骤要吃探测出的 bundlePath',
  );
});

test('产物路径来自探测：bundle 是单数，脚本里不得出现复数 bundles/ 硬编码', () => {
  assert.ok(!/release\/bundles\//.test(SCRIPT_SOURCE), '脚本里不许写死 bundles/（复数，上一轮的真坑）');
  assert.ok(SCRIPT_SOURCE.includes('probeAppBundle('), '真跑前必须先探测构建产物');
  assert.ok(SCRIPT_SOURCE.includes('resolveAppBundleOrDie('), '安装前必须用 resolveAppBundleOrDie 解析产物路径');
  assert.ok(SCRIPT_SOURCE.includes('--check-bundle'), '要提供 --check-bundle 入口');
});

test('启动要 unset 的 locale 变量：按当前环境动态列全 LANG/LANGUAGE/LC_*，不能写死三件套', () => {
  // 真跑时本机带 LC_CTYPE=C.UTF-8，写死 -u LANG/LC_ALL/LC_MESSAGES 会漏掉它
  assert.deepEqual(
    localeUnsetArgs({ LANG: 'zh_CN.UTF-8', LC_CTYPE: 'C.UTF-8', PATH: '/usr/bin' }),
    ['-u', 'LANG', '-u', 'LC_CTYPE'],
  );
  assert.deepEqual(
    localeUnsetArgs({ LC_ALL: 'zh_CN.UTF-8', LC_MESSAGES: 'zh_CN.UTF-8', LANGUAGE: 'zh' }),
    ['-u', 'LANGUAGE', '-u', 'LC_ALL', '-u', 'LC_MESSAGES'],
  );
  assert.deepEqual(localeUnsetArgs({ PATH: '/usr/bin' }), []);
});

test('启动方式：launchCleanEnv 必须走 open -a，不许把 app 二进制当子进程', () => {
  const block = SCRIPT_SOURCE.match(/function launchCleanEnv\(\)[\s\S]*?\n\}/)?.[0];
  assert.ok(block, '脚本里必须有 launchCleanEnv()');
  assert.ok(block.includes("'/usr/bin/open'"), '必须用 /usr/bin/open 拉起（交给 launchd）');
  assert.ok(block.includes("'-a'"), 'open 必须带 -a <app 路径>');
  assert.ok(!block.includes('APP_BINARY_REL'), '不许再把 Contents/MacOS/KuroCat 当子进程直接跑');
  assert.ok(!block.includes('detached'), 'open 会立刻返回，不需要 detached/unref');
  assert.ok(block.includes('localeUnsetArgs()'), '干净环境语义要保留（-u 由 localeUnsetArgs 拼）');
});

test('ppid 硬校验：ppid 不是 1 时必须报红，说清「随 agent 会话消失」', () => {
  // 2026-12-13 的坑：spawn(detached) 把 app 挂成 agent 终端子进程 → 会话结束被 runningboard 回收
  assert.equal(assertLaunchdParent('1'), '1');
  assert.equal(assertLaunchdParent('      1\n'), '1');
  assert.throws(() => assertLaunchdParent('76664'), /ppid=76664.*不是 1（launchd）.*随 agent 会话消失/);
  assert.throws(() => assertLaunchdParent(''), /ppid=\(空\)/);
  assert.throws(() => assertLaunchdParent(undefined), /ppid=\(空\)/);
  // 校验必须真的接在安装后的校验流程里，且进可复核清单
  assert.ok(
    /assertLaunchdParent\(parentPidOf\(pid\)\)/.test(SCRIPT_SOURCE),
    'verifyInstall 里要用 ps 的 ppid 结果去断言',
  );
  assert.ok(SCRIPT_SOURCE.includes("checks.push(['ppid', ppid])"), 'ppid 要进可复核清单');
});

test('probeAppBundle：临时目录造一个假 bundle，探测命中且路径正确', () => {
  const release = mkdtempSync(path.join(os.tmpdir(), 'kurocat-release-'));
  try {
    const missing = probeAppBundle(release, { exists: existsSync, listDir: readdirSync });
    assert.equal(missing.found, false);
    assert.equal(missing.path, expectedAppBundlePath(release));
    assert.ok(!missing.path.includes('bundles/'), '期望路径必须是单数 bundle/');

    // 造一个假 bundle（带二进制，模拟真产物）
    const fake = expectedAppBundlePath(release);
    mkdirSync(path.join(fake, 'Contents/MacOS'), { recursive: true });
    writeFileSync(path.join(fake, 'Contents/MacOS/KuroCat'), '#!/bin/sh\n');
    const hit = probeAppBundle(release);
    assert.equal(hit.found, true);
    assert.equal(hit.path, fake);

    // release 目录不存在时探测失败且给出可读提示
    const noDir = probeAppBundle(path.join(release, 'no-such-dir'));
    assert.equal(noDir.found, false);
    assert.ok(noDir.listing.includes('读不了'), '读不了目录要说明白');
  } finally {
    rmSync(release, { recursive: true, force: true });
  }
});

test('dry-run 不产生副作用：跑一遍后工作树、tag 列表都原样', () => {
  const statusBefore = git('status', '--porcelain');
  const tagsBefore = git('tag', '--list');

  const run = spawnNode(SCRIPT, ['--dry-run', '--skip-gates']);

  if (statusBefore === '') {
    assert.equal(run.status, 0, `dry-run 应成功退出，实际输出：\n${run.stdout}${run.stderr}`);
    assert.ok(run.stdout.includes('dry-run 结束'), 'dry-run 要打印结束语');
    assert.ok(run.stdout.includes('将要执行的每一步'), 'dry-run 要打印计划');
  } else {
    // 脏工作树上 dry-run 必须中止而不是继续
    assert.notEqual(run.status, 0, `脏工作树上的 dry-run 应非 0 退出，输出：\n${run.stdout}${run.stderr}`);
    assert.ok(
      /工作树不干净/.test(run.stdout + run.stderr),
      '中止时要说清原因',
    );
  }

  assert.equal(git('status', '--porcelain'), statusBefore, 'dry-run 不得改动工作树');
  assert.equal(git('tag', '--list'), tagsBefore, 'dry-run 不得创建 tag');
});

test('dry-run 失败路径：脏工作树上必须中止（构造一个未跟踪文件）', () => {
  const probe = path.join(ROOT, '.dry-run-dirty-probe.tmp');
  execFileSync('touch', [probe]);
  try {
    const { stdout, stderr, status } = spawnNode(SCRIPT, ['--dry-run', '--skip-gates']);
    assert.notEqual(status, 0, '脏工作树上 dry-run 必须非 0 退出');
    const combined = stdout + stderr;
    assert.ok(combined.includes('工作树不干净'), '必须说清失败原因');
    assert.ok(combined.includes('下一步'), '必须给出下一步');
  } finally {
    execFileSync('rm', ['-f', probe]);
  }
});

function git(...args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trimEnd();
}

function spawnNode(script, args) {
  let result;
  try {
    const stdout = execFileSync('node', [script, ...args], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 120000,
    });
    result = { stdout, stderr: '', status: 0 };
  } catch (err) {
    result = {
      stdout: err.stdout?.toString() ?? '',
      stderr: err.stderr?.toString() ?? '',
      status: err.status ?? 1,
    };
  }
  return result;
}
