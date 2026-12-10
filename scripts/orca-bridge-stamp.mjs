#!/usr/bin/env node
/**
 * States — and, with `--write-lock`, records — the identity of the Orca bridge plugin: its version
 * together with the hash of the exact bytes that carry it.
 *
 *   node scripts/orca-bridge-stamp.mjs              # 0 = lock agrees with the checkout, 2 = it does not
 *   node scripts/orca-bridge-stamp.mjs --write-lock # rewrite orca-plugin/kurocat-bridge/VERSION.lock
 *
 * Why a second lock at all, when the install stamp already carries both fields: the stamp only
 * exists on a machine that installed the pet, and it is rewritten by the app from whatever the
 * binary embedded. Nothing in the repo compares "this content" with "this version", so item 46 was
 * shipped as content changes under an unchanged 0.2.3 — the version stopped meaning anything, and
 * a person reading `orca plugin logs` could not tell which copy they were looking at. `VERSION.lock`
 * is that comparison, and it can be checked in CI with no app installed.
 *
 * The hash is the install stamp's hash, from the same module (`scripts/orca-bridge-payload.mjs`), so
 * the two can never be two recipes. Hash covers `orca-plugin.json`, which contains the version, so a
 * bump moves the hash on its own.
 *
 * `--write-lock` refuses the one thing the file cannot detect afterwards: the content moved but the
 * version did not. In that case it prints what changed and exits 1 without touching the lock — the
 * mistake is caught at the moment it is about to be made, instead of being laundered into a lock
 * that then looks authoritative.
 *
 * Exit codes: 0 in agreement (or written); 1 refused to write; 2 the lock disagrees, or there is none.
 */

import fs from 'node:fs';
import {
  LOCK_NAME,
  PLUGIN,
  VERSION_PREFIX,
  compareVersions,
  currentIdentity,
  lockPath,
  parseFields,
  renderLock,
  runtimeNames,
} from './orca-bridge-payload.mjs';

const EXIT_OK = 0;
const EXIT_REFUSED = 1;
const EXIT_DRIFT = 2;

const argv = process.argv.slice(2);
const write = argv.includes('--write-lock');

const now = currentIdentity();
const lockFile = lockPath();
const relative = `${PLUGIN}/${LOCK_NAME}`;

if (argv.includes('--help') || argv.includes('-h')) {
  console.log('node scripts/orca-bridge-stamp.mjs [--write-lock]');
  console.log('');
  console.log('改插件内容的流程：改内容 → 跑这个脚本看新的 version/sha256 → 升 orca-plugin.json 与');
  console.log(`BRIDGE_VERSION → --write-lock → node scripts/test-orca-bridge-install.mjs`);
  process.exit(EXIT_OK);
}

const existing = fs.existsSync(lockFile) ? parseFields(fs.readFileSync(lockFile, 'utf8')) : undefined;

console.log(`当前 payload: version=${now.version} sha256=${now.sha256}`);
console.log(`哈希覆盖: ${runtimeNames().join(' → ')}（清单在前，随后按文件名，文件间一个 NUL 字节）`);

if (existing && existing.error) {
  console.error(`${relative}: ${existing.error} — 锁文件读不出这两个字段，按漂移处理`);
  if (!write) process.exit(EXIT_DRIFT);
}

const inAgreement =
  existing && !existing.error && existing.version === now.version && existing.sha256 === now.sha256;

if (!write) {
  if (inAgreement) {
    console.log(`${relative} 与当前 payload 一致（version ${now.version}）`);
    process.exit(EXIT_OK);
  }
  if (!existing) {
    console.error(`${relative} 不存在 — 用 --write-lock 生成（它记录 version 与 payload 的绑定）`);
    process.exit(EXIT_DRIFT);
  }
  if (existing.sha256 !== now.sha256) {
    const versionMoved = existing.version !== now.version;
    console.error(
      `${relative}: sha256=${existing.sha256}，当前 payload 是 ${now.sha256}\n` +
        (versionMoved
          ? `  version 也从 ${existing.version} 升到了 ${now.version}，但锁还没更新：--write-lock`
          : `  version 仍是 ${existing.version}（内容变了、版本没变）— 这正是要红的那种漂移：\n` +
            `  先升 orca-plugin.json + BRIDGE_VERSION，再 --write-lock`),
    );
  } else {
    console.error(
      `${relative}: version=${existing.version}，当前 payload 是 ${now.version}（清单升了版，锁没跟上）`,
    );
  }
  process.exit(EXIT_DRIFT);
}

// --write-lock, from here on: every reason to refuse, then the write.
if (existing && !existing.error) {
  const contentMoved = existing.sha256 !== now.sha256;
  const versionMoved = existing.version !== now.version;
  if (contentMoved && !versionMoved) {
    console.error(
      `拒绝写入 ${relative}：payload 内容变了，但 version 还是 ${now.version}。\n` +
        '  内容变、版本不变，锁就成了「旧版本号 + 新内容」的自证材料，这也是这个锁要防的事。\n' +
        `  先把 ${PLUGIN}/orca-plugin.json 与 src/kurocat.ts 的 BRIDGE_VERSION 一起升版，再 --write-lock。`,
    );
    process.exit(EXIT_REFUSED);
  }
  if (versionMoved && compareVersions(now.version, existing.version) <= 0) {
    console.error(
      `拒绝写入 ${relative}：version 从 ${existing.version} 变成了 ${now.version}，没有往后走。\n` +
        '  升版要升，回退/重号会让「装的是哪一版」再次不可判断。',
    );
    process.exit(EXIT_REFUSED);
  }
}

if (inAgreement) {
  console.log(`${relative} 已经是当前 payload 的锁，不重写`);
  process.exit(EXIT_OK);
}

fs.writeFileSync(lockFile, renderLock(now), 'utf8');
console.log(`写入 ${relative}（version ${now.version}）`);
console.log('下一个门禁: node scripts/test-orca-bridge-install.mjs');
process.exit(EXIT_OK);
