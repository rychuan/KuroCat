/**
 * Locks every local customization in this fork so an upstream merge cannot quietly
 * take it away.
 *
 *   node scripts/test-local-customizations.mjs
 *
 * Every assertion reads a file as text — no build, no probe tooling, no network. The one exception
 * is the build-artifact test: it reads an existing `dist/` when there is one and skips (loudly)
 * when there is not, because the round-30 bug lived in the emitted load order, which no source
 * file can show.
 * When something fails the message starts with `上游覆盖了本地定制：` and names the
 * item, which is the whole point: after `git merge main` this file says exactly
 * what the merge broke. See LOCAL_FORK.md for the resolution table this mirrors.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { execSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const exists = (rel) => existsSync(path.join(ROOT, rel));

/** The one failure phrasing this file uses, so a red run is self-explanatory. */
const lost = (what) => `上游覆盖了本地定制：${what}`;

/** Drop `/* ... *\/` comments so prose in a header note never trips an assertion. */
const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

/** Bodies of every `selector { ... }` rule, flattened (no nested blocks in these files). */
function ruleBodies(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, 'g');
  return [...css.matchAll(re)].map((m) => m[1]);
}

/**
 * Same, but only rules at the top level of the stylesheet — a minified bundle nests rules inside
 * `@media (…) { … }`, and `ruleBodies` cannot tell those from base rules. Walks brace depth and
 * answers `{ body, at }` for each match whose depth is 0.
 */
function topLevelRuleBodies(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, 'g');
  const out = [];
  let depth = 0;
  let cursor = 0;
  let m;
  while ((m = re.exec(css))) {
    // Depth at the match's start: count braces since the previous match's end, stopping before
    // this rule's own `{`. A rule nested in `@media (…) { … }` sits at depth ≥ 1; a base rule at 0.
    for (let i = cursor; i < m.index; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') depth -= 1;
    }
    if (depth === 0) out.push({ body: m[1], at: m.index });
    // Consume this rule's own braces too: it is flat (`[^}]*`), so they cancel out.
    for (let i = m.index; i < re.lastIndex; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') depth -= 1;
    }
    cursor = re.lastIndex;
  }
  return out;
}

test('bubble sizing lives in src/local/overrides.css, not pet.css', () => {
  assert.ok(exists('src/local/overrides.css'), lost('src/local/overrides.css 不见了'));

  const overrides = stripComments(read('src/local/overrides.css'));
  const bubbleRules = ruleBodies(overrides, '.agent-bubble');
  assert.ok(bubbleRules.length > 0, lost('src/local/overrides.css 里没有 .agent-bubble 规则'));

  // The base rule is the first one; it carries the owner's sizing.
  assert.match(
    bubbleRules[0],
    /font-size:\s*8\.5px/,
    lost('src/local/overrides.css 的 .agent-bubble 字号不是 8.5px'),
  );
  assert.match(
    bubbleRules[0],
    /white-space:\s*nowrap/,
    lost('src/local/overrides.css 的 .agent-bubble 不再是单行（white-space: nowrap）'),
  );

  // All three breakpoints must stay overridden: upstream wraps at 340px and shrinks
  // at 220px, and a lone base rule would lose to those media queries.
  for (const width of ['340px', '220px']) {
    assert.match(
      overrides,
      new RegExp(`@media\\s*\\(max-width:\\s*${width.replace('px', '')}px\\)`),
      lost(`src/local/overrides.css 缺少 @media (max-width: ${width}) 覆盖`),
    );
  }
  assert.match(
    overrides,
    /\.agent-bubble-text\s*\{[^}]*white-space:\s*nowrap/,
    lost('src/local/overrides.css 的 .agent-bubble-text 不再是单行'),
  );

  // No wrapping path may survive anywhere in our file.
  assert.ok(!/line-clamp/.test(overrides), lost('src/local/overrides.css 里又出现了 line-clamp'));
  assert.ok(!/-webkit-box/.test(overrides), lost('src/local/overrides.css 里又出现了 -webkit-box 换行盒子'));

  // Load order is what makes equal specificity go our way.
  const main = read('src/main.ts');
  const petIdx = main.indexOf(`import './pet.css';`);
  const overrideIdx = main.indexOf(`import './local/overrides.css';`);
  assert.ok(petIdx >= 0, lost('src/main.ts 不再引入 pet.css'));
  assert.ok(
    overrideIdx > petIdx,
    lost('src/main.ts 里 src/local/overrides.css 必须在 pet.css 之后导入'),
  );
});

test('pet.css keeps upstream styling and none of our bubble customization', () => {
  const pet = stripComments(read('src/pet.css'));

  // upstream Issue #150 values: 11.5px, 4px 10px padding, gap 4px, 3-line clamp
  const baseBubble = ruleBodies(pet, '.agent-bubble')[0] ?? '';
  assert.match(baseBubble, /font-size:\s*11\.5px/, lost('pet.css 的 .agent-bubble 不再是上游的 11.5px'));
  assert.match(baseBubble, /padding:\s*4px 10px/, lost('pet.css 的 .agent-bubble 不再是上游的 padding'));

  const baseStack = ruleBodies(pet, '.agent-bubble-stack')[0] ?? '';
  assert.match(baseStack, /gap:\s*4px/, lost('pet.css 的 .agent-bubble-stack 不再是上游的 gap 4px'));

  assert.match(pet, /line-clamp/, lost('pet.css 丢了上游的 3 行 clamp'));
  assert.match(pet, /font-size:\s*11\.5px/, lost('pet.css 丢了上游的 11.5px'));

  // Our numbers may not sneak back in: a merge that keeps both copies is worse than
  // either one, because the winner then depends on rule order.
  for (const body of ruleBodies(pet, '.agent-bubble')) {
    assert.ok(!/font-size:\s*8\.5px/.test(body), lost('pet.css 的 .agent-bubble 又出现了我们的 8.5px'));
    assert.ok(!/padding:\s*2px 6px/.test(body), lost('pet.css 的 .agent-bubble 又出现了我们的 padding'));
    assert.ok(!/line-height:\s*1\.18;/.test(body), lost('pet.css 的 .agent-bubble 又出现了我们的 line-height'));
  }
});

test('the Orca adapter lives in orca.rs and mcp.rs keeps only the hookup', () => {
  assert.ok(exists('src-tauri/src/orca.rs'), lost('src-tauri/src/orca.rs 不见了'));

  const orca = read('src-tauri/src/orca.rs');
  assert.match(orca, /pub\(crate\)\s+fn\s+parse_orca_agent_event/, lost('orca.rs 里没有 parse_orca_agent_event'));
  assert.match(orca, /fn\s+is_orca_agent_payload/, lost('orca.rs 里没有 is_orca_agent_payload'));

  const lib = read('src-tauri/src/lib.rs');
  assert.match(lib, /^mod orca;$/m, lost('lib.rs 里不再声明 mod orca'));

  const mcp = read('src-tauri/src/mcp.rs');
  // Production code only: the test module may legitimately mention Orca.
  const testModuleAt = mcp.indexOf('#[cfg(test)]');
  const prod = testModuleAt >= 0 ? mcp.slice(0, testModuleAt) : mcp;

  assert.ok(
    !/\bfn\s+parse_orca_agent_event\s*\(/.test(mcp),
    lost('mcp.rs 里又长出了 parse_orca_agent_event 的第二份实现'),
  );
  assert.match(prod, /parse_orca_agent_event/, lost('mcp.rs 不再调用 parse_orca_agent_event'));
  assert.match(prod, /is_orca_agent_payload/, lost('mcp.rs 不再判断 Orca payload'));

  // Hookup only. The yield rule, the plugin copy and their tests live in
  // src-tauri/src/local/orca_bridge_install.rs; anything near the old ~240 lines means the adapter
  // was written back into mcp.rs, which upstream rewrites every release.
  const orcaLines = prod
    .split('\n')
    .filter((line) => /orca/i.test(line) && !line.trim().startsWith('//'));
  assert.ok(
    orcaLines.length <= 10,
    lost(`mcp.rs 的 Orca 代码又变多了（${orcaLines.length} 行，上限 10）：` +
      orcaLines.filter((line) => /=|match|json!|\.map\(/.test(line)).slice(0, 6).join(' | ')),
  );
  for (const symbol of [
    'fn ensure_orca_bridge_plugin',
    'fn in_orca_agent_environment',
    'fn emit_mcp_agent_event',
    'ORCA_PANE_KEY',
    'include_str!("../../orca-plugin',
  ]) {
    assert.ok(!mcp.includes(symbol), lost(`mcp.rs 里回流了 ${symbol} —— 它属于 local/orca_bridge_install.rs`));
  }
  const install = read('src-tauri/src/local/orca_bridge_install.rs');
  assert.match(install, /pub fn ensure_orca_bridge_plugin\(/, lost('local/orca_bridge_install.rs 里没有 ensure_orca_bridge_plugin'));
  assert.match(install, /fn in_orca_agent_environment\(/, lost('local/orca_bridge_install.rs 里没有 in_orca_agent_environment'));
});

test("mcp.rs keeps only hookups: the fork's own production lines stay under a cap", () => {
  // The cap above counts Orca lines only. The decision tools added ~100 more lines of fork logic
  // to this file without tripping it (found in the audit of local/5.3.1-2), and upstream rewrites
  // this file every release. This counts every production line the fork adds, whatever it is about.
  const git = (args) => execSync(`git ${args}`, { cwd: ROOT, encoding: 'utf8' });
  const base = ['upstream/main', 'main', 'origin/main']
    .map((ref) => {
      try {
        return git(`merge-base HEAD ${ref}`).trim();
      } catch {
        return '';
      }
    })
    .find(Boolean);
  assert.ok(base, lost('既没有 upstream/main 也没有 main/origin/main，无法确定 mcp.rs 的上游基线'));
  const testModuleAt = read('src-tauri/src/mcp.rs').indexOf('#[cfg(test)]');
  const testLine = read('src-tauri/src/mcp.rs').slice(0, testModuleAt).split('\n').length;
  // Against the working tree, so a change that is not committed yet is checked too.
  const added = git(`diff -U0 ${base} -- src-tauri/src/mcp.rs`)
    .split('\n')
    .reduce((count, line) => {
      const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(line);
      if (hunk) count.at = Number(hunk[1]) <= testLine;
      else if (count.at && /^\+[^+]/.test(line)) count.lines += 1;
      return count;
    }, { at: false, lines: 0 });
  assert.ok(
    added.lines <= 80,
    lost(
      `mcp.rs 里本地的产品代码涨到 ${added.lines} 行（上限 80）：新逻辑该搬进 src-tauri/src/local/，` +
        '这里只留调用点。`execute_ask_blocking` 就是这样搬走的',
    ),
  );
});

test('no Orca string sneaks back into the locale files', () => {
  const dir = path.join(ROOT, 'locales');
  const files = readdirSync(dir).filter((name) => name.endsWith('.json'));
  assert.ok(files.length > 0, lost('locales/ 里没有语言包'));

  for (const name of files) {
    const raw = read(path.join('locales', name));
    // A key (not a value) containing "orca": values may mention Orca freely.
    const bad = [...raw.matchAll(/"([^"\n]*orca[^"\n]*)"\s*:/gi)].map((m) => m[1]);
    assert.deepEqual(bad, [], lost(`locales/${name} 里又出现了 Orca key：${bad.join(', ')}`));
    JSON.parse(raw); // and the file must still be valid JSON
  }

  const strings = read('src/local/strings.ts');
  assert.match(strings, /export function orcaBridgeLabel/, lost('src/local/strings.ts 里没有 orcaBridgeLabel'));
});

test('the app version is a plain three-part semver, consistent across manifests', () => {
  const semver = /^\d+\.\d+\.\d+$/;
  const pkg = JSON.parse(read('package.json')).version;
  const tauri = JSON.parse(read('src-tauri/tauri.conf.json')).version;
  const cargo = read('src-tauri/Cargo.toml').match(/^version\s*=\s*"([^"]+)"/m)?.[1];

  assert.match(pkg, semver, lost(`package.json 版本不是三段 semver：${pkg}`));
  assert.match(String(tauri), semver, lost(`tauri.conf.json 版本不是三段 semver：${tauri}`));
  assert.match(String(cargo), semver, lost(`Cargo.toml 版本不是三段 semver：${cargo}`));
  assert.equal(pkg, tauri, lost(`package.json (${pkg}) 与 tauri.conf.json (${tauri}) 版本不一致`));
  assert.equal(pkg, cargo, lost(`package.json (${pkg}) 与 Cargo.toml (${cargo}) 版本不一致`));
});

test('the Orca bridge plugin manifest points at a real entry file', () => {
  const manifestRel = 'orca-plugin/kurocat-bridge/orca-plugin.json';
  assert.ok(exists(manifestRel), lost(`${manifestRel} 不见了`));

  const manifest = JSON.parse(read(manifestRel));
  assert.equal(manifest.id, 'kurocat-bridge', lost('orca-plugin.json 的 id 变了'));
  assert.ok(typeof manifest.main === 'string' && manifest.main.length > 0, lost('orca-plugin.json 没有 main'));

  const entry = path.posix.join('orca-plugin/kurocat-bridge', manifest.main);
  assert.ok(exists(entry), lost(`orca-plugin.json 的 main 指向不存在的文件：${entry}`));
});

test('the LOCAL-FORK markers stay inside their per-file budgets', () => {
  const count = (rel) => (read(rel).match(/LOCAL-FORK:/g) ?? []).length;

  // The point of the markers is that `grep -rn 'LOCAL-FORK:'` is the replay checklist after an
  // upstream merge. A file that keeps growing them has stopped being a hot file with a hookup and
  // started being ours again, which is exactly what this fork is built to avoid.
  const budgets = {
    // Narrowed on purpose: the wiring lives in src/local/companionWiring.ts, so this file keeps
    // one hook per region (imports, the event guard, the bubble lifetime, the render rules).
    'src/agentCompanion.ts': 4,
    // Narrowed on purpose: media listen + startup pull + debounce are one `attachMediaHeadphones`.
    'src/main.ts': 6,
    'src-tauri/src/lib.rs': 5,
    'src/menuMain.ts': 1,
    'src/obsMain.ts': 2,
    'src-tauri/src/mcp.rs': 1,
    'src-tauri/src/obs.rs': 1,
    // Anger tuning: one marker per engine block, all numbers in src/local/grumpy.ts.
    'src/catEngine.ts': 2,
    // 3: grumpy numbers, the anger-plate block, and the ponder pose (src/local/ponder.ts).
    // 4: grumpy numbers, the anger-plate block, the ponder pose (src/local/ponder.ts) and the high five (src/local/highFive.ts).
    'src/catEngine3d.ts': 4,
  };
  for (const [rel, budget] of Object.entries(budgets)) {
    const n = count(rel);
    assert.ok(
      n <= budget,
      lost(`${rel} 的 LOCAL-FORK: 标记涨到 ${n} 处（上限 ${budget}）——新逻辑该搬进我们自己的文件`),
    );
  }

  // A file that lost a call site entirely is just as broken as one that grew: this is the number
  // the owner can check against `grep -rn 'LOCAL-FORK:' src src-tauri/src | wc -l`.
  const total = [
    'src/agentCompanion.ts',
    'src/main.ts',
    'src-tauri/src/lib.rs',
    'src-tauri/src/mcp.rs',
    'src-tauri/src/obs.rs',
    'src/obsMain.ts',
    'src/menuMain.ts',
    'src/catEngine.ts',
    'src/catEngine3d.ts',
  ].reduce((sum, rel) => sum + count(rel), 0);
  assert.equal(total, 26, lost(`LOCAL-FORK: 标记总数从 26 变成了 ${total}`));

  // Markers belong in upstream's hot files; a marker inside our own directory means logic drifted
  // back out of the module that was supposed to own it.
  const drifted = [];
  const walk = (rel) => {
    for (const entry of readdirSync(path.join(ROOT, rel), { withFileTypes: true })) {
      const child = path.posix.join(rel, entry.name);
      if (entry.isDirectory()) {
        walk(child);
        continue;
      }
      if (count(child) > 0) drifted.push(child);
    }
  };
  walk('src/local');
  walk('src-tauri/src/local');
  assert.deepEqual(drifted, [], lost(`我们自己的目录里出现了 LOCAL-FORK: 标记：${drifted.join(', ')}`));
});

test('the bubble features live in our own files, not in the upstream hot files', () => {
  for (const rel of [
    'src/local/bubblePolicy.ts',
    'src/local/bubbleUi.ts',
    'src-tauri/src/local/bubble_hit.rs',
    'src-tauri/src/local/orca_jump.rs',
    'src-tauri/src/local/obs_gate.rs',
  ]) {
    assert.ok(exists(rel), lost(`${rel} 不见了（这一项定制没有家了）`));
  }

  const policy = read('src/local/bubblePolicy.ts');
  for (const symbol of [
    'shouldDropOutOfOrder',
    'bubbleTtlMs',
    'withElapsed',
    'bubbleText',
    'PhaseClock',
    'phaseHint',
    'foldWorkspaceGroups',
    'selectVisiblePills',
    'createCoalescer',
    'createPhaseTicker',
    'MAX_PILLS_PER_WORKSPACE',
    'BUBBLE_TONE_PRIORITY',
  ]) {
    assert.match(policy, new RegExp(`\\b${symbol}\\b`), lost(`src/local/bubblePolicy.ts 里没有 ${symbol}`));
  }
  assert.match(policy, /MAX_PILLS_PER_WORKSPACE = 3\b/, lost('每个 workspace 的钉子数不再是 3'));
  assert.match(policy, /withElapsed/, lost('src/local/bubblePolicy.ts 不再提供耗时标签'));

  // The render loop may call into our modules; it may not grow the rules back.
  const companion = read('src/agentCompanion.ts');
  for (const definition of [
    /function\s+phaseHint\s*\(/,
    /function\s+withElapsed\s*\(/,
    /function\s+foldWorkspaceGroups\s*\(/,
    /function\s+selectVisiblePills\s*\(/,
    /function\s+createCoalescer\s*\(/,
    /const\s+BUBBLE_PRIORITY\s*:/,
  ]) {
    assert.ok(
      !definition.test(companion),
      lost(`agentCompanion.ts 里又长出了我们的规则：${definition}`),
    );
  }

  // The native half of the bubble work is our own module, not lines inside lib.rs: lib.rs keeps
  // one `mod local;`, and the directory explains itself.
  const lib = read('src-tauri/src/lib.rs');
  const rustMod = read('src-tauri/src/local/mod.rs');
  assert.match(lib, /^mod local;$/m, lost('lib.rs 里没有 mod local'));
  for (const module of ['bubble_hit', 'media_activity', 'obs_gate', 'orca_jump']) {
    assert.match(
      rustMod,
      new RegExp(`^pub mod ${module};$`, 'm'),
      lost(`src-tauri/src/local/mod.rs 里没有 pub mod ${module}`),
    );
  }
});

test('every local customization lives under src/local/ or src-tauri/src/local/', () => {
  // One door per side, so a merge has one import line to re-insert instead of five, and so the
  // module paths inside stay free to move. Losing either door means the code scattered back into
  // the upstream hot directories, which is the failure this test exists to catch.
  for (const rel of ['src/local/index.ts', 'src-tauri/src/local/mod.rs']) {
    assert.ok(exists(rel), lost(`${rel} 不见了：本地代码的唯一入口必须还在`));
  }

  // Nothing of ours may sit loose in the upstream hot directories again.
  const looseFrontend = readdirSync(path.join(ROOT, 'src')).filter(
    (name) => name !== 'local' && /^local/i.test(name),
  );
  const looseRust = readdirSync(path.join(ROOT, 'src-tauri/src')).filter((name) =>
    /^local[_;]/i.test(name),
  );
  assert.deepEqual(looseFrontend, [], lost(`src/ 根下又出现了本地文件：${looseFrontend.join(', ')}`));
  assert.deepEqual(looseRust, [], lost(`src-tauri/src/ 根下又出现了本地模块：${looseRust.join(', ')}`));

  // And the barrel is the only door: the hot files import `./local`, never a file inside it.
  for (const rel of [
    'src/main.ts',
    'src/agentCompanion.ts',
    'src/menuMain.ts',
    'src/catEngine.ts',
    'src/catEngine3d.ts',
  ]) {
    const deep = [...read(rel).matchAll(/from '\.\/local\/[^']+'/g)].map((m) => m[0]);
    assert.deepEqual(deep, [], lost(`${rel} 绕过了 src/local/index.ts：${deep.join(', ')}`));
  }
});

test('both engines read their anger numbers from our policy module', () => {
  for (const rel of ['src/catEngine.ts', 'src/catEngine3d.ts']) {
    const body = read(rel);
    assert.match(body, /from '\.\/local'/, lost(`${rel} 不再从 ./local 取 grumpyParams`));
    assert.match(body, /grumpyParams\(\)/, lost(`${rel} 不再调用 grumpyParams()`));
    // The old inline numbers must not come back: they are what upstream overwrites.
    for (const stale of ['(cps - 8.5) * 0.055', 'annoy >= 0.62', 'crossCooldownUntil = t + 8.0']) {
      assert.ok(!body.includes(stale), lost(`${rel} 又写死了 ${stale}`));
    }
  }
  assert.ok(
    read('src/local/grumpy.ts').includes("ACTIVE_GRUMPY_PRESET: keyof typeof GRUMPY_PRESETS = 'sensitive'"),
    lost('默认档位不再是 owner 选的 sensitive'),
  );
});

/**
 * The anger plate's call site, which `test-local-anger-plate.mjs` covers from the behaviour side. This
 * one locks the *merge* side, in the same file that locks every other customization: the plate's only
 * entry into an upstream hot file is one call line inside an existing `LOCAL-FORK:` block, the logic
 * itself lives in `src/local/angerPlate.ts`, and the block did not grow a marker to hold it.
 *
 * Without this, an upstream merge that rewrites the grumpy block could drop `stepAngerPlate(...)` —
 * the cat would stop shouting and every other test here would stay green, because the plate's own
 * suite tests the module, not the hookup.
 */
test('the anger plate is driven from a marker block in the engine, not from a block of its own', () => {
  assert.ok(exists('src/local/angerPlate.ts'), lost('src/local/angerPlate.ts 不见了'));

  const engine = read('src/catEngine3d.ts');
  const calls = engine.match(/stepAngerPlate\(/g) ?? [];
  assert.equal(calls.length, 1, lost(`src/catEngine3d.ts 里 stepAngerPlate 调用了 ${calls.length} 次（应为 1）`));
  assert.ok(
    engine.includes('stepAngerPlate') && /from '\.\/local'/.test(engine),
    lost('src/catEngine3d.ts 不再从 ./local 取 stepAngerPlate'),
  );

  const lines = engine.split('\n');
  const callLine = lines.findIndex((line) => line.includes('stepAngerPlate('));
  assert.ok(callLine >= 0, lost('stepAngerPlate 的调用行找不到了'));

  // Walk back to the nearest `LOCAL-FORK:` comment and require it to be close: the call has to sit in
  // a block that a merge replay would re-insert, not in the middle of rewritten upstream logic.
  let markerLine = -1;
  for (let i = callLine; i >= 0 && callLine - i <= 6; i -= 1) {
    if (lines[i].includes('LOCAL-FORK:')) {
      markerLine = i;
      break;
    }
  }
  assert.ok(markerLine >= 0, lost('stepAngerPlate 的调用掉出了 LOCAL-FORK: 标记块（合并时会丢）'));

  // …and it is still inside the privacy/sleep/scruff guard, so a sleeping or hidden cat cannot shout.
  const guardLine = lines.findIndex(
    (line) => line.includes('if (!isNaiwa && !this.privacyMode && !this.asleep && !scruffWanted)'),
  );
  assert.ok(guardLine >= 0, lost('生气块的前置条件不见了（隐私/睡觉/被拎起来时必须跳过）'));
  assert.ok(
    guardLine < markerLine && markerLine < callLine,
    lost('stepAngerPlate 不再落在「隐私/睡觉/拎起来」守卫生效的那段里'),
  );

  // The plate is one marker *less* than nothing: it reuses the grumpy block's marker. The third
  // markers in this file are the ponder pose and the high five, so a dedicated plate marker would push it to 5 > its budget of 4.
  const engineMarkers = (engine.match(/LOCAL-FORK:/g) ?? []).length;
  assert.ok(engineMarkers <= 4, lost(`src/catEngine3d.ts 的 LOCAL-FORK: 标记涨到 ${engineMarkers} 处`));

  // The rule that keeps this feature mergeable: the plate lives in our directory, and the barrel is
  // the only way in.
  assert.ok(
    read('src/local/index.ts').includes('stepAngerPlate,'),
    lost('src/local/index.ts 不再导出 stepAngerPlate'),
  );
  assert.deepEqual(
    [...engine.matchAll(/from '\.\/local\/[^']+'/g)].map((m) => m[0]),
    [],
    lost('src/catEngine3d.ts 绕过了 barrel 去深引 src/local/angerPlate.ts'),
  );
});

/**
 * The anger plate's three menu settings (`LOCAL_FORK.md` #25, round 27). Three things can get lost in
 * an upstream merge, and each of them fails *silently*:
 *
 *   1. the controls in `menu.html` (an upstream rewrite of the emotions card),
 *   2. the three `settings.json` fields — without them the menu writes nothing and the plate stays at
 *      1.0/mid while the sliders move,
 *   3. `menuMain.ts`'s single marker budget: the plate's wiring rides an existing `LOCAL-FORK:` block,
 *      so a second marker there means something moved out of `src/local/`.
 *
 * Each assertion below is reversible: delete one of the three and this test goes red (verified).
 */
test('the anger plate is configurable from the menu, and the settings survive an upstream merge', () => {
  const menu = read('menu.html');
  const markup = read('src/local/angerPlateMenu.ts');
  const config = read('src-tauri/src/config.rs');
  const menuMain = read('src/menuMain.ts');

  const emojiCard = menu.indexOf('id="sys-audio-acc"');
  const emotionGridEnd = menu.indexOf('id="sw-emotion-hotkeys"', emojiCard);
  const mountAt = menu.indexOf('id="anger-plate-mount"');
  assert.ok(mountAt > emojiCard && mountAt < emotionGridEnd, lost('字牌注入锚点不在表情卡的上游节点之间'));
  assert.ok(menu.indexOf('.emotion-grid') < mountAt, lost('字牌注入锚点不在 .emotion-grid 之后'));
  assert.equal((menu.match(/LOCAL-FORK:/g) ?? []).length, 1, lost('menu.html 的字牌 marker 不是 1'));
  assert.ok(!menu.includes('id="anger-plate-block"'), lost('字牌控件仍内联在 menu.html'));
  const plateSwitch = markup.indexOf('data-action="toggle-anger-plate"');
  const plateScale = markup.indexOf('id="anger-plate-scale"');
  const plateHold = markup.indexOf('data-angerhold="3"');
  assert.ok(plateSwitch >= 0, lost('注入片段没有 data-action="toggle-anger-plate"'));
  assert.ok(plateScale >= 0, lost('注入片段没有 id="anger-plate-scale"'));
  assert.ok(plateHold >= 0, lost('注入片段没有 data-angerhold="3"'));
  for (const secs of ['2', '3', '5']) {
    assert.ok(markup.includes(`data-angerhold="${secs}"`), lost(`注入片段没有持续 ${secs}s 档位`));
  }
  assert.match(markup, /class="seg-control seg-3" id="anger-plate-hold"/, lost('持续行没有复用 seg-control seg-3'));
  assert.match(markup, /id="anger-plate-scale"\s+min="0\.8"\s+max="1\.4"\s+step="0\.05"/, lost('尺寸滑杆的范围/步长变了'));
  assert.match(markup, /data-action="toggle-anger-plate" type="button" role="switch" aria-checked="true"/, lost('字牌开关不再是 role="switch" 的行'));
  const attachAt = markup.indexOf('mount.innerHTML = ANGER_PLATE_MENU_MARKUP');
  const queryAt = markup.indexOf("document.getElementById('anger-plate-scale')");
  assert.ok(attachAt >= 0 && queryAt > attachAt, lost('attach 没有先注入再查询控件'));

  // 2) The three settings fields, each with its own serde default so an old settings.json loads.
  //    Scale and shake also carry their own deserializer (2026-12-12 audit F4): a hand-edited
  //    `null` must cost that one value, not every preference in the file — the same protection the
  //    hold has below.
  for (const [field, ty] of [
    ['anger_plate_enabled', 'bool'],
    ['anger_plate_scale', 'f32'],
    ['anger_plate_shake', 'u8'],
  ]) {
    assert.match(
      config,
      new RegExp(
        `#\\[serde\\(\\s*default = "default_${field}"(?:,\\s*deserialize_with = "deserialize_${field}")?\\s*\\)\\]\\s*\\n\\s*pub ${field}: ${ty},`,
      ),
      lost(`config.rs 的 ${field} 没有 serde 默认值（旧的 settings.json 会加载失败）`),
    );
  }
  const plateSettings = read('src-tauri/src/local/plate_settings.rs');
  assert.ok(config.includes('pub use crate::local::plate_settings::{'), lost('config.rs 没有 re-export 本地字牌设置'));
  for (const field of ['anger_plate_scale', 'anger_plate_shake']) {
    assert.match(
      plateSettings,
      new RegExp(`fn deserialize_${field}<`),
      lost(`plate_settings.rs 的 ${field} 没有自己的反序列化器`),
    );
    assert.match(
      config,
      new RegExp(`parsed\\.${field} = normalize_${field}\\(`),
      lost(`config.rs 加载时不再归一化 ${field}（手改的值会原样进来）`),
    );
  }
  assert.match(plateSettings, /fn default_anger_plate_enabled\(\) -> bool \{\s*true\s*\}/, lost('字牌默认不是开着的'));
  assert.match(plateSettings, /fn default_anger_plate_scale\(\) -> f32 \{\s*1\.0\s*\}/, lost('尺寸默认不是 1.0'));
  assert.match(plateSettings, /fn default_anger_plate_shake\(\) -> u8 \{\s*1\s*\}/, lost('强度默认不是中档'));
  assert.match(config, /anger_plate_enabled: default_anger_plate_enabled\(\)/, lost('Default::default 没填字牌的开关'));
  assert.match(config, /anger_plate_scale: default_anger_plate_scale\(\)/, lost('Default::default 没填字牌的尺寸'));
  assert.match(config, /anger_plate_shake: default_anger_plate_shake\(\)/, lost('Default::default 没填字牌的强度'));

  // …and round 29's hold: its own serde default *and* its own deserializer (a hand-edited `null` is
  // 3 s rather than a reason to throw the whole settings.json away), a default in `Default`, and the
  // load-time snap that keeps the stored value on the menu's three tiers.
  assert.match(
    config,
    /#\[serde\(\s*default = "default_anger_plate_hold_sec",\s*deserialize_with = "deserialize_anger_plate_hold_sec"\s*\)\]\s*\n\s*pub anger_plate_hold_sec: f32,/,
    lost('config.rs 的 anger_plate_hold_sec 没有 serde 默认值（旧的 settings.json 会加载失败）'),
  );
  assert.match(
    plateSettings,
    /fn default_anger_plate_hold_sec\(\) -> f32 \{\s*3\.0\s*\}/,
    lost('持续默认不是 3 秒（3.48 秒总长）'),
  );
  assert.match(
    config,
    /anger_plate_hold_sec: default_anger_plate_hold_sec\(\)/,
    lost('Default::default 没填字牌的持续时长'),
  );
  assert.match(
    config,
    /parsed\.anger_plate_hold_sec = normalize_anger_plate_hold_sec\(parsed\.anger_plate_hold_sec\)/,
    lost('config.rs 加载时不再把持续时长归到 2/3/5 三档（手改的值会原样进来）'),
  );
  assert.match(
    plateSettings,
    /pub const ANGER_PLATE_HOLD_TIERS: \[f32; 3\] = \[2\.0, 3\.0, 5\.0\]/,
    lost('plate_settings.rs 的三档持续不是 2 / 3 / 5 秒'),
  );

  // 3) The menu side: one marker in `menuMain.ts`, with all controls owned by the local module.
  const menuMainMarkers = (menuMain.match(/LOCAL-FORK:/g) ?? []).length;
  assert.equal(menuMainMarkers, 1, lost(`src/menuMain.ts 的 LOCAL-FORK: 标记变成了 ${menuMainMarkers} 处（应为 1）`));
  const menuControls = read('src/local/angerPlateMenu.ts');
  assert.ok(
    menuMain.includes('attachSceneMenu(') && read('src/local/sceneMenu.ts').includes('attachAngerPlateMenu(host)'),
    lost('menuMain.ts 没有通过 scene wrapper 挂接本地字牌控件'),
  );
  assert.ok(menuControls.includes("target.dataset.action === 'toggle-anger-plate'"), lost('本地字牌模块没有处理开关'));
  assert.ok(menuControls.includes('angerPlateScale:'), lost('本地字牌模块不再写回尺寸'));
  assert.ok(!menuControls.includes('angerPlateShake:'), lost('本地字牌模块还在写回隐藏的强度字段'));
  assert.ok(menuControls.includes('angerPlateHoldSec:'), lost('本地字牌模块不再写回持续时长'));
  assert.ok(menuControls.includes('[data-angerhold]'), lost('本地字牌模块没有委托持续按钮'));
  assert.ok(menuControls.includes('clampAngerPlateHoldSec('), lost('本地字牌模块不再钳制持续时长'));
  assert.ok(menuControls.includes('angerPlateLabel('), lost('本地字牌模块不再用 src/local/strings.ts 的文案'));
  for (const symbol of ['fillAngerPlateLabels', 'updateAngerPlateScaleVisual', 'updateAngerPlateOffsetVisual', 'saveAngerPlateContent', 'syncAngerPlateControls', 'initAngerPlateEditor']) {
    assert.ok(!menuMain.includes(symbol), lost(`menuMain.ts 还残留字牌实现 ${symbol}`));
  }
  assert.deepEqual(
    [...menuMain.matchAll(/from '\.\/local\/[^']+'/g)].map((m) => m[0]),
    [],
    lost('src/menuMain.ts 绕过了 src/local/index.ts 去深引我们的模块'),
  );

  // 4) The wiring: one hook in our own file, attached by the pet window and by the OBS overlay (two
  //    separate JS contexts, so each has to be told). Neither attach point needs a marker of its own —
  //    main.ts rides its existing media block — which is why these two greps are the lock instead.
  assert.ok(exists('src/local/angerPlateWiring.ts'), lost('src/local/angerPlateWiring.ts 不见了'));
  const wiring = read('src/local/angerPlateWiring.ts');
  assert.ok(wiring.includes("'kuro-settings'"), lost('字牌设置不再监听 kuro-settings'));
  assert.ok(wiring.includes("'get_settings'"), lost('启动时不再主动拉一次设置'));
  assert.ok(wiring.includes('setAngerPlateSettings('), lost('取到的设置没有交给字牌模块'));
  assert.ok(
    read('src/local/sceneServices.ts').includes('attachAngerPlateSettings()'),
    lost('scene wrapper 没有挂接字牌设置'),
  );
  for (const rel of ['src/main.ts', 'src/obsMain.ts']) {
    assert.ok(read(rel).includes('attachSceneServices('), lost(`${rel} 不再通过 scene wrapper 挂上字牌的设置`));
  }

  // 5) The copy lives in `src/local/strings.ts`, never in a locale catalog.
  const strings = read('src/local/strings.ts');
  for (const key of ['title', 'scale', 'hold', 'low', 'mid', 'high', 's2', 's3', 's5']) {
    assert.match(strings, new RegExp(`\\b${key}:`), lost(`src/local/strings.ts 里没有字牌文案的 ${key}`));
  }
  assert.match(strings, /export function angerPlateLabel\(/, lost('src/local/strings.ts 里没有 angerPlateLabel'));
  // 「持续」's tooltip is the one that has to say *both* numbers: the hold on the buttons and the
  // lifetime the owner actually sees (hold + 0.22 pop + 0.26 fade). Both come from the timing table.
  assert.match(
    strings,
    /angerPlateHint\(\s*key: AngerPlateHintKey,\s*locale: string = getActiveLocale\(\),\s*holdSec\?: number,?\s*\)/,
    lost('src/local/strings.ts 的 angerPlateHint 不再接受持续时长（tooltip 只能写死一个数字）'),
  );
  assert.match(
    strings,
    /再需 2 秒、Lv\.3 再需 3 秒/,
    lost('蓄力时长 tooltip 不再说明 Lv.2/Lv.3 各再需 2 / 3 秒'),
  );
  for (const name of readdirSync(path.join(ROOT, 'locales'))) {
    const raw = read(path.join('locales', name));
    const bad = [...raw.matchAll(/"([^"\n]*anger[^"\n]*)"\s*:/gi)].map((m) => m[1]);
    assert.deepEqual(bad, [], lost(`locales/${name} 里出现了字牌的 key：${bad.join(', ')}`));
  }
});

/**
 * The anger plate's two menu rows, round 28: the owner saw 「尺..」 where 「尺寸」 should be, and
 * 「强..」 where 「强度」 should be.
 *
 * Upstream's `.setting-label` (`src/style.css`) is `white-space: nowrap; overflow: hidden;
 * text-overflow: ellipsis; min-width: 0; flex-shrink: 1`, and the row's `<input type="range"
 * class="scale-slider">` carries `width: 100%` — so the label was the only flex item allowed to
 * shrink and it collapsed. The 「强度」 row lost the same race to `.seg-control.seg-3 { width: 160px }`.
 *
 * Three things can silently disappear here, so all three are locked:
 *
 *   1. the `#anger-plate-block .setting-label` rule in our own stylesheet — the only place the fix
 *      is allowed to live (`src/style.css`, `src/pet.css` stay byte-for-byte upstream's). Since round
 *      30 that stylesheet is `src/local/menu-overrides.css`, not `src/local/overrides.css`.
 *   2. `menuMain.ts`'s import of that stylesheet: the menu window loads `style.css` through
 *      `menuMain.ts`, so without the import the rule exists but never reaches the window,
 *   3. the two `title` tooltips, whose copy has to come from `src/local/strings.ts` and never from
 *      `locales/*.json`.
 *
 * Each assertion is reversible: delete the CSS rule, the import line or the title filler and this
 * test goes red (verified by deleting the `#anger-plate-block .setting-label` block and re-running).
 */
test('the anger plate menu rows keep their labels readable in the menu window', () => {
  const overrides = stripComments(read('src/local/menu-overrides.css'));

  // 1) The rule that stops the collapse. `#anger-plate-block .setting-label` is (1,1,0) — one id
  //    plus one class — against upstream's (0,1,0), so the id is what wins, not the source order.
  const labelRules = ruleBodies(overrides, '#anger-plate-block .setting-label');
  assert.ok(
    labelRules.length > 0,
    lost('src/local/menu-overrides.css 里没有 #anger-plate-block .setting-label 规则（「尺寸」又会被压成「尺..」）'),
  );
  assert.match(
    labelRules[0],
    /flex:\s*0\s+0\s+auto|flex-shrink:\s*0/,
    lost('src/local/menu-overrides.css 的 #anger-plate-block .setting-label 不再是不可收缩（flex: 0 0 auto）'),
  );
  assert.match(
    labelRules[0],
    /text-overflow:\s*clip/,
    lost('src/local/menu-overrides.css 的 #anger-plate-block .setting-label 还留着省略号'),
  );
  // …and the rows' controls take the freed space instead of the label.
  assert.match(
    overrides,
    /#anger-plate-block\s+\.setting-row\s*>\s*input\[type="range"\][^{]*\{[^}]*flex:\s*1\s+1\s+auto/,
    lost('src/local/menu-overrides.css 里尺寸滑杆不再吃下剩余的宽度（flex: 1 1 auto）'),
  );
  assert.match(
    overrides,
    /#anger-plate-block\s+\.setting-row\s*>\s*\.seg-control[^{]*\{[^}]*flex:\s*1\s+1\s+auto/,
    lost('src/local/menu-overrides.css 里强度那一组按钮不再吃下剩余的宽度（flex: 1 1 auto）'),
  );

  // 2) The rule only helps if the menu window loads the file — and it is upstream's `style.css`,
  //    not `pet.css`, that this window gets, so the order check is against that import.
  const menuMain = read('src/menuMain.ts');
  const styleIdx = menuMain.indexOf(`import './style.css';`);
  const overrideIdx = menuMain.indexOf(`import './local/menu-overrides.css';`);
  assert.ok(styleIdx >= 0, lost('src/menuMain.ts 不再引入 style.css（菜单窗口的样式没了）'));
  assert.ok(
    overrideIdx > styleIdx,
    lost('src/menuMain.ts 里 src/local/menu-overrides.css 必须在 style.css 之后导入（菜单窗口里这条覆盖到不了）'),
  );

  // 3) All three rows' explanations are `title`s filled from our own strings module.
  const menu = read('src/local/angerPlateMenu.ts');
  for (const hint of ['scale', 'hold']) {
    assert.match(
      menu,
      new RegExp(`class="setting-label"[^>]*data-anger-plate-hint="${hint}"`),
      lost(`menu.html 里「${hint}」那一行没有 data-anger-plate-hint="${hint}"（说明浮不出来）`),
    );
  }
  const strings = read('src/local/strings.ts');
  assert.match(strings, /export function angerPlateHint\(/, lost('src/local/strings.ts 里没有 angerPlateHint'));
  for (const key of ['scale']) {
    assert.match(
      strings,
      new RegExp(`'zh-CN':\\s*\\{[^}]*\\b${key}:`),
      lost(`src/local/strings.ts 的 zh-CN 文案里没有字牌提示的 ${key}`),
    );
  }
  // 「持续」's tooltip is the computed one — it has to receive the selected tier, otherwise the
  // sentence would say 「停留 3 秒」 while the row says 5.
  assert.match(
    read('src/local/angerPlateMenu.ts'),
    /el\.title\s*=\s*angerPlateHint\(key,\s*undefined,\s*holdSec\)/,
    lost('本地字牌模块不再把当前档位的持续时长交给 angerPlateHint()'),
  );
  // The copy may not drift into a locale catalog (the anger-key check above covers the same ground
  // for every catalog; this one names the tooltips explicitly).
  for (const name of readdirSync(path.join(ROOT, 'locales'))) {
    const raw = read(path.join('locales', name));
    assert.ok(!raw.includes('跟随宠物大小'), lost(`locales/${name} 里出现了字牌提示的文案`));
  }
});

/**
 * The text span of the element whose opening tag starts at `openAt`, found by counting `<div` /
 * `</div>` depth — not by grepping for a selector. Returns [start, end) covering the whole element,
 * or null when the tag is not a div or the document runs out before it closes.
 */
function divSpan(html, openAt) {
  const open = /<div\b[^>]*>/.exec(html.slice(openAt));
  if (!open || open.index !== 0) return null;
  let depth = 0;
  const tags = /<div\b[^>]*>|<\/div\s*>/g;
  tags.lastIndex = openAt;
  let m;
  while ((m = tags.exec(html))) {
    depth += m[0][1] === '/' ? -1 : 1;
    if (depth === 0) return [openAt, tags.lastIndex];
  }
  return null;
}

/**
 * Round 69: the owner asked for the block's label texts to share one left edge (「电弧」 and the
 * restored 「位置」 vs. 尺寸 / 强度 / 持续). The alignment itself is measured in real Chrome by
 * `scripts/test-local-anger-plate-offset-row.mjs`; what is locked here is the one rule that makes it
 * possible — without it the two switches fall back to `.sub-toggle-row { padding: 3px 2px }` and
their labels sit 2 px left of every `.setting-row`. Delete the rule and this test goes red (and the
 * Chrome measurement in the other file goes red too).
 */
test('the anger plate block aligns its toggle rows with its setting rows', () => {
  const overrides = stripComments(read('src/local/menu-overrides.css'));
  const rules = ruleBodies(overrides, '#anger-plate-block .toggle-row.sub-toggle-row');
  assert.ok(
    rules.length > 0,
    lost('src/local/menu-overrides.css 里没有 #anger-plate-block .toggle-row.sub-toggle-row 规则（「电弧」又会比「尺寸」左 2px）'),
  );
  assert.match(
    rules[0],
    /padding-left:\s*4px/,
    lost('字牌块里的开关行不再补回 4px 的左内边距（标签会退回 2px）'),
  );
  // …and the row above is still a full-width switch: the bleed is what keeps the whole row clickable.
  assert.match(
    rules[0],
    /padding-right:\s*4px/,
    lost('开关行只补了左边——开关会歪出其它控件 2px'),
  );
  assert.ok(
    !/margin:\s*0/.test(rules[0]),
    lost('开关行把 margin 归零了（整行可点的热区外溢没了）'),
  );
});

/**
 * Round 28's fix has to cover round 29's row too. The rule is scoped by `#anger-plate-block`, so it
 * only reaches labels that really sit inside that element — and 「持续」 was added a round later,
 * below 「强度」, where a careless re-insertion (or an upstream rewrite of the emotions card) could
 * drop it outside the block while every selector grep stayed green. The owner would see 「持..」
 * and no test would say a word.
 *
 * So the coverage is decided on the document's own text spans: find the block by its id, walk its
 * div depth to the matching close, and require all three rows' labels — 尺寸 / 强度 / 持续 — to be
 * inside that span, each in a `setting-row` that is itself inside the block (the rule's scope is
 * the id, but the rows are what the owner reads).
 */
test('the anger plate label rule covers the visible rows inside #anger-plate-block', () => {
  const menu = read('src/local/angerPlateMenu.ts');
  const menuHtml = read('menu.html');
  const openAt = menu.search(/<div\b[^>]*\bid="anger-plate-block"/);
  assert.ok(openAt >= 0, lost('menu.html 里没有 id="anger-plate-block" 的元素（标签覆盖规则失去了作用域）'));
  const span = divSpan(menu, openAt);
  assert.ok(span, lost('menu.html 里 #anger-plate-block 的 div 没有闭合（文本区间算不出来）'));
  const [start, end] = span;
  const block = menu.slice(start, end);

  for (const [rowId, label] of [
    ['anger-plate-scale-row', '尺寸'],
    ['anger-plate-hold-row', '蓄力时长'],
  ]) {
    const rowAt = block.search(new RegExp(`<div\\b[^>]*\\bid="${rowId}"`));
    assert.ok(rowAt >= 0, lost(`「${label}」那一行（#${rowId}）不在 #anger-plate-block 里（标签会被上游压成省略号）`));
    const rowSpan = divSpan(block, rowAt);
    assert.ok(rowSpan, lost(`「${label}」那一行的 div 没有闭合`));
    const row = block.slice(rowSpan[0], rowSpan[1]);
    assert.match(
      row,
      new RegExp(`<span class="setting-label"[^>]*>${label}</span>`),
      lost(`「${label}」那一行里没有 class="setting-label" 的「${label}」标签（覆盖规则够不到它）`),
    );
  }

  // The block really ends before the next control: a span that swallowed the whole card would make
  // the membership checks above vacuous.
  assert.ok(!menu.includes('id="sw-emotion-hotkeys"'), lost('注入片段吞掉了「表情快捷键」开关'));
  assert.ok(menuHtml.indexOf('id="anger-plate-mount"') < menuHtml.indexOf('id="sw-emotion-hotkeys"'), lost('menu.html 锚点不在表情快捷键之前'));
});

/** Every path this file names has to be spelled exactly like the tracked file. */
test('every repo path this file names is spelled exactly like the tracked file', () => {
  // macOS ships case-insensitive APFS, so a `read()` naming the engine module with a capital D opens
  // the lowercase file and says nothing; the same line on Linux throws ENOENT. This file did exactly
  // that for a while, which made one of its assertions真绿 on macOS and fatal on any case-sensitive
  // machine (2026-12-10 audit, F2). The comparison is against `git ls-files`, whose index keeps the
  // real case whatever the filesystem thinks, so a wrong spelling turns red on the machine where it
  // was typed.
  const tracked = execSync('git ls-files', { cwd: ROOT, encoding: 'utf8' })
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const files = new Set(tracked);
  /** Directories implied by tracked files, so a folder reference (`src/local`) is not a miss. */
  const dirs = new Set();
  for (const rel of tracked) {
    const parts = rel.split('/');
    for (let i = 1; i < parts.length; i += 1) dirs.add(parts.slice(0, i).join('/'));
  }

  const self = read('scripts/test-local-customizations.mjs');
  // A mention of a path ends at whitespace, a quote or CJK punctuation — which is where the
  // `'… 不见了'`-shaped messages in this file end it. A trailing sentence dot/comma is not part of
  // the path.
  const spelled = (self.match(/(?:src|src-tauri|scripts|orca-plugin)\/[^\s'"`，、；：）)]*/g) ?? []).map(
    (rel) => rel.replace(/[.,;:]+$/, '').replace(/\/+$/, ''),
  );
  const named = [...new Set(spelled)];
  assert.ok(named.length > 20, lost(`只从本文件里认出 ${named.length} 个路径，守卫本身失效了`));
  const unknown = named.filter((rel) => !files.has(rel) && !dirs.has(rel));
  assert.deepEqual(
    unknown,
    [],
    lost(
      `这些路径在 git 索引里对不上（macOS 会静默读对，Linux 直接 ENOENT）：${unknown.join(', ')}`,
    ),
  );

  // The guard has to be able to fail. The spellings below are assembled with `join('/')` on purpose:
  // written as literals they would be path mentions too, and this test would flag itself.
  const wrongCase = ['src', 'catEngine3D.ts'].join('/');
  const rightCase = ['src', 'catEngine3d.ts'].join('/');
  assert.ok(!files.has(wrongCase), lost('git 索引不再区分大小写，这条守卫就抓不住 F2 那类拼写'));
  assert.ok(!dirs.has(['src', 'Main.ts'].join('/')), lost('大小写错的路径被当成了已跟踪的目录'));
  assert.ok(files.has(rightCase), lost('引擎文件名又变了：改名的同时也要改这条守卫'));
});

test('the headphones auto pill follows media, not just games', () => {
  const main = read('src/main.ts');
  assert.match(
    main,
    /return gameActive \|\| gamepadActive \|\| mediaActive/,
    lost('auto 模式不再把「有音频在播」算进去'),
  );
  // The listen, the startup pull and the debounce are one hook in our module; main.ts's side of
  // it is the call plus the flag it publishes.
  const wiring = read('src/local/mediaWiring.ts');
  assert.ok(main.includes('attachMediaHeadphones('), lost('main.ts 不再挂上媒体→耳机这条线'));
  assert.ok(wiring.includes("'kuro-media-active'"), lost('前端不再监听 kuro-media-active'));
  assert.ok(wiring.includes('createMediaGate('), lost('去抖闸门不见了'));
  assert.ok(wiring.includes("'local_media_active'"), lost('启动时不再主动拉一次音频状态'));
  assert.ok(wiring.includes('gate.setRaw(Boolean(now), true)'), lost('启动时已在播放的音频又要等 2 秒才戴上耳机'));
  // The browser source answers the same question: without it the streamed cat stays bare-headed
  // while the desktop one wears the cans.
  const obsMain = read('src/obsMain.ts');
  assert.match(obsMain, /return gameActive \|\| gamepadActive \|\| mediaActive/, lost('OBS 画面的 auto 模式不算「有音频在播」'));
  assert.ok(obsMain.includes("es.addEventListener('mediaActive'"), lost('OBS 浏览器源没有监听 mediaActive'));
  assert.ok(obsMain.includes("listen<boolean>('kuro-media-active'"), lost('应用内实时画面没有监听 kuro-media-active'));
  const poller = read('src-tauri/src/local/media_activity.rs');
  assert.ok(poller.includes('crate::obs::broadcast_raw(OBS_MEDIA_EVENT'), lost('轮询不再向 OBS 转发媒体状态'));
  assert.ok(
    read('src-tauri/src/local/media_activity.rs').includes('kAudioDevicePropertyDeviceIsRunningSomewhere')
      || read('src-tauri/src/local/media_activity.rs').includes('PROP_DEVICE_IS_RUNNING_SOMEWHERE'),
    lost('CoreAudio 的「设备在跑」属性不见了'),
  );
  // The delays are the ones the plan promised.
  const policy = read('src/local/media.ts');
  assert.match(policy, /MEDIA_ON_DELAY_MS = 2_000/, lost('戴上延迟不是 2 秒'));
  assert.match(policy, /MEDIA_OFF_DELAY_MS = 6_000/, lost('摘下延迟不是 6 秒'));
  // And the label no longer lies about games.
  assert.ok(
    read('src/local/strings.ts').includes("'zh-CN': '自动'"),
    lost('耳机 auto 标签不是「自动」'),
  );
});

test('files upstream ships with CRLF keep them (LF-only rewrites make merges whole-file)', () => {
  // This fork edits upstream files constantly; an editor that rewrites them LF-only turns the
  // next upstream merge into a whole-file conflict. Measured once: main.ts went from +93/-12 to
  // +6720/-6639 of noise. The assertion compares line endings against the merge base, so it also
  // stops being relevant the day upstream itself moves to LF.
  const git = (args) => execSync(`git ${args}`, { cwd: ROOT, encoding: 'utf8' });
  // `upstream/main` first: it is the branch the next merge really comes from, and the only one that
  // knows when upstream itself moves a file to LF. Then `main` in a working clone, `origin/main` on CI. Without one of the two the check would be
  // silently downgraded to "no upstream to compare", so a missing ref is a failure that names the
  // fix (the workflow uses `fetch-depth: 0` for exactly this).
  const base = ['upstream/main', 'main', 'origin/main']
    .map((ref) => {
      try {
        return git(`merge-base HEAD ${ref}`).trim();
      } catch {
        return '';
      }
    })
    .find(Boolean);
  assert.ok(
    base,
    lost('既没有 main 也没有 origin/main，无法确定上游基线（CI 里 checkout 需要 fetch-depth: 0）'),
  );
  const changed = git(`diff --name-only ${base} HEAD`)
    .split('\n')
    .map((line) => line.trim())
    .filter((rel) => rel && /\.(ts|tsx|rs|css|json|md)$/.test(rel));

  const broken = [];
  for (const rel of changed) {
    let upstream;
    try {
      upstream = git(`show ${base}:${rel}`);
    } catch {
      continue; // our own new file: no upstream convention to keep
    }
    if (!upstream.includes('\r\n')) continue;
    const current = read(rel);
    if (!current.includes('\r\n')) broken.push(rel);
  }
  assert.deepEqual(broken, [], lost(`这些文件被改成了纯 LF，合上游会整文件冲突：${broken.join(', ')}`));
});

/**
 * Round 30 regression, owner report: the bubble above the pet grew from 8.5px to 11.5px on its own.
 *
 * Nothing in our CSS had changed. What changed in round 29 was that `src/local/overrides.css`
 * became reachable from TWO entry points (`src/main.ts` and `src/menuMain.ts`, the latter so the
 * menu window could get the anger plate's rules). Rollup answers "one stylesheet, two entries" by
 * hoisting it into a shared chunk, and the emitted `dist/index.html` then read
 *
 *   <link href="/assets/fishingTypes-<hash>.css">   ← our 8.5px / 2px 6px / 1.18
 *   <link href="/assets/main-<hash>.css">           ← upstream pet.css's 11.5px / 4px 10px / 1.3
 *
 * Equal specificity (`.agent-bubble` both sides) means source order decides, so upstream won and
 * every sizing rule in our file went dead — silently, because the file was still correct.
 *
 * The cause is the *number of entry points*, not the CSS, so that is what this test counts. A build
 * artifact would say the same thing louder, but this file's contract is "read files as text, no
 * build, no probe tooling", and the import graph is what the build reads anyway.
 *
 * Reversible, verified: pointing `menuMain.ts` back at `'./local/overrides.css'` turns this red.
 */
test('every src/local stylesheet is reached from exactly one entry point', () => {
  const entries = ['src/main.ts', 'src/menuMain.ts', 'src/obsMain.ts'];
  // Assembled from parts on purpose: written as literals these would read as path mentions to the
  // spelling guard below, which only accepts paths that exist in `git ls-files`.
  const rel = (...parts) => ['src', 'local', ...parts].join('/');
  /** Each stylesheet under `src/local` → the entry files that import it (static `import` only). */
  const importers = new Map();

  for (const entry of entries) {
    const body = read(entry);
    for (const match of body.matchAll(/import\s+['"]\.\/local\/([^'"]+\.css)['"]/g)) {
      const file = rel(match[1]);
      importers.set(file, [...(importers.get(file) ?? []), entry]);
    }
  }

  const localCss = readdirSync(path.join(ROOT, rel())).filter((name) => name.endsWith('.css'));
  assert.ok(localCss.length >= 2, lost(`src/local/ 里只有 ${localCss.length} 份样式，入口矩阵守不住`));

  // 1) The rule itself: one stylesheet, one entry point. A CSS file reached twice becomes a shared
  //    chunk, and a shared chunk lands in `<head>` at a position we do not choose.
  for (const name of localCss) {
    const file = rel(name);
    const who = importers.get(file) ?? [];
    assert.ok(who.length > 0, lost(`${file} 没有任何入口导入（样式写了但不生效）`));
    assert.equal(
      who.length,
      1,
      lost(
        `${file} 被 ${who.join(' 与 ')} 同时导入——Rollup 会抽出共享 CSS chunk，` +
          'chunk 的 <link> 位置会把我们的规则排在上游之后（第 30 次气泡变大就是这个原因）',
      ),
    );
  }

  // 2) Which entry owns which file, pinned. The menu window must not get the pet/OBS stylesheet and
  //    vice versa: that is the whole split, and swapping them would be caught here.
  assert.deepEqual(
    importers.get(rel('overrides.css')),
    ['src/main.ts'],
    lost(`${rel('overrides.css')} 只能由 src/main.ts 导入（入口矩阵被改动了）`),
  );
  assert.deepEqual(
    importers.get(rel('menu-overrides.css')),
    ['src/menuMain.ts'],
    lost(`${rel('menu-overrides.css')} 只能由 src/menuMain.ts 导入（入口矩阵被改动了）`),
  );

  // 3) The split may not be undone by duplication: the menu file exists to carry the menu's two
  //    rules, not a second copy of the bubble. A copy would drift the day the owner retunes the
  //    bubble, which is the same class of bug in a slower form.
  const menuCss = stripComments(read(rel('menu-overrides.css')));
  for (const copied of [
    /\.agent-bubble/, // the pet window's business
    /font-size:\s*[\d.]+px/, // the menu has no font-size of its own to set
    /white-space:\s*nowrap/, // ditto
  ]) {
    assert.ok(
      !copied.test(menuCss),
      lost(`${rel('menu-overrides.css')} 里出现了气泡/字号规则（${copied}）——菜单那份不许复制气泡样式`),
    );
  }
  assert.ok(
    ruleBodies(menuCss, '#anger-plate-block .setting-label').length > 0,
    lost(`${rel('menu-overrides.css')} 里没有 #anger-plate-block .setting-label（它就是为了这条存在的）`),
  );

  // …and the bubble rules stay in exactly the one file that owns them, so the split did not turn
  // into "the 8.5px rule quietly moved out of overrides.css".
  assert.match(
    stripComments(read(rel('overrides.css'))),
    /\.agent-bubble\s*\{[^}]*font-size:\s*8\.5px/,
    lost(`${rel('overrides.css')} 的 .agent-bubble 字号不再是 8.5px（拆分时把规则搬错了文件）`),
  );
  assert.equal(
    readdirSync(path.join(ROOT, rel())).filter((name) => /-overrides\.css$/.test(name)).length,
    1,
    lost('src/local/ 里出现了不止一份 *-overrides.css，入口矩阵开始长草'),
  );
});

/**
 * Round 30 again, but from the side the source cannot see: the **emitted** load order.
 *
 * The entry-count test above locks the cause (one stylesheet, one entry). This one locks the
 * symptom in the artifact the app actually loads, because that is where the owner's bug lived:
 * `dist/index.html` listed a shared CSS chunk *before* `main-*.css`, and equal specificity meant
 * upstream's 11.5px `.agent-bubble` beat our 8.5px one. A future Vite/Rollup upgrade, a new entry
 * point, or a hand-edited build config could recreate that order with every source assertion green.
 *
 * The contract of this file is otherwise "read files as text, no build": this test never builds.
 * It reads `dist/` when a build has left one behind and **skips with a printed reason** when there
 * is none — a missing `dist/` must not turn into a silent pass, and the local gate runs
 * `npm run build` before the suites, so on the owner's machine and in CI the artifact is there.
 *
 * Reversible, verified: pointing `menuMain.ts` back at the pet stylesheet and rebuilding puts a
 * second `<link>` before `main-*.css` in `dist/index.html`, and this test goes red.
 */
test('the built pet window loads only main CSS, and main CSS carries our 8.5px bubble', (t) => {
  const distIndex = ['dist', 'index.html'].join('/');
  const distAssets = ['dist', 'assets'].join('/');
  if (!exists(distIndex) || !exists(distAssets)) {
    const reason = 'dist/ 不在（没跑过 npm run build）——构建产物级 CSS 顺序检查跳过；先构建再跑本条才会真正检查';
    console.log(`# skip: ${reason}`);
    t.skip(reason);
    return;
  }

  const html = read(distIndex);
  const links = [...html.matchAll(/<link\b[^>]*\brel="stylesheet"[^>]*>/g)].map((m) => m[0]);
  const hrefOf = (tag) => /\bhref="([^"]+)"/.exec(tag)?.[1] ?? '';
  const cssHrefs = links.map(hrefOf);
  assert.ok(cssHrefs.length > 0, lost('dist/index.html 里没有任何 stylesheet <link>（构建产物不对劲）'));

  // 1) Only the main chunk may be a stylesheet here. A second one is the shared-chunk shape of the
  //    round-30 bug; whichever order it lands in, it is not the layout this fork ships.
  const mainCss = cssHrefs.filter((href) => /\/main-[^/]*\.css$/.test(href));
  assert.equal(mainCss.length, 1, lost(`dist/index.html 里 main-*.css 的 <link> 有 ${mainCss.length} 条（应为 1）`));
  assert.deepEqual(
    cssHrefs,
    mainCss,
    lost(
      `dist/index.html 里出现了 main 之外的 stylesheet：${cssHrefs.filter((h) => !mainCss.includes(h)).join(', ')}` +
        '——共享 CSS chunk 又回来了，它的加载位置会把我们的规则排在上游之后（第 30 轮气泡变大）',
    ),
  );

  // 2) The main chunk itself must carry our sizing, after upstream's. Equal specificity is decided
  //    by order inside the file, so the last *top-level* `.agent-bubble` rule that sets a font size
  //    has to be ours — rules inside `@media` only apply at their breakpoint, and later top-level
  //    rules that set no size (e.g. `pointer-events`) do not change it.
  const mainRel = path.posix.join('dist', mainCss[0].replace(/^\//, ''));
  assert.ok(exists(mainRel), lost(`dist/index.html 指向的 ${mainRel} 不存在`));
  const css = stripComments(read(mainRel));
  const sized = topLevelRuleBodies(css, '.agent-bubble').filter((rule) => /font-size:/.test(rule.body));
  assert.ok(sized.length > 0, lost(`${mainRel} 里没有带 font-size 的顶层 .agent-bubble 规则`));
  const base = sized[sized.length - 1].body;
  assert.match(base, /font-size:\s*8\.5px/, lost(`${mainRel} 的最后一条顶层 .agent-bubble 字号不是我们的 8.5px（上游的 11.5px 赢了）`));
  assert.match(base, /padding:\s*2px 6px/, lost(`${mainRel} 的最后一条顶层 .agent-bubble 不是我们的 padding 2px 6px`));
  assert.match(base, /white-space:\s*nowrap/, lost(`${mainRel} 的最后一条顶层 .agent-bubble 不再是单行`));
  // Upstream's base rule must still be in there, before ours — the file is a merge of both, not a
  // replacement; if upstream's rule vanished the order question would be moot but the merge broke.
  const upstream = sized.find((rule) => /font-size:\s*11\.5px/.test(rule.body));
  assert.ok(upstream, lost(`${mainRel} 里没有上游的 11.5px 顶层 .agent-bubble（pet.css 没进构建？）`));
  assert.ok(
    sized[sized.length - 1].at > upstream.at,
    lost(`${mainRel} 里我们的 8.5px 排在上游 11.5px 之前（同特异性下后加载的赢，气泡会变大）`),
  );
});

test('the anger plate content editor ships its compact controls inside the one marker block', () => {
  const menu = read('src/local/angerPlateMenu.ts');
  const menuHtml = read('menu.html');
  const editor = read('src/local/angerPlateEditor.ts');
  const editorStart = menu.indexOf('id="anger-plate-content-editor"');
  const hotkeySwitch = menuHtml.indexOf('id="sw-emotion-hotkeys"');
  assert.ok(editorStart >= 0, lost('menu.html 里没有字牌内容编辑器（#anger-plate-content-editor）'));
  assert.ok(
    menuHtml.indexOf('id="anger-plate-mount"') < hotkeySwitch,
    lost('字牌注入锚点被插到了「表情快捷键」开关后面'),
  );
  // Round 59 (gap 10): the editor must sit INSIDE #anger-plate-block — every editor rule is
  // scoped by that id, so moving the markup out (still before hotkeys) silently kills the
  // styling while the insertion-point check above stays green. Decide by the block's text span.
  const blockOpen = menu.search(/<div\b[^>]*\bid="anger-plate-block"/);
  assert.ok(blockOpen >= 0, lost('menu.html 里没有 id="anger-plate-block"（编辑器样式失去作用域）'));
  const blockSpan = divSpan(menu, blockOpen);
  assert.ok(blockSpan, lost('#anger-plate-block 的 div 没有闭合（文本区间算不出来）'));
  assert.ok(
    editorStart >= blockSpan[0] && editorStart < blockSpan[1],
    lost('字牌内容编辑器不在 #anger-plate-block 内（块内样式够不到它：行不排版、hidden 失效、确认态宽度失效）'),
  );
  for (const tplId of ['anger-plate-line-template', 'anger-plate-preset-list-template']) {
    const tplAt = menu.indexOf(`id="${tplId}"`);
    assert.ok(
      tplAt >= blockSpan[0] && tplAt < blockSpan[1],
      lost(`${tplId} 不在 #anger-plate-block 内（模板契约与块作用域脱节）`),
    );
  }
  assert.ok(
    menu.includes('id="anger-plate-line-template"'),
    lost('menu.html 里没有行模板 #anger-plate-line-template'),
  );

  // Round 50: the two header lines are gone (the locale/fallback hint is a tooltip now).
  assert.ok(
    !menu.includes('id="anger-plate-content-title"') && !menu.includes('id="anger-plate-content-source"'),
    lost('menu.html 里又出现了「文字与颜色 / 正在编辑」标题行（round 50 已删）'),
  );

  // The row numbers are symbols, shipped in the markup so a merge can see them.
  assert.match(
    menu,
    /data-anger-plate-symbols="①②③④⑤⑥⑦⑧"/,
    lost('menu.html 的 #anger-plate-lines 没有 ①…⑧ 序号表'),
  );

  // The row template: one preset chip (before the delete button) and exactly five swatches.
  const templateStart = menu.indexOf('id="anger-plate-line-template"');
  const chipAt = menu.indexOf('data-action="toggle-anger-plate-presets"', templateStart);
  const removeAt = menu.indexOf('data-action="remove-anger-plate-line"', templateStart);
  assert.ok(chipAt >= 0, lost('行模板里没有预设 chip（data-action="toggle-anger-plate-presets"）'));
  assert.ok(removeAt > chipAt, lost('预设 chip 必须在删除按钮之前（DOM 顺序）'));
  const chips = (menu.match(/data-action="toggle-anger-plate-presets"/g) ?? []).length;
  assert.equal(chips, 1, lost(`行模板里出现了 ${chips} 个预设 chip（应为 1）`));
  // Round 51: the per-row tray is gone; one shared listbox template holds the five options.
  assert.ok(
    !menu.includes('plate-preset-swatch') && !editor.includes('plate-preset-swatch'),
    lost('行内预设托盘（plate-preset-swatch）又回来了'),
  );
  const chipTag = /<button[^>]*data-action="toggle-anger-plate-presets"[^>]*>/.exec(menu)?.[0] ?? '';
  assert.ok(chipTag.includes('aria-haspopup="listbox"'), lost('chip 没有 aria-haspopup="listbox"'));
  assert.ok(
    menu.includes('id="anger-plate-preset-list-template"'),
    lost('menu.html 里没有共享下拉模板 #anger-plate-preset-list-template'),
  );
  const options = [...menu.matchAll(/<div[^>]*role="option"[^>]*data-anger-plate-preset="(\d)"/g)].map((m) => m[1]);
  assert.deepEqual(options, ['0', '1', '2', '3', '4'], lost(`下拉模板的五个 role=option 不全（实际 ${options.join(',')}）`));
  assert.match(
    menu,
    /role="listbox"[\s\S]*?data-anger-plate-preset-list/,
    lost('下拉模板没有 role="listbox" 容器'),
  );

  // The delete button is icon-only; the words live in aria-label/title (set by the controller).
  const removeTag = /<button[^>]*data-action="remove-anger-plate-line"[^>]*>[\s\S]*?<\/button>/.exec(menu)?.[0] ?? '';
  assert.ok(removeTag.includes('❌'), lost('删除按钮没有 ❌ 图标'));
  assert.ok(
    !/[\u4e00-\u9fff]/.test(removeTag),
    lost('删除按钮里又出现了中文文字标签（应只留图标）'),
  );
  assert.ok(
    editor.includes("setAttribute('aria-label', copy.label('remove'))"),
    lost('控制器没有给删除按钮补 aria-label/title'),
  );

  // The six native colour inputs are gone from both the markup and the controller.
  assert.ok(!menu.includes('data-anger-plate-color'), lost('menu.html 里又出现了 data-anger-plate-color 颜色 input'));
  assert.ok(!editor.includes('data-anger-plate-color'), lost('编辑器控制器里还引用 data-anger-plate-color'));

  // The 3/8 limits are attributes, so the contract is visible in the markup as well as in code.
  const addTag = /<button[^>]*id="anger-plate-add-line"[^>]*>/.exec(menu)?.[0] ?? '';
  assert.ok(addTag.includes('data-min-lines="3"'), lost('「添加一句」没有 data-min-lines="3"'));
  assert.ok(addTag.includes('data-max-lines="8"'), lost('「添加一句」没有 data-max-lines="8"'));
  assert.ok(removeTag.includes('data-min-lines="3"'), lost('「删除此句」没有 data-min-lines="3"'));
  const menuCss = stripComments(read('src/local/menu-overrides.css'));
  const removeRule = /#anger-plate-block\s+\.anger-plate-line-remove\s*\{([^}]*)\}/.exec(menuCss)?.[1] ?? '';
  assert.match(removeRule, /background:\s*transparent/, lost('删除按钮还有背景（应 transparent）'));
  assert.match(removeRule, /border:\s*0/, lost('删除按钮还有边框（应 border: 0）'));
  assert.match(removeRule, /min-width:\s*24px/, lost('删除按钮点击区没有 min-width: 24px'));
  assert.match(removeRule, /min-height:\s*24px/, lost('删除按钮点击区没有 min-height: 24px'));
  const listRule = /\.anger-plate-preset-list\s*\{([^}]*)\}/.exec(menuCss)?.[1] ?? '';
  assert.match(listRule, /position:\s*fixed/, lost('下拉浮层不是 position: fixed（会撑开菜单布局）'));
  assert.match(listRule, /width:\s*168px/, lost('下拉浮层宽度不是 168px（控制器按这个数避让右边界）'));
  // Round 59 (gap 1): the armed restore button must widen past the 24px icon box, or the confirm
  // text is clipped and the owner cannot see that a second click is needed. The effect side is
  // locked by editor-dom's computed-width test; this locks the rule's existence.
  const armedRule = /#anger-plate-block\s+\.anger-plate-icon-btn\.is-armed\s*\{([^}]*)\}/.exec(menuCss)?.[1] ?? '';
  assert.ok(armedRule, lost('menu-overrides.css 没有 .anger-plate-icon-btn.is-armed 规则（确认态文字放不下）'));
  assert.match(armedRule, /width:\s*auto/, lost('.is-armed 规则没有 width: auto（确认态仍是 24px 图标盒）'));

  // One action row, three icon buttons, dirty/message at its tail.
  const actionsAt = menu.indexOf('id="anger-plate-content-actions"');
  assert.ok(actionsAt >= 0, lost('menu.html 里没有 #anger-plate-content-actions 动作行'));
  for (const needle of ['id="anger-plate-add-line"', 'id="anger-plate-save-content"', 'id="anger-plate-restore-content"', 'id="anger-plate-content-dirty"', 'id="anger-plate-content-message"']) {
    assert.ok(menu.indexOf(needle) > actionsAt, lost(`${needle} 不在同一行动作容器里`));
  }
  for (const glyph of ["'＋'", "'💾'", "'↺'"]) {
    assert.ok(editor.includes(glyph), lost(`控制器没有把动作按钮设成图标 ${glyph}`));
  }
  assert.ok(
    editor.includes("setAttribute('aria-label', copy.label(key))"),
    lost('三个动作按钮没有从 strings.ts 取 aria-label'),
  );

  // Still one marker block in menu.html: the editor is an extension, not a second insertion point.
  const markers = (menuHtml.match(/LOCAL-FORK:/g) ?? []).length;
  assert.equal(markers, 1, lost(`menu.html 的 LOCAL-FORK: 标记从 1 变成了 ${markers}`));
});

test('every anger plate editor style is scoped to #anger-plate-block', () => {
  const css = stripComments(read('src/local/menu-overrides.css'));
  // Every flat rule's selector, ignoring at-rules and stray declaration text.
  for (const match of css.matchAll(/([^{}]+)\{/g)) {
    const selector = match[1].trim().replace(/\s+/g, ' ');
    if (!selector || selector.startsWith('@')) continue;
    // Round 52: the preset popup is appended to document.body (outside the block), so its own
    // class-prefixed selectors are the allowed second scope.
    const orcaScoped = selector === '#orca-bridge-control' || selector.startsWith('#orca-bridge-control ');
    const orbitScoped = selector === '#orbit-control' || selector.startsWith('#orbit-control ');
    const chatScoped = selector === '#hermes-chat-control' || selector.startsWith('#hermes-chat-control ');
    const scoped = selector.includes('#anger-plate-block') || /^\.anger-plate-preset-(list|option|dot|text)\b/.test(selector) || orcaScoped || orbitScoped || chatScoped;
    assert.ok(
      scoped,
      lost(`menu-overrides.css 的选择器没有限定在本地功能作用域下：${selector}`),
    );
  }
  // The new editor's rules really are there (otherwise the loop above would pass vacuously).
  for (const needle of [
    '#anger-plate-block .anger-plate-line-main',
    '#anger-plate-block .plate-preset-chip',
    '.anger-plate-preset-list',
    '.anger-plate-preset-option.is-selected',
    '#anger-plate-block .anger-plate-icon-btn',
    '#anger-plate-block .anger-plate-content-actions',
  ]) {
    assert.ok(css.includes(needle), lost(`menu-overrides.css 里没有 ${needle}`));
  }
  // `src/style.css` is upstream's: no anger-plate rule may have been written there.
  assert.ok(
    !read('src/style.css').includes('anger-plate'),
    lost('src/style.css 里出现了 anger-plate 规则（必须留在 menu-overrides.css）'),
  );
});

test('the anger plate editor is bound from the local barrel, not from a deep local import', () => {
  const menuMain = read('src/menuMain.ts');
  const menuControls = read('src/local/angerPlateMenu.ts');
  assert.ok(
    menuMain.includes('attachSceneMenu(') && read('src/local/sceneMenu.ts').includes('attachAngerPlateMenu(host)'),
    lost('menuMain.ts 没有通过 scene wrapper 挂接本地字牌编辑器'),
  );
  assert.ok(menuControls.includes('initAngerPlateEditor'), lost('本地字牌模块没有初始化内容编辑器'));
  assert.ok(menuControls.includes('saveContent'), lost('本地字牌模块没有把保存接回 update_settings'));
  assert.ok(
    read('src/local/index.ts').includes("from './angerPlateEditor'"),
    lost('src/local/index.ts 没有导出 angerPlateEditor（menuMain 只能从 ./local 进）'),
  );
  assert.ok(
    !menuMain.includes("invoke('anger_plate_content'") && !menuMain.includes('invoke("anger_plate_content"'),
    lost('menuMain.ts 新增了字牌内容专用命令（应该复用 update_settings）'),
  );
  assert.ok(menuControls.includes('ANGER_PLATE_EDITOR_COPY'), lost('本地字牌模块没有用本地文案包'));
  assert.ok(
    !menuControls.includes('angerPlateEditorLabel('),
    lost('字牌编辑器的文案装配又回到 angerPlateMenu.ts（应留在 angerPlateMenuCopy.ts）'),
  );
  assert.ok(
    read('src/local/angerPlateMenuCopy.ts').includes('ANGER_PLATE_EDITOR_COPY'),
    lost('src/local/angerPlateMenuCopy.ts 里没有 ANGER_PLATE_EDITOR_COPY'),
  );
  for (const needle of ['setContentInFlight(true)', 'setContentInFlight(false)']) {
    assert.ok(menuControls.includes(needle), lost(`本地字牌模块的保存 in-flight 保护缺了 ${needle}`));
  }
  assert.ok(menuMain.includes('keepContent = angerPlateContentInFlight'), lost('menuMain.ts 推送时没有 keepContent 保护'));
});

test('Orca bot chat stays in local modules and never reads private bot state', () => {
  const hermes = stripComments(read('src-tauri/src/local/hermes_acp.rs'));
  const orca = stripComments(read('src-tauri/src/local/orca_bot_chat.rs'));
  assert.doesNotMatch(hermes, /scan_bots|bot\.json|orca_bots_dir/, lost('旧的 Hermes Bot 目录假冒身份链路回流了'));
  assert.doesNotMatch(orca, /bot\s+new-chat|new_chat|read_to_string\([^\n]*bot\.json/, lost('Orca 会话绕过公开 CLI 或调用了 new-chat'));
  assert.match(read('src-tauri/src/local/mod.rs'), /^pub mod orca_bot_chat;$/m);
  const lib = read('src-tauri/src/lib.rs');
  for (const command of ['local_chat_select_backend', 'local_orca_select_bot', 'local_orca_select_chat', 'local_orca_refresh', 'local_orca_open']) {
    assert.ok(lib.includes(`local::orca_bot_chat::${command},`), lost(`${command} 没有最小注册`));
  }
  assert.equal((lib.match(/LOCAL-FORK:/g) ?? []).length, 5, lost('lib.rs marker 预算变了'));
});
