/**
 * LOCAL FORK CUSTOMIZATIONS — this file is OURS, not upstream's.
 *
 * The full-body rage gag, modelled on the Xiaohongshu clip 「升级了一下键盘猫」: while the cat is
 * annoyed it now levels up in place — LV:1 → LV:2 → LV:3 MAX — with procedural fire, a glowing
 * keyboard, manga crackle bolts, the four shout words (ゴゴゴゴ / バチバチ!! / キィィン!! /
 * 極・限界突破!!), a starburst behind the head and a camera kick that grows with the level.
 * Round 43 re-keys the fire from two more clips: 「用代码画出温暖的火焰」 supplies the multi-colour
 * fluid flame (white-hot base → yellow → orange → red → magenta tip, with a cool violet foot), and
 * 「火爆点方法论」 supplies the MAX「爆点」 ball — a dark body carved with glowing arcs that throws a
 * shockwave, sparks, big/small embers and smoke before it dissolves. Everything is procedural canvas
 * + three.js primitives: no video frame is shipped.
 *
 * Like the anger plate, `three` is only `import type`d and the namespace is injected by the engine,
 * so the game bundle, the menus and `scripts/test-*.mjs` can all load this module without pulling
 * the renderer in. The pure helpers (`rageLevelAt`, `rageLevelLabel`, `rageIntensity`, the constant
 * tables) are what the tests pin; the rig is built lazily on the first loud frame and reused.
 *
 * The engine feeds it the grumpy block's own signals (`cross`, `annoy`, `crossSince`), so this
 * feature has no clock of its own and cannot disagree with the anger plate about when the cat is
 * cross. Level thresholds are age-based on purpose: an outburst starts around the anger threshold
 * and *decays*, so an anger-based level would only ever tick down.
 */

import type * as THREE from 'three';

type ThreeNamespace = typeof THREE;

export type RageLevel = 1 | 2 | 3;

/** Pure timing rules. Changing these moves every level boundary of the gag. */
export const RAGE_FX_TIMING = {
  /** Age since `crossSince` at which LV:2 takes over. */
  level2AtSec: 0.7,
  /** Age since `crossSince` at which LV:3 MAX takes over. */
  level3AtSec: 1.8,
  /** Fade-in of the whole rig after the cat flips. */
  rampSec: 0.28,
  /** Lightning is re-jagged this often; 18 Hz reads as crackle rather than strobing. */
  boltRefreshSec: 0.055,
} as const;

/** Shout words. The first three are the clip's; the last is the plate line's own shout. */
export const RAGE_FX_TEXT = {
  chant: 'ゴゴゴゴ',
  spark: 'バチバチ!!',
  ring: 'キィィン!!',
  limit: '極・限界突破!!',
} as const;

export interface RageLevelLook {
  /** Badge text. */
  label: string;
  /** Flame sprites visible at this level (max `RAGE_FX_FLAME_SLOTS`). */
  flameCount: number;
  /** Tallest flame, in world units before flicker. */
  flameHeight: number;
  /** Flame width as a fraction of its height. */
  flameWidth: number;
  flameOpacity: number;
  /** Radial glow behind the cat. */
  catGlowScale: number;
  catGlowOpacity: number;
  /** Additive puddle on the keyboard's top face. */
  boardGlowOpacity: number;
  /** Jagged lightning bolts (max `RAGE_FX_BOLT_SLOTS`). */
  boltCount: number;
  boltOpacity: number;
  /** Manga focus-line burst behind the head. */
  burstScale: number;
  burstOpacity: number;
  /** Rising embers (max `RAGE_FX_EMBER_SLOTS`). */
  emberCount: number;
  /** Multiplier on every shout word, so MAX reads from across the room. */
  wordScale: number;
  /** Screen-space violet bloom at the edges (additive, behind the UI). */
  screenGlowOpacity: number;
  /** White screen flash on each tier-up. */
  flashStrength: number;
  badgeScale: number;
  /** Camera kick amplitude in world units, and its roll in radians. */
  shakeAmp: number;
  shakeRoll: number;
  textOpacity: number;
}

/**
 * One table, three tiers. Every per-level number lives here so the gag can be retuned without
 * touching the rig; the tests assert the tiers stay monotonic.
 */
export const RAGE_FX_LEVELS: Record<RageLevel, RageLevelLook> = {
  1: {
    label: 'LV:1',
    flameCount: 4,
    flameHeight: 0.8,
    flameWidth: 0.58,
    flameOpacity: 0.4,
    catGlowScale: 2.2,
    catGlowOpacity: 0.14,
    boardGlowOpacity: 0.16,
    boltCount: 0,
    boltOpacity: 0,
    burstScale: 4.2,
    burstOpacity: 0.08,
    emberCount: 6,
    wordScale: 1.1,
    screenGlowOpacity: 0.12,
    flashStrength: 0.1,
    badgeScale: 0.34,
    shakeAmp: 0.006,
    shakeRoll: 0.0022,
    textOpacity: 0.9,
  },
  2: {
    label: 'LV:2',
    flameCount: 7,
    flameHeight: 1.15,
    flameWidth: 0.6,
    flameOpacity: 0.52,
    catGlowScale: 3.0,
    catGlowOpacity: 0.24,
    boardGlowOpacity: 0.3,
    boltCount: 5,
    boltOpacity: 0.82,
    burstScale: 7,
    burstOpacity: 0.24,
    emberCount: 12,
    wordScale: 1.28,
    screenGlowOpacity: 0.2,
    flashStrength: 0.22,
    badgeScale: 0.38,
    shakeAmp: 0.018,
    shakeRoll: 0.006,
    textOpacity: 1,
  },
  3: {
    label: 'LV:3 MAX',
    flameCount: 10,
    flameHeight: 1.55,
    flameWidth: 0.62,
    flameOpacity: 0.6,
    catGlowScale: 4.2,
    catGlowOpacity: 0.36,
    boardGlowOpacity: 0.44,
    boltCount: 10,
    boltOpacity: 1,
    burstScale: 10,
    burstOpacity: 0.44,
    emberCount: 18,
    wordScale: 1.5,
    screenGlowOpacity: 0.3,
    flashStrength: 0.36,
    badgeScale: 0.44,
    shakeAmp: 0.04,
    shakeRoll: 0.012,
    textOpacity: 1,
  },
};

/** Number of flame sprites the rig allocates once (one shared pool across levels). */
export const RAGE_FX_FLAME_SLOTS = 10;
/** Number of lightning bolts the line buffer holds. */
export const RAGE_FX_BOLT_SLOTS = 10;
/** Number of rising embers the rig allocates once. */
export const RAGE_FX_EMBER_SLOTS = 36;
/** Segments per bolt. */
const BOLT_SEGMENTS = 5;

/**
 * The MAX-tier「爆点」, re-keyed from the 「火爆点方法论」 notes: the ball forms while a swirl draws
 * it, the blast throws sparks and big particles outward, smoke lingers, and the whole loop dissolves
 * before it starts again. One period is deliberately shorter than the outburst so MAX keeps breathing.
 */
export const RAGE_FX_BURST = {
  periodSec: 2.4,
  formSec: 0.22,
  blastAtSec: 0.15,
  dissolveAtSec: 1.15,
  dissolveSec: 0.6,
  ballSize: 0.95,
  ballLift: 0.52,
  sparkCount: 22,
  particleCount: 12,
  smokeCount: 9,
} as const;

/** Synthesised rumble/crackle. Quiet on purpose; set `enabled: false` to silence the gag. */
export const RAGE_FX_SOUND = {
  enabled: true,
  masterVolume: 0.045,
} as const;

/** Age/anger → tier. Anger can promote the opening frame when the cat was poked hard. */
export function rageLevelAt(ageSec: number, anger = 0): RageLevel {
  let level: RageLevel = 1;
  if (ageSec >= RAGE_FX_TIMING.level3AtSec) level = 3;
  else if (ageSec >= RAGE_FX_TIMING.level2AtSec) level = 2;
  if (anger >= 0.92) level = 3;
  else if (anger >= 0.7 && level < 2) level = 2;
  return level;
}

export function rageLevelLabel(level: RageLevel): string {
  return RAGE_FX_LEVELS[level].label;
}

/** 0…1 fade-in used by every branch of the rig. */
export function rageIntensity(cross: number, ageSec: number): number {
  const cross01 = Math.min(1, Math.max(0, cross));
  const ramp = Math.min(1, Math.max(0, ageSec / RAGE_FX_TIMING.rampSec));
  return cross01 * ramp;
}

export interface RageFxFrame {
  /** The engine's guard: naiwa / privacy / sleep / scruff all switch the gag off. */
  active: boolean;
  /** Smoothed anger 0…1 from `sCross`. */
  cross: number;
  /** Raw `annoy` (0…1); only used to promote the opening tier. */
  anger: number;
  /** `elapsed - crossSince`. */
  ageSec: number;
  /** Engine clock (seconds). */
  t: number;
  /** Frame delta (seconds). */
  dt: number;
}

// ------------------------------------------------------------------------------------------------
// Rig
// ------------------------------------------------------------------------------------------------

interface TextBake {
  tex: THREE.CanvasTexture;
  aspect: number;
}

interface RageTextures {
  flame: THREE.CanvasTexture;
  flameInner: THREE.CanvasTexture;
  burstBall: THREE.CanvasTexture;
  smoke: THREE.CanvasTexture;
  streak: THREE.CanvasTexture;
  ring: THREE.CanvasTexture;
  glow: THREE.CanvasTexture;
  burst: THREE.CanvasTexture;
  vignette: THREE.CanvasTexture;
  flash: THREE.CanvasTexture;
  texts: Record<'chant' | 'spark' | 'ring' | 'limit', TextBake>;
  badges: Record<RageLevel, TextBake>;
}

interface EmberSlot {
  sprite: THREE.Sprite;
  seed: number;
  tint: THREE.Color;
}

interface FlameSlot {
  sprite: THREE.Sprite;
  inner: THREE.Sprite;
  phase: number;
  tint: THREE.Color;
}

interface SparkSlot {
  sprite: THREE.Sprite;
  angle: number;
  speed: number;
  rise: number;
  spin: number;
  delay: number;
  len: number;
}

interface SmokeSlot {
  sprite: THREE.Sprite;
  angle: number;
  delay: number;
  drift: number;
}

interface TextSlot {
  sprite: THREE.Sprite;
  bake: TextBake;
  base: THREE.Vector3;
  height: number;
  bob: number;
}

const FONT_STACK =
  '"Hiragino Sans", "Hiragino Kaku Gothic ProN", "PingFang SC", "Noto Sans CJK JP", "Segoe UI", sans-serif';

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

/** Deterministic hash in [0,1); the rig never allocates or uses `Math.random` per frame. */
function hash01(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

function makeTexture(
  THREE_: ThreeNamespace,
  width: number,
  height: number,
  paint: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (ctx) paint(ctx, width, height);
  const tex = new THREE_.CanvasTexture(canvas);
  tex.colorSpace = THREE_.SRGBColorSpace;
  tex.minFilter = THREE_.LinearMipmapLinearFilter;
  tex.magFilter = THREE_.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

function bakeWordTexture(
  THREE_: ThreeNamespace,
  text: string,
  opts: { fill: string; edge: string; glow: string; italic?: boolean; vertical?: boolean },
): TextBake {
  const size = 112;
  const font = `${opts.italic ? 'italic ' : ''}900 ${size}px ${FONT_STACK}`;
  const probe = document.createElement('canvas').getContext('2d')!;
  probe.font = font;

  let width: number;
  let height: number;
  if (opts.vertical) {
    const chars = Array.from(text);
    const maxW = Math.max(...chars.map((c) => probe.measureText(c).width));
    width = Math.ceil(maxW + size * 0.9);
    height = Math.ceil(chars.length * size * 1.04 + size * 0.7);
  } else {
    width = Math.ceil(probe.measureText(text).width + size * 1.1);
    height = Math.ceil(size * 1.7);
  }

  const tex = makeTexture(THREE_, width, height, (ctx) => {
    ctx.font = font;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.shadowColor = opts.glow;
    ctx.shadowBlur = size * 0.36;
    const paintText = () => {
      if (opts.vertical) {
        const chars = Array.from(text);
        const step = (height - size * 0.7) / chars.length;
        chars.forEach((c, i) => ctx.fillText(c, width / 2, size * 0.35 + step * (i + 0.5)));
      } else {
        ctx.fillText(text, width / 2, height / 2 + size * 0.04);
      }
    };
    // Dark edge first, glow behind it, then the bright fill.
    ctx.strokeStyle = opts.edge;
    ctx.lineWidth = size * 0.2;
    if (opts.vertical) {
      const chars = Array.from(text);
      const step = (height - size * 0.7) / chars.length;
      chars.forEach((c, i) => ctx.strokeText(c, width / 2, size * 0.35 + step * (i + 0.5)));
    } else {
      ctx.strokeText(text, width / 2, height / 2 + size * 0.04);
    }
    const grad = ctx.createLinearGradient(0, height * 0.2, 0, height * 0.82);
    grad.addColorStop(0, '#ffffff');
    grad.addColorStop(0.55, opts.fill);
    grad.addColorStop(1, opts.fill);
    ctx.fillStyle = grad;
    paintText();
  });
  return { tex, aspect: width / height };
}

function buildTextures(THREE_: ThreeNamespace): RageTextures {
  const flame = makeTexture(THREE_, 256, 320, (ctx, w, h) => {
    ctx.globalCompositeOperation = 'lighter';
    // Three ribbon tongues, each a different height/lean, so the silhouette is asymmetric and the
    // fire reads as flowing code rather than a symmetric teardrop. The ramp is the first clip's:
    // white-hot base → yellow → orange → red → magenta tip, with a cool violet-green foot.
    const tongues = [
      { cx: 0.5, half: 0.36, lean: 0.03, top: 0.02, alpha: 1 },
      { cx: 0.39, half: 0.2, lean: -0.16, top: 0.2, alpha: 0.72 },
      { cx: 0.62, half: 0.17, lean: 0.15, top: 0.3, alpha: 0.58 },
    ];
    for (const t of tongues) {
      const cx = w * t.cx;
      const tipX = w * (t.cx + t.lean);
      const top = h * t.top;
      const grad = ctx.createLinearGradient(0, h, 0, top);
      grad.addColorStop(0, `rgba(255,255,255,${0.9 * t.alpha})`);
      grad.addColorStop(0.08, `rgba(212,255,168,${0.82 * t.alpha})`);
      grad.addColorStop(0.24, `rgba(255,230,102,${0.92 * t.alpha})`);
      grad.addColorStop(0.52, `rgba(255,159,28,${0.9 * t.alpha})`);
      grad.addColorStop(0.76, `rgba(255,77,46,${0.72 * t.alpha})`);
      grad.addColorStop(1, 'rgba(255,45,150,0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(cx - w * t.half, h * 0.99);
      ctx.bezierCurveTo(
        cx - w * t.half * 1.12, h * 0.62,
        tipX - w * t.half * 0.42, h * (t.top + 0.24),
        tipX, top,
      );
      ctx.bezierCurveTo(
        tipX + w * t.half * 0.5, h * (t.top + 0.3),
        cx + w * t.half * 1.18, h * 0.66,
        cx + w * t.half, h * 0.99,
      );
      ctx.closePath();
      ctx.fill();
    }
    // White-hot core, plus a cool violet foot so the base still belongs to KuroCat.
    const core = ctx.createLinearGradient(0, h * 0.96, 0, h * 0.24);
    core.addColorStop(0, 'rgba(255,255,255,1)');
    core.addColorStop(0.38, 'rgba(255,247,214,0.92)');
    core.addColorStop(0.72, 'rgba(255,196,110,0.5)');
    core.addColorStop(1, 'rgba(255,159,28,0)');
    ctx.fillStyle = core;
    ctx.beginPath();
    ctx.moveTo(w * 0.5, h * 0.95);
    ctx.bezierCurveTo(w * 0.32, h * 0.78, w * 0.38, h * 0.44, w * 0.52, h * 0.2);
    ctx.bezierCurveTo(w * 0.62, h * 0.44, w * 0.68, h * 0.78, w * 0.5, h * 0.95);
    ctx.closePath();
    ctx.fill();
    ctx.globalCompositeOperation = 'source-over';
    const foot = ctx.createLinearGradient(0, h, 0, h * 0.7);
    foot.addColorStop(0, 'rgba(150,110,255,0.5)');
    foot.addColorStop(0.55, 'rgba(90,220,200,0.28)');
    foot.addColorStop(1, 'rgba(90,220,200,0)');
    ctx.fillStyle = foot;
    ctx.beginPath();
    ctx.ellipse(w * 0.5, h * 0.97, w * 0.3, h * 0.11, 0, 0, Math.PI * 2);
    ctx.fill();
  });

  const flameInner = makeTexture(THREE_, 128, 256, (ctx, w, h) => {
    ctx.globalCompositeOperation = 'lighter';
    const grad = ctx.createLinearGradient(0, h, 0, h * 0.08);
    grad.addColorStop(0, 'rgba(255,255,255,0.98)');
    grad.addColorStop(0.34, 'rgba(255,244,196,0.9)');
    grad.addColorStop(0.68, 'rgba(255,196,92,0.62)');
    grad.addColorStop(1, 'rgba(255,122,26,0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(w * 0.5, h * 0.98);
    ctx.bezierCurveTo(w * 0.14, h * 0.78, w * 0.3, h * 0.34, w * 0.54, h * 0.03);
    ctx.bezierCurveTo(w * 0.72, h * 0.38, w * 0.86, h * 0.76, w * 0.5, h * 0.98);
    ctx.closePath();
    ctx.fill();
  });

  const burstBall = makeTexture(THREE_, 256, 256, (ctx, w, h) => {
    const cx = w / 2;
    const cy = h / 2;
    const r = w * 0.335;
    // Warm halo, then the dark carved body, then glowing arcs — the note's FireSlash ball.
    ctx.shadowColor = 'rgba(255,138,31,0.9)';
    ctx.shadowBlur = 26;
    ctx.fillStyle = 'rgba(38,10,6,0.98)';
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;
    const body = ctx.createRadialGradient(cx - r * 0.35, cy - r * 0.4, 4, cx, cy, r);
    body.addColorStop(0, 'rgba(90,30,14,1)');
    body.addColorStop(0.55, 'rgba(36,10,8,1)');
    body.addColorStop(1, 'rgba(9,4,8,1)');
    ctx.fillStyle = body;
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.97, 0, Math.PI * 2);
    ctx.fill();
    // Carved spiral bands: thick orange strokes with a thin white-hot centre, then dark cuts.
    const arcs = [
      [0.22, -2.5, 0.6, 9],
      [0.36, 0.8, 3.7, 12],
      [0.5, 2.6, 5.4, 10],
      [0.62, -0.6, 1.9, 8],
      [0.72, 3.4, 5.9, 7],
    ] as const;
    for (const [rr, a0, a1, lw] of arcs) {
      ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(255,122,26,0.95)';
      ctx.lineWidth = lw;
      ctx.shadowColor = 'rgba(255,159,28,0.95)';
      ctx.shadowBlur = 14;
      ctx.beginPath();
      ctx.arc(cx, cy, r * rr, a0, a1);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(255,244,196,0.95)';
      ctx.lineWidth = Math.max(1.4, lw * 0.22);
      ctx.shadowBlur = 5;
      ctx.beginPath();
      ctx.arc(cx, cy, r * rr, a0 + 0.06, a1 - 0.06);
      ctx.stroke();
      // A dark notch across the band keeps it looking carved instead of painted on.
      const mid = (a0 + a1) / 2;
      ctx.strokeStyle = 'rgba(12,5,8,0.9)';
      ctx.lineWidth = Math.max(2, lw * 0.7);
      ctx.shadowBlur = 0;
      ctx.beginPath();
      ctx.arc(cx, cy, r * rr, mid - 0.045, mid + 0.045);
      ctx.stroke();
    }
    ctx.shadowBlur = 12;
    ctx.strokeStyle = 'rgba(255,171,64,0.8)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.99, 0, Math.PI * 2);
    ctx.stroke();
    ctx.shadowBlur = 0;
  });

  const smoke = makeTexture(THREE_, 128, 128, (ctx, w, h) => {
    for (let i = 0; i < 7; i += 1) {
      const x = w * (0.28 + 0.44 * hash01(i + 1));
      const y = h * (0.3 + 0.4 * hash01(i + 11));
      const r = w * (0.16 + 0.14 * hash01(i + 21));
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, 'rgba(196,148,128,0.3)');
      g.addColorStop(0.65, 'rgba(126,96,92,0.16)');
      g.addColorStop(1, 'rgba(90,70,70,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  });

  const streak = makeTexture(THREE_, 32, 128, (ctx, w, h) => {
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, 'rgba(255,255,255,0)');
    g.addColorStop(0.18, 'rgba(255,244,196,0.95)');
    g.addColorStop(0.55, 'rgba(255,196,92,0.8)');
    g.addColorStop(1, 'rgba(255,93,58,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(w * 0.5, 0);
    ctx.lineTo(w * 0.82, h * 0.32);
    ctx.quadraticCurveTo(w * 0.5, h, w * 0.18, h * 0.32);
    ctx.closePath();
    ctx.fill();
  });

  const ring = makeTexture(THREE_, 512, 512, (ctx, w, h) => {
    const cx = w / 2;
    const cy = h / 2;
    ctx.strokeStyle = 'rgba(255,196,110,0.85)';
    ctx.lineWidth = 10;
    ctx.shadowColor = 'rgba(255,138,31,0.9)';
    ctx.shadowBlur = 22;
    ctx.beginPath();
    ctx.arc(cx, cy, w * 0.36, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255,250,235,0.75)';
    ctx.lineWidth = 3;
    ctx.shadowBlur = 8;
    ctx.beginPath();
    ctx.arc(cx, cy, w * 0.355, 0, Math.PI * 2);
    ctx.stroke();
  });

  const glow = makeTexture(THREE_, 256, 256, (ctx, w, h) => {
    const g = ctx.createRadialGradient(w / 2, h / 2, 2, w / 2, h / 2, w / 2);
    g.addColorStop(0, 'rgba(245,208,254,0.95)');
    g.addColorStop(0.3, 'rgba(192,132,252,0.6)');
    g.addColorStop(0.62, 'rgba(139,62,220,0.24)');
    g.addColorStop(1, 'rgba(88,28,135,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  });

  const vignette = makeTexture(THREE_, 512, 512, (ctx, w, h) => {
    const g = ctx.createRadialGradient(w / 2, h / 2, w * 0.24, w / 2, h / 2, w * 0.52);
    g.addColorStop(0, 'rgba(168,85,247,0)');
    g.addColorStop(0.55, 'rgba(168,85,247,0.16)');
    g.addColorStop(0.82, 'rgba(126,34,206,0.42)');
    g.addColorStop(1, 'rgba(76,29,149,0.62)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  });

  const flash = makeTexture(THREE_, 256, 256, (ctx, w, h) => {
    const g = ctx.createRadialGradient(w / 2, h / 2, 4, w / 2, h / 2, w / 2);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.35, 'rgba(245,208,254,0.72)');
    g.addColorStop(0.7, 'rgba(192,132,252,0.26)');
    g.addColorStop(1, 'rgba(168,85,247,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  });

  const burst = makeTexture(THREE_, 512, 512, (ctx, w, h) => {
    const cx = w / 2;
    const cy = h / 2;
    ctx.translate(cx, cy);
    for (let i = 0; i < 56; i += 1) {
      const a0 = (i / 56) * Math.PI * 2;
      const a1 = a0 + (Math.PI * 2) / 56 * (0.44 + 0.22 * hash01(i + 3));
      const inner = 34 + 26 * hash01(i * 2.7);
      const outer = 250;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a0) * inner, Math.sin(a0) * inner);
      ctx.lineTo(Math.cos(a0) * outer, Math.sin(a0) * outer);
      ctx.lineTo(Math.cos(a1) * outer, Math.sin(a1) * outer);
      ctx.lineTo(Math.cos(a1) * inner, Math.sin(a1) * inner);
      ctx.closePath();
      ctx.fillStyle = i % 3 === 0 ? 'rgba(255,255,255,0.95)' : 'rgba(216,180,254,0.62)';
      ctx.fill();
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const g = ctx.createRadialGradient(cx, cy, 8, cx, cy, 110);
    g.addColorStop(0, 'rgba(255,255,255,0.95)');
    g.addColorStop(0.5, 'rgba(233,213,255,0.35)');
    g.addColorStop(1, 'rgba(168,85,247,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  });

  const texts: RageTextures['texts'] = {
    chant: bakeWordTexture(THREE_, RAGE_FX_TEXT.chant, {
      fill: '#e9d5ff',
      edge: '#2b0b45',
      glow: '#a855f7',
      vertical: true,
    }),
    spark: bakeWordTexture(THREE_, RAGE_FX_TEXT.spark, {
      fill: '#f5d0fe',
      edge: '#3b0764',
      glow: '#d946ef',
    }),
    ring: bakeWordTexture(THREE_, RAGE_FX_TEXT.ring, {
      fill: '#ffffff',
      edge: '#2b0b45',
      glow: '#8b5cf6',
    }),
    limit: bakeWordTexture(THREE_, RAGE_FX_TEXT.limit, {
      fill: '#fde68a',
      edge: '#3b0764',
      glow: '#f59e0b',
    }),
  };

  const badges = {
    1: bakeWordTexture(THREE_, RAGE_FX_LEVELS[1].label, {
      fill: '#d8b4fe',
      edge: '#2b0b45',
      glow: '#a855f7',
      italic: true,
    }),
    2: bakeWordTexture(THREE_, RAGE_FX_LEVELS[2].label, {
      fill: '#f0abfc',
      edge: '#2b0b45',
      glow: '#d946ef',
      italic: true,
    }),
    3: bakeWordTexture(THREE_, RAGE_FX_LEVELS[3].label, {
      fill: '#fde68a',
      edge: '#3b0764',
      glow: '#f59e0b',
      italic: true,
    }),
  } as Record<RageLevel, TextBake>;

  return {
    flame,
    flameInner,
    burstBall,
    smoke,
    streak,
    ring,
    glow,
    burst,
    vignette,
    flash,
    texts,
    badges,
  };
}

/** Quiet synthesised rumble + a crackle on every level-up. Best effort: failures are silent. */
class RageSound {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private rumbleGain: GainNode | null = null;
  private rumbleFilter: BiquadFilterNode | null = null;
  private rumble: AudioBufferSourceNode | null = null;
  private playing = false;
  private failed = false;
  private level: RageLevel = 1;

  private ensure(): boolean {
    if (this.ctx) return true;
    if (this.failed) return false;
    const g = globalThis as unknown as {
      AudioContext?: typeof AudioContext;
      webkitAudioContext?: typeof AudioContext;
    };
    const Ctor = g.AudioContext ?? g.webkitAudioContext;
    if (!Ctor) {
      this.failed = true;
      return false;
    }
    try {
      this.ctx = new Ctor();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0;
      this.master.connect(this.ctx.destination);
    } catch {
      this.failed = true;
      return false;
    }
    return true;
  }

  start(level: RageLevel): void {
    if (!RAGE_FX_SOUND.enabled || !this.ensure() || !this.ctx || !this.master) return;
    if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => {});
    if (this.playing) return;
    this.playing = true;
    this.level = level;
    const ctx = this.ctx;
    const frames = Math.floor(ctx.sampleRate * 2);
    const buffer = ctx.createBuffer(1, frames, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < frames; i += 1) {
      last = (last + (Math.random() * 2 - 1) * 0.035) * 0.996;
      data[i] = Math.max(-1, Math.min(1, last * 6));
    }
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 150 + level * 70;
    filter.Q.value = 0.7;
    source.connect(gain);
    gain.connect(filter);
    filter.connect(this.master);
    source.start();
    this.rumble = source;
    this.rumbleGain = gain;
    this.rumbleFilter = filter;
    const now = ctx.currentTime;
    this.master.gain.cancelScheduledValues(now);
    this.master.gain.setTargetAtTime(RAGE_FX_SOUND.masterVolume, now, 0.12);
  }

  update(level: RageLevel, intensity: number): void {
    if (!this.playing) {
      if (intensity > 0.06) this.start(level);
      return;
    }
    if (!this.ctx || !this.rumbleGain || !this.rumbleFilter) return;
    const now = this.ctx.currentTime;
    this.rumbleGain.gain.setTargetAtTime(0.16 * clamp01(intensity), now, 0.2);
    this.rumbleFilter.frequency.setTargetAtTime(140 + level * 80 + 90 * clamp01(intensity), now, 0.25);
    if (level !== this.level) {
      this.level = level;
      this.crackle(level);
    }
  }

  private crackle(level: RageLevel): void {
    if (!this.ctx || !this.master) return;
    const ctx = this.ctx;
    const frames = Math.floor(ctx.sampleRate * 0.16);
    const buffer = ctx.createBuffer(1, frames, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < frames; i += 1) {
      const decay = 1 - i / frames;
      data[i] = (Math.random() * 2 - 1) * decay * decay * 0.8;
    }
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    const band = ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.value = 1800 + level * 700;
    band.Q.value = 1.1;
    const gain = ctx.createGain();
    gain.gain.value = 0.12 + level * 0.06;
    source.connect(band);
    band.connect(gain);
    gain.connect(this.master);
    source.start();
    source.onended = () => {
      source.disconnect();
      band.disconnect();
      gain.disconnect();
    };
  }

  stop(): void {
    if (!this.playing) return;
    this.playing = false;
    const ctx = this.ctx;
    const source = this.rumble;
    if (ctx && this.master) {
      const now = ctx.currentTime;
      this.master.gain.cancelScheduledValues(now);
      this.master.gain.setTargetAtTime(0, now, 0.09);
    }
    if (ctx && source) {
      try {
        source.stop(ctx.currentTime + 0.45);
      } catch {
        // Already stopped — nothing to do.
      }
    }
    this.rumble = null;
    this.rumbleGain = null;
    this.rumbleFilter = null;
  }
}

class RageRig {
  readonly scene: THREE.Scene;
  private readonly THREE_: ThreeNamespace;
  private readonly group: THREE.Group;
  private readonly textures: RageTextures;

  private readonly flames: FlameSlot[] = [];
  private readonly embers: EmberSlot[] = [];
  private readonly sparks: SparkSlot[] = [];
  private readonly particles: SparkSlot[] = [];
  private readonly smokePuffs: SmokeSlot[] = [];
  private readonly ball: THREE.Sprite;
  private readonly ballGlow: THREE.Sprite;
  private readonly shock: THREE.Sprite;
  private readonly texts: Record<'chant' | 'spark' | 'ring' | 'limit', TextSlot>;
  private readonly badge: TextSlot;
  private readonly boardGlow: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private readonly ambient: THREE.Sprite;
  private readonly burst: THREE.Sprite;
  private readonly burst2: THREE.Sprite;
  private readonly screenGlow: THREE.Sprite;
  private readonly screenFlash: THREE.Sprite;
  private readonly boltOuter: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  private readonly boltInner: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  private readonly boltPositions = new Float32Array(RAGE_FX_BOLT_SLOTS * BOLT_SEGMENTS * 2 * 3);

  private readonly box: THREE.Box3;
  private boardRef: THREE.Object3D | null = null;
  private boxReady = false;
  private wasActive = false;

  private level: RageLevel = 1;
  private shownBadge: RageLevel | 0 = 0;
  private boltLevel: RageLevel | 0 = 0;
  private lastBoltAt = -1;
  private pulse = 0;
  private burstClock = -1;
  private burstLevel: RageLevel = 1;

  private readonly sound = new RageSound();
  private readonly basePos: THREE.Vector3;
  private readonly baseQuat: THREE.Quaternion;
  private readonly camOffset: THREE.Vector3;
  private camApplied = false;

  private readonly tmpV: THREE.Vector3;
  private readonly tmpDir: THREE.Vector3;
  private readonly tmpQ: THREE.Quaternion;
  private readonly tmpQ2: THREE.Quaternion;
  private readonly axisX: THREE.Vector3;
  private readonly axisZ: THREE.Vector3;

  constructor(THREE_: ThreeNamespace, scene: THREE.Scene) {
    this.THREE_ = THREE_;
    this.scene = scene;
    this.box = new THREE_.Box3();
    this.tmpV = new THREE_.Vector3();
    this.tmpDir = new THREE_.Vector3();
    this.tmpQ = new THREE_.Quaternion();
    this.tmpQ2 = new THREE_.Quaternion();
    this.axisX = new THREE_.Vector3(1, 0, 0);
    this.axisZ = new THREE_.Vector3(0, 0, 1);
    this.basePos = new THREE_.Vector3();
    this.baseQuat = new THREE_.Quaternion();
    this.camOffset = new THREE_.Vector3();

    this.group = new THREE_.Group();
    this.group.name = 'kurocat-rage-fx';
    this.group.renderOrder = 60;
    this.group.visible = false;
    scene.add(this.group);

    this.textures = buildTextures(THREE_);

    const flameColors = ['#ffffff', '#fff1c9', '#ffe0a3', '#ffc49a', '#e9d5ff'];
    for (let i = 0; i < RAGE_FX_FLAME_SLOTS; i += 1) {
      const sprite = this.makeSprite(this.textures.flame, 1);
      const inner = this.makeSprite(this.textures.flameInner, 0, '#fff3cf');
      this.group.add(sprite, inner);
      this.flames.push({
        sprite,
        inner,
        phase: hash01(i + 1) * Math.PI * 2,
        tint: new THREE_.Color(flameColors[i % flameColors.length]),
      });
    }

    this.boardGlow = new THREE_.Mesh(
      new THREE_.PlaneGeometry(1, 1),
      new THREE_.MeshBasicMaterial({
        map: this.textures.glow,
        color: '#c084fc',
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE_.AdditiveBlending,
        side: THREE_.DoubleSide,
      }),
    );
    this.boardGlow.renderOrder = 58;
    this.group.add(this.boardGlow);

    this.ambient = this.makeSprite(this.textures.glow, 0.22, '#8b5cf6');
    this.group.add(this.ambient);

    this.burst = this.makeSprite(this.textures.burst, 0.2, '#c084fc');
    this.group.add(this.burst);
    this.burst2 = this.makeSprite(this.textures.burst, 0.12, '#f0abfc');
    this.group.add(this.burst2);

    // The 「爆点球」 itself renders with normal blending so its carved dark body stays dark; the halo,
    // shockwave, sparks and embers are additive on top.
    this.ballGlow = this.makeSprite(this.textures.glow, 0, '#ff9f1c');
    this.ballGlow.renderOrder = 58;
    this.group.add(this.ballGlow);
    this.shock = this.makeSprite(this.textures.ring, 0, '#ffc46e');
    this.shock.renderOrder = 58;
    this.group.add(this.shock);
    this.ball = this.makeSprite(
      this.textures.burstBall,
      0,
      '#ffffff',
      THREE_.NormalBlending,
    );
    this.ball.renderOrder = 59;
    this.group.add(this.ball);

    for (let i = 0; i < RAGE_FX_BURST.sparkCount; i += 1) {
      const sprite = this.makeSprite(this.textures.streak, 0, i % 4 === 0 ? '#fff7dc' : '#ffb347');
      this.group.add(sprite);
      this.sparks.push({
        sprite,
        angle: hash01(i * 4.7 + 1) * Math.PI * 2,
        speed: 0.55 + 0.85 * hash01(i * 2.9 + 2),
        rise: -0.1 + 0.55 * hash01(i * 6.1 + 3),
        spin: hash01(i * 5.3 + 4) * Math.PI * 2,
        delay: 0.16 + 0.12 * hash01(i * 7.7 + 5),
        len: 0.18 + 0.16 * hash01(i * 3.3 + 6),
      });
    }
    for (let i = 0; i < RAGE_FX_BURST.particleCount; i += 1) {
      const sprite = this.makeSprite(
        this.textures.glow,
        0,
        i % 3 === 0 ? '#fff1c9' : i % 3 === 1 ? '#ff9f1c' : '#ff5d3a',
      );
      this.group.add(sprite);
      this.particles.push({
        sprite,
        angle: hash01(i * 5.9 + 7) * Math.PI * 2,
        speed: 0.35 + 0.6 * hash01(i * 4.1 + 8),
        rise: 0.1 + 0.45 * hash01(i * 8.3 + 9),
        spin: 0,
        delay: 0.2 + 0.14 * hash01(i * 6.7 + 10),
        len: 0.12 + 0.1 * hash01(i * 2.7 + 11),
      });
    }
    for (let i = 0; i < RAGE_FX_BURST.smokeCount; i += 1) {
      const sprite = this.makeSprite(
        this.textures.smoke,
        0,
        i % 2 === 0 ? '#c49a86' : '#8a6f68',
        THREE_.NormalBlending,
      );
      this.group.add(sprite);
      this.smokePuffs.push({
        sprite,
        angle: hash01(i * 3.9 + 12) * Math.PI * 2,
        delay: 0.24 + 0.16 * hash01(i * 5.1 + 13),
        drift: 0.28 + 0.34 * hash01(i * 7.3 + 14),
      });
    }

    for (let i = 0; i < RAGE_FX_EMBER_SLOTS; i += 1) {
      const sprite = this.makeSprite(this.textures.glow, 0);
      this.group.add(sprite);
      this.embers.push({
        sprite,
        seed: hash01(i * 3.7 + 0.5),
        tint: new THREE_.Color(i % 3 === 0 ? '#ffffff' : i % 3 === 1 ? '#e9d5ff' : '#c084fc'),
      });
    }

    this.screenGlow = this.makeSprite(this.textures.vignette, 0, '#a855f7');
    this.screenGlow.material.depthTest = false;
    this.screenGlow.renderOrder = 90;
    this.group.add(this.screenGlow);

    this.screenFlash = this.makeSprite(this.textures.flash, 0, '#ffffff');
    this.screenFlash.material.depthTest = false;
    this.screenFlash.renderOrder = 91;
    this.group.add(this.screenFlash);

    const boltGeo = new THREE_.BufferGeometry();
    boltGeo.setAttribute('position', new THREE_.BufferAttribute(this.boltPositions, 3));
    boltGeo.boundingSphere = new THREE_.Sphere(new THREE_.Vector3(0, 1, 1), 8);
    this.boltOuter = new THREE_.LineSegments(
      boltGeo,
      new THREE_.LineBasicMaterial({
        color: '#a855f7',
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE_.AdditiveBlending,
      }),
    );
    this.boltInner = new THREE_.LineSegments(
      boltGeo,
      new THREE_.LineBasicMaterial({
        color: '#f5f3ff',
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE_.AdditiveBlending,
      }),
    );
    this.boltOuter.renderOrder = 61;
    this.boltInner.renderOrder = 62;
    this.group.add(this.boltOuter, this.boltInner);

    const textDefs = [
      ['chant', new THREE_.Vector3(-1.08, 0.12, 0.36), 0.72, 0.6],
      ['spark', new THREE_.Vector3(1.1, -0.2, 0.42), 0.44, 1.4],
      ['ring', new THREE_.Vector3(1.06, 0.74, 0.34), 0.52, 2.2],
      ['limit', new THREE_.Vector3(0, 1.16, 0.3), 0.6, 3.1],
    ] as const;
    const texts = {} as Record<'chant' | 'spark' | 'ring' | 'limit', TextSlot>;
    for (const [key, base, height, bob] of textDefs) {
      const bake = this.textures.texts[key];
      const sprite = this.makeSprite(bake.tex, 0);
      this.group.add(sprite);
      texts[key] = { sprite, bake, base: base.clone(), height, bob };
    }
    this.texts = texts;

    const badgeBake = this.textures.badges[1];
    const badgeSprite = this.makeSprite(badgeBake.tex, 0);
    this.group.add(badgeSprite);
    this.badge = {
      sprite: badgeSprite,
      bake: badgeBake,
      base: new THREE_.Vector3(0.88, 0.94, 0.36),
      height: RAGE_FX_LEVELS[1].badgeScale,
      bob: 4.2,
    };
  }

  private makeSprite(
    map: THREE.Texture,
    opacity: number,
    color = '#ffffff',
    blending: THREE.Blending = this.THREE_.AdditiveBlending,
  ): THREE.Sprite {
    const THREE_ = this.THREE_;
    const mat = new THREE_.SpriteMaterial({
      map,
      color,
      transparent: true,
      opacity,
      depthWrite: false,
      blending,
      sizeAttenuation: true,
    });
    const sprite = new THREE_.Sprite(mat);
    sprite.renderOrder = 60;
    return sprite;
  }

  private refreshBoardBox(boardGroup: THREE.Object3D): void {
    const THREE_ = this.THREE_;
    const box = this.box.makeEmpty();
    boardGroup.updateWorldMatrix(true, true);
    let found = false;
    for (const child of boardGroup.children) {
      if ((child as THREE.Object3D & { isInstancedMesh?: boolean }).isInstancedMesh) {
        box.expandByObject(child);
        found = true;
      }
    }
    if (!found || box.isEmpty()) box.setFromObject(boardGroup);
    if (box.isEmpty()) {
      box.set(new THREE_.Vector3(-0.8, 0, 0.62), new THREE_.Vector3(1.3, 0.22, 1.55));
    }
    this.boxReady = true;
    this.boardRef = boardGroup;
  }

  private applyCamera(
    camera: THREE.PerspectiveCamera,
    t: number,
    level: RageLevel,
    intensity: number,
    active: boolean,
  ): void {
    const THREE_ = this.THREE_;
    const cfg = RAGE_FX_LEVELS[level];
    const cur = camera.position;
    if (this.camApplied) {
      const ex = this.basePos.x + this.camOffset.x;
      const ey = this.basePos.y + this.camOffset.y;
      const ez = this.basePos.z + this.camOffset.z;
      if (Math.abs(cur.x - ex) + Math.abs(cur.y - ey) + Math.abs(cur.z - ez) > 1e-4) {
        // The engine re-framed the camera (layout/resize/orbit): take its placement as the new base.
        this.basePos.copy(cur);
        this.baseQuat.copy(camera.quaternion);
        this.camApplied = false;
        this.camOffset.set(0, 0, 0);
      }
    }
    if (!this.camApplied) {
      this.basePos.copy(cur);
      this.baseQuat.copy(camera.quaternion);
    }
    if (!active || intensity <= 0.001) {
      if (this.camApplied) {
        cur.copy(this.basePos);
        camera.quaternion.copy(this.baseQuat);
        this.camApplied = false;
        this.camOffset.set(0, 0, 0);
      }
      return;
    }
    const pulse = this.levelPulse(this.age);
    const amp = cfg.shakeAmp * intensity * (1 + pulse * 1.8);
    const sx = (Math.sin(t * 37.1) + 0.55 * Math.sin(t * 59.7 + 1.3)) * amp;
    const sy = (Math.sin(t * 41.3 + 2.1) + 0.55 * Math.sin(t * 67.9)) * amp * 0.7;
    const roll = (Math.sin(t * 31.7 + 0.7) + 0.4 * Math.sin(t * 57.1)) * cfg.shakeRoll * intensity * (1 + pulse);
    this.camOffset.set(sx, sy, 0);
    cur.copy(this.basePos).add(this.camOffset);
    this.tmpQ.setFromAxisAngle(this.axisZ, roll);
    camera.quaternion.copy(this.baseQuat).multiply(this.tmpQ);
    this.camApplied = true;
  }

  /** Decaying kick just after a tier boundary, so each LV feels like it lands. */
  private levelPulse(ageSec: number): number {
    let best = 0;
    for (const at of [RAGE_FX_TIMING.level2AtSec, RAGE_FX_TIMING.level3AtSec]) {
      const since = ageSec - at;
      if (since >= 0 && since < 0.5) best = Math.max(best, Math.exp(-since * 8));
    }
    return best;
  }

  private age = 0;

  step(
    camera: THREE.PerspectiveCamera,
    boardGroup: THREE.Object3D,
    headMount: THREE.Object3D,
    frame: RageFxFrame,
  ): void {
    this.wasActive = true;
    this.age = Math.max(0, frame.ageSec);
    const level = rageLevelAt(this.age, frame.anger);
    const intensity = rageIntensity(frame.cross, this.age);
    const t = frame.t;
    const cfg = RAGE_FX_LEVELS[level];
    const pulse = this.levelPulse(this.age);
    this.pulse = pulse;

    if (!this.boxReady || this.boardRef !== boardGroup) this.refreshBoardBox(boardGroup);

    this.group.visible = true;
    this.level = level;

    if (level !== this.burstLevel) {
      this.burstLevel = level;
      this.burstClock = level === 3 ? 0 : -1;
    }
    if (level === 3 && this.burstClock >= 0) {
      const dt = Math.min(0.1, Math.max(0, frame.dt));
      this.burstClock = (this.burstClock + dt) % RAGE_FX_BURST.periodSec;
    }

    this.applyCamera(camera, t, level, intensity, true);

    headMount.updateMatrixWorld(false);

    // --- keyboard puddle -----------------------------------------------------------------------
    const sizeX = Math.max(0.4, this.box.max.x - this.box.min.x);
    const sizeZ = Math.max(0.3, this.box.max.z - this.box.min.z);
    const cx = (this.box.min.x + this.box.max.x) / 2;
    const cz = (this.box.min.z + this.box.max.z) / 2;
    this.boardGlow.position.set(cx, this.box.max.y + 0.012, cz);
    boardGroup.getWorldQuaternion(this.tmpQ);
    this.tmpQ2.setFromAxisAngle(this.axisX, -Math.PI / 2);
    this.tmpQ.multiply(this.tmpQ2);
    this.boardGlow.quaternion.copy(this.tmpQ);
    this.boardGlow.scale.set(sizeX * 1.4, sizeZ * 1.7, 1);
    this.boardGlow.material.opacity = cfg.boardGlowOpacity * intensity * (0.85 + 0.15 * Math.sin(t * 8.4));

    // --- flames --------------------------------------------------------------------------------
    for (let i = 0; i < this.flames.length; i += 1) {
      const slot = this.flames[i];
      const sprite = slot.sprite;
      if (i >= cfg.flameCount) {
        sprite.visible = false;
        slot.inner.visible = false;
        continue;
      }
      sprite.visible = true;
      slot.inner.visible = true;
      const baseCount = Math.min(cfg.flameCount, 8);
      const tall = i >= 8;
      const side = (i - 8) % 2 === 0 ? -1 : 1;
      const row = Math.floor((i - 8) / 2);
      let x: number;
      let z: number;
      let baseY: number;
      let hMul: number;
      if (!tall) {
        x = cx + ((i + 0.5) / baseCount - 0.5) * sizeX * 0.8;
        z = this.box.max.z - sizeZ * 0.04;
        baseY = this.box.max.y;
        hMul = 0.42 + 0.18 * hash01(i + 5);
      } else {
        x = cx + side * sizeX * (0.62 + row * 0.05);
        z = this.box.min.z + row * sizeZ * 0.26;
        baseY = this.box.min.y + 0.015;
        hMul = 1.02 + 0.22 * hash01(i + 9) + row * 0.08;
      }
      const flicker =
        0.82 +
        0.14 * Math.sin(t * (8.5 + (i % 4)) + slot.phase) +
        0.08 * Math.sin(t * 21.7 + slot.phase * 2.3);
      const height = cfg.flameHeight * hMul * flicker * (0.92 + 0.08 * intensity);
      // The first clip's fire is not a static tongue: it shears and leans as it climbs.
      const sway = Math.sin(t * (2.1 + (i % 3) * 0.4) + slot.phase) * 0.055 * height;
      const width = height * cfg.flameWidth * (0.92 + 0.08 * Math.sin(t * 6.3 + slot.phase));
      sprite.position.set(x + sway, baseY + height * 0.48, z);
      sprite.scale.set(width, height, 1);
      sprite.material.color.copy(slot.tint);
      sprite.material.opacity = cfg.flameOpacity * intensity * (0.78 + 0.22 * flicker);
      sprite.material.rotation = Math.sin(t * 2.4 + slot.phase) * 0.16;

      // A thinner, hotter tongue inside the same silhouette — the "rolling" read of the reference.
      const innerH = height * (0.62 + 0.08 * Math.sin(t * 7.1 + slot.phase));
      slot.inner.position.set(x + sway * 1.25, baseY + innerH * 0.46, z + 0.015);
      slot.inner.scale.set(innerH * cfg.flameWidth * 0.44, innerH, 1);
      slot.inner.material.opacity = sprite.material.opacity * 0.3;
      slot.inner.material.rotation = -Math.sin(t * 3.3 + slot.phase) * 0.2;
    }

    // --- rising embers -------------------------------------------------------------------------
    for (let i = 0; i < this.embers.length; i += 1) {
      const slot = this.embers[i];
      const sprite = slot.sprite;
      if (i >= cfg.emberCount) {
        sprite.visible = false;
        continue;
      }
      sprite.visible = true;
      const cycle = (t * (0.16 + 0.06 * hash01(i + 11)) + slot.seed) % 1;
      const sway = Math.sin(t * 1.7 + slot.seed * 9) * 0.16;
      const x = this.box.min.x + sizeX * (0.08 + 0.84 * hash01(i * 2.3 + 1)) + sway;
      const z = this.box.min.z + sizeZ * (0.1 + 0.8 * hash01(i * 3.1 + 2));
      const y = this.box.min.y + 0.05 + cycle * (1.7 + 0.9 * hash01(i + 4));
      const size = (0.035 + 0.055 * hash01(i * 5.7 + 3)) * (0.85 + 0.35 * intensity);
      sprite.position.set(x, y, z);
      sprite.scale.setScalar(size);
      sprite.material.color.copy(slot.tint);
      sprite.material.opacity = cfg.flameOpacity * 0.72 * Math.sin(Math.PI * cycle) * intensity;
    }

    // --- 「爆点」 ball, sparks, particles and smoke (MAX only) -----------------------------------
    const burstAge = level === 3 ? this.burstClock : -1;
    const burstOn = burstAge >= 0 && burstAge < RAGE_FX_BURST.dissolveAtSec + RAGE_FX_BURST.dissolveSec;
    const bx = cx;
    const by = this.box.max.y + RAGE_FX_BURST.ballLift;
    const bz = this.box.max.z + 0.05;
    if (!burstOn) {
      this.ball.visible = false;
      this.ballGlow.visible = false;
      this.shock.visible = false;
      for (const s of this.sparks) s.sprite.visible = false;
      for (const s of this.particles) s.sprite.visible = false;
      for (const s of this.smokePuffs) s.sprite.visible = false;
    } else {
      const form = clamp01(burstAge / RAGE_FX_BURST.formSec);
      const ease = 1 - Math.pow(1 - form, 3);
      const dissolve = clamp01(
        (burstAge - RAGE_FX_BURST.dissolveAtSec) / RAGE_FX_BURST.dissolveSec,
      );
      const fade = 1 - dissolve;
      this.ball.visible = true;
      this.ball.position.set(bx, by, bz);
      this.ball.scale.setScalar(
        RAGE_FX_BURST.ballSize * (0.16 + 0.84 * ease) * (1 + 0.05 * Math.sin(t * 6.4)) * (1 + 0.18 * dissolve),
      );
      this.ball.material.opacity = 0.96 * ease * fade * intensity;
      this.ball.material.rotation = t * 0.95;

      this.ballGlow.visible = true;
      this.ballGlow.position.set(bx, by, bz - 0.02);
      this.ballGlow.scale.setScalar(
        RAGE_FX_BURST.ballSize * (0.5 + 1.5 * ease) * (1 + 0.1 * Math.sin(t * 8.1)),
      );
      this.ballGlow.material.opacity = 0.42 * ease * fade * intensity;

      const shockU = (burstAge - RAGE_FX_BURST.blastAtSec) / 0.82;
      this.shock.visible = shockU > 0 && shockU < 1;
      if (this.shock.visible) {
        this.shock.position.set(bx, by - 0.05, bz);
        this.shock.scale.setScalar(0.8 + shockU * 3.8);
        this.shock.material.opacity = 0.62 * Math.pow(1 - shockU, 2.2) * intensity;
        this.shock.material.rotation = t * 0.18;
      }

      const sparkU = (slot: SparkSlot): number => (burstAge - slot.delay) / 0.92;
      for (const slot of this.sparks) {
        const u = sparkU(slot);
        if (u <= 0 || u >= 1) {
          slot.sprite.visible = false;
          continue;
        }
        slot.sprite.visible = true;
        const travel = slot.speed * (1 - Math.pow(1 - u, 2));
        const sx = bx + Math.cos(slot.angle) * travel;
        const sz = bz + Math.sin(slot.angle) * travel * 0.72;
        const sy = by + slot.rise * u - 0.3 * u * u;
        slot.sprite.position.set(sx, sy, sz);
        slot.sprite.scale.set(0.045, slot.len * (1.05 - 0.35 * u), 1);
        slot.sprite.material.rotation = -Math.atan2(sx - bx, sy - by);
        slot.sprite.material.opacity = 0.92 * Math.pow(1 - u, 1.3) * intensity;
      }

      for (const slot of this.particles) {
        const u = sparkU(slot);
        if (u <= 0 || u >= 1) {
          slot.sprite.visible = false;
          continue;
        }
        slot.sprite.visible = true;
        const travel = slot.speed * (1 - Math.pow(1 - u, 1.8));
        const px = bx + Math.cos(slot.angle) * travel * 1.25;
        const pz = bz + Math.sin(slot.angle) * travel * 0.85;
        const py = by + slot.rise * u - 0.16 * u * u;
        slot.sprite.position.set(px, py, pz);
        slot.sprite.scale.setScalar((0.09 + slot.len * 0.5) * (1 - 0.35 * u));
        slot.sprite.material.opacity = 0.62 * Math.pow(1 - u, 1.5) * intensity;
      }

      for (const slot of this.smokePuffs) {
        const u = (burstAge - slot.delay) / 1.55;
        if (u <= 0 || u >= 1) {
          slot.sprite.visible = false;
          continue;
        }
        slot.sprite.visible = true;
        const dist = slot.drift * (0.35 + 0.65 * u);
        slot.sprite.position.set(
          bx + Math.cos(slot.angle) * dist,
          by - 0.12 + 0.38 * u,
          bz + Math.sin(slot.angle) * dist * 0.7,
        );
        slot.sprite.scale.setScalar(0.2 + 0.62 * u);
        slot.sprite.material.opacity = 0.26 * Math.sin(Math.PI * u) * intensity;
        slot.sprite.material.rotation = slot.angle + u * 0.6;
      }
    }

    // --- lightning -----------------------------------------------------------------------------
    const showBolts = cfg.boltCount > 0 && intensity > 0.12;
    this.boltOuter.visible = showBolts;
    this.boltInner.visible = showBolts;
    if (showBolts) {
      if (this.lastBoltAt < 0 || t - this.lastBoltAt >= RAGE_FX_TIMING.boltRefreshSec || this.boltLevel !== level) {
        this.rebuildBolts(cfg.boltCount, t);
        this.lastBoltAt = t;
        this.boltLevel = level;
      }
      const flash = 0.6 + 0.4 * Math.sin(t * 43 + 1.2);
      this.boltOuter.material.opacity = cfg.boltOpacity * intensity * flash;
      this.boltInner.material.opacity = cfg.boltOpacity * intensity * flash * 0.9;
    }

    // --- glow / burst behind the head ----------------------------------------------------------
    this.ambient.visible = true;
    this.headLocal(this.tmpV, headMount, 0, 0.12, -0.5);
    this.ambient.position.copy(this.tmpV);
    this.ambient.scale.setScalar(cfg.catGlowScale * (0.94 + 0.06 * Math.sin(t * 9.1)));
    this.ambient.material.opacity = cfg.catGlowOpacity * intensity * (0.85 + 0.15 * Math.sin(t * 7.3));

    const showBurst = cfg.burstOpacity > 0;
    this.burst.visible = showBurst;
    this.burst2.visible = showBurst;
    if (showBurst) {
      this.headLocal(this.tmpV, headMount, 0, 0.16, -0.62);
      this.burst.position.copy(this.tmpV);
      this.burst.scale.setScalar(cfg.burstScale * (1 + 0.05 * Math.sin(t * 5.3) + pulse * 0.16));
      this.burst.material.rotation = t * 0.45;
      this.burst.material.opacity = cfg.burstOpacity * intensity * (0.8 + 0.2 * Math.sin(t * 11.2));

      this.headLocal(this.tmpV, headMount, 0, 0.1, -0.7);
      this.burst2.position.copy(this.tmpV);
      this.burst2.scale.setScalar(cfg.burstScale * 0.74 * (1 + pulse * 0.1));
      this.burst2.material.rotation = -t * 0.32;
      this.burst2.material.opacity = cfg.burstOpacity * intensity * 0.55;
    }

    // --- full-screen bloom + tier-up flash ----------------------------------------------------
    const screenDist = 1.2;
    this.tmpDir.set(0, 0, -1).applyQuaternion(camera.quaternion);
    this.tmpV.copy(camera.position).addScaledVector(this.tmpDir, screenDist);
    const screenH = 2 * Math.tan((camera.fov * Math.PI) / 360) * screenDist * 1.28;
    const screenW = screenH * Math.max(0.6, camera.aspect) * 1.28;
    this.screenGlow.position.copy(this.tmpV);
    this.screenGlow.scale.set(screenW, screenH, 1);
    this.screenGlow.material.opacity =
      cfg.screenGlowOpacity * intensity * (0.75 + 0.25 * Math.sin(t * 6.2)) + pulse * 0.1;
    this.screenFlash.position.copy(this.tmpV);
    this.screenFlash.scale.set(screenW, screenH, 1);
    this.screenFlash.material.opacity = Math.min(0.6, cfg.flashStrength * pulse * 1.6 + (level === 3 ? 0.03 * intensity : 0));

    // --- words & badge -------------------------------------------------------------------------
    this.placeText(this.texts.chant, headMount, t, cfg.textOpacity * intensity, true, cfg.wordScale);
    this.placeText(this.texts.spark, headMount, t, cfg.textOpacity * intensity, level >= 2, cfg.wordScale);
    this.placeText(this.texts.ring, headMount, t, cfg.textOpacity * intensity, level >= 2, cfg.wordScale);
    this.placeText(this.texts.limit, headMount, t, cfg.textOpacity * intensity, level === 3, cfg.wordScale);

    if (this.shownBadge !== level) {
      this.shownBadge = level;
      this.badge.bake = this.textures.badges[level];
      this.badge.sprite.material.map = this.badge.bake.tex;
      this.badge.sprite.material.needsUpdate = true;
    }
    this.badge.height = cfg.badgeScale * (1 + pulse * 0.3);
    this.placeText(this.badge, headMount, t, intensity, true);

    this.sound.update(level, intensity);
  }

  private placeText(
    slot: TextSlot,
    headMount: THREE.Object3D,
    t: number,
    opacity: number,
    show: boolean,
    scale = 1,
  ): void {
    const sprite = slot.sprite;
    if (!show || opacity <= 0.01) {
      sprite.visible = false;
      return;
    }
    sprite.visible = true;
    const bob = 0.025 * Math.sin(t * 9.2 + slot.bob);
    this.headLocal(this.tmpV, headMount, slot.base.x, slot.base.y + bob, slot.base.z);
    sprite.position.copy(this.tmpV);
    const h = slot.height * scale * (1 + this.pulse * 0.16 + 0.03 * Math.sin(t * 12 + slot.bob));
    sprite.scale.set(h * slot.bake.aspect, h, 1);
    sprite.material.opacity = opacity;
    sprite.material.rotation = Math.sin(t * 5.4 + slot.bob) * 0.07;
  }

  private headLocal(out: THREE.Vector3, headMount: THREE.Object3D, x: number, y: number, z: number): void {
    out.set(x, y, z);
    headMount.localToWorld(out);
  }

  private rebuildBolts(count: number, t: number): void {
    const pos = this.boltPositions;
    let v = 0;
    const cx = (this.box.min.x + this.box.max.x) / 2;
    const cz = (this.box.min.z + this.box.max.z) / 2;
    for (let b = 0; b < RAGE_FX_BOLT_SLOTS; b += 1) {
      const slots = BOLT_SEGMENTS * 2;
      if (b >= count) {
        for (let i = 0; i < slots; i += 1) {
          pos[v] = cx;
          pos[v + 1] = this.box.max.y;
          pos[v + 2] = cz;
          v += 3;
        }
        continue;
      }
      const seed = b * 17.13 + Math.floor(t * 1000) * 0.017;
      const sx = this.box.min.x + (this.box.max.x - this.box.min.x) * hash01(seed + 1);
      const sz = this.box.min.z + (this.box.max.z - this.box.min.z) * hash01(seed + 2);
      const sy = this.box.max.y + 0.03;
      const angle = hash01(seed + 3) * Math.PI * 2;
      const length = 0.35 + 0.55 * hash01(seed + 4);
      const ex = sx + Math.cos(angle) * length;
      const ez = sz + Math.sin(angle) * length * 0.7;
      const ey = sy + 0.18 + 0.5 * hash01(seed + 5);
      let px = sx;
      let py = sy;
      let pz = sz;
      for (let s = 0; s < BOLT_SEGMENTS; s += 1) {
        const u = (s + 1) / BOLT_SEGMENTS;
        const jitter = s === BOLT_SEGMENTS - 1 ? 0 : 0.07;
        const nx = sx + (ex - sx) * u + (hash01(seed + s * 3 + 6) - 0.5) * jitter;
        const ny = sy + (ey - sy) * u + (hash01(seed + s * 3 + 7) - 0.5) * jitter;
        const nz = sz + (ez - sz) * u + (hash01(seed + s * 3 + 8) - 0.5) * jitter;
        pos[v] = px;
        pos[v + 1] = py;
        pos[v + 2] = pz;
        v += 3;
        pos[v] = nx;
        pos[v + 1] = ny;
        pos[v + 2] = nz;
        v += 3;
        px = nx;
        py = ny;
        pz = nz;
      }
    }
    this.boltOuter.geometry.attributes.position.needsUpdate = true;
  }

  idle(camera: THREE.PerspectiveCamera | null): void {
    this.wasActive = false;
    this.group.visible = false;
    this.burstClock = -1;
    this.burstLevel = 1;
    this.sound.stop();
    if (camera && this.camApplied) {
      camera.position.copy(this.basePos);
      camera.quaternion.copy(this.baseQuat);
      this.camApplied = false;
      this.camOffset.set(0, 0, 0);
    }
  }

  dispose(): void {
    this.sound.stop();
    this.group.removeFromParent();
    this.group.traverse((obj: THREE.Object3D) => {
      const mesh = obj as THREE.Mesh & { material?: THREE.Material | THREE.Material[] };
      const material = mesh.material;
      if (Array.isArray(material)) material.forEach((m) => m.dispose());
      else if (material) material.dispose();
      const geo = (obj as THREE.Mesh).geometry;
      if (geo) geo.dispose();
    });
    const texKeys: Array<
      'flame' | 'flameInner' | 'burstBall' | 'smoke' | 'streak' | 'ring' | 'glow' | 'burst' | 'vignette' | 'flash'
    > = [
      'flame',
      'flameInner',
      'burstBall',
      'smoke',
      'streak',
      'ring',
      'glow',
      'burst',
      'vignette',
      'flash',
    ];
    for (const key of texKeys) {
      (this.textures[key] as THREE.CanvasTexture).dispose();
    }
    Object.values(this.textures.texts).forEach((t) => t.tex.dispose());
    Object.values(this.textures.badges).forEach((t) => t.tex.dispose());
  }
}

let RIG: RageRig | null = null;
let RIG_CAMERA: THREE.PerspectiveCamera | null = null;

/**
 * Engine entry point, called once per frame from `updateScreenEffects`.
 *
 * The rig is created on the first loud frame and reused for the rest of the session, so a calm cat
 * pays one `if` and nothing else. `scene` identity changes (2D/3D swaps, stage handover) dispose the
 * previous rig, camera shake and all.
 */
export function stepRageFx(
  THREE_: ThreeNamespace,
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  boardGroup: THREE.Object3D,
  headMount: THREE.Object3D,
  frame: RageFxFrame,
): void {
  const active = frame.active && frame.cross > 0.02;
  if (!active) {
    if (RIG) {
      RIG.idle(RIG_CAMERA);
      RIG_CAMERA = null;
    }
    return;
  }
  if (!RIG || RIG.scene !== scene) {
    if (RIG) RIG.dispose();
    RIG = new RageRig(THREE_, scene);
  }
  RIG_CAMERA = camera;
  RIG.step(camera, boardGroup, headMount, frame);
}
