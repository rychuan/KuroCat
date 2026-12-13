/**
 * Locks the full-body rage gag added for the 「升级了一下键盘猫」 replica.
 *
 *   node --test scripts/test-local-rage-fx.mjs
 *
 * Two halves, like the other local tests:
 *   1. the pure level rules / constant tables (`rageFx.ts` is safely importable from Node);
 *   2. the wiring checks — the engine still calls `stepRageFx(...)` once, through the barrel, from
 *      the frame that already feeds the anger plate, and the module carries no video assets.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  RAGE_FX_BURST,
  RAGE_FX_FLAME_SLOTS,
  RAGE_FX_LEVELS,
  RAGE_FX_SOUND,
  RAGE_FX_TEXT,
  RAGE_FX_TIMING,
  rageIntensity,
  rageLevelAt,
  rageLevelLabel,
} from '../src/local/rageFx.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

// ------------------------------------------------------------------------------------------------
// Level rules
// ------------------------------------------------------------------------------------------------

test('the tiers tick up with the outburst age', () => {
  assert.equal(rageLevelAt(0, 0), 1);
  assert.equal(rageLevelAt(RAGE_FX_TIMING.level2AtSec - 0.01, 0), 1);
  assert.equal(rageLevelAt(RAGE_FX_TIMING.level2AtSec, 0), 2);
  assert.equal(rageLevelAt(RAGE_FX_TIMING.level3AtSec - 0.01, 0), 2);
  assert.equal(rageLevelAt(RAGE_FX_TIMING.level3AtSec, 0), 3);
  assert.equal(rageLevelAt(99, 0), 3, 'the tier never falls back down inside one outburst');
});

test('a hard poke can open at LV:2 or LV:3', () => {
  assert.equal(rageLevelAt(0, 0.69), 1);
  assert.equal(rageLevelAt(0, 0.7), 2);
  assert.equal(rageLevelAt(0, 0.91), 2);
  assert.equal(rageLevelAt(0, 0.92), 3);
  // Anger only promotes, never demotes: age still wins.
  assert.equal(rageLevelAt(RAGE_FX_TIMING.level3AtSec, 0.2), 3);
});

test('the badge reads exactly like the clip', () => {
  assert.equal(rageLevelLabel(1), 'LV:1');
  assert.equal(rageLevelLabel(2), 'LV:2');
  assert.equal(rageLevelLabel(3), 'LV:3 MAX');
  assert.equal(RAGE_FX_LEVELS[1].label, 'LV:1');
  assert.equal(RAGE_FX_LEVELS[2].label, 'LV:2');
  assert.equal(RAGE_FX_LEVELS[3].label, 'LV:3 MAX');
});

test('every tier escalates the spectacle', () => {
  const tiers = [1, 2, 3].map((n) => RAGE_FX_LEVELS[n]);
  for (let i = 1; i < tiers.length; i += 1) {
    const prev = tiers[i - 1];
    const cur = tiers[i];
    for (const key of [
      'flameCount',
      'flameHeight',
      'flameOpacity',
      'catGlowScale',
      'catGlowOpacity',
      'boardGlowOpacity',
      'boltCount',
      'boltOpacity',
      'burstScale',
      'burstOpacity',
      'emberCount',
      'wordScale',
      'screenGlowOpacity',
      'flashStrength',
      'badgeScale',
      'shakeAmp',
      'shakeRoll',
      'textOpacity',
    ]) {
      assert.ok(cur[key] >= prev[key], `${key} 在 LV:${i + 1} 反而变小了`);
    }
  }
  assert.ok(RAGE_FX_LEVELS[3].shakeAmp > RAGE_FX_LEVELS[1].shakeAmp * 3, 'MAX 的镜头震动要明显更狠');
  assert.equal(RAGE_FX_LEVELS[1].boltCount, 0, 'LV:1 还没有闪电');
  assert.ok(RAGE_FX_LEVELS[1].burstOpacity <= 0.1, 'LV:1 只有极淡的星爆底子');
  assert.ok(RAGE_FX_LEVELS[3].burstOpacity >= RAGE_FX_LEVELS[2].burstOpacity * 1.5, 'MAX 的星爆要压过 LV:2');
  assert.equal(RAGE_FX_LEVELS[3].flameCount, RAGE_FX_FLAME_SLOTS, 'MAX 用满所有火苗槽位');
});

test('the four shout words from the clip are the ones baked', () => {
  assert.deepEqual(RAGE_FX_TEXT, {
    chant: 'ゴゴゴゴ',
    spark: 'バチバチ!!',
    ring: 'キィィン!!',
    limit: '極・限界突破!!',
  });
});

test('the MAX burst keeps the note\'s order: form → blast → dissolve → rest', () => {
  const B = RAGE_FX_BURST;
  assert.ok(B.formSec > 0, '球体没有成形时间');
  assert.ok(B.blastAtSec >= 0 && B.blastAtSec < B.formSec, '火花必须在球体成形前后立刻炸开');
  assert.ok(B.dissolveAtSec > B.blastAtSec + 0.5, '球体在火花还没走完时就开始溶解');
  assert.ok(B.dissolveAtSec + B.dissolveSec < B.periodSec, '周期结束时必须留出安静的空档');
  assert.ok(B.sparkCount >= 12 && B.particleCount >= 6 && B.smokeCount >= 6, '粒子/烟雾数量太少');
  assert.ok(B.ballSize > 0.5, '爆点球太小，看不出是爆点');
});

test('intensity fades in with cross and age', () => {
  assert.equal(rageIntensity(0, 0), 0);
  assert.equal(rageIntensity(0.5, 0), 0, 'the rig does not pop on the very first frame');
  assert.equal(rageIntensity(1, RAGE_FX_TIMING.rampSec), 1);
  assert.equal(rageIntensity(0.5, 10), 0.5);
  // Out-of-range inputs clamp instead of leaking into opacity.
  assert.equal(rageIntensity(-1, 10), 0);
  assert.equal(rageIntensity(3, 10), 1);
  assert.equal(rageIntensity(1, -4), 0);
});

// ------------------------------------------------------------------------------------------------
// Wiring
// ------------------------------------------------------------------------------------------------

test('the engine wires the rig through the barrel, once, inside the screen-effects frame', () => {
  const engine = read('src/catEngine3d.ts');
  const calls = engine.match(/stepRageFx\(/g) ?? [];
  assert.equal(calls.length, 1, `catEngine3d.ts 里 stepRageFx 调用了 ${calls.length} 次（应为 1）`);
  assert.match(engine, /stepRageFx[^]*from '\.\/local'/, '没有从 ./local barrel 取 stepRageFx');
  assert.ok(!/from '\.\/local\/rageFx'/.test(engine), '热文件不许深引 src/local/rageFx.ts');

  const start = engine.indexOf('private updateScreenEffects');
  const end = engine.indexOf('private updateTransientFx');
  assert.ok(start > 0 && end > start, '找不到 updateScreenEffects');
  const body = engine.slice(start, end);
  assert.ok(body.includes('stepRageFx('), 'stepRageFx 不在每帧的 updateScreenEffects 里');
  for (const arg of ['this.desk.boardGroup', 'this.headMount', 'this.annoy', 't - this.crossSince']) {
    assert.ok(body.includes(arg), `调用点缺少 ${arg}`);
  }
  assert.ok(
    body.includes('!this.privacyMode') && body.includes('!this.asleep') && body.includes('this.scruffAmt'),
    '隐私 / 睡觉 / 被拎起来时没有关掉特效',
  );
});

test('the barrel exports the module', () => {
  const barrel = read('src/local/index.ts');
  for (const symbol of ['stepRageFx', 'rageLevelAt', 'RAGE_FX_LEVELS', 'RAGE_FX_TEXT']) {
    assert.ok(barrel.includes(symbol), `src/local/index.ts 不再导出 ${symbol}`);
  }
});

test('the module stays procedural: no video frame, no embedded asset, no top-level three import', () => {
  const src = read('src/local/rageFx.ts');
  assert.ok(!/\.(mp4|webm|mov|gif|png|jpe?g)\b/i.test(src), 'rageFx.ts 里出现了外部素材路径');
  assert.ok(src.length < 60_000, 'rageFx.ts 突然变大，像是塞进了 base64 素材');
  assert.match(src, /import type \* as THREE from 'three'/, 'three 必须是 type-only import');
  assert.ok(!/^import \* as THREE/m.test(src), '运行期 import three 会把引擎拖进菜单/OBS bundle');
  assert.ok(!/LOCAL-FORK:/.test(src), '我们自己的目录里不许出现 LOCAL-FORK: 标记');
});

test('the rumble stays quiet and can be switched off', () => {
  assert.equal(RAGE_FX_SOUND.enabled, true);
  assert.ok(RAGE_FX_SOUND.masterVolume > 0 && RAGE_FX_SOUND.masterVolume <= 0.08, '音量要低');
});
