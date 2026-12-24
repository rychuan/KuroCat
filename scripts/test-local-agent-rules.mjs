/**
 * 守 `scripts/agent-rules.mjs` 这张「owner 要求 → 门禁」表（第 48 轮；第 49 轮加固）。
 *
 *   node scripts/test-local-agent-rules.mjs
 *
 * 它不重新实现任何产品行为，只回答六个问题：
 *   1. 表本身是否完整（id 唯一、字段齐全、enforcedBy 合法）；
 *   2. evidence 是否够格当指纹（长度 ≥ 12、不是「纯数字 + 单位」、不是纯空白/标点）；
 *   3. 每条 `test` / `script` 引用的文件是否真实存在且可读，且**剥注释后**仍能找到 evidence
 *      —— 注释里的同一串字不算数（本仓库两次栽在「注释满足断言」上：桥插件、orca_jump）；
 *   4. `enforcedBy === 'test'` 的条目，指纹必须落在测试名或某条 `test(` 内部，不许命中文件头注释；
 *   5. 每条 `manual` 是否在 `LOCAL_AGENTS.md` 的「owner 决策点」小节里被明确声明
 *      （按小节文本区间判断，不 grep 整个文件）；
 *   6. 不存在「没有门禁却装作有」的空条目。
 *
 * 加新要求 = 在表里加一行；漏了会红。
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync, accessSync, constants as fsConstants } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { AGENT_RULES } from './agent-rules.mjs';
import { stripJsComments } from './strip-js-comments.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const exists = (rel) => existsSync(path.join(ROOT, rel));
const lost = (what) => `agent 规则表失守：${what}`;

const ENFORCEMENTS = new Set(['test', 'script', 'manual']);
const manualRules = AGENT_RULES.filter((rule) => rule.enforcedBy === 'manual');

/** 一条规则对某个 where 文件的指纹：evidenceByFile 优先，否则用统一的 evidence。 */
function evidenceFor(rule, rel) {
  if (rule.evidenceByFile) {
    assert.ok(
      Object.prototype.hasOwnProperty.call(rule.evidenceByFile, rel),
      lost(`${rule.id} 的 evidenceByFile 没有覆盖 where 里的 ${rel}`),
    );
    return rule.evidenceByFile[rel];
  }
  return rule.evidence;
}

/** 自动化条目（test/script）的全部 (文件, 指纹) 对。 */
function automatedPairs() {
  const pairs = [];
  for (const rule of AGENT_RULES) {
    if (rule.enforcedBy === 'manual') continue;
    for (const rel of rule.where) pairs.push({ rule, rel, evidence: evidenceFor(rule, rel) });
  }
  return pairs;
}

/**
 * 质量下限：指纹必须是一段「像断言代码」的串。
 *   - 长度 ≥ 12：`8.5px`、`sha256` 这类太泛，到处都能命中；
 *   - 不是「纯数字 + 单位」（`8.5px` / `22` / `1.18`）：那是数值不是断言；
 *   - 不是纯空白/标点：没有信息量。
 */
function assertEvidenceQuality(id, evidence) {
  assert.ok(typeof evidence === 'string', lost(`${id} 的 evidence 不是字符串`));
  assert.ok(evidence.length >= 12, lost(`${id} 的 evidence 太短（${evidence.length} < 12）：「${evidence}」——太泛的串到处都能命中，不算指纹`));
  assert.ok(
    !/^\d+(?:\.\d+)?[a-z%]*$/i.test(evidence.trim()),
    lost(`${id} 的 evidence 是「纯数字 + 单位」形态：「${evidence}」——那是数值不是断言`),
  );
  assert.ok(
    /[\p{L}\p{N}]/u.test(evidence),
    lost(`${id} 的 evidence 只由空白/标点构成：「${evidence}」`),
  );
}

/**
 * 剥注释后的源码里，找出所有顶层 `test(` 调用的文本区间（含测试名）。
 * 简化括号扫描：跳过字符串/模板串/注释里的括号与引号；这些测试文件没有嵌套 test(，够用。
 */
function testCallSpans(code) {
  const spans = [];
  const re = /\btest\s*\(/g;
  let m;
  while ((m = re.exec(code))) {
    let i = re.lastIndex; // 紧跟在开括号后
    let depth = 1;
    let quote = null;
    while (i < code.length && depth > 0) {
      const ch = code[i];
      if (quote) {
        if (ch === '\\') i += 1;
        else if (ch === quote) quote = null;
      } else if (ch === "'" || ch === '"' || ch === '`') {
        quote = ch;
      } else if (ch === '/' && code[i + 1] === '/') {
        while (i < code.length && code[i] !== '\n') i += 1;
      } else if (ch === '/' && code[i + 1] === '*') {
        i += 2;
        while (i + 1 < code.length && !(code[i] === '*' && code[i + 1] === '/')) i += 1;
        i += 1;
      } else if (ch === '(') depth += 1;
      else if (ch === ')') depth -= 1;
      i += 1;
    }
    spans.push([m.index, i]);
  }
  return spans;
}

test('agent rules: every row is complete and every id is unique', () => {
  assert.ok(Array.isArray(AGENT_RULES) && AGENT_RULES.length > 0, lost('AGENT_RULES 不是非空数组'));
  const seen = new Set();
  for (const rule of AGENT_RULES) {
    assert.ok(typeof rule.id === 'string' && rule.id.trim().length > 0, lost('有条目缺 id'));
    assert.ok(!seen.has(rule.id), lost(`id 重复：${rule.id}`));
    seen.add(rule.id);
    assert.ok(
      typeof rule.requirement === 'string' && rule.requirement.trim().length > 0,
      lost(`${rule.id} 缺 requirement`),
    );
    assert.ok(ENFORCEMENTS.has(rule.enforcedBy), lost(`${rule.id} 的 enforcedBy 是 ${rule.enforcedBy}（只允许 test|script|manual）`));
    assert.ok(Array.isArray(rule.where), lost(`${rule.id} 的 where 不是数组`));
    if (rule.enforcedBy !== 'manual') {
      assert.ok(rule.where.length > 0, lost(`${rule.id} 是 ${rule.enforcedBy} 却没有 where`));
      if (rule.evidenceByFile) {
        assert.deepEqual(
          Object.keys(rule.evidenceByFile).sort(),
          [...rule.where].sort(),
          lost(`${rule.id} 的 evidenceByFile 键与 where 不一致`),
        );
      } else {
        assert.ok(
          typeof rule.evidence === 'string' && rule.evidence.trim().length > 0,
          lost(`${rule.id} 是 ${rule.enforcedBy} 却没有 evidence 指纹`),
        );
      }
    }
  }
  assert.ok(seen.size === AGENT_RULES.length, lost('id 唯一性检查自己出错了'));
});

test('agent rules: every evidence meets the quality floor (length, not a bare number+unit, not punctuation)', () => {
  for (const { rule, evidence } of automatedPairs()) {
    assertEvidenceQuality(rule.id, evidence);
  }
  // 下限本身要能失败：这几个形态必须被拒。
  for (const bad of ['8.5px', '22', '1.18', 'sha256', '   ', '---', '………………']) {
    assert.throws(
      () => assertEvidenceQuality('self-check', bad),
      /evidence/,
      `质量下限没有拒掉「${bad}」`,
    );
  }
});

test('agent rules: every automated row points at a real readable file whose comment-stripped code still contains its evidence', () => {
  for (const { rule, rel, evidence } of automatedPairs()) {
    assert.ok(exists(rel), lost(`${rule.id} 引用的文件不存在：${rel}`));
    let source;
    try {
      accessSync(path.join(ROOT, rel), fsConstants.R_OK);
      source = read(rel);
    } catch (err) {
      assert.fail(lost(`${rule.id} 引用的文件读不了：${rel}（${err.message}）`));
    }
    // 注释里的同一串字不是断言：先剥 // 与块注释再找。
    const code = stripJsComments(source);
    assert.ok(
      code.includes(evidence),
      lost(`${rule.id} 的 evidence 在 ${rel} 剥注释后的代码里找不到了：「${evidence}」（断言被删/改松/改名，或只剩注释？）`),
    );
  }
});

test('agent rules: test-enforced evidence lands in a test name or inside a test( body, never in header prose', () => {
  for (const { rule, rel, evidence } of automatedPairs()) {
    if (rule.enforcedBy !== 'test') continue;
    const code = stripJsComments(read(rel));
    const at = code.indexOf(evidence);
    assert.ok(at >= 0, lost(`${rule.id} 的 evidence 在 ${rel} 里找不到（上一条应已红）`));
    const spans = testCallSpans(code);
    assert.ok(spans.length > 0, lost(`${rel} 里一条 test( 都没有，指纹落在哪里？`));
    const inside = spans.some(([start, end]) => at >= start && at < end);
    assert.ok(
      inside,
      lost(`${rule.id} 的 evidence 落在 ${rel} 的任何 test( 之外（文件头注释/散文不算门禁）：「${evidence}」`),
    );
  }
});

/**
 * Round 60 (gap 4): a fingerprint that is only a test NAME or a failure MESSAGE survives gutting
 * the test body — the string stays, the assertion is gone, and the table still says "enforced".
 * So every test-enforced evidence must BE an executable assertion: it starts with `assert.` and
 * the occurrence the table points at sits inside a test( body as code, not as a quoted string.
 * `script`-enforced rows are exempt: their evidence points at product-script source (an `if`
 * guard, a `spawn` call), which is the enforcement itself, not a test assertion.
 */
test('agent rules: test-enforced evidence is an executable assert. call, not a name or message string', () => {
  for (const { rule, rel, evidence } of automatedPairs()) {
    if (rule.enforcedBy !== 'test') continue;
    assert.ok(
      evidence.startsWith('assert.'),
      lost(`${rule.id} 的 evidence 不是以 assert. 开头的可执行断言（测试名/失败文案会被掏空绕过）：「${evidence}」`),
    );
    const code = stripJsComments(read(rel));
    const spans = testCallSpans(code);
    // Every occurrence inside a test( body must be code, not a string literal quoting the assert.
    // A gutted body that keeps the fingerprint as `const s = 'assert.equal(...'` fails here.
    const occurrences = [];
    let from = 0;
    for (;;) {
      const at = code.indexOf(evidence, from);
      if (at < 0) break;
      occurrences.push(at);
      from = at + 1;
    }
    const inBody = occurrences.filter((at) => spans.some(([s, e]) => at >= s && at < e));
    assert.ok(inBody.length > 0, lost(`${rule.id} 的 evidence 在 ${rel} 的 test( 体内找不到`));
    const asCode = inBody.some((at) => !insideStringLiteral(code, at));
    assert.ok(
      asCode,
      lost(`${rule.id} 的 evidence 在 ${rel} 里只以字符串字面量存在（掏空测试体只留指纹字符串不算门禁）`),
    );
  }
  // The shape check itself must reject the old weak forms.
  for (const bad of ["test('some test name'", "'a failure message string'", 'getComputedStyle(list).display']) {
    assert.ok(!bad.startsWith('assert.'), `形态自检失败：「${bad}」不该被当成可执行断言`);
  }
});

/**
 * True when position `at` sits inside a single/double-quoted string on its own line. Line-scoped
 * on purpose: a whole-file scan desyncs on the shared stripper's known edge (it eats `'//'`
 * string literals as comments), and these evidence fragments are single-line assert. calls.
 * Backticks are not tracked: a multi-line template could span the position, but no evidence
 * fragment lives inside one (the shape check already requires an `assert.` prefix).
 */
function insideStringLiteral(code, at) {
  const ls = code.lastIndexOf('\n', at - 1) + 1;
  let quote = null;
  for (let i = ls; i < at; i += 1) {
    const ch = code[i];
    if (quote) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = null;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    }
  }
  return quote !== null;
}

test('agent rules: every manual row is declared in the LOCAL_AGENTS.md owner-decision section', () => {
  const md = read('LOCAL_AGENTS.md');
  const start = md.indexOf('## 8. owner 决策点');
  assert.ok(start >= 0, lost('LOCAL_AGENTS.md 里没有「## 8. owner 决策点」小节'));
  const next = md.indexOf('\n## ', start + 1);
  const section = md.slice(start, next === -1 ? undefined : next);
  assert.ok(section.trim().length > 0, lost('「owner 决策点」小节是空的'));
  assert.ok(section.includes('不由 agent'), lost('「owner 决策点」没有写明这些不由 agent 决定'));
  for (const rule of manualRules) {
    assert.ok(
      section.includes(rule.id),
      lost(`manual 条目 ${rule.id} 没有出现在「owner 决策点」里（没有门禁的要求必须有人类决策点）`),
    );
  }
});

test('agent rules: no empty enforcement, and the table is documented where agents can read it', () => {
  for (const rule of AGENT_RULES) {
    assert.ok(rule.enforcedBy !== '', lost(`${rule.id} 的 enforcedBy 是空字符串`));
    if (rule.enforcedBy !== 'manual') {
      assert.notDeepEqual(rule.where, [], lost(`${rule.id} 不是 manual 却 where: []`));
    }
  }
  const md = read('LOCAL_AGENTS.md');
  const start = md.indexOf('## 7. owner 要求 → 门禁');
  assert.ok(start >= 0, lost('LOCAL_AGENTS.md 里没有「## 7. owner 要求 → 门禁」小节'));
  const next = md.indexOf('\n## ', start + 1);
  const section = md.slice(start, next === -1 ? undefined : next);
  for (const needle of ['scripts/agent-rules.mjs', 'scripts/test-local-agent-rules.mjs']) {
    assert.ok(section.includes(needle), lost(`「owner 要求 → 门禁」小节没有指向 ${needle}`));
  }
});
test('agent playbook: AGENTS.override.md is short, names the four docs and the hard rules', () => {
  assert.ok(exists('AGENTS.override.md'), lost('AGENTS.override.md 不存在（Trae 不会自动注入硬规矩）'));
  const raw = read('AGENTS.override.md');
  const lines = raw.replace(/\n$/, '').split('\n').length;
  assert.ok(lines <= 60, lost(`AGENTS.override.md 有 ${lines} 行（上限 60；每轮自动注入，越短越好）`));
  const pointersStart = raw.indexOf('## 指针');
  assert.ok(pointersStart >= 0, lost('AGENTS.override.md 没有「## 指针」小节'));
  const pointers = raw.slice(pointersStart);
  for (const doc of ['LOCAL_FORK.md', 'LOCAL_GOTCHAS.md', 'LOCAL_AGENTS.md', 'AUDIT-local-fork']) {
    assert.ok(pointers.includes(doc), lost(`AGENTS.override.md 的「指针」小节没有指向 ${doc}`));
  }
  assert.match(raw, /单一写者/, lost('AGENTS.override.md 没有「单一写者」'));
  assert.match(raw, /反向验证/, lost('AGENTS.override.md 没有「反向验证」'));
  // Round 59 (gap 8): the budget must be the number ON THE LOCAL-FORK marker rule's own line,
  // in the「保持 **22**」shape — not any stray 22 elsewhere (a date, a comment, a parenthetical
  // "旧预算 22" used to satisfy /22/). Same line only ([^\n]) so a later line cannot pair either.
  assert.match(
    raw,
    /LOCAL-FORK[^\n]*保持\s*\*\*22\*\*/,
    lost('AGENTS.override.md 的 LOCAL-FORK 标记预算不是「保持 **22**」（数字被改或只剩杂散 22）'),
  );
});

test('agent playbook: LOCAL_GOTCHAS.md has the A–F sections and the scar keywords', () => {
  assert.ok(exists('LOCAL_GOTCHAS.md'), lost('LOCAL_GOTCHAS.md 不存在（踩过的坑又只能靠记忆）'));
  const gotchas = read('LOCAL_GOTCHAS.md');
  for (const section of ['## A.', '## B.', '## C.', '## D.', '## E.', '## F.']) {
    assert.ok(gotchas.includes(section), lost(`LOCAL_GOTCHAS.md 缺少 ${section} 小节`));
  }
  for (const keyword of ['bundle_dmg', 'sort -V', 'LC_CTYPE', '剥注释', 'document.body', '共享 chunk']) {
    assert.ok(gotchas.includes(keyword), lost(`LOCAL_GOTCHAS.md 缺少关键词「${keyword}」（真实踩过的坑被删了？）`));
  }
});

test('agent playbook: LOCAL_FORK stays compact and round history is archived', () => {
  const raw = read('LOCAL_FORK.md');
  const lines = raw.replace(/\n$/, '').split('\n').length;
  const bytes = Buffer.byteLength(raw, 'utf8');
  assert.ok(lines <= 200, lost(`LOCAL_FORK.md 有 ${lines} 行（上限 200）；过程记录应移入归档`));
  assert.ok(bytes <= 16000, lost(`LOCAL_FORK.md 有 ${bytes} 字节（上限 16000）；过程记录应移入归档`));
  assert.ok(exists('LOCAL_FORK_HISTORY.md'), lost('LOCAL_FORK_HISTORY.md 不存在'));
  const firstLine = read('LOCAL_FORK_HISTORY.md').split('\n', 1)[0];
  assert.ok(firstLine.includes('归档'), lost('历史文件首行没有说明它是归档'));
  assert.ok(firstLine.includes('默认不需要阅读'), lost('历史文件首行没有说明默认不需要阅读'));
});
