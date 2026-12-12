/**
 * Locks the anger plate editor's draft model (round 42).
 *
 *   node scripts/test-local-anger-plate-editor.mjs
 *
 * No DOM here: the merge that must not lose another language's rows, the default/restore rows, and
 * the 3–8 / 16-code-point / #RRGGBB validation are pure. The menu's markup and bindings are locked
 * in `scripts/test-local-customizations.mjs`.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

const editor = await import('../src/local/angerPlateEditor.ts');
const content = await import('../src/local/angerPlateContent.ts');

const empty = { version: 1, linesByLocale: {} };

test('anger editor: saving one locale keeps every other locale row intact (no shallow merge)', () => {
  const en = content.angerPlateDefaultLines('en-US').map((line) => ({ ...line }));
  const ja = content.angerPlateDefaultLines('ja-JP').map((line) => ({ ...line }));
  const current = { version: 1, linesByLocale: { 'en-US': en, 'ja-JP': ja } };
  const editedEn = en.map((line, index) => ({ ...line, text: `EN ${index}!!`, fillSolid: '#101010' }));

  const merged = editor.mergeLocaleDraft(current, 'en-US', editedEn);
  assert.deepEqual(merged.linesByLocale['ja-JP'], ja, '保存 en-US 时把 ja-JP 的行丢了或改了');
  assert.equal(merged.linesByLocale['en-US'].length, en.length);
  assert.equal(merged.linesByLocale['en-US'][0].text, 'EN 0!!');
  assert.equal(merged.linesByLocale['en-US'][0].fillSolid, '#101010');
  assert.equal(merged.version, 1);
  // The input object is not mutated: the caller may still be showing it.
  assert.deepEqual(current.linesByLocale['en-US'], en, 'mergeLocaleDraft 改动了传入的 content');

  // Saving a third locale adds it without disturbing the other two.
  const added = editor.mergeLocaleDraft(merged, 'ko-KR', content.angerPlateDefaultLines('en-US'));
  assert.deepEqual(added.linesByLocale['ja-JP'], ja);
  assert.deepEqual(added.linesByLocale['en-US'], merged.linesByLocale['en-US']);
  assert.equal(added.linesByLocale['ko-KR'].length, 5);
});

test('anger editor: the saved draft is trimmed before it reaches the settings block', () => {
  const rows = content.angerPlateDefaultLines('en-US').map((line, index) => ({ ...line, text: `  spaced ${index}  ` }));
  const merged = editor.mergeLocaleDraft(empty, 'en-US', rows);
  assert.deepEqual(
    merged.linesByLocale['en-US'].map((line) => line.text),
    rows.map((_, index) => `spaced ${index}`),
  );
});

test('anger editor: drafts start from the override, the defaults, or the locale fallback', () => {
  for (const locale of ['zh-CN', 'zh-TW', 'ja-JP', 'en-US']) {
    assert.deepEqual(
      editor.draftForLocale(empty, locale),
      content.angerPlateDefaultLines(locale),
      `${locale} 的初始草稿不是默认行`,
    );
  }
  // No catalogue of its own: English defaults, but the locale key is still the one being edited.
  assert.deepEqual(editor.draftForLocale(empty, 'ko-KR'), content.angerPlateDefaultLines('en-US'));

  const edited = content.angerPlateDefaultLines('en-US').map((line, index) => ({ ...line, text: `OWN ${index}!!` }));
  const withOverride = { version: 1, linesByLocale: { 'en-US': edited } };
  assert.deepEqual(
    editor.draftForLocale(withOverride, 'en-US').map((line) => line.text),
    edited.map((line) => line.text),
  );
  // Another locale is untouched by that override.
  assert.deepEqual(editor.draftForLocale(withOverride, 'zh-CN'), content.angerPlateDefaultLines('zh-CN'));
});

test('anger editor: restoring drops every override back to the default source', () => {
  assert.deepEqual(editor.restoredAngerPlateContent(), { version: 1, linesByLocale: {} });
  for (const locale of ['zh-CN', 'en-US', 'ko-KR']) {
    assert.deepEqual(
      editor.draftForLocale(editor.restoredAngerPlateContent(), locale),
      content.angerPlateDefaultLines(locale),
      `${locale} 还原后不是默认行（文案 + 六色）`,
    );
  }
});

test('anger editor: validation is the 3–8 / 16-code-point / #RRGGBB contract, and duplicates are allowed', () => {
  const good = editor.draftForLocale(empty, 'en-US');
  assert.deepEqual(editor.validateAngerPlateDraft(good), []);

  assert.deepEqual(editor.validateAngerPlateDraft(good.slice(0, 2)), [{ kind: 'count', count: 2 }]);
  assert.deepEqual(editor.validateAngerPlateDraft([...good, ...good.slice(0, 4)]), [{ kind: 'count', count: 9 }]);

  const long = good.map((line) => ({ ...line }));
  long[2].text = '字'.repeat(17);
  assert.deepEqual(editor.validateAngerPlateDraft(long), [{ kind: 'text', index: 2, reason: 'too-long' }]);

  const blank = good.map((line) => ({ ...line }));
  blank[1].text = '   ';
  assert.deepEqual(editor.validateAngerPlateDraft(blank), [{ kind: 'text', index: 1, reason: 'empty' }]);

  const control = good.map((line) => ({ ...line }));
  control[0].text = 'a\nb';
  assert.deepEqual(editor.validateAngerPlateDraft(control), [{ kind: 'text', index: 0, reason: 'control' }]);

  const badColor = good.map((line) => ({ ...line }));
  badColor[3].glow = 'nope';
  assert.deepEqual(editor.validateAngerPlateDraft(badColor), [{ kind: 'color', index: 3, field: 'glow' }]);

  const duplicate = good.map((line) => ({ ...line }));
  duplicate[1].text = duplicate[0].text;
  assert.deepEqual(editor.validateAngerPlateDraft(duplicate), [], '重复文案被当成错误了（设计允许）');

  // 16 code points pass; 17 do not — code points, not UTF-16 units.
  const sixteen = good.map((line) => ({ ...line }));
  sixteen[0].text = '字'.repeat(16);
  assert.deepEqual(editor.validateAngerPlateDraft(sixteen), []);
});
