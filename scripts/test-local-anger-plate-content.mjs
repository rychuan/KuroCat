/**
 * Locks the anger plate's single default source (plan-01 task A).
 *
 *   node scripts/test-local-anger-plate-content.mjs
 *
 * The pre-move constants are copied here **on purpose**: this file is the witness that the move into
 * `src/local/angerPlateContent.ts` did not change a single text or colour. If the module and this
 * snapshot disagree, the default look would drift for every user who never edited the plate.
 *
 * See `LOCAL_FORK.md` #23 and `/tmp/kurocat-plan/plan-01-anger-plate-config.md` §2.3.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

const content = await import('../src/local/angerPlateContent.ts');
const plate = await import('../src/local/angerPlate.ts');

/** The five lines as they were written in `strings.ts` before round 40. */
const EXPECTED_TEXTS = {
  'zh-CN': ['極・限界突破!!', '激・逆鱗爆発!!', '怒・限界超過!!', '激・瞬間沸騰!!', '怒・我慢限界!!'],
  'zh-TW': ['極・限界突破!!', '激・逆鱗爆発!!', '怒・限界超過!!', '激・瞬間沸騰!!', '怒・我慢限界!!'],
  'ja-JP': ['極・限界突破!!', '激・逆鱗爆発!!', '怒・限界超過!!', '激・瞬間沸騰!!', '怒・我慢限界!!'],
  'en-US': ['LIMIT BREAK!!', 'HAD ENOUGH!!', 'TEMPER LOST!!', 'I HAVE HAD IT!!', 'DO NOT MASH!!!'],
};
const LOCALES = Object.keys(EXPECTED_TEXTS);

/** The five tints as they were written in `angerPlate.ts` before round 40 (edge was shared there). */
const EXPECTED_TINTS = [
  { glow: '#D946EF', hardEdge: '#7C3AED', extrudeFrom: '#160628', extrudeTo: '#3B0764', fillSolid: '#FFFFFF' },
  { glow: '#F43F5E', hardEdge: '#BE123C', extrudeFrom: '#1F0308', extrudeTo: '#881337', fillSolid: '#FF7B7B' },
  { glow: '#F59E0B', hardEdge: '#EA580C', extrudeFrom: '#231000', extrudeTo: '#7C2D12', fillSolid: '#FFE45C' },
  { glow: '#22C55E', hardEdge: '#15803D', extrudeFrom: '#02170C', extrudeTo: '#14532D', fillSolid: '#7CF0B8' },
  { glow: '#38BDF8', hardEdge: '#2563EB', extrudeFrom: '#020A1A', extrudeTo: '#1E3A8A', fillSolid: '#86D9FF' },
];
const EXPECTED_EDGE = '#1B0833';

/** The old expansion rule: row N = text[N], tint[N % 5], shared edge. */
const expectedLine = (text, index) => ({ text, ...EXPECTED_TINTS[index % 5], edge: EXPECTED_EDGE });

test('anger content: the moved defaults are field-for-field the pre-move constants', () => {
  assert.deepEqual(content.ANGER_PLATE_TINTS, EXPECTED_TINTS, '五套配色搬移后有漂移');
  assert.equal(content.ANGER_PLATE_EDGE, EXPECTED_EDGE, '共享深描边搬移后有漂移');
  assert.deepEqual(
    content.ANGER_PLATE_TEXT_LOCALES,
    LOCALES,
    '显式文案目录从四个变成了别的数量',
  );

  for (const locale of LOCALES) {
    assert.deepEqual(content.ANGER_PLATE_TEXTS[locale], EXPECTED_TEXTS[locale], `${locale} 的默认文案漂移`);
    assert.deepEqual(
      content.angerPlateDefaultLines(locale),
      EXPECTED_TEXTS[locale].map(expectedLine),
      `${locale} 的默认行（文案 + 五色 + edge）与搬移前不逐字段相等`,
    );
  }

  // The plate's public surface still carries the same values: existing callers/tests do not change.
  assert.deepEqual(plate.ANGER_PLATE_TINTS, EXPECTED_TINTS, 'angerPlate.ts 的 re-export 漂移');
  assert.equal(plate.ANGER_PLATE_PALETTE.edge, EXPECTED_EDGE, 'palette.edge 没有接到新模块');
  assert.equal(plate.ANGER_PLATE_PALETTE.glow, '#D946EF');
  assert.equal(plate.ANGER_PLATE_PALETTE.hardEdge, '#7C3AED');
  assert.equal(plate.ANGER_PLATE_PALETTE.extrudeFrom, '#160628');
  assert.equal(plate.ANGER_PLATE_PALETTE.extrudeTo, '#3B0764');
  assert.equal(plate.ANGER_PLATE_PALETTE.fillSolid, '#FFFFFF');
});

test('anger content: rows 6–8 cycle the five shipped tints and invent no colour', () => {
  const texts = ['A1', 'A2', 'A3', 'A4', 'A5', 'B6', 'B7', 'B8'];
  const rows = content.expandAngerPlateLines(texts);
  assert.equal(rows.length, 8);
  assert.equal(content.ANGER_PLATE_TINTS.length, 5, '颜色仍然只有五套');

  const shipped = new Set([EXPECTED_EDGE, ...EXPECTED_TINTS.flatMap((tint) => Object.values(tint))]);
  const tintOf = (row) => ({
    glow: row.glow,
    hardEdge: row.hardEdge,
    extrudeFrom: row.extrudeFrom,
    extrudeTo: row.extrudeTo,
    fillSolid: row.fillSolid,
  });
  for (const [index, row] of rows.entries()) {
    assert.deepEqual(tintOf(row), EXPECTED_TINTS[index % 5], `第 ${index + 1} 行没有按 index % 5 取色`);
    assert.equal(row.edge, EXPECTED_EDGE, `第 ${index + 1} 行的 edge 不是共享值`);
    for (const key of content.ANGER_PLATE_COLOR_KEYS) {
      assert.ok(shipped.has(row[key]), `第 ${index + 1} 行的 ${key}=${row[key]} 是新发明的颜色`);
    }
    // The old path and the new row agree for every position, including 6–8.
    const old = plate.platePalette(index);
    assert.equal(row.fillSolid, old.fillSolid);
    assert.equal(row.glow, old.glow);
    assert.equal(row.hardEdge, old.hardEdge);
    assert.equal(row.extrudeFrom, old.extrudeFrom);
    assert.equal(row.extrudeTo, old.extrudeTo);
  }

  // `expandAngerPlateLines` stops at the pool ceiling the config model shares.
  assert.equal(content.expandAngerPlateLines([...texts, 'B9']).length, 8);
});

test('anger content: locale fallback is unchanged (zh-* → zh-CN, everything else → en-US)', () => {
  for (const locale of LOCALES) {
    assert.deepEqual(content.angerPlateDefaultTexts(locale), EXPECTED_TEXTS[locale]);
  }
  for (const zh of ['zh-HK', 'zh-Hans', 'zh-hant', 'zh']) {
    assert.deepEqual(content.angerPlateDefaultTexts(zh), EXPECTED_TEXTS['zh-CN'], `${zh} 没有回落到 zh-CN`);
  }
  for (const other of ['ko-KR', 'de-DE', 'es-ES', 'pt-BR', 'ru-RU', 'fr-FR']) {
    assert.deepEqual(content.angerPlateDefaultTexts(other), EXPECTED_TEXTS['en-US'], `${other} 没有回落到 en-US`);
  }
});

test('anger content: strings.ts still hands the same text to the plate through the real module graph', async () => {
  const { createServer } = await import('vite');
  const vite = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, ws: false },
  });
  try {
    const strings = await vite.ssrLoadModule('/src/local/strings.ts');
    // A fresh process has its rotation cursor at 0, so the first line is the one to compare.
    assert.equal(strings.angerPlateText('en-US'), EXPECTED_TEXTS['en-US'][0]);
    assert.equal(strings.angerPlateText('zh-CN'), EXPECTED_TEXTS['zh-CN'][0]);
    assert.equal(strings.angerPlateText('zh-HK'), EXPECTED_TEXTS['zh-CN'][0], 'zh-* 回落变了');
    assert.equal(strings.angerPlateText('ko-KR'), EXPECTED_TEXTS['en-US'][0], '其他语言回落变了');
  } finally {
    await vite.close();
  }
});

test('anger content: resolveAngerPlateLines applies the 3–8 / text / colour contract', () => {
  const defaults = content.angerPlateDefaultLines('en-US');

  assert.deepEqual(content.resolveAngerPlateLines('en-US', null), defaults);
  assert.deepEqual(content.resolveAngerPlateLines('en-US', []), defaults);

  // Count outside 3–8 rejects the whole locale.
  assert.deepEqual(content.resolveAngerPlateLines('en-US', defaults.slice(0, 2)), defaults, '2 行没有整组回落');
  const nine = [...defaults, ...defaults, ...defaults].slice(0, 9);
  assert.deepEqual(content.resolveAngerPlateLines('en-US', nine), defaults, '9 行没有整组回落');

  // Valid custom rows survive, including custom colours.
  const custom = defaults.map((line, index) => ({ ...line, text: `CUSTOM ${index}`, fillSolid: '#101010' }));
  const resolved = content.resolveAngerPlateLines('en-US', custom);
  assert.deepEqual(resolved.map((line) => line.text), custom.map((line) => line.text));
  assert.equal(resolved[0].fillSolid, '#101010', '合法自定义颜色被丢掉了');
  assert.equal(resolved[0].edge, EXPECTED_EDGE);

  // A bad colour repairs only that row, to the default row at the same position.
  const badColour = custom.map((line) => ({ ...line }));
  badColour[1].glow = 'nope';
  const repaired = content.resolveAngerPlateLines('en-US', badColour);
  assert.deepEqual(repaired[1], defaults[1], '非法 HEX 的那一行没有整行回落默认');
  assert.equal(repaired[0].fillSolid, '#101010', '坏行连累了别的行');

  // A bad text rejects the whole override (there is no default sentence at arbitrary positions).
  const badText = custom.map((line) => ({ ...line }));
  badText[2].text = '字'.repeat(17);
  assert.deepEqual(content.resolveAngerPlateLines('en-US', badText), defaults, '17 码位没有拒绝整组');

  // Duplicate text is allowed by design (the report documents the pool-key caveat for task B).
  const duplicate = custom.map((line) => ({ ...line }));
  duplicate[1].text = duplicate[0].text;
  assert.equal(content.resolveAngerPlateLines('en-US', duplicate)[1].text, duplicate[0].text);

  // 16 code points pass, 17 do not; trimming happens before the count.
  assert.equal(content.checkAngerPlateText('字'.repeat(16)).ok, true);
  assert.equal(content.checkAngerPlateText('字'.repeat(17)).reason, 'too-long');
  assert.equal(content.checkAngerPlateText('   ').reason, 'empty');
  assert.equal(content.checkAngerPlateText('a\nb').reason, 'control');
});

test('anger content: the module has no dependency on the plate or on strings', () => {
  const source = read('src/local/angerPlateContent.ts');
  assert.doesNotMatch(source, /from '\.\/angerPlate(\.ts)?'/, 'angerPlateContent.ts import 了 angerPlate');
  assert.doesNotMatch(source, /from '\.\/strings(\.ts)?'/, 'angerPlateContent.ts import 了 strings');
});
