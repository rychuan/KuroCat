/**
 * 守 `scripts/agent-rules.mjs` 这张「owner 要求 → 门禁」表（第 48 轮）。
 *
 *   node scripts/test-local-agent-rules.mjs
 *
 * 它不重新实现任何产品行为，只回答四个问题：
 *   1. 表本身是否完整（id 唯一、字段齐全、enforcedBy 合法）；
 *   2. 每条 `test` / `script` 引用的文件是否真实存在，且文件里仍能找到 `evidence` 指纹
 *      —— 有人改名、删条目、或把断言改松，这条就红；
 *   3. 每条 `manual` 是否在 `LOCAL_AGENTS.md` 的「owner 决策点」小节里被明确声明
 *      （按小节文本区间判断，不 grep 整个文件）；
 *   4. 不存在「没有门禁却装作有」的空条目。
 *
 * 加新要求 = 在表里加一行；漏了会红。
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { AGENT_RULES } from './agent-rules.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const exists = (rel) => existsSync(path.join(ROOT, rel));
const lost = (what) => `agent 规则表失守：${what}`;

const ENFORCEMENTS = new Set(['test', 'script', 'manual']);
const manualRules = AGENT_RULES.filter((rule) => rule.enforcedBy === 'manual');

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
      assert.ok(
        typeof rule.evidence === 'string' && rule.evidence.trim().length > 0,
        lost(`${rule.id} 是 ${rule.enforcedBy} 却没有 evidence 指纹`),
      );
    }
  }
  assert.ok(seen.size === AGENT_RULES.length, lost('id 唯一性检查自己出错了'));
});

test('agent rules: every automated row points at a real file that still contains its evidence', () => {
  for (const rule of AGENT_RULES) {
    if (rule.enforcedBy === 'manual') continue;
    for (const rel of rule.where) {
      assert.ok(exists(rel), lost(`${rule.id} 引用的文件不存在：${rel}`));
      const source = read(rel);
      assert.ok(
        source.includes(rule.evidence),
        lost(`${rule.id} 的 evidence 在 ${rel} 里找不到了：「${rule.evidence}」（断言被删/改松/改名？）`),
      );
    }
  }
});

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
