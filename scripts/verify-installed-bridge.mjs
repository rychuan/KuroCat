#!/usr/bin/env node
/**
 * Answers one question with an exit code: is the Orca bridge plugin Orca is loading the same bytes
 * as this checkout, and which version does it claim to be?
 *
 *   node scripts/verify-installed-bridge.mjs                 # default install dir, warn if absent
 *   node scripts/verify-installed-bridge.mjs --strict        # absent copy is a failure (after install)
 *   node scripts/verify-installed-bridge.mjs --dir /path     # another machine / another HOME
 *   node scripts/verify-installed-bridge.mjs --self-test     # prove this script catches drift
 *
 * KuroCat writes the plugin folder in its own app data directory from strings compiled into the
 * binary (`ensure_orca_bridge_plugin` in `src-tauri/src/local/orca_bridge_install.rs`), and Orca dev-loads that folder.
 * Nothing in the build compares the two, so "installed 0.2.2, repo 0.2.3" is silent until someone
 * reads a log. KuroCat therefore also writes `.install-stamp` next to the plugin:
 *
 *     version=<the manifest's version>
 *     sha256=<one hash of the whole runtime tree>
 *
 * and this script recomputes both from the checkout. The hash recipe (also spelled out in the
 * stamp and in the plugin README) is:
 *
 *     sha256( manifest + NUL + src/<name>.ts + NUL + … )   — manifest first, then `src/*.ts`
 *                                                            by file name, tests excluded
 *
 * One NUL byte between files, because no source file contains one: without a separator, two
 * different file sets could hash the same, and "a file was split in two" is exactly a drift this is
 * supposed to catch.
 *
 * Exit codes: 0 the copy matches (or there is no copy and `--strict` was not given); 2 the copy
 * drifted, in which case every differing file and the differing lines are printed; 3 there is no
 * copy and `--strict` was given.
 */

import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// The payload set and the tree hash come from one place, so this checker and the repo-side lock
// (`test-orca-bridge-install.mjs`, `orca-bridge-stamp.mjs`) can never be two recipes that drift.
import {
  LOCK_NAME,
  PLUGIN,
  ROOT,
  parseFields,
  payloadsOf,
  runtimeNames,
  treeHash,
} from './orca-bridge-payload.mjs';

const SELF = fileURLToPath(import.meta.url);
const STAMP_NAME = '.install-stamp';
const VERSION_PREFIX = 'version=';
const SHA_PREFIX = 'sha256=';

/**
 * Where KuroCat's app data lands on macOS. Override with `--dir` or `KUROCAT_BRIDGE_INSTALL_DIR`
 * (`orca-plugin dev load` also takes a path, so a check on another machine needs no source edit).
 */
const DEFAULT_INSTALL_DIR = path.join(
  os.homedir(),
  'Library',
  'Application Support',
  'kuro-cat-pet',
  'orca-plugin',
  'kurocat-bridge',
);

const EXIT_MATCH = 0;
const EXIT_DRIFT = 2;
const EXIT_ABSENT_STRICT = 3;

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** `{ version, sha256 }` from a stamp, or `{ error }` when a field is unreadable. */
function parseStamp(text) {
  const parsed = parseFields(text);
  if (parsed.error) return { error: `stamp ${parsed.error}` };
  return parsed;
}

/** First differing byte, plus the line it falls on in both copies, for a readable report. */
function firstDifference(expected, actual) {
  const limit = Math.min(expected.length, actual.length);
  let offset = 0;
  while (offset < limit && expected[offset] === actual[offset]) offset += 1;
  const lineOf = (bytes, at) => bytes.subarray(0, at).toString('utf8').split('\n').length;
  const lineAt = (bytes, line) => bytes.toString('utf8').split('\n')[line - 1] ?? '';
  const expectedLine = lineOf(expected, offset);
  const actualLine = lineOf(actual, offset);
  return {
    offset,
    expectedLine,
    actualLine,
    expectedText: lineAt(expected, expectedLine),
    actualText: lineAt(actual, actualLine),
  };
}

/**
 * The repo-side baseline, `VERSION.lock`: the version **and** bytes the checkout claims, which is
 * also what a stamp written from this checkout would contain. Read only to make a drift report say
 * *which* of the two the installed copy disagrees with — an install check must not fail because the
 * repo's own lock is stale (`test-orca-bridge-install.mjs` owns that), but a reader with both red
 * needs to know whether the app wrote old bytes or the checkout moved.
 */
function readLock() {
  const file = path.join(ROOT, PLUGIN, LOCK_NAME);
  if (!fs.existsSync(file)) return undefined;
  const parsed = parseFields(fs.readFileSync(file, 'utf8'));
  return parsed.error ? { error: parsed.error } : parsed;
}

const clip = (text) => {
  const shown = text.length > 120 ? `${text.slice(0, 120)}…` : text;
  return JSON.stringify(shown);
};

/**
 * Compares `installedDir` with this checkout.
 *
 * Returns `{ state: 'missing' }`, `{ state: 'match', version }`, or
 * `{ state: 'drift', version, problems: [string] }` — no process exiting, so `--self-test` can use
 * the same code the CLI uses.
 */
function compare(installedDir) {
  if (!fs.existsSync(path.join(installedDir, 'orca-plugin.json'))) return { state: 'missing' };

  const expected = payloadsOf(path.join(ROOT, PLUGIN));
  const expectedHash = treeHash(expected);
  const expectedVersion = JSON.parse(
    fs.readFileSync(path.join(ROOT, PLUGIN, 'orca-plugin.json'), 'utf8'),
  ).version;
  const problems = [];
  if (!fs.existsSync(path.join(installedDir, 'src'))) {
    problems.push('src/: 安装目录里没有源码目录（只有 manifest，Orca 会加载失败）');
  }

  for (const { rel, bytes } of expected) {
    const target = path.join(installedDir, rel);
    if (!fs.existsSync(target)) {
      problems.push(`${rel}: 安装目录里没有这个文件（仓库有 ${bytes.length} 字节）`);
      continue;
    }
    const actual = fs.readFileSync(target);
    if (Buffer.compare(bytes, actual) === 0) continue;
    if (actual.length === bytes.length) {
      const diff = firstDifference(bytes, actual);
      problems.push(
        `${rel}: 第 ${diff.expectedLine} 行差一个字节（偏移 ${diff.offset}）\n` +
          `    仓库: ${clip(diff.expectedText)}\n` +
          `    安装: ${clip(diff.actualText)}`,
      );
    } else {
      problems.push(`${rel}: 长度不同（仓库 ${bytes.length} 字节，安装 ${actual.length} 字节）`);
    }
    problems.push(`    sha256 仓库 ${sha(bytes)}\n    sha256 安装 ${sha(actual)}`);
  }

  // A file the repo no longer has would be transpiled by Orca all the same, so a renamed module
  // leaves a stale copy behind that nothing else would notice.
  const expectedNames = new Set(expected.map((p) => p.rel));
  for (const rel of runtimeNames(installedDir)) {
    if (!expectedNames.has(rel)) problems.push(`${rel}: 安装目录多出这个文件（仓库里没有）`);
  }

  const stampPath = path.join(installedDir, STAMP_NAME);
  if (!fs.existsSync(stampPath)) {
    problems.push(`${STAMP_NAME}: 没有安装戳（旧版 KuroCat 写下的目录？重开一次 app 会补上）`);
  } else {
    const stamp = parseStamp(fs.readFileSync(stampPath, 'utf8'));
    if (stamp.error) problems.push(`${STAMP_NAME}: ${stamp.error}`);
    else {
      if (stamp.version !== expectedVersion) {
        problems.push(
          `${STAMP_NAME}: version=${stamp.version}，仓库清单是 ${expectedVersion}（装的是哪一版一目了然）`,
        );
      }
      if (stamp.sha256 !== expectedHash) {
        problems.push(
          `${STAMP_NAME}: sha256=${stamp.sha256}\n    sha256 仓库 ${expectedHash}\n` +
            '    说明：安装目录的字节与仓库不同，或戳是旧版本写下的',
        );
      }
    }
  }

  if (problems.length === 0) return { state: 'match', version: expectedVersion };

  // A third baseline, for the drift report only: the repo's own lock, plus whether the installed
  // stamp agrees with it. "Stamp == lock, but neither == the checkout" is a different story from
  // "the app wrote bytes the repo never had", and the reader should not have to diff by hand.
  const lock = readLock();
  const stampText = fs.existsSync(stampPath) ? parseStamp(fs.readFileSync(stampPath, 'utf8')) : undefined;
  const stampAgreesWithLock =
    Boolean(lock && !lock.error && stampText && !stampText.error) &&
    stampText.version === lock.version &&
    stampText.sha256 === lock.sha256;
  return { state: 'drift', version: expectedVersion, problems, lock, stampAgreesWithLock };
}

function report(result, installedDir) {
  if (result.state === 'match') {
    console.log(`installed copy matches repo (version ${result.version})`);
    return EXIT_MATCH;
  }
  if (result.state === 'missing') {
    if (STRICT) {
      console.error(`no installed copy at ${installedDir}`);
      console.error('--strict: 装机后必须有一份与仓库一致的副本（没装过才允许缺）');
      return EXIT_ABSENT_STRICT;
    }
    console.warn(`warning: no installed copy at ${installedDir} (nothing to verify; --strict makes this an error)`);
    return EXIT_MATCH;
  }
  console.error(`installed copy drifted from repo (repo version ${result.version})`);
  console.error(`installed dir: ${installedDir}`);
  for (const problem of result.problems) console.error(`  - ${problem}`);
  if (result.lock) {
    if (result.lock.error) {
      console.error(`  ${PLUGIN}/${LOCK_NAME}: ${result.lock.error} — 仓库锁本身读不出来（测试会红）`);
    } else {
      console.error(
        `repo lock (${PLUGIN}/${LOCK_NAME}): version=${result.lock.version} sha256=${result.lock.sha256}`,
      );
      if (result.stampAgreesWithLock) {
        console.error(
          '  note: 安装戳与仓库锁一致，但都不是这个 checkout 的 payload — 仓库的锁/文件集动过，' +
            '跑 `node scripts/test-orca-bridge-install.mjs` 把仓库自己的漂移修好，再重装一次',
        );
      }
    }
  }
  return EXIT_DRIFT;
}

/** Writes a copy of the repo payloads plus the stamp they imply — the "correct install" fixture. */
function materialize(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  const payloads = payloadsOf(path.join(ROOT, PLUGIN));
  for (const { rel, bytes } of payloads) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), bytes);
  }
  const version = JSON.parse(fs.readFileSync(path.join(ROOT, PLUGIN, 'orca-plugin.json'), 'utf8')).version;
  fs.writeFileSync(
    path.join(dir, STAMP_NAME),
    `# fixture written by verify-installed-bridge.mjs --self-test\nversion=${version}\nsha256=${treeHash(payloads)}\n`,
  );
  return { dir, version };
}

/** Runs this script in a child process, so the self-test checks real exit codes, not a return value. */
function runSelf(...args) {
  const child = spawnSync(process.execPath, [SELF, ...args], { encoding: 'utf8' });
  return { code: child.status, out: `${child.stdout ?? ''}${child.stderr ?? ''}` };
}

/**
 * Proves this script is not a rubber stamp: a fixture that must pass, then three that must not.
 * Without it, a verifier with a broken path would print "matches" forever and we would trust it.
 */
function selfTest() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kurocat-bridge-verify-'));
  const failures = [];
  const check = (label, actual, expected, out) => {
    const ok = actual === expected;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: exit ${actual}${ok ? '' : ` (expected ${expected})`}`);
    if (!ok) failures.push({ label, out });
    return ok;
  };

  try {
    const clean = materialize(path.join(tmp, 'clean'));
    let run = runSelf('--dir', clean.dir);
    check('一致副本', run.code, EXIT_MATCH, run.out);

    // 1. One character changed in one source file — the smallest realistic hand edit.
    const drifted = materialize(path.join(tmp, 'drifted'));
    const victim = path.join(drifted.dir, 'src', 'kurocat.ts');
    const text = fs.readFileSync(victim, 'utf8');
    const at = text.indexOf('BRIDGE_VERSION');
    if (at < 0) throw new Error('fixture 里找不到 BRIDGE_VERSION，自检的改坏点失效');
    fs.writeFileSync(victim, `${text.slice(0, at)}${text[at] === 'X' ? 'Y' : 'X'}${text.slice(at + 1)}`);
    run = runSelf('--dir', drifted.dir);
    check('一个字符被改', run.code, EXIT_DRIFT, run.out);
    if (!run.out.includes('kurocat.ts')) {
      console.log('FAIL 漂移报告没有点名 src/kurocat.ts');
      failures.push({ label: '漂移报告没有点名文件', out: run.out });
    } else {
      console.log('ok   漂移报告点名了 src/kurocat.ts 与具体行');
    }

    // 2. Files intact but the stamp claims another version — "the copy is fine, the label is not".
    const stamped = materialize(path.join(tmp, 'stamp'));
    fs.writeFileSync(
      path.join(stamped.dir, STAMP_NAME),
      fs.readFileSync(path.join(stamped.dir, STAMP_NAME), 'utf8').replace(/^version=.*$/m, 'version=0.0.0'),
    );
    run = runSelf('--dir', stamped.dir);
    check('戳的版本不对', run.code, EXIT_DRIFT, run.out);

    // 3. No copy at all: a warning by default (CI, a fresh machine), a failure under --strict.
    const absent = path.join(tmp, 'absent');
    run = runSelf('--dir', absent);
    check('没有副本（默认）', run.code, EXIT_MATCH, run.out);
    if (!/warning/.test(run.out)) {
      console.log('FAIL 没有副本时默认分支没有 warning');
      failures.push({ label: '缺少 warning', out: run.out });
    } else {
      console.log('ok   没有副本时默认只 warning');
    }
    run = runSelf('--dir', absent, '--strict');
    check('没有副本（--strict）', run.code, EXIT_ABSENT_STRICT, run.out);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  if (failures.length > 0) {
    console.error(`\nself-test 失败（${failures.length} 项）：这个比对脚本抓不住漂移，别信它的绿`);
    for (const failure of failures) console.error(`--- ${failure.label} ---\n${failure.out}`);
    return 1;
  }
  console.log('\nself-test 通过：这个比对脚本抓得住漂移（0 → 一致，2 → 改一个字符就红，3 → --strict 且没装）');
  return 0;
}

const argv = process.argv.slice(2);
const STRICT = argv.includes('--strict');
let dirArg = process.env.KUROCAT_BRIDGE_INSTALL_DIR;
for (let i = 0; i < argv.length; i += 1) {
  if (argv[i] === '--dir') dirArg = argv[i + 1];
  else if (argv[i].startsWith('--dir=')) dirArg = argv[i].slice('--dir='.length);
}
const installedDir = path.resolve(dirArg ?? DEFAULT_INSTALL_DIR);

if (argv.includes('--help') || argv.includes('-h')) {
  console.log('node scripts/verify-installed-bridge.mjs [--dir <path>] [--strict] [--self-test]');
  console.log(`default dir: ${DEFAULT_INSTALL_DIR}`);
  process.exit(EXIT_MATCH);
}
if (argv.includes('--self-test')) process.exit(selfTest());
process.exit(report(compare(installedDir), installedDir));
