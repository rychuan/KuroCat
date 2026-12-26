/**
 * Locks "the installed copy is the source" for the Orca bridge plugin — without needing an install.
 *
 *   node scripts/test-orca-bridge-install.mjs
 *
 * The plugin is a folder KuroCat materializes in its own app data directory from strings compiled
 * into the binary (`include_str!` in `src-tauri/src/local/orca_bridge_install.rs::ensure_orca_bridge_plugin`), and Orca
 * dev-loads that folder. Two things could go wrong silently, and both are invisible to every other
 * test here:
 *
 *   1. A new runtime file (a second module imported by the worker) exists in the repo but nobody
 *      added it to `PAYLOADS`. The app then ships a plugin that cannot load, and nothing says so
 *      until a person notices the cat stopped reacting.
 *   2. `include_str!` names a file that was renamed or deleted — `cargo build` does fail on that,
 *      but only after the fact, and nothing checks the *other* direction.
 *
 * It also pins the install stamp: the version it carries must come from the embedded manifest (not
 * a literal someone forgets to bump), and `scripts/verify-installed-bridge.mjs` — the other half of
 * this lock, written in a language that cannot share constants with Rust — must agree with Rust on
 * the stamp's file name and its two fields.
 *
 * Everything here is text-level: no build, no network, no installed app. `scripts/
 * test-orca-bridge-contract.mjs` owns the wire contract (field names, `BRIDGE_VERSION` parity,
 * lifetimes); this file owns only "which files, written where, stamped how".
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// The payload set and the tree hash are defined once, for every script that needs them. The lock
// below is checked with the same function the verifier hashes an installed folder with.
import { LOCK_NAME, currentIdentity, lockPath, parseFields } from './orca-bridge-payload.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN = 'orca-plugin/kurocat-bridge';
const MANIFEST = `${PLUGIN}/orca-plugin.json`;
const RUST = 'src-tauri/src/local/orca_bridge_install.rs';
const RUST_DIR = 'src-tauri/src/local';
const LIB = 'src-tauri/src/lib.rs';
const VERIFIER = 'scripts/verify-installed-bridge.mjs';

const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const lost = (what) => `安装副本锁定：${what}`;
/** Absolute path of a repo-relative path, for the `include_str!` resolution check. */
const abs = (rel) => path.resolve(ROOT, rel);

/** The body of `pub fn name(...) { ... }`, brace-counted so nested blocks and closures hold. */
function rustFnBody(source, name) {
  const start = source.indexOf(`pub fn ${name}(`);
  assert.ok(start >= 0, lost(`${RUST} 里找不到 pub fn ${name}`));
  const open = source.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  return assert.fail(lost(`${RUST} 里 ${name} 的花括号不平衡`));
}

/**
 * The plugin's runtime file set, as the install folder must contain it: the manifest plus every
 * `.ts` under `src` that is not a test. Manifest first, then `src/` by file name — the order the
 * stamp's hash covers, so this list is also the expected `PAYLOADS` order.
 */
function runtimeFiles() {
  const srcDir = path.join(ROOT, PLUGIN, 'src');
  const sources = readdirSync(srcDir)
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
    .sort()
    .map((name) => `src/${name}`);
  return ['orca-plugin.json', ...sources];
}

/** `("name", include_str!("…"))` pairs, in the order they appear in the function. */
function payloads(body) {
  const pairs = [...body.matchAll(/\(\s*"([^"]+)"\s*,\s*include_str!\(\s*"([^"]+)"\s*\)\s*,?\s*\)/g)];
  return pairs.map(([, name, include]) => ({ name, include }));
}

const rust = read(RUST);
const body = rustFnBody(rust, 'ensure_orca_bridge_plugin');
const declared = payloads(body);
const stampName = body.match(/const STAMP_NAME: &str = "([^"]+)"/)?.[1];

test('every runtime file is embedded, and every embed is a runtime file', () => {
  const onDisk = runtimeFiles();
  const embedded = declared.map((p) => p.name);

  // Both directions, with different messages: "forgot to ship a file" and "ship a file that is not
  // there" are different mistakes, and the fix is different too.
  const missing = onDisk.filter((name) => !embedded.includes(name));
  assert.deepEqual(
    missing,
    [],
    lost(
      `${missing.join(', ')} 是运行期文件但 ensure_orca_bridge_plugin 没有 include_str! 它 — ` +
        '红了说明：有人加了插件源码却忘了发货，装出来的插件会在 Orca 里加载失败（或被 import 成空模块），而仓库里所有测试都是绿的',
    ),
  );
  const extra = embedded.filter((name) => !onDisk.includes(name));
  assert.deepEqual(
    extra,
    [],
    lost(
      `ensure_orca_bridge_plugin 声明了不存在的 ${extra.join(', ')} — ` +
        '红了说明：PAYLOADS 里留着一个已删除/改名文件的条目，安装目录会写出一个来源不明的文件',
    ),
  );

  // Order is not cosmetic: it is the order the stamp hash covers (`README.md`, "Verified install"),
  // so it must be the documented one on both sides of the lock.
  assert.deepEqual(
    embedded,
    onDisk,
    lost(
      `PAYLOADS 的顺序是 ${embedded.join(' → ')}，按清单应为 ${onDisk.join(' → ')} — ` +
        '红了说明：文件集合没错但顺序变了，戳里的 sha256 会与比对脚本算出的不同，每次安装后 verify 都会假红',
    ),
  );
});

test('each embed points at the file it claims to publish', () => {
  for (const { name, include } of declared) {
    assert.ok(
      include.startsWith('../../../'),
      lost(`${name} 的 include_str! 路径是 ${include} — 红了说明：orca_bridge_install.rs 在 src-tauri/src/local/ 下，` +
        '路径不再从仓库根出发，解析结果指向别处'),
    );
    assert.equal(
      abs(path.join(RUST_DIR, include)),
      abs(`${PLUGIN}/${name}`),
      lost(
        `${name} 的 include_str!("${include}") 解析到 ${abs(path.join(RUST_DIR, include))}，` +
          `不是 ${abs(`${PLUGIN}/${name}`)} — 红了说明：写出去的文件名与嵌入的来源文件不是同一个，` +
          '安装目录里会出现「名字对、内容是别人的」文件',
      ),
    );
    assert.ok(
      existsSync(abs(`${PLUGIN}/${name}`)),
      lost(`${PLUGIN}/${name} 不存在 — 红了说明：嵌入会直接编译失败（cargo 报 file not found）`),
    );
  }
});

test('every payload is written through write_if_changed', () => {
  // The write loop is what makes "a payload that is embedded" mean "a payload that reaches disk".
  // `write_if_changed` (not `fs::write`) is required: Orca watches this folder, and rewriting equal
  // bytes is a spurious reload in its plugin log.
  const loop = body.match(/for \(([A-Za-z_]\w*), ([A-Za-z_]\w*)\) in PAYLOADS/);
  assert.ok(
    loop,
    lost(
      'ensure_orca_bridge_plugin 里没有 `for (name, body) in PAYLOADS` — ' +
        '红了说明：写盘不再是「遍历 PAYLOADS」，新增的文件可能被 include 进来却一个字节都没落盘',
    ),
  );
  const [, nameVar, bodyVar] = loop;
  const loopBody = body.slice(body.indexOf(loop[0]));
  const write = loopBody.match(
    new RegExp(`write_if_changed\\(\\s*&(\\w+)\\.join\\(${nameVar}\\)\\s*,\\s*${bodyVar}\\s*\\)`),
  );
  assert.ok(
    write,
    lost(
      `PAYLOADS 的循环里没有 write_if_changed(&dir.join(${nameVar}), ${bodyVar}) — ` +
        '红了说明：要么漏写了某个 payload，要么改回不受控的 fs::write（Orca 会当成一次编辑）',
    ),
  );
  assert.ok(
    !/std::fs::write\(\s*&?[a-z_]*plugin_dir/.test(body),
    lost(
      'ensure_orca_bridge_plugin 里出现了直接对插件目录 fs::write — ' +
        '红了说明：字节相同也会写盘，Orca 每启动一次就 reload 一次插件',
    ),
  );
});

test('the install stamp carries the manifest version and one hash of the whole tree', () => {
  assert.ok(
    stampName,
    lost('ensure_orca_bridge_plugin 里没有 `const STAMP_NAME` — 红了说明：戳文件不见了或改了名，比对脚本找不到它'),
  );
  assert.ok(
    /write_if_changed\(\s*&[A-Za-z_]\w*\.join\(STAMP_NAME\)\s*,/.test(body),
    lost(
      '戳没有走 write_if_changed — 红了说明：内容未变也会写，Orca 每次启动都看到目录变动',
    ),
  );

  // Same source as the manifest, never a literal: a stamp that says 0.2.2 next to a 0.2.3 manifest
  // is worse than no stamp, because it reads like evidence.
  assert.ok(
    /PAYLOADS\[0\]/.test(body) && body.includes('.get("version")'),
    lost(
      '戳的 version 不是从嵌入的 manifest 里读的（应有两处：PAYLOADS[0] 与 .get("version")）— ' +
        '红了说明：版本要么变成硬编码，要么从别的文件读，戳与 manifest 可以互相说谎',
    ),
  );
  assert.ok(
    !/"\d+\.\d+\.\d+"/.test(body),
    lost(
      'ensure_orca_bridge_plugin 里出现了字面量 semver — ' +
        '红了说明：插件升版时必须记得改这里的常量，忘了就是「戳说旧版、文件是新版」',
    ),
  );

  // The hash recipe: PAYLOADS order, NUL-joined, through the crate's NIST-checked sha256.
  // `scripts/verify-installed-bridge.mjs` recomputes it without sharing any code with Rust.
  assert.ok(
    body.includes('hashed.push(0)'),
    lost(
      '戳的哈希没有用 NUL 分隔各文件 — 红了说明：两组边界不同的文件可以算出同一个摘要，' +
        '「一个文件被拆成两个」这种漂移就抓不出来',
    ),
  );
  assert.ok(
    /for \(index, \(_, body\)\) in PAYLOADS\.iter\(\)\.enumerate\(\)/.test(body) &&
      body.includes('crate::updater::sha256_hex(&hashed)'),
    lost(
      '戳的哈希没有遍历整个 PAYLOADS（或没走 crate::updater::sha256_hex）— ' +
        '红了说明：新增的文件不进摘要，改了它 verify 仍然是绿的',
    ),
  );
  assert.ok(
    body.includes('version={version}') && body.includes('sha256={}'),
    lost(
      '戳的内容里没有 `version={version}` / `sha256={}` — ' +
        '红了说明：格式变了，比对脚本按 `version=` / `sha256=` 逐行解析，会读不到值',
    ),
  );
});

test('the verifier agrees with Rust on the stamp file name and its fields', () => {
  // Two languages, one format. A shared constant is impossible here, so the lock test is the
  // contract: without it, renaming the stamp in Rust leaves a verifier that silently reports
  // "missing stamp" forever (or worse, "matches" against a stale one).
  assert.ok(existsSync(path.join(ROOT, VERIFIER)), lost(`${VERIFIER} 不见了 — 安装副本就没有第二个读者`));
  const verifier = read(VERIFIER);
  assert.ok(
    verifier.includes(`'${stampName}'`),
    lost(
      `${VERIFIER} 里没有 '${stampName}' — 红了说明：两边对戳文件名的拼写不一致，verify 永远找不到戳`,
    ),
  );
  for (const key of ['version=', 'sha256=']) {
    assert.ok(
      verifier.includes(key),
      lost(`${VERIFIER} 不解析 \`${key}\` — 红了说明：戳里的这个字段没人读，写了等于没写`),
    );
  }
  assert.ok(
    verifier.includes("createHash('sha256')"),
    lost(
      `${VERIFIER} 没有用 node:crypto 的 sha256 — ` +
        '红了说明：Rust 侧是 FIPS SHA-256，比对端换算法就是恒红或恒绿',
    ),
  );
});

test('the app refreshes the installed copy on every start, not only when a button is clicked', () => {
  // The setup hook is the only place a pet restart can repair a stale copy. Until item 45 the only
  // caller was `get_orca_bridge_setup()` — the Tauri command behind 'copy setup' — so an app
  // upgrade that shipped a new bridge left the old folder in app data until someone happened to open
  // that panel, and the install stamp could only ever report the drift, never fix it.
  const lib = read(LIB);
  const callers = [...lib.matchAll(/local::orca_bridge_install::ensure_orca_bridge_plugin\(\)/g)];
  assert.ok(
    callers.length >= 2,
    lost(
      `${LIB} 里 local::orca_bridge_install::ensure_orca_bridge_plugin() 只有 ${callers.length} 处 — ` +
        '红了说明：启动路径又不刷新安装副本了（只剩「复制设置」那个按钮），升级 app 后 Orca 加载的还是旧插件',
    ),
  );

  // Which one must never disappear: the start-of-app path, and it lives inside the fork's own
  // marker block so it costs no extra marker (the `LOCAL-FORK:` budget in
  // scripts/test-local-customizations.mjs stays 22).
  const marker = lib.indexOf('// LOCAL-FORK: asks CoreAudio');
  assert.ok(marker >= 0, lost(`${LIB} 里找不到媒体活动那个 LOCAL-FORK 标记块`));
  const nextRoutine = lib.indexOf('start_hit_test_loop', marker);
  assert.ok(nextRoutine > marker, lost(`${LIB} 里标记块后面没有 start_hit_test_loop，锚点失效`));
  const block = lib.slice(marker, nextRoutine);
  assert.match(
    block,
    /local::orca_bridge_install::ensure_orca_bridge_plugin\(\)/,
    lost(`启动路径（LOCAL-FORK 媒体块）里没有 ensure_orca_bridge_plugin() — 红了说明：真机重启不再自动刷新安装副本`),
  );
  // Best effort, always: the folder can be read-only, and a pet that cannot write its own app data
  // still has to start. The result is checked, never unwrapped, and the failure is one log line.
  assert.match(
    block,
    /if local::orca_bridge_install::ensure_orca_bridge_plugin\(\)\.is_none\(\)/,
    lost(`启动路径里的 ensure_orca_bridge_plugin() 不是在 if …is_none() 里判空 — 红了说明：写盘失败可能让 setup 提前返回，或者 panic`),
  );
  assert.match(
    block,
    /eprintln!\("\[kurocat\][^"\n]*"\)/,
    lost(`启动路径里写盘失败没有只记一行日志 — 红了说明：失败要么静默，要么比日志更响`),
  );
});

test('the version lock binds the plugin version to the plugin bytes (item 46)', () => {
  // What went wrong: the bridge's content changed twice under the same "0.2.3", so the version —
  // the one thing `orca plugin logs` and the install stamp use to say *which copy is running* —
  // stopped distinguishing anything. The stamp can only report that after an install; this file is
  // the repo-side lock, so the mistake is red in CI with no app installed.
  const lockFile = lockPath();
  assert.ok(
    existsSync(lockFile),
    lost(
      `${PLUGIN}/${LOCK_NAME} 不存在 — 用 \`node scripts/orca-bridge-stamp.mjs --write-lock\` 生成；` +
        '没有它，插件内容改了而版本号没改这件事在仓库里没有任何人看得见',
    ),
  );
  const lock = parseFields(readFileSync(lockFile, 'utf8'));
  assert.ok(
    !lock.error,
    lost(`${PLUGIN}/${LOCK_NAME}: ${lock.error} — 锁必须同时写明 version 与 sha256，缺一个就锁不住任何东西`),
  );

  const identity = currentIdentity();
  assert.equal(
    lock.version,
    identity.version,
    lost(
      `${PLUGIN}/${LOCK_NAME} 说 version=${lock.version}，清单是 ${identity.version} — ` +
        '红了说明：升了版没更新锁（或者改了清单没改成同一版），装出来的是哪一版又变成猜的',
    ),
  );
  assert.equal(
    lock.sha256,
    identity.sha256,
    lost(
      `${PLUGIN}/${LOCK_NAME} 的 sha256=${lock.sha256}，当前 payload 是 ${identity.sha256} — ` +
        '红了说明：插件内容变了但版本号没动（改内容必须升版），或者升了版还没 --write-lock。' +
        '锁的哈希与安装戳是同一套（清单在前、随后 src/*.ts 按文件名、文件间一个 NUL 字节），' +
        '所以这里与 verify-installed-bridge.mjs 不可能各说一套',
    ),
  );

  // The lock is repo bookkeeping, never a runtime file: shipping it would put an install-time
  // artefact in the folder Orca loads, and the stamp's file set would stop matching the docs.
  assert.ok(
    !runtimeFiles().includes(LOCK_NAME),
    lost(`${LOCK_NAME} 出现在运行期文件集合里 — 红了说明：它被当成插件源码发货了，Orca 会把它当模块`),
  );
  assert.ok(
    !body.includes(LOCK_NAME),
    lost(
      `ensure_orca_bridge_plugin 里出现了 ${LOCK_NAME} — 红了说明：锁被嵌进二进制/写进安装目录，` +
        '它的 sha256 下次改内容就变，会把「安装戳与仓库一致」变成恒假',
    ),
  );

  // One recipe, three readers. A second inline copy of the NUL-joined tree hash would drift silently:
  // it would report "everything is red" (or worse, agree on two different trees) and nobody would
  // know which of the copies is the truth.
  const recipe = read('scripts/orca-bridge-payload.mjs');
  assert.ok(
    recipe.includes('Buffer.from([0])'),
    lost('scripts/orca-bridge-payload.mjs 里没有 NUL 分隔 — 红了说明：唯一的哈希配方被改了，安装戳与锁会一起假红'),
  );
  for (const script of [VERIFIER, 'scripts/orca-bridge-stamp.mjs']) {
    const text = read(script);
    assert.ok(
      text.includes("from './orca-bridge-payload.mjs'"),
      lost(`${script} 没有 import ./orca-bridge-payload.mjs — 红了说明：它自己又写了一份文件集/哈希配方`),
    );
    assert.ok(
      !text.includes('Buffer.from([0])'),
      lost(`${script} 里出现了自己的 NUL 拼接 — 红了说明：哈希配方有了第二份实现，两份漂移时没人能判断谁对`),
    );
  }
  assert.ok(
    existsSync(path.join(ROOT, 'scripts/orca-bridge-stamp.mjs')),
    lost('scripts/orca-bridge-stamp.mjs 不见了 — 红了说明：锁只能手写，而手写正是它要防的事'),
  );
});

test('no plugin file still calls an older version the current one', () => {
  const current = JSON.parse(read(MANIFEST)).version;
  assert.match(
    current,
    /^\d+\.\d+\.\d+$/,
    lost(`orca-plugin.json 的 version 是 ${current} — 红了说明：不是合法三段 semver，Orca 与戳都按它读`),
  );
  const [major, minor, patch] = current.split('.').map(Number);

  // Scan the plugin tree and the scripts that talk about it. A stale literal is not a build error;
  // it surfaces as "the copy says 0.2.2 but the repo is 0.2.3", which is exactly the confusion the
  // stamp exists to end.
  const files = [];
  const walk = (rel) => {
    const abs = path.join(ROOT, rel);
    for (const entry of readdirSync(abs, { withFileTypes: true })) {
      const child = `${rel}/${entry.name}`;
      if (entry.isDirectory()) {
        if (['.orca', 'node_modules'].includes(entry.name)) continue;
        walk(child);
      } else if (/\.(ts|md|json)$/.test(entry.name)) files.push(child);
    }
  };
  // Only the plugin tree: the scripts that police it have to talk about versions, and this file
  // mentioning an old one in a failure message is not the same thing as a stale current version.
  walk(PLUGIN);

  for (const file of files) {
    const text = readFileSync(path.join(ROOT, file), 'utf8');
    for (const match of text.matchAll(/\b(\d+)\.(\d+)\.(\d+)\b/g)) {
      const [literal, a, b, c] = match;
      const older =
        Number(a) < major ||
        (Number(a) === major && Number(b) < minor) ||
        (Number(a) === major && Number(b) === minor && Number(c) < patch);
      // `4.6.8`-style values from elsewhere (a host version, a dependency) are not ours to police;
      // only the plugin's own major.minor line is.
      if (Number(a) !== major || Number(b) !== minor) continue;
      assert.ok(
        !older,
        lost(
          `${file} 里把 ${literal} 当作当前版本（清单是 ${current}）— ` +
            '红了说明：升版只改了一处，文档/测试/常量里留下旧号，读日志的人无法判断装的是哪一版',
        ),
      );
    }
  }
});
